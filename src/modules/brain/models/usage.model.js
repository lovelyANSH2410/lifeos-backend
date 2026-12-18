import mongoose from 'mongoose';

const usageSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  date: { type: String, required: true },
  turns: { type: Number, default: 0 },
  totalInputTokens: { type: Number, default: 0 },
  liveSeconds: { type: Number, default: 0 },
  totalOutputTokens: { type: Number, default: 0 },
  cachedTokens: { type: Number, default: 0 },
  reservedCost: { type: Number, default: 0 },
  totalCost: { type: Number, default: 0 },
  models: { type: mongoose.Schema.Types.Mixed, default: {} },
  toolCalls: { type: Number, default: 0 },
  memoriesExtracted: { type: Number, default: 0 }
}, { timestamps: true });

usageSchema.index({ userId: 1, date: 1 }, { unique: true });

const Usage = mongoose.model('BrainUsage', usageSchema);
export default Usage;
