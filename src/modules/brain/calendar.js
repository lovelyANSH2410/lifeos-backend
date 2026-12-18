import { BRAIN_DEFAULTS } from './brain.config.js';

function formatter(timeZone) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  } catch {
    return formatter(BRAIN_DEFAULTS.timezone);
  }
}

export function calendarDate(date = new Date(), timeZone = BRAIN_DEFAULTS.timezone) {
  return formatDay(formatter(timeZone), date);
}

function formatDay(dateFormatter, date) {
  const parts = Object.fromEntries(dateFormatter.formatToParts(date).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function dayBoundary(day, timeZone, end = false) {
  if (!day) return undefined;
  // Find the first instant on this local date (or the first instant of the next date).
  const dateFormatter = formatter(timeZone);
  const midnight = Date.parse(`${day}T00:00:00Z`);
  let lower = midnight - 86400000;
  let upper = midnight + 2 * 86400000;
  while (lower < upper) {
    const midpoint = Math.floor((lower + upper) / 2);
    const localDay = formatDay(dateFormatter, new Date(midpoint));
    if (localDay < day || (end && localDay === day)) lower = midpoint + 1;
    else upper = midpoint;
  }
  return new Date(lower - (end ? 1 : 0));
}
