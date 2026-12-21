/** Recovery of the two zero-filled EP4 indexes retains paid scopes across restart and concurrent readers. */
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionId } from '@deepseek-ai/dsh-session'
import { expect, it, onTestFinished } from 'vitest'
import { GenerationWatchStore, type GenerationWatchRun } from '../src/generation-watch-store.ts'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'watch-damaged-index-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const store = new GenerationWatchStore(root)
  const original = '1'.repeat(64)
  const successor = createHash('sha256').update(original + ':unsent-successor').digest('hex')
  const first = { key: 'a'.repeat(64), previewPath: join(root, 'frozen-preview.json') }
  const run: GenerationWatchRun = { id: original, sessionId: SessionId('session'), createdAt: 1, deadlineAt: 99, packs: [first] }
  const norun = { ...first, outcome: { status: 'unverified' as const, detail: 'Preflight finished before any paid video request was sent' } }
  await store.create({ ...run, packs: [norun] })
  await store.recordNoSend(original)
  const result = { ...first, taskId: 1101722, outcome: { status: 'succeeded' as const, detail: 'verified',
    outputs: [{ subtask_id: 19, video_url: 'https://fixture.invalid/output', first_result_id: 101, parent_result_id: 21, resolution: '480p' }] } }
  await store.retryUnsent(original, { ...run, id: successor, packs: [result] })
  await store.markDispatchStarted(successor, first.key, 7241)
  await store.finishInitialDispatch(successor)
  const records = [{ idempotency_key: first.key, method: 'storyboard_native_submit', script_id: 7241,
    video_preview_path: first.previewPath, outcome: 'accepted' }]
  const v1 = join(root, 'ownership.v1.json'), v2 = join(root, 'ownership.v2.json')
  const legacy = await readFile(v1), primary = await readFile(v2)
  await writeFile(v1, Buffer.alloc(legacy.length))
  await writeFile(v2, Buffer.alloc(primary.length))
  return { root, run, original, successor, first, records, v1, v2, legacy, primary, norun, result }
}

it.each(['unsent', 'paid', 'unverified', 'damaged-size'] as const)(
  'checks a standalone preflight checkpoint alongside a paid run before restoring: %s', async (fault) => {
    const f = await fixture()
    await writeFile(f.v1, f.legacy)
    await writeFile(f.v2, f.primary)
    const original = new GenerationWatchStore(f.root)
    const id = 'c'.repeat(64), key = 'd'.repeat(64)
    const pack = { ...f.norun, key, previewPath: join(f.root, 'other.json') }
    const pending = { ...f.run, id, packs: [pack] }
    await original.create(pending)
    await original.recordNoSend(id)
    await original.finishInitialDispatch(id)
    const bytes = await readFile(f.v2)
    const damaged = Buffer.alloc(bytes.length + (fault === 'damaged-size' ? 1 : 0))
    await writeFile(f.v2, damaged)
    if (fault === 'paid') f.records.push({ ...f.records[0]!, idempotency_key: key, video_preview_path: pack.previewPath })
    if (fault === 'unverified') await writeFile(join(f.root, id + '.json'), JSON.stringify({
      ...pending, packs: [{ ...pack, outcome: { status: 'unverified', detail: 'unknown' } }] }))
    const recovered = new GenerationWatchStore(f.root, async () => f.records)
    const fresh = { ...f.run, id: 'e'.repeat(64), packs: [{ key: 'f'.repeat(64), previewPath: join(f.root, 'new.json') }] }
    if (fault !== 'unsent') {
      await expect(recovered.claimAndCreate(fresh)).rejects.toThrow('ownership is ambiguous')
      expect(await readFile(f.v2)).toEqual(damaged)
      expect(await recovered.load(fresh.id)).toBeUndefined()
      return
    }
    expect(await recovered.hasNoSend(id)).toBe(true)
    expect(JSON.parse(await readFile(f.v2, 'utf8'))).toEqual(JSON.parse(bytes.toString()))
    expect(await recovered.claimAndCreate(fresh)).toBe(true)
    const restarted = new GenerationWatchStore(f.root)
    expect(await restarted.fencedKeys([key, f.first.key], new AbortController().signal)).toEqual(new Set([f.first.key]))
  })

it.each([true, false])('restores the paid owner once with an intact legacy index=%s', async (intact) => {
  const f = await fixture()
  if (intact) await writeFile(f.v1, f.legacy)
  const store = new GenerationWatchStore(f.root, async () => f.records)
  const keys = [f.first.key], signal = new AbortController().signal
  const [fences, missing] = await Promise.all([store.fencedKeys(keys, signal), store.unpricedVideoKeys(7241, f.records, async () => 7241)])
  expect([...fences]).toEqual(keys)
  expect(missing).toEqual([])
  expect(JSON.parse(await readFile(f.v1, 'utf8'))).toEqual(JSON.parse(f.legacy.toString()))
  expect(JSON.parse(await readFile(f.v2, 'utf8'))).toEqual(JSON.parse(f.primary.toString()))
  const evidence = (await readdir(f.root)).filter(path => path.includes('.damaged-'))
  expect(evidence).toHaveLength(intact ? 1 : 2)
  for (const name of evidence) {
    const bytes = await readFile(join(f.root, name))
    expect(bytes.every(byte => byte === 0)).toBe(true)
    expect(name).toContain(createHash('sha256').update(bytes).digest('hex'))
  }
  const restarted = new GenerationWatchStore(f.root)
  expect(await restarted.isRetired(f.original)).toBe(true)
  expect(await restarted.unpricedVideoKeys(7241, [], async () => 0)).toEqual(keys)
})

it.each(['no-reader', 'no-history', 'missing-record', 'wrong-method', 'unknown-payment', 'no-project', 'different-preview',
  'no-task', 'unverified', 'wrong-predecessor', 'overlapping-owner', 'lost-v2-tail', 'damaged-legacy',
  'other-key', 'other-run', 'other-session', 'other-preview', 'lost-key'] as const)(
  'keeps the originals where the paid scope cannot be reconstructed: %s', async (fault) => {
    const f = await fixture()
    const ledger = f.records[0]!
    if (fault === 'no-history') for (const id of [f.original, f.successor]) await rm(join(f.root, id + '.json'))
    if (fault === 'missing-record') f.records.length = 0
    if (fault === 'wrong-method') ledger.method = 'video_upscale'
    if (fault === 'unknown-payment') ledger.outcome = 'unknown'
    if (fault === 'no-project') ledger.script_id = 0
    if (fault === 'different-preview') ledger.video_preview_path = join(f.root, 'different.json')
    if (fault === 'no-task' || fault === 'unverified') await writeFile(join(f.root, f.successor + '.json'), JSON.stringify({
      ...f.run, id: f.successor, packs: [{ ...f.first, ...(fault === 'unverified' ? { taskId: 99 } : {}) }] }))
    if (fault === 'wrong-predecessor') await writeFile(join(f.root, f.original + '.json'), JSON.stringify(f.run))
    if (fault === 'overlapping-owner') {
      const id = 'e'.repeat(64)
      await writeFile(join(f.root, id + '.json'), JSON.stringify({ ...f.run, id, packs: [f.result] }))
    }
    if (fault === 'lost-v2-tail') await writeFile(f.v2, Buffer.alloc(f.primary.length + 20))
    if (fault === 'damaged-legacy') await writeFile(f.v1, Buffer.alloc(0))
    if (['other-key', 'other-run', 'other-session', 'other-preview', 'lost-key'].includes(fault)) {
      const owner = { runId: f.successor, sessionId: 'session', previewPath: f.first.previewPath }
      if (fault === 'other-run') owner.runId = f.original
      if (fault === 'other-session') owner.sessionId = 'other'
      if (fault === 'other-preview') owner.previewPath = f.root
      const key = fault === 'other-key' ? '3'.repeat(64) : f.first.key
      await writeFile(f.v1, JSON.stringify({ version: 1, keys: fault === 'lost-key' ? {} : { [key]: owner } }))
    }
    const before = await readFile(f.v2)
    const store = new GenerationWatchStore(f.root, fault === 'no-reader' ? undefined : async () => f.records)
    await expect(store.fencedKeys([f.first.key], new AbortController().signal)).rejects.toThrow('ownership is ambiguous')
    expect(await readFile(f.v2)).toEqual(before)
  })

it('keeps a zeroed v1 with missing v2 intact when a previous attempt could have disappeared', async () => {
  const f = await fixture()
  await rm(f.v2)
  await rm(join(f.root, f.original + '.json'))
  const store = new GenerationWatchStore(f.root, async () => f.records)
  const fresh = { ...f.run, id: 'f'.repeat(64), packs: [{ ...f.first, key: 'e'.repeat(64) }] }
  await expect(store.unpricedVideoKeys(7241, f.records, async () => 7241)).rejects.toThrow('ownership.v2.json is missing')
  await expect(store.claimAndCreate(fresh)).rejects.toThrow('ownership.v2.json is missing')
  expect(await readFile(f.v1)).toEqual(Buffer.alloc(f.legacy.length))
  expect(await store.load(fresh.id)).toBeUndefined()
  await expect(readFile(f.v2)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('requires the complete run history even when the surviving paid key and v1 length both match', async () => {
  const f = await fixture()
  await rm(join(f.root, f.original + '.json'))
  const store = new GenerationWatchStore(f.root, async () => f.records)
  const fresh = { ...f.run, id: 'f'.repeat(64), packs: [{ ...f.first, key: 'e'.repeat(64) }] }
  await expect(store.unpricedVideoKeys(7241, f.records, async () => 7241)).rejects.toThrow('ownership.v2.json')
  await expect(store.claimAndCreate(fresh)).rejects.toThrow('ownership.v2.json')
  expect(await readFile(f.v2)).toEqual(Buffer.alloc(f.primary.length))
  expect(await store.load(fresh.id)).toBeUndefined()
})

it('observes an existing paid run with both indexes missing without publishing or accepting a fresh claim', async () => {
  const f = await fixture()
  await Promise.all([f.v1, f.v2, join(f.root, f.original + '.json')].map(path => rm(path)))
  const store = new GenerationWatchStore(f.root, async () => f.records)
  const original = { ...f.run, id: f.successor, packs: [f.result] }
  const fresh = { ...f.run, id: 'd'.repeat(64), packs: [{ ...f.first, key: 'e'.repeat(64) }] }
  expect(await store.claimAndCreate(original)).toBe(false)
  expect(await store.mayObserve(original.id)).toBe(true)
  expect(await store.fencedKeys([f.first.key], new AbortController().signal)).toEqual(new Set([f.first.key]))
  await expect(store.unpricedVideoKeys(7241, f.records, async () => 7241)).rejects.toThrow('both ownership indexes are missing')
  await expect(store.claimAndCreate(fresh)).rejects.toThrow('both ownership indexes are missing')
  await expect(store.markDispatchStarted(original.id, f.first.key, 7241)).rejects.toThrow('both ownership indexes are missing')
  await Promise.all([f.v1, f.v2].map(path => expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })))
  expect(await store.load(fresh.id)).toBeUndefined()
})
