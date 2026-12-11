import { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import type { MuseSessionCookieName } from '@deepseek-ai/dsh-muse-account'
import { installMuseConsoleSessionPublisher, type MuseConsoleLogin } from '../src/muse-console-session.ts'

const origin = 'https://console.example'

function provider(read: () => Promise<string | null>, serviceOrigin = origin, name: string = '__Host-muse') {
  // A name outside the two the gateway uses is passed through as-is, so the publisher's own check is what refuses it.
  const current = async () => {
    const token = await read()
    return token === null ? null : { name: name as MuseSessionCookieName, token }
  }
  return (scope: Context) => {
    scope.effect(() => scope.provide('museConsoleSession', { origin: serviceOrigin, current }))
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
    expect(sessions).toEqual([{ origin, name: '__Host-muse', token: 'fixture-first' }])
    token = 'fixture-second'
    ctx.emit('muse-account/session-changed')
    await settled(sessions, 2)
    expect(sessions.at(-1)).toEqual({ origin, name: '__Host-muse', token: 'fixture-second' })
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

it('publishes the development site cookie under its own name', async () => {
  const ctx = new Context()
  const sessions: (MuseConsoleLogin | null)[] = []
  installMuseConsoleSessionPublisher(ctx, (session) => { sessions.push(session) })
  try {
    await ctx.plugin(provider(async () => 'fixture-dev', origin, '__Host-muse-dev'))
    await settled(sessions, 1)
    expect(sessions).toEqual([{ origin, name: '__Host-muse-dev', token: 'fixture-dev' }])
  } finally {
    await ctx.fiber.dispose()
  }
})

interface UnusableLogin {
  readonly label: string
  readonly read: () => Promise<string | null>
  readonly serviceOrigin: string
  readonly name?: string
}

const unusable: readonly UnusableLogin[] = [
  { label: 'a cookie name the gateway does not sign in with', read: async () => 'fixture-token', serviceOrigin: origin, name: '__Host-muse-staging' },
  { label: 'a failed read', read: async () => { throw new Error('fixture read failure') }, serviceOrigin: origin },
  { label: 'a value that is not a cookie value', read: async () => 'two words', serviceOrigin: origin },
  { label: 'an origin with a path', read: async () => 'fixture-token', serviceOrigin: 'https://console.example/console' },
  { label: 'plain http off loopback', read: async () => 'fixture-token', serviceOrigin: 'http://console.example' },
]

it.each(unusable)('publishes null for $label', async ({ read, serviceOrigin, name }) => {
  const ctx = new Context()
  const sessions: (MuseConsoleLogin | null)[] = []
  installMuseConsoleSessionPublisher(ctx, (session) => { sessions.push(session) })
  try {
    await ctx.plugin(provider(read, serviceOrigin, name))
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
    expect(sessions).toEqual([{ origin, name: '__Host-muse', token: 'fixture-newer' }, null])
  } finally {
    await ctx.fiber.dispose()
  }
})
