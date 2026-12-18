import assert from 'node:assert/strict';
import { test } from 'node:test';

Object.assign(process.env, {
  DOTENV_CONFIG_PATH: '/dev/null', NODE_ENV: 'test', PORT: '3000',
  MONGODB_URI: 'mongodb://127.0.0.1:27017/fixture', JWT_SECRET: 'synthetic-fixture',
  JWT_EXPIRE: '1h', GOOGLE_AI_API_KEY: 'fixture', OPENAI_API_KEY: 'fixture'
});

const { toolRegistry } = await import('../src/modules/brain/tools/registry.js');
const { recordSections } = await import('../src/modules/brain/connectors/record-sections.js');
const { buildConversationContext, fitsModelInput } = await import('../src/modules/brain/runtime/context.js');
const { createLiveTools, newLiveTurn } = await import('../src/modules/brain/live/tools.js');

const id = '507f1f77bcf86cd799439011';
const userId = '507f1f77bcf86cd799439012';
const context = { currentDate: '2026-12-18', timeZone: 'Asia/Kolkata', currency: 'INR' };

function queryReturning(value) {
  return { select() { return this; }, async lean() { return value; } };
}

test('record schemas fit Chat and advertise CRUD to Live with approval on writes', async () => {
  const tools = toolRegistry.declarations();
  assert.ok(fitsModelInput(buildConversationContext({
    messages: [], actions: new Map(), message: 'Add a wishlist item.', systemPrompt: 'Use available tools.', tools
  })));
  const approvals = [];
  const live = createLiveTools({ registry: toolRegistry, scope: { userId, context },
    propose: async (name, args) => approvals.push({ name, args }) });
  assert.ok(live.declarations.some(tool => tool.name === 'records_create'));
  const args = { module: 'wishlist', values: '{"name":"Desk lamp","price":25}' };
  assert.deepEqual(await live.call('records_create', JSON.stringify(args), newLiveTurn()), { status: 'pending_approval' });
  assert.deepEqual(approvals, [{ name: 'records.create', args }]);
  await assert.rejects(toolRegistry.invoke('records.create', args, { userId, context }), /approval/);
});

test('record writes validate fields and keep Vault secrets out of the tool surface', async () => {
  const args = { module: 'vault_credentials', id, values: '{"password":"example"}' };
  assert.throws(() => toolRegistry.validate('records.update', args), /unsupported field/);
  assert.throws(() => toolRegistry.validate('records.create', { module: args.module, values: '{}' }), /module/);
  assert.throws(() => toolRegistry.validate('records.create', { module: 'wishlist', values: '{"name":"Lamp"}' }), /price is required/);
  const link = await toolRegistry.invoke('records.describe', { module: args.module, operation: 'create' }, { userId, context });
  assert.equal(link.appSection, 'vault_credentials');
  assert.equal(toolRegistry.get('records.delete').confirmationPhrase, 'DELETE');
});

test('approval locks the target and version and applies a scoped, atomic update', async t => {
  const model = recordSections.wishlist.model;
  const updatedAt = new Date('2026-12-18T12:00:00Z');
  let record = { _id: id, name: 'Lamp', price: 25, updatedAt };
  t.mock.method(model, 'findOne', filter => {
    assert.equal(filter.userId, userId);
    assert.equal(filter._id, id);
    return queryReturning(record);
  });
  const write = t.mock.method(model, 'findOneAndUpdate', (filter, update) => {
    assert.equal(filter.userId, userId);
    assert.deepEqual(filter.updatedAt, updatedAt);
    assert.deepEqual(update, { $set: { price: 30 } });
    return queryReturning({ ...record, price: 30 });
  });
  const args = { module: 'wishlist', id, values: '{"price":30}' };
  const preview = await toolRegistry.preview('records.update', args, { userId, context });
  const previous = { arguments: args, connectorState: preview.connectorState };
  await assert.rejects(toolRegistry.preview('records.update', { ...args, module: 'funds' }, { userId, context, previous }), /unsupported field/);
  await assert.rejects(toolRegistry.preview('records.update', { ...args, id: userId }, { userId, context, previous }), /target record/);
  await toolRegistry.preview('records.update', args, { userId, context, previous });
  const action = { ...previous, name: 'records.update', userId, status: 'executing' };
  const result = await toolRegistry.invoke(action.name, args, { userId, context, action });
  assert.equal(result.data.price, 30);
  assert.equal(write.mock.callCount(), 1);
  record = { ...record, updatedAt: new Date('2026-12-18T12:01:00Z') };
  await assert.rejects(toolRegistry.preview(action.name, args, { userId, context, previous }), /changed/);
});

test('Vault read projects only metadata even when the backing object has secret fields', async t => {
  const model = recordSections.vault_credentials.model;
  t.mock.method(model, 'findOne', filter => {
    assert.equal(filter.userId, userId);
    assert.equal(filter._id, id);
    return queryReturning({ _id: id, title: 'Example', category: 'credentials', encryptedPassword: {}, username: 'sample', notes: 'sample' });
  });
  const result = await toolRegistry.invoke('records.read', { module: 'vault_credentials', id }, { userId, context });
  assert.deepEqual(result.data, { _id: id, title: 'Example', category: 'credentials' });
});
