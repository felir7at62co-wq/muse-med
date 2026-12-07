import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deepFreeze, isJsonValue, snapshotJsonValue, takeJsonWalkStats } from '../src/index.ts'

afterEach(() => { vi.restoreAllMocks() })

/** A value with `count` plain containers of every kind the walk tells apart, nested a few deep. */
function wide(count: number): unknown {
  return Array.from({ length: count }, (_unused, index) => ({
    id: index, name: `row-${index}`, tags: ['a', 'b'], nested: { flag: true, list: [index, { deep: null }] },
  }))
}

describe('the lossless JSON walk asks about the intrinsic prototypes once per walk', () => {
  it('reads the native constructor text a few times for a value with thousands of containers', () => {
    const value = wide(2000)
    const toString = vi.spyOn(Function.prototype, 'toString')
    expect(isJsonValue(value)).toBe(true)
    // One question for Object.prototype and one for Array.prototype, each reading two texts; never one per container.
    expect(toString.mock.calls.length).toBeLessThanOrEqual(8)
  })

  it('does not carry an answer from one walk to the next', () => {
    const original = Object.getOwnPropertyDescriptor(Object.prototype, 'constructor')!
    const forged = function Forged() { /* not the engine's Object */ }
    try {
      expect(isJsonValue({ a: [1] })).toBe(true)
      Object.defineProperty(Object.prototype, 'constructor', { ...original, value: forged })
      expect(isJsonValue({ a: 1 })).toBe(false)
      expect(isJsonValue([{ a: 1 }])).toBe(false)
      expect(snapshotJsonValue({ a: 1 })).toBeUndefined()
    } finally {
      Object.defineProperty(Object.prototype, 'constructor', original)
    }
    expect(isJsonValue({ a: [1] })).toBe(true)
  })

  it('still asks about another realm\'s prototypes, which differ from this realm\'s', () => {
    const foreign = runInNewContext('({ list: [{ a: 1 }, { b: [2] }], more: { c: { d: 3 } } })') as unknown
    expect(isJsonValue(foreign)).toBe(true)
    expect(snapshotJsonValue(foreign)).toEqual({ list: [{ a: 1 }, { b: [2] }], more: { c: { d: 3 } } })
    // A foreign object whose prototype is not that realm's own Object.prototype is still refused.
    const forgedForeign = runInNewContext('const p = Object.create(Object.prototype); ({ made: Object.create(p) })') as unknown
    expect(isJsonValue(forgedForeign)).toBe(false)
  })

  it('refuses a class instance, an array subclass and a symbol key as before, wherever they sit', () => {
    class Point { x = 1 }
    class List extends Array {}
    expect(isJsonValue({ ok: [{ fine: 1 }], bad: new Point() })).toBe(false)
    expect(isJsonValue([{ fine: 1 }, new List()])).toBe(false)
    expect(isJsonValue({ deep: { deeper: { [Symbol('k')]: 1 } } })).toBe(false)
    expect(isJsonValue({ many: wide(50), last: new Point() })).toBe(false)
  })

  it('snapshots a wide value to the same content with fresh plain containers', () => {
    const value = wide(300)
    const snapshot = snapshotJsonValue(value)
    expect(snapshot).toEqual(value)
    expect(snapshot).not.toBe(value)
    expect(Object.getPrototypeOf((snapshot as unknown[])[0])).toBe(Object.prototype)
  })
})

describe('takeJsonWalkStats', () => {
  it('counts the walks since the last read and starts again from zero', () => {
    takeJsonWalkStats()
    isJsonValue({ a: [1, 2] })
    snapshotJsonValue({ b: 1 })
    isJsonValue(Symbol('not json'))
    const first = takeJsonWalkStats()
    expect(first.calls).toBe(3)
    expect(first.milliseconds).toBeGreaterThanOrEqual(0)
    expect(takeJsonWalkStats()).toEqual({ calls: 0, milliseconds: 0 })
  })
})

describe('deepFreeze', () => {
  it('freezes every reachable enumerable child and leaves a live AbortSignal mutable', () => {
    const controller = new AbortController()
    const graph = { list: [{ inner: { leaf: 1 } }], signal: controller.signal }
    expect(deepFreeze(graph)).toBe(graph)
    expect(Object.isFrozen(graph)).toBe(true)
    expect(Object.isFrozen(graph.list)).toBe(true)
    expect(Object.isFrozen(graph.list[0])).toBe(true)
    expect(Object.isFrozen(graph.list[0]!.inner)).toBe(true)
    expect(Object.isFrozen(graph.signal)).toBe(false)
  })

  it('freezes the children of a parent that was only frozen shallowly', () => {
    const child = { leaf: { value: 1 } }
    const parent = Object.freeze({ child })
    expect(Object.isFrozen(child)).toBe(false)
    deepFreeze(parent)
    expect(Object.isFrozen(child)).toBe(true)
    expect(Object.isFrozen(child.leaf)).toBe(true)
  })

  it('does not walk a graph again that an earlier call froze through', () => {
    const tools = Array.from({ length: 200 }, (_unused, index) => ({ name: `tool-${index}`, schema: { type: 'object', properties: { a: { type: 'string' } } } }))
    deepFreeze({ tools })
    const freeze = vi.spyOn(Object, 'freeze')
    const again = { tools, config: { model: 'm' } }
    deepFreeze(again)
    // Only the new header and its new config are frozen; the shared tools are not visited.
    expect(freeze.mock.calls.length).toBe(2)
    expect(Object.isFrozen(again)).toBe(true)
    expect(Object.isFrozen(again.config)).toBe(true)
  })

  it('still freezes what is new under an object an earlier call froze through', () => {
    const shared = deepFreeze({ keep: { a: 1 } })
    const fresh = { inner: { b: 2 } }
    const parent = { shared, fresh }
    deepFreeze(parent)
    expect(Object.isFrozen(fresh)).toBe(true)
    expect(Object.isFrozen(fresh.inner)).toBe(true)
    expect(Object.isFrozen(parent)).toBe(true)
  })

  it('claims nothing when a getter throws halfway, so a later call visits the graph in full', () => {
    let broken = true
    const repaired = { fixed: true }
    const late = { value: 1 }
    const graph = {
      first: { a: 1 },
      get boom(): unknown {
        if (broken) throw new Error('getter failed')
        return repaired
      },
      late,
    }
    expect(() => deepFreeze(graph)).toThrow('getter failed')
    broken = false
    // The failed call marked nothing, so the graph is walked in full this time.
    deepFreeze(graph)
    expect(Object.isFrozen(graph.late)).toBe(true)
    expect(Object.isFrozen(graph.first)).toBe(true)
    expect(Object.isFrozen(repaired)).toBe(true)
  })

  it('walks a graph that holds an AbortSignal each time without freezing the signal', () => {
    const controller = new AbortController()
    const graph = { signal: controller.signal, body: { x: 1 } }
    deepFreeze(graph)
    deepFreeze(graph)
    expect(Object.isFrozen(controller.signal)).toBe(false)
    expect(Object.isFrozen(graph.body)).toBe(true)
  })
})
