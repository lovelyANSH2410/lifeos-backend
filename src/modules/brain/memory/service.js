import Memory from '../models/memory.model.js';

export async function createMemory(userId, memoryData) {
  const memory = await Memory.create({
    userId,
    type: memoryData.type,
    content: memoryData.content,
    summary: memoryData.summary,
    [memoryData.type]: memoryData[memoryData.type],
    source: memoryData.source,
    confidence: memoryData.confidence || 0.8,
    tags: memoryData.tags || []
  });
  return memory;
}

export async function getMemoriesByUser(userId, { type, limit = 50, skip = 0 } = {}) {
  const query = { userId };
  if (type) query.type = type;
  return Memory.find(query)
    .sort({ relevanceScore: -1, updatedAt: -1 })
    .limit(limit)
    .skip(skip)
    .lean();
}

export async function updateMemoryAccess(memoryId) {
  return Memory.findByIdAndUpdate(memoryId, {
    $inc: { accessCount: 1 },
    $set: { lastAccessedAt: new Date() }
  }, { new: true });
}

export async function deleteMemory(memoryId, userId) {
  return Memory.findOneAndDelete({ _id: memoryId, userId });
}

export async function getMemoryCount(userId) {
  return Memory.countDocuments({ userId });
}

export async function searchMemoriesByText(userId, searchText, limit = 10) {
  return Memory.find({
    userId,
    $text: { $search: searchText }
  }, {
    score: { $meta: 'textScore' }
  })
    .sort({ score: { $meta: 'textScore' } })
    .limit(limit)
    .lean();
}
