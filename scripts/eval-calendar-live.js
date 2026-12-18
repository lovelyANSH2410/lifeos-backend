import { runCalendarScenario } from '../test/support/calendar-scenario.js';

const model = process.argv[2] ?? 'openai';
console.log(`Real ${model} inference with synthetic Calendar availability and LifeOS records.`);
const result = await runCalendarScenario({ liveModel: model });
console.log(JSON.stringify(result, null, 2));
