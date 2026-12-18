import User from '../../auth/auth.schema.js';
import { updateUserProfile } from '../../auth/auth.service.js';
import { getDashboardData } from '../../dashboard/dashboard.service.js';
import { getUserSubscription } from '../../subscription/subscription.service.js';
import { getMoneyOverview } from '../../money/overview/overview.service.js';
import { ToolInputError, validateArguments } from '../tools/schema.js';

const noArgs = { type: 'object', properties: {} };
const profile = {
  type: 'object', properties: {
    name: { type: 'string', minLength: 1, maxLength: 100 },
    currency: { type: 'string', enum: ['USD', 'EUR', 'GBP', 'INR', 'JPY', 'CAD', 'AUD'] }
  }
};
const month = { type: 'object', properties: {
  month: { type: 'string', pattern: '^\\d{4}-(0[1-9]|1[0-2])$', description: 'Month in YYYY-MM format.' }
} };

function read(name, description, parameters, getData) {
  return {
    name, description, parameters, category: 'read',
    validate: args => validateArguments(parameters, args),
    async invoke(args, scope) {
      return getData(args, scope);
    }
  };
}

export const overviewConnector = {
  id: 'overview',
  tools: [
    read('dashboard.today', 'Read the Today dashboard: upcoming commitments, money snapshot and what to continue watching.',
      noArgs, async (_args, { userId }) => {
        const { upcoming, moneySnapshot, continueWatching } = await getDashboardData(userId);
        return { data: { upcoming, moneySnapshot, continueWatching }, summary: 'Today dashboard overview.' };
      }),
    read('money.overview', 'Read the Money Manager summary for a month, including totals, savings, debts and emergency fund status.',
      month, async (args, { userId, context }) => {
        const selectedMonth = args.month ?? context.currentDate.slice(0, 7);
        const data = await getMoneyOverview(userId, selectedMonth);
        return { data, summary: 'Money overview for ' + selectedMonth + '.', currency: context.currency };
      }),
    read('account.profile', 'Read the account display name and currency.', noArgs, async (_args, { userId }) => {
      const user = await User.findById(userId).select('name currency').lean();
      if (!user) throw new ToolInputError('The profile is unavailable.');
      return { data: { name: user.name, currency: user.currency }, summary: 'Current profile settings.' };
    }),
    read('account.plan', 'Read the current LifeOS membership plan and expiry. Plan and payment changes use the app billing flow.',
      noArgs, async (_args, { userId }) => {
        const data = await getUserSubscription(userId);
        return { data, summary: 'Current LifeOS membership.' };
      }),
    {
      name: 'account.update_profile',
      description: 'Propose changing the account display name or preferred currency.',
      category: 'write', parameters: profile,
      validate(args) {
        validateArguments(profile, args);
        if (!Object.keys(args).length) throw new ToolInputError('Provide a name or currency to change.');
        return args;
      },
      async preview(args, { userId }) {
        const user = await User.findById(userId).select('name').lean();
        if (!user) throw new ToolInputError('The profile is unavailable.');
        return { args, targetLabel: user.name, verification: { risk: 'medium', warnings: [] } };
      },
      async invoke(args, { userId }) {
        const user = await updateUserProfile(userId, args);
        return { data: { name: user.name, currency: user.currency }, summary: 'Updated profile settings.' };
      }
    }
  ]
};
