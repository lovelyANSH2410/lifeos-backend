import mongoose from 'mongoose';

const messageSchema = new mongoose.Schema({
  role: {
    type: String,
    enum: ['user', 'assistant', 'system', 'tool'],
    required: true
  },
  content: String,
  source: { type: String, enum: ['live'] },

  toolCalls: [{
    id: String,
    name: String,
    arguments: mongoose.Schema.Types.Mixed,
    status: {
      type: String,
      enum: ['pending', 'confirmed', 'executing', 'executed', 'failed', 'cancelled', 'expired'],
      default: 'pending'
    },
    result: mongoose.Schema.Types.Mixed,
    expiresAt: Date,
    category: String,
    confirmationPhrase: String,
    targetLabel: String,
    verification: {
      risk: { type: String, enum: ['low', 'medium', 'high', 'critical'] },
      warnings: [String],
      confidence: Number
    }
  }],

  toolResult: {
    toolCallId: String,
    content: String,
    isError: Boolean
  },

  model: String,
  tokens: {
    input: Number,
    output: Number,
    cached: Number
  },
  cost: Number,
  memoriesUsed: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Memory' }],
  modelSteps: Number,
  stopReason: String,
  latencyMs: Number
}, { timestamps: true });

const conversationSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  title: { type: String, maxlength: 200 },
  messages: [messageSchema],
  summary: String,
  totalTokens: { type: Number, default: 0 },
  totalCost: { type: Number, default: 0 },
  lastModel: String
}, { timestamps: true });

conversationSchema.index({ userId: 1, updatedAt: -1 });

const Conversation = mongoose.model('Conversation', conversationSchema);
export default Conversation;
