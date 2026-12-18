import { getTransactionById } from '../../money/transactions/transaction.service.js';
import DiaryEntry from '../../diary/diary.model.js';
import { findTrip } from './dispatcher.js';
import { ToolInputError } from './schema.js';

export async function verifyToolCall(tool, userId, args, { tripId: expectedTripId, recordUpdatedAt: expectedRecordUpdatedAt } = {}) {
  const { name, risk } = tool;
  const verification = { risk, warnings: [] };
  let targetLabel;
  let tripId;
  let recordUpdatedAt;
  if (name === 'money.create' && Math.abs(args.amount - Math.round(args.amount * 100) / 100) > 1e-8) {
    throw new ToolInputError('Enter an amount with up to two decimal places.');
  }
  if (name === 'diary.create') {
    const similar = await DiaryEntry.exists({
      userId, isArchived: false, content: args.content,
      createdAt: { $gte: new Date(Date.now() - 86400000) }
    });
    if (similar) verification.warnings.push('A matching journal entry was saved in the last 24 hours.');
  }
  if (name === 'diary.archive') {
    const entry = await DiaryEntry.findOne({ _id: args.entryId, userId, isArchived: false }).select('title content');
    if (!entry) throw new ToolInputError('This journal entry is no longer available.');
    targetLabel = entry.title || entry.content.slice(0, 90);
    verification.warnings.push('This entry will move out of your journal.');
  }
  if (['money.create', 'money.link_trip'].includes(name) && args.tripName) {
    const trips = await findTrip(userId, args.tripName);
    if (trips.length !== 1) throw new ToolInputError('Provide the unique title of an existing trip to link this expense.');
    [tripId, targetLabel] = [trips[0]._id, trips[0].title];
    if (expectedTripId && String(expectedTripId) !== String(tripId)) {
      throw new ToolInputError('The matching trip has changed. Ask for a new proposal.');
    }
  }
  if (name === 'money.link_trip') {
    const expense = await getTransactionById(userId, args.transactionId);
    if (!expense || expense.type !== 'expense') throw new ToolInputError('This expense is unavailable.');
    recordUpdatedAt = expense.updatedAt;
    if (expectedRecordUpdatedAt && +expectedRecordUpdatedAt !== +recordUpdatedAt) {
      throw new ToolInputError('The expense has changed. Ask for a new proposal.');
    }
    if (expense.tripId && String(expense.tripId) !== String(tripId)) {
      verification.warnings.push('This expense is already linked to a different trip.');
    }
    targetLabel = `${expense.note || expense.category} (${expense.amount}) → ${targetLabel}`;
  }
  return { targetLabel, tripId, recordUpdatedAt, verification };
}
