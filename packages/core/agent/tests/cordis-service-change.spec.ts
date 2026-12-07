/**
 * Service changes in the vendored Cordis: which fibers a provided or withdrawn service reaches, and in what order. The
 * Agent registry unloads one Agent's plugin tree per eviction, so a service change must cost the fibers that inject it,
 * not every fiber of the process.
 */

import { Context, FiberState } from '@deepseek-ai/cordis'
import type { Fiber } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'

declare module '@deepseek-ai/cordis' {
  interface Context {
    greeter: { hello: string } | undefined
    clock: { now: number } | undefined
  }
}

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => root.fiber.dispose())) })

/** A root context and the real fibers of every plugin applied below it, in creation order. */
function rootContext(): { root: Context; fibers: Fiber[] } {
  const root = new Context()
  roots.push(root)
  const fibers: Fiber[] = []
  root.on('internal/plugin', (fiber) => { fibers.push(fiber) })
  return { root, fibers }
}

/** A plugin that provides `name` with a fixed value. */
const provider = (name: 'greeter' | 'clock', value: object) => ({
  name: `provides-${name}`,
  apply(ctx: Context) {
    ctx.provide(name)
    ;(ctx as unknown as Record<string, unknown>)[name] = value
  },
})

/** Count every `name in fiber.inject` question put to these fibers. */
function countQuestions(fibers: readonly Fiber[]): () => number {
  let asked = 0
  for (const fiber of fibers) {
    fiber.inject = new Proxy(fiber.inject, { has(target, name) { asked++; return Reflect.has(target, name) } })
  }
  return () => asked
}

describe('a service change reaches the fibers that inject it', () => {
  it('activates a dependent when the service appears and deactivates it when the service is withdrawn', async () => {
    const { root } = rootContext()
    const dependent = root.plugin({ name: 'needs-greeter', inject: ['greeter'], apply() { /* waits for the service */ } })
    expect(dependent.state).not.toBe(FiberState.ACTIVE)

    const source = root.plugin(provider('greeter', { hello: 'world' }))
    await source.await()
    await dependent.await()
    expect(dependent.state).toBe(FiberState.ACTIVE)

    await source.dispose()
    expect(dependent.state).not.toBe(FiberState.ACTIVE)

    const again = root.plugin(provider('greeter', { hello: 'again' }))
    await again.await()
    await dependent.await()
    expect(dependent.state).toBe(FiberState.ACTIVE)
  })

  it('refreshes the dependents of one plugin in the order they were created, and only those that inject the service', async () => {
    const { root } = rootContext()
    const ran: string[] = []
    const waiting = { name: 'shared-dependent', inject: ['greeter'], apply(_ctx: Context, config: { id: string }) { ran.push(config.id) } }
    const unrelated = { name: 'shared-unrelated', apply(_ctx: Context, config: { id: string }) { ran.push(config.id) } }
    const first = root.plugin(waiting, { id: 'first' })
    const second = root.plugin(waiting, { id: 'second' })
    const third = root.plugin(waiting, { id: 'third' })
    await root.plugin(unrelated, { id: 'unrelated' }).await()
    expect(ran).toEqual(['unrelated'])

    await root.plugin(provider('greeter', { hello: 'world' })).await()
    await Promise.all([first.await(), second.await(), third.await()])
    expect(ran).toEqual(['unrelated', 'first', 'second', 'third'])
  })

  it('activates a fiber that injects two services only once both exist', async () => {
    const { root } = rootContext()
    let runs = 0
    const dependent = root.plugin({ name: 'needs-both', inject: ['greeter', 'clock'], apply() { runs++ } })
    await root.plugin(provider('greeter', { hello: 'world' })).await()
    expect(dependent.state).not.toBe(FiberState.ACTIVE)
    await root.plugin(provider('clock', { now: 1 })).await()
    await dependent.await()
    expect(dependent.state).toBe(FiberState.ACTIVE)
    expect(runs).toBe(1)
    root.reflect.notify(['greeter', 'clock'])
    await dependent.await()
    expect(dependent.state).toBe(FiberState.ACTIVE)
    expect(runs).toBe(1)
  })

  it('leaves a disposed dependent alone when its service appears', async () => {
    const { root } = rootContext()
    let runs = 0
    const dependent = root.plugin({ name: 'short-lived', inject: ['greeter'], apply() { runs++ } })
    await dependent.dispose()
    await root.plugin(provider('greeter', { hello: 'world' })).await()
    expect(runs).toBe(0)
  })

  it('does not ask a fiber that injects nothing about a changed service, however many such fibers there are', async () => {
    const { root, fibers } = rootContext()
    const bystander = { name: 'bystander', apply() { /* provides and injects nothing */ } }
    await Promise.all(Array.from({ length: 120 }, () => root.plugin(bystander).await()))
    const asked = countQuestions(fibers)
    const source = root.plugin(provider('greeter', { hello: 'world' }))
    await source.await()
    await source.dispose()
    expect(asked()).toBe(0)
  })
})

describe('unloading a fiber that provides a service', () => {
  it('does not enumerate the services of the whole process', async () => {
    const { root } = rootContext()
    const holders = Array.from({ length: 40 }, (_unused, index) => root.plugin({
      name: `holder-${index}`,
      apply(ctx: Context) { ctx.provide(`held-${index}`); (ctx as unknown as Record<string, unknown>)[`held-${index}`] = { index } },
    }))
    await Promise.all(holders.map(holder => holder.await()))
    let enumerations = 0
    root.reflect.store = new Proxy(root.reflect.store, { ownKeys(target) { enumerations++; return Reflect.ownKeys(target) } })

    const source = root.plugin(provider('clock', { now: 1 }))
    await source.await()
    await source.dispose()
    expect(enumerations).toBe(0)
  })

  it('still notifies the dependents of what it provided', async () => {
    const { root } = rootContext()
    const dependent = root.plugin({ name: 'needs-clock', inject: ['clock'], apply() { /* runs while the clock exists */ } })
    const source = root.plugin(provider('clock', { now: 1 }))
    await source.await()
    await dependent.await()
    expect(dependent.state).toBe(FiberState.ACTIVE)
    await source.dispose()
    expect(dependent.state).not.toBe(FiberState.ACTIVE)
  })

  it('does not ask the fibers that inject nothing about what it provided', async () => {
    const { root, fibers } = rootContext()
    const bystander = { name: 'bystander', apply() { /* nothing */ } }
    await Promise.all(Array.from({ length: 80 }, () => root.plugin(bystander).await()))
    const dependent = root.plugin({ name: 'needs-clock', inject: ['clock'], apply() { /* runs while the clock exists */ } })
    const source = root.plugin(provider('clock', { now: 1 }))
    await source.await()
    await dependent.await()
    const asked = countQuestions(fibers.filter(fiber => fiber.name === 'bystander'))

    await source.dispose()
    expect(dependent.state).not.toBe(FiberState.ACTIVE)
    expect(asked()).toBe(0)
  })
})
