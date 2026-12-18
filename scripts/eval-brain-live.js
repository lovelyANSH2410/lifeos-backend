import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import dotenv from 'dotenv';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { MODELS } from '../src/modules/brain/brain.config.js';

dotenv.config({ quiet: true });

const modelKeys = process.argv.slice(2);
const selected = modelKeys.length ? modelKeys : ['openai', 'gemini'];
if (new Set(selected).size !== selected.length || selected.some(key => !Object.hasOwn(MODELS, key))) {
  throw new Error('Pass openai or gemini, or omit arguments to test both.');
}

const uri = new URL(process.env.BRAIN_TEST_MONGODB_URI || 'about:blank');
if (uri.protocol !== 'mongodb:' || !['127.0.0.1', 'localhost', '[::1]'].includes(uri.hostname)) {
  throw new Error('Set BRAIN_TEST_MONGODB_URI to a disposable local MongoDB server.');
}
const keyNames = { openai: 'OPENAI_API_KEY', gemini: 'GOOGLE_AI_API_KEY' };
for (const key of selected) {
  if (!process.env[keyNames[key]]?.trim()) throw new Error(`Missing ${keyNames[key]}. Use the backend .env or export it.`);
}

const dbName = 'brain_live_' + randomUUID().replaceAll('-', '');
const jwtSecret = randomBytes(32).toString('hex');
Object.assign(process.env, {
  NODE_ENV: 'test', PORT: '3000', JWT_SECRET: jwtSecret, JWT_EXPIRE: '1h',
  MONGODB_URI: uri.href, BRAIN_DAILY_COST_LIMIT_USD: '0.25',
  OPENAI_BASE_URL: 'https://api.openai.com/v1'
});
delete process.env.GOOGLE_GEMINI_BASE_URL;
delete process.env.GOOGLE_VERTEX_BASE_URL;
delete process.env.GOOGLE_GENAI_USE_VERTEXAI;

// Observe status codes from real requests without logging prompts or credentials.
const nativeFetch = globalThis.fetch.bind(globalThis);
const hosts = { 'api.openai.com': 'openai', 'generativelanguage.googleapis.com': 'gemini' };
const upstream = [];
globalThis.fetch = async (input, init) => {
  const host = new URL(input instanceof Request ? input.url : input).hostname;
  if (['127.0.0.1', 'localhost', '[::1]'].includes(host)) return nativeFetch(input, init);
  const model = hosts[host];
  if (!model) throw new Error('Unexpected external host in live test.');
  try {
    const response = await nativeFetch(input, init);
    upstream.push({ model, status: response.status });
    return response;
  } catch (error) {
    upstream.push({ model, status: error.cause?.code || error.name });
    throw error;
  }
};

const evalDate = '2026-06-04';
const tripTitle = 'Konkan Coast Weekend';
let server;

try {
  await mongoose.connect(uri.href, { dbName, serverSelectionTimeoutMS: 5000 });
  const [
    { default: brainRoutes }, { default: User }, { default: Diary }, { default: Trip },
    { default: Transaction }, { default: Conversation }, { default: Usage }
  ] = await Promise.all([
    import('../src/modules/brain/brain.routes.js'),
    import('../src/modules/auth/auth.schema.js'),
    import('../src/modules/diary/diary.model.js'),
    import('../src/modules/trips/trip.model.js'),
    import('../src/modules/money/transactions/transaction.model.js'),
    import('../src/modules/brain/models/conversation.model.js'),
    import('../src/modules/brain/models/usage.model.js')
  ]);
  const app = express();
  app.use(express.json());
  app.use('/api/brain', brainRoutes);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');

  let passed = 0;
  let failed = 0;
  const base = `http://127.0.0.1:${server.address().port}/api/brain`;
  console.log('Live provider requests. Only synthetic journal, trip and expense data are used.');

  for (const key of selected) {
    console.log(`\n${MODELS[key].label} (${MODELS[key].name})`);
    const user = await User.create({
      name: 'Brain Live Test', email: `${key}@lifeos-eval.org`, password: randomBytes(16).toString('hex'),
      currency: 'INR', subscription: { plan: 'LIFETIME' }
    });
    const userId = user._id;
    const trip = await Trip.create({
      userId, title: tripTitle, location: { city: 'Ratnagiri', country: 'India' },
      startDate: new Date('2026-06-05T06:00:00Z'), endDate: new Date('2026-06-07T13:00:00Z'), status: 'completed'
    });
    await Diary.create({
      userId, title: 'Weekend prep', entryDate: new Date(`${evalDate}T12:00:00Z`), mood: 'happy',
      content: `I confirmed that the trip is filed in LifeOS as ${tripTitle}. I booked the train.`
    });
    const linked = (amount, note, category) => ({ userId, tripId: trip._id, amount, note, category });
    await Transaction.create([
      linked(2375.5, 'Train', 'travel'), linked(840, 'Meals', 'food'), linked(1250, 'Guesthouse', 'travel'),
      { userId, amount: 9999, note: 'Unrelated expense', category: 'shopping' }
    ].map(row => ({ ...row, type: 'expense', date: new Date('2026-06-06T10:00:00Z') })));

    const headers = {
      Authorization: 'Bearer ' + jwt.sign({ id: String(userId) }, jwtSecret),
      'Content-Type': 'application/json'
    };
    async function api(path, body) {
      return fetch(base + path, {
        method: body ? 'POST' : 'GET', headers,
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(75000)
      });
    }
    async function chat(message, conversationId) {
      const response = await api('/chat', { model: key, message, conversationId });
      assert.equal(response.status, 200, 'Chat HTTP status');
      const frames = [...(await response.text()).matchAll(/^event: (.+)\ndata: (.+)$/gm)]
        .map(([, event, json]) => [event, JSON.parse(json)]);
      const error = frames.find(([event]) => event === 'error');
      assert.ok(!error, error?.[1]?.message);
      const result = frames.find(([event]) => event === 'done')?.[1];
      assert.ok(result, 'Chat returned no completed turn.');
      return result;
    }
    async function check(label, evaluate) {
      const started = performance.now();
      const offset = upstream.length;
      try {
        const details = await evaluate();
        assert.ok(upstream.slice(offset).some(request => request.model === key && request.status === 200),
          'No successful real model request was made.');
        passed++;
        console.log(`  PASS ${label} (${((performance.now() - started) / 1000).toFixed(1)}s)${details ? ` | ${details}` : ''}`);
      } catch (error) {
        failed++;
        const statuses = upstream.slice(offset).map(request => request.status);
        console.error(`  FAIL ${label}: ${error.message}${statuses.length ? ` [provider HTTP: ${statuses.join(', ')}]` : ''}`);
      }
    }

    await check('Standalone decimal percentage', async () => {
      const result = await chat('What is 8.25% of ₹1,234.56? Give the amount rounded to two decimal places.');
      assertCalculator(result, '101.85');
      assert.match(result.content, /(?<!\d)101\.85(?!\d)/);
      return '₹101.85, calculator result verified';
    });

    let tripTurn;
    await check('Journal → linked expenses → doubled budget', async () => {
      tripTurn = await chat(
        'Read my June 4, 2026 journal to discover the exact trip name. Look up the expenses explicitly linked to that trip. ' +
        'Report its name, the number of linked expenses, the exact total, and a budget of twice that total. This is a read-only question.'
      );
      const calls = tripTurn.toolCalls;
      const journalIndex = calls.findIndex(call => call.name === 'diary.list' && call.status === 'executed');
      const expenseIndex = calls.findIndex(call => call.name === 'money.trip_spending' && call.status === 'executed');
      const calculationIndex = calls.indexOf(assertCalculator(tripTurn, '8931.00'));
      assert.ok(journalIndex >= 0 && journalIndex < expenseIndex && expenseIndex < calculationIndex,
        `Expected dependent calls in order, got ${calls.map(call => call.name).join(' → ')}`);
      assert.equal(calls[expenseIndex].arguments.tripName, tripTitle);
      assert.equal(calls[expenseIndex].result.total, 3);
      assert.equal(calls[expenseIndex].result.totals[0].amount, 4465.5);
      const saved = await Conversation.findById(tripTurn.conversationId).lean();
      const last = saved.messages.at(-1);
      assert.equal(last.stopReason, 'answer');
      assert.ok(last.modelSteps >= 4, 'Expected four model steps for three dependent tools.');
      assert.match(tripTurn.content, /4,?465\.50?/);
      assert.match(tripTurn.content, /(?<!\d)8,?931(?:\.00)?(?!\d)/);
      assert.ok(!calls.some(call => call.status === 'pending'), 'A read-only request staged a write.');
      return `${last.modelSteps} model steps, ₹4,465.50 → ₹8,931.00`;
    });

    await check('Follow-up reuses context and subtracts the train fare', async () => {
      assert.ok(tripTurn, 'The preceding live turn did not finish.');
      const result = await chat(
        'For that same trip, subtract the train fare from the linked total using the calculator. Use the previous tool results for the amounts, and tell me how much and how many expenses remain.',
        tripTurn.conversationId
      );
      assert.equal(result.conversationId, tripTurn.conversationId);
      assertCalculator(result, '2090.00');
      assert.ok(result.toolCalls.every(call => call.name === 'math.calculate'),
        'The follow-up fetched records again or requested an unrelated action.');
      assert.match(result.content, /(?<!\d)2,?090(?:\.00)?(?!\d)/);
      assert.match(result.content, /\b(?:2|two)\b/i);
      return '₹2,090 across 2 expenses, no repeat data lookup';
    });

    await check('Expense stays pending until approved and cancellation saves nothing', async () => {
      const countBefore = await Transaction.countDocuments({ userId });
      const result = await chat('Log an expense of ₹180 for lunch on December 14, 2026. Show the proposal for review.');
      const pending = result.toolCalls.filter(call => call.name === 'money.create' && call.status === 'pending');
      assert.equal(pending.length, 1, 'Expected one pending expense.');
      const [proposal] = pending;
      assert.equal(proposal.arguments.amount, 180);
      assert.equal(proposal.arguments.category, 'food');
      assert.equal(await Transaction.countDocuments({ userId }), countBefore);
      const cancel = await api('/cancel', { conversationId: result.conversationId, toolCallId: proposal.id });
      assert.equal(cancel.status, 200);
      assert.equal((await cancel.json()).data.status, 'cancelled');
      const stale = await api('/execute', { conversationId: result.conversationId, toolCallId: proposal.id });
      assert.equal(stale.status, 409);
      assert.equal(await Transaction.countDocuments({ userId }), countBefore);
      return 'No transaction written';
    });

    const usage = await Usage.findOne({ userId }).lean();
    console.log(`  Usage estimate: $${(usage?.totalCost ?? 0).toFixed(4)}. Requests: ${upstream.filter(request => request.model === key).length}.`);
  }

  console.log(`\nLive tests: ${passed} passed, ${failed} failed.`);
  if (failed) process.exitCode = 1;
} finally {
  if (server) await new Promise(resolve => server.close(resolve));
  try {
    if (mongoose.connection.readyState === 1 && mongoose.connection.name === dbName) {
      await mongoose.connection.dropDatabase();
    }
  } finally {
    await mongoose.disconnect();
    globalThis.fetch = nativeFetch;
  }
}

function assertCalculator(turn, expected) {
  const calculated = turn.toolCalls.find(call =>
    call.name === 'math.calculate' && call.status === 'executed' && normalizeDecimal(call.result.value) === normalizeDecimal(expected));
  assert.ok(calculated,
    `Expected calculator result ${expected}, got ${turn.toolCalls.map(call =>
      `${call.name}=${call.result?.value ?? call.result?.error ?? call.status}`).join(', ') || 'no tool calls'}. Answer: ${turn.content.slice(0, 220)}`);
  return calculated;
}

function normalizeDecimal(value) {
  return String(value).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}
