import Usage from './models/usage.model.js';
import { LIMITS, MODELS } from './brain.config.js';
import env from '../../config/env.js';
import { actionError } from './actions.js';

const dailyCostLimit = Number.isFinite(env.BRAIN_DAILY_COST_LIMIT_USD) && env.BRAIN_DAILY_COST_LIMIT_USD > 0
  ? env.BRAIN_DAILY_COST_LIMIT_USD : LIMITS.maxDailyCostUsd;

export const usageDay = () => new Date().toISOString().slice(0, 10);

export function costFor(tokens, model) {
  const { inputPricePerMillion, outputPricePerMillion } = MODELS[model];
  return (tokens.input * inputPricePerMillion + tokens.output * outputPricePerMillion) / 1e6;
}

export async function startTurn(userId, date) {
  try {
    await Usage.updateOne({ userId, date }, { $setOnInsert: { userId, date } }, { upsert: true });
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
  const result = await Usage.updateOne({
    userId, date, turns: { $lt: LIMITS.maxDailyTurns },
    $expr: { $lt: [{ $add: ['$totalCost', { $ifNull: ['$reservedCost', 0] }] }, dailyCostLimit] }
  }, { $inc: { turns: 1 } });
  if (!result.matchedCount) throw budgetError();
}

export async function reserveCall(userId, date, model, maxOutputTokens = LIMITS.maxOutputTokensPerTurn) {
  const amount = costFor({ input: LIMITS.maxInputTokensPerTurn, output: maxOutputTokens }, model);
  return reserveCost(userId, date, amount);
}

export async function reserveCost(userId, date, amount) {
  const result = await Usage.updateOne({
    userId, date, $expr: { $lte: [
      { $add: ['$totalCost', { $ifNull: ['$reservedCost', 0] }, amount] }, dailyCostLimit
    ] }
  }, { $inc: { reservedCost: amount } });
  if (!result.matchedCount) throw budgetError();
  return amount;
}

export async function settleCall(userId, date, model, reserved, tokens) {
  // An interrupted stream can be billed even when it returns no usage event.
  const cost = tokens ? costFor(tokens, model) : reserved;
  await Usage.updateOne({ userId, date }, {
    $inc: {
      reservedCost: -reserved, totalCost: cost,
      totalInputTokens: tokens?.input ?? 0,
      totalOutputTokens: tokens?.output ?? 0,
      cachedTokens: tokens?.cached ?? 0
    },
    $set: { [`models.${model}`]: true }
  });
  return cost;
}

function budgetError() {
  return actionError('Daily AI usage limit reached. It resets at midnight UTC.', 429);
}

export async function settleLiveCall(userId, date, reserved, cost, seconds) {
  await Usage.updateOne({ userId, date }, {
    $inc: { reservedCost: -reserved, totalCost: cost, liveSeconds: seconds },
    $set: { 'models.fish': true }
  });
}
