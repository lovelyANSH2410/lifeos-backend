import mongoose from 'mongoose';

const brainStateSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    unique: true
  },

  activeGoals: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Goal' }],
  currentFocus: String,
  openTasks: [{ type: mongoose.Schema.Types.ObjectId }],

  recentModules: [{
    module: String,
    lastAccessed: Date,
    accessCount: { type: Number, default: 1 }
  }],

  lastConversationSummary: String,
  lastInteractionAt: Date,

  preferences: {
    responseLength: { type: String, enum: ['concise', 'detailed', 'auto'], default: 'auto' },
    confirmWrites: { type: Boolean, default: true },
    defaultModel: { type: String, enum: ['auto', 'gemini'], default: 'auto' },
    proactiveNotifications: { type: Boolean, default: true },
    timezone: { type: String, default: 'Asia/Kolkata' },
    currency: { type: String, default: 'INR' }
  },

  patterns: [{
    pattern: String,
    confidence: { type: Number, min: 0, max: 1 },
    lastObserved: Date,
    observationCount: { type: Number, default: 1 }
  }],

  totalConversations: { type: Number, default: 0 },
  totalToolCalls: { type: Number, default: 0 },
  totalTokensUsed: { type: Number, default: 0 },
  totalCost: { type: Number, default: 0 }
}, { timestamps: true });

const BrainState = mongoose.model('BrainState', brainStateSchema);
export default BrainState;
