export class ToolInputError extends Error {
  status = 400;
}

export function validateArguments(schema, args) {
  if (!schema || !args || typeof args !== 'object' || Array.isArray(args)) {
    throw new ToolInputError('Invalid action arguments.');
  }
  for (const field of schema.required || []) {
    if (!Object.hasOwn(args, field)) throw new ToolInputError(`${field} is required.`);
  }
  for (const [field, value] of Object.entries(args)) {
    const rule = Object.hasOwn(schema.properties, field) && schema.properties[field];
    if (!rule) throw new ToolInputError('This action contains an unsupported field.');
    const wrongType = rule.type === 'integer' ? !Number.isInteger(value) : typeof value !== rule.type;
    if (wrongType || (rule.enum && !rule.enum.includes(value))) {
      throw new ToolInputError(`Invalid value for ${field}.`);
    }
    if (typeof value === 'number' && (!Number.isFinite(value) || value < rule.minimum || value > rule.maximum)) {
      throw new ToolInputError(`${field} is outside the allowed range.`);
    }
    if (typeof value === 'string' && (value.trim().length < (rule.minLength || 0)
      || value.length > (rule.maxLength ?? Infinity) || (rule.pattern && !new RegExp(rule.pattern).test(value)))) {
      throw new ToolInputError(`Invalid value for ${field}.`);
    }
    if (rule.format === 'date' && !isDate(value)) throw new ToolInputError(`${field} must be a valid calendar date.`);
  }
  for (const pair of [['fromDate', 'toDate'], ['startDate', 'endDate']]) {
    if (args[pair[0]] && args[pair[1]] && args[pair[0]] > args[pair[1]]) {
      throw new ToolInputError('The start date must come before or equal the end date.');
    }
  }
  return args;
}

function isDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
