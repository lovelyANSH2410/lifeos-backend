import { searchMemoriesByText } from './service.js';
import Memory from '../models/memory.model.js';
import { LIMITS } from '../brain.config.js';

/**
 * Retrieve relevant memories for the current turn.
 *
 * Strategy (MVP — text search only):
 * 1. Text search for keyword matches against user's message
 * 2. Always include high-confidence semantic memories (user facts)
 * 3. Include recent episodic memories (last 7 days)
 * 4. Merge, deduplicate, rank by relevance
 */
export async function retrieveMemories(userId, currentMessage) {
  const limit = LIMITS.maxMemoriesPerTurn;
  const results = [];

  // 1. Text search for keyword matches
  if (currentMessage && currentMessage.trim().length > 3) {
    try {
      const textMatches = await searchMemoriesByText(userId, currentMessage, limit);
      results.push(...textMatches);
    } catch (e) {
      // Text search may fail if no text index or empty query — continue silently
    }
  }

  // 2. Always include top semantic memories (user facts)
  const semanticDefaults = await Memory.find({
    userId,
    type: 'semantic',
    confidence: { $gte: 0.7 }
  })
    .sort({ confidence: -1 })
    .limit(5)
    .lean();

  results.push(...semanticDefaults);

  // 3. Recent episodic memories (last 7 days)
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const recentEpisodic = await Memory.find({
    userId,
    type: 'episodic',
    'episodic.date': { $gte: sevenDaysAgo }
  })
    .sort({ 'episodic.date': -1 })
    .limit(3)
    .lean();

  results.push(...recentEpisodic);

  // 4. Deduplicate by _id
  const seen = new Set();
  const unique = [];
  for (const mem of results) {
    const id = mem._id.toString();
    if (!seen.has(id)) {
      seen.add(id);
      unique.push(mem);
    }
  }

  // 5. Update access counts (async, non-blocking)
  const memoryIds = unique.map(m => m._id);
  Memory.updateMany(
    { _id: { $in: memoryIds } },
    { $inc: { accessCount: 1 }, $set: { lastAccessedAt: new Date() } }
  ).catch(() => {});

  // 6. Return top N
  return unique.slice(0, limit);
}

/**
 * Format memories for injection into system prompt.
 */
export function formatMemoriesForPrompt(memories) {
  if (!memories || memories.length === 0) return '';

  const lines = ['## What you know about this user'];

  for (const mem of memories) {
    if (mem.type === 'semantic' && mem.semantic) {
      lines.push(`- ${mem.semantic.fact}`);
    } else if (mem.type === 'episodic' && mem.episodic) {
      const date = mem.episodic.date ? new Date(mem.episodic.date).toLocaleDateString() : 'recently';
      lines.push(`- ${mem.episodic.event} (${date})`);
    } else if (mem.type === 'procedural' && mem.procedural) {
      lines.push(`- ${mem.procedural.pattern}`);
    } else {
      lines.push(`- ${mem.summary || mem.content}`);
    }
  }

  return lines.join('\n');
}
