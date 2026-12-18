import DiaryEntry from '../../diary/diary.model.js';
import { createDiaryEntry } from '../../diary/diary.service.js';
import Trip from '../../trips/trip.model.js';
import { calculateTripStatus, createTrip } from '../../trips/trip.service.js';
import Idea from '../../ideas/idea.model.js';
import { createIdea } from '../../ideas/idea.service.js';
import WatchItem from '../../watch/watch.model.js';
import { createWatchItem } from '../../watch/watch.service.js';
import GiftIdea from '../../gifting/gifting.model.js';
import { createGiftIdea } from '../../gifting/gifting.service.js';
import Subscription from '../../subscriptions/subscription.model.js';
import { createSubscription } from '../../subscriptions/subscription.service.js';
import Transaction from '../../money/transactions/transaction.model.js';
import { createTransaction } from '../../money/transactions/transaction.service.js';
import Income from '../../money/income/income.model.js';
import { createIncome } from '../../money/income/income.service.js';
import FixedExpense from '../../money/fixedExpenses/fixedExpense.model.js';
import { createFixedExpense } from '../../money/fixedExpenses/fixedExpense.service.js';
import Fund from '../../money/funds/fund.model.js';
import { createFund } from '../../money/funds/fund.service.js';
import Debt from '../../money/debts/debt.model.js';
import { createDebt } from '../../money/debts/debt.service.js';
import WishlistItem from '../../money/wishlist/wishlist.model.js';
import { createWishlistItem } from '../../money/wishlist/wishlist.service.js';
import VaultItem from '../../vault/vault.model.js';
import VaultDocument from '../../vaultDocuments/vaultDocument.model.js';
import { ToolInputError } from '../tools/schema.js';
import { dayBoundary } from '../calendar.js';

const text = (maxLength, minLength = 0) => ({ type: 'string', minLength, maxLength });
const title = text(150, 1);
const money = { type: 'number', minimum: 0, maximum: 1e12 };
const positiveMoney = { ...money, minimum: 0.01 };
const integer = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const oneOf = (...values) => ({ type: 'string', enum: values });
const date = { type: 'string', format: 'date' };
const flag = { type: 'boolean' };
const currencyCode = { type: 'string', pattern: '^[A-Z]{3}$' };
const month = { type: 'string', pattern: '^\\d{4}-(0[1-9]|1[0-2])$' };
const list = text(250);
const cycle = oneOf('monthly', 'yearly');
const withFiles = (create, files) => (userId, values, options) => create(userId, values, files, options);
const parseList = value => value.split(',').map(item => item.trim()).filter(Boolean);

const journalFields = {
  title: text(120), content: text(5000, 1),
  mood: oneOf('calm', 'happy', 'energetic', 'sad', 'nostalgic', 'stressed', 'grateful', 'neutral'),
  entryDate: date, isPinned: flag
};
const transactionFields = {
  amount: positiveMoney, type: oneOf('expense', 'income'),
  category: oneOf('food', 'travel', 'shopping', 'entertainment', 'health', 'misc'), date, note: text(500)
};
const tripFields = {
  title: text(100, 1), city: text(100, 1), country: text(100, 1), startDate: date, endDate: date,
  estimatedBudget: money, currency: currencyCode, notes: text(2000), isPinned: flag
};
const ideaFields = {
  title, content: text(5000, 1), type: oneOf('curiosity', 'learning', 'idea', 'inspiration', 'news', 'question', 'random'),
  source: oneOf('youtube', 'instagram', 'article', 'book', 'conversation', 'random'), link: text(1000),
  tags: list, status: oneOf('inbox', 'saved', 'explored'), revisitAt: date
};
const watchFields = {
  title, description: text(1000), type: oneOf('movie', 'series', 'documentary', 'anime', 'short'),
  status: oneOf('planned', 'watching', 'watched'), platforms: list, isFavorite: flag,
  rating: { type: 'number', minimum: 1, maximum: 5 }, moodTags: list, notes: text(1000),
  currentSeason: integer(1, 10_000), currentEpisode: integer(1, 10_000)
};
const giftFields = {
  title: text(200, 1), description: text(1000), type: oneOf('cafe', 'stay', 'gift', 'activity', 'experience', 'other'),
  locationName: text(150), city: text(150), country: text(150), amount: money, currency: currencyCode,
  link: text(1000), tags: list, status: oneOf('idea', 'planned', 'used'), isFavorite: flag, source: text(200)
};
const subscriptionFields = {
  name: title, provider: text(150), amount: money, currency: currencyCode, billingCycle: cycle,
  renewalDate: date, lastUsedAt: date, category: oneOf('entertainment', 'productivity', 'cloud', 'utilities', 'education', 'other'),
  status: oneOf('active', 'paused'), notes: text(500), isAutoRenew: flag
};
const incomeFields = {
  name: title, amount: positiveMoney, type: oneOf('salary', 'freelance', 'bonus', 'side_income', 'refund', 'other'),
  frequency: oneOf('monthly', 'one_time'), receivedAt: date, notes: text(500)
};
const fixedExpenseFields = {
  name: title, amount: positiveMoney, category: oneOf('rent', 'utilities', 'internet', 'phone', 'insurance', 'emi', 'subscription', 'other'),
  billingCycle: cycle, dueDate: integer(1, 31), isActive: flag
};
const fundFields = {
  name: title, type: oneOf('emergency', 'savings', 'goal'), targetAmount: money, currentAmount: money,
  priority: integer(1, 5), isLocked: flag
};
const debtFields = {
  personName: title, amount: positiveMoney, type: oneOf('lent', 'borrowed'), status: oneOf('pending', 'settled'),
  dueDate: date, note: text(500)
};
const wishlistFields = {
  name: title, price: money, priority: oneOf('low', 'medium', 'high'),
  status: oneOf('pending', 'bought', 'removed'), plannedMonth: month
};

export const recordSections = {
  journal: {
    model: DiaryEntry, label: 'journal entry', labelField: 'title', queryFields: ['title', 'content'],
    select: 'title content mood entryDate isPinned', active: { isArchived: { $ne: true } },
    create: withFiles(createDiaryEntry, []), createFields: journalFields, required: ['content'], limit: 'diary',
    updateFields: journalFields, remove: { verb: 'archive', changes: { isArchived: true } },
    prepare(values, previous, context) {
      if (values.entryDate || !previous) values.entryDate = dayBoundary(values.entryDate || context.currentDate, context.timeZone);
      return values;
    }
  },
  transactions: {
    model: Transaction, label: 'transaction', labelField: 'note', queryFields: ['note', 'category'],
    select: 'amount type category date note tripId', create: createTransaction,
    createFields: transactionFields, required: ['amount', 'type', 'category', 'date'],
    updateFields: transactionFields, remove: { verb: 'delete' },
    prepare(values, previous, context) {
      if (values.date) values.date = dayBoundary(values.date, context.timeZone);
      if (!previous) values.source = 'AI Brain';
      if (values.type === 'income' && previous?.tripId) {
        throw new ToolInputError('A trip-linked expense cannot be changed to income.');
      }
      return values;
    }
  },
  trips: {
    model: Trip, label: 'trip', labelField: 'title', queryFields: ['title', 'location.city', 'location.country'],
    select: 'title location startDate endDate status budget notes isPinned',
    active: { status: { $ne: 'cancelled' } }, create: withFiles(createTrip, null),
    createFields: tripFields, required: ['title', 'city', 'country', 'startDate', 'endDate'], limit: 'travel',
    updateFields: tripFields, remove: { verb: 'cancel', changes: { status: 'cancelled' } },
    prepare({ city, country, estimatedBudget, currency, ...values }, previous, context) {
      const start = values.startDate ? new Date(values.startDate) : previous?.startDate;
      const end = values.endDate ? new Date(values.endDate) : previous?.endDate;
      if (start && end && start > end) throw new ToolInputError('The trip must end on or after its start date.');
      const budget = estimatedBudget !== undefined || currency
        ? { estimated: estimatedBudget ?? previous?.budget?.estimated, currency: currency || previous?.budget?.currency || context.currency }
        : undefined;
      if (!previous) return { ...values, city, country, budget };
      if (city !== undefined) values['location.city'] = city;
      if (country !== undefined) values['location.country'] = country;
      if (budget) values.budget = budget;
      if (values.startDate || values.endDate) values.status = calculateTripStatus(start, end, previous.status);
      return values;
    }
  },
  ideas: {
    model: Idea, label: 'idea', labelField: 'title', queryFields: ['title', 'content', 'tags'],
    select: 'title content type source link tags status revisitAt', active: { status: { $ne: 'archived' } },
    create: withFiles(createIdea, null), createFields: ideaFields, required: ['content'], limit: 'ideas',
    updateFields: ideaFields, remove: { verb: 'archive', changes: { status: 'archived' } }, lists: ['tags']
  },
  watchlist: {
    model: WatchItem, label: 'watchlist item', labelField: 'title', queryFields: ['title'],
    select: 'title description type status platforms isFavorite rating moodTags notes currentSeason currentEpisode lastWatchedAt',
    create: withFiles(createWatchItem, null), createFields: watchFields, required: ['title', 'type'], limit: 'watch',
    updateFields: watchFields, remove: { verb: 'drop', changes: { status: 'dropped' } },
    lists: ['platforms', 'moodTags'],
    prepare(values, previous) {
      const status = values.status ?? previous?.status ?? 'planned';
      if (values.rating !== undefined && status !== 'watched') throw new ToolInputError('A rating requires watched status.');
      if (values.status && status !== 'watched') values.rating = null;
      const changingProgress = values.currentSeason !== undefined || values.currentEpisode !== undefined;
      if ((values.type ?? previous?.type) !== 'series' && changingProgress) {
        throw new ToolInputError('Season and episode tracking are available for series.');
      }
      if (values.type && values.type !== 'series' && previous?.type === 'series') {
        values.currentSeason = null;
        values.currentEpisode = null;
        values.lastWatchedAt = null;
      }
      if (changingProgress) values.lastWatchedAt = new Date();
      return values;
    }
  },
  gifting: {
    model: GiftIdea, label: 'gift or date idea', labelField: 'title', queryFields: ['title', 'location.city'],
    select: 'title description type location price link tags status isFavorite source', active: { status: { $ne: 'archived' } },
    create: withFiles(createGiftIdea, []), createFields: giftFields, required: ['title', 'type'], limit: 'gifting',
    updateFields: giftFields, remove: { verb: 'archive', changes: { status: 'archived' } }, lists: ['tags'],
    prepare({ locationName, city, country, amount, currency, ...values }, previous, context) {
      if (locationName !== undefined || city !== undefined || country !== undefined) {
        values.location = {
          name: locationName ?? previous?.location?.name, city: city ?? previous?.location?.city,
          country: country ?? previous?.location?.country
        };
      }
      if (amount !== undefined || currency) {
        values.price = { amount: amount ?? previous?.price?.amount, currency: currency || previous?.price?.currency || context.currency };
      }
      return values;
    }
  },
  subscriptions: {
    model: Subscription, label: 'tracked subscription', labelField: 'name', queryFields: ['name', 'provider'],
    select: 'name provider amount currency billingCycle renewalDate lastUsedAt category status notes isAutoRenew',
    create: createSubscription, createFields: subscriptionFields, required: ['name', 'amount', 'renewalDate'], limit: 'subscriptions',
    updateFields: subscriptionFields, remove: { verb: 'cancel tracking for', changes: { status: 'cancelled' } },
    prepare(values, previous, context) {
      if (!previous) values.currency ??= context.currency;
      return values;
    }
  },
  income: {
    model: Income, label: 'income entry', labelField: 'name', queryFields: ['name'],
    select: 'name amount type frequency receivedAt notes', create: createIncome, createFields: incomeFields,
    required: ['name', 'amount', 'type', 'receivedAt'], updateFields: incomeFields, remove: { verb: 'delete' }
  },
  fixed_expenses: {
    model: FixedExpense, label: 'fixed expense', labelField: 'name', queryFields: ['name', 'category'],
    select: 'name amount category billingCycle dueDate isActive', create: createFixedExpense, createFields: fixedExpenseFields,
    required: ['name', 'amount', 'category'], updateFields: fixedExpenseFields, remove: { verb: 'delete' }
  },
  funds: {
    model: Fund, label: 'fund', labelField: 'name', queryFields: ['name', 'type'],
    select: 'name type targetAmount currentAmount priority isLocked', create: createFund, createFields: fundFields,
    required: ['name', 'type', 'targetAmount'], updateFields: fundFields, remove: { verb: 'delete' },
    prepare(values, previous) {
      if (previous?.isLocked && values.currentAmount !== undefined) throw new ToolInputError('This fund is locked.');
      return values;
    }
  },
  debts: {
    model: Debt, label: 'debt', labelField: 'personName', queryFields: ['personName'],
    select: 'personName amount type status dueDate note', create: createDebt, createFields: debtFields,
    required: ['personName', 'amount', 'type'], updateFields: debtFields, remove: { verb: 'delete' }
  },
  wishlist: {
    model: WishlistItem, label: 'wishlist item', labelField: 'name', queryFields: ['name'],
    select: 'name price priority status plannedMonth', create: createWishlistItem, createFields: wishlistFields,
    required: ['name', 'price'], updateFields: wishlistFields, remove: { verb: 'delete' }
  },
  vault_credentials: {
    model: VaultItem, label: 'vault credential', labelField: 'title', queryFields: ['title'],
    select: 'title category', updateFields: { title: text(200, 1), category: oneOf('credentials', 'bank', 'utility', 'other') },
    remove: { verb: 'delete' }, createInApp: 'Add a credential inside Vault & docs so the password stays in the Vault form.'
  },
  vault_documents: {
    model: VaultDocument, label: 'vault document', labelField: 'title', queryFields: ['title'],
    select: 'title category issuedDate expiryDate', active: { isArchived: { $ne: true } },
    updateFields: {
      title, category: oneOf('identity', 'insurance', 'finance', 'medical', 'property', 'education', 'other'),
      issuedDate: date, expiryDate: date
    },
    remove: { verb: 'archive', changes: { isArchived: true } },
    createInApp: 'Upload the document inside Vault & docs. File contents are handled by the Vault form.'
  }
};

export function prepareRecord(section, values, previous, context) {
  const data = { ...values };
  for (const key of section.lists ?? []) {
    if (data[key] !== undefined) data[key] = parseList(data[key]);
  }
  return section.prepare?.(data, previous, context) ?? data;
}
