import * as diaryService from '../../diary/diary.service.js';

/**
 * Execute a tool call by dispatching to the appropriate service function.
 */
export async function executeTool(toolName, userId, args) {
  switch (toolName) {
    case 'diary.create': {
      const entryData = {
        title: args.title || undefined,
        content: args.content,
        mood: args.mood || 'neutral',
        entryDate: args.entryDate || undefined,
        isPinned: args.isPinned || false
      };
      const entry = await diaryService.createDiaryEntry(userId, entryData, []);
      return {
        success: true,
        data: entry,
        summary: `Created diary entry: "${entry.title || entry.content.slice(0, 50)}..." with mood ${entry.mood}`
      };
    }

    case 'diary.list': {
      const filters = {
        mood: args.mood,
        fromDate: args.fromDate,
        toDate: args.toDate,
        limit: args.limit || 5,
        page: 1
      };
      const result = await diaryService.getDiaryEntries(userId, filters);
      return {
        success: true,
        data: result.entries,
        pagination: result.pagination,
        summary: `Found ${result.entries.length} diary entries`
      };
    }

    case 'diary.get': {
      const entry = await diaryService.getDiaryEntryById(args.entryId, userId);
      return {
        success: true,
        data: entry,
        summary: `Retrieved entry: "${entry.title || entry.content.slice(0, 50)}..."`
      };
    }

    case 'diary.archive': {
      const entry = await diaryService.archiveDiaryEntry(args.entryId, userId);
      return {
        success: true,
        data: entry,
        summary: `Archived entry: "${entry.title || entry.content.slice(0, 50)}..."`
      };
    }

    default:
      throw new Error(`Unknown tool: ${toolName}`);
  }
}
