import { diaryTools } from '../tools/diary.tools.js';
import { moneyTools } from '../tools/money.tools.js';
import { tripTools } from '../tools/trips.tools.js';
import { executeTool, recoverReceipt } from '../tools/dispatcher.js';
import { verifyToolCall } from '../tools/verification.js';
import { ToolInputError, validateArguments } from '../tools/schema.js';

const lockedArguments = ['entryId', 'transactionId', 'tripName'];

function storedState(action) {
  return action?.connectorState ?? { tripId: action?.tripId, recordUpdatedAt: action?.recordUpdatedAt };
}

function adaptTool(definition) {
  const { name, category, parameters } = definition;
  const validate = args => validateArguments(parameters, args);
  if (category === 'read') {
    return {
      ...definition, validate,
      invoke: (args, { userId, context }) => executeTool(name, userId, args, context)
    };
  }
  return {
    ...definition, validate,
    confirmationPhrase: category === 'destructive' ? 'ARCHIVE' : undefined,
    async preview(input, { userId, context, previous }) {
      const args = { ...input };
      if (!previous && name === 'diary.create' && !args.entryDate) args.entryDate = context.currentDate;
      if (previous && lockedArguments.some(key => args[key] !== previous.arguments[key])) {
        throw new ToolInputError('Ask for a new proposal to change the linked record.');
      }
      const { targetLabel, verification, tripId, recordUpdatedAt } = await verifyToolCall(
        definition, userId, args, storedState(previous)
      );
      return { args, targetLabel, verification, connectorState: { tripId, recordUpdatedAt } };
    },
    invoke: (args, { userId, context, action }) => executeTool(name, userId, args, {
      ...context, confirmedAction: { _id: action._id, ...storedState(action) }
    }),
    recover: (action, { context }) => recoverReceipt(action, context.currency)
  };
}

export const lifeosConnector = {
  id: 'lifeos',
  tools: [...diaryTools, ...moneyTools, ...tripTools].map(adaptTool)
};
