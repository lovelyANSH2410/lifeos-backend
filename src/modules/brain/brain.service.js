import Conversation from './models/conversation.model.js';
import Action from './models/action.model.js';
import Usage from './models/usage.model.js';
import BrainState from './models/brainState.model.js';
import User from '../auth/auth.schema.js';
import { streamChat as geminiStreamChat } from './providers/gemini.provider.js';
import { streamChat as openaiStreamChat } from './providers/openai.provider.js';
import { toolRegistry } from './tools/registry.js';
import { buildConversationContext, fitsModelInput } from './runtime/context.js';
import { runTurn } from './runtime/run-turn.js';
import { captureMemories, memoryTool } from './memory/capture.js';
import { retrieveMemories } from './memory/retriever.js';
import { buildSystemPrompt } from './prompts/system.prompt.js';
import { BRAIN_DEFAULTS, LIMITS, MODELS } from './brain.config.js';
import { actionError, publicAction, stageAction } from './actions.js';
import { costFor, reserveCall, settleCall } from './budget.js';
import logger from '../../utils/logger.util.js';
import { calendarDate } from './calendar.js';

const providers = { gemini: geminiStreamChat, openai: openaiStreamChat };

export async function getUserContext(userId) {
  const [brainState, user] = await Promise.all([
    BrainState.findOne({ userId }).select('preferences.timezone').lean(),
    User.findById(userId).select('name currency').lean()
  ]);
  const timeZone = brainState?.preferences?.timezone || BRAIN_DEFAULTS.timezone;
  const currency = /^[A-Z]{3}$/.test(user?.currency) ? user.currency : BRAIN_DEFAULTS.currency;
  const currentDate = calendarDate(new Date(), timeZone);
  const day = new Date(currentDate);
  const monday = day.getUTCDate() - ((day.getUTCDay() + 6) % 7);
  const dateAt = offset => {
    const date = new Date(day);
    date.setUTCDate(monday + offset);
    return date.toISOString().slice(0, 10);
  };
  return {
    userName: user?.name || 'User', timeZone, currency, currentDate,
    weekdays: { thisWeek: dateAt(0), lastWeek: dateAt(-7), lastWeekEnd: dateAt(-1) }
  };
}

async function runModel(request, userId, date, model, maxOutputTokens, signal, onText) {
  signal?.throwIfAborted();
  const reserved = await reserveCall(userId, date, model, maxOutputTokens);
  const round = { text: '', calls: [], tokens: { input: 0, output: 0, cached: 0 } };
  let usage;
  let cost;
  try {
    for await (const event of providers[model]({
      ...request, model: MODELS[model].name, maxOutputTokens, signal
    })) {
      if (event.type === 'token') {
        round.text += event.data.text;
        if (!round.calls.length) onText?.(event.data.text);
      } else if (event.type === 'tool_call') {
        round.calls.push(event.data);
      } else if (event.type === 'done') {
        if (event.data.tokens.input || event.data.tokens.output) usage = event.data.tokens;
        round.finishReason = event.data.finishReason;
        round.providerParts = event.data.providerParts;
      } else if (event.type === 'error') {
        signal?.throwIfAborted();
        throw actionError('The AI provider could not finish the request. Try again shortly.', 502);
      }
    }
    signal?.throwIfAborted();
  } finally {
    cost = await settleCall(userId, date, model, reserved, usage);
  }
  return { ...round, tokens: usage ?? round.tokens, cost };
}

async function readActionStates(conversationId, userId) {
  if (!conversationId) return new Map();
  const actions = await Action.find({ conversationId, userId }).lean();
  return new Map(actions.map(action => [String(action._id), publicAction(action)]));
}

export async function* processTurn({ userId, message, conversationId, model, date, signal, onProgress }) {
  const startedAt = Date.now();
  let conversation = conversationId && await Conversation.findOne({ _id: conversationId, userId }).lean();
  if (conversationId && !conversation) throw actionError('Conversation not found.', 404);
  if (conversation?.messages.length >= LIMITS.maxTurnsPerConversation * 2) {
    throw actionError('This conversation is full. Start a new chat to continue.', 409);
  }

  const [context, memories, actions] = await Promise.all([
    getUserContext(userId), retrieveMemories(userId, message), readActionStates(conversationId, userId)
  ]);
  const baseSystemPrompt = buildSystemPrompt({ ...context, memories });
  const request = buildConversationContext({
    messages: conversation?.messages ?? [], summary: conversation?.summary,
    actions, message, systemPrompt: baseSystemPrompt,
    tools: [...toolRegistry.declarations(), memoryTool]
  });
  if (!fitsModelInput(request)) throw actionError('This message is too long for the AI Brain.');
  signal?.throwIfAborted();
  if (!conversation) conversation = await Conversation.create({ userId, title: message.slice(0, 100) });

  const stagedIds = [];
  const result = await runTurn({
    request, baseSystemPrompt, signal, scope: { userId, context, conversationId: conversation._id, signal },
    registry: toolRegistry, internalTool: memoryTool,
    runModel: (next, outputLimit) => runModel(next, userId, date, model, outputLimit, signal,
      text => onProgress?.('token', { text })),
    clearDraft: () => onProgress?.('reset', {}),
    async stage(name, args) {
      const action = await stageAction(userId, conversation._id, name, args, context, signal);
      stagedIds.push(action._id);
      return publicAction(action);
    }
  });
  const { content, toolCalls, tokens, cost, modelSteps, reason } = result;

  const updated = await Conversation.updateOne({
    _id: conversation._id, userId,
    $expr: { $lt: [{ $size: '$messages' }, LIMITS.maxTurnsPerConversation * 2] }
  }, {
    $push: { messages: { $each: [
      { role: 'user', content: message },
      { role: 'assistant', content, toolCalls, model, tokens, cost,
        modelSteps, stopReason: reason,
        memoriesUsed: memories.map(memory => memory._id), latencyMs: Date.now() - startedAt }
    ] } },
    $inc: { totalTokens: tokens.input + tokens.output, totalCost: cost },
    $set: { lastModel: model }
  });
  if (!updated.matchedCount) {
    await Action.deleteMany({ _id: { $in: stagedIds }, userId });
    throw actionError('This chat is no longer available. Start a new chat to continue.', 409);
  }

  let memoriesExtracted = 0;
  if (!signal?.aborted && !result.hasWriteRequest && result.internalCalls.length) {
    try {
      memoriesExtracted = await captureMemories({
        userId, conversationId: conversation._id, message,
        proposals: result.internalCalls, currentDate: context.currentDate
      });
    } catch (error) {
      logger.warn(`Brain memory save failed: ${error.name}`);
    }
  }
  await Usage.updateOne({ userId, date }, { $inc: { toolCalls: toolCalls.length, memoriesExtracted } });
  yield { type: 'done', data: { conversationId: conversation._id, model, tokens, cost, content, toolCalls } };
}

export function getConversations(userId, { limit = 20, skip = 0 } = {}) {
  return Conversation.find({ userId }).sort({ updatedAt: -1 }).limit(limit).skip(skip)
    .select('title totalTokens totalCost lastModel updatedAt createdAt').lean();
}

export async function getConversation(conversationId, userId) {
  const conversation = await Conversation.findOne({ _id: conversationId, userId }).lean();
  if (!conversation) return null;
  const byId = await readActionStates(conversationId, userId);
  for (const message of conversation.messages) {
    message.toolCalls = message.toolCalls?.map(tool => byId.get(tool.id)
      ?? (tool.status === 'pending' ? { ...tool, status: 'expired' } : tool));
  }
  return conversation;
}

export async function deleteConversation(conversationId, userId) {
  const deleted = await Conversation.findOneAndDelete({ _id: conversationId, userId });
  if (deleted) await Action.deleteMany({ conversationId, userId, status: { $ne: 'executing' } });
  return deleted;
}
