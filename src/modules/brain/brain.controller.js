import { processTurn, executeConfirmedTool, getConversations, getConversation, deleteConversation } from './brain.service.js';
import Usage from './models/usage.model.js';
import { LIMITS } from './brain.config.js';
import { sendSuccess, sendError } from '../../utils/response.util.js';
import logger from '../../utils/logger.util.js';

/**
 * POST /api/brain/chat
 * SSE streaming endpoint.
 */
export const chat = async (req, res) => {
  const userId = req.user.id;
  const { message, conversationId, model } = req.body;

  if (!message || typeof message !== 'string' || message.trim().length === 0) {
    return sendError(res, 'Message is required', 400);
  }

  // Check daily budget
  const today = new Date().toISOString().split('T')[0];
  const usage = await Usage.findOne({ userId, date: today });
  if (usage && usage.totalCost >= LIMITS.maxDailyCostUsd) {
    return sendError(res, 'Daily AI usage limit reached. Resets at midnight.', 429);
  }

  // Set SSE headers
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });

  const sendEvent = (event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  try {
    const generator = processTurn({ userId, message, conversationId, model });

    for await (const event of generator) {
      sendEvent(event.type, event.data);
      if (res.destroyed) break;
    }
  } catch (error) {
    logger.error(`Brain chat error: ${error.message}`);
    sendEvent('error', { message: 'An error occurred while processing your request.' });
  } finally {
    res.write('event: end\ndata: {}\n\n');
    res.end();
  }
};

/**
 * POST /api/brain/execute
 * Execute a confirmed tool call.
 */
export const executeConfirmed = async (req, res) => {
  const userId = req.user.id;
  const { toolCallId, conversationId, editedArgs } = req.body;

  if (!toolCallId || !conversationId) {
    return sendError(res, 'toolCallId and conversationId are required', 400);
  }

  try {
    const result = await executeConfirmedTool(userId, toolCallId, conversationId, editedArgs);
    return sendSuccess(res, 'Tool executed successfully', result);
  } catch (error) {
    logger.error(`Brain execute error: ${error.message}`);
    return sendError(res, error.message, 400);
  }
};

/**
 * GET /api/brain/conversations
 */
export const listConversations = async (req, res) => {
  try {
    const userId = req.user.id;
    const { limit = 20, skip = 0 } = req.query;
    const conversations = await getConversations(userId, { limit: parseInt(limit), skip: parseInt(skip) });
    return sendSuccess(res, 'Conversations fetched', conversations);
  } catch (error) {
    logger.error(`List conversations error: ${error.message}`);
    return sendError(res, error.message, 500);
  }
};

/**
 * GET /api/brain/conversations/:id
 */
export const getConversationById = async (req, res) => {
  try {
    const conversation = await getConversation(req.params.id, req.user.id);
    if (!conversation) return sendError(res, 'Conversation not found', 404);
    return sendSuccess(res, 'Conversation fetched', conversation);
  } catch (error) {
    logger.error(`Get conversation error: ${error.message}`);
    return sendError(res, error.message, 500);
  }
};

/**
 * DELETE /api/brain/conversations/:id
 */
export const deleteConversationById = async (req, res) => {
  try {
    const result = await deleteConversation(req.params.id, req.user.id);
    if (!result) return sendError(res, 'Conversation not found', 404);
    return sendSuccess(res, 'Conversation deleted');
  } catch (error) {
    logger.error(`Delete conversation error: ${error.message}`);
    return sendError(res, error.message, 500);
  }
};

/**
 * GET /api/brain/usage
 */
export const getUsage = async (req, res) => {
  try {
    const userId = req.user.id;
    const today = new Date().toISOString().split('T')[0];
    const usage = await Usage.findOne({ userId, date: today }).lean();
    return sendSuccess(res, 'Usage fetched', usage || { date: today, turns: 0, totalCost: 0 });
  } catch (error) {
    logger.error(`Get usage error: ${error.message}`);
    return sendError(res, error.message, 500);
  }
};
