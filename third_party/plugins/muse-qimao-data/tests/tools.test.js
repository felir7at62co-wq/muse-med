import test from 'node:test';
import assert from 'node:assert/strict';
import { apply } from '../src/index.js';

test('three scoped metadata tools register and dispose without network activity', async () => {
  const definitions = [], cleanup = [];
  apply({ tools: { register(definition) { definitions.push(definition); return () => { definitions.splice(definitions.indexOf(definition), 1); }; } },
    effect(factory) { cleanup.push(factory()); } });
  assert.deepEqual(definitions.map(value => value.name), ['qimao_rankings', 'qimao_search', 'qimao_detail']);
  const signal = new AbortController().signal;
  await assert.rejects(() => definitions[0].execute({ source: 'unknown' }, { signal }));
  await assert.rejects(() => definitions[1].execute({ query: '' }, { signal }));
  await assert.rejects(() => definitions[2].execute({ bookId: 101 }, { signal }));
  for (const definition of definitions) {
    assert.equal(definition.parameters.additionalProperties, false); assert.ok(definition.output.schema);
    assert.equal(definition.presentCall().card, 'generic');
  }
  for (const dispose of cleanup.reverse()) await dispose();
  assert.equal(definitions.length, 0);
});

test('only qimao_search joins parallel tool calls and is bounded by searchTimeoutMs', async () => {
  const register = config => {
    const definitions = [], cleanup = [];
    apply({ tools: { register(definition) { definitions.push(definition); return () => {}; } }, effect(factory) { cleanup.push(factory()); } }, config);
    return { tools: Object.fromEntries(definitions.map(value => [value.name, value])), cleanup };
  };
  const { tools, cleanup } = register();
  assert.equal(tools.qimao_search.isConcurrencySafe({ query: '书' }), true);
  assert.equal(tools.qimao_search.timeoutMs, 45000);
  for (const name of ['qimao_rankings', 'qimao_detail']) { assert.equal(tools[name].isConcurrencySafe, undefined); assert.ok(tools[name].timeoutMs > 45000); }
  const custom = register({ searchTimeoutMs: 20000 });
  assert.equal(custom.tools.qimao_search.timeoutMs, 20000);
  assert.throws(() => register({ searchTimeoutMs: 999 }));
  for (const dispose of [...cleanup, ...custom.cleanup]) await dispose();
});
