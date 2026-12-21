import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { SessionId } from '@deepseek-ai/dsh-session'
import { afterEach, expect, it, vi } from 'vitest'
import { generationSessionBindingSchema } from '../src/generation-binding.ts'
import { GenerationWatchRuntime } from '../src/generation-watch.ts'
import { createGenerationWatchNotice } from '../src/generation-watch-delivery.ts'
import { GenerationWatchOwnershipConflict, GenerationWatchStore, type GenerationWatchRun } from '../src/generation-watch-store.ts'
import { reconcileRecordedVideo } from '../src/native.ts'
import { observeWatchTask } from '../src/watch.ts'

vi.mock('../src/native.ts', () => ({ reconcileRecordedVideo: vi.fn() }))
vi.mock('../src/watch.ts', () => ({ observeWatchTask: vi.fn() }))

const runtimes: GenerationWatchRuntime[] = []
const roots: string[] = []
const releases: (() => void)[] = []
const owner = SessionId('recovery-test-owner')
const key = 'a'.repeat(64)
const secondKey = 'b'.repeat(64)
const id = createHash('sha256').update(JSON.stringify([owner, [key]])).digest('hex')

afterEach(async () => {
  for (const release of releases.splice(0)) release()
  await Promise.all(runtimes.splice(0).map(async runtime => runtime.close()))
  vi.restoreAllMocks()
  vi.mocked(reconcileRecordedVideo).mockReset()
  vi.mocked(observeWatchTask).mockReset()
  await Promise.all(roots.splice(0).map(async root => rm(root, { recursive: true, force: true })))
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'muse-generation-recovery-'))
  roots.push(root)
  const store = new GenerationWatchStore(join(root, 'watches'))
  const ledger = new JubianLedger({ root: join(root, 'ledger') })
  const fetch = vi.fn(async () => { throw new Error('This recovery must not submit or read another provider task') })
  const client = new JubianClient({ credential: async () => 'fixture', fetch })
  const deliver = vi.fn<ConstructorParameters<typeof GenerationWatchRuntime>[0]['deliver']>(async () => 'settled')
  const warn = vi.fn()
  const options = { store, ledger, client, deliver, warn, watchPollIntervalMs: 10, watchTimeoutMs: 5000,
    withoutInitiator: async (action: () => Promise<void>) => action() }
  const runtime = (overrides: Partial<ConstructorParameters<typeof GenerationWatchRuntime>[0]> = {}) => {
    const current = new GenerationWatchRuntime({ ...options, ...overrides })
    runtimes.push(current)
    return current
  }
  const packs = [{ key, previewPath: join(root, 'original.preview.json') }]
  const run: GenerationWatchRun = { id, sessionId: owner, createdAt: 0, deadlineAt: Date.now() + 5000, packs }
  return { root, store, ledger, fetch, deliver, warn, runtime, packs, run }
}

it('refuses dispatch before enrollment without calling the supplied operation or a provider', async () => {
  const f = await fixture(), runtime = f.runtime()
  const operation = vi.fn<Parameters<GenerationWatchRuntime['executeDispatch']>[1]>(async () => ({ status: 'unexpected' }))
  await expect(runtime.executeDispatch(id, operation)).rejects.toThrow('Generation dispatch is not owned by this invocation')
  await runtime.close()
  expect(operation).not.toHaveBeenCalled()
  expect(f.fetch).not.toHaveBeenCalled()
  expect(f.deliver).not.toHaveBeenCalled()
  expect(await f.store.listAll()).toEqual([])
})

it('refuses a callback fence for a key outside the enrolled batch and preserves an unpaid retry receipt', async () => {
  const f = await fixture(), polling = Promise.withResolvers<undefined>()
  releases.push(() => { polling.resolve(undefined) })
  const runtime = f.runtime({ withoutInitiator: async (action) => { await polling.promise; await action() } })
  const original = await runtime.enroll(owner, f.packs)
  const operation = vi.fn<Parameters<GenerationWatchRuntime['executeDispatch']>[1]>(async (beforeSend) => {
    await beforeSend(secondKey)
    return { status: 'unexpected' }
  })
  await expect(runtime.executeDispatch(original.id, operation)).rejects.toThrow('ownership is ambiguous')
  const repeated = vi.fn<Parameters<GenerationWatchRuntime['executeDispatch']>[1]>(async () => ({ status: 'unexpected' }))
  await expect(runtime.executeDispatch(original.id, repeated)).rejects.toThrow('Generation dispatch is not owned by this invocation')
  const closed = runtime.close()
  polling.resolve(undefined)
  await closed
  expect(operation).toHaveBeenCalledOnce()
  expect(repeated).not.toHaveBeenCalled()
  expect(await f.store.hasNoSend(original.id)).toBe(true)
  expect((await f.store.load(original.id))?.packs).toEqual([{ ...f.packs[0], outcome: { status: 'unverified',
    detail: 'Preflight finished before any paid video request was sent' } }])
  expect(f.fetch).not.toHaveBeenCalled()
  expect(f.deliver).not.toHaveBeenCalled()
})

it('retains a review-required checkpoint when its caller asks to enroll the same batch again', async () => {
  const f = await fixture(), runtime = f.runtime(), recorded = { ...f.run, reviewRequired: true as const }
  await f.store.create(recorded)
  await expect(runtime.enroll(owner, f.packs)).rejects.toThrow('Generation watch ownership requires manual review')
  await runtime.close()
  expect(await f.store.load(recorded.id)).toEqual(recorded)
  expect(f.fetch).not.toHaveBeenCalled()
  expect(f.deliver).not.toHaveBeenCalled()
})

it('reuses a restored unfinished watch with its original ledger claim without dispatching again', async () => {
  const f = await fixture(), first = f.runtime(), original = await first.enroll(owner, f.packs)
  await first.close()
  const before = await f.store.load(original.id)
  await f.ledger.begin({ idempotencyKey: key, method: 'storyboard_native_submit', scriptId: 5933,
    requestSha256: 'c'.repeat(64) })
  const restarted = f.runtime()
  expect(await restarted.enroll(owner, f.packs)).toEqual({ id: original.id, initial: false })
  await restarted.close()
  expect(await f.store.load(original.id)).toEqual(before)
  expect(await f.store.listAll()).toHaveLength(1)
  expect(f.fetch).not.toHaveBeenCalled()
  expect(f.deliver).not.toHaveBeenCalled()
})

it('does not redeliver an outbox whose receipt was committed after the worker obtained an active snapshot', async () => {
  const f = await fixture(), notice = createGenerationWatchNotice('Original terminal result')
  const pack = f.packs[0]
  if (pack === undefined) throw new Error('Expected the original generation fixture pack')
  const original: GenerationWatchRun = { ...f.run, notice,
    packs: [{ ...pack, outcome: { status: 'failed', detail: 'Original provider failure' } }] }
  await f.store.create(original)
  const delivered: GenerationWatchRun = { ...original, notice: { ...notice, deliveredAt: Date.now() } }
  const readActive = f.store.listActive.bind(f.store), load = f.store.load.bind(f.store)
  let committed = false
  const observed = Promise.withResolvers<undefined>()
  const scan = vi.spyOn(f.store, 'listActive').mockImplementation(async (onUnreadable) => {
    const snapshot = await readActive(onUnreadable)
    if (!committed) { committed = true; await f.store.put(delivered) }
    return snapshot
  })
  const reading = vi.spyOn(f.store, 'load').mockImplementation(async (runId) => {
    const current = await load(runId)
    if (current?.notice?.deliveredAt === delivered.notice?.deliveredAt) observed.resolve(undefined)
    return current
  })
  releases.push(() => { scan.mockRestore(); reading.mockRestore() })
  const runtime = f.runtime(); runtime.start()
  await observed.promise
  await runtime.close()
  expect(scan).toHaveBeenCalled()
  expect(committed).toBe(true)
  expect(await f.store.load(original.id)).toEqual(delivered)
  expect(f.deliver).not.toHaveBeenCalled()
  expect(f.fetch).not.toHaveBeenCalled()
})

it('rejects concurrent overlapping dispatches without replacing the original checkpoint', async () => {
  const f = await fixture()
  const runtime = f.runtime()
  const original = await runtime.enroll(owner, f.packs)
  await expect(runtime.enroll(owner, [...f.packs, { key: secondKey, previewPath: join(f.root, 'other.preview.json') }]))
    .rejects.toThrow('matching generation dispatch is already in progress')
  expect(await f.store.load(original.id)).toMatchObject({ packs: f.packs })
  expect(await f.store.listActive()).toHaveLength(1)
  expect(f.fetch).not.toHaveBeenCalled()
})

it('preserves rejected preflight receipts while allocating a corrected unpaid dispatch', async () => {
  const f = await fixture()
  const first = f.runtime()
  await first.enroll(owner, f.packs)
  await expect(first.executeDispatch(id, async () => { throw new Error('Preflight rejected') }))
    .rejects.toThrow('Preflight rejected')
  await vi.waitFor(async () => { expect((await f.store.load(id))?.notice?.deliveredAt).toBeDefined() })
  await first.close()
  const original = await f.store.load(id)
  expect(original?.packs[0]?.outcome?.status).toBe('unverified')
  const retry = await f.runtime().enroll(owner, f.packs)
  expect(retry.initial).toBe(true)
  expect(retry.id).not.toBe(id)
  expect(await f.store.load(id)).toEqual(original)
  expect(await f.store.load(retry.id)).toMatchObject({ packs: f.packs })
  expect(await f.ledger.records()).toEqual([])
  expect(f.fetch).not.toHaveBeenCalled()
})

async function rejectedBatch() {
  const setup = await fixture()
  const batch = [...setup.packs, { key: secondKey, previewPath: join(setup.root, 'second.preview.json') },
    { key: 'c'.repeat(64), previewPath: join(setup.root, 'third.preview.json') }]
  const runtime = setup.runtime({ withoutInitiator: async () => {} })
  const original = await runtime.enroll(owner, batch)
  await expect(runtime.executeDispatch(original.id, async () => { throw new Error('Over batch limit') }))
    .rejects.toThrow('Over batch limit')
  await runtime.close()
  const receipt = await setup.store.load(original.id)
  if (!receipt) throw new Error('Missing batch preflight receipt')
  return { ...setup, batch, receipt }
}

it.each([false, true])('transfers only the corrected unpaid subset after restart (notice delivered: %s)', async (delivered) => {
  const setup = await rejectedBatch()
  const { batch, receipt, ledger } = setup
  const original = delivered ? { ...receipt, notice: { ...createGenerationWatchNotice('Preflight refused'), deliveredAt: 1 } } : receipt
  if (delivered) await setup.store.put(original)
  const store = new GenerationWatchStore(join(setup.root, 'watches'))
  const runtime = setup.runtime({ store })
  const subset = batch.slice(0, 2)
  const corrected = await runtime.enroll(owner, subset)
  expect(corrected.initial).toBe(true)
  expect(await store.load(corrected.id)).toMatchObject({ packs: subset })
  expect(await store.mayObserve(original.id)).toBe(false)
  expect(await store.isRetired(original.id)).toBe(true)
  expect(await ledger.records()).toEqual([])
  await runtime.executeDispatch(corrected.id, async (beforeSend) => {
    for (const pack of subset) {
      await ledger.begin({ idempotencyKey: pack.key, method: 'storyboard_native_submit', scriptId: 5933,
        requestSha256: 'd'.repeat(64) })
      await beforeSend(pack.key, 5933)
    }
    return { results: subset.map((pack, index) => ({ idempotency_key: pack.key, status: 'submitted', task_id: index + 1 })) }
  })
  await runtime.close()
  const restarted = setup.runtime()
  await expect(restarted.enroll(owner, subset)).resolves.toEqual({ id: corrected.id, initial: false })
  expect(await store.fencedKeys(batch.map(pack => pack.key), new AbortController().signal)).toEqual(new Set([key, secondKey]))
  await expect(restarted.enroll(SessionId('other-owner'), batch.slice(2))).rejects.toBeInstanceOf(GenerationWatchOwnershipConflict)
  await expect(restarted.enroll(owner, batch.slice(2))).resolves.toMatchObject({ initial: true })
  expect(await store.load(original.id)).toEqual(original)
  expect(await store.unpricedVideoKeys(5933, [], vi.fn())).toEqual([key, secondKey])
  expect(setup.fetch).not.toHaveBeenCalled()
})

it('serializes competing corrections and retains the unpaid predecessor through another failed preflight', async () => {
  const setup = await rejectedBatch()
  const { batch, receipt, store } = setup
  const first = setup.runtime()
  const retry = await first.enroll(owner, batch)
  await expect(first.executeDispatch(retry.id, async () => { throw new Error('Still too large') })).rejects.toThrow('Still too large')
  await first.close()
  const claims = await Promise.allSettled([setup.runtime().enroll(owner, batch.slice(0, 2)),
    setup.runtime({ store: new GenerationWatchStore(join(setup.root, 'watches')) }).enroll(owner, batch.slice(1))])
  expect(claims.filter(result => result.status === 'fulfilled' && result.value.initial)).toHaveLength(1)
  expect(claims.filter(result => result.status === 'rejected')).toHaveLength(1)
  expect(await store.isRetired(retry.id)).toBe(true)
  expect(await store.load(receipt.id)).toEqual(receipt)
  expect(await store.listAll()).toHaveLength(3)
  expect(await setup.ledger.records()).toEqual([])
})

it.each(['reservation', 'retained reservation', 'task', 'review', 'different preview', 'mixed keys', 'other session', 'binding'] as const)(
  'refuses to narrow a preflight with conflicting evidence: %s', async (fault) => {
    const { batch, receipt, root, store, ledger, runtime, fetch } = await rejectedBatch()
    const subset = batch.slice(0, 2)
    if (fault === 'reservation' || fault === 'retained reservation') {
      await ledger.begin({ idempotencyKey: batch[2]!.key, method: 'storyboard_native_submit', scriptId: 5933,
        requestSha256: 'd'.repeat(64) })
      if (fault === 'retained reservation') for (const file of await ledger.files()) await rm(file)
    }
    if (fault === 'task') await store.put({ ...receipt, packs: receipt.packs.map((pack, index) =>
      index === 2 ? { ...pack, taskId: 42 } : pack) })
    if (fault === 'review') await store.put({ ...receipt, reviewRequired: true })
    if (fault === 'different preview') subset[0] = { key, previewPath: batch[2]!.previewPath }
    if (fault === 'mixed keys') subset[0] = { ...batch[0]!, key: 'e'.repeat(64) }
    const binding = fault === 'binding' ? generationSessionBindingSchema.parse({
      version: 1, authorityId: 'da53683d-0b87-4d77-9377-b2ae59c13661', membershipEpoch: 'bcf7655e-24c8-4906-892b-e474ac10a1c9',
      workspaceId: 'new', workspaceCreatedAt: 'now', workspacePath: root, workingDirectory: root,
      sessionId: owner, model: { provider: 'offline', model: 'test' },
    }) : undefined
    const before = await store.listAll()
    await expect(runtime().enroll(fault === 'other session' ? SessionId('other-owner') : owner, subset, undefined, binding))
      .rejects.toBeInstanceOf(GenerationWatchOwnershipConflict)
    expect(await store.listAll()).toEqual(before)
    expect(await store.isRetired(receipt.id)).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  })

it.each(['fence', 'sent', 'pending', 'ambiguous', 'reconcile_required', 'unknown'] as const)(
  'keeps every key when another pack has %s evidence but no ledger', async (evidence) => {
    const setup = await fixture(), runtime = setup.runtime()
    const batch = [...setup.packs, { key: secondKey, previewPath: join(setup.root, 'second.preview.json') }]
    const original = await runtime.enroll(owner, batch)
    await runtime.executeDispatch(original.id, async (beforeSend) => {
      if (evidence === 'fence') await beforeSend(secondKey, 5933)
      if (evidence === 'unknown') return { outcome: 'unknown' }
      return { results: [{ idempotency_key: secondKey, status: evidence === 'reconcile_required' ? evidence : undefined,
        put_sent: evidence === 'sent', paid_request_pending: evidence === 'pending', put_ambiguous: evidence === 'ambiguous' }] }
    })
    await runtime.close()
    expect(await setup.ledger.records()).toEqual([])
    expect(await setup.store.hasNoSend(original.id)).toBe(false)
    await expect(setup.runtime().enroll(owner, setup.packs)).rejects.toBeInstanceOf(GenerationWatchOwnershipConflict)
    expect(await setup.store.listAll()).toHaveLength(1)
    expect(setup.fetch).not.toHaveBeenCalled()
  })

it.each(['unfinished', 'recovered', 'billing project', 'missing marker'] as const)(
  'does not transfer keys from an incomplete no-send index: %s', async (fault) => {
    const { root, receipt, packs, runtime, store } = await rejectedBatch()
    const path = join(root, 'watches', 'ownership.v2.json')
    const index = JSON.parse(await readFile(path, 'utf8')) as { runs: Record<string, Record<string, unknown>> }
    const previous = index.runs[receipt.id]!
    if (fault === 'unfinished') previous.dispatchFinished = false
    if (fault === 'recovered') previous.recovered = true
    if (fault === 'billing project') previous.paidProjects = { [secondKey]: 5933 }
    if (fault === 'missing marker') previous.noSend = false
    await writeFile(path, JSON.stringify(index))
    await expect(runtime().enroll(owner, packs)).rejects.toBeInstanceOf(GenerationWatchOwnershipConflict)
    expect(await store.listAll()).toEqual([receipt])
  })

it.each(['duplicate', 'owner', 'cycle', 'missing', 'wrong session'] as const)('rejects a damaged subset transfer after restart: %s', async (fault) => {
  const { root, receipt, packs, runtime } = await rejectedBatch()
  const child = await runtime().enroll(owner, packs)
  const path = join(root, 'watches', 'ownership.v2.json')
  const index = JSON.parse(await readFile(path, 'utf8')) as {
    runs: Record<string, { successor?: string }>
    keys: Record<string, { runId: string; sessionId: string }>
  }
  if (fault === 'duplicate') await writeFile(join(root, 'watches', receipt.id + '.json'), JSON.stringify(receipt))
  if (fault === 'owner') index.keys[key]!.runId = receipt.id
  if (fault === 'cycle') index.runs[receipt.id]!.successor = receipt.id
  if (fault === 'missing') Reflect.deleteProperty(index.runs, receipt.id)
  if (fault === 'wrong session') index.keys[key]!.sessionId = 'elsewhere'
  await writeFile(path, JSON.stringify(index))
  const restarted = new GenerationWatchStore(join(root, 'watches'))
  await expect(restarted.markDispatchStarted(child.id, key)).rejects.toBeInstanceOf(GenerationWatchOwnershipConflict)
  expect(await readFile(path, 'utf8')).toBe(JSON.stringify(index))
})

async function readLegacyIndex(root: string) {
  const directory = join(root, 'watches')
  const primary = JSON.parse(await readFile(join(directory, 'ownership.v2.json'), 'utf8')) as {
    version: number
    runs: Record<string, { sessionId: string; successor?: string; noSend: boolean; packs: { key: string; previewPath: string }[] }>
    keys: Record<string, { runId: string; sessionId: string; previewPath: string }>
  }
  expect(Object.keys(primary).sort()).toEqual(['keys', 'runs', 'version'])
  expect(primary.version).toBe(2)
  expect(JSON.parse(await readFile(join(directory, 'ownership.v1.json'), 'utf8'))).toEqual({ version: 1, keys: primary.keys })
  for (const file of (await readdir(directory)).filter(name => /^[a-f0-9]{64}\.json$/u.test(name))) {
    const run = JSON.parse(await readFile(join(directory, file), 'utf8')) as GenerationWatchRun
    expect(primary.runs[run.id]?.packs).toEqual(run.packs.map(({ key, previewPath }) => ({ key, previewPath })))
  }
  for (const [id, entry] of Object.entries(primary.runs)) {
    const visited = new Set<string>()
    let target = id
    while (primary.runs[target]!.successor !== undefined) {
      expect(visited.has(target)).toBe(false)
      visited.add(target)
      expect(primary.runs[target]!.noSend).toBe(true)
      target = primary.runs[target]!.successor!
      expect(target).toMatch(/^[a-f0-9]{64}$/u)
      expect(primary.runs[target]!.packs).toEqual(entry.packs)
    }
    for (const pack of entry.packs) {
      expect(primary.keys[pack.key]).toEqual({ runId: target, sessionId: entry.sessionId, previewPath: pack.previewPath })
    }
  }
  return primary
}

it('keeps rolled-back v2 readers usable for unrelated projects and the untouched single preflight', async () => {
  const { root, receipt, runtime, batch, store, ledger } = await rejectedBatch()
  const solo = [{ key: 'e'.repeat(64), previewPath: join(root, 'solo.json') }]
  const single = runtime({ withoutInitiator: async () => {} })
  const rejected = await single.enroll(owner, solo)
  await expect(single.executeDispatch(rejected.id, async () => { throw new Error('Local refusal') })).rejects.toThrow('Local refusal')
  await single.close()
  const singlePath = join(root, 'watches', rejected.id + '.json')
  const singleBefore = await readFile(singlePath)
  const originalBytes = await readFile(join(root, 'watches', receipt.id + '.json'))
  const correction = await runtime().enroll(owner, batch.slice(0, 2))
  const index = await readLegacyIndex(root)
  expect(index.runs[receipt.id]!.packs).toEqual(batch.slice(2))
  expect(await readFile(join(root, 'watches', receipt.id + '.preflight.json'))).toEqual(originalBytes)
  expect(await store.listActive()).not.toContainEqual(receipt)
  await expect(store.put(receipt)).rejects.toBeInstanceOf(GenerationWatchOwnershipConflict)
  await expect(store.claimOwnership(receipt)).rejects.toBeInstanceOf(GenerationWatchOwnershipConflict)
  const remaining = batch[2]!
  expect(await store.resolveVerifiedOwner(remaining.key, remaining.previewPath, root, async () => true)).toBeUndefined()
  await store.markDispatchStarted(correction.id, key, 5933)
  const restored = new GenerationWatchStore(join(root, 'watches'))
  expect(await restored.unpricedVideoKeys(5933, [], vi.fn())).toEqual([key])
  expect(await restored.unpricedVideoKeys(8742, [], vi.fn())).toEqual([])
  expect(await restored.fencedKeys([solo[0]!.key, remaining.key], new AbortController().signal)).toEqual(new Set())
  const other = runtime({ store: restored })
  await expect(other.enroll(SessionId('unrelated'), [{ key: 'd'.repeat(64), previewPath: join(root, 'other.json') }]))
    .resolves.toMatchObject({ initial: true })
  const retry = await other.enroll(owner, solo)
  expect(retry.initial).toBe(true)
  expect((await readLegacyIndex(root)).runs[rejected.id]!.successor).toBe(retry.id)
  expect(await readFile(singlePath)).toEqual(singleBefore)
  expect(await ledger.records()).toEqual([])
})

it('resumes a split after archival before index publication without losing a previous exact retry', async () => {
  const { root, receipt, runtime, batch, store } = await rejectedBatch()
  const retry = runtime({ withoutInitiator: async () => {} })
  const second = await retry.enroll(owner, batch)
  await expect(retry.executeDispatch(second.id, async () => { throw new Error('Local refusal') })).rejects.toThrow()
  await retry.close()
  const directory = join(root, 'watches')
  await rename(join(directory, receipt.id + '.json'), join(directory, receipt.id + '.preflight.json'))
  expect((await readLegacyIndex(root)).runs[receipt.id]!.successor).toBe(second.id)
  const restarted = runtime({ store: new GenerationWatchStore(directory) })
  const firstSubset = await restarted.enroll(owner, batch.slice(0, 1))
  const rest = await restarted.enroll(owner, batch.slice(1))
  const disk = await readLegacyIndex(root)
  expect(disk.keys[key]!.runId).toBe(firstSubset.id)
  expect(disk.runs[second.id]!.successor).toBe(rest.id)
  expect(await store.load(receipt.id)).toEqual(receipt)
  expect(await store.listAll()).toHaveLength(4)
})

it('does not bypass an intermediate single-key rejection when reusing the legacy exact successor chain', async () => {
  const { store, run, root } = await fixture()
  const second = { ...run, id: 'c'.repeat(64) }, third = { ...run, id: 'd'.repeat(64) }
  await store.create(run)
  await store.recordNoSend(run.id)
  await store.retryUnsent(run.id, second)
  await store.recordNoSend(second.id)
  await store.finishInitialDispatch(second.id)
  await store.retryUnsent(second.id, third)
  await expect(store.retryUnsent(run.id, third)).rejects.toBeInstanceOf(GenerationWatchOwnershipConflict)
  const index = await readLegacyIndex(root)
  expect(index.runs[run.id]!.successor).toBe(second.id)
  expect(index.runs[second.id]!.successor).toBe(third.id)
})

it('refuses a partial correction if an earlier no-send receipt is missing, without moving the other receipts', async () => {
  const { root, runtime, batch, receipt, store } = await rejectedBatch()
  const first = runtime({ withoutInitiator: async () => {} })
  const retry = await first.enroll(owner, batch)
  await expect(first.executeDispatch(retry.id, async () => { throw new Error('Preflight refused') })).rejects.toThrow()
  await first.close()
  const directory = join(root, 'watches')
  await rm(join(directory, receipt.id + '.json'))
  const index = await readLegacyIndex(root)
  await expect(runtime().enroll(owner, batch.slice(1))).rejects.toBeInstanceOf(GenerationWatchOwnershipConflict)
  expect(await readLegacyIndex(root)).toEqual(index)
  expect(await store.isRetired(retry.id)).toBe(false)
  expect(await readdir(directory)).not.toContain(retry.id + '.preflight.json')
})

it('persists a voice wait found during the atomic reservation without polling an unsent shot after restart', async () => {
  const f = await fixture(), runtime = f.runtime()
  const packs = [...f.packs, { key: secondKey, previewPath: join(f.root, 'second.preview.json') }]
  const watch = await runtime.enroll(owner, packs)
  const results = [
    { idempotency_key: key, status: 'submitted', task_id: 42, put_sent: true },
    { idempotency_key: secondKey, status: 'waiting_for_voice_reference', task_id: null, put_sent: false },
  ]
  await runtime.executeDispatch(watch.id, async (beforeSend) => {
    await beforeSend(key, 5933)
    return { results }
  })
  await runtime.close()
  const restored = new GenerationWatchStore(join(f.root, 'watches'))
  const saved = await restored.load(watch.id)
  expect(saved?.packs).toMatchObject([{ key, taskId: 42 }, { key: secondKey, outcome: { status: 'unverified' } }])
  expect(saved?.packs[1]?.outcome?.detail).toContain('等待角色样音')
  expect(await restored.hasNoSend(watch.id)).toBe(false)
  expect(await f.ledger.find(secondKey)).toBeUndefined()
})

it('does not infer an unpaid dispatch from a legacy outcome or an empty ledger', async () => {
  const f = await fixture()
  await f.store.create({ ...f.run, packs: [{ ...f.packs[0]!,
    outcome: { status: 'unverified', detail: 'Preflight rejected before any provider dispatch' } }],
  notice: { ...createGenerationWatchNotice('Rejected preflight'), deliveredAt: 1 } })
  await expect(f.runtime().enroll(owner, f.packs)).rejects.toThrow('unsettled checkpoint')
  expect(f.fetch).not.toHaveBeenCalled()
})

it('never treats a fenced dispatch without a receipt as an unpaid preflight', async () => {
  const f = await fixture(), first = f.runtime()
  await first.enroll(owner, f.packs)
  await expect(first.executeDispatch(id, async (beforeSend) => {
    await beforeSend(key)
    throw new Error('Interrupted after transport fence')
  })).rejects.toThrow('Interrupted after transport fence')
  await first.close()
  const run = await f.store.load(id)
  if (run === undefined) throw new Error('Missing fenced run')
  await f.store.put({ ...run, packs: [{ ...f.packs[0]!, outcome: { status: 'unverified', detail: 'Unknown dispatch' } }],
    notice: { ...createGenerationWatchNotice('Unknown dispatch'), deliveredAt: 1 } })
  await expect(f.runtime().enroll(owner, f.packs)).rejects.toThrow('unsettled checkpoint')
  expect(await f.store.hasNoSend(id)).toBe(false)
  expect(f.fetch).not.toHaveBeenCalled()
})

it('assigns a corrected unsent invocation to only one concurrent caller', async () => {
  const f = await fixture(), first = f.runtime()
  await first.enroll(owner, f.packs)
  await expect(first.executeDispatch(id, async () => { throw new Error('Preflight rejected') })).rejects.toThrow()
  await vi.waitFor(async () => { expect((await f.store.load(id))?.notice?.deliveredAt).toBeDefined() })
  await first.close()
  const outcomes = await Promise.allSettled([f.runtime().enroll(owner, f.packs), f.runtime().enroll(owner, f.packs)])
  expect(outcomes.filter(result => result.status === 'fulfilled' && result.value.initial)).toHaveLength(1)
  expect(outcomes.filter(result => result.status === 'rejected')).toHaveLength(1)
  expect(await f.store.listAll()).toHaveLength(2)
  expect(f.fetch).not.toHaveBeenCalled()
})

it('refuses an unsettled outbox but reuses its original watch when every paid claim is present', async () => {
  const f = await fixture()
  await f.store.create({ ...f.run, packs: [{ ...f.packs[0]!, outcome: { status: 'unverified', detail: 'Unknown' } }],
    notice: createGenerationWatchNotice('Reconcile the original request') })
  await expect(f.runtime().enroll(owner, f.packs)).rejects.toThrow('unsettled checkpoint')
  await f.ledger.begin({ idempotencyKey: key, method: 'storyboard_native_submit', scriptId: 5933,
    requestSha256: 'c'.repeat(64) })
  await expect(f.runtime().enroll(owner, f.packs)).resolves.toEqual({ id, initial: false })
  expect(await f.store.listActive()).toHaveLength(1)
  expect(f.fetch).not.toHaveBeenCalled()
})

it('does not enroll a smaller overlapping batch until its original claims reconcile', async () => {
  const f = await fixture()
  const full = [...f.packs, { key: secondKey, previewPath: join(f.root, 'second.preview.json') }]
  const original = await f.runtime().enroll(owner, full)
  await expect(f.runtime().enroll(owner, f.packs)).rejects.toThrow('different generation watch owns part')
  await f.ledger.begin({ idempotencyKey: key, method: 'storyboard_native_submit', scriptId: 5933,
    requestSha256: 'c'.repeat(64) })
  await expect(f.runtime().enroll(owner, f.packs)).resolves.toEqual({ id: original.id, initial: false })
  expect(await f.store.listActive()).toHaveLength(1)
  expect(f.fetch).not.toHaveBeenCalled()
})

it.each([
  { label: 'legacy single receipt', report: { status: 'submitted', task_id: 42 }, task: 42 },
  { label: 'already-submitted receipt', report: { status: 'already_submitted', task_id: '42' }, task: 42 },
  { label: 'untrusted task text', report: { status: 'submitted', task_id: 'not-a-task' }, task: undefined },
  { label: 'zero task', report: { status: 'submitted', task_id: 0 }, task: undefined },
  { label: 'unverified task hint', report: { status: 'reconcile_required', task_id: 42 }, task: undefined },
  { label: 'another pack receipt', report: { idempotency_key: secondKey, status: 'submitted', task_id: 42 }, task: undefined },
  { label: 'absent tool result', report: undefined, task: undefined },
  { label: 'mixed result rows', report: { results: [null, [], { idempotency_key: key, status: 'submitted', task_id: 42 }] }, task: 42 },
])('retains the original intent for $label', async ({ report, task }) => {
  const f = await fixture()
  const runtime = f.runtime()
  const enrolled = await runtime.enroll(owner, f.packs)
  await runtime.finishDispatch(enrolled.id, report)
  await runtime.close()
  expect((await f.store.load(id))?.packs[0]?.taskId).toBe(task)
  expect(f.fetch).not.toHaveBeenCalled()
  expect(f.warn).not.toHaveBeenCalled()
})

it('reports a lost dispatch checkpoint without pretending that the receipt was saved', async () => {
  const f = await fixture()
  const runtime = f.runtime()
  await runtime.finishDispatch(id, { status: 'submitted', task_id: 42 })
  await runtime.close()
  expect(f.warn).toHaveBeenCalledWith(expect.stringContaining('original intent remains available'),
    expect.objectContaining({ message: 'Original generation intent is missing' }))
  expect(await f.store.load(id)).toBeUndefined()
  expect(f.fetch).not.toHaveBeenCalled()
})

it('continues independent watches after reporting a corrupt checkpoint', async () => {
  const f = await fixture()
  await f.store.create({ ...f.run, packs: [{ ...f.packs[0]!, outcome: { status: 'failed', detail: 'Provider failed' } }],
    notice: createGenerationWatchNotice('Failure requires local review') })
  await f.store.create({ ...f.run, id: secondKey,
    packs: [{ key: secondKey, previewPath: join(f.root, 'other.preview.json') }] })
  await writeFile(join(f.root, 'watches', `${secondKey}.json`), '{broken')
  const runtime = f.runtime()
  runtime.start()
  await vi.waitFor(async () => { expect((await f.store.load(id))?.notice?.deliveredAt).toBeDefined() }, { timeout: 5000 })
  await runtime.close()
  expect(f.warn).toHaveBeenCalledWith(`Generation watch ${secondKey} cannot be read`, expect.any(SyntaxError))
  expect(f.deliver).toHaveBeenCalledOnce()
  expect(f.fetch).not.toHaveBeenCalled()
})

it('keeps a notice pending when an unreadable checkpoint has no complete ownership entry', async () => {
  const f = await fixture()
  await f.store.create({ ...f.run, packs: [{ ...f.packs[0]!, outcome: { status: 'failed', detail: 'Failed' } }],
    notice: createGenerationWatchNotice('Retain original') })
  await writeFile(join(f.root, 'watches', `${secondKey}.json`), '{broken')
  const runtime = f.runtime()
  runtime.start()
  await vi.waitFor(() => { expect(f.warn).toHaveBeenCalledWith(`Generation watch ${id} remains pending`, expect.any(Error)) })
  await runtime.close()
  expect((await f.store.load(id))?.notice?.deliveredAt).toBeUndefined()
  expect(f.deliver).not.toHaveBeenCalled()
})

it('contains a polling failure and can process a later local checkpoint', async () => {
  const f = await fixture()
  await f.store.create({ ...f.run, packs: [{ ...f.packs[0]!, outcome: { status: 'failed', detail: 'Failed' } }],
    notice: createGenerationWatchNotice('Review original task') })
  const error = new Error('Local polling scope failed')
  let first = true
  const runtime = f.runtime({ withoutInitiator: async (action) => {
    if (first) { first = false; throw error }
    await action()
  } })
  runtime.start()
  await vi.waitFor(async () => { expect((await f.store.load(id))?.notice?.deliveredAt).toBeDefined() })
  await runtime.close()
  runtime.start()
  expect(f.warn).toHaveBeenCalledExactlyOnceWith('Reading pending generation watches failed', error)
  expect(f.deliver).toHaveBeenCalledOnce()
})

it('waits for an in-flight scan to stop and leaves later runs untouched after shutdown', async () => {
  const f = await fixture()
  let entered!: () => void
  let release!: () => void
  const scanning = new Promise<void>((resolve) => { entered = resolve })
  const held = new Promise<void>((resolve) => { release = resolve })
  releases.push(release)
  vi.spyOn(f.store, 'listActive').mockImplementationOnce(async () => {
    entered()
    await held
    return [f.run]
  })
  const runtime = f.runtime()
  runtime.start()
  await scanning
  const closing = runtime.close()
  release()
  await closing
  expect(f.deliver).not.toHaveBeenCalled()
  expect(reconcileRecordedVideo).not.toHaveBeenCalled()
  expect(f.fetch).not.toHaveBeenCalled()
})

it('does not poll an actively dispatching request or a checkpoint whose next poll is in the future', async () => {
  const f = await fixture()
  const runtime = f.runtime()
  await runtime.enroll(owner, f.packs)
  await f.store.create({ ...f.run, id: secondKey, packs: [{ key: secondKey, previewPath: join(f.root, 'later.json') }],
    nextPollAt: Date.now() + 60000 })
  const scans = vi.spyOn(f.store, 'listActive')
  runtime.start()
  await vi.waitFor(() => { expect(scans).toHaveBeenCalled() })
  await runtime.close()
  expect(reconcileRecordedVideo).not.toHaveBeenCalled()
  expect(f.deliver).not.toHaveBeenCalled()
})

it('retains the same notice after a transient delivery failure instead of creating a new turn identity', async () => {
  const f = await fixture()
  const notice = createGenerationWatchNotice('Existing verified result')
  await f.store.create({ ...f.run, packs: [{ ...f.packs[0]!, outcome: { status: 'failed', detail: 'Failed' } }], notice })
  const error = new Error('Session temporarily unavailable')
  f.deliver.mockRejectedValueOnce(error).mockResolvedValue('settled')
  const runtime = f.runtime()
  runtime.start()
  await vi.waitFor(async () => { expect((await f.store.load(id))?.notice?.deliveredAt).toBeDefined() })
  await runtime.close()
  expect(f.warn).toHaveBeenCalledWith(`Generation watch ${id} remains pending`, error)
  expect(f.deliver.mock.calls.map(call => call[1].id)).toEqual([notice.id, notice.id])
})

it('exhausts one interrupted recovery without scheduling a third continuation', async () => {
  const f = await fixture()
  const notice = createGenerationWatchNotice('Original verified result')
  await f.store.create({ ...f.run, packs: [{ ...f.packs[0]!, outcome: { status: 'failed', detail: 'Failed' } }], notice })
  f.deliver.mockResolvedValue('interrupted')
  const runtime = f.runtime()
  runtime.start()
  await vi.waitFor(async () => { expect((await f.store.load(id))?.notice?.deliveredAt).toBeDefined() })
  await runtime.close()
  const saved = await f.store.load(id)
  expect(saved).toMatchObject({ recoveryExhausted: true, reviewRequired: true })
  expect(saved?.recoveryNotice?.id).not.toBe(notice.id)
  expect(f.deliver).toHaveBeenCalledTimes(2)
  expect(f.warn).toHaveBeenCalledWith(expect.stringContaining('episode delivery requires review'), undefined)
  expect(await f.store.listActive()).toEqual([])
})

it('restores a known interrupted continuation once per startup with a new durable readback notice', async () => {
  const f = await fixture()
  const notice = { ...createGenerationWatchNotice('Original completed task'), deliveredAt: 1 }
  await f.store.create({ ...f.run, packs: [{ ...f.packs[0]!, outcome: { status: 'failed', detail: 'Failed' } }],
    notice, recoveryNotice: createGenerationWatchNotice('First interrupted recovery'), reviewRequired: true, recoveryExhausted: true })
  f.deliver.mockResolvedValueOnce('pending').mockResolvedValue('settled')
  const runtime = f.runtime()
  runtime.start()
  await vi.waitFor(async () => { expect((await f.store.load(id))?.restartNotices?.at(-1)?.deliveredAt).toBeDefined() })
  await runtime.close()
  const saved = await f.store.load(id)
  expect(saved?.reviewRequired).toBeUndefined()
  expect(saved?.notice).toEqual(notice)
  expect(saved?.restartNotices).toHaveLength(1)
  expect(f.deliver.mock.calls.map(call => call[1].id)).toEqual([saved?.restartNotices?.[0]?.id, saved?.restartNotices?.[0]?.id])
  expect(f.fetch).not.toHaveBeenCalled()
})

it.each(['unknown', 'interrupted'] as const)('retains restart receipts and only retries an interrupted notice: %s', async (outcome) => {
  const f = await fixture()
  const notice = { ...createGenerationWatchNotice('Verified original'), deliveredAt: 1 }
  const previous = { ...createGenerationWatchNotice('Earlier restart'), deliveredAt: 2 }
  await f.store.create({ ...f.run, packs: [{ ...f.packs[0]!, outcome: { status: 'failed', detail: 'Confirmed failure' } }],
    notice, recoveryNotice: createGenerationWatchNotice('Initial recovery'), reviewRequired: true, recoveryExhausted: true,
    restartNotices: [previous] })
  f.deliver.mockResolvedValue(outcome)
  const runtime = f.runtime()
  runtime.start()
  await vi.waitFor(async () => { expect((await f.store.load(id))?.restartNotices?.[1]?.deliveredAt).toBeDefined() }, { timeout: 5000 })
  await runtime.close()
  const saved = await f.store.load(id)
  expect(saved?.restartNotices).toHaveLength(2)
  expect(saved?.reviewRequired).toBe(true)
  expect(saved?.recoveryExhausted).toBe(outcome === 'interrupted' ? true : undefined)
  expect(saved?.restartNotices?.[0]).toEqual(previous)
  expect(f.deliver).toHaveBeenCalledOnce()
  if (!saved) throw new Error('Missing durable checkpoint')
  await expect(f.store.put({ ...saved, restartNotices: [{ ...previous, text: 'Altered receipt' }] }))
    .rejects.toThrow('Generation restart notice identity or delivery receipt changed')
  expect(f.fetch).not.toHaveBeenCalled()
})

it('preserves verified packs while timing out an unresolved sibling', async () => {
  const f = await fixture()
  vi.mocked(reconcileRecordedVideo).mockResolvedValue(undefined)
  await f.store.create({ ...f.run, deadlineAt: 0, packs: [
    { ...f.packs[0]!, taskId: 42, outcome: { status: 'succeeded', detail: 'Verified', outputs: [
      { subtask_id: 52, video_url: 'https://cdn.invalid/original.mp4', first_result_id: null, parent_result_id: null, resolution: null },
    ] } },
    { key: secondKey, previewPath: join(f.root, 'unresolved.json') },
  ] })
  const runtime = f.runtime()
  runtime.start()
  await vi.waitFor(async () => { expect((await f.store.load(id))?.notice?.deliveredAt).toBeDefined() })
  await runtime.close()
  expect((await f.store.load(id))?.packs.map(pack => pack.outcome?.status)).toEqual(['succeeded', 'unverified'])
  expect(observeWatchTask).not.toHaveBeenCalled()
  expect(f.fetch).not.toHaveBeenCalled()
})

it('reconciles an already claimed task and records the original provider failure', async () => {
  const f = await fixture()
  vi.mocked(reconcileRecordedVideo).mockResolvedValue({ status: 'submitted', task_id: '42',
    replayed: true, outcome: 'accepted', response_sha256: null, result_urls: [], next: 'Observe original',
    budget: { status: 'not_rechecked', reason: '', project_accounting: null,
      this_submission: { reservation: { status: 'unavailable' }, provider_billing: 'not_observed' } },
    idempotency_key: key, preview_path: f.packs[0]!.previewPath })
  vi.mocked(observeWatchTask).mockResolvedValue({ status: 'failed', detail: 'Original provider task failed' })
  await f.store.create(f.run)
  const runtime = f.runtime()
  runtime.start()
  await vi.waitFor(async () => { expect((await f.store.load(id))?.notice?.deliveredAt).toBeDefined() })
  await runtime.close()
  expect((await f.store.load(id))?.packs[0]).toMatchObject({ taskId: 42,
    outcome: { status: 'failed', detail: 'Original provider task failed' } })
  expect(f.fetch).not.toHaveBeenCalled()
})

it('reports an unexpected task-observation error and keeps its original task identity pending', async () => {
  const f = await fixture()
  const error = new Error('Unexpected task decoder failure')
  vi.mocked(observeWatchTask).mockRejectedValue(error)
  await f.store.create({ ...f.run, packs: [{ ...f.packs[0]!, taskId: 42 }] })
  const runtime = f.runtime()
  runtime.start()
  await vi.waitFor(() => { expect(f.warn).toHaveBeenCalled() })
  await runtime.close()
  expect(f.warn).toHaveBeenCalledWith(`Generation watch ${id} could not verify a provider read`, error)
  expect((await f.store.load(id))?.packs[0]).toMatchObject({ taskId: 42 })
  expect((await f.store.load(id))?.notice).toBeUndefined()
  expect(f.deliver).not.toHaveBeenCalled()
})

it('stops after the current provider read is aborted without querying another pack', async () => {
  const f = await fixture()
  let entered!: () => void
  let release!: () => void
  const reading = new Promise<void>((resolve) => { entered = resolve })
  const held = new Promise<void>((resolve) => { release = resolve })
  releases.push(release)
  vi.mocked(observeWatchTask).mockImplementationOnce(async (_client, _args, signal) => {
    entered()
    await held
    signal.throwIfAborted()
    return undefined
  })
  await f.store.create({ ...f.run, packs: [{ ...f.packs[0]!, taskId: 42 },
    { key: secondKey, previewPath: join(f.root, 'other.preview.json'), taskId: 43 }] })
  const runtime = f.runtime()
  runtime.start()
  await reading
  const closing = runtime.close()
  release()
  await closing
  expect(observeWatchTask).toHaveBeenCalledOnce()
  expect(vi.mocked(observeWatchTask).mock.calls[0]?.[1].task_id).toBe(42)
  expect(f.warn).not.toHaveBeenCalled()
  expect(f.deliver).not.toHaveBeenCalled()
  expect((await f.store.load(id))?.packs.map(pack => pack.taskId)).toEqual([42, 43])
})

it('does not rewrite an unchanged pending checkpoint when the wall clock moves backward', async () => {
  const f = await fixture()
  const original = { ...f.run, deadlineAt: 2000, nextPollAt: 1000 }
  await f.store.create(original)
  vi.mocked(reconcileRecordedVideo).mockResolvedValue(undefined)
  const writes = vi.spyOn(f.store, 'put')
  vi.spyOn(Date, 'now').mockReturnValue(990).mockReturnValueOnce(1000).mockReturnValueOnce(1000)
  let finished!: () => void
  const polled = new Promise<void>((resolve) => { finished = resolve })
  const runtime = f.runtime({ withoutInitiator: async (action) => { await action(); finished() } })
  runtime.start()
  await polled
  await runtime.close()
  expect(reconcileRecordedVideo).toHaveBeenCalledOnce()
  expect(writes).not.toHaveBeenCalled()
  expect(await f.store.load(id)).toEqual(original)
  expect(f.deliver).not.toHaveBeenCalled()
})

it('keeps an unknown continuation for review without scheduling another message', async () => {
  const f = await fixture()
  const notice = createGenerationWatchNotice('Original result')
  await f.store.create({ ...f.run, packs: [{ ...f.packs[0]!, outcome: { status: 'failed', detail: 'Task failed' } }], notice })
  f.deliver.mockResolvedValue('unknown')
  const runtime = f.runtime()
  runtime.start()
  await vi.waitFor(async () => { expect((await f.store.load(id))?.reviewRequired).toBe(true) })
  await runtime.close()
  const saved = await f.store.load(id)
  expect(saved?.notice).toEqual(notice)
  expect(saved?.recoveryNotice).toBeUndefined()
  expect(saved?.notice?.deliveredAt).toBeUndefined()
  expect(f.deliver).toHaveBeenCalledOnce()
  expect(f.fetch).not.toHaveBeenCalled()
})

it('rejects an ownership index whose active key mapping was removed', async () => {
  const f = await fixture()
  await f.store.create(f.run)
  const path = join(f.root, 'watches', 'ownership.v2.json')
  const index = JSON.parse(await readFile(path, 'utf8')) as { keys: Record<string, object> }
  index.keys = {}
  await writeFile(path, JSON.stringify(index))
  await expect(f.runtime().enroll(owner, f.packs)).rejects.toThrow('ownership is ambiguous')
  expect(f.fetch).not.toHaveBeenCalled()
})

it.each(['before-fence', 'after-fence'] as const)('does not deliver a terminal notice during an active dispatch %s', async (phase) => {
  const f = await fixture()
  const origin = f.runtime({ watchTimeoutMs: 20 }), observer = f.runtime({ watchTimeoutMs: 20 })
  const enrollment = await origin.enroll(owner, f.packs)
  const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  const competing = Promise.withResolvers<undefined>()
  releases.push(() => { release.resolve(undefined) })
  const originalLease = f.store.withRecoveryLease.bind(f.store)
  let acquisitions = 0
  vi.spyOn(f.store, 'withRecoveryLease').mockImplementation(async (...args) => {
    acquisitions += 1
    if (acquisitions > 1) competing.resolve(undefined)
    return await originalLease(...args)
  })
  const pending = origin.executeDispatch(enrollment.id, async (beforeSend) => {
    if (phase === 'after-fence') await beforeSend(key)
    entered.resolve(undefined)
    await release.promise
    if (phase === 'before-fence') await beforeSend(key)
    return { status: 'unverified' }
  })
  await entered.promise
  observer.start()
  await competing.promise
  expect(f.deliver).not.toHaveBeenCalled()
  release.resolve(undefined)
  await pending
  await observer.close()
  expect(await f.store.hasNoSend(enrollment.id)).toBe(false)
  expect(f.fetch).not.toHaveBeenCalled()
})

it('leaves an enrolled invocation pending before its dispatch wrapper starts', async () => {
  const f = await fixture(), origin = f.runtime({ watchTimeoutMs: 1 }), observer = f.runtime()
  const enrollment = await origin.enroll(owner, f.packs)
  const mayObserve = vi.spyOn(f.store, 'mayObserve')
  observer.start()
  await vi.waitFor(() => { expect(mayObserve).toHaveBeenCalledWith(enrollment.id) })
  await observer.close()
  expect(f.deliver).not.toHaveBeenCalled()
  expect((await f.store.load(enrollment.id))?.notice).toBeUndefined()
})

it('releases local dispatch ownership when its recovery lease cannot be acquired', async () => {
  const f = await fixture(), runtime = f.runtime()
  await runtime.enroll(owner, f.packs)
  const error = new Error('lease unavailable')
  vi.spyOn(f.store, 'withRecoveryLease').mockRejectedValueOnce(error)
  vi.spyOn(f.store, 'listActive').mockResolvedValue([])
  const dispatch = vi.fn(async () => ({ status: 'unverified' }))
  await expect(runtime.executeDispatch(id, dispatch)).rejects.toBe(error)
  expect(dispatch).not.toHaveBeenCalled()
  await expect(runtime.enroll(owner, f.packs)).rejects.toThrow('unsettled checkpoint')
  expect(await f.store.hasNoSend(id)).toBe(false)
})

it('releases local dispatch ownership when saving the completion fence fails', async () => {
  const f = await fixture(), runtime = f.runtime()
  await runtime.enroll(owner, f.packs)
  vi.spyOn(f.store, 'listActive').mockResolvedValue([])
  vi.spyOn(f.store, 'finishInitialDispatch').mockRejectedValueOnce(new Error('completion write failed'))
  await expect(runtime.executeDispatch(id, async () => ({ status: 'unverified' }))).rejects.toThrow('completion write failed')
  const original = await f.store.load(id)
  await expect(runtime.enroll(owner, f.packs)).resolves.toMatchObject({ initial: true })
  expect(await f.store.load(id)).toEqual(original)
  expect(f.fetch).not.toHaveBeenCalled()
})

it('corrects a proven unpaid invocation even when its failed tool body cannot deliver a notice', async () => {
  const f = await fixture(), first = f.runtime({ deliver: async () => 'needs-review' })
  await first.enroll(owner, f.packs)
  await expect(first.executeDispatch(id, async () => { throw new Error('Preflight failed before a tool receipt') }))
    .rejects.toThrow('Preflight failed')
  await first.close()
  const original = await f.store.load(id)
  expect(original?.notice?.deliveredAt).toBeUndefined()
  const second = f.runtime()
  const retry = await second.enroll(owner, f.packs)
  expect(retry).toMatchObject({ initial: true })
  expect(retry.id).not.toBe(id)
  expect(await f.store.load(id)).toEqual(original)
  expect(await f.store.isRetired(id)).toBe(true)
  expect(await f.store.mayObserve(id)).toBe(false)
  expect(f.fetch).not.toHaveBeenCalled()
})

it('retains the preflight failure when its no-send checkpoint also fails', async () => {
  const f = await fixture(), runtime = f.runtime()
  await runtime.enroll(owner, f.packs)
  vi.spyOn(f.store, 'listActive').mockResolvedValue([])
  const preflight = new Error('original preflight failure'), checkpoint = new Error('no-send write failed')
  vi.spyOn(f.store, 'recordNoSend').mockRejectedValueOnce(checkpoint)
  let failure: unknown
  try { await runtime.executeDispatch(id, async () => { throw preflight }) }
  catch (error) { failure = error }
  expect(failure).toBeInstanceOf(AggregateError)
  expect((failure as AggregateError).errors).toEqual([preflight, checkpoint])
  await expect(runtime.enroll(owner, f.packs)).rejects.toThrow('unsettled checkpoint')
  expect(await f.store.hasNoSend(id)).toBe(false)
})
