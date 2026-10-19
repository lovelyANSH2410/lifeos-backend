import Conversation from './models/conversation.model.js';
import Usage from './models/usage.model.js';
import BrainState from './models/brainState.model.js';
import { streamChat as geminiStreamChat, generateContent as geminiGenerateContent } from './providers/gemini.provider.js';
import { streamChat as openaiStreamChat, generateContent as openaiGenerateContent } from './providers/openai.provider.js';
import { getToolsForProvider, normalizeToolName, isWriteTool, getTool } from './tools/registry.js';
import { executeTool } from './tools/dispatcher.js';
import { verifyToolCall } from './tools/verification.js';
import { retrieveMemories, formatMemoriesForPrompt } from './memory/retriever.js';
import { extractMemories } from './memory/extractor.js';
import { buildSystemPrompt } from './prompts/system.prompt.js';
import { LIMITS, MODELS } from './brain.config.js';

/**
 * Get the appropriate provider functions based on model selection.
 */
function getProvider(modelKey) {
  if (modelKey === 'openai') {
    return { streamChat: openaiStreamChat, generateContent: openaiGenerateContent };
  }
  return { streamChat: geminiStreamChat, generateContent: geminiGenerateContent };
}
import User from '../auth/auth.schema.js';

/**
 * Process a single turn in a conversation.
 * Async generator that yields SSE events to the controller.
 */
export async function* processTurn({ userId, message, conversationId, model }) {
  const startTime = Date.now();

  // 1. Load or create conversation
  let conversation;
  if (conversationId) {
    conversation = await Conversation.findOne({ _id: conversationId, userId });
    if (!conversation) {
      yield { type: 'error', data: { message: 'Conversation not found' } };
      return;
    }
  } else {
    conversation = await Conversation.create({
      userId,
      title: message.slice(0, 100),
      messages: []
    });
  }

  // 2. Load brain state
  let brainState = await BrainState.findOne({ userId });
  if (!brainState) {
    brainState = await BrainState.create({ userId });
  }

  // 3. Load user info
  const user = await User.findById(userId).select('name currency').lean();

  // 4. Retrieve relevant memories
  const memories = await retrieveMemories(userId, message);
  const memoryContext = formatMemoriesForPrompt(memories);

  // 5. Build conversation history (last N turns)
  const recentMessages = conversation.messages.slice(-LIMITS.maxConversationHistoryTurns * 2);
  const historyMessages = recentMessages.map(msg => ({
    role: msg.role,
    content: msg.content || ''
  }));
  historyMessages.push({ role: 'user', content: message });

  // 6. Build system prompt
  const systemPrompt = buildSystemPrompt({
    userName: user?.name || 'User',
    currency: user?.currency || 'INR',
    timezone: brainState.preferences?.timezone || 'Asia/Kolkata',
    currentDate: new Date().toISOString().split('T')[0],
    memoryContext,
    brainState: {
      currentFocus: brainState.currentFocus,
      recentModules: brainState.recentModules?.slice(0, 5)
    }
  });

  // 7. Get tools and provider for this turn
  const tools = getToolsForProvider();
  const provider = getProvider(model);

  // 8. Resolve model key to actual model name
  const modelConfig = MODELS[model];
  const modelName = modelConfig?.name;

  // 9. Stream from LLM
  let fullResponse = '';
  const toolCalls = [];
  let tokenUsage = { input: 0, output: 0, cached: 0 };

  const stream = provider.streamChat({
    messages: historyMessages,
    systemPrompt,
    tools,
    model: modelName
  });

  for await (const event of stream) {
    if (event.type === 'token') {
      fullResponse += event.data.text;
      yield { type: 'token', data: event.data };
    }

    if (event.type === 'tool_call') {
      const internalName = normalizeToolName(event.data.name);
      const toolDef = getTool(internalName);

      if (!toolDef) {
        yield { type: 'error', data: { message: `Unknown tool: ${internalName}` } };
        continue;
      }

      const toolCall = {
        ...event.data,
        name: internalName,
        category: toolDef.category,
        risk: toolDef.risk
      };

      toolCalls.push(toolCall);
      yield { type: 'tool_call', data: toolCall };

      // Read tools: execute immediately
      if (!isWriteTool(internalName)) {
        try {
          const result = await executeTool(internalName, userId, toolCall.arguments);
          toolCall.status = 'executed';
          toolCall.result = result;
          yield {
            type: 'tool_result',
            data: { toolCallId: toolCall.id, name: internalName, result, isError: false }
          };
        } catch (error) {
          toolCall.status = 'failed';
          toolCall.result = { error: error.message };
          yield {
            type: 'tool_result',
            data: { toolCallId: toolCall.id, name: internalName, result: { error: error.message }, isError: true }
          };
        }
      } else {
        // Write tools: verify then stage for confirmation
        const verification = await verifyToolCall(internalName, userId, toolCall.arguments);
        toolCall.verification = verification;
        toolCall.risk = verification.risk;

        if (!verification.canProceed) {
          toolCall.status = 'failed';
          yield {
            type: 'tool_result',
            data: {
              toolCallId: toolCall.id,
              name: internalName,
              result: { error: verification.warnings.join('. ') },
              isError: true
            }
          };
        }
        // If canProceed, tool call stays as 'pending' for frontend confirmation
      }
    }

    if (event.type === 'done') {
      tokenUsage = event.data.tokens;
    }

    if (event.type === 'error') {
      yield { type: 'error', data: event.data };
    }
  }

  // If read tools were executed, send results back to LLM for a human-friendly response
  const executedTools = toolCalls.filter(tc => tc.status === 'executed');
  if (executedTools.length > 0) {
    const secondTurnMessages = [
      ...historyMessages,
      // Assistant turn: declared it wanted to call tools
      {
        role: 'assistant',
        content: fullResponse || '',
        tool_calls: executedTools.map(tc => ({
          id: tc.id,
          name: tc.name,
          arguments: tc.arguments
        }))
      },
      // Tool results
      ...executedTools.map(tc => ({
        role: 'tool',
        tool_call_id: tc.id,
        name: tc.name,
        content: tc.result
      }))
    ];

    const secondStream = provider.streamChat({
      messages: secondTurnMessages,
      systemPrompt,
      tools,
      model: modelName
    });

    for await (const event of secondStream) {
      if (event.type === 'token') {
        fullResponse += event.data.text;
        yield { type: 'token', data: event.data };
      }
      if (event.type === 'done') {
        tokenUsage.input += event.data.tokens.input || 0;
        tokenUsage.output += event.data.tokens.output || 0;
        tokenUsage.cached += event.data.tokens.cached || 0;
      }
      if (event.type === 'error') {
        yield { type: 'error', data: event.data };
      }
    }
  }

  // 9. Save user message to conversation
  conversation.messages.push({
    role: 'user',
    content: message,
    createdAt: new Date()
  });

  // 10. Save assistant message to conversation
  conversation.messages.push({
    role: 'assistant',
    content: fullResponse,
    toolCalls: toolCalls.map(tc => ({
      id: tc.id,
      name: tc.name,
      arguments: tc.arguments,
      status: tc.status || 'pending',
      result: tc.result,
      verification: tc.verification
    })),
    model: model || 'gemini',
    tokens: tokenUsage,
    cost: calculateCost(tokenUsage),
    memoriesUsed: memories.map(m => m._id),
    latencyMs: Date.now() - startTime
  });

  conversation.totalTokens += (tokenUsage.input + tokenUsage.output);
  conversation.totalCost += calculateCost(tokenUsage, model);
  conversation.lastModel = model || 'gemini';
  await conversation.save();

  // 11. Track usage (async)
  trackUsage(userId, tokenUsage, toolCalls.length, model).catch(() => {});

  // 12. Update brain state (async)
  updateBrainState(userId, brainState, 'diary', toolCalls).catch(() => {});

  // 13. Extract memories (async, non-blocking)
  extractMemories(userId, message, fullResponse, conversation._id, toolCalls).catch(() => {});

  // 14. Yield completion event
  yield {
    type: 'done',
    data: {
      conversationId: conversation._id,
      model: model || 'gemini',
      tokens: tokenUsage,
      cost: calculateCost(tokenUsage),
      latencyMs: Date.now() - startTime,
      pendingToolCalls: toolCalls
        .filter(tc => tc.status === 'pending')
        .map(tc => ({ id: tc.id, name: tc.name, arguments: tc.arguments, risk: tc.risk }))
    }
  };
}

/**
 * Execute a confirmed tool call (called from controller after user confirms).
 */
export async function executeConfirmedTool(userId, toolCallId, conversationId, editedArgs) {
  const conversation = await Conversation.findOne({ _id: conversationId, userId });
  if (!conversation) throw new Error('Conversation not found');

  let toolCall = null;
  for (const msg of conversation.messages) {
    if (!msg.toolCalls) continue;
    const found = msg.toolCalls.find(tc => tc.id === toolCallId && tc.status === 'pending');
    if (found) { toolCall = found; break; }
  }

  if (!toolCall) throw new Error('Tool call not found or already executed');

  const args = editedArgs || toolCall.arguments;

  try {
    const result = await executeTool(toolCall.name, userId, args);
    toolCall.status = 'executed';
    toolCall.result = result;
    toolCall.arguments = args;
    await conversation.save();
    return { success: true, result };
  } catch (error) {
    toolCall.status = 'failed';
    toolCall.result = { error: error.message };
    await conversation.save();
    return { success: false, error: error.message };
  }
}

/**
 * Get conversation history for a user.
 */
export async function getConversations(userId, { limit = 20, skip = 0 } = {}) {
  return Conversation.find({ userId })
    .sort({ updatedAt: -1 })
    .limit(limit)
    .skip(skip)
    .select('title totalTokens totalCost lastModel updatedAt createdAt')
    .lean();
}

/**
 * Get a single conversation with all messages.
 */
export async function getConversation(conversationId, userId) {
  return Conversation.findOne({ _id: conversationId, userId }).lean();
}

/**
 * Delete a conversation.
 */
export async function deleteConversation(conversationId, userId) {
  return Conversation.findOneAndDelete({ _id: conversationId, userId });
}

// --- Internal helpers ---

function calculateCost(tokens, modelKey = 'gemini') {
  const modelConfig = MODELS[modelKey] || MODELS.gemini;
  const inputCost = (tokens.input / 1_000_000) * modelConfig.inputPricePerMillion;
  const outputCost = (tokens.output / 1_000_000) * modelConfig.outputPricePerMillion;
  return inputCost + outputCost;
}

async function trackUsage(userId, tokens, toolCallCount, model) {
  const today = new Date().toISOString().split('T')[0];
  const cost = calculateCost(tokens);

  await Usage.findOneAndUpdate(
    { userId, date: today },
    {
      $inc: {
        turns: 1,
        totalInputTokens: tokens.input || 0,
        totalOutputTokens: tokens.output || 0,
        cachedTokens: tokens.cached || 0,
        totalCost: cost,
        toolCalls: toolCallCount,
      },
      $set: { [`models.${model || 'gemini'}`]: true }
    },
    { upsert: true }
  );
}

async function updateBrainState(userId, brainState, module, toolCalls) {
  const updateOps = {
    $set: { lastInteractionAt: new Date() },
    $inc: { totalConversations: 1, totalToolCalls: toolCalls.length }
  };

  const existing = brainState.recentModules?.find(m => m.module === module);
  if (existing) {
    await BrainState.updateOne(
      { userId, 'recentModules.module': module },
      {
        $set: { 'recentModules.$.lastAccessed': new Date() },
        $inc: { 'recentModules.$.accessCount': 1 }
      }
    );
  } else {
    await BrainState.updateOne(
      { userId },
      { $push: { recentModules: { module, lastAccessed: new Date(), accessCount: 1 } } }
    );
  }

  await BrainState.updateOne({ userId }, updateOps);
}
