import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import { Session, SessionId, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import Storage from '@deepseek-ai/dsh-storage'
import * as Domain from '@deepseek-ai/dsh-storage-domain'
import * as Json from '@deepseek-ai/dsh-storage-json'
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import { it, expect, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { ISSUED_RECEIPT_LIMIT, mirrorIssuedReceipts, openIssuedReceiptLedger } from '../src/issued-receipts.ts'
import { createLocalClipRepairVerifier } from '../src/local-clip-evidence.ts'

/** Real policy and Cordis ownership, with no media or platform requests. */
async function leaseFixture() {
  const project = await mkdtemp(join(tmpdir(), 'muse-ledger-lease-'))
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); await rm(project, { recursive: true, force: true }) })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: project })
  const session = ctx.sessions.create(SessionId('lease-worker'), { meta: { cwd: project } })
  const rows = new Map<string, { recordedAt: number; project: string; value: unknown }>()
  const table = {
    get size() { return rows.size }, get: (key: string) => rows.get(key), entries: () => rows.entries(),
    put: vi.fn(async (key: string, row: { recordedAt: number; project: string; value: unknown }) => { rows.set(key, row) }),
    delete: async (key: string) => { rows.delete(key) },
    deleteMany: async (keys: string[]) => { for (const key of keys) rows.delete(key) },
  }
  const domain = { table: () => table, close: vi.fn(async () => {}) }
  const storage = { open: vi.fn(async () => domain) }
  const provideStorage = () => ctx.plugin((scope: Context) => { scope.provide('storageDomain', storage as never) })
  const consumer = () => ctx.plugin({ inject: ['storageDomain', 'sandboxPolicy'], apply() {} })
  return { project, ctx, session, rows, table, domain, storage, provideStorage, consumer }
}

it('settles a lease when its storage owner is disposed before initialization starts and retries a later mount', async () => {
  const f = await leaseFixture()
  await f.provideStorage()
  const consumer = await f.consumer()
  const stop = f.ctx.on('internal/plugin', (fiber) => {
    if (fiber.parent.fiber !== f.ctx.fiber || !('storageDomain' in fiber.inject)) return
    void fiber.dispose()
  })
  await expect(openIssuedReceiptLedger(consumer.ctx)).rejects.toMatchObject({ code: 'INACTIVE_EFFECT' })
  expect(f.storage.open).not.toHaveBeenCalled()
  stop()
  f.storage.open.mockRejectedValueOnce(new Error('fixture opening failure'))
  await expect(openIssuedReceiptLedger(consumer.ctx)).rejects.toThrow('fixture opening failure')
  const ledger = (await openIssuedReceiptLedger(consumer.ctx))!
  ledger.record(f.session, 'receipt', 'after-retry', { project: f.project, generation: 1 })
  expect(ledger.read(f.session, 'receipt', 'after-retry', z.object({ generation: z.number() }))).toEqual({ generation: 1 })
})

it('rejects a storage provision removed during shared-owner registration', async () => {
  const f = await leaseFixture()
  const provider = await f.provideStorage()
  let disposed: Promise<void> | undefined
  f.ctx.on('internal/service', (name) => {
    if (name === 'episodeIssuedReceiptLedgers') disposed ??= provider.dispose()
  })
  await expect(openIssuedReceiptLedger(f.ctx)).rejects.toMatchObject({ code: 'INACTIVE_EFFECT' })
  await disposed
  expect(f.storage.open).not.toHaveBeenCalled()
})

it('releases a consumer cancelled synchronously while its shared storage owner is being registered', async () => {
  const f = await leaseFixture()
  await f.provideStorage()
  const first = await f.consumer()
  let disposed: Promise<void> | undefined
  const stop = f.ctx.on('internal/plugin', (fiber) => {
    if (fiber.uid !== null && Object.keys(fiber.inject).length === 1 && 'storageDomain' in fiber.inject) {
      disposed ??= first.dispose()
    }
  })
  await expect(openIssuedReceiptLedger(first.ctx)).rejects.toMatchObject({ code: 'INACTIVE_EFFECT' })
  await disposed
  stop()
  const replacement = await f.consumer()
  expect(await openIssuedReceiptLedger(replacement.ctx)).toBeDefined()
  await replacement.dispose()
  expect(f.domain.close).toHaveBeenCalledTimes(1)
})

it.each(['consumer', 'storage', 'root-storage'] as const)('drains delayed initialization when its %s unloads before readiness', async (target) => {
  const f = await leaseFixture()
  const provider = await f.provideStorage()
  const consumer = await f.consumer()
  const ready = Promise.withResolvers<undefined>()
  f.storage.open.mockImplementationOnce(async () => { await ready.promise; return f.domain })
  const acquisition = openIssuedReceiptLedger(target === 'root-storage' ? f.ctx : consumer.ctx)
  const rejected = expect(acquisition).rejects.toMatchObject({ code: 'INACTIVE_EFFECT' })
  await vi.waitFor(() => { expect(f.storage.open).toHaveBeenCalledTimes(1) })
  const disposed = (target === 'consumer' ? consumer : provider).dispose()
  try {
    await Promise.resolve()
  } finally { ready.resolve(undefined) }
  await rejected
  await disposed
  expect(f.domain.close).toHaveBeenCalledTimes(1)
  if (target !== 'consumer') await f.provideStorage()
  const replacement = await f.consumer()
  expect(await openIssuedReceiptLedger(replacement.ctx)).toBeDefined()
  expect(f.storage.open).toHaveBeenCalledTimes(2)
})

it('retires root leases on storage removal and never resurrects them when the same facility returns', async () => {
  const f = await leaseFixture()
  const provider = await f.provideStorage()
  const old = (await openIssuedReceiptLedger(f.ctx))!
  const schema = z.object({ generation: z.number() })
  old.record(f.session, 'receipt', 'shared', { project: f.project, generation: 1 })
  await provider.dispose()
  expect(old.read(f.session, 'receipt', 'shared', schema)).toBeUndefined()
  expect(f.domain.close).toHaveBeenCalledTimes(1)
  await f.provideStorage()
  const fresh = (await openIssuedReceiptLedger(f.ctx))!
  old.record(f.session, 'receipt', 'shared', { project: f.project, generation: 9 })
  expect(old.read(f.session, 'receipt', 'shared', schema)).toBeUndefined()
  expect(fresh.read(f.session, 'receipt', 'shared', schema)).toEqual({ generation: 1 })
  expect(f.storage.open).toHaveBeenCalledTimes(2)
})

it('joins the last writer and close before a new consumer opens the same storage domain', async () => {
  const f = await leaseFixture()
  await f.provideStorage()
  const first = await f.consumer()
  const ledger = (await openIssuedReceiptLedger(first.ctx))!
  const second = await f.consumer()
  let reentrant: ReturnType<typeof openIssuedReceiptLedger> | undefined
  let acquired = false
  const stop = f.ctx.on('internal/plugin', (fiber) => {
    if (fiber.uid === null && Object.keys(fiber.inject).length === 1 && 'storageDomain' in fiber.inject) {
      reentrant ??= openIssuedReceiptLedger(second.ctx).then((value) => { acquired = true; return value })
    }
  })
  const flushed = Promise.withResolvers<undefined>(), closed = Promise.withResolvers<undefined>()
  const events: string[] = []
  f.table.put.mockImplementationOnce(async (key, row) => {
    events.push('writing'); await flushed.promise; f.rows.set(key, row)
    events.push('written')
  })
  f.domain.close.mockImplementationOnce(async () => { events.push('closing'); await closed.promise; events.push('closed') })
  ledger.record(f.session, 'receipt', 'queued', { project: f.project, generation: 1 })
  const disposed = first.dispose()
  try {
    await vi.waitFor(() => { expect(reentrant).toBeDefined() })
    await vi.waitFor(() => { expect(events).toEqual(['writing']) })
    expect(f.storage.open).toHaveBeenCalledTimes(1)
    expect(acquired).toBe(false)
    expect(events).toEqual(['writing'])
    flushed.resolve(undefined)
    await vi.waitFor(() => { expect(events).toContain('closing') })
    expect(f.storage.open).toHaveBeenCalledTimes(1)
    expect(acquired).toBe(false)
  } finally { flushed.resolve(undefined); closed.resolve(undefined) }
  await disposed
  const next = (await reentrant)!
  expect(next.read(f.session, 'receipt', 'queued', z.object({ generation: z.number() }))).toEqual({ generation: 1 })
  expect(events).toEqual(['writing', 'written', 'closing', 'closed'])
  expect(await reentrant).toBeDefined()
  stop()
  expect(f.storage.open).toHaveBeenCalledTimes(2)
})

it('keeps each caller policy isolated while sharing storage and rejects subagent or outside workspaces', async () => {
  const f = await leaseFixture()
  await f.provideStorage()
  const other = join(f.project, 'other')
  await mkdir(other)
  const restricted = f.ctx.isolate('sandboxPolicy')
  await restricted.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: other })
  const owner = await restricted.plugin({ inject: ['sandboxPolicy', 'storageDomain'], apply() {} })
  const one = (await openIssuedReceiptLedger(f.ctx))!, two = (await openIssuedReceiptLedger(owner.ctx))!
  const id = SessionId('policy-fallback')
  const session = Session.create(id, [], { id, version: SESSION_FORMAT_VERSION, createdAt: 0, isSeeded: false })
  const childId = SessionId('child-policy')
  const child = Session.create(childId, [], { id: childId, version: SESSION_FORMAT_VERSION, createdAt: 0, isSeeded: false, origin: 'subagent' })
  const schema = z.object({ generation: z.number() })
  one.record(session, 'receipt', 'root', { project: f.project, generation: 1 })
  expect(two.read(session, 'receipt', 'root', schema)).toBeUndefined()
  two.record(session, 'receipt', 'root', false)
  two.record(session, 'receipt', 'root', { project: f.project, generation: 9 })
  one.record(child, 'receipt', 'root', { project: f.project, generation: 9 })
  expect(one.read(session, 'receipt', 'root', schema)).toEqual({ generation: 1 })
  expect(one.read(child, 'receipt', 'root', schema)).toBeUndefined()
  expect(one.read(undefined, 'receipt', 'root', schema)).toBeUndefined()
  two.record(session, 'receipt', 'other', { project: other, generation: 2 })
  expect(two.read(session, 'receipt', 'other', schema)).toEqual({ generation: 2 })
  expect(f.storage.open).toHaveBeenCalledTimes(1)
})

it('reopens host-issued clip evidence on disk for another worker and rejects a changed clip, episode or project', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-issued-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const project = join(root, 'project'), other = join(root, 'other')
  await Promise.all([mkdir(project), mkdir(other)])
  const media = { project, episode: '34', original: { path: join(project, 'p1.mp4'), sha256: 'a'.repeat(64) },
    output: { path: join(project, 'trim.mp4'), sha256: 'b'.repeat(64) }, startMs: 400, endMs: 1400, durationSeconds: 1 }
  const signal = new AbortController().signal
  const start = async () => {
    const ctx = new Context()
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: project })
    expect(await openIssuedReceiptLedger(ctx)).toBeUndefined()
    await ctx.plugin(Storage)
    await ctx.plugin(Json, { root: join(root, 'host') })
    await ctx.plugin(Domain, { backend: 'json', routes: {} })
    const ledger = (await openIssuedReceiptLedger(ctx))!
    return { ctx, ledger, verify: await createLocalClipRepairVerifier(ctx, ledger) }
  }
  const first = await start()
  try {
    const author = first.ctx.sessions.create(SessionId('producer'), { meta: { cwd: project } })
    const callId = ToolCallId('trim-p1')
    author.append('tool/call', { turn: 1, step: 1, callId, name: 'drama_repair_clip', arguments: '{}' })
    author.append('tool/result', { turn: 1, step: 1,
      message: createToolResultMessage({ callId, isError: false, content: [] }),
      meta: { [TOOL_BODY_META_KEY]: media } }, { surfaceOp: 'append' })
    const handoff = first.ctx.sessions.create(SessionId('handoff'), { meta: { cwd: project } })
    expect(() => { first.verify(handoff, media, signal) }).not.toThrow()
  } finally { await first.ctx.fiber.dispose() }
  const second = await start()
  try {
    const worker = second.ctx.sessions.create(SessionId('new-worker'), { meta: { cwd: project } })
    const outsider = second.ctx.sessions.create(SessionId('other-project'), { meta: { cwd: other } })
    const child = second.ctx.sessions.create(SessionId('subagent'), { meta: { cwd: project, origin: 'subagent' } })
    expect(() => { second.verify(worker, media, signal) }).not.toThrow()
    for (const scope of [outsider, child, undefined]) expect(() => { second.verify(scope, media, signal) }).toThrow('SOURCE_LOCAL_CLIP')
    for (const changed of [{ ...media, episode: '35' }, { ...media, output: { ...media.output, sha256: 'd'.repeat(64) } }]) {
      expect(() => { second.verify(worker, changed, signal) }).toThrow('SOURCE_LOCAL_CLIP')
    }
    const key = process.platform === 'win32' ? media.output.path.toLowerCase() : media.output.path
    expect(second.ledger.read(worker, 'episodeLocalClipRepair', key, z.string())).toBeUndefined()
    second.ledger.record(outsider, 'episodeLocalClipRepair', key, false)
    expect(() => { second.verify(worker, media, signal) }).not.toThrow()
    second.ledger.record(worker, 'episodeLocalClipRepair', key, false)
    expect(() => { second.verify(worker, media, signal) }).toThrow('SOURCE_LOCAL_CLIP')
  } finally { await second.ctx.fiber.dispose() }
})

it('serializes replacement and revocation, evicts oldest first and contains storage or projection failures', async () => {
  const project = await mkdtemp(join(tmpdir(), 'muse-ledger-'))
  onTestFinished(() => rm(project, { recursive: true, force: true }))
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: project })
  const session = ctx.sessions.create(SessionId('ledger-worker'), { meta: { cwd: project } })
  const rows = new Map<string, { recordedAt: number; project: string; value: unknown }>()
  let overflow = false
  const table = {
    get size() { return overflow ? ISSUED_RECEIPT_LIMIT + 1 : rows.size },
    entries: () => rows.entries(), get: (key: string) => rows.get(key),
    put: vi.fn(async (key: string, row: { recordedAt: number; project: string; value: unknown }) => { rows.set(key, row) }),
    delete: vi.fn(async (key: string) => { rows.delete(key) }),
    deleteMany: vi.fn(async (keys: string[]) => { for (const key of keys) rows.delete(key) }),
  }
  ctx.provide('storageDomain', { open: async () => ({ table: () => table, close: async () => {} }) } as never)
  const ledger = (await openIssuedReceiptLedger(ctx))!
  const row = { project, generation: 1 }, updated = { project, generation: 2 }, schema = z.object({ generation: z.number() })
  const read = (key: string) => ledger.read(session, 'receipt', key, schema)
  const record = (key: string, value: unknown) => { ledger.record(session, 'receipt', key, value) }
  record('missing', false)
  for (const value of ['text', { project: 'relative' }, { project: join(project, 'missing') }]) record('invalid', value)
  expect(read('invalid')).toBeUndefined()
  record('one', row)
  record('one', false)
  record('one', updated)
  await vi.waitFor(() => { expect(rows.size).toBe(1) })
  expect(read('one')).toEqual({ generation: 2 })
  rows.set('old', { ...row, recordedAt: 0, value: row })
  overflow = true
  record('two', row)
  await vi.waitFor(() => { expect(table.deleteMany).toHaveBeenCalledWith(['old']) })
  overflow = false
  table.put.mockRejectedValueOnce(new Error('storage offline'))
  record('failed', row)
  await vi.waitFor(() => { expect(read('failed')).toBeUndefined() })
  table.put.mockRejectedValueOnce(new Error('first write failed'))
  record('replaced', row)
  record('replaced', updated)
  await vi.waitFor(() => { expect(rows.size).toBe(3) })
  table.delete.mockRejectedValueOnce(new Error('storage offline'))
  record('two', false)
  record('two', false)
  expect(read('two')).toBeUndefined()
  const snapshot = { one: updated }
  const mirror = vi.fn().mockImplementationOnce(() => { throw Error('projection unavailable') })
    .mockReturnValueOnce(snapshot).mockReturnValueOnce(snapshot).mockReturnValue({ ...snapshot })
  mirrorIssuedReceipts(ctx, undefined, 'unused', mirror)
  mirrorIssuedReceipts(ctx, ledger, 'receipt', mirror)
  for (const call of ['a', 'b', 'c', 'd']) session.append('tool/call', {
    callId: ToolCallId(call), turn: 2, step: 1, name: 'probe', arguments: '{}',
  })
  expect(mirror).toHaveBeenCalledTimes(4)
})
