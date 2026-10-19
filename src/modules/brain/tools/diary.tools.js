export const diaryTools = [
  {
    name: 'diary.create',
    description: 'Create a new diary/journal entry for the user. Use this when the user wants to log something, write about their day, record a thought, or capture a memory.',
    category: 'write',
    risk: 'medium',
    parameters: {
      type: 'object',
      properties: {
        content: {
          type: 'string',
          description: 'The diary entry content. Required. Max 5000 characters.',
        },
        title: {
          type: 'string',
          description: 'Optional title for the entry. Max 120 characters.',
        },
        mood: {
          type: 'string',
          enum: ['calm', 'happy', 'energetic', 'sad', 'nostalgic', 'stressed', 'grateful', 'neutral'],
          description: "The user's mood. Infer from context if not explicit. Default: neutral."
        },
        entryDate: {
          type: 'string',
          description: 'Date for the entry in YYYY-MM-DD format. Default: today. Infer from phrases like "yesterday", "last Monday".'
        },
        isPinned: {
          type: 'boolean',
          description: 'Whether to pin this entry. Default: false.'
        }
      },
      required: ['content']
    }
  },

  {
    name: 'diary.list',
    description: 'List diary entries with optional filters. Use this to answer questions like "what did I write last week?", "show my recent entries", "how many entries do I have this month?".',
    category: 'read',
    risk: 'low',
    parameters: {
      type: 'object',
      properties: {
        mood: {
          type: 'string',
          enum: ['calm', 'happy', 'energetic', 'sad', 'nostalgic', 'stressed', 'grateful', 'neutral'],
          description: 'Filter by mood.'
        },
        fromDate: {
          type: 'string',
          description: 'Start date filter (YYYY-MM-DD). Use for "last week", "this month", etc.'
        },
        toDate: {
          type: 'string',
          description: 'End date filter (YYYY-MM-DD).'
        },
        limit: {
          type: 'number',
          description: 'Max entries to return. Default: 5 for summaries, 20 for lists.',
        }
      }
    }
  },

  {
    name: 'diary.get',
    description: 'Get a specific diary entry by its ID. Use when the user asks about a particular entry.',
    category: 'read',
    risk: 'low',
    parameters: {
      type: 'object',
      properties: {
        entryId: {
          type: 'string',
          description: 'The MongoDB ObjectId of the diary entry.'
        }
      },
      required: ['entryId']
    }
  },

  {
    name: 'diary.archive',
    description: 'Archive (soft delete) a diary entry. The entry is hidden but not permanently deleted.',
    category: 'destructive',
    risk: 'high',
    parameters: {
      type: 'object',
      properties: {
        entryId: {
          type: 'string',
          description: 'The MongoDB ObjectId of the diary entry to archive.'
        }
      },
      required: ['entryId']
    }
  }
];
