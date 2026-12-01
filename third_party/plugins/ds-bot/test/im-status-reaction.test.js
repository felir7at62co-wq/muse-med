import assert from 'node:assert/strict'
import { test } from 'node:test'
import { beginStatusReaction } from '../src/host/im/status-reaction.js'

const tick = () => new Promise(resolve => setImmediate(resolve))

test('the mark goes on at once and comes off once, with the id it was given', async () => {
  const calls = []
  const reaction = beginStatusReaction({
    add: async () => { calls.push('add'); return 'mark_1' },
    remove: async (markId) => { calls.push(`remove ${markId}`) },
    warn: () => { throw new Error('unexpected warning') },
  })
  assert.deepEqual(calls, ['add'])
  await Promise.all([reaction.clear(), reaction.clear()])
  await reaction.clear()
  assert.deepEqual(calls, ['add', 'remove mark_1'])
})

test('clearing before the mark has gone on waits for it, then takes it off', async () => {
  const calls = []
  let finish
  const reaction = beginStatusReaction({
    add: () => new Promise(resolve => { finish = () => { calls.push('added'); resolve('late') } }),
    remove: async (markId) => { calls.push(`removed ${markId}`) },
    warn: () => { throw new Error('unexpected warning') },
  })
  const cleared = reaction.clear()
  await tick()
  assert.deepEqual(calls, [])
  finish()
  await cleared
  assert.deepEqual(calls, ['added', 'removed late'])
})

test('a refused add is reported and leaves nothing to take off', async () => {
  const told = []
  const removed = []
  const refusal = Object.assign(new Error('Access denied'), { status: 403, code: 99991672 })
  const reaction = beginStatusReaction({
    add: async () => { throw refusal },
    remove: async (markId) => { removed.push(markId) },
    warn: (kind, error) => told.push([kind, error]),
  })
  await reaction.clear()
  assert.deepEqual(told, [['add', refusal]])
  assert.deepEqual(removed, [])
})

test('a synchronous failure in add and an add without an id are both harmless', async () => {
  const told = []
  const removed = []
  const sync = beginStatusReaction({
    add: () => { throw new Error('thrown at once') },
    remove: async (markId) => { removed.push(markId) },
    warn: (kind, error) => told.push([kind, error.message]),
  })
  await sync.clear()
  const blank = beginStatusReaction({
    add: async () => undefined,
    remove: async (markId) => { removed.push(markId) },
    warn: () => { throw new Error('unexpected warning') },
  })
  await blank.clear()
  assert.deepEqual(told, [['add', 'thrown at once']])
  assert.deepEqual(removed, [])
})

test('a failed remove is reported and clear still settles', async () => {
  const told = []
  const reaction = beginStatusReaction({
    add: async () => 'mark_1',
    remove: async () => { throw new Error('gone already') },
    warn: (kind, error) => told.push([kind, error.message]),
  })
  await reaction.clear()
  assert.deepEqual(told, [['remove', 'gone already']])
})

test('a call that never answers is given up on after the time limit, for add and for remove', async () => {
  const told = []
  const signals = []
  const hang = (...args) => { signals.push(args.at(-1)); return new Promise(() => {}) }
  const stuckAdd = beginStatusReaction({ add: hang, remove: hang, warn: kind => told.push(kind), timeoutMs: 20 })
  await stuckAdd.clear()
  const stuckRemove = beginStatusReaction({ add: async () => 'mark_1', remove: hang, warn: kind => told.push(kind), timeoutMs: 20 })
  await stuckRemove.clear()
  assert.deepEqual(told, ['add', 'remove'])
  assert.ok(signals.every(signal => signal instanceof AbortSignal), 'each call is given a signal that ends it')
  assert.ok(signals.every(signal => signal.aborted))
})
