import Action from './models/action.model.js';
import Conversation from './models/conversation.model.js';
import { LIMITS } from './brain.config.js';
import { toolRegistry } from './tools/registry.js';
import { canConfirmLiveAction, publishLiveActionResult } from './live/reviews.js';

export function actionError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

export function publicAction(action) {
  let status = action.status;
  if (status === 'pending' && !canConfirmLiveAction(action)) status = 'cancelled';
  else if (status === 'pending' && new Date(action.expiresAt) <= new Date()) status = 'expired';
  return {
    id: String(action._id), name: action.name, arguments: action.arguments, status,
    expiresAt: action.expiresAt, verification: action.verification, targetLabel: action.targetLabel,
    result: action.result, category: toolRegistry.get(action.name)?.category,
    confirmationPhrase: toolRegistry.get(action.name)?.confirmationPhrase
  };
}

export async function stageAction(userId, conversationId, name, input, context, signal, liveSessionId) {
  const { args, ...details } = await toolRegistry.preview(name, input, { userId, context, signal });
  signal?.throwIfAborted();
  return Action.create({
    userId, conversationId, name, arguments: args, liveSessionId,
    expiresAt: new Date(Date.now() + LIMITS.confirmationExpiryMs), ...details
  });
}

async function findAction(userId, conversationId, id) {
  const conversation = await Conversation.exists({ _id: conversationId, userId, 'messages.toolCalls.id': id });
  if (!conversation) throw actionError('Action not found.', 404);
  const action = await Action.findOne({ _id: id, conversationId, userId }).lean();
  if (!action) throw actionError('This action has expired. Ask for a new proposal.', 410);
  return action;
}

export async function confirmAction({ userId, conversationId, id, editedArgs, confirmation, context }) {
  const action = await findAction(userId, conversationId, id);
  if (action.status === 'executed') return publicAction(action);
  const tool = toolRegistry.get(action.name);
  if (!tool || tool.category === 'read') throw actionError('This action is unavailable.', 410);
  if (['executing', 'failed'].includes(action.status)) {
    const receipt = await tool.recover?.(action, { userId, context });
    if (receipt) return completeAction(action._id, receipt);
  }
  if (publicAction(action).status !== 'pending') throw actionError('This action is no longer pending.', 409);
  if (tool.confirmationPhrase && confirmation !== tool.confirmationPhrase) {
    throw actionError(`Type ${tool.confirmationPhrase} to confirm this action.`);
  }
  const { args, verification, connectorState } = await toolRegistry.preview(action.name,
    editedArgs ?? action.arguments, { userId, context, previous: action });
  if (verification.warnings.some(warning => !action.verification?.warnings?.includes(warning))) {
    throw actionError('A matching record was saved after this proposal or edit. Ask for a new proposal to review the warning.', 409);
  }
  if (!canConfirmLiveAction(action)) {
    throw actionError('This Live proposal is no longer current. Ask for a new proposal.', 409);
  }
  const claimed = await Action.findOneAndUpdate({
    _id: id, userId, conversationId, status: 'pending', expiresAt: { $gt: new Date() }
  }, { $set: { status: 'executing', arguments: args, connectorState } }, { new: true });
  if (!claimed) throw actionError('This action is no longer pending.', 409);

  let result;
  try {
    result = await toolRegistry.invoke(action.name, args, { userId, context, action: claimed });
  } catch {
    const receipt = await tool.recover?.(claimed, { userId, context });
    if (receipt) return completeAction(id, receipt);
    const failed = await Action.findOneAndUpdate({ _id: id, status: 'executing' }, {
      $set: { status: 'failed', result: { error: 'The change could not be confirmed. Check the source before trying again.' } }
    }, { new: true });
    return actionResult(failed ?? await Action.findById(id));
  }
  return completeAction(id, result);
}

async function completeAction(id, result) {
  const completed = await Action.findByIdAndUpdate(id, { $set: { status: 'executed', result } }, { new: true });
  return actionResult(completed);
}

function actionResult(action) {
  const result = publicAction(action);
  if (action.liveSessionId) publishLiveActionResult(action.liveSessionId, result);
  return result;
}

export async function cancelAction(userId, conversationId, id) {
  const action = await findAction(userId, conversationId, id);
  if (action.status === 'cancelled') return publicAction(action);
  const cancelled = await Action.findOneAndUpdate({
    _id: id, userId, conversationId, status: 'pending', expiresAt: { $gt: new Date() }
  }, { $set: { status: 'cancelled' } }, { new: true });
  if (!cancelled) throw actionError('This action is no longer pending.', 409);
  return actionResult(cancelled);
}
