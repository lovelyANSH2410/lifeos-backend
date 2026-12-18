import { test } from 'node:test';
import { runCalendarScenario } from './support/calendar-scenario.js';

test('Chat and Live combine the last trip, exact spending, and private Calendar availability', async () => {
  await runCalendarScenario();
});
