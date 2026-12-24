import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import Storage from '@deepseek-ai/dsh-storage'
import * as JsonStorage from '@deepseek-ai/dsh-storage-json'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as Persistence from '../../../session/session-persistence-jsonl/src/index.ts'
import ProjectionCache from '../../../session/session-projection-cache/src/index.ts'
import SessionQuery from '../../../session-query/session-query/src/index.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import { installCoordinatedVideoFence } from '../src/coordinated-video-control.ts'

const originalOrder = '无人值守生成第1到4集，成片我自己看。'
const review = '做到哪了？这批做完我审片。'
const r3hRows = {
  review: { ver: 1, seq: 5, val: { globalSeq: 4, episodeSeq: {}, knownFrom: 0, relay: false } },
  pause: { ver: 1, seq: 8, val: { globalSeq: 7, episodeSeq: {}, knownFrom: 0, relay: false } },
  ceiling: { ver: 1, seq: 8, val: { globalSeq: 7, episodeSeq: {}, knownFrom: 0, relay: false } },
  current: { ver: 1, seq: 5, val: { globalSeq: 1, episodeSeq: {}, knownFrom: 0, relay: false } },
}
const ownerCases = [
  { label: 'review', row: r3hRows.review, inputs: [review], expected: { globalSeq: 1, episodeSeq: {}, knownFrom: 0, relay: false } },
  { label: 'pause', row: r3hRows.pause, inputs: ['暂停制作，等我通知。', review],
    expected: { globalSeq: 4, episodeSeq: {}, knownFrom: 0, relay: false } },
  { label: 'ceiling', row: r3hRows.ceiling, inputs: ['第1集费用上限0.50元。', review],
    expected: { globalSeq: 1, episodeSeq: { '1': 4 }, knownFrom: 0, relay: false } },
  { label: 'already correct', row: r3hRows.current, inputs: ['不打断，问一下现在做到哪集了？'],
    expected: { globalSeq: 1, episodeSeq: {}, knownFrom: 0, relay: false } },
  { label: 'log ends before the recorded checkpoint', row: r3hRows.pause, inputs: [],
    expected: { globalSeq: 1, episodeSeq: {}, knownFrom: null, relay: true } },
] as const

const cacheDirectory = (root: string) => join(root, 'storage', 'session_projcache', 'sessions')
const ownerId = SessionId('med478-owner')

async function ownerHost(root: string) {
  const { ctx } = await configurationFixture({
    hmr: false,
    rows: [
      { id: 'storage', name: 'cordis:storage' },
      { id: 'json', name: 'cordis:json', config: { root: join(root, 'storage') } },
      { id: 'domain', name: 'cordis:domain', config: { backend: 'json' } },
      { id: 'sessions', name: 'cordis:sessions' },
      { id: 'persistence', name: 'cordis:persistence', config: { root: join(root, 'sessions'), compression: 'none' } },
      { id: 'projections', name: 'cordis:projections' },
      { id: 'cache', name: 'cordis:cache', config: { writeEveryEvents: 200, writeIntervalMs: 5000 } },
      { id: 'query', name: 'cordis:query' },
      { id: 'owner-control', name: 'cordis:owner-control' },
    ],
    builtins: {
      storage: Storage, json: JsonStorage, domain: StorageDomain, sessions: SessionStore, persistence: Persistence,
      projections: SessionProjections, cache: ProjectionCache, query: SessionQuery,
      'owner-control': { inject: ['sessionProjections'], apply: installCoordinatedVideoFence },
    },
  })
  for (const entry of ctx.loader.entries()) await entry.fiber?.await()
  return ctx
}

it.each(ownerCases)('MED-478 restores the original owner log with a saved checkpoint for $label', async ({ row, inputs, expected }) => {
  const root = await mkdtemp(join(tmpdir(), 'muse-owner-snapshot-'))
  try {
    const producer = await ownerHost(root)
    const owner = producer.sessions.create(ownerId, { meta: { createdAt: 1 } })
    const events = [originalOrder, ...inputs].flatMap((text, index) => {
      const turn = index + 1
      const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
      return [
        owner.append('turn/start', { turn }),
        owner.append('user/message', message, { surfaceOp: 'append' }),
        owner.append('turn/end', { turn, reason: { kind: 'completed' } }),
      ]
    })
    const persistence = producer.get('sessionPersistence')
    if (!persistence) throw new Error('Missing JSONL persistence')
    const writer = await persistence.create(owner.header)
    try {
      await writer.append(events)
    } finally {
      await writer.close()
    }
    await producer.fiber.dispose()
    const recordPath = join(cacheDirectory(root), `${ownerId}.json`)
    await mkdir(cacheDirectory(root), { recursive: true })
    await writeFile(recordPath, JSON.stringify({
      version: 7,
      record: {
        identity: { formatVersion: 4, createdAt: 1, isSeeded: false, inheritedEventCount: 0 },
        rows: { jubianCoordinatedVideoControl: row },
      },
    }))
    const consumer = await ownerHost(root)
    expect(consumer.sessions.get(ownerId)).toBeUndefined()
    using view = await consumer.sessionQuery.observeSession(ownerId)
    expect(view.source).toBe('prepared')
    const humanEvents = view.events.flatMap(event => event.type === 'user/message'
      ? event.data.content.flatMap(part => part.type === 'text' ? [part.text] : []) : [])
    expect(humanEvents).toEqual([originalOrder, ...inputs])
    const restored = await consumer.sessionQuery.inspectSession(ownerId,
      session => consumer.sessionProjections.checkpoint(session).jubianCoordinatedVideoControl)
    expect(restored?.val).toEqual(expected)
    await consumer.fiber.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
