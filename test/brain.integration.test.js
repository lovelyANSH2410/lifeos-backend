import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import express from 'express';
import jwt from 'jsonwebtoken';

const load = path => import('../src/' + path);
const uri = process.env.BRAIN_TEST_MONGODB_URI;
const fixtureHost = uri && new URL(uri);
if (fixtureHost?.protocol !== 'mongodb:' || !['127.0.0.1', 'localhost', '[::1]'].includes(fixtureHost.hostname)) {
  throw new Error('Set BRAIN_TEST_MONGODB_URI to a disposable local MongoDB server.');
}
const dbName = 'brain_regression_' + randomUUID().replaceAll('-', '');
Object.assign(process.env, { NODE_ENV: 'test', PORT: '3000', JWT_SECRET: 'test-secret', JWT_EXPIRE: '1h',
  GOOGLE_AI_API_KEY: 'test', OPENAI_API_KEY: 'test', MONGODB_URI: uri, BRAIN_DAILY_COST_LIMIT_USD: '1.20' });

const reports = [];
const nativeFetch = globalThis.fetch;
const providerPlans = [];
const providerCalls = { openai: 0, gemini: 0 };
globalThis.fetch = async (resource, options) => {
  const url = new URL(typeof resource === 'string' || resource instanceof URL ? resource : resource.url);
  if (url.hostname === '127.0.0.1') return nativeFetch(resource, options);
  if (url.hostname === 'generativelanguage.googleapis.com') {
    providerCalls.gemini++;
    const plan = providerPlans.shift();
    assert.equal(plan?.gemini, true);
    if (plan.check) plan.check(JSON.parse(options.body));
    const event = {
      candidates: [{ content: { role: 'model', parts: plan.parts ?? [{ text: plan.text }] } }],
      usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, cachedContentTokenCount: 0 }
    };
    return new Response('data: ' + JSON.stringify(event) + '\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  }
  assert.equal(url.hostname, 'api.openai.com');
  providerCalls.openai++;
  assert.ok(providerPlans.length, 'unexpected provider call');
  const plan = providerPlans.shift();
  if (plan.check) plan.check(JSON.parse(options.body));
  const calls = plan.tools ?? (plan.tool ? [{ name: plan.tool, args: plan.args }] : []);
  const frames = [];
  if (plan.text) frames.push({ delta: { content: plan.text } });
  if (calls.length) frames.push({ delta: { tool_calls: calls.map(({ name, args }, index) => ({
    index, id: 'tool_mock_' + index, function: { name, arguments: JSON.stringify(args) }
  })) } });
  const events = frames.map(choice => ({ choices: [choice] }));
  events.push({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } });
  return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') + 'data: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } });
};

let server;
try {
  await mongoose.connect(uri, { dbName });
  const [
    { default: routes }, { default: User }, { default: Diary }, { default: Trip }, { default: Tx },
    { default: Action }, { default: Memory }, { default: Usage }, { LIMITS }, { dayBoundary },
    { validateToolArgs }
  ] = await Promise.all([
    load('modules/brain/brain.routes.js'), load('modules/auth/auth.schema.js'), load('modules/diary/diary.model.js'),
    load('modules/trips/trip.model.js'), load('modules/money/transactions/transaction.model.js'),
    load('modules/brain/models/action.model.js'), load('modules/brain/models/memory.model.js'),
    load('modules/brain/models/usage.model.js'), load('modules/brain/brain.config.js'),
    load('modules/brain/calendar.js'), load('modules/brain/tools/registry.js')
  ]);
  await Promise.all([Action.init(), Memory.init(), Usage.init(), Diary.init(), Tx.init()]);
  assert.equal(dayBoundary('2026-12-14', 'Asia/Kolkata').toISOString(), '2026-12-13T18:30:00.000Z');
  assert.equal(dayBoundary('2026-03-08', 'America/New_York', true).toISOString(), '2026-03-09T03:59:59.999Z');
  assert.throws(() => validateToolArgs('diary.list', { fromDate: '2026-02-29' }));
  assert.throws(() => validateToolArgs('diary.list', { limit: 400 }));
  assert.throws(() => validateToolArgs('diary.create', { content: 'draft', userId: 'someone-else' }));
  reports.push('Calendar boundaries and strict validation');

  const user = await User.create({ name: 'Test Owner', email: 'owner@example.org', password: 'test-password', subscription: { plan: 'LIFETIME' } });
  const stranger = await User.create({ name: 'Another Owner', email: 'other@example.org', password: 'test-password', subscription: { plan: 'LIFETIME' } });
  const tokenFor = person => jwt.sign({ id: String(person._id) }, process.env.JWT_SECRET);
  const app = express();
  app.use(express.json());
  app.use('/brain', routes);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  async function call(path, method = 'GET', body, person = user) {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/brain' + path, {
      method, headers: { Authorization: 'Bearer ' + tokenFor(person), 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const payload = await response.text();
    if (!payload.startsWith('event: ')) {
      return response.headers.get('content-type')?.includes('application/json')
        ? { status: response.status, ...JSON.parse(payload) }
        : { status: response.status };
    }
    const frames = [...payload.matchAll(/^event: (.+)\ndata: (.+)$/gm)];
    return { ...Object.fromEntries(frames.map(([, type, data]) => [type, JSON.parse(data)])),
      events: frames.map(([, type]) => type) };
  }
  let conversationId;
  async function propose(tool, args) {
    providerPlans.push({ tool, args });
    if (['diary_list', 'diary_get', 'money_list', 'money_trip_spending'].includes(tool)) {
      providerPlans.push({ text: 'Here are the records.' });
    }
    const response = await call('/chat', 'POST', { message: 'Test ' + tool, model: 'openai', conversationId });
    assert.ok(response.done, JSON.stringify(response));
    conversationId = response.done.conversationId;
    return response.done;
  }
  const actionRequest = id => ({ conversationId, toolCallId: id });

  const entry = (await propose('diary_create', { content: 'An unconfirmed draft', entryDate: '2026-12-14' })).toolCalls[0];
  assert.equal(entry.status, 'pending');
  assert.equal(await Memory.countDocuments(), 0);
  assert.equal(await Diary.countDocuments(), 0);
  assert.equal((await call('/execute', 'POST', actionRequest(entry.id), stranger)).status, 404);
  assert.equal((await call('/execute', 'POST', { ...actionRequest(entry.id), editedArgs: { content: ' ', entryDate: '2026-12-14' } })).status, 400);
  const [a, b] = await Promise.all(['First', 'Second'].map(content => call('/execute', 'POST', {
    ...actionRequest(entry.id), editedArgs: { content, entryDate: '2026-12-14' }
  })));
  assert.ok([a, b].some(response => response.data?.status === 'executed'), JSON.stringify([a, b]));
  assert.equal(await Diary.countDocuments(), 1);
  const saved = await Diary.findOne();
  assert.equal((await call('/execute', 'POST', actionRequest(entry.id))).data.status, 'executed');
  assert.equal(String(saved._id), entry.id);
  const cancelled = (await propose('diary_create', { content: 'Cancelled' })).toolCalls[0];
  assert.equal((await call('/cancel', 'POST', actionRequest(cancelled.id))).data.status, 'cancelled');
  assert.equal((await call('/execute', 'POST', actionRequest(cancelled.id))).status, 409);
  const expired = (await propose('diary_create', { content: 'Expired' })).toolCalls[0];
  await Action.updateOne({ _id: expired.id }, { $set: { expiresAt: new Date(0) } });
  assert.equal((await call('/execute', 'POST', actionRequest(expired.id))).status, 409);
  const archive = (await propose('diary_archive', { entryId: entry.id })).toolCalls[0];
  assert.equal((await call('/execute', 'POST', actionRequest(archive.id))).status, 400);
  assert.equal((await call('/execute', 'POST', { ...actionRequest(archive.id), confirmation: 'ARCHIVE' })).data.status, 'executed');
  assert.equal((await Diary.findById(entry.id)).isArchived, true);
  assert.equal((await call('/conversations/' + conversationId)).data.messages.flatMap(item => item.toolCalls)
    .find(action => action?.id === expired.id).status, 'expired');
  reports.push('Concurrent confirmation, ownership, edits, replay, expiry, cancellation, archive and history');

  await Memory.create({ userId: user._id, type: 'semantic', content: 'LEGACY_INFERRED', source: { extractionMethod: 'auto' } });
  const preference = 'I prefer concise answers.';
  providerPlans.push({ tool: 'memory_remember', args: { kind: 'semantic', quote: preference } });
  providerPlans.push({ text: 'Got it.', check: request => {
    assert.ok(request.tools.every(tool => tool.function.name !== 'memory_remember'));
  } });
  const remembrance = await call('/chat', 'POST', { message: preference, model: 'openai', conversationId });
  assert.equal(remembrance.done.content, 'Got it.');
  assert.deepEqual(remembrance.done.toolCalls, []);
  assert.equal(remembrance.done.memoriesExtracted, undefined);
  const persisted = await Memory.findOne({ userId: user._id, content: preference });
  assert.equal(persisted.source.extractionMethod, 'auto');
  assert.equal(String(persisted.source.conversationId), conversationId);
  assert.equal(persisted.isVerified, true);
  assert.equal((await call('/preferences')).status, 404);

  providerPlans.push({ text: 'Hi.', check: request => {
    assert.match(request.messages[0].content, /I prefer concise answers/);
    assert.doesNotMatch(request.messages[0].content, /LEGACY_INFERRED/);
  } });
  assert.ok((await call('/chat', 'POST', { message: 'Hi', model: 'openai' })).done);

  const event = 'I moved to Pune last week.';
  providerPlans.push({ text: 'How was the move?', tools: [
    { name: 'memory_remember', args: { kind: 'semantic', quote: preference } },
    { name: 'memory_remember', args: { kind: 'episodic', quote: event } },
    { name: 'memory_remember', args: { kind: 'semantic', quote: 'My API key is example.' } }
  ] });
  assert.ok((await call('/chat', 'POST', {
    message: preference + ' ' + event + ' My API key is example.', model: 'openai', conversationId
  })).done);
  assert.equal(await Memory.countDocuments({ userId: user._id, isVerified: true }), 2);
  assert.ok((await Memory.findOne({ content: event })).source.localDate);

  const draft = 'I went sailing yesterday.';
  providerPlans.push({ tools: [
    { name: 'diary_create', args: { content: draft } },
    { name: 'memory_remember', args: { kind: 'episodic', quote: draft } }
  ] });
  const draftResponse = await call('/chat', 'POST', { message: draft, model: 'openai', conversationId });
  assert.equal(draftResponse.done.toolCalls.length, 1);
  await call('/cancel', 'POST', actionRequest(draftResponse.done.toolCalls[0].id));
  assert.equal(await Memory.countDocuments({ content: draft }), 0);
  reports.push('Silent automatic preferences and events, cross-chat recall, deduplication, and draft exclusion');

  const trip = await Trip.create({ userId: user._id, title: 'Goa June', location: { city: 'Goa', country: 'India' },
    startDate: new Date('2026-06-01'), endDate: new Date('2026-06-03') });
  const money = (await propose('money_create', { category: 'food', type: 'expense', amount: 93.5,
    date: '2026-06-02', tripName: 'Goa June' })).toolCalls[0];
  assert.equal(money.targetLabel, 'Goa June');
  const receipt = await call('/execute', 'POST', actionRequest(money.id));
  assert.equal(receipt.data.status, 'executed');
  assert.equal(String((await Tx.findById(money.id)).tripId), String(trip._id));
  const date = new Date('2026-06-02');
  const base = { category: 'food', type: 'expense', date };
  await Tx.insertMany([
    ...Array.from({ length: 11 }, () => ({ ...base, userId: user._id, tripId: trip._id, amount: 0.1 })),
    { ...base, userId: user._id, amount: 1000 }, { ...base, userId: stranger._id, tripId: trip._id, amount: 5000 }
  ]);
  const report = (await propose('money_trip_spending', { tripName: 'Goa June' })).toolCalls[0].result;
  assert.equal(report.total, 12);
  assert.equal(report.totals[0].amount, 94.6);
  assert.equal(report.data.length, 10);
  assert.equal(report.trip._id, String(trip._id));
  assert.match(report.summary, /Showing 10 of 12/);
  const olderExpense = await Tx.findOne({ userId: user._id, amount: 1000 });
  const link = (await propose('money_link_trip', { transactionId: String(olderExpense._id), tripName: 'Goa June' })).toolCalls[0];
  assert.equal((await call('/execute', 'POST', actionRequest(link.id))).data.status, 'executed');
  assert.equal(String((await Tx.findById(olderExpense._id)).tripId), String(trip._id));
  reports.push('Money capture, linking old expenses and trip totals over the full result set');

  providerPlans.push({ tool: 'diary_list', args: { fromDate: '2026-12-01', toDate: '2026-12-31' } });
  providerPlans.push({ text: 'No active entries this month.', check: request => {
    const output = request.messages.find(item => item.role === 'tool');
    assert.match(output.content, /Showing 0 of 0/);
    assert.ok(request.tools.length);
    assert.equal(output.tool_call_id, request.messages.at(-2).tool_calls[0].id);
  } });
  const diarySummary = await call('/chat', 'POST', { message: 'summarize my journal', model: 'openai', conversationId });
  assert.equal(diarySummary.done.content, 'No active entries this month.');
  assert.equal(diarySummary.done.tokens.input, 200);
  const journal = await Diary.create({ userId: user._id, title: 'Weekend dinner', content: 'Dinner was near the station.' });
  providerPlans.push(
    { tool: 'diary_list', args: { limit: 1 }, text: 'I’ll check the journal.' },
    { tool: 'diary_get', args: { entryId: String(journal._id) }, check: request => {
      assert.match(request.messages.at(-1).content, new RegExp(String(journal._id)));
    } },
    { tool: 'money_list', args: { type: 'expense', category: 'food' }, check: request => {
      assert.match(request.messages.at(-1).content, /Dinner was near the station/);
      assert.equal(request.messages.filter(item => item.role === 'tool').length, 2);
    } },
    { text: 'I found the journal entry and related expense records.', check: request => {
      assert.match(request.messages.at(-1).content, /Expenses:/);
      assert.equal(request.messages.filter(item => item.role === 'tool').length, 3);
    } }
  );
  const chain = await call('/chat', 'POST', { message: 'Compare my weekend diary with food spending.', model: 'openai', conversationId });
  assert.equal(chain.done.toolCalls.length, 3);
  assert.equal(chain.done.tokens.input, 400);
  assert.equal(chain.events[0], 'token');
  assert.equal(chain.events[1], 'reset');
  assert.deepEqual(chain.events.slice(-2), ['token', 'done']);
  assert.equal(new Set(chain.done.toolCalls.map(item => item.id)).size, 3);
  providerPlans.push({ text: 'I still have the earlier records.', check: request => {
    assert.match(request.messages[0].content, /recentToolObservations/);
    assert.match(request.messages[0].content, /money.link_trip/);
    assert.match(request.messages[0].content, /Weekend dinner/);
    assert.ok(request.messages.some(item => item.role === 'assistant' && item.content.includes('related expense records')));
  } });
  assert.ok((await call('/chat', 'POST', { message: 'Can you revisit the related receipts?', model: 'openai', conversationId })).done);
  reports.push('Dependent calls across three LifeOS tools and context for a follow-up');

  providerPlans.push(
    { gemini: true, parts: [
      { functionCall: { id: 'journal-call', name: 'diary_list', args: { limit: 1 } }, thoughtSignature: 'dGVzdA==' },
      { functionCall: { id: 'money-call', name: 'money_list', args: { type: 'expense' } } }
    ] },
    { gemini: true, text: 'I checked both sources.', check: request => {
      const [calls, results] = request.contents.slice(-2);
      assert.equal(calls.role, 'model');
      assert.equal(calls.parts[0].thoughtSignature, 'dGVzdA==');
      assert.equal(results.role, 'user');
      assert.deepEqual(results.parts.map(part => part.functionResponse.id), ['journal-call', 'money-call']);
    } }
  );
  const batch = await call('/chat', 'POST', { message: 'Compare diary and money.', model: 'gemini', conversationId });
  assert.equal(batch.done.toolCalls.length, 2);
  assert.equal(batch.done.tokens.input, 200);
  reports.push('Gemini preserves model signatures and groups parallel tool responses');

  providerPlans.push({ gemini: true, text: 'Gemini ready' });
  const gemini = await call('/chat', 'POST', { message: 'Hello', model: 'gemini', conversationId });
  assert.ok(gemini.done, JSON.stringify(gemini));
  assert.equal(gemini.done.content, 'Gemini ready');
  assert.equal(gemini.done.tokens.output, 20);
  providerPlans.push({ tool: 'math_calculate', args: { expression: '4465.50 * 2', decimalPlaces: 2 } });
  providerPlans.push({ text: 'The doubled budget is ₹8,931.00.', check: request => {
    const output = JSON.parse(request.messages.at(-1).content);
    assert.equal(output.evidence.value, '8931.00');
    assert.equal(output.evidence.rounded, false);
  } });
  const calculation = await call('/chat', 'POST', { message: 'Double 4465.50', model: 'openai', conversationId });
  assert.equal(calculation.done.toolCalls[0].name, 'math.calculate');
  assert.match(calculation.done.content, /8,931\.00/);
  reports.push('Calculator result reaches the model through the tool transcript');

  const usage = await Usage.findOne({ userId: user._id });
  assert.ok(Math.abs(usage.totalCost - (providerCalls.openai * 0.000072 + providerCalls.gemini * 0.000027)) < 1e-9, JSON.stringify(usage));
  assert.ok(Math.abs(usage.reservedCost) < 1e-9);
  assert.equal(usage.models.openai, true);
  assert.equal(usage.models.gemini, true);
  assert.equal(usage.memoriesExtracted, 2);
  await Usage.updateOne({ _id: usage._id }, { $set: { totalCost: 1.199 } });
  const capped = await call('/chat', 'POST', { message: 'At the spend cap', model: 'openai', conversationId });
  assert.match(capped.error.message, /Daily AI usage limit/);
  assert.equal(providerPlans.length, 0);
  await Usage.updateOne({ _id: usage._id }, { $set: { turns: LIMITS.maxDailyTurns } });
  assert.equal((await call('/chat', 'POST', { message: 'Too many turns', model: 'openai', conversationId })).status, 429);
  reports.push('SSE summaries, both provider adapters, usage settlement, and budget caps');
  const { prepareSession } = await load('modules/brain/live/service.js');
  const { newLiveTurn } = await load('modules/brain/live/tools.js');
  const { toolRegistry } = await load('modules/brain/tools/registry.js');
  const frames = [];
  const changes = [];
  const voice = await prepareSession(String(user._id), null, event => frames.push(event), action => changes.push(action));
  try {
    assert.deepEqual(voice.tools.declarations, [
      ...toolRegistry.declarations(), (await load('modules/brain/memory/capture.js')).memoryTool
    ]);
    const dispatch = (turn, tool, args) => voice.tools.call(tool, JSON.stringify(args), turn);
    const review = () => frames.findLast(frame => frame.type === 'review');
    const actionFor = frame => ({ conversationId: frame.conversationId, toolCallId: frame.message.toolCalls[0].id });

    const wrong = newLiveTurn();
    const expenseArgs = { type: 'expense', category: 'food', amount: 72, date: '2026-12-07' };
    assert.equal((await dispatch(wrong, 'money_create', expenseArgs)).status, 'pending_approval');
    const first = review();
    assert.equal(await Tx.findById(actionFor(first).toolCallId), null);
    assert.equal((await call('/execute', 'POST', actionFor(first), stranger)).status, 404);
    wrong.signalController.abort();
    const retiring = voice.invalidate();
    assert.equal((await call('/execute', 'POST', actionFor(first))).status, 409);
    await retiring;

    const corrected = newLiveTurn();
    const correctedArgs = { ...expenseArgs, amount: 27, date: '2026-12-08' };
    const [one, two] = await Promise.all([
      dispatch(corrected, 'money_create', correctedArgs),
      dispatch(corrected, 'money_create', { amount: 27, ...correctedArgs })
    ]);
    assert.equal(one.status, 'pending_approval');
    assert.equal(two.status, 'pending_approval');
    assert.equal(frames.filter(frame => frame.type === 'review').length, 2);
    const second = review();
    assert.equal(second.conversationId, first.conversationId);
    assert.equal(second.message.toolCalls[0].arguments.date, '2026-12-08');
    assert.notEqual(actionFor(second).toolCallId, actionFor(first).toolCallId);
    const [approved, duplicate] = await Promise.all([
      call('/execute', 'POST', actionFor(second)),
      call('/execute', 'POST', actionFor(second))
    ]);
    assert.ok([approved, duplicate].some(item => item.data?.status === 'executed'));
    assert.equal(await Tx.countDocuments({ _id: actionFor(second).toolCallId }), 1);
    const correctedRecord = await Tx.findById(actionFor(second).toolCallId);
    assert.equal(correctedRecord.amount, 27);
    assert.equal(correctedRecord.date.toISOString(), dayBoundary('2026-12-08', 'Asia/Kolkata').toISOString());
    assert.ok(changes.some(item => item.id === actionFor(second).toolCallId && item.status === 'executed'));

    const archiving = newLiveTurn();
    assert.equal((await dispatch(archiving, 'diary_archive', { entryId: String(journal._id) })).status, 'pending_approval');
    const archiveCard = review();
    assert.equal((await dispatch(archiving, 'execute', { confirmation: 'ARCHIVE' })).error, 'This tool is unavailable in LifeOS.');
    assert.equal((await call('/execute', 'POST', actionFor(archiveCard))).status, 400);
    assert.notEqual((await Diary.findById(journal._id)).isArchived, true);
    assert.equal((await call('/execute', 'POST', { ...actionFor(archiveCard), confirmation: 'ARCHIVE' })).data.status, 'executed');
    assert.equal((await Diary.findById(journal._id)).isArchived, true);

    const outstanding = newLiveTurn();
    assert.equal((await dispatch(outstanding, 'diary_create', { content: 'Close without writing.' })).status, 'pending_approval');
    const last = review();
    await voice.close();
    assert.equal((await call('/execute', 'POST', actionFor(last))).status, 409);
    assert.equal(await Diary.findById(actionFor(last).toolCallId), null);
    assert.equal((await Action.findById(actionFor(last).toolCallId)).status, 'cancelled');

    const spoken = newLiveTurn();
    const preference = 'I prefer planning trips in the morning.';
    spoken.transcript = preference;
    spoken.completed = true;
    assert.deepEqual(await dispatch(spoken, 'memory_remember', { kind: 'semantic', quote: preference }), { status: 'received' });
    assert.deepEqual(spoken.memories, [{ kind: 'semantic', quote: preference }]);
    const fabricated = newLiveTurn();
    fabricated.transcript = 'I like mornings.';
    fabricated.completed = true;
    await dispatch(fabricated, 'memory_remember', { kind: 'semantic', quote: 'I prefer long meetings.' });
    assert.equal((await voice.save([spoken, fabricated])).conversationId, first.conversationId);
    assert.equal(await Memory.countDocuments({ userId: user._id, content: preference }), 1);
    assert.equal(await Memory.countDocuments({ userId: user._id, content: 'I prefer long meetings.' }), 0);
    const savedThread = (await call('/conversations/' + first.conversationId)).data;
    assert.equal(savedThread.messages.flatMap(item => item.toolCalls)
      .find(item => item.id === actionFor(second).toolCallId).status, 'executed');
    assert.ok(savedThread.messages.some(item => item.source === 'live' && item.content.includes(preference)));
  } finally {
    await voice.close();
  }
  reports.push('Live registry parity, durable reviews, spoken correction, replay, typed ARCHIVE, disconnect and grounded memory');
  console.log(reports.map(report => 'PASS ' + report).join('\n'));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  if (server) await new Promise(resolve => server.close(resolve));
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}
