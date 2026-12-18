import mongoose from 'mongoose';
import { processTurn, getUserContext, getConversations, getConversation, deleteConversation } from './brain.service.js';
import { actionError, confirmAction, cancelAction } from './actions.js';
import Usage from './models/usage.model.js';
import { BRAIN_DEFAULTS, LIMITS, MODELS } from './brain.config.js';
import { startTurn, usageDay } from './budget.js';
import { sendSuccess, sendError } from '../../utils/response.util.js';
import logger from '../../utils/logger.util.js';
import env from '../../config/env.js';

function requireId(id) {
  if (!mongoose.isObjectIdOrHexString(id)) throw actionError('Invalid record ID.');
  return id;
}

function endpoint(handler) {
  return async (req, res) => {
    try {
      await handler(req, res);
    } catch (error) {
      if (error.status) return sendError(res, error.message, error.status);
      logger.error(`Brain request failed: ${error.name}`);
      return sendError(res, 'The AI Brain could not complete this request.', 500);
    }
  };
}

export const chat = endpoint(async (req, res) => {
  const userId = req.user.id;
  const { message, conversationId } = req.body || {};
  let { model } = req.body || {};
  if (typeof message !== 'string' || !message.trim() || Buffer.byteLength(message) > 8000) {
    throw actionError('Enter a message of up to 8,000 bytes.');
  }
  if (conversationId != null) requireId(conversationId);
  if (model == null || model === 'auto') model = BRAIN_DEFAULTS.model;
  if (typeof model !== 'string' || !Object.hasOwn(MODELS, model)) throw actionError('Select a supported AI model.');
  const providerKey = model === 'gemini' ? env.GOOGLE_AI_API_KEY : env.OPENAI_API_KEY;
  if (!providerKey?.trim()) throw actionError('This AI model is unavailable. Choose another model or try again later.', 503);
  const date = usageDay();
  await startTurn(userId, date);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  const send = (type, data) => {
    if (!res.destroyed) res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const disconnect = new AbortController();
  const abort = () => disconnect.abort();
  res.once('close', abort);
  const signal = AbortSignal.any([disconnect.signal, AbortSignal.timeout(LIMITS.turnTimeoutMs)]);
  try {
    for await (const { type, data } of processTurn({ userId, message: message.trim(), conversationId, model, date, signal, onProgress: send })) {
      if (res.destroyed) break;
      send(type, data);
    }
  } catch (error) {
    if (!error.status && !signal.aborted) logger.error(`Brain chat failed: ${error.name}`);
    send('error', { message: signal.aborted ? 'The AI Brain ran out of time.' :
      error.status ? error.message : 'The AI Brain could not finish this turn.' });
  } finally {
    res.off('close', abort);
    res.end();
  }
});

export const executeConfirmed = endpoint(async (req, res) => {
  const userId = req.user.id;
  const { toolCallId, conversationId, editedArgs, confirmation } = req.body || {};
  const action = await confirmAction({
    userId, conversationId: requireId(conversationId), id: requireId(toolCallId),
    editedArgs, confirmation, context: await getUserContext(userId)
  });
  return sendSuccess(res, action, 'Action updated');
});

export const cancelProposed = endpoint(async (req, res) => {
  const { toolCallId, conversationId } = req.body || {};
  const action = await cancelAction(req.user.id, requireId(conversationId), requireId(toolCallId));
  return sendSuccess(res, action, 'Action cancelled');
});

export const listConversations = endpoint(async (req, res) => {
  const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
  const skip = Math.max(0, Number.parseInt(req.query.skip, 10) || 0);
  return sendSuccess(res, await getConversations(req.user.id, { limit, skip }), 'Conversations fetched');
});

export const getConversationById = endpoint(async (req, res) => {
  const conversation = await getConversation(requireId(req.params.id), req.user.id);
  if (!conversation) throw actionError('Conversation not found.', 404);
  return sendSuccess(res, conversation, 'Conversation fetched');
});

export const deleteConversationById = endpoint(async (req, res) => {
  const result = await deleteConversation(requireId(req.params.id), req.user.id);
  if (!result) throw actionError('Conversation not found.', 404);
  return sendSuccess(res, null, 'Conversation deleted');
});

export const getUsage = endpoint(async (req, res) => {
  const date = usageDay();
  const usage = await Usage.findOne({ userId: req.user.id, date }).lean();
  return sendSuccess(res, usage || { date, turns: 0, totalCost: 0 }, 'Usage fetched');
});
