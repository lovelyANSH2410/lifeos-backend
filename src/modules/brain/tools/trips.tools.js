export const tripTools = [{
  name: 'trips.search',
  category: 'read',
  description: 'Find the user’s recorded trips. For questions like “where did I travel last?” use period=past and limit=1. Past trips are sorted by most recent completion; upcoming trips are sorted by nearest start date. Cancelled trips are excluded.',
  parameters: {
    type: 'object',
    properties: {
      period: { type: 'string', enum: ['past', 'upcoming', 'ongoing', 'all'] },
      limit: { type: 'integer', minimum: 1, maximum: 10 }
    },
    required: ['period']
  }
}];
