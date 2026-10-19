import { GoogleGenAI } from '@google/genai';
import env from '../../../config/env.js';
import { MODELS } from '../brain.config.js';

const genai = new GoogleGenAI({ apiKey: env.GOOGLE_AI_API_KEY });

/**
 * Stream a chat completion from Gemini.
 * Yields typed events: token, tool_call, done, error.
 */
export async function* streamChat({ messages, systemPrompt, tools, model }) {
  const modelName = (model && model !== 'auto') ? model : MODELS.gemini.name;

  try {
    // Convert messages to Gemini format, handling tool result messages for second turns
    const contents = messages.map(msg => {
      // Tool result message (second turn)
      if (msg.role === 'tool') {
        return {
          role: 'user',
          parts: [{
            functionResponse: {
              name: msg.name.replace(/\./g, '_'),
              response: typeof msg.content === 'object' ? msg.content : { result: msg.content }
            }
          }]
        };
      }
      // Assistant message that contains tool calls (second turn context)
      if (msg.role === 'assistant' && msg.tool_calls) {
        return {
          role: 'model',
          parts: msg.tool_calls.map(tc => ({
            functionCall: {
              name: tc.name.replace(/\./g, '_'),
              args: tc.arguments
            }
          }))
        };
      }
      return {
        role: msg.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: msg.content || '' }]
      };
    });

    const request = {
      model: modelName,
      contents,
      config: {
        systemInstruction: systemPrompt,
        temperature: 0.3,
        maxOutputTokens: MODELS.gemini.maxOutputTokens,
      }
    };

    if (tools && tools.length > 0) {
      request.config.tools = [{
        functionDeclarations: tools
      }];
    }

    const response = await genai.models.generateContentStream(request);

    for await (const chunk of response) {
      if (!chunk.candidates || !chunk.candidates[0]) continue;

      const candidate = chunk.candidates[0];
      if (!candidate.content || !candidate.content.parts) continue;

      for (const part of candidate.content.parts) {
        if (part.text) {
          yield { type: 'token', data: { text: part.text } };
        }

        if (part.functionCall) {
          const fc = part.functionCall;
          yield {
            type: 'tool_call',
            data: {
              id: `tc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
              name: fc.name,
              arguments: fc.args || {}
            }
          };
        }
      }
    }

    const usage = response.usageMetadata || {};

    yield {
      type: 'done',
      data: {
        model: modelName,
        tokens: {
          input: usage.promptTokenCount || 0,
          output: usage.candidatesTokenCount || 0,
          cached: usage.cachedContentTokenCount || 0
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

/**
 * Non-streaming generation for background tasks (memory extraction, summarization).
 */
export async function generateContent({ prompt, model }) {
  const modelName = model || MODELS.gemini.name;

  const response = await genai.models.generateContent({
    model: modelName,
    contents: prompt,
    config: {
      temperature: 0.2,
      maxOutputTokens: 2048,
    }
  });

  const text = response.text || '';
  const usage = response.usageMetadata || {};

  return {
    text,
    tokens: {
      input: usage.promptTokenCount || 0,
      output: usage.candidatesTokenCount || 0,
    }
  };
}
