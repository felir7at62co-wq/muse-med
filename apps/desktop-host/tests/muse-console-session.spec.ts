import { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import { installMuseConsoleSessionPublisher, type MuseConsoleLogin } from '../src/muse-console-session.ts'

const origin = 'https://console.example'

function provider(read: () => Promise<string | null>, serviceOrigin = origin) {
  return (scope: Context) => {
    scope.effect(() => scope.provide('museConsoleSession', { origin: serviceOrigin, current: read }))
  }
}

async function settled(sessions: (MuseConsoleLogin | null)[], count: number): Promise<void> {
  await expect.poll(() => sessions.length).toBeGreaterThanOrEqual(count)
}

it('publishes on mount, after every session change, and null when the service goes away', async () => {
  const ctx = new Context()
  const sessions: (MuseConsoleLogin | null)[] = []
  let token: string | null = 'fixture-first'
  installMuseConsoleSessionPublisher(ctx, (session) => { sessions.push(session) })
  try {
    const fiber = await ctx.plugin(provider(async () => token))
    await settled(sessions, 1)
    expect(sessions).toEqual([{ origin, token: 'fixture-first' }])
    token = 'fixture-second'
    ctx.emit('muse-account/session-changed')
    await settled(sessions, 2)
    expect(sessions.at(-1)).toEqual({ origin, token: 'fixture-second' })
    token = null
    ctx.emit('muse-account/session-changed')
    await settled(sessions, 3)
    expect(sessions.at(-1)).toBeNull()
    await fiber.dispose()
    expect(sessions).toHaveLength(4)
    expect(sessions.at(-1)).toBeNull()
    ctx.emit('muse-account/session-changed')
    await Promise.resolve()
    expect(sessions).toHaveLength(4)
  } finally {
    await ctx.fiber.dispose()
  }
})

const unusable: readonly (readonly [string, () => Promise<string | null>, string])[] = [
  ['a failed read', async () => { throw new Error('fixture read failure') }, origin],
  ['a value that is not a cookie value', async () => 'two words', origin],
  ['an origin with a path', async () => 'fixture-token', 'https://console.example/console'],
  ['plain http off loopback', async () => 'fixture-token', 'http://console.example'],
]

it.each(unusable)('publishes null for %s', async (_name, read, serviceOrigin) => {
  const ctx = new Context()
  const sessions: (MuseConsoleLogin | null)[] = []
  installMuseConsoleSessionPublisher(ctx, (session) => { sessions.push(session) })
  try {
    await ctx.plugin(provider(read, serviceOrigin))
    await settled(sessions, 1)
    expect(sessions).toEqual([null])
  } finally {
    await ctx.fiber.dispose()
  }
})

it('drops a read that completes after disposal or after a newer read', async () => {
  const ctx = new Context()
  const sessions: (MuseConsoleLogin | null)[] = []
  const reads: PromiseWithResolvers<string | null>[] = []
  installMuseConsoleSessionPublisher(ctx, (session) => { sessions.push(session) })
  try {
    const fiber = await ctx.plugin(provider(() => {
      const read = Promise.withResolvers<string | null>()
      reads.push(read)
      return read.promise
    }))
    await expect.poll(() => reads.length).toBe(1)
    ctx.emit('muse-account/session-changed')
    await expect.poll(() => reads.length).toBe(2)
    reads[1]!.resolve('fixture-newer')
    await settled(sessions, 1)
    reads[0]!.resolve('fixture-stale')
    ctx.emit('muse-account/session-changed')
    await expect.poll(() => reads.length).toBe(3)
    await fiber.dispose()
    reads[2]!.resolve('fixture-late')
    await Promise.resolve()
    await Promise.resolve()
    expect(sessions).toEqual([{ origin, token: 'fixture-newer' }, null])
  } finally {
    await ctx.fiber.dispose()
  }
})
