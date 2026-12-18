import assert from 'node:assert/strict';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { once } from 'node:events';
import dotenv from 'dotenv';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { MODELS } from '../../src/modules/brain/brain.config.js';

const scope = 'https://www.googleapis.com/auth/calendar.freebusy';
const key = 'calendar-fixture-refresh';
const callback = 'http://127.0.0.1:3000/api/brain/connectors/google-calendar/callback';
const connector = '/connectors/google-calendar';
const fromDate = '2027-01-09';
const toDate = '2027-01-24';
const workflow = 'Find my most recent completed LifeOS trip and tell me the destination and the exact spending linked to it. Check my primary Google Calendar for the first fully free Saturday and Sunday from January 9 through January 24, 2027. Give both results. Read only.';

export async function runCalendarScenario({ liveModel } = {}) {
  dotenv.config({ quiet: true });
  const uri = new URL(process.env.BRAIN_TEST_MONGODB_URI || 'about:blank');
  if (uri.protocol !== 'mongodb:' || !['127.0.0.1', 'localhost', '[::1]'].includes(uri.hostname)) {
    throw new Error('Set BRAIN_TEST_MONGODB_URI to a disposable local MongoDB server.');
  }
  if (liveModel && !Object.hasOwn(MODELS, liveModel)) throw new Error('Use the openai or gemini model key.');
  if (liveModel && !(liveModel === 'gemini' ? process.env.GOOGLE_AI_API_KEY : process.env.OPENAI_API_KEY)) {
    throw new Error('The selected provider key is missing.');
  }

  const dbName = 'brain_calendar_' + randomUUID().replaceAll('-', '');
  const jwtSecret = randomBytes(32).toString('hex');
  Object.assign(process.env, {
    NODE_ENV: 'test', PORT: '3000', JWT_SECRET: jwtSecret, JWT_EXPIRE: '1h', MONGODB_URI: uri.href,
    BRAIN_DAILY_COST_LIMIT_USD: '0.25', OPENAI_BASE_URL: 'https://api.openai.com/v1',
    GOOGLE_CALENDAR_CLIENT_ID: 'calendar-fixture-client', GOOGLE_CALENDAR_CLIENT_SECRET: 'calendar-fixture-secret',
    GOOGLE_CALENDAR_TOKEN_KEY: randomBytes(32).toString('hex'),
    GOOGLE_CALENDAR_REDIRECT_URI: callback, GOOGLE_CALENDAR_RETURN_URL: 'http://127.0.0.1:5173/dashboard'
  });
  if (!liveModel) Object.assign(process.env, { GOOGLE_AI_API_KEY: 'fixture', OPENAI_API_KEY: 'fixture' });

  const nativeFetch = globalThis.fetch;
  let challenge;
  let googleReads = 0;
  let revocations = 0;
  let tokenRequests = 0;
  const planned = [];
  const liveStatuses = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === '127.0.0.1') return nativeFetch(input, init);
    if (url.origin === 'https://oauth2.googleapis.com') {
      assert.equal(init.method, 'POST');
      if (url.pathname === '/revoke') {
        revocations++;
        assert.equal(init.body.get('token'), key);
        return new Response(null, { status: 200 });
      }
      assert.equal(url.pathname, '/token');
      tokenRequests++;
      if (init.body.get('grant_type') === 'authorization_code') {
        assert.equal(init.body.get('code'), 'synthetic-code');
        assert.equal(init.body.get('redirect_uri'), callback);
        const check = createHash('sha256').update(init.body.get('code_verifier')).digest('base64url');
        assert.equal(check, challenge);
        return Response.json({ scope, refresh_token: key, access_token: 'calendar-fixture-access' });
      }
      assert.equal(init.body.get('grant_type'), 'refresh_token');
      assert.equal(init.body.get('refresh_token'), key);
      return Response.json({ scope, access_token: 'calendar-fixture-access' });
    }
    if (url.origin === 'https://www.googleapis.com') {
      googleReads++;
      assert.equal(url.pathname, '/calendar/v3/freeBusy');
      assert.equal(init.method, 'POST');
      assert.equal(init.headers.Authorization, 'Bearer calendar-fixture-access');
      const query = JSON.parse(init.body);
      assert.deepEqual(query.items, [{ id: 'primary' }]);
      assert.equal(query.timeMin, '2027-01-08T18:30:00.000Z');
      assert.equal(query.timeMax, '2027-01-24T18:30:00.000Z');
      return Response.json({ calendars: { primary: { busy: [
        { start: '2027-01-09T04:30:00Z', end: '2027-01-09T05:30:00Z' },
        { start: '2027-01-24T10:30:00Z', end: '2027-01-24T11:30:00Z' }
      ] } } });
    }
    if (liveModel) {
      assert.ok(['api.openai.com', 'generativelanguage.googleapis.com'].includes(url.hostname));
      const response = await nativeFetch(input, init);
      liveStatuses.push(response.status);
      return response;
    }
    assert.equal(url.hostname, 'api.openai.com');
    const reply = planned.shift();
    assert.ok(reply, 'Unexpected model round');
    const body = JSON.parse(init.body);
    assert.ok(!JSON.stringify(body).includes('calendar-fixture-access'));
    if (reply.check) reply.check(body);
    const delta = reply.tool ? { tool_calls: [{ index: 0, id: 'fixture-' + randomUUID(), function: {
      name: reply.tool, arguments: JSON.stringify(reply.args)
    } }] } : { content: reply.text };
    return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: ${JSON.stringify({
      choices: [], usage: { prompt_tokens: 100, completion_tokens: 25 }
    })}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
  };

  let server;
  try {
    await mongoose.connect(uri.href, { dbName, serverSelectionTimeoutMS: 5000 });
    const [
      { default: routes }, { default: User }, { default: Trip }, { default: Transaction }, { default: Link }
    ] = await Promise.all([
      import('../../src/modules/brain/brain.routes.js'), import('../../src/modules/auth/auth.schema.js'),
      import('../../src/modules/trips/trip.model.js'), import('../../src/modules/money/transactions/transaction.model.js'),
      import('../../src/modules/brain/models/googleCalendarLink.model.js')
    ]);
    const app = express();
    app.use(express.json());
    app.use('/api/brain', routes);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}/api/brain`;
    const createUser = email => User.create({ name: 'Calendar Fixture', email, password: randomBytes(16).toString('hex'),
      currency: 'INR', subscription: { plan: 'LIFETIME' } });
    const [owner, other] = await Promise.all([createUser('calendar-owner@example.org'), createUser('calendar-other@example.org')]);
    const ownerId = owner._id;
    const createTrip = (title, city, userId, dates, status = 'upcoming') => Trip.create({
      userId, title, location: { city, country: 'India' },
      startDate: new Date(dates[0]), endDate: new Date(dates[1]), status
    });
    const latest = await createTrip('Konkan Coast Weekend', 'Ratnagiri', ownerId, ['2026-06-05', '2026-06-07']);
    await Promise.all([
      createTrip('Cancelled trip', 'Ranchi', ownerId, ['2026-07-05', '2026-07-08'], 'cancelled'),
      createTrip('Next trip', 'Jaipur', ownerId, ['2036-12-22', '2036-12-25']),
      createTrip('Other account', 'Chennai', other._id, ['2026-08-05', '2026-08-07'])
    ]);
    await Transaction.create([
      { amount: 2375.5, note: 'Train', tripId: latest._id },
      { amount: 840, note: 'Meals', tripId: latest._id },
      { amount: 1250, note: 'Guesthouse', tripId: latest._id },
      { amount: 9000, note: 'Unlinked purchase' }
    ].map(item => ({ ...item, userId: ownerId, date: new Date('2026-06-06T10:00:00Z'), type: 'expense', category: 'travel' })));

    async function api(path, method = 'GET', data, user = owner) {
      const response = await nativeFetch(base + path, { method, redirect: 'manual',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + jwt.sign({ id: String(user._id) }, jwtSecret) },
        body: data === undefined ? undefined : JSON.stringify(data), signal: AbortSignal.timeout(75000)
      });
      if (response.headers.get('content-type')?.includes('text/html') && response.status !== 303) {
        throw new Error(`Fixture received HTTP ${response.status} for ${method} ${path.split('?')[0]}`);
      }
      return response;
    }
    async function chat(message) {
      const response = await api('/chat', 'POST', { model: liveModel ?? 'openai', message });
      assert.equal(response.status, 200);
      const frames = [...(await response.text()).matchAll(/^event: (.+)\ndata: (.+)$/gm)]
        .map(([, event, json]) => [event, JSON.parse(json)]);
      assert.ok(!frames.some(([event]) => event === 'error'), JSON.stringify({ frames, liveStatuses }));
      const done = frames.find(([event]) => event === 'done')?.[1];
      assert.ok(done, 'No completed turn');
      return done;
    }

    if (!liveModel) {
      planned.push({ tool: 'trips_search', args: { period: 'past', limit: 1 } },
        { text: 'Your latest recorded trip was to Ratnagiri.', check: body => {
          assert.match(body.messages.at(-1).content, /Ratnagiri/);
        } });
    }
    const last = await chat('where did it travel last');
    assert.match(last.content, /Ratnagiri/i);
    assert.equal(last.toolCalls[0].result.trips[0]._id, String(latest._id));

    assert.equal((await (await api(connector)).json()).data.status, 'disconnected');
    const start = new URL((await (await api(connector + '/start', 'POST')).json()).data.url);
    assert.equal(start.origin, 'https://accounts.google.com');
    assert.equal(start.searchParams.get('scope'), scope);
    assert.equal(start.searchParams.get('code_challenge_method'), 'S256');
    challenge = start.searchParams.get('code_challenge');
    const redirect = await api(connector + '/callback?' + new URLSearchParams({
      state: start.searchParams.get('state'), code: 'synthetic-code'
    }));
    assert.equal(redirect.status, 303);
    assert.equal(redirect.headers.get('referrer-policy'), 'no-referrer');
    const returned = new URL(redirect.headers.get('location'));
    assert.equal(returned.searchParams.get('google-calendar'), 'finish');
    assert.ok(!returned.href.includes('synthetic-code'));
    const ticket = returned.searchParams.get('ticket');
    assert.equal((await api(connector + '/finish', 'POST', { ticket }, other)).status, 400);
    assert.equal((await api(connector + '/finish', 'POST', { ticket })).status, 200);
    assert.equal((await api(connector + '/finish', 'POST', { ticket })).status, 400);
    assert.ok(!JSON.stringify(await Link.findById(ownerId).lean()).includes(key));
    assert.equal((await (await api(connector)).json()).data.status, 'connected');
    assert.equal((await (await api(connector, 'GET', undefined, other)).json()).data.status, 'disconnected');

    if (!liveModel) {
      planned.push(
        { tool: 'trips_search', args: { period: 'past', limit: 1 } },
        { tool: 'money_trip_spending', args: { tripId: String(latest._id) } },
        { tool: 'calendar_availability', args: { fromDate, toDate } },
        { text: 'Ratnagiri cost ₹4,465.50. Your first free weekend is January 16–17.', check: body => {
          assert.match(body.messages.at(-1).content, /2027-01-16/);
        } }
      );
    }
    const result = await chat(workflow);
    const calls = result.toolCalls.filter(call => call.status === 'executed');
    const spending = calls.find(call => call.name === 'money.trip_spending');
    const calendar = calls.find(call => call.name === 'calendar.availability');
    assert.equal(spending?.result.totals[0].amount, 4465.5);
    assert.deepEqual(calendar?.result.data.freeWeekends[0], { saturday: '2027-01-16', sunday: '2027-01-17' });
    assert.equal(googleReads, 1);
    assert.ok(!result.toolCalls.some(call => call.status === 'pending'));
    assert.match(result.content, /Ratnagiri/);
    assert.match(result.content, /4,?465\.50?/);
    assert.match(result.content, /(?:Jan(?:uary)?\s+16|16\s+Jan(?:uary)?|2027-01-16)/i);
    assert.match(result.content, /17/);
    if (liveModel) assert.ok(liveStatuses.includes(200), 'No real model call succeeded.');

    if (!liveModel) {
      const { prepareSession } = await import('../../src/modules/brain/live/service.js');
      const { newLiveTurn } = await import('../../src/modules/brain/live/tools.js');
      const voice = await prepareSession(String(ownerId), result.conversationId, () => {});
      try {
        const turn = newLiveTurn();
        const read = (name, args) => voice.tools.call(name, JSON.stringify(args), turn);
        const trips = await read('trips_search', { period: 'past', limit: 1 });
        const tripId = String(trips.evidence.trips[0]._id);
        assert.equal(tripId, String(latest._id));
        const spent = await read('money_trip_spending', { tripId });
        assert.equal(spent.evidence.totals[0].amount, 4465.5);
        const dates = await read('calendar_availability', { fromDate, toDate });
        assert.deepEqual(dates.evidence.data.freeWeekends[0], { saturday: '2027-01-16', sunday: '2027-01-17' });
        assert.equal(googleReads, 2);
        const recap = await voice.save([turn]);
        assert.equal(recap.conversationId, result.conversationId);
        assert.deepEqual(recap.message.toolCalls.map(tool => tool.name), [
          'trips.search', 'money.trip_spending', 'calendar.availability'
        ]);
      } finally { await voice.close(); }
    }

    const disconnected = await api(connector, 'DELETE');
    assert.equal((await disconnected.json()).data.googleRevoked, true);
    assert.equal((await (await api(connector)).json()).data.status, 'disconnected');
    assert.equal(revocations, 1);
    assert.equal(tokenRequests, liveModel ? 2 : 3); // exchange, then one refresh per connector request.
    assert.equal(planned.length, 0);
    return { lastTripAnswer: last.content, combinedAnswer: result.content, tools: calls.map(call => call.name) };
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    try {
      if (mongoose.connection.readyState === 1 && mongoose.connection.name === dbName) {
        await mongoose.connection.dropDatabase();
      }
    } finally {
      await mongoose.disconnect();
      globalThis.fetch = nativeFetch;
    }
  }
}
