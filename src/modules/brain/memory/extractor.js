import { generateContent } from '../providers/gemini.provider.js';
import { createMemory } from './service.js';

const EXTRACTION_PROMPT = `You are a memory extraction system. Given a conversation turn, extract any memorable facts about the user or their life.

Extract ONLY facts that are:
- Stable (won't change in days — preferences, habits, identity, relationships)
- Specific (not generic statements)
- Useful for future conversations

Return a JSON array. Each item has:
- type: "episodic" | "semantic" | "procedural"
- content: Natural language description of the memory
- For episodic: { event, date, location?, people? }
- For semantic: { fact, category }
- For procedural: { pattern, frequency }

Return [] if nothing memorable.

Example inputs and outputs:

Input: "User: Spent 500 on pizza yesterday" (tool created a transaction)
Output: [{ "type": "episodic", "content": "Spent ₹500 on pizza", "episodic": { "event": "spent ₹500 on pizza", "date": "yesterday" } }]

Input: "User: I'm a software engineer who works with React"
Output: [{ "type": "semantic", "content": "Software engineer, works with React", "semantic": { "fact": "Software engineer who works with React", "category": "profession" } }]

Input: "User: What's the weather today?"
Output: []`;

/**
 * Extract memories from a conversation turn.
 * Runs async — failures don't affect the user experience.
 */
export async function extractMemories(userId, userMessage, assistantResponse, conversationId, toolCalls = []) {
  try {
    let turnContext = `User: ${userMessage}\nAssistant: ${assistantResponse}`;

    if (toolCalls.length > 0) {
      turnContext += `\nTools used: ${toolCalls.map(tc => `${tc.name}(${JSON.stringify(tc.arguments)})`).join(', ')}`;
    }

    const prompt = `${EXTRACTION_PROMPT}\n\n---\n\nExtract memories from this turn:\n\n${turnContext}\n\nReturn JSON array:`;

    const result = await generateContent({ prompt });

    let memories = [];
    try {
      let text = result.text.trim();
      if (text.startsWith('```')) {
        text = text.replace(/```json?\n?/g, '').replace(/```$/g, '').trim();
      }
      memories = JSON.parse(text);
      if (!Array.isArray(memories)) memories = [memories];
    } catch (parseError) {
      return [];
    }

    const saved = [];
    for (const mem of memories) {
      if (!mem.type || !mem.content) continue;

      const memoryData = {
        type: mem.type,
        content: mem.content,
        summary: mem.content.slice(0, 200),
        source: {
          module: toolCalls[0]?.name?.split('.')[0] || 'brain',
          conversationId,
          extractionMethod: 'auto'
        },
        confidence: 0.7,
        [mem.type]: mem[mem.type] || {}
      };

      if (mem.type === 'episodic' && mem.episodic?.date) {
        memoryData.episodic.date = parseRelativeDate(mem.episodic.date);
      }

      try {
        const created = await createMemory(userId, memoryData);
        saved.push(created);
      } catch (e) {
        // Duplicate or validation error — skip
      }
    }

    return saved;
  } catch (error) {
    return [];
  }
}

function parseRelativeDate(dateStr) {
  if (!dateStr) return new Date();

  const now = new Date();
  const lower = dateStr.toLowerCase().trim();

  if (lower === 'today') return now;
  if (lower === 'yesterday') {
    const d = new Date(now);
    d.setDate(d.getDate() - 1);
    return d;
  }

  const parsed = new Date(dateStr);
  if (!isNaN(parsed.getTime())) return parsed;

  return now;
}
