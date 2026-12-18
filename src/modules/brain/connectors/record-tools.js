import { checkSubscriptionLimit } from '../../../utils/subscriptionLimit.util.js';
import { ToolInputError, validateArguments } from '../tools/schema.js';
import { prepareRecord, recordSections } from './record-sections.js';

const allSections = Object.keys(recordSections);
const createSections = allSections.filter(key => recordSections[key].create);
const moduleField = sections => ({ type: 'string', enum: sections });
const idField = { type: 'string', pattern: '^[a-fA-F0-9]{24}$' };
const objectField = { type: 'string', minLength: 2, maxLength: 6500, description: 'A JSON object encoded as text, using the fields from records_describe.' };
const limit = { type: 'integer', minimum: 1, maximum: 10 };
const readProperties = { module: moduleField(allSections), id: idField, query: { type: 'string', minLength: 1, maxLength: 150 }, limit };

function parameters(properties, required) {
  return { type: 'object', properties, required };
}

function detailsFor(section, record) {
  return Object.fromEntries(['_id', ...section.select.split(' ')].flatMap(key => {
    const value = record?.[key];
    return value === undefined ? [] : [[key, value]];
  }));
}

function describeFields(fields, required = []) {
  return Object.entries(fields).map(([field, rule]) => ({
    field, type: rule.format || rule.type, required: required.includes(field),
    ...(rule.enum && { choices: rule.enum }),
    ...(rule.pattern && { pattern: rule.pattern }),
    ...(rule.minimum !== undefined && { minimum: rule.minimum }),
    ...(rule.maximum !== undefined && { maximum: rule.maximum }),
    ...(rule.maxLength && { maxLength: rule.maxLength })
  }));
}

function requireRecord(filter, section) {
  return section.model.findOne(filter).select(section.select + ' updatedAt').lean().then(record => {
    if (!record) throw new ToolInputError('This record is unavailable. Find it again before proposing a change.');
    return record;
  });
}

function searchFilter(section, query) {
  if (!query) return {};
  const literal = query.trim().replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
  return { $or: section.queryFields.map(field => ({ [field]: { $regex: literal, $options: 'i' } })) };
}

function validatedValues(section, action, raw) {
  let values;
  try { values = JSON.parse(raw); }
  catch { throw new ToolInputError('Supply changes as a JSON object with supported fields.'); }
  const create = action === 'create';
  const fields = create ? section.createFields : section.updateFields;
  validateArguments(parameters(fields, create ? section.required : []), values);
  if (!Object.keys(values).length) throw new ToolInputError('Provide at least one field.');
  return Object.fromEntries(Object.entries(values).map(([field, value]) => [field,
    typeof value === 'string' && field !== 'content' ? value.trim() : value
  ]));
}

function titleFor(section, record) {
  return String(record?.[section.labelField] || record?.content || section.label).slice(0, 100);
}

async function checkCreateLimit(section, userId) {
  if (!section.limit) return;
  const result = await checkSubscriptionLimit(userId, section.limit);
  if (!result.allowed) throw new ToolInputError(result.message);
}

function readTool(name, description, schema, invoke) {
  return { name, description, category: 'read', parameters: schema,
    validate: args => validateArguments(schema, args), invoke };
}

function recordWrite(operation, description) {
  const creating = operation === 'create';
  const removing = operation === 'delete';
  const schema = parameters(
    {
      module: moduleField(creating ? createSections : allSections),
      ...(!creating && { id: idField }),
      ...(!removing && { values: objectField })
    },
    ['module', ...(!creating ? ['id'] : []), ...(!removing ? ['values'] : [])]
  );

  return {
    name: 'records.' + operation, description, parameters: schema,
    category: removing ? 'destructive' : 'write',
    ...(removing && { confirmationPhrase: 'DELETE' }),
    validate(input) {
      const args = validateArguments(schema, input);
      if (!removing) validatedValues(recordSections[args.module], operation, args.values);
      return args;
    },
    async preview(args, { userId, context, previous }) {
      const section = recordSections[args.module];
      if (previous && (previous.arguments.module !== args.module || previous.arguments.id !== args.id)) {
        throw new ToolInputError('Ask for a new proposal to change the target record.');
      }
      const record = creating ? null : await requireRecord({ ...section.active, _id: args.id, userId }, section);
      if (previous && record && record.updatedAt?.toISOString() !== previous.connectorState?.recordUpdatedAt) {
        throw new ToolInputError('The record has changed. Ask for a new proposal.');
      }
      if (creating) await checkCreateLimit(section, userId);
      if (!removing) {
        prepareRecord(section, validatedValues(section, operation, args.values), record, context);
      }
      const verb = removing ? section.remove.verb : operation;
      const targetLabel = record ? titleFor(section, record) : titleFor(section, validatedValues(section, operation, args.values));
      const warnings = removing ? ['This will ' + (section.remove.changes ? verb : 'permanently delete') + ' the selected ' + section.label + '.'] : [];
      return {
        args, targetLabel, connectorState: { recordUpdatedAt: record?.updatedAt?.toISOString() },
        verification: { risk: removing ? 'high' : 'medium', warnings }
      };
    },
    async invoke(args, { userId, context, action }) {
      const section = recordSections[args.module];
      if (creating) {
        await checkCreateLimit(section, userId);
        const fields = prepareRecord(section, validatedValues(section, operation, args.values), null, context);
        const record = await section.create(userId, fields, { recordId: action._id });
        return { data: detailsFor(section, record), summary: 'Created ' + section.label + '.' };
      }

      const version = action.connectorState?.recordUpdatedAt;
      const filter = { ...section.active, _id: args.id, userId,
        updatedAt: version ? new Date(version) : { $exists: false } };
      const record = await requireRecord(filter, section);
      if (removing) {
        const changes = section.remove.changes;
        const result = changes
          ? await section.model.updateOne(filter, { $set: changes }, { runValidators: true })
          : await section.model.deleteOne(filter);
        if (!(changes ? result.matchedCount : result.deletedCount)) throw new ToolInputError('The record has changed.');
        return { summary: 'Removed ' + section.label + ' from the active list.' };
      }

      const fields = prepareRecord(section, validatedValues(section, operation, args.values), record, context);
      const document = section.model.hydrate(record);
      document.set(fields);
      try {
        await document.validate(Object.keys(fields));
      } catch (error) {
        if (error.name !== 'ValidationError') throw error;
        throw new ToolInputError('The proposed changes are invalid for this record.');
      }
      const changes = Object.fromEntries(Object.keys(fields).map(field => [field, document.get(field)]));
      const updated = await section.model.findOneAndUpdate(filter, { $set: changes }, { new: true })
        .select(section.select).lean();
      if (!updated) throw new ToolInputError('The record has changed.');
      return { data: detailsFor(section, updated), summary: 'Updated ' + section.label + '.' };
    },
    async recover(action, { userId }) {
      if (!creating) return null;
      const section = recordSections[action.arguments.module];
      const record = await section.model.findOne({ _id: action._id, userId }).select(section.select).lean();
      return record && { data: detailsFor(section, record), summary: 'Created ' + section.label + '.' };
    }
  };
}

export const recordConnector = {
  id: 'records',
  tools: [
    readTool('records.describe',
      'Look up allowed fields for a LifeOS section before proposing a create or update. Includes Vault form instructions.',
      parameters({ module: moduleField(allSections), operation: { type: 'string', enum: ['create', 'update'] } }, ['module', 'operation']),
      ({ module, operation }) => {
        const section = recordSections[module];
        const creating = operation === 'create';
        if (creating && !section.create) return { summary: section.createInApp, appSection: module };
        return {
          summary: 'Fields for ' + operation + ' on ' + section.label + '. Fields such as tags, platforms, or moodTags take comma-separated text.',
          data: describeFields(creating ? section.createFields : section.updateFields, creating ? section.required : [])
        };
      }),
    readTool('records.read',
      'Find owned LifeOS records by optional literal search, or read one by known ID. Use this before targeting an update or removal. Vault results include title and category or document dates only.',
      parameters(readProperties, ['module']),
      async ({ module, id, query, limit: count = 5 }, { userId }) => {
        const section = recordSections[module];
        const filter = { ...section.active, userId };
        if (id) {
          const record = await requireRecord({ ...filter, _id: id }, section);
          return { data: detailsFor(section, record), summary: 'Found ' + section.label + '.' };
        }
        if (module === 'watchlist' || module === 'subscriptions') {
          filter.status = { $ne: module === 'watchlist' ? 'dropped' : 'cancelled' };
        }
        const records = await section.model.find({ ...filter, ...searchFilter(section, query) })
          .sort({ updatedAt: -1, _id: -1 }).limit(count + 1).select(section.select).lean();
        return {
          data: records.slice(0, count).map(record => detailsFor(section, record)),
          summary: 'Found ' + (records.length > count ? count + ' results; refine your search for more.' : records.length + ' results.'),
          ...(records.length > count && { truncated: true })
        };
      }),
    recordWrite('create', 'Propose creating a LifeOS record. Use records_describe first to get required fields.'),
    recordWrite('update', 'Propose updating an existing LifeOS record by known ID. Use records_describe for allowed fields and send only the changes.'),
    recordWrite('delete', 'Propose removing an existing LifeOS record by known ID. Trips and tracked subscriptions are cancelled; journal, ideas, gifts and vault documents are archived; watchlist items are dropped.')
  ]
};
