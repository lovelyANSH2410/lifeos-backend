import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import env from '../../../../config/env.js';
import Link from '../../models/googleCalendarLink.model.js';
import { ToolInputError } from '../../tools/schema.js';

export const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.freebusy';
export const CALENDAR_CALLBACK_PATH = '/api/brain/connectors/google-calendar/callback';
const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE = 'https://oauth2.googleapis.com/revoke';
const ATTEMPT_MS = 10 * 60 * 1000;
const opaque = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('base64url');
const safeToken = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const denied = 'Google Calendar authorization expired or belongs to another LifeOS account. Connect again.';
const reconnect = 'Google Calendar access expired. Reconnect it in AI Brain.';

function trustedUrl(value) {
  try {
    const url = new URL(value);
    if (url.username || url.password || url.hash || url.search) return null;
    if (url.protocol === 'https:' || (url.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) return url;
    return null;
  } catch {
    return null;
  }
}

function config() {
  const redirect = trustedUrl(env.GOOGLE_CALENDAR_REDIRECT_URI);
  const returnUrl = trustedUrl(env.GOOGLE_CALENDAR_RETURN_URL);
  const key = env.GOOGLE_CALENDAR_TOKEN_KEY;
  if (!env.GOOGLE_CALENDAR_CLIENT_ID || !env.GOOGLE_CALENDAR_CLIENT_SECRET
    || redirect?.pathname !== CALENDAR_CALLBACK_PATH || !returnUrl || !/^[a-f0-9]{64}$/i.test(key ?? '')) return null;
  return {
    clientId: env.GOOGLE_CALENDAR_CLIENT_ID, clientSecret: env.GOOGLE_CALENDAR_CLIENT_SECRET,
    redirect: redirect.href, returnUrl: returnUrl.href, key: Buffer.from(key, 'hex')
  };
}

function requireConfig() {
  const settings = config();
  if (!settings) throw new ToolInputError('Google Calendar OAuth is not configured for this LifeOS instance.');
  return settings;
}

function encrypt(key, value, context) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(context));
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map(part => part.toString('base64url')).join('.');
}

function decrypt(key, sealed, context) {
  const [iv, tag, ciphertext] = sealed.split('.').map(part => Buffer.from(part, 'base64url'));
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

function authContext(userId, stateHash, field) { return `calendar:${userId}:${stateHash}:${field}`; }
function grantContext(userId, id) { return `calendar:${userId}:grant:${id}`; }

export async function getCalendarLinkStatus(userId) {
  if (!config()) return 'unconfigured';
  const link = await Link.findById(userId).select('grant.id grant.reconnect').lean();
  if (!link?.grant?.id) return 'disconnected';
  return link.grant.reconnect ? 'reconnect' : 'connected';
}

export async function startCalendarLink(userId) {
  const settings = requireConfig();
  const state = opaque();
  const stateHash = digest(state);
  const verifier = opaque();
  await Link.updateOne({ _id: userId }, { $set: { authorization: {
    stateHash, phase: 'started', expiresAt: new Date(Date.now() + ATTEMPT_MS),
    verifier: encrypt(settings.key, verifier, authContext(userId, stateHash, 'verifier'))
  } } }, { upsert: true });

  const url = new URL(GOOGLE_AUTH);
  url.search = new URLSearchParams({
    client_id: settings.clientId, redirect_uri: settings.redirect, response_type: 'code',
    scope: CALENDAR_SCOPE, access_type: 'offline', prompt: 'consent', state,
    code_challenge: digest(verifier), code_challenge_method: 'S256'
  });
  return url.href;
}

export async function receiveCalendarAuthorization({ state, code, error }) {
  const settings = config();
  if (!settings) return null;
  const destination = new URL(settings.returnUrl);
  destination.searchParams.set('google-calendar', 'failed');
  if (!safeToken(state)) return destination.href;
  const stateHash = digest(state);
  const match = {
    'authorization.stateHash': stateHash, 'authorization.phase': 'started',
    'authorization.expiresAt': { $gt: new Date() }
  };
  if (error || typeof code !== 'string' || !code || code.length > 2048) {
    await Link.updateOne(match, { $unset: { authorization: 1 } });
    return destination.href;
  }

  const attempt = await Link.findOne(match).select('_id').lean();
  if (!attempt) return destination.href;
  const ticket = opaque();
  const reply = await Link.updateOne(match, { $set: {
    'authorization.phase': 'returned', 'authorization.ticketHash': digest(ticket),
    'authorization.code': encrypt(settings.key, code, authContext(attempt._id, stateHash, 'code'))
  } });
  if (reply.matchedCount) {
    destination.searchParams.set('google-calendar', 'finish');
    destination.searchParams.set('ticket', ticket);
  }
  return destination.href;
}

function exactScope(scope) {
  const scopes = typeof scope === 'string' ? scope.trim().split(/\s+/) : [];
  return scopes.length === 1 && scopes[0] === CALENDAR_SCOPE;
}

export async function googleRequest(url, options = {}, signal) {
  const timeout = AbortSignal.timeout(10000);
  return fetch(url, { ...options, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
}

async function requestToken(settings, parameters, signal) {
  const response = await googleRequest(GOOGLE_TOKEN, {
    method: 'POST',
    body: new URLSearchParams({ ...parameters, client_id: settings.clientId, client_secret: settings.clientSecret })
  }, signal);
  const result = await response.json();
  if (!response.ok || typeof result.access_token !== 'string' || !result.access_token) {
    if (result.error === 'invalid_grant') throw Object.assign(new ToolInputError(reconnect), { invalidGrant: true });
    throw new ToolInputError('Google Calendar authorization could not be completed. Try again.');
  }
  return result;
}

export async function finishCalendarLink(userId, ticket) {
  const settings = requireConfig();
  if (!safeToken(ticket)) throw new ToolInputError(denied);
  const link = await Link.findOneAndUpdate({
    _id: userId, 'authorization.ticketHash': digest(ticket),
    'authorization.phase': 'returned', 'authorization.expiresAt': { $gt: new Date() }
  }, { $set: { 'authorization.phase': 'exchanging' }, $unset: { 'authorization.ticketHash': 1 } }, { new: true }).lean();
  if (!link) throw new ToolInputError(denied);
  const { stateHash, verifier, code } = link.authorization;
  const claim = { _id: userId, 'authorization.stateHash': stateHash, 'authorization.phase': 'exchanging' };
  try {
    const token = await requestToken(settings, {
      grant_type: 'authorization_code', redirect_uri: settings.redirect,
      code: decrypt(settings.key, code, authContext(userId, stateHash, 'code')),
      code_verifier: decrypt(settings.key, verifier, authContext(userId, stateHash, 'verifier'))
    });
    if (!exactScope(token.scope)) throw new ToolInputError('Google did not grant only calendar availability access. Connect again.');
    if (typeof token.refresh_token !== 'string' || !token.refresh_token) {
      throw new ToolInputError('Google did not return a refresh token. Connect again and approve calendar availability.');
    }
    const id = opaque();
    const linked = await Link.updateOne(claim, {
      $set: { grant: { id, refresh: encrypt(settings.key, token.refresh_token, grantContext(userId, id)), reconnect: false } },
      $unset: { authorization: 1 }
    });
    if (!linked.matchedCount) throw new ToolInputError(denied);
  } catch (error) {
    await Link.updateOne(claim, { $unset: { authorization: 1 } });
    if (error instanceof ToolInputError) throw error;
    throw new ToolInputError('Google Calendar authorization could not be completed. Try again.');
  }
}

export async function disconnectCalendar(userId) {
  const link = await Link.findOneAndDelete({ _id: userId }).lean();
  if (!link?.grant?.refresh) return true;
  try {
    const settings = requireConfig();
    const refresh = decrypt(settings.key, link.grant.refresh, grantContext(userId, link.grant.id));
    const response = await googleRequest(GOOGLE_REVOKE, {
      method: 'POST', body: new URLSearchParams({ token: refresh })
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function googleCalendarAccess(userId, signal) {
  const settings = requireConfig();
  const link = await Link.findById(userId).select('grant').lean();
  if (!link?.grant?.refresh) throw new ToolInputError('Google Calendar is not connected. Connect it in AI Brain to check availability.');
  if (link.grant.reconnect) throw new ToolInputError(reconnect);
  const match = { _id: userId, 'grant.id': link.grant.id };
  try {
    const token = await requestToken(settings, {
      grant_type: 'refresh_token', refresh_token: decrypt(settings.key, link.grant.refresh, grantContext(userId, link.grant.id))
    }, signal);
    if (token.scope != null && !exactScope(token.scope)) throw new ToolInputError(reconnect);
    if (!(await Link.exists(match))) throw new ToolInputError('Google Calendar was disconnected.');
    return token.access_token;
  } catch (error) {
    if (error.invalidGrant) await Link.updateOne(match, { $set: { 'grant.reconnect': true } });
    if (error instanceof ToolInputError) throw error;
    throw new ToolInputError('Google Calendar is temporarily unavailable. Try again.');
  }
}
