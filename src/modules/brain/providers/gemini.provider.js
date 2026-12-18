import { randomUUID } from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import env from '../../../config/env.js';
import { MODELS } from '../brain.config.js';

const genai = new GoogleGenAI({ apiKey: env.GOOGLE_AI_API_KEY });

function buildContents(messages) {
  const contents = [];
  for (const message of messages) {
    if (message.role === 'tool') {
      const part = { functionResponse: {
        ...(message.providerCallId && { id: message.providerCallId }),
        name: message.name,
        response: message.content
      } };
      const previous = contents.at(-1);
      // Gemini expects the responses to a batch in one user content item.
      if (previous?.parts[0]?.functionResponse) previous.parts.push(part);
      else contents.push({ role: 'user', parts: [part] });
    } else {
      contents.push({
        role: message.role === 'assistant' ? 'model' : 'user',
        // Keep Gemini's signed parts intact when sending results back.
        parts: message.providerParts ?? [{ text: message.content }]
      });
    }
  }
  return contents;
}

export async function* streamChat({ messages, systemPrompt, tools, model = MODELS.gemini.name, maxOutputTokens, signal }) {
  try {
    const request = {
      model,
      contents: buildContents(messages),
      config: {
        systemInstruction: systemPrompt, temperature: 0.3, maxOutputTokens,
        thinkingConfig: { thinkingBudget: 0 },
        abortSignal: signal,
        // The SDK normalizes schema types in place. Keep the shared tool schemas intact.
        ...(tools.length && { tools: [{ functionDeclarations: structuredClone(tools) }] })
      }
    };

    const stream = await genai.models.generateContentStream(request);
    const providerParts = [];
    let usage;
    let finishReason;
    for await (const chunk of stream) {
      usage = chunk.usageMetadata || usage;
      const candidate = chunk.candidates?.[0];
      finishReason = candidate?.finishReason ?? finishReason;
      for (const part of candidate?.content?.parts ?? []) {
        providerParts.push(part);
        if (part.text && !part.thought) yield { type: 'token', data: { text: part.text } };
        if (part.functionCall) {
          const { id, name, args } = part.functionCall;
          yield { type: 'tool_call', data: {
            id: id ?? randomUUID(), providerCallId: id, name, arguments: args ?? {}
          } };
        }
      }
    }

    yield { type: 'done', data: {
      providerParts, finishReason,
      tokens: {
        input: usage?.promptTokenCount || 0,
        output: (usage?.candidatesTokenCount || 0) + (usage?.thoughtsTokenCount || 0),
        cached: usage?.cachedContentTokenCount || 0
      }
    } };
  } catch (error) {
    yield { type: 'error', data: { message: error.message, code: error.code } };
  }
}
