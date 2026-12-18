import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import express from 'express';
import WebSocket from 'ws';
import { connectFish } from '../src/modules/brain/live/fish.js';
import { createLiveTransport, liveSocketPath } from '../src/modules/brain/live/routes.js';
import { calculatorConnector } from '../src/modules/brain/connectors/calculator.js';
import { createToolRegistry } from '../src/modules/brain/tools/create-registry.js';
import { createLiveTools } from '../src/modules/brain/live/tools.js';
import { buildConversationContext } from '../src/modules/brain/runtime/context.js';

const nextTick = () => new Promise(resolve => setImmediate(resolve));

class Upstream extends EventEmitter {
  readyState = WebSocket.OPEN;
  sent = [];
  send(data) { this.sent.push(JSON.parse(data)); }
  terminate() { this.readyState = WebSocket.CLOSED; this.emit('close'); }
  receive(data) { this.emit('message', Buffer.from(JSON.stringify(data))); }
}

test('hosted Fish protocol streams audio, dispatches declared tools, and drops interrupted output', async () => {
  const upstream = new Upstream();
  const frames = [];
  let sessionCount = 0;
  const fish = connectFish({
    apiKey: 'synthetic-fixture-key',
    connect(url, options) {
      assert.equal(url, 'wss://api.fish.audio/v1/realtime?model=realtime-1-mini');
      assert.deepEqual(options.headers, { Authorization: 'Bearer synthetic-fixture-key' });
      return upstream;
    },
    instructions: 'Synthetic fixture',
    tools: createLiveTools({ registry: createToolRegistry([calculatorConnector]), scope: {}, propose: assert.fail }),
    onInterrupt() {},
    emit: event => frames.push(event),
    onActivity() {},
    onSession() { sessionCount++; },
    onFailure: assert.fail
  });
  upstream.receive({ type: 'session.created' });
  assert.equal(sessionCount, 1);
  assert.deepEqual(upstream.sent[0].session.tools.map(tool => tool.name), ['math_calculate']);
  assert.equal(upstream.sent[0].session.audio.input.format.rate, 24000);
  upstream.receive({ type: 'session.updated' });
  assert.deepEqual(frames.pop(), { type: 'ready' });
  fish.append(Buffer.alloc(1920, 8));
  assert.equal(upstream.sent.at(-1).type, 'input_audio_buffer.append');
  assert.equal(Buffer.from(upstream.sent.at(-1).audio, 'base64').byteLength, 1920);

  upstream.receive({ type: 'input_audio_buffer.committed', item_id: 'u1' });
  upstream.receive({ type: 'response.created', response: { id: 'r1' } });
  const tool = { type: 'response.function_call_arguments.done', response_id: 'r1', call_id: 'calculate_once',
    name: 'math_calculate', arguments: '{"expression":"4640.50 / 2","decimalPlaces":2}' };
  upstream.receive(tool);
  upstream.receive(tool);
  upstream.receive({ ...tool, call_id: 'archiving_denied', name: 'diary_archive' });
  upstream.receive({ ...tool, call_id: 'bad_args', arguments: '{"expression":"1+2","userId":"another-user"}' });
  await nextTick();
  const outputs = upstream.sent.filter(event => event.item?.type === 'function_call_output').map(event => event.item);
  assert.equal(outputs.filter(item => item.call_id === tool.call_id).length, 1);
  assert.equal(JSON.parse(outputs.find(item => item.call_id === tool.call_id).output).evidence.value, '2320.25');
  assert.match(JSON.parse(outputs.find(item => item.call_id === 'archiving_denied').output).error, /unavailable/);
  assert.match(JSON.parse(outputs.find(item => item.call_id === 'bad_args').output).error, /unsupported field/);
  assert.equal(upstream.sent.some(event => event.type === 'response.create'), false);

  upstream.receive({ type: 'response.output_audio.delta', response_id: 'r1', delta: 'AAAA' });
  upstream.receive({ type: 'response.output_audio_transcript.delta', response_id: 'r1', delta: 'Interrupted and never completed.' });
  upstream.receive({ type: 'input_audio_buffer.speech_started' });
  upstream.receive({ type: 'response.output_audio.delta', response_id: 'r1', delta: 'BBBB' });
  assert.deepEqual(frames.filter(event => event.type === 'audio').map(event => event.audio), ['AAAA']);
  assert.ok(frames.some(event => event.interrupt));
  fish.interrupt();
  assert.equal(upstream.sent.at(-1).type, 'response.cancel');
  upstream.receive({ type: 'response.done', response: { id: 'r1', status: 'cancelled' } });

  upstream.receive({ type: 'input_audio_buffer.speech_stopped' });
  upstream.receive({ type: 'input_audio_buffer.committed', item_id: 'u2' });
  upstream.receive({ type: 'response.created', response: { id: 'r2' } });
  upstream.receive({ type: 'response.output_audio_transcript.delta', response_id: 'r2', delta: 'The result is 2,320.25.' });
  upstream.receive({ type: 'response.done', response: { id: 'r2', status: 'completed', output: [{ type: 'message' }] } });
  upstream.receive({ type: 'conversation.item.input_audio_transcription.failed', item_id: 'u1' });
  upstream.receive({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u2', transcript: 'What was that again?' });
  assert.deepEqual(fish.close().turns.map(({ transcript, replies, tools }) => ({
    transcript, replies, summaries: tools.map(tool => tool.result.summary)
  })), [
    { transcript: '', replies: [], summaries: ['4640.50 / 2 = 2320.25.'] },
    { transcript: 'What was that again?', replies: ['The result is 2,320.25.'], summaries: [] }
  ]);
});

test('Live socket checks tickets, reports its countdown, and enforces idle and call limits', async t => {
  let availability = 'setup_required';
  let opened = 0;
  let closed = 0;
  let saved = 0;
  let markActivity;
  const debits = [];
  const clientSockets = new Set();
  const sweep = [];
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    if (req.get('authorization') !== 'Bearer test-user') return res.sendStatus(401);
    req.user = { id: 'test-user' };
    next();
  });
  const transport = createLiveTransport({
    status: () => availability,
    authorize: async (userId, id) => {
      assert.equal(userId, 'test-user');
      if (id !== 'owned') throw Object.assign(new Error('Conversation not found.'), { status: 404 });
    },
    reserve: async () => ({ apiKey: 'synthetic-fixture-key', settle: async seconds => { debits.push(seconds); } }),
    prepareSession: async (userId, id) => {
      assert.equal(userId, 'test-user');
      assert.equal(id, 'owned');
      return {
        close() {},
        async save(turns) {
          assert.equal(turns[0].transcript, 'Calculate 1 plus 1.');
          saved++;
          return { conversationId: id, message: { source: 'live', content: 'Fixture recap' } };
        }
      };
    },
    startFish({ emit, onSession, onActivity }) {
      opened++;
      markActivity = onActivity;
      queueMicrotask(() => { onSession(); emit({ type: 'ready' }); });
      return {
        append: audio => { assert.equal(audio.length, 1920); emit({ type: 'audio', audio: audio.toString('base64') }); },
        interrupt() { emit({ type: 'listening', interrupt: true }); },
        close() { closed++; return { turns: [{ transcript: 'Calculate 1 plus 1.' }] }; }
      };
    }
  });
  app.use('/api/brain/live', transport.router);
  const server = createServer(app);
  server.on('upgrade', transport.upgrade);
  server.on('connection', socket => { sweep.push(socket); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    for (const socket of clientSockets) socket.terminate();
    for (const socket of sweep) socket.destroy();
    server.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const origin = 'http://127.0.0.1:5173';
  const headers = { Authorization: 'Bearer test-user', Origin: origin, 'Content-Type': 'application/json' };
  const ticketFor = (conversationId, shareWithFish = true) => fetch(base + '/api/brain/live/ticket', {
    method: 'POST', headers, body: JSON.stringify({ conversationId, shareWithFish })
  });
  assert.equal(await fetch(base + '/api/brain/live').then(result => result.status), 401);
  assert.equal((await fetch(base + '/api/brain/live', { headers }).then(result => result.json())).data.status, 'setup_required');
  assert.equal((await ticketFor('owned')).status, 503);
  availability = 'ready';
  assert.equal((await ticketFor('owned', false)).status, 400);
  assert.equal((await ticketFor('another-user')).status, 404);
  const { data: { ticket } } = await ticketFor('owned').then(result => result.json());
  const open = (token, from = origin) => {
    const client = new WebSocket(base.replace('http', 'ws') + liveSocketPath, ['lifeos-live-v1', token], { origin: from });
    clientSockets.add(client);
    return client;
  };
  assert.match((await once(open(ticket, 'https://example.test'), 'error'))[0].message, /403/);
  const client = open(ticket);
  const frames = [];
  client.on('message', data => {
    const event = JSON.parse(data);
    frames.push(event);
    if (event.type === 'ready') client.send(Buffer.alloc(1920));
    if (event.type === 'audio') client.send('interrupt');
    if (event.type === 'listening') client.send('end');
  });
  await once(client, 'close');
  assert.deepEqual(frames.map(event => event.type), ['ready', 'audio', 'listening', 'ending', 'recap']);
  assert.ok(frames[0].remainingMs > 590_000 && frames[0].remainingMs <= 600_000);
  assert.match((await once(open(ticket), 'error'))[0].message, /403/);
  assert.equal(opened, 1);
  assert.equal(closed, 1);
  assert.equal(saved, 1);
  assert.deepEqual(debits, [1]);

  const second = await ticketFor('owned').then(result => result.json());
  const lost = open(second.data.ticket);
  await once(lost, 'message');
  lost.terminate();
  await once(lost, 'close');
  for (let i = 0; i < 20 && closed < 2; i++) await nextTick();
  assert.equal(closed, 2);

  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  function advance(ms) {
    now += ms;
    t.mock.timers.tick(ms);
  }
  async function startTimedCall() {
    const { data: { ticket: timedTicket } } = await ticketFor('owned').then(result => result.json());
    const socket = open(timedTicket);
    const events = [];
    socket.on('message', data => events.push(JSON.parse(data)));
    await once(socket, 'message');
    assert.deepEqual(events[0], { type: 'ready', remainingMs: 600_000 });
    return { socket, events };
  }

  const idle = await startTimedCall();
  advance(34_999);
  assert.equal(idle.events.length, 1);
  const idleClosed = once(idle.socket, 'close');
  advance(1);
  await idleClosed;
  assert.match(idle.events.find(event => event.type === 'ending').message, /silence/);
  assert.equal(debits.at(-1), 35);

  const capped = await startTimedCall();
  for (let elapsed = 30_000; elapsed < 600_000; elapsed += 30_000) {
    advance(30_000);
    markActivity();
  }
  advance(29_999);
  assert.equal(capped.events.length, 1);
  const cappedClosed = once(capped.socket, 'close');
  advance(1);
  await cappedClosed;
  assert.match(capped.events.find(event => event.type === 'ending').message, /10-minute limit/);
  assert.equal(debits.at(-1), 600);
});

test('Chat uses a saved Live recap as history and does not invent a user turn', () => {
  const request = buildConversationContext({
    messages: [{ role: 'system', source: 'live', content: 'Caller transcript unavailable.',
      toolCalls: [{ id: 'read', name: 'math.calculate', status: 'executed', result: { summary: '1 + 1 = 2' } },
        { id: 'draft', name: 'diary.create', status: 'cancelled', result: { summary: 'Unapproved draft' } }] }],
    summary: '', actions: new Map(), message: 'Multiply that by five.', systemPrompt: 'Use historical evidence.', tools: []
  });
  assert.match(request.systemPrompt, /1 \+ 1 = 2/);
  assert.doesNotMatch(request.systemPrompt, /Unapproved draft/);
  assert.deepEqual(request.messages, [{ role: 'user', content: 'Multiply that by five.' }]);
});
