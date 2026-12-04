/** Private Host records for observing a submitted batch across process restarts. */
import { createHash } from 'node:crypto'
import { mkdir, open, readFile, readdir } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { SessionId } from '@deepseek-ai/dsh-session'
import { z } from 'zod'
import { generationSessionBindingSchema } from './generation-binding.ts'

const runId = z.string().regex(/^[a-f0-9]{64}$/u)
const instant = z.number().int().nonnegative()
const positiveId = z.number().int().positive()
const outputSchema = z.object({
  subtask_id: positiveId,
  video_url: z.string().min(1),
  first_result_id: positiveId.nullable(),
  parent_result_id: positiveId.nullable(),
  resolution: z.string().nullable(),
}).strict()

const outcomeSchema = z.object({
  status: z.enum(['succeeded', 'failed', 'unverified']),
  detail: z.string(),
  outputs: z.array(outputSchema).min(1).optional(),
}).strict().refine(value => (value.status === 'succeeded') === (value.outputs !== undefined),
  'Only a verified successful operation has output records')

const packSchema = z.object({
  previewPath: z.string().refine(value => isAbsolute(value)),
  key: runId,
  storyboardId: positiveId.optional(),
  taskId: positiveId.optional(),
  outcome: outcomeSchema.optional(),
}).strict().refine(value => value.outcome?.status !== 'succeeded' || value.taskId !== undefined,
  'A successful operation requires its provider task identity')

const noticeSchema = z.object({ id: z.uuid(), text: z.string().min(1), deliveredAt: instant.optional() }).strict()

/** Room assignment captured by Muse Bot before submitting generation. */
export const generationWatchGroupOrigin = z.object({
  roomId: z.string().min(1),
  workerBotId: z.string().min(1),
  requesterBotId: z.string().min(1),
  requesterSessionId: z.string().min(1),
  exchangeId: z.string().min(1),
}).strict().refine(origin => origin.workerBotId !== origin.requesterBotId, 'A room assignment requires two members')

const runSchema = z.object({
  id: runId,
  sessionId: z.string().min(1).transform(SessionId),
  groupOrigin: generationWatchGroupOrigin.optional(),
  dispatchOnly: z.literal(true).optional(),
  binding: generationSessionBindingSchema.optional(),
  createdAt: instant,
  deadlineAt: instant,
  nextPollAt: instant.optional(),
  packs: z.array(packSchema).min(1),
  notice: noticeSchema.optional(),
  recoveryNotice: noticeSchema.optional(),
  recoveryExhausted: z.literal(true).optional(),
  restartNotices: z.array(noticeSchema).optional(),
  reviewRequired: z.literal(true).optional(),
}).strict().refine(value => value.deadlineAt >= value.createdAt, 'The deadline precedes the run')
  .refine(value => value.binding === undefined || value.binding.sessionId === value.sessionId, 'Binding belongs to another Session')
  .refine(value => new Set(value.packs.map(pack => pack.key)).size === value.packs.length,
    'The run contains duplicate preview keys')
  .refine(value => value.notice === undefined || value.packs.every(pack => pack.outcome !== undefined),
    'A terminal notice requires a recorded outcome for every pack')
  .refine(value => value.recoveryNotice === undefined || (value.notice !== undefined && value.recoveryNotice.id !== value.notice.id),
    'Recovery requires an original notice and a distinct message identity')
  .refine((value) => {
    const restarts = value.restartNotices ?? []
    const ids = [value.notice?.id, value.recoveryNotice?.id, ...restarts.map(notice => notice.id)].filter(Boolean)
    return new Set(ids).size === ids.length && (!restarts.length || value.recoveryNotice !== undefined)
      && restarts.slice(0, -1).every(notice => notice.deliveredAt !== undefined)
  }, 'Restart continuations must have distinct identities and may only follow a settled predecessor')

const ownerSchema = z.object({ runId, sessionId: z.string().min(1), previewPath: z.string().refine(isAbsolute) }).strict()
const ownershipSchema = z.object({ version: z.literal(1), keys: z.record(runId, ownerSchema) }).strict()
const indexedRunSchema = z.object({
  sessionId: z.string().min(1),
  packs: z.array(z.object({ key: runId, previewPath: z.string().refine(isAbsolute) }).strict()).min(1),
  binding: generationSessionBindingSchema.optional(),
  startedKeys: z.array(runId),
  paidProjects: z.record(runId, positiveId).optional(),
  dispatchOnly: z.literal(true).optional(),
  noSend: z.boolean(),
  dispatchFinished: z.boolean(),
  successor: runId.optional(),
  successorsByKey: z.record(runId, runId).optional(),
  recovered: z.literal(true).optional(),
}).strict()
const ownershipV2Schema = z.object({ version: z.literal(2), keys: z.record(runId, ownerSchema),
  runs: z.record(runId, indexedRunSchema) }).strict()
// observationOnly is an in-memory view of surviving checkpoints; it must never be published as a complete index.
type OwnershipIndex = z.infer<typeof ownershipV2Schema> & { observationOnly?: true }
interface PaidEvidence {
  idempotency_key: string
  method?: string
  script_id?: number | null
  video_preview_path?: string
  outcome?: string | null
}

function parseIndexJson(bytes: Buffer, name: string): unknown {
  try { return JSON.parse(bytes.toString('utf8')) }
  catch { throw new SyntaxError(`Generation watch index ${name} is not valid JSON; retain it for review`) }
}

async function readIndexFile<T>(root: string, name: string, schema: z.ZodType<T>): Promise<T | 'zero-filled' | undefined> {
  let bytes: Buffer
  try { bytes = await readFile(join(root, name)) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  if (bytes.length > 0 && bytes.every(byte => byte === 0)) return 'zero-filled'
  return schema.parse(parseIndexJson(bytes, name))
}

async function durableWrite(path: string, content: string | Uint8Array): Promise<void> {
  await writeFileAtomic(path, content, { mode: 0o600, dirMode: 0o700 })
  const file = await open(path, 'r+')
  try { await file.sync() } finally { await file.close() }
}

function encoded(value: unknown): string { return JSON.stringify(value) + '\n' }

function indexedRun(run: GenerationWatchRun, dispatchFinished = false): z.infer<typeof indexedRunSchema> {
  return { sessionId: run.sessionId, packs: run.packs.map(({ key, previewPath }) => ({ key, previewPath })),
    ...(run.dispatchOnly ? { dispatchOnly: true } : {}),
    ...(run.binding === undefined ? {} : { binding: run.binding }),
    startedKeys: [], noSend: false, dispatchFinished }
}

function sameIndexedInputs(indexed: z.infer<typeof indexedRunSchema>, run: GenerationWatchRun): boolean {
  return indexed.packs.length === run.packs.length && containsSelection(indexed, run)
}

type IndexedRun = OwnershipIndex['runs'][string]

function hasSuccessor(entry: IndexedRun): boolean {
  return entry.successor !== undefined || entry.successorsByKey !== undefined
}

function containsSelection(parent: IndexedRun, child: Pick<IndexedRun, 'sessionId' | 'binding' | 'dispatchOnly' | 'packs'>): boolean {
  return parent.sessionId === child.sessionId && parent.dispatchOnly === child.dispatchOnly
    && JSON.stringify(parent.binding) === JSON.stringify(child.binding)
    && child.packs.every(pack => parent.packs.some(prior => prior.key === pack.key && prior.previewPath === pack.previewPath))
}

function validateSuccessors(entry: IndexedRun, runs: OwnershipIndex['runs']): void {
  const split = entry.successorsByKey
  if (split === undefined) {
    if (entry.successor === undefined) return
    const child = runs[entry.successor]
    if (!entry.noSend || child === undefined || child.packs.length !== entry.packs.length || !containsSelection(entry, child)) {
      throw new GenerationWatchOwnershipConflict()
    }
    return
  }
  const transfers = Object.entries(split)
  if (!entry.noSend || !entry.dispatchFinished || entry.successor !== undefined || !transfers.length) {
    throw new GenerationWatchOwnershipConflict()
  }
  const subsets = new Map<string, Set<string>>()
  for (const [key, id] of transfers) {
    const keys = subsets.get(id) ?? new Set<string>()
    keys.add(key)
    subsets.set(id, keys)
  }
  for (const [id, keys] of subsets) {
    const child = runs[id]
    if (child === undefined || child.packs.length >= entry.packs.length || child.packs.length !== keys.size
      || !child.packs.every(pack => keys.has(pack.key)) || !containsSelection(entry, child)) {
      throw new GenerationWatchOwnershipConflict()
    }
  }
}

/** Conflicting historical identities cannot be assigned to an automatic continuation. */
export class GenerationWatchOwnershipConflict extends Error {
  constructor(detail?: string) { super('Generation watch ownership is ambiguous; retain the original records for review'
    + (detail === undefined ? '' : ': ' + detail)) }
}

function requireCompleteHistory(index: OwnershipIndex): void {
  if (index.observationOnly) throw new GenerationWatchOwnershipConflict('both ownership indexes are missing; retain the checkpoints and reconcile the original records')
}

/** Media evidence returned by the verified provider operation. */
export type GenerationWatchOutput = z.infer<typeof outputSchema>
/** One terminal observation, independent of episode quality or delivery. */
export type GenerationWatchOutcome = z.infer<typeof outcomeSchema>
/** One frozen preview identity and its provider observation. */
export type GenerationWatchPack = z.infer<typeof packSchema>
/** Stable outbox entry whose receipt acknowledges only the Session inbox. */
export type GenerationWatchNotice = z.infer<typeof noticeSchema>
/** The original group assignment, validated again by its owner at continuation. */
export type GenerationWatchGroupOrigin = z.infer<typeof generationWatchGroupOrigin>
/** Host-owned run and checkpoint for the original submitting Session. */
export type GenerationWatchRun = z.infer<typeof runSchema>

function sameInputs(previous: GenerationWatchRun, next: GenerationWatchRun): boolean {
  return previous.sessionId === next.sessionId && previous.dispatchOnly === next.dispatchOnly && previous.packs.length === next.packs.length
    && JSON.stringify(previous.binding) === JSON.stringify(next.binding)
    && previous.packs.every(pack => next.packs.some(candidate => candidate.key === pack.key
      && candidate.previewPath === pack.previewPath))
}


/** Original submitting identity returned only after Host attestation. */
export interface GenerationWatchVerifiedOwner {
  runId: string
  sessionId: SessionId
  key: string
  previewPath: string
}

/**
 * Host-owned verifier of durable submission events, ledger and project identity.
 * Implementations must reject missing or ambiguous evidence and must not infer
 * the submitting Session from a user-writable manifest.
 */
export type GenerationWatchOwnerAttestor = (owner: Readonly<GenerationWatchVerifiedOwner>, projectDir: string) => Promise<boolean>

/** Atomic local checkpoints. The owning Host serializes worker updates for each run. */
export class GenerationWatchStore {
  private readonly reservedHere = new Set<string>()
  /**
   * @param root - Host-private directory for generation watch records.
   * @param readPaid - Independent payment evidence for restoring a zero-filled index.
   */
  constructor(private readonly root: string, private readonly readPaid?: () => Promise<readonly PaidEvidence[]>) {}

  /**
   * Load a checkpoint without changing its state.
   * @param id - SHA-256 run identifier.
   * @returns The validated checkpoint, or undefined when the file is absent.
   */
  async load(id: string): Promise<GenerationWatchRun | undefined> {
    const path = this.path(id)
    try {
      const run = runSchema.parse(JSON.parse(await readFile(path, 'utf8')))
      if (run.id !== id) throw new Error('Generation watch checkpoint has a different run identifier')
      return run
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
  }

  /**
   * Load runs whose terminal notice has not been durably delivered.
   * @param onUnreadable - Report one invalid run while continuing to load unrelated runs.
   * @param resume - Optional predicate for completed checkpoints eligible for this Host startup.
   * @returns Existing active checkpoints, including pending outbox entries.
   */
  async listActive(onUnreadable?: (id: string, error: unknown) => void,
    resume?: (run: GenerationWatchRun) => boolean): Promise<GenerationWatchRun[]> {
    return (await this.listAll(onUnreadable)).filter(run =>
      !run.dispatchOnly && ((run.notice?.deliveredAt === undefined && run.reviewRequired !== true) || resume?.(run)))
  }

  /**
   * Read all original checkpoints, including completed ones, without inventing missing ownership.
   * @param onUnreadable - Optional report for an unreadable checkpoint; omission fails closed.
   * @returns Validated checkpoints in the Host-private directory.
   */
  async listAll(onUnreadable?: (id: string, error: unknown) => void): Promise<GenerationWatchRun[]> {
    try {
      const entries = await readdir(this.root, { withFileTypes: true })
      const runs = await Promise.all(entries.filter(entry => /^[a-f0-9]{64}\.json$/u.test(entry.name))
        .map(async (entry) => {
          const id = entry.name.slice(0, -5)
          try {
            if (!entry.isFile()) throw new Error('Generation watch checkpoint must be a regular file')
            const run = await this.load(id)
            if (run === undefined) throw new Error('Generation watch checkpoint disappeared during enumeration')
            return run
          } catch (error) {
            if (onUnreadable === undefined) throw error
            onUnreadable(id, error)
            return undefined
          }
        }))
      return runs.filter((run): run is GenerationWatchRun => run !== undefined)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }

  /**
   * Bind every original key to one checkpoint and Session across local Host processes.
   * Historical checkpoints are scanned while the ownership index is locked; ambiguous
   * or unreadable history refuses the claim rather than choosing an owner. Existing
   * checkpoints and Session logs are not rewritten by this index.
   * @param run - Original checkpoint and its immutable preview identities.
   * @param signal - Host lifetime cancellation while waiting for the lock.
   */
  async claimOwnership(run: GenerationWatchRun, signal?: AbortSignal): Promise<void> {
    await this.assignOwnership(run, false, signal)
    if (await this.load(run.id) === undefined) this.reservedHere.add(run.id)
  }

  /**
   * Claim the original keys and create the first checkpoint while holding the same writer lock.
   * A concurrent caller with identical inputs is not a new dispatch owner.
   * @param run - Initial checkpoint for the original Session and keys.
   * @param signal - Host lifetime cancellation while waiting for the lock.
   * @returns Whether this call created the checkpoint.
   */
  async claimAndCreate(run: GenerationWatchRun, signal?: AbortSignal): Promise<boolean> {
    return await this.assignOwnership(run, true, signal)
  }

  /**
   * Claim a delegated key before transport without enrolling a child for automatic notices.
   * @param sessionId - Registered worker submitting in its verified parent workspace.
   * @param pack - Frozen preview and original idempotency key.
   * @param signal - Submission lifetime.
   * @param scriptId - Billing project from the reserved native intent.
   */
  async fenceDelegatedSend(sessionId: SessionId, pack: Pick<GenerationWatchPack, 'key' | 'previewPath'>,
    signal: AbortSignal, scriptId?: number): Promise<void> {
    const id = createHash('sha256').update(JSON.stringify(['delegated', sessionId, pack.key])).digest('hex')
    const now = Date.now()
    const claimed = await this.claimAndCreate({ id, sessionId, createdAt: now, deadlineAt: now, packs: [pack],
      dispatchOnly: true }, signal)
    if (!claimed) throw new GenerationWatchOwnershipConflict()
    await this.markDispatchStarted(id, pack.key, scriptId)
  }

  /**
   * Identify original keys with an independent Host checkpoint and no proof of an unsent request.
   * @param keys - Keys missing from the paid ledger.
   * @param signal - Readback lifetime.
   * @returns Only the affected keys. A known preflight failure permits its corrected normal dispatch.
   */
  async fencedKeys(keys: readonly string[], signal: AbortSignal): Promise<Set<string>> {
    if (!keys.length) return new Set()
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    return withFileLock(join(this.root, 'ownership.v1.json'), async () => {
      const index = await this.readIndex()
      return new Set(keys.filter((key) => {
        const owner = index.keys[key]
        return owner !== undefined && !(index.runs[owner.runId] as OwnershipIndex['runs'][string]).noSend
      }))
    }, { signal })
  }

  /**
   * Find sends charged to this project that have lost both their primary and retained reservation.
   * @param scriptId - Exact provider project whose budget a fresh operation would consume.
   * @param records - Current budget ledger, including its retained video reservations.
   * @param legacyProject - Verify the frozen preview when an older checkpoint omitted its billing project.
   * @returns Original unpriced keys. Independent billing projects keep their own availability.
   */
  async unpricedVideoKeys(scriptId: number, records: readonly PaidEvidence[],
    legacyProject: (key: string, previewPath: string) => Promise<number | undefined>): Promise<string[]> {
    // The atomic index, not each per-run checkpoint, owns startedKeys. A budget check
    // reads one snapshot; it need not reopen every past episode's files on every charge.
    let index: OwnershipIndex | 'zero-filled' | undefined = await readIndexFile(this.root, 'ownership.v2.json', ownershipV2Schema)
    if (index === undefined || index === 'zero-filled') {
      await mkdir(this.root, { recursive: true, mode: 0o700 })
      index = await withFileLock(join(this.root, 'ownership.v1.json'), () => this.readIndex(records))
    }
    requireCompleteHistory(index)
    this.validateIndex(index)
    const known = new Set(records.map(record => record.idempotency_key))
    const keys: string[] = []
    for (const [key, owner] of Object.entries(index.keys)) {
      const entry = index.runs[owner.runId] as OwnershipIndex['runs'][string]
      if (known.has(key) || !entry.startedKeys.includes(key)) continue
      const saved = entry.paidProjects?.[key], project = saved ?? await legacyProject(key, owner.previewPath)
      if (saved === undefined && project !== undefined) await this.markDispatchStarted(owner.runId, key, project)
      if (project === scriptId || (project === undefined && entry.recovered === true)) keys.push(key)
    }
    return keys
  }

  private async readIndex(paid?: readonly PaidEvidence[]): Promise<OwnershipIndex> {
    const current = await readIndexFile(this.root, 'ownership.v2.json', ownershipV2Schema)
    if (current === 'zero-filled') return this.restoreZeroIndex(paid)
    const legacy = current === undefined ? await readIndexFile(this.root, 'ownership.v1.json', ownershipSchema) : undefined
    if (legacy === 'zero-filled') {
      // v1 has no dispatch or predecessor history. Its length cannot account for a missing v2.
      throw new GenerationWatchOwnershipConflict('ownership.v1.json is zero-filled and ownership.v2.json is missing')
    }
    const index: OwnershipIndex = current ?? { version: 2, keys: legacy?.keys ?? {}, runs: {} }
    const unreadable: string[] = []
    const history = await this.listAll((id) => { unreadable.push(id) })
    if (current === undefined && legacy === undefined && history.length) index.observationOnly = true
    for (const id of unreadable) {
      if (index.runs[id] === undefined) throw new GenerationWatchOwnershipConflict()
    }
    for (const run of history) {
      const known = index.runs[run.id]
      if (known !== undefined) {
        if (!sameIndexedInputs(known, run)) throw new GenerationWatchOwnershipConflict()
        continue
      }
      for (const pack of run.packs) {
        const owner = index.keys[pack.key]
        if (owner !== undefined && (owner.runId !== run.id || owner.sessionId !== run.sessionId
          || owner.previewPath !== pack.previewPath)) throw new GenerationWatchOwnershipConflict()
        index.keys[pack.key] = { runId: run.id, sessionId: run.sessionId, previewPath: pack.previewPath }
      }
      const entry = indexedRun(run, true)
      // A checkpoint without its v2 dispatch entry cannot prove that any enrolled key was unsent.
      entry.recovered = true
      entry.startedKeys = run.packs.map(pack => pack.key)
      index.runs[run.id] = entry
    }
    // A v1 key without its readable original record cannot be migrated by inference.
    for (const owner of Object.values(index.keys)) {
      if (index.runs[owner.runId] === undefined) throw new GenerationWatchOwnershipConflict()
    }
    this.validateIndex(index)
    return index
  }

  // Called under the ownership lock. A receipt alone never grants a new dispatch.
  private async restoreZeroIndex(supplied?: readonly PaidEvidence[]): Promise<OwnershipIndex> {
    const records = supplied ?? await this.readPaid?.()
    const history = await this.listAll()
    if (!records || !history.length) throw new GenerationWatchOwnershipConflict('缺少原提交检查点或付费流水')
    const paid = new Map(records.map(row => [row.idempotency_key, row]))
    const index: OwnershipIndex = { version: 2, keys: {}, runs: {} }
    for (const run of history) {
      const entry = indexedRun(run, true)
      index.runs[run.id] = entry
      const successor = createHash('sha256').update(run.id + ':unsent-successor').digest('hex')
      if (history.some(candidate => candidate.id === successor && sameInputs(run, candidate))
        && run.packs.every(pack => pack.taskId === undefined && pack.outcome?.status === 'unverified'
          && pack.outcome.detail === 'Preflight finished before any paid video request was sent')) {
        entry.noSend = true
        entry.successor = successor
        continue
      }
      for (const pack of run.packs) {
        const row = paid.get(pack.key)
        const project = positiveId.safeParse(row?.script_id)
        if (!pack.taskId || pack.outcome?.status !== 'succeeded' || row?.method !== 'storyboard_native_submit'
          || row.outcome !== 'accepted' || !project.success || row.video_preview_path !== pack.previewPath
          || index.keys[pack.key]) {
          throw new GenerationWatchOwnershipConflict(`原提交 ${pack.key}（${run.id}）缺少唯一可核对的原单和付费记录`)
        }
        entry.startedKeys.push(pack.key)
        const projects = entry.paidProjects ??= {}
        projects[pack.key] = project.data
        index.keys[pack.key] = { runId: run.id, sessionId: run.sessionId, previewPath: pack.previewPath }
      }
    }
    this.validateIndex(index)
    const legacy = { version: 1, keys: index.keys }
    for (const [name, expected] of [['ownership.v1.json', encoded(legacy)], ['ownership.v2.json', encoded(index)]] as const) {
      const bytes = await readFile(join(this.root, name))
      if (!bytes.every(byte => byte === 0)) {
        const prior = ownershipSchema.parse(parseIndexJson(bytes, name))
        if (Object.keys(prior.keys).length !== Object.keys(index.keys).length || Object.entries(prior.keys).some(([key, owner]) => {
          const restored = index.keys[key]
          return restored?.runId !== owner.runId || restored.sessionId !== owner.sessionId || restored.previewPath !== owner.previewPath
        })) throw new GenerationWatchOwnershipConflict(name)
        continue
      }
      // A missing checkpoint (even an earlier attempt at the same keys) can otherwise be hidden.
      if (bytes.length !== Buffer.byteLength(expected)) throw new GenerationWatchOwnershipConflict(name)
      const digest = createHash('sha256').update(bytes).digest('hex')
      await durableWrite(join(this.root, name + '.damaged-' + digest), bytes)
    }
    await this.saveIndex(index)
    return index
  }

  private validateIndex(index: OwnershipIndex): void {
    for (const [id, entry] of Object.entries(index.runs)) {
      const keys = entry.packs.map(pack => pack.key)
      if (new Set(keys).size !== keys.length || new Set(entry.startedKeys).size !== entry.startedKeys.length
        || entry.startedKeys.some(key => !keys.includes(key)) || (entry.noSend && entry.startedKeys.length !== 0)) {
        throw new GenerationWatchOwnershipConflict()
      }
      validateSuccessors(entry, index.runs)
      for (const pack of entry.packs) {
        let targetId = id
        const visited = new Set<string>()
        for (;;) {
          const target = index.runs[targetId]
          if (target === undefined || visited.has(targetId)) throw new GenerationWatchOwnershipConflict()
          const next = target.successor ?? target.successorsByKey?.[pack.key]
          if (next === undefined) break
          visited.add(targetId)
          targetId = next
        }
        const owner = index.keys[pack.key]
        if (owner?.runId !== targetId || owner.sessionId !== entry.sessionId || owner.previewPath !== pack.previewPath) {
          throw new GenerationWatchOwnershipConflict()
        }
      }
    }
    for (const [key, owner] of Object.entries(index.keys)) {
      // readIndex requires every key owner to have an indexed run before validation.
      const entry = index.runs[owner.runId] as OwnershipIndex['runs'][string]
      if (entry.sessionId !== owner.sessionId
        || !entry.packs.some(pack => pack.key === key && pack.previewPath === owner.previewPath)) {
        throw new GenerationWatchOwnershipConflict()
      }
    }
  }

  private async saveIndex(index: OwnershipIndex): Promise<void> {
    requireCompleteHistory(index)
    this.validateIndex(index)
    await durableWrite(join(this.root, 'ownership.v2.json'), encoded(index))
    await durableWrite(join(this.root, 'ownership.v1.json'), encoded({ version: 1, keys: index.keys }))
  }

  private async canSplit(parentId: string, parent: IndexedRun, candidate: GenerationWatchRun): Promise<boolean> {
    if (!parent.noSend || !parent.dispatchFinished || parent.startedKeys.length || parent.recovered
      || parent.successor || parent.dispatchOnly || candidate.groupOrigin || candidate.reviewRequired
      || candidate.packs.length >= parent.packs.length || !containsSelection(parent, candidate)) return false
    const original = await this.load(parentId)
    return original !== undefined && sameIndexedInputs(parent, original) && original.groupOrigin === undefined
      && !original.reviewRequired && original.packs.every(pack => pack.taskId === undefined && pack.outcome?.status === 'unverified')
  }

  /**
   * Locate a completed, transport-free batch still owning all previews in this smaller request.
   * @param run - Corrected submission with its original Session, binding and preview paths.
   * @returns Current parent and its still-owned keys to check against the paid ledger under its recovery lease.
   */
  async findUnsentOwner(run: GenerationWatchRun): Promise<{ id: string; ownedKeys: string[] } | undefined> {
    const index = await readIndexFile(this.root, 'ownership.v2.json', ownershipV2Schema)
    if (index === undefined || index === 'zero-filled') return undefined
    const first = run.packs[0]
    if (first === undefined) return undefined
    const id = index.keys[first.key]?.runId
    if (id === undefined || run.packs.some(pack => index.keys[pack.key]?.runId !== id)) return undefined
    const parent = index.runs[id]
    if (parent === undefined || !await this.canSplit(id, parent, run)) return undefined
    this.validateIndex(index)
    return { id, ownedKeys: parent.packs.map(pack => pack.key).filter(key => index.keys[key]?.runId === id) }
  }

  private async assignOwnership(run: GenerationWatchRun, create: boolean, signal?: AbortSignal,
    predecessor?: string, allowReserved = false): Promise<boolean> {
    const candidate = runSchema.parse(run)
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    return await withFileLock(join(this.root, 'ownership.v1.json'), async () => {
      const index = await this.readIndex()
      const known = index.runs[candidate.id]
      if (known !== undefined && !sameIndexedInputs(known, candidate)) throw new Error('Generation watch run inputs changed')
      const previous = predecessor === undefined ? undefined : index.runs[predecessor]
      const split = previous !== undefined && previous.packs.length > candidate.packs.length
      if (predecessor !== undefined) {
        if (previous === undefined || !previous.noSend || previous.startedKeys.length !== 0) {
          throw new GenerationWatchOwnershipConflict()
        }
        const eligible = split ? await this.canSplit(predecessor, previous, candidate)
          : sameIndexedInputs(previous, candidate) && previous.successorsByKey === undefined
            && (previous.successor === undefined || previous.successor === candidate.id)
        if (!eligible) {
          throw new GenerationWatchOwnershipConflict()
        }
      }
      for (const pack of candidate.packs) {
        const prior = index.keys[pack.key]
        if (prior !== undefined && (prior.runId !== candidate.id || prior.sessionId !== candidate.sessionId
          || prior.previewPath !== pack.previewPath)
          && !(predecessor !== undefined && prior.runId === predecessor
            && prior.sessionId === candidate.sessionId && prior.previewPath === pack.previewPath)) {
          throw new GenerationWatchOwnershipConflict()
        }
      }
      const existing = await this.load(candidate.id)
      if (index.observationOnly && known !== undefined && existing !== undefined && predecessor === undefined) {
        signal?.throwIfAborted()
        return false
      }
      if (create && known !== undefined && existing === undefined && !allowReserved) {
        // An interrupted index/checkpoint publication is not a new dispatch permission.
        throw new GenerationWatchOwnershipConflict()
      }
      if (previous !== undefined) {
        if (split) {
          const successors = previous.successorsByKey ??= {}
          for (const pack of candidate.packs) successors[pack.key] = candidate.id
        } else previous.successor = candidate.id
      }
      index.runs[candidate.id] ??= indexedRun(candidate)
      for (const pack of candidate.packs) {
        index.keys[pack.key] = { runId: candidate.id, sessionId: candidate.sessionId, previewPath: pack.previewPath }
      }
      signal?.throwIfAborted()
      await this.saveIndex(index)
      if (!create || existing !== undefined) return false
      await this.write(this.path(candidate.id), candidate)
      return true
    }, signal === undefined ? undefined : { signal })
  }

  /**
   * Record a transport fence before one enrolled key can issue its paid request.
   * @param id - Active run whose normal submission owns the key.
   * @param key - Exact enrolled key about to be sent.
   * @param scriptId - Billing project captured from the reservation before transport.
   */
  async markDispatchStarted(id: string, key: string, scriptId?: number): Promise<void> {
    await this.updateDispatch(id, (entry) => {
      if (entry.noSend || entry.successor !== undefined || !entry.packs.some(pack => pack.key === key)) {
        throw new GenerationWatchOwnershipConflict()
      }
      if (!entry.startedKeys.includes(key)) entry.startedKeys.push(key)
      if (scriptId !== undefined) {
        const projects = entry.paidProjects ??= {}
        if (projects[key] !== undefined && projects[key] !== scriptId) throw new GenerationWatchOwnershipConflict()
        projects[key] = scriptId
      }
    })
  }

  /**
   * Record the owning invocation's completed preflight without any transport fence.
   * @param id - Run whose trusted dispatch wrapper finished before any paid send.
   */
  async recordNoSend(id: string): Promise<void> {
    await this.updateDispatch(id, (entry) => {
      if (entry.startedKeys.length !== 0 || entry.successor !== undefined) throw new GenerationWatchOwnershipConflict()
      entry.noSend = true
    })
  }

  private async updateDispatch(id: string, update: (entry: z.infer<typeof indexedRunSchema>) => void): Promise<void> {
    await withFileLock(join(this.root, 'ownership.v1.json'), async () => {
      const index = await this.readIndex()
      const entry = index.runs[runId.parse(id)]
      if (entry === undefined || entry.packs.some(pack => index.keys[pack.key]?.runId !== id)) {
        throw new GenerationWatchOwnershipConflict()
      }
      update(entry)
      await this.saveIndex(index)
    })
  }

  /**
   * Seal the normal submission invocation before background observation can finish it.
   * @param id - Original run whose dispatch wrapper has returned.
   */
  async finishInitialDispatch(id: string): Promise<void> {
    await this.updateDispatch(id, (entry) => { entry.dispatchFinished = true })
  }

  /**
   * Check whether background observation may advance a checkpoint.
   * @param id - Run currently held under its recovery lease.
   * @returns True for completed initial work or a fenced request needing read-only crash recovery.
   */
  async mayObserve(id: string): Promise<boolean> {
    return await withFileLock(join(this.root, 'ownership.v1.json'), async () => {
      const index = await this.readIndex(), entry = index.runs[runId.parse(id)]
      return entry !== undefined && !hasSuccessor(entry) && (entry.dispatchFinished || entry.startedKeys.length > 0)
    })
  }

  /**
   * Check whether an unsent invocation was replaced by its explicit correction.
   * @param id - Prior run whose stored receipt remains unchanged.
   * @returns Whether a successor now owns its original keys.
   */
  async isRetired(id: string): Promise<boolean> {
    return await withFileLock(join(this.root, 'ownership.v1.json'), async () => {
      const index = await this.readIndex()
      const entry = index.runs[runId.parse(id)]
      return entry !== undefined && hasSuccessor(entry)
    })
  }

  /**
   * Test for a completed transport-free invocation recorded by this Host protocol.
   * @param id - Original run to examine.
   * @returns Whether the original keys can be assigned to a corrected invocation.
   */
  async hasNoSend(id: string): Promise<boolean> {
    return await withFileLock(join(this.root, 'ownership.v1.json'), async () => {
      const index = await this.readIndex(), entry = index.runs[runId.parse(id)]
      return entry?.noSend === true && entry.startedKeys.length === 0
    })
  }

  /**
   * Atomically transfer an explicitly unsent run to a corrected invocation.
   * @param originalId - Original run retaining its failed-preflight receipt.
   * @param run - Corrected run with the same Session and all or a subset of the original previews.
   * @param signal - Host cancellation while waiting for the ownership writer.
   * @returns Whether the new checkpoint was created by this caller.
   */
  async retryUnsent(originalId: string, run: GenerationWatchRun, signal?: AbortSignal): Promise<boolean> {
    return await this.assignOwnership(run, true, signal, originalId)
  }

  /**
   * Look up a unique original Session after the Host verifies its durable evidence.
   * The attestor reads outside the index lock; a second lookup rejects changed
   * ownership or review state. The result identifies a submitter, not a reviewer.
   * @param key - Original generation idempotency key.
   * @param previewPath - Absolute original preview path.
   * @param projectDir - Absolute project directory to attest against the ledger.
   * @param attest - Host-owned verifier for Session events, ledger and project.
   * @returns The original submitting identity, or undefined if evidence is unavailable.
   */
  async resolveVerifiedOwner(key: string, previewPath: string, projectDir: string,
    attest: GenerationWatchOwnerAttestor): Promise<GenerationWatchVerifiedOwner | undefined> {
    runId.parse(key)
    if (!isAbsolute(previewPath) || !isAbsolute(projectDir)) throw new Error('Expected absolute project and preview paths')
    const snapshot = async (): Promise<GenerationWatchVerifiedOwner | undefined> => {
      const path = join(this.root, 'ownership.v1.json')
      return await withFileLock(path, async () => {
        const index = await this.readIndex()
        const owner = index.keys[key]
        if (owner === undefined || owner.previewPath !== previewPath) return undefined
        const run = await this.load(owner.runId)
        if (run === undefined || run.sessionId !== owner.sessionId || run.dispatchOnly
          || run.groupOrigin !== undefined || run.reviewRequired === true
          || !run.packs.some(pack => pack.key === key && pack.previewPath === previewPath)) return undefined
        return { runId: run.id, sessionId: run.sessionId, key, previewPath }
      })
    }
    try {
      await mkdir(this.root, { recursive: true, mode: 0o700 })
      const before = await snapshot()
      if (before === undefined || !await attest(Object.freeze({ ...before }), projectDir)) return undefined
      const after = await snapshot()
      return after !== undefined && JSON.stringify(before) === JSON.stringify(after) ? after : undefined
    } catch (error) {
      if (error instanceof GenerationWatchOwnershipConflict) return undefined
      throw error
    }
  }

  /**
   * Serialize recovery of one checkpoint across Host processes on this machine.
   * @param id - Original watch checkpoint identifier.
   * @param signal - Host lifetime cancellation while waiting for the lock.
   * @param waitMs - Contention budget for the caller's bounded operation.
   * @param operation - Work that re-reads the checkpoint after acquiring the lock.
   * @returns The operation result after releasing its lease.
   */
  async withRecoveryLease<T>(id: string, signal: AbortSignal, waitMs: number, operation: () => Promise<T>): Promise<T> {
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    return await withFileLock(join(this.root, `${runId.parse(id)}.recovery`), operation, { signal, waitMs })
  }

  /**
   * Register the original inputs once. Replays keep their existing deadlines and results.
   * @param run - Initial checkpoint for the exact batch submitted by the owning Session.
   * @returns The existing or newly saved checkpoint.
   */
  async create(run: GenerationWatchRun): Promise<GenerationWatchRun> {
    await this.assignOwnership(run, true, undefined, undefined, this.reservedHere.has(run.id))
    this.reservedHere.delete(run.id)
    await this.finishInitialDispatch(run.id)
    const created = await this.load(run.id)
    if (created === undefined) throw new GenerationWatchOwnershipConflict()
    return created
  }

  /**
   * Replace a run checkpoint after a Host-owned state transition.
   * @param run - Complete next value; frozen inputs and a published notice keep their identity.
   */
  async put(run: GenerationWatchRun): Promise<void> {
    const candidate = runSchema.parse(run)
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    const path = this.path(candidate.id)
    await withFileLock(join(this.root, 'ownership.v1.json'), async () => {
      const index = await this.readIndex()
      const indexed = index.runs[candidate.id]
      if (indexed === undefined || !sameIndexedInputs(indexed, candidate)) {
        throw new GenerationWatchOwnershipConflict()
      }
      await withFileLock(path, async () => {
        const prior = await this.load(candidate.id)
        if (prior !== undefined) {
          if (!sameInputs(prior, candidate) || prior.createdAt !== candidate.createdAt || prior.deadlineAt !== candidate.deadlineAt) {
            throw new Error('Generation watch run inputs or deadline changed')
          }
          if (JSON.stringify(prior.groupOrigin) !== JSON.stringify(candidate.groupOrigin)) {
            throw new Error('Generation watch group assignment changed')
          }
          if (prior.notice !== undefined && (candidate.notice?.id !== prior.notice.id
          || candidate.notice.text !== prior.notice.text
          || (prior.notice.deliveredAt !== undefined && candidate.notice.deliveredAt !== prior.notice.deliveredAt))) {
            throw new Error('Generation watch notice identity or delivery receipt changed')
          }
          for (const [index, notice] of (prior.restartNotices ?? []).entries()) {
            const next = candidate.restartNotices?.[index]
            if (next?.id !== notice.id || next.text !== notice.text
              || (notice.deliveredAt !== undefined && next.deliveredAt !== notice.deliveredAt)) {
              throw new Error('Generation restart notice identity or delivery receipt changed')
            }
          }
          if (prior.recoveryNotice !== undefined && (candidate.recoveryNotice?.id !== prior.recoveryNotice.id
          || candidate.recoveryNotice.text !== prior.recoveryNotice.text)) throw new Error('Generation recovery identity changed')
        }
        await this.write(path, candidate)
      })
    })
  }

  private path(id: string): string { return join(this.root, `${runId.parse(id)}.json`) }

  private async write(path: string, run: GenerationWatchRun): Promise<void> {
    await durableWrite(path, encoded(run))
  }
}
