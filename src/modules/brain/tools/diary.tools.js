const mood = { type: 'string', enum: ['calm', 'happy', 'energetic', 'sad', 'nostalgic', 'stressed', 'grateful', 'neutral'] };
const date = { type: 'string', format: 'date', description: 'Calendar date in YYYY-MM-DD format.' };
const entryId = { type: 'string', pattern: '^[a-fA-F0-9]{24}$' };

export const diaryTools = [
  {
    name: 'diary.create',
    description: 'Propose saving the user’s journal entry. Keep their wording and set mood only when stated.',
    category: 'write',
    risk: 'medium',
    parameters: {
      type: 'object',
      properties: {
        content: { type: 'string', minLength: 1, maxLength: 5000 },
        title: { type: 'string', maxLength: 120 },
        mood,
        entryDate: date,
        isPinned: { type: 'boolean' }
      },
      required: ['content']
    }
  },
  {
    name: 'diary.list',
    description: 'Read or count journal entries for an optional date range or mood.',
    category: 'read',
    parameters: {
      type: 'object',
      properties: {
        mood, fromDate: date, toDate: date, limit: { type: 'integer', minimum: 1, maximum: 10 }
      }
    }
  },
  {
    name: 'diary.get',
    description: 'Read a journal entry by its known ID.',
    category: 'read',
    parameters: { type: 'object', properties: { entryId }, required: ['entryId'] }
  },
  {
    name: 'diary.archive',
    description: 'Propose archiving a journal entry by its known ID.',
    category: 'destructive',
    risk: 'high',
    parameters: { type: 'object', properties: { entryId }, required: ['entryId'] }
  }
];
