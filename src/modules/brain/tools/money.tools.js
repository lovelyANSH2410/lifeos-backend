const date = { type: 'string', format: 'date', description: 'Calendar date in YYYY-MM-DD format.' };
const category = { type: 'string', enum: ['food', 'travel', 'shopping', 'entertainment', 'health', 'misc'] };
const type = { type: 'string', enum: ['expense', 'income'] };
const tripName = { type: 'string', minLength: 1, maxLength: 100, description: 'Trip title or destination as written by the user.' };

export const moneyTools = [
  {
    name: 'money.create',
    description: 'Propose logging a transaction in the user’s currency. Map dining to food and rides to travel. Include tripName only when explicitly linked by the user.',
    category: 'write',
    risk: 'medium',
    parameters: {
      type: 'object',
      properties: {
        amount: { type: 'number', minimum: 0.01, maximum: 1e12 },
        type, category, date,
        note: { type: 'string', maxLength: 500 },
        tripName
      },
      required: ['amount', 'type', 'category', 'date']
    }
  },
  {
    name: 'money.link_trip',
    description: 'Propose linking an existing expense to a named trip. Use an expense ID from a prior tool result.',
    category: 'write',
    risk: 'medium',
    parameters: {
      type: 'object',
      properties: { transactionId: { type: 'string', pattern: '^[a-fA-F0-9]{24}$' }, tripName },
      required: ['transactionId', 'tripName']
    }
  },
  {
    name: 'money.list',
    description: 'Read transactions and exact counts and totals for an optional date range, category and type.',
    category: 'read',
    parameters: {
      type: 'object',
      properties: { type, category, startDate: date, endDate: date }
    }
  },
  {
    name: 'money.trip_spending',
    description: 'Calculate spending from transactions explicitly linked to a trip. Use tripId when trips.search returned it, otherwise use the trip name.',
    category: 'read',
    parameters: { type: 'object', properties: {
      tripName, tripId: { type: 'string', pattern: '^[a-fA-F0-9]{24}$', description: 'ID of a known LifeOS trip.' }
    } }
  }
];
