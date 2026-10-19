import DiaryEntry from '../../diary/diary.model.js';

/**
 * Verify a tool call before staging for confirmation.
 * Returns risk level and warnings. Does NOT block execution except for critical cases.
 */
export async function verifyToolCall(toolName, userId, args) {
  const warnings = [];
  let risk = 'low';

  switch (toolName) {
    case 'diary.create': {
      if (!args.content || args.content.trim().length === 0) {
        return { risk: 'critical', warnings: ['Content is required'], canProceed: false };
      }

      if (args.content.length > 5000) {
        warnings.push(`Content is ${args.content.length} characters (max 5000)`);
        risk = 'high';
      }

      if (args.entryDate) {
        const entryDate = new Date(args.entryDate);
        const now = new Date();
        const oneDayFromNow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
        const ninetyDaysAgo = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);

        if (entryDate > oneDayFromNow) {
          warnings.push('This entry is dated in the future');
          risk = 'medium';
        }

        if (entryDate < ninetyDaysAgo) {
          const daysAgo = Math.floor((now - entryDate) / (24 * 60 * 60 * 1000));
          warnings.push(`This entry is dated ${daysAgo} days ago`);
          risk = 'medium';
        }
      }

      const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const recentSimilar = await DiaryEntry.findOne({
        userId,
        isArchived: false,
        createdAt: { $gte: twentyFourHoursAgo },
        content: { $regex: escapeRegex(args.content.slice(0, 100)), $options: 'i' }
      });

      if (recentSimilar) {
        warnings.push('A similar entry was created in the last 24 hours');
        risk = 'high';
      }

      return { risk, warnings, canProceed: true };
    }

    case 'diary.archive': {
      if (!args.entryId) {
        return { risk: 'critical', warnings: ['Entry ID is required'], canProceed: false };
      }
      return { risk: 'high', warnings: ['This will archive the entry (soft delete)'], canProceed: true };
    }

    case 'diary.list':
    case 'diary.get': {
      return { risk: 'low', warnings: [], canProceed: true };
    }

    default:
      return { risk: 'low', warnings: [], canProceed: true };
  }
}

function escapeRegex(string) {
  return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
