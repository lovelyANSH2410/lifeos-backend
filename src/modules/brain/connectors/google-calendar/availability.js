import { BRAIN_DEFAULTS } from '../../brain.config.js';
import { dayBoundary } from '../../calendar.js';
import { ToolInputError, validateArguments } from '../../tools/schema.js';
import { googleCalendarAccess, googleRequest } from './oauth.js';

const duration = 86400000;
const GOOGLE_FREE_BUSY = 'https://www.googleapis.com/calendar/v3/freeBusy';
const date = { type: 'string', format: 'date', description: 'A local calendar date in YYYY-MM-DD format.' };
const parameters = {
  type: 'object',
  properties: { fromDate: date, toDate: date },
  required: ['fromDate', 'toDate']
};

function rangeSize({ fromDate, toDate }) {
  return Math.round((Date.parse(toDate) - Date.parse(fromDate)) / duration) + 1;
}

function normalizeTimeZone(timeZone) {
  try {
    return new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone;
  } catch {
    return BRAIN_DEFAULTS.timezone;
  }
}

function readBusyIntervals(result) {
  const calendars = result?.calendars;
  const entries = Object.values(calendars ?? {});
  const primary = calendars?.primary ?? (entries.length === 1 ? entries[0] : undefined);
  if (primary?.errors?.length || !Array.isArray(primary?.busy)) {
    throw new ToolInputError('Google Calendar did not return availability for the primary calendar.');
  }
  return primary.busy.map(({ start, end }) => {
    const interval = { start: Date.parse(start), end: Date.parse(end) };
    if (!Number.isFinite(interval.start) || !Number.isFinite(interval.end) || interval.start >= interval.end) {
      throw new ToolInputError('Google Calendar returned an incomplete availability result.');
    }
    return interval;
  });
}

export function summarizeAvailability({ fromDate, toDate }, timeZone, intervals) {
  const days = Array.from({ length: rangeSize({ fromDate, toDate }) }, (_, index) => {
    const calendarDay = new Date(Date.parse(fromDate) + duration * index);
    const date = calendarDay.toISOString().slice(0, 10);
    const start = Number(dayBoundary(date, timeZone));
    const exclusiveEnd = Number(dayBoundary(date, timeZone, true)) + 1;
    const busy = intervals.some(interval => interval.start < exclusiveEnd && interval.end > start);
    return { date, weekday: calendarDay.getUTCDay(), busy };
  });
  const freeWeekends = days.flatMap((day, index) => {
    const next = days[index + 1];
    return day.weekday === 6 && !day.busy && next && !next.busy
      ? [{ saturday: day.date, sunday: next.date }] : [];
  });
  return {
    timeZone, fromDate, toDate,
    busyDays: days.filter(day => day.busy).map(day => day.date),
    freeWeekends
  };
}

async function availability(args, { userId, context, signal }) {
  const timeZone = normalizeTimeZone(context.timeZone ?? BRAIN_DEFAULTS.timezone);
  const access = await googleCalendarAccess(userId, signal);
  let payload;
  try {
    const response = await googleRequest(GOOGLE_FREE_BUSY, {
      method: 'POST',
      headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        timeMin: dayBoundary(args.fromDate, timeZone).toISOString(),
        timeMax: new Date(Number(dayBoundary(args.toDate, timeZone, true)) + 1).toISOString(),
        items: [{ id: 'primary' }], timeZone
      })
    }, signal);
    if (!response.ok) {
      throw new ToolInputError(response.status === 401 || response.status === 403
        ? 'Google Calendar rejected availability access. Check the Calendar API setup or reconnect in AI Brain.'
        : 'Google Calendar is temporarily unavailable. Try again.');
    }
    payload = await response.json();
  } catch (error) {
    if (error instanceof ToolInputError) throw error;
    throw new ToolInputError('Google Calendar is temporarily unavailable. Try again.');
  }
  const data = summarizeAvailability(args, timeZone, readBusyIntervals(payload));
  return { data, summary: `Primary Google Calendar, ${timeZone}, ${data.fromDate} to ${data.toDate}: ${data.freeWeekends.length} fully free weekend(s).` };
}

export const googleCalendarConnector = {
  id: 'google-calendar',
  tools: [{
    name: 'calendar.availability',
    category: 'read',
    description: 'Look up busy dates and fully free Saturday/Sunday weekends in the connected primary Google Calendar. This returns availability only, with no event names. Use it for requests about dates the user is free or finding a free weekend.',
    parameters,
    validate(input) {
      const args = validateArguments(parameters, input);
      const size = rangeSize(args);
      if (size < 1 || size > 62) throw new ToolInputError('Choose a calendar date range of 1 to 62 days.');
      return args;
    },
    invoke: availability
  }]
};
