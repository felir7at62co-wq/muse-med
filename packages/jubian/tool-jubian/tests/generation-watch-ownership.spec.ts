import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { SessionId } from '@deepseek-ai/dsh-session'
import { expect, it, vi } from 'vitest'
import { GenerationWatchRuntime } from '../src/generation-watch.ts'
import { createGenerationWatchNotice, deliverGenerationWatchNotice } from '../src/generation-watch-delivery.ts'
import { GenerationWatchOwnershipConflict, GenerationWatchStore, type GenerationWatchVerifiedOwner, type GenerationWatchRun } from '../src/generation-watch-store.ts'

vi.mock('../src/native.ts', () => ({ reconcileRecordedVideo: vi.fn() }))
vi.mock('../src/watch.ts', () => ({ observeWatchTask: vi.fn() }))

function run(root: string, id: string, session: string, keys: string[]): GenerationWatchRun {
  return { id: id.repeat(64), sessionId: SessionId(session), createdAt: 0, deadlineAt: 1,
    packs: keys.map(key => ({ key: key.repeat(64), previewPath: join(root, `${key}.json`) })) }
}

async function sealUnsent(store: GenerationWatchStore, original: GenerationWatchRun): Promise<void> {
  await store.recordNoSend(original.id)
  await store.put({ ...original, packs: original.packs.map(pack => ({ ...pack, outcome: {
    status: 'unverified', detail: 'Preflight finished before any paid video request was sent',
  } })) })
  await store.finishInitialDispatch(original.id)
}

it('retains each receipt and sibling owner through restarted and concurrent retries of smaller batches', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-watch-split-'))
  try {
    const store = new GenerationWatchStore(root), restarted = new GenerationWatchStore(root)
    const original = run(root, 'a', 'production', ['1', '2', '3'])
    const pair = run(root, 'b', 'production', ['1', '2']), last = run(root, 'c', 'production', ['3'])
    const first = run(root, 'd', 'production', ['1'])
    expect(await store.findUnsentOwner(pair)).toBeUndefined()
    await store.claimAndCreate(original)
    await sealUnsent(store, original)
    expect(await store.findUnsentOwner({ ...pair, packs: [] })).toBeUndefined()
    const receipt = await readFile(join(root, original.id + '.json'))
    expect(await store.findUnsentOwner(pair)).toEqual({ id: original.id, ownedKeys: original.packs.map(pack => pack.key) })
    const results = await Promise.all([store, restarted].map(instance => instance.retryUnsent(original.id, pair)))
    expect(results.sort()).toEqual([false, true])
    expect(await restarted.isRetired(original.id)).toBe(true)
    expect(await restarted.mayObserve(original.id)).toBe(false)
    expect(await restarted.findUnsentOwner(pair)).toBeUndefined()
    await expect(restarted.retryUnsent(original.id, { ...original, id: 'e'.repeat(64) })).rejects.toThrow('ownership')
    await expect(restarted.markDispatchStarted(original.id, last.packs[0]!.key)).rejects.toThrow('ownership')
    await sealUnsent(restarted, pair)
    expect(await store.findUnsentOwner(first)).toEqual({ id: pair.id, ownedKeys: pair.packs.map(pack => pack.key) })
    expect(await store.retryUnsent(pair.id, first)).toBe(true)
    await store.markDispatchStarted(first.id, first.packs[0]!.key, 7391)
    expect(await restarted.findUnsentOwner(last)).toEqual({ id: original.id, ownedKeys: [last.packs[0]!.key] })
    expect(await restarted.retryUnsent(original.id, last)).toBe(true)
    expect(await restarted.unpricedVideoKeys(7391, [], async () => undefined)).toEqual([first.packs[0]!.key])
    expect(await readFile(join(root, original.id + '.json'))).toEqual(receipt)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it.each(['foreign-session', 'preview-path', 'review', 'group', 'task-id', 'unfinished', 'missing-checkpoint'] as const)(
  'refuses partial ownership transfer when the original evidence is %s', async (fault) => {
    const root = await mkdtemp(join(tmpdir(), 'muse-watch-split-denied-'))
    try {
      const store = new GenerationWatchStore(root), original = run(root, 'a', 'production', ['1', '2'])
      const subset = run(root, 'b', 'production', ['1'])
      if (fault === 'group') original.groupOrigin = { roomId: 'r', workerBotId: 'worker', requesterBotId: 'parent',
        requesterSessionId: 'requester', exchangeId: 'assignment' }
      if (fault === 'foreign-session') subset.sessionId = SessionId('someone-else')
      if (fault === 'preview-path') subset.packs[0]!.previewPath = join(root, 'copied-preview.json')
      if (fault === 'review') original.reviewRequired = true
      if (fault === 'task-id') original.packs[1]!.taskId = 41
      await store.claimAndCreate(original)
      if (fault === 'unfinished') await store.recordNoSend(original.id)
      else await sealUnsent(store, original)
      if (fault === 'missing-checkpoint') await rm(join(root, original.id + '.json'))
      expect(await store.findUnsentOwner(subset)).toBeUndefined()
      await expect(store.retryUnsent(original.id, subset)).rejects.toThrow('ownership')
      expect(await store.load(subset.id)).toBeUndefined()
    } finally { await rm(root, { recursive: true, force: true }) }
  })

it('retains one original Session and checkpoint for a key across store instances and different batches', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-watch-owner-'))
  try {
    const first = new GenerationWatchStore(root), second = new GenerationWatchStore(root)
    const original = run(root, 'a', 'original-session', ['b', 'c'])
    await first.claimOwnership(original)
    await first.create(original)
    await second.claimOwnership(original)
    await expect(second.claimOwnership(run(root, 'd', 'original-session', ['b']))).rejects.toBeInstanceOf(GenerationWatchOwnershipConflict)
    await expect(second.claimOwnership(run(root, 'e', 'other-session', ['b']))).rejects.toBeInstanceOf(GenerationWatchOwnershipConflict)
    expect(await second.load(original.id)).toEqual(original)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('refuses ambiguous historical or unreadable checkpoints rather than selecting a Session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-watch-history-'))
  try {
    const store = new GenerationWatchStore(root)
    const first = run(root, 'a', 'first-session', ['b'])
    await store.create(first)
    const conflicting = run(root, 'c', 'second-session', ['b'])
    await writeFile(join(root, `${conflicting.id}.json`), JSON.stringify(conflicting))
    await expect(store.claimOwnership(first)).rejects.toBeInstanceOf(GenerationWatchOwnershipConflict)
    await writeFile(join(root, `${'d'.repeat(64)}.json`), '{broken')
    await expect(store.claimOwnership(run(root, 'e', 'third-session', ['f']))).rejects.toThrow()
    expect(await store.load(first.id)).toEqual(first)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('keeps migrated v1 keys fenced across restart until their billing project is known', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-watch-zeroed-'))
  try {
    const original = run(root, 'a', 'original-session', ['b'])
    await new GenerationWatchStore(root).claimAndCreate(original)
    await rm(join(root, 'ownership.v2.json'))
    const store = new GenerationWatchStore(root)
    const signal = new AbortController().signal, key = original.packs[0]!.key
    const unattributed = async () => undefined
    expect(await store.fencedKeys([key, 'c'.repeat(64)], signal)).toEqual(new Set([key]))
    expect(await store.unpricedVideoKeys(2, [], unattributed)).toEqual([key])
    await expect(store.claimAndCreate(run(root, 'd', 'different-session', ['b']))).rejects.toBeInstanceOf(GenerationWatchOwnershipConflict)
    expect(await store.claimAndCreate(run(root, 'e', 'original-session', ['f']))).toBe(true)
    const restarted = new GenerationWatchStore(root)
    expect(await restarted.unpricedVideoKeys(2, [], unattributed)).toEqual([key])
    expect(await restarted.unpricedVideoKeys(2, [], async () => 1)).toEqual([])
    expect(await restarted.unpricedVideoKeys(1, [], unattributed)).toEqual([key])
    expect(await restarted.unpricedVideoKeys(1, [{ idempotency_key: key }], unattributed)).toEqual([])
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('keeps invalid or ambiguous ownership histories closed after detecting a zero-filled index', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-watch-zeroed-'))
  try {
    const store = new GenerationWatchStore(root)
    const original = run(root, 'a', 'original-session', ['b'])
    const fresh = run(root, 'c', 'next-session', ['d'])
    const path = join(root, 'ownership.v2.json')
    await writeFile(path, Buffer.alloc(32))
    await expect(store.claimAndCreate(fresh)).rejects.toThrow('缺少原提交检查点或付费流水')
    await writeFile(join(root, `${original.id}.json`), JSON.stringify(original))
    const conflicting = run(root, 'e', 'different-session', ['b'])
    await writeFile(join(root, `${conflicting.id}.json`), JSON.stringify(conflicting))
    await expect(store.claimAndCreate(fresh)).rejects.toBeInstanceOf(GenerationWatchOwnershipConflict)
    expect(await readFile(path)).toEqual(Buffer.alloc(32))
    await writeFile(path, Buffer.from([0, 10]))
    await expect(store.claimAndCreate(fresh)).rejects.toThrow('ownership.v2.json is not valid JSON')
    expect(await store.load(fresh.id)).toBeUndefined()
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('serializes competing owners and leaves the losing batch without partial claims', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-watch-claims-'))
  try {
    const first = new GenerationWatchStore(root), second = new GenerationWatchStore(root)
    const left = run(root, 'a', 'first-session', ['b', 'c'])
    const right = run(root, 'd', 'second-session', ['c', 'e'])
    const outcomes = await Promise.allSettled([first.claimOwnership(left), second.claimOwnership(right)])
    expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).toHaveLength(1)
    expect(outcomes.filter(outcome => outcome.status === 'rejected')).toHaveLength(1)
    const saved = JSON.parse(await readFile(join(root, 'ownership.v1.json'), 'utf8')) as {
      keys: Record<string, { runId: string; sessionId: string }>
    }
    const winner = outcomes[0]?.status === 'fulfilled' ? left : right
    expect(Object.keys(saved.keys).sort()).toEqual(winner.packs.map(pack => pack.key).sort())
    expect(Object.values(saved.keys).every(owner => owner.runId === winner.id && owner.sessionId === winner.sessionId)).toBe(true)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('does not recreate a missing checkpoint from an existing key claim', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-watch-orphan-'))
  try {
    const store = new GenerationWatchStore(root), original = run(root, 'a', 'original-session', ['b'])
    await store.claimOwnership(original)
    await expect(store.claimAndCreate(original)).rejects.toBeInstanceOf(GenerationWatchOwnershipConflict)
    expect(await store.load(original.id)).toBeUndefined()
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('drains an admitted enrollment before shutdown resolves', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-watch-shutdown-'))
  const store = new GenerationWatchStore(root)
  const originalClaim = store.claimAndCreate.bind(store)
  const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  vi.spyOn(store, 'claimAndCreate').mockImplementation(async (...args) => {
    entered.resolve(undefined)
    await release.promise
    return await originalClaim(...args)
  })
  const fetch = vi.fn(async () => { throw new Error('Shutdown must not call the provider') })
  const runtime = new GenerationWatchRuntime({ store,
    client: new JubianClient({ credential: async () => 'fixture', fetch }),
    ledger: new JubianLedger({ root: join(root, 'ledger') }),
    deliver: async () => { throw new Error('Shutdown must not deliver a notice') },
    warn: () => {}, watchTimeoutMs: 5000, watchPollIntervalMs: 20,
    withoutInitiator: async (operation) =>{  await operation() } })
  const pending = runtime.enroll(SessionId('original-session'), [{ key: 'a'.repeat(64), previewPath: join(root, 'preview.json') }])
    .catch((error: unknown) => error)
  try {
    await entered.promise
    let closed = false
    const closing = runtime.close().then(() => { closed = true })
    await new Promise<void>((resolve) => { setImmediate(resolve) })
    expect(closed).toBe(false)
    release.resolve(undefined)
    await Promise.all([closing, pending])
    expect(await store.listAll()).toEqual([])
    expect(fetch).not.toHaveBeenCalled()
  } finally {
    release.resolve(undefined)
    await Promise.allSettled([pending, runtime.close()])
    await rm(root, { recursive: true, force: true })
  }
})

it('drains a receipt already committing and rejects new work after shutdown', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-watch-receipt-shutdown-'))
  const store = new GenerationWatchStore(root), original = run(root, 'a', 'original-session', ['b'])
  const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  const originalPut = store.put.bind(store)
  vi.spyOn(store, 'put').mockImplementation(async (value) => {
    entered.resolve(undefined)
    await release.promise
    await originalPut(value)
  })
  const fetch = vi.fn(async () => { throw new Error('Shutdown must not call the provider') })
  const runtime = new GenerationWatchRuntime({ store,
    client: new JubianClient({ credential: async () => 'fixture', fetch }),
    ledger: new JubianLedger({ root: join(root, 'ledger') }),
    deliver: async () => { throw new Error('Shutdown must not deliver a notice') },
    warn: () => {}, watchTimeoutMs: 5000, watchPollIntervalMs: 20,
    withoutInitiator: async (operation) =>{  await operation() } })
  await store.create(original)
  const pending = runtime.finishDispatch(original.id, { status: 'submitted', task_id: 42 })
  try {
    await entered.promise
    let closed = false
    const closing = runtime.close().then(() => { closed = true })
    await new Promise<void>((resolve) => { setImmediate(resolve) })
    expect(closed).toBe(false)
    release.resolve(undefined)
    await Promise.all([closing, pending])
    expect((await store.load(original.id))?.packs[0]?.taskId).toBe(42)
    await expect(runtime.enroll(SessionId('original-session'), original.packs)).rejects.toBeDefined()
    expect(fetch).not.toHaveBeenCalled()
  } finally {
    release.resolve(undefined)
    await Promise.allSettled([pending, runtime.close()])
    await rm(root, { recursive: true, force: true })
  }
})

it('retains an unconfirmed notice without marking it delivered', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-watch-unconfirmed-notice-'))
  const store = new GenerationWatchStore(root), original = run(root, 'a', 'original-session', ['b'])
  const fetch = vi.fn(async () => { throw new Error('Recovery must not call the provider') })
  const deliver = vi.fn(async () => 'needs-review' as const)
  const runtime = new GenerationWatchRuntime({ store,
    client: new JubianClient({ credential: async () => 'fixture', fetch }),
    ledger: new JubianLedger({ root: join(root, 'ledger') }), deliver,
    warn: () => {}, watchTimeoutMs: 5000, watchPollIntervalMs: 20,
    withoutInitiator: async (operation) =>{  await operation() } })
  try {
    await store.create({ ...original, packs: original.packs.map(pack => ({ ...pack,
      outcome: { status: 'failed', detail: 'offline fixture' } })) })
    runtime.start()
    await vi.waitFor(async () => { expect((await store.load(original.id))?.reviewRequired).toBe(true) })
    await runtime.close()
    const retained = await store.load(original.id)
    expect(retained?.notice?.id).toBeDefined()
    expect(retained?.notice?.deliveredAt).toBeUndefined()
    expect(retained?.sessionId).toBe(original.sessionId)
    expect(deliver).toHaveBeenCalledOnce()
    expect(fetch).not.toHaveBeenCalled()
  } finally {
    await runtime.close()
    await rm(root, { recursive: true, force: true })
  }
})

it('retains an archived group without forwarding its notice or inventing another Session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-watch-archived-group-'))
  const store = new GenerationWatchStore(root), original = run(root, 'a', 'original-worker-session', ['b'])
  const groupOrigin = { roomId: 'room', workerBotId: 'worker', requesterBotId: 'requester',
    requesterSessionId: 'requester-session', exchangeId: 'original-exchange' }
  const fetch = vi.fn(async () => { throw new Error('Archived recovery must not call the provider') })
  const deliver = vi.fn(async () => 'settled' as const)
  const runtime = new GenerationWatchRuntime({ store,
    client: new JubianClient({ credential: async () => 'fixture', fetch }),
    ledger: new JubianLedger({ root: join(root, 'ledger') }), deliver,
    warn: () => {}, watchTimeoutMs: 5000, watchPollIntervalMs: 20,
    withoutInitiator: async (operation) =>{  await operation() } })
  try {
    await store.create({ ...original, groupOrigin })
    runtime.start()
    await vi.waitFor(async () => { expect((await store.load(original.id))?.reviewRequired).toBe(true) })
    await runtime.close()
    expect(await store.load(original.id)).toMatchObject({ sessionId: original.sessionId, groupOrigin, reviewRequired: true })
    expect(deliver).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
    expect(await store.listActive()).toEqual([])
  } finally {
    await runtime.close()
    await rm(root, { recursive: true, force: true })
  }
})

it('requires trusted project and Session attestation before returning a unique submitter', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-watch-resolve-'))
  try {
    const store = new GenerationWatchStore(root), original = run(root, 'a', 'session', ['b'])
    const pack = original.packs[0]!
    const attest = vi.fn(async (owner: GenerationWatchVerifiedOwner, projectDir: string) =>
      owner.sessionId === original.sessionId && projectDir === root)
    expect(await store.resolveVerifiedOwner(pack.key, pack.previewPath, root, attest)).toBeUndefined()
    await store.claimOwnership(original)
    expect(await store.resolveVerifiedOwner(pack.key, pack.previewPath, root, attest)).toBeUndefined()
    await store.create(original)
    expect(await store.resolveVerifiedOwner(pack.key, join(root, 'wrong.json'), root, attest)).toBeUndefined()
    expect(await store.resolveVerifiedOwner(pack.key, pack.previewPath, join(root, 'other'), attest)).toBeUndefined()
    expect(await store.resolveVerifiedOwner(pack.key, pack.previewPath, root, attest)).toEqual({
      runId: original.id, sessionId: original.sessionId, key: pack.key, previewPath: pack.previewPath,
    })
    const conflicting = run(root, 'c', 'another-session', ['b'])
    await writeFile(join(root, `${conflicting.id}.json`), JSON.stringify(conflicting))
    expect(await store.resolveVerifiedOwner(pack.key, pack.previewPath, root, attest)).toBeUndefined()
  } finally { await rm(root, { recursive: true, force: true }) }
})

it.each(['preview', 'project'] as const)('rejects a relative %s path before reading ownership or invoking the Host attestor', async (relative) => {
  const root = await mkdtemp(join(tmpdir(), 'muse-watch-relative-owner-'))
  try {
    const store = new GenerationWatchStore(root), original = run(root, 'a', 'session', ['b'])
    await store.claimAndCreate(original)
    const pack = original.packs[0]!, attest = vi.fn(async () => true)
    const paths = [join(root, original.id + '.json'), join(root, 'ownership.v1.json'), join(root, 'ownership.v2.json')]
    const before = await Promise.all(paths.map(path => readFile(path)))
    await expect(store.resolveVerifiedOwner(pack.key, relative === 'preview' ? 'preview.json' : pack.previewPath,
      relative === 'project' ? 'project' : root, attest)).rejects.toThrow('Expected absolute project and preview paths')
    expect(attest).not.toHaveBeenCalled()
    expect(await Promise.all(paths.map(path => readFile(path)))).toEqual(before)
    expect(await store.resolveVerifiedOwner(pack.key, pack.previewPath, root, attest)).toEqual({
      runId: original.id, sessionId: original.sessionId, key: pack.key, previewPath: pack.previewPath,
    })
    expect(attest).toHaveBeenCalledOnce()
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('does not hold the ownership lock while attesting and rejects state changed during attestation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-watch-attestation-race-'))
  try {
    const store = new GenerationWatchStore(root), original = run(root, 'a', 'session', ['b'])
    const pack = original.packs[0]!
    await store.claimOwnership(original)
    await store.create(original)
    const result = await store.resolveVerifiedOwner(pack.key, pack.previewPath, root, async () => {
      await store.claimOwnership(original)
      await store.put({ ...original, reviewRequired: true })
      return true
    })
    expect(result).toBeUndefined()
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('refuses archived group origins without invoking the attestor', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-watch-group-resolve-'))
  try {
    const store = new GenerationWatchStore(root), original = run(root, 'a', 'session', ['b'])
    const groupOrigin = { roomId: 'room', workerBotId: 'worker', requesterBotId: 'requester',
      requesterSessionId: 'requester-session', exchangeId: 'exchange' }
    const group = { ...original, groupOrigin }, pack = original.packs[0]!
    await store.claimOwnership(group)
    await store.create(group)
    const attest = vi.fn(async () => true)
    expect(await store.resolveVerifiedOwner(pack.key, pack.previewPath, root, attest)).toBeUndefined()
    expect(attest).not.toHaveBeenCalled()
  } finally { await rm(root, { recursive: true, force: true }) }
})


it('never resolves or resumes a Session without affirmative Host ownership evidence', async () => {
  const ctx = new Context()
  const get = vi.spyOn(ctx, 'get')
  const notice = createGenerationWatchNotice('fixture')
  try {
    expect(await deliverGenerationWatchNotice(ctx, SessionId('legacy'), notice)).toBe('pending')
    expect(await deliverGenerationWatchNotice(ctx, SessionId('legacy'), notice, undefined, undefined, undefined, async () => false)).toBe('needs-review')
    expect(get).not.toHaveBeenCalled()
    await expect(deliverGenerationWatchNotice(ctx, SessionId('verified'), notice, undefined, undefined, undefined,
      async () => true)).rejects.toThrow('requires the Host session controller')
  } finally { await ctx.fiber.dispose() }
})

it('public lifecycle: refuses another Session enrollment of an existing active key without changing its receipt', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-watch-public-session-'))
  const store = new GenerationWatchStore(root), original = run(root, 'a', 'original-session', ['b'])
  const fetch = vi.fn(async () => { throw new Error('Refused enrollment must not call the provider') })
  const deliver = vi.fn(async () => { throw new Error('Refused enrollment must not deliver a notice') })
  const runtime = new GenerationWatchRuntime({ store,
    client: new JubianClient({ credential: async () => 'fixture', fetch }),
    ledger: new JubianLedger({ root: join(root, 'ledger') }), deliver, warn: () => {},
    watchTimeoutMs: 5000, watchPollIntervalMs: 20,
    withoutInitiator: async (operation) => { await operation() } })
  try {
    await store.create(original)
    const paths = [join(root, original.id + '.json'), join(root, 'ownership.v1.json'), join(root, 'ownership.v2.json')]
    const before = await Promise.all(paths.map(path => readFile(path)))
    await expect(runtime.enroll(SessionId('other-session'), original.packs))
      .rejects.toBeInstanceOf(GenerationWatchOwnershipConflict)
    expect(await Promise.all(paths.map(path => readFile(path)))).toEqual(before)
    expect(await store.listAll()).toEqual([original])
    expect(fetch).not.toHaveBeenCalled()
    expect(deliver).not.toHaveBeenCalled()
  } finally {
    await runtime.close()
    await rm(root, { recursive: true, force: true })
  }
})

it.each(['missing', 'not-unsent', 'transport-started'] as const)(
  'public lifecycle: refuses an explicit retry with a %s predecessor without publishing a successor', async (state) => {
    const root = await mkdtemp(join(tmpdir(), 'muse-watch-public-retry-'))
    try {
      const store = new GenerationWatchStore(root), original = run(root, 'a', 'session', ['b'])
      await store.create(original)
      if (state === 'transport-started') await store.markDispatchStarted(original.id, original.packs[0]!.key)
      const paths = [join(root, original.id + '.json'), join(root, 'ownership.v1.json'), join(root, 'ownership.v2.json')]
      const before = await Promise.all(paths.map(path => readFile(path)))
      const successor = { ...original, id: 'c'.repeat(64) }
      await expect(store.retryUnsent(state === 'missing' ? 'd'.repeat(64) : original.id, successor))
        .rejects.toBeInstanceOf(GenerationWatchOwnershipConflict)
      expect(await Promise.all(paths.map(path => readFile(path)))).toEqual(before)
      expect(await store.load(successor.id)).toBeUndefined()
      expect(await store.listAll()).toEqual([original])
      expect(await store.hasNoSend(original.id)).toBe(false)
      expect(await store.isRetired(original.id)).toBe(false)
    } finally { await rm(root, { recursive: true, force: true }) }
  })

it('public lifecycle: propagates the original Host attestor error without changing the submitting identity', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-watch-public-attestor-'))
  try {
    const store = new GenerationWatchStore(root), original = run(root, 'a', 'session', ['b'])
    await store.create(original)
    const pack = original.packs[0]!, failure = new Error('Host evidence verification unavailable')
    const paths = [join(root, original.id + '.json'), join(root, 'ownership.v1.json'), join(root, 'ownership.v2.json')]
    const before = await Promise.all(paths.map(path => readFile(path)))
    const attest = vi.fn(async () => { throw failure })
    await expect(store.resolveVerifiedOwner(pack.key, pack.previewPath, root, attest)).rejects.toBe(failure)
    expect(attest).toHaveBeenCalledExactlyOnceWith({
      runId: original.id, sessionId: original.sessionId, key: pack.key, previewPath: pack.previewPath,
    }, root)
    expect(await Promise.all(paths.map(path => readFile(path)))).toEqual(before)
    expect(await store.load(original.id)).toEqual(original)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('retains a checkpoint for review when another Host moves its keys between observation and ownership', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-watch-ownership-race-'))
  const store = new GenerationWatchStore(root), other = new GenerationWatchStore(root)
  const original = run(root, 'a', 'original-session', ['b'])
  const successor = { ...original, id: 'd'.repeat(64) }
  const fetch = vi.fn(async () => { throw new Error('Ambiguous ownership must not call the provider') })
  const deliver = vi.fn(async () => 'settled' as const)
  const warn = vi.fn()
  const runtime = new GenerationWatchRuntime({ store,
    client: new JubianClient({ credential: async () => 'fixture', fetch }),
    ledger: new JubianLedger({ root: join(root, 'ledger') }), deliver, warn,
    watchTimeoutMs: 5000, watchPollIntervalMs: 20,
    withoutInitiator: async (operation) => { await operation() } })
  // oxlint-disable-next-line typescript/unbound-method -- The race calls the real method with its Store receiver.
  const observed = GenerationWatchStore.prototype.mayObserve
  let raced = false
  // mayObserve and claimOwnership take the ownership lock separately, so a second Host on the
  // same watch root can record the completed preflight and hand the keys to its corrected
  // successor in that window. This reproduces the real interleaving deterministically.
  const spy = vi.spyOn(GenerationWatchStore.prototype, 'mayObserve').mockImplementation(async function (this: GenerationWatchStore, id: string) {
    const value = await observed.call(this, id)
    if (raced || !value) return value
    raced = true
    await other.recordNoSend(original.id)
    await other.retryUnsent(original.id, successor)
    return value
  })
  try {
    await store.create(original)
    runtime.start()
    await vi.waitFor(async () => { expect((await store.load(original.id))?.reviewRequired).toBe(true) })
    await runtime.close()
    expect(raced).toBe(true)
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/ambiguous ownership/u), expect.any(GenerationWatchOwnershipConflict))
    expect(deliver).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
    expect(await store.load(successor.id)).toMatchObject({ packs: original.packs.map(({ key, previewPath }) => ({ key, previewPath })) })
  } finally {
    spy.mockRestore()
    await runtime.close()
    await rm(root, { recursive: true, force: true })
  }
}, 20_000)
