import { randomUUID } from 'node:crypto';
import OpenAI from 'openai';
import env from '../../../config/env.js';
import { MODELS } from '../brain.config.js';

let openai = null;

function getClient() {
  if (!openai) {
    openai = new OpenAI({ apiKey: env.OPENAI_API_KEY, maxRetries: 0, timeout: 30000 });
  }
  return openai;
}

/**
 * Stream a chat completion from OpenAI.
 * Yields typed events matching the Gemini provider interface: token, tool_call, done, error.
 */
export async function* streamChat({ messages, systemPrompt, tools, model, maxOutputTokens, signal }) {
  const modelName = model || MODELS.openai.name;

  try {
    // Convert messages to OpenAI format, handling tool result messages for second turns
    const openaiMessages = [
      { role: 'system', content: systemPrompt },
      ...messages.map(msg => {
        // Tool result message (second turn)
        if (msg.role === 'tool') {
          return {
            role: 'tool',
            tool_call_id: msg.toolCallId,
            content: typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content)
          };
        }
        // Assistant message that contains tool calls (second turn context)
        if (msg.role === 'assistant' && msg.toolCalls) {
          return {
            role: 'assistant',
            content: msg.content || null,
            tool_calls: msg.toolCalls.map(tc => ({
              id: tc.id,
              type: 'function',
              function: {
                name: tc.name,
                arguments: tc.rawArguments ?? JSON.stringify(tc.arguments)
              }
            }))
          };
        }
        return {
          role: msg.role === 'model' ? 'assistant' : msg.role,
          content: msg.content || ''
        };
      })
    ];

    // Convert tools to OpenAI function calling format
    const openaiTools = tools?.map(tool => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters
      }
    })) || [];

    const request = {
      model: modelName,
      messages: openaiMessages,
      stream: true,
      stream_options: { include_usage: true },
      temperature: 0.3,
      max_tokens: maxOutputTokens,
    };

    if (openaiTools.length > 0) {
      request.tools = openaiTools;
    }

    const stream = await getClient().chat.completions.create(request, { signal });

    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let cachedTokens = 0;
    let finishReason;

    // Accumulate tool call arguments across chunks (OpenAI streams them incrementally)
    const pendingToolCalls = {};

    for await (const chunk of stream) {
      const choice = chunk.choices?.[0];

      // Usage arrives in the final chunk (stream_options.include_usage)
      if (chunk.usage) {
        totalInputTokens = chunk.usage.prompt_tokens || 0;
        totalOutputTokens = chunk.usage.completion_tokens || 0;
        cachedTokens = chunk.usage.prompt_tokens_details?.cached_tokens || 0;
      }

      if (!choice) continue;

      finishReason = choice.finish_reason ?? finishReason;
      const delta = choice.delta;

      // Text content
      if (delta?.content) {
        yield { type: 'token', data: { text: delta.content } };
      }

      // Tool calls — accumulate by index since args arrive in fragments
      if (delta?.tool_calls) {
        for (const tc of delta.tool_calls) {
          const idx = tc.index ?? 0;
          if (!pendingToolCalls[idx]) {
            pendingToolCalls[idx] = { id: '', name: '', arguments: '' };
          }
          if (tc.id) pendingToolCalls[idx].id = tc.id;
          if (tc.function?.name) pendingToolCalls[idx].name = tc.function.name;
          if (tc.function?.arguments) pendingToolCalls[idx].arguments += tc.function.arguments;
        }
      }
    }

    for (const call of Object.values(pendingToolCalls)) {
      if (!call.name) continue;
      let args;
      try {
        args = JSON.parse(call.arguments || '{}');
      } catch {
        // Return an invalid-arguments result so the model can repair the call.
      }
      yield { type: 'tool_call', data: {
        id: call.id || randomUUID(), name: call.name,
        arguments: args, rawArguments: call.arguments || '{}'
      } };
    }

    yield {
      type: 'done',
      data: {
        finishReason,
        tokens: {
          input: totalInputTokens,
          output: totalOutputTokens,
          cached: cachedTokens
        }
      }
    };

  } catch (error) {
    yield {
      type: 'error',
      data: { message: error.message, code: error.code }
    };
  }
}
