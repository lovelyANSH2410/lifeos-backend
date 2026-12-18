import mongoose from 'mongoose';

const memorySchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  type: {
    type: String,
    enum: ['episodic', 'semantic', 'procedural'],
    required: true,
    index: true
  },

  content: { type: String, required: true },
  fingerprint: String,
  summary: { type: String, maxlength: 200 },

  episodic: {
    event: String,
    location: String,
    people: [String],
    date: Date,
    emotionalValence: { type: Number, min: -1, max: 1 },
    relatedModule: String,
    relatedRecordId: mongoose.Schema.Types.ObjectId
  },
  semantic: {
    fact: String,
    category: String,
    confidence: { type: Number, min: 0, max: 1 }
  },
  procedural: {
    pattern: String,
    frequency: String,
    lastObserved: Date,
    observationCount: { type: Number, default: 1 }
  },

  source: {
    module: String,
    recordId: mongoose.Schema.Types.ObjectId,
    conversationId: mongoose.Schema.Types.ObjectId,
    localDate: String,
    extractionMethod: { type: String, enum: ['auto', 'explicit', 'inferred'] }
  },

  accessCount: { type: Number, default: 0 },
  lastAccessedAt: Date,
  relevanceScore: { type: Number, default: 1.0 },

  confidence: { type: Number, min: 0, max: 1, default: 0.8 },
  isVerified: { type: Boolean, default: false },
  expiresAt: Date,
  tags: [String]
}, { timestamps: true });

memorySchema.index({ userId: 1, type: 1, relevanceScore: -1 });
memorySchema.index({ userId: 1, tags: 1 });
memorySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
memorySchema.index({ content: 'text', summary: 'text' });
memorySchema.index({ userId: 1, fingerprint: 1 }, {
  unique: true, partialFilterExpression: { fingerprint: { $type: 'string' } }
});

const Memory = mongoose.model('Memory', memorySchema);
export default Memory;
