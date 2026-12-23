import { mkdtemp, realpath, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage, type MessageSourceMap, type UserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { setup } from '../../../session/session-coordinator/tests/fixture.ts'
import type { GenerationWatchSessionReader } from '../src/generation-watch-attestor.ts'
import { GenerationWatchStore } from '../src/generation-watch-store.ts'
import { managedVideoReceipt } from '../src/managed-video-receipt.ts'
import { managedReceiptFixture } from './managed-receipt-fixture.ts'

type CoordinationTaskId = MessageSourceMap['muse-coordination']['taskId']
const owner = SessionId('video-main')
const runId = 'b'.repeat(64)
const taskId = brandString<CoordinationTaskId>('task-original')

type History = 'ordinary' | 'live child' | 'stored child' | 'wrong session' | 'partial log' | 'inherited brief'
  | 'no assignment' | 'no human' | 'earlier human' | 'peer' | 'reassigned'

async function observed(history: History = 'ordinary') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'managed-owner-')))
  const host = await setup(root, [])
  const { ctx } = host
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() } finally { await rm(root, { recursive: true, force: true }) }
  })
  const worker = history === 'live child'
    ? (await ctx.agents.create({ sessionId: SessionId('child'), agentOptions: { provider: 'mock', model: 'mock' },
      meta: { cwd: root, origin: 'subagent', parentSession: owner, delegationDepth: 1 } })).agent
    : await host.makeAgent('assigned', 'short-drama', root)
  const session = worker.session
  const relay = (revision: number) => createUserMessage({ source: { kind: 'muse-coordination', form: 'relay',
    purpose: 'assignment', sender: owner, taskId, revision }, content: [{ type: 'text', text: '核对本卡生成结果。' }] })
  const brief = relay(1)
  const human = createUserMessage({
    source: history === 'peer' ? { kind: 'user', principal: { kind: 'test-peer' } } : { kind: 'user' },
    content: [{ type: 'text', text: '制作第2集第1包。' }],
  })
  const append = (message: UserMessage) => session.append('user/message', message, { surfaceOp: 'append' }).seq
  session.append('turn/start', { turn: 1 })
  const early = history === 'earlier human' ? append(human) : undefined
  const briefSeq = history === 'no assignment' ? session.seq : append(brief)
  const humanSeq: number = early ?? (history === 'no human' ? session.seq : append(human))
  if (history === 'reassigned') append(relay(2))
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const { ledger } = await managedReceiptFixture(ctx, worker, root, 'succeeded')
  await ctx.sessions.flush(session)
  const input = { owner, taskId, revision: 1, briefId: brief.id, cwd: root, runId,
    humanMessageId: human.id, humanSeq, throughSeq: session.seq - 1 }
  const records = await ledger.records()
  const watches = join(root, 'watches')
  const store = new GenerationWatchStore(watches)
  const original = await store.load(runId)
  if (!original?.packs[0]) throw new Error('Missing original watch')
  const pack = original.packs[0]
  expect(records).toMatchObject([{ idempotency_key: pack.key, video_storyboard_id: 7, outcome: 'accepted' }])
  const opened = vi.fn(), closed = vi.fn(), readHistory = vi.fn()
  const reader: GenerationWatchSessionReader = {
    stat: id => ctx.sessionPersistence.stat(id),
    async open(id, mode) {
      opened(id, mode)
      const handle = await ctx.sessionPersistence.open(id, mode)
      return {
        header: { ...handle.header, ...(history === 'wrong session' ? { id: owner } : {}),
          ...(history === 'stored child' ? { origin: 'subagent' as const } : {}) },
        inheritedEventCount: history === 'inherited brief' ? briefSeq + 1 : handle.inheritedEventCount,
        async read() {
          readHistory()
          const { events } = await handle.read()
          return { events: history === 'partial log' ? events.slice(0, -1) : events }
        },
        async close() {
          await handle.close()
          closed()
        },
      }
    },
  }
  const acquire = vi.fn(), release = vi.fn()
  const find = vi.spyOn(ledger, 'find')
  const inspect = (change?: () => Promise<void>, assertCurrent = () => {}) => managedVideoReceipt(reader, {
    async acquire(agent, binding, signal) {
      acquire(agent.id, binding)
      await change?.()
      return { signal, assertCurrent, release }
    },
  }, store, ledger)
  const preserved = async () => {
    expect(await ledger.records()).toEqual(records)
    expect(await store.load(runId)).toEqual(original)
  }
  return { root, watches, worker, append, input, inspect, opened, closed, readHistory, acquire, release,
    find, original, pack, preserved, records, ledger }
}

it.each(['live child', 'stored child', 'wrong session', 'partial log', 'inherited brief',
  'no assignment', 'no human', 'earlier human', 'peer', 'reassigned'] as const)(
  'withholds an otherwise successful managed receipt for history with %s', async (history) => {
    const test = await observed(history)
    expect(await test.inspect()(test.worker, test.input)).toBeUndefined()
    const openings = history === 'live child' ? 0 : 1
    expect(test.opened).toHaveBeenCalledTimes(openings)
    expect(test.readHistory).toHaveBeenCalledTimes(['stored child', 'wrong session'].includes(history) ? 0 : openings)
    expect(test.closed).toHaveBeenCalledTimes(openings)
    expect(test.acquire).not.toHaveBeenCalled()
    expect(test.find).not.toHaveBeenCalled()
    await test.preserved()
  })

it.each(['self', 'stale sequence', 'brief', 'human position', 'human ID', 'sender', 'task', 'revision'] as const)(
  'refuses a mismatched %s without consulting the paid record', async (mismatch) => {
    const test = await observed()
    const input = { ...test.input }
    switch (mismatch) {
      case 'self': input.owner = test.worker.id; break
      case 'stale sequence': input.throughSeq -= 1; break
      case 'brief': input.briefId = input.humanMessageId; break
      case 'human position': input.humanSeq += 1; break
      case 'human ID': input.humanMessageId = input.briefId; break
      case 'sender': input.owner = SessionId('other-main'); break
      case 'task': input.taskId = brandString<CoordinationTaskId>('task-other'); break
      case 'revision': input.revision += 1; break
    }
    expect(await test.inspect()(test.worker, input)).toBeUndefined()
    const opens = mismatch === 'self' || mismatch === 'stale sequence' ? 0 : 1
    expect(test.opened).toHaveBeenCalledTimes(opens)
    expect(test.closed).toHaveBeenCalledTimes(opens)
    expect(test.acquire).not.toHaveBeenCalled()
    expect(test.find).not.toHaveBeenCalled()
    await test.preserved()
  })

it('does not use a restored watch for a different run with the same session, key and preview', async () => {
  const test = await observed()
  const restored = join(test.root, 'restored')
  const prior = join(test.root, 'original')
  const replacement = { ...test.original, id: 'd'.repeat(64) }
  expect(await new GenerationWatchStore(restored).claimAndCreate(replacement)).toBe(true)
  const read = test.inspect(async () => {
    await rename(test.watches, prior)
    await rename(restored, test.watches)
  })
  expect(await read(test.worker, test.input)).toBeUndefined()
  expect(test.acquire).toHaveBeenCalledWith(test.worker.id, test.original.binding)
  expect(test.find).not.toHaveBeenCalled()
  expect(test.release).toHaveBeenCalledTimes(1)
  expect(test.closed).toHaveBeenCalledTimes(1)
  expect(await new GenerationWatchStore(prior).load(runId)).toEqual(test.original)
  expect(await new GenerationWatchStore(test.watches).load(replacement.id)).toEqual(replacement)
  expect(await test.ledger.records()).toEqual(test.records)
})

it.each([false, true])('returns the successful snapshot only while the worker is unchanged: advanced=%s', async (advanced) => {
  const test = await observed()
  const assertCurrent = vi.fn(() => {
    if (advanced) test.append(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '暂停。' }] }))
  })
  const read = test.inspect(undefined, assertCurrent)
  expect(await read(test.worker, test.input)).toBe(advanced ? undefined : 'succeeded')
  expect(test.opened.mock.calls).toEqual([[test.worker.id, 'read']])
  expect(test.find.mock.calls).toEqual([[test.pack.key]])
  expect(test.acquire).toHaveBeenCalledWith(test.worker.id, test.original.binding)
  expect(assertCurrent).toHaveBeenCalledTimes(1)
  expect(test.release).toHaveBeenCalledTimes(1)
  expect(test.closed).toHaveBeenCalledTimes(1)
  expect(test.worker.session.seq - 1).toBe(test.input.throughSeq + Number(advanced))
  await test.preserved()
})
