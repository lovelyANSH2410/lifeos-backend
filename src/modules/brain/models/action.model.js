import mongoose from 'mongoose';

const actionSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, required: true },
  conversationId: { type: mongoose.Schema.Types.ObjectId, required: true },
  liveSessionId: String,
  name: { type: String, required: true },
  arguments: { type: mongoose.Schema.Types.Mixed, required: true },
  status: {
    type: String, enum: ['pending', 'executing', 'executed', 'failed', 'cancelled'], default: 'pending'
  },
  expiresAt: { type: Date, required: true },
  connectorState: mongoose.Schema.Types.Mixed,
  tripId: mongoose.Schema.Types.ObjectId,
  recordUpdatedAt: Date,
  targetLabel: String,
  verification: mongoose.Schema.Types.Mixed,
  result: mongoose.Schema.Types.Mixed
}, { timestamps: true });

actionSchema.index({ userId: 1, conversationId: 1 });

export default mongoose.model('BrainAction', actionSchema);
