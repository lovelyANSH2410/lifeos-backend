import DiaryEntry from '../../diary/diary.model.js';
import * as diaryService from '../../diary/diary.service.js';
import * as transactionService from '../../money/transactions/transaction.service.js';
import Trip from '../../trips/trip.model.js';
import { searchTripRecords } from '../../trips/trip.service.js';
import { dayBoundary } from '../calendar.js';
import { ToolInputError } from './schema.js';

const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export async function findTrip(userId, name) {
  const search = escapeRegex(name.trim());
  const exact = new RegExp(`^${search}$`, 'i');
  const match = filters => Trip.find({ userId, ...filters }).select('title location startDate endDate').limit(6).lean();
  let trips = await match({ title: exact });
  if (!trips.length) trips = await match({ 'location.city': exact });
  if (!trips.length) {
    const partial = new RegExp(search, 'i');
    trips = await match({ $or: [{ title: partial }, { 'location.city': partial }] });
  }
  return trips;
}

export function diaryRecord(entry) {
  const { _id, title, content, mood, entryDate, isPinned } = entry;
  return { _id, title, content: content.slice(0, 600), excerpt: content.length > 600, mood, entryDate, isPinned };
}

export async function executeTool(name, userId, args, context) {
  const { timeZone, confirmedAction, currency } = context;
  const start = day => dayBoundary(day, timeZone);
  const end = day => dayBoundary(day, timeZone, true);
  switch (name) {
    case 'diary.create': {
      const entry = await diaryService.createDiaryEntry(userId, {
        ...args, entryDate: start(args.entryDate)
      }, [], { recordId: confirmedAction._id });
      return { data: diaryRecord(entry), summary: 'Saved journal entry.' };
    }
    case 'diary.list': {
      const { entries, pagination } = await diaryService.getDiaryEntries(userId, {
        mood: args.mood, fromDate: start(args.fromDate), toDate: end(args.toDate), limit: args.limit ?? 5
      });
      return {
        data: entries.map(diaryRecord), pagination, filters: args,
        summary: `Showing ${entries.length} of ${pagination.total} matching journal entries.`
      };
    }
    case 'diary.get': {
      const entry = await diaryService.getDiaryEntryById(args.entryId, userId).catch(error => {
        if (error.name !== 'Error') throw error;
        throw new ToolInputError('This journal entry is unavailable.');
      });
      return { data: diaryRecord(entry), summary: 'Found journal entry.' };
    }
    case 'diary.archive': {
      const entry = await diaryService.archiveDiaryEntry(args.entryId, userId, { preserveImages: true });
      return { data: { _id: entry._id, title: entry.title }, summary: 'Archived journal entry.' };
    }
    case 'money.create': {
      const entry = await transactionService.createTransaction(userId, {
        ...args, date: start(args.date), source: 'AI Brain'
      }, { recordId: confirmedAction._id, tripId: confirmedAction.tripId });
      return transactionReceipt(entry, currency);
    }
    case 'money.link_trip': {
      const expense = await transactionService.linkExpenseToTrip(
        userId, args.transactionId, confirmedAction.tripId, confirmedAction.recordUpdatedAt
      );
      if (!expense) throw new ToolInputError('The expense has changed. Ask for a new proposal.');
      return { ...transactionReceipt(expense, currency), summary: 'Linked expense to trip.' };
    }
    case 'money.list': {
      const { startDate, endDate, ...filters } = args;
      const { records, totals } = await transactionService.getTransactionEvidence(userId, {
        ...filters, startDate: start(startDate), endDate: end(endDate)
      });
      return transactionResult(records, totals, args, currency);
    }
    case 'trips.search': {
      const todayStart = start(context.currentDate);
      const tomorrowStart = new Date(Number(end(context.currentDate)) + 1);
      const trips = await searchTripRecords(userId, { ...args, todayStart, tomorrowStart });
      const [first] = trips;
      const summary = first && args.period === 'past' && args.limit === 1
        ? `Latest recorded past trip: ${first.title} in ${first.location.city}, ${first.location.country}.`
        : trips.length ? `Showing ${trips.length} recorded trip(s).` : 'No matching trips are recorded in LifeOS.';
      return { trips, period: args.period, summary };
    }
    case 'money.trip_spending': {
      if (!args.tripId && !args.tripName) throw new ToolInputError('Provide the trip title or use the trip search result.');
      const trips = args.tripId
        ? await Trip.find({ _id: args.tripId, userId }).select('title location startDate endDate').limit(1).lean()
        : await findTrip(userId, args.tripName);
      if (trips.length !== 1) {
        return {
          trips,
          summary: trips.length
            ? 'More than one trip matches. Which trip title or destination did you mean?'
            : 'No trip matches that title or destination.'
        };
      }
      const [trip] = trips;
      const { records, totals } = await transactionService.getTransactionEvidence(userId, {
        tripId: trip._id, type: 'expense'
      });
      return { ...transactionResult(records, totals, { type: 'expense' }, currency, trip.title), trip };
    }
    default:
      throw new Error('Unknown action.');
  }
}

function transactionResult(records, totals, filters, currency, tripTitle) {
  const total = totals.reduce((count, group) => count + group.count, 0);
  const format = amount => new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(amount);
  const expense = totals.find(group => group._id === 'expense')?.amount ?? 0;
  const income = totals.find(group => group._id === 'income')?.amount ?? 0;
  const lines = [];
  if (tripTitle) lines.push(`${tripTitle}: ${format(expense)} across ${total} linked expense(s).`);
  else {
    if (filters.type !== 'income') lines.push(`Expenses: ${format(expense)}.`);
    if (filters.type !== 'expense') lines.push(`Income: ${format(income)}.`);
  }
  if (tripTitle) lines.push('Only transactions linked to this trip are included.');
  lines.push(`Showing ${records.length} of ${total} matching transactions.`);
  return { data: records, totals, total, filters, currency, summary: lines.join(' ') };
}

function transactionReceipt(entry, currency) {
  const { _id, amount, type, category, date, note, tripId } = entry;
  return { data: { _id, amount, type, category, date, note, tripId }, currency, summary: 'Saved transaction.' };
}

export async function recoverReceipt(action, currency) {
  switch (action.name) {
    case 'diary.create': {
      const entry = await DiaryEntry.findOne({ _id: action._id, userId: action.userId }).lean();
      return entry && { data: diaryRecord(entry), summary: 'Saved journal entry.' };
    }
    case 'diary.archive': {
      const entry = await DiaryEntry.findOne({
        _id: action.arguments.entryId, userId: action.userId, isArchived: true
      }).select('title').lean();
      return entry && { data: entry, summary: 'Archived journal entry.' };
    }
    case 'money.create': {
      const entry = await transactionService.getTransactionById(action.userId, action._id);
      return entry && transactionReceipt(entry, currency);
    }
    case 'money.link_trip': {
      const expense = await transactionService.getTransactionById(action.userId, action.arguments.transactionId);
      return expense && String(expense.tripId) === String(action.tripId)
        ? { ...transactionReceipt(expense, currency), summary: 'Linked expense to trip.' } : null;
    }
    default:
      return null;
  }
}
