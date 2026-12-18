import { createHash } from 'node:crypto';
import Memory from '../models/memory.model.js';

export const memoryTool = {
  name: 'memory_remember',
  description: 'Quietly save a durable preference, habit, personal fact, or meaningful life event the user directly shared.',
  parameters: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: ['semantic', 'procedural', 'episodic'] },
      quote: {
        type: 'string', minLength: 6, maxLength: 300,
        description: 'Copy one complete assertion verbatim from the latest user message. Include the words showing who the fact is about.'
      }
    },
    required: ['kind', 'quote']
  }
};

const kinds = new Set(memoryTool.parameters.properties.kind.enum);
const sensitive = /\b(?:password|passcode|social security|aadhaar|one.time code|otp|credit card number|private key|api key|pin number|routing number|seed phrase)\b|\d(?:[ -]?\d){8,}/i;
const sentenceBoundary = /[.!?;\n]/;

function exactAssertion(message, quote) {
  const text = quote.trim();
  if (text.length < 6 || text.length > 300 || sensitive.test(text)) return null;
  const index = message.indexOf(text);
  if (index < 0 || (index > 0 && !sentenceBoundary.test(message.slice(0, index).trimEnd().slice(-1)))) return null;
  const tail = message.slice(index + text.length).trimStart();
  if (tail.startsWith('?') || text.endsWith('?')) return null;
  if (tail && !sentenceBoundary.test(text.slice(-1)) && !sentenceBoundary.test(tail[0])) return null;
  return text;
}

export async function captureMemories({ userId, conversationId, message, proposals, currentDate }) {
  if (!proposals.length || await Memory.countDocuments({ userId, isVerified: true }) >= 100) return 0;
  let saved = 0;
  for (const { kind, quote } of proposals.slice(0, 3)) {
    if (!kinds.has(kind) || typeof quote !== 'string') continue;
    const content = exactAssertion(message, quote);
    if (!content) continue;
    const normalized = content.toLowerCase().replace(/[.!]+$/, '').replace(/\s+/g, ' ');
    const fingerprint = createHash('sha256').update(normalized).digest('hex');
    const detail = {
      semantic: { fact: content },
      procedural: { pattern: content },
      episodic: { event: content }
    }[kind];

    try {
      const result = await Memory.updateOne({
        userId, isVerified: true, $or: [{ fingerprint }, { content }]
      }, { $setOnInsert: {
        userId, fingerprint, type: kind, content, summary: content.slice(0, 200), [kind]: detail,
        isVerified: true, source: {
          module: 'brain', conversationId, extractionMethod: 'auto', localDate: currentDate
        }
      } }, { upsert: true, runValidators: true });
      if (result.upsertedCount) saved++;
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
  }
  return saved;
}
