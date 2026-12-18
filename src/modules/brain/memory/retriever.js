import Memory from '../models/memory.model.js';

const usable = { isVerified: true, 'source.extractionMethod': { $in: ['auto', 'explicit'] } };
const fields = { content: 1, type: 1, 'source.localDate': 1 };

export async function retrieveMemories(userId, message) {
  const [matching, stable] = await Promise.all([
    Memory.find(
      { userId, ...usable, $text: { $search: message.slice(0, 500) } },
      { ...fields, score: { $meta: 'textScore' } }
    ).sort({ score: { $meta: 'textScore' } }).limit(5).lean().catch(() => []),
    Memory.find({ userId, ...usable, type: { $in: ['semantic', 'procedural'] } })
      .select(fields).sort({ updatedAt: -1 }).limit(3).lean()
  ]);
  return Array.from(new Map([...matching, ...stable].map(memory => [String(memory._id), memory])).values()).slice(0, 5);
}
