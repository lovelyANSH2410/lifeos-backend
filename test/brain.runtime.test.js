import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildConversationContext, fitsModelInput } from '../src/modules/brain/runtime/context.js';
import { runTurn } from '../src/modules/brain/runtime/run-turn.js';
import { LIMITS } from '../src/modules/brain/brain.config.js';

const request = { systemPrompt: 'Test', messages: [{ role: 'user', content: 'Find records.' }], tools: [] };
const tokens = { input: 100, output: 10, cached: 0 };

test('repeated calls reuse the result and the run reserves a final answer step', async () => {
  let invoked = 0;
  let steps = 0;
  const tool = { name: 'external.find', category: 'read' };
  const registry = {
    declarations: () => [{ name: 'external_find' }],
    resolve: () => tool,
    async invoke() { invoked++; return { data: ['record'], summary: 'Found one record.' }; }
  };
  const result = await runTurn({
    request, registry, scope: {},
    stage: () => assert.fail('read should not create an approval'),
    async runModel(next) {
      steps++;
      if (steps === LIMITS.maxModelStepsPerTurn) {
        assert.deepEqual(next.tools, []);
        assert.equal(next.messages.at(-1).content.repeated, true);
        return { text: 'Found one source.', chunks: [], calls: [], tokens, cost: 0 };
      }
      return { text: '', chunks: [], calls: [{ id: String(steps), name: 'external_find',
        arguments: steps % 2 ? { q: 'test', limit: 1 } : { limit: 1, q: 'test' } }], tokens, cost: 0 };
    }
  });
  assert.equal(invoked, 1);
  assert.equal(steps, LIMITS.maxModelStepsPerTurn);
  assert.equal(result.toolCalls.length, 1);
  assert.equal(result.reason, 'answer');
});

test('incomplete model output cannot stage a write or call a connector', async () => {
  const result = await runTurn({
    request, scope: {},
    registry: {
      declarations: () => [{ name: 'test_write' }],
      resolve: () => assert.fail('unexpected tool lookup'),
      invoke: () => assert.fail('unexpected connector call')
    },
    stage: () => assert.fail('unexpected draft'),
    async runModel() {
      return { text: '', chunks: [], calls: [{ id: 'truncated', name: 'test_write', arguments: {} }],
        tokens, cost: 0, finishReason: 'length' };
    }
  });
  assert.equal(result.reason, 'incomplete');
  assert.deepEqual(result.toolCalls, []);
});

test('chat context preserves recent dialogue and selects older matching evidence', () => {
  const messages = [
    { role: 'user', content: 'Find the Goa booking.' },
    { role: 'assistant', content: 'I found your Goa booking.', toolCalls: [
      { id: 'trip', name: 'trips.lookup', status: 'executed', result: { summary: 'Goa booking XQ42' } }
    ] },
    ...Array.from({ length: 7 }, () => [{ role: 'user', content: 'Unrelated' },
      { role: 'assistant', content: 'Another response.' }]).flat()
  ];
  const context = buildConversationContext({
    messages, summary: '', actions: new Map(), message: 'What was the Goa booking?',
    systemPrompt: 'Assist normally.', tools: []
  });
  assert.equal(context.messages.at(-1).content, 'What was the Goa booking?');
  assert.match(context.systemPrompt, /Goa booking XQ42/);
  assert.ok(fitsModelInput(context));
});

test('a tool result can displace older chat without losing the active tool call', async () => {
  const registry = {
    declarations: () => [{ name: 'external_find', description: 'Look up the answer.' }],
    resolve: () => ({ name: 'external.find', category: 'read' }),
    async invoke() { return { data: [{ excerpt: 'x'.repeat(1800) }] }; }
  };
  const history = [{ role: 'user', content: 'Old question' }, { role: 'assistant', content: 'h'.repeat(14000) }];
  let steps = 0;
  const result = await runTurn({
    request: { ...request, messages: [...history, ...request.messages] },
    registry, scope: {},
    stage: () => assert.fail('unexpected write'),
    async runModel(next) {
      assert.ok(fitsModelInput(next));
      if (++steps === 1) {
        assert.equal(next.messages[0].content, 'Old question');
        return { text: '', calls: [{ id: 'lookup', name: 'external_find', arguments: {} }], tokens, cost: 0 };
      }
      assert.equal(next.messages[0].content, 'Find records.');
      assert.equal(next.messages[1].toolCalls[0].id, 'lookup');
      assert.equal(next.messages[2].toolCallId, 'lookup');
      return { text: 'I found the result.', calls: [], tokens, cost: 0 };
    }
  });
  assert.equal(result.reason, 'answer');
  assert.equal(steps, 2);
});
