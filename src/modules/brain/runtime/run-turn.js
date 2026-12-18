import { randomUUID } from 'node:crypto';
import { LIMITS } from '../brain.config.js';
import { ToolInputError } from '../tools/schema.js';
import { fitsModelInput, toolEvidence } from './context.js';

const normalFinishes = new Set([undefined, 'stop', 'tool_calls', 'STOP']);

function inputsKey(name, args) {
  return JSON.stringify([name, args], (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value
  );
}

function outcome(call, content) {
  return { role: 'tool', toolCallId: call.id, providerCallId: call.providerCallId, name: call.name, content };
}

function fallback(reason, tools, hasInternalCalls) {
  const evidence = tools.filter(call => call.status === 'executed').map(call => call.result?.summary).filter(Boolean);
  const message = {
    approval: 'Review the proposed change below to continue.',
    budget: 'I reached the AI usage limit before I could finish.',
    deadline: 'I ran out of time before completing the request.',
    limit: 'I reached the tool or context limit before completing the request.',
    provider: 'The AI provider could not finish the request.',
    incomplete: 'The model stopped before it could finish the request.'
  }[reason];
  return [...evidence, message].filter(Boolean).join('\n') || (hasInternalCalls ? 'Got it.' : 'I couldn’t finish that response.');
}

/**
 * Model calls use provider-neutral messages. Connectors handle validated execution.
 * A write request can only reach the approval callback during a chat run.
 */
export async function runTurn({ request, baseSystemPrompt = request.systemPrompt, runModel, registry, scope,
  stage, internalTool, signal, clearDraft }) {
  const priorDialogue = request.messages.slice(0, -1);
  const messages = request.messages.slice(-1);
  let systemPrompt = request.systemPrompt;
  const toolCalls = [];
  const internalCalls = [];
  const seen = new Map();
  const registeredTools = registry.declarations();
  const tokens = { input: 0, output: 0, cached: 0 };
  let cost = 0;
  let externalCalls = 0;
  let modelSteps = 0;
  let hasWriteRequest = false;
  let content = '';
  let reason = 'limit';

  for (let step = 0; step < LIMITS.maxModelStepsPerTurn; step++) {
    if (signal?.aborted) { reason = 'deadline'; break; }
    const remaining = LIMITS.maxOutputTokensPerTurn - tokens.output;
    let allowedTools = step === LIMITS.maxModelStepsPerTurn - 1 || externalCalls >= LIMITS.maxToolCallsPerTurn
      ? []
      : [...registeredTools, ...(internalTool && step === 0 ? [internalTool] : [])];
    if (remaining < 1) break;

    const makeRequest = () => ({ systemPrompt, messages: [...priorDialogue, ...messages], tools: allowedTools });
    let next = makeRequest();
    // Preserve the current request and its paired tool calls/results. Older dialogue
    // can be dropped to make room for new observations as this turn progresses.
    while (!fitsModelInput(next) && priorDialogue.length) {
      priorDialogue.shift();
      while (priorDialogue.length && priorDialogue[0].role !== 'user') priorDialogue.shift();
      next = makeRequest();
    }
    if (!fitsModelInput(next) && systemPrompt !== baseSystemPrompt) {
      systemPrompt = baseSystemPrompt;
      next = makeRequest();
    }
    if (!fitsModelInput(next) && allowedTools.length) {
      allowedTools = [];
      next = makeRequest();
    }
    if (!fitsModelInput(next)) break;

    let round;
    try {
      round = await runModel(next, remaining);
    } catch (error) {
      clearDraft?.();
      if (!modelSteps && !signal?.aborted) throw error;
      reason = signal?.aborted ? 'deadline' : error.status === 429 ? 'budget' : 'provider';
      break;
    }
    modelSteps++;
    for (const key of Object.keys(tokens)) tokens[key] += round.tokens[key];
    cost += round.cost;

    if (!normalFinishes.has(round.finishReason)) {
      // A truncated or blocked completion may contain incomplete tool arguments.
      clearDraft?.();
      reason = 'incomplete';
      break;
    }
    const calls = round.calls;
    if (calls.length === 0) {
      content = round.text;
      reason = 'answer';
      break;
    }
    if (step === 0 && calls.every(call => internalTool && call.name === internalTool.name) && round.text.trim()) {
      internalCalls.push(...calls.filter(call => call.arguments).slice(0, 3).map(call => call.arguments));
      content = round.text;
      reason = 'answer';
      break;
    }
    clearDraft?.();
    if (!allowedTools.length || calls.length > LIMITS.maxToolCallsPerTurn + 3) break;

    const transcript = [];
    let awaitingApproval = false;
    for (const call of calls) {
      if (signal?.aborted) break;

      if (internalTool && call.name === internalTool.name && step === 0) {
        if (call.arguments && internalCalls.length < 3) internalCalls.push(call.arguments);
        transcript.push(outcome(call, { status: 'received' }));
        continue;
      }

      const tool = registry.resolve(call.name);
      hasWriteRequest ||= Boolean(tool && tool.category !== 'read');
      if (externalCalls >= LIMITS.maxToolCallsPerTurn) {
        transcript.push(outcome(call, { error: 'Tool call limit reached.' }));
        continue;
      }
      externalCalls++;
      const signature = inputsKey(call.name, call.arguments ?? call.rawArguments ?? null);
      if (seen.has(signature)) {
        transcript.push(outcome(call, { repeated: true, previousResult: seen.get(signature) }));
        continue;
      }

      let result;
      const id = randomUUID();
      try {
        if (!tool) throw new ToolInputError('This action is unavailable in AI Brain.');
        if (tool.category === 'read') {
          const evidence = await registry.invoke(tool.name, call.arguments, scope);
          toolCalls.push({ id, name: tool.name, status: 'executed', arguments: call.arguments, result: evidence });
          result = { status: 'executed', evidence: toolEvidence(evidence) };
        } else {
          const action = await stage(tool.name, call.arguments);
          toolCalls.push(action);
          awaitingApproval = true;
          result = { status: 'pending_approval' };
        }
      } catch (error) {
        const detail = error instanceof ToolInputError ? error.message : 'The tool could not complete this request.';
        result = { status: 'failed', error: detail };
        toolCalls.push({ id, name: tool?.name ?? 'Unavailable action', status: 'failed', arguments: {}, result: { error: detail } });
      }
      seen.set(signature, result);
      transcript.push(outcome(call, result));
    }

    if (awaitingApproval) { reason = 'approval'; break; }
    if (signal?.aborted) { reason = 'deadline'; break; }
    messages.push({
      role: 'assistant', content: round.text, toolCalls: calls,
      ...(round.providerParts && { providerParts: round.providerParts })
    }, ...transcript);
  }

  return {
    content: content.trim() ? content : fallback(reason, toolCalls, internalCalls.length),
    toolCalls, internalCalls, hasWriteRequest, tokens, cost, modelSteps, reason
  };
}
