import { calculatorConnector } from '../connectors/calculator.js';
import { googleCalendarConnector } from '../connectors/google-calendar/availability.js';
import { lifeosConnector } from '../connectors/lifeos.js';
import { recordConnector } from '../connectors/record-tools.js';
import { overviewConnector } from '../connectors/overview-tools.js';
import { createToolRegistry } from './create-registry.js';

export { ToolInputError } from './schema.js';
export { createToolRegistry } from './create-registry.js';

export const toolRegistry = createToolRegistry([lifeosConnector, recordConnector, overviewConnector, calculatorConnector, googleCalendarConnector]);
export const validateToolArgs = toolRegistry.validate;
