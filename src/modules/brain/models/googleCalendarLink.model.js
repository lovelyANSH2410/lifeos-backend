import mongoose from 'mongoose';

// A single user-owned document lets disconnect invalidate both the grant and any in-flight authorization.
const googleCalendarLinkSchema = new mongoose.Schema({
  _id: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  grant: {
    refresh: String,
    id: String,
    reconnect: Boolean
  },
  authorization: {
    stateHash: String,
    ticketHash: String,
    verifier: String,
    code: String,
    phase: { type: String, enum: ['started', 'returned', 'exchanging'] },
    expiresAt: Date
  }
}, { timestamps: true });

googleCalendarLinkSchema.index({ 'authorization.stateHash': 1 }, { unique: true, sparse: true });

export default mongoose.model('BrainGoogleCalendarLink', googleCalendarLinkSchema);
