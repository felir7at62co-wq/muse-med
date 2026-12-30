/** Host-only, account-scoped receipts for confirmed official Jubian writes. */
import { createHash } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { lstat, mkdir, open, realpath } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'
import { OfficialProductionError } from './official-production-error.ts'

const digest = /^[0-9a-f]{64}$/iu
const id = z.union([z.int().positive(), z.string().regex(/^[1-9][0-9]{0,39}$/u)])
const ids = z.array(id).min(1).max(50).refine(items => new Set(items.map(String)).size === items.length)
const receipts = {
  create_workflow_project: z.strictObject({ projectId: id }),
  create_storyboards: z.strictObject({ storyboardIds: ids }),
  update_storyboard: z.strictObject({ scriptId: id, storyboardId: id }),
  batch_update_storyboard_model: z.strictObject({ scriptId: id, storyboardIds: ids, standardId: id }),
  add_storyboard_materials: z.strictObject({ storyboardId: id, addedCount: z.int().min(1).max(50) }),
  generate_video: z.strictObject({ taskId: id, scriptId: id.optional(), storyboardIds: ids.optional() }),
  generate_image: z.strictObject({ taskId: id, assetId: id.optional(), scriptId: id.optional(), storyboardId: id.optional() })
    .refine(value => !(value.assetId && value.storyboardId)),
}
type Receipt = { state: 'acknowledged'; receipt: object } | { state: 'unknown'; receipt?: never }
type Outcome = Receipt & { reused: boolean }
type Scope = {
  home: string
  root: string
  key: string
  accessTag: string | undefined
  claims: string[]
  path: string
  lock: string
  schema: z.ZodType<object>
}

function invalid(): never {
  throw new OfficialProductionError('JUBIAN_MCP_LEDGER')
}

function cancelled(): never {
  throw new OfficialProductionError('ABORTED')
}

// Re-read the live signal after each asynchronous boundary, including the final receipt sync.
function checkActive(signal: AbortSignal): void {
  if (signal.aborted) cancelled()
}

/** Filesystem diagnostics and malformed records can expose private paths or provider data. */
async function storage<T>(run: () => Promise<T>): Promise<T> {
  try { return await run() }
  catch (error) {
    if (error instanceof OfficialProductionError) throw error
    return invalid()
  }
}

function hash(parts: readonly unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function scoped(home: string, owner: string, operation: string, identities: readonly string[], accessTag?: string): Scope {
  if (!isAbsolute(home) || !digest.test(owner) || !Object.hasOwn(receipts, operation)
    || (accessTag !== undefined && !digest.test(accessTag))
    || !identities.length || identities.length > 50 || !identities.every(value => digest.test(value))) invalid()
  const account = owner.toLowerCase()
  const ordered = identities.map(value => value.toLowerCase()).sort()
  if (new Set(ordered).size !== ordered.length) invalid()
  const root = join(resolve(home), 'jubian-official-receipts')
  const key = hash([account, operation, ordered.length === 1 ? ordered[0] : ordered])
  const claims = ordered.map(value => join(root, hash([account, operation, value])))
  // A group receipt belongs to exactly one set. Each individual claim remains unresolved on its own.
  const group = join(root, key)
  if (ordered.length > 1) claims.push(group)
  const lock = join(root, operation === 'generate_video' ? hash([account, operation]) : key)
  const schema = operation === 'generate_video'
    ? receipts.generate_video.refine(row => !row.storyboardIds || row.storyboardIds.length === ordered.length)
    : receipts[operation as keyof typeof receipts]
  return { home: resolve(home), root, key, claims, lock, path: join(group, 'receipt.json'), schema, accessTag: accessTag?.toLowerCase() }
}

/** POSIX protects the home against other writers and all ledger entries against other readers too. */
function owned(stat: Stats, forbidden = 0o077): boolean {
  return process.platform === 'win32' || (stat.uid === process.geteuid?.() && (stat.mode & forbidden) === 0)
}

async function existing(path: string): Promise<Stats | undefined> {
  try { return await lstat(path) }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  }
}

/** Only the two system temp aliases on macOS may differ from the physical home path. */
async function checkHome(home: string): Promise<void> {
  const stat = await lstat(home)
  if (!stat.isDirectory() || !owned(stat, 0o022)) invalid()
  const physical = await realpath(home)
  if (physical !== home && !(process.platform === 'darwin' && /^\/(?:tmp|var)\//u.test(home) && physical === '/private' + home)) invalid()
}

async function directory(path: string): Promise<Stats | undefined> {
  const stat = await existing(path)
  if (stat && (!stat.isDirectory() || !owned(stat))) invalid()
  return stat
}

async function create(path: string): Promise<boolean> {
  try { await mkdir(path, { mode: 0o700 }) }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') return false
    throw error
  }
  return true
}

/** Commit both directory entries before dispatch, including when a peer just created the root. */
async function flush(path: string): Promise<void> {
  if (process.platform === 'win32') return
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try { await handle.sync() } finally { await handle.close() }
}

/**
 * Changing a payer or key must not create another dispatch opportunity. Only the ability to read returned
 * IDs depends on this tag. The per-receipt proof cannot correlate the tag across unrelated operations.
 */
function visibility(scope: Scope, receipt: object): string | undefined {
  return scope.accessTag === undefined ? undefined : hash([scope.key, receipt, scope.accessTag])
}

function encoded(scope: Scope, receipt: object, proof: string | undefined): string {
  if (proof === undefined) return JSON.stringify({ version: 1, checksum: hash([scope.key, receipt]), receipt }) + '\n'
  return JSON.stringify({ version: 2, checksum: hash([scope.key, receipt, proof]), proof, receipt }) + '\n'
}

/** An absent acknowledgment in an existing claim always blocks dispatch, even after a crash. */
async function readClaim(scope: Scope): Promise<Receipt> {
  const path = scope.path
  const stat = await existing(path)
  if (!stat) return { state: 'unknown' }
  if (!stat.isFile() || !owned(stat) || stat.nlink !== 1 || stat.size > 4096) invalid()
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const before = await file.stat()
    if (before.dev !== stat.dev || before.ino !== stat.ino || !before.isFile() || !owned(before) || before.nlink !== 1) invalid()
    const bytes = Buffer.alloc(stat.size + 1)
    const { bytesRead } = await file.read(bytes)
    if (bytesRead !== stat.size) invalid()
    const text = bytes.toString('utf8', 0, bytesRead)
    const value: unknown = JSON.parse(text)
    if (!value || typeof value !== 'object' || !('receipt' in value)) invalid()
    const parsed = scope.schema.safeParse(value.receipt)
    const proof = 'proof' in value ? value.proof : undefined
    if (proof !== undefined && (typeof proof !== 'string' || !digest.test(proof))) invalid()
    if (!parsed.success || encoded(scope, parsed.data, proof) !== text) invalid()
    if (proof !== visibility(scope, parsed.data)) return { state: 'unknown' }
    return { state: 'acknowledged', receipt: parsed.data }
  } finally { await file.close() }
}

async function prior(scope: Scope): Promise<Receipt | undefined> {
  const found = await Promise.all(scope.claims.map(directory))
  if (!found.some(Boolean)) return undefined
  if (!found.every(Boolean)) return { state: 'unknown' }
  return await readClaim(scope)
}

async function lookup(scope: Scope): Promise<Receipt | undefined> {
  return await storage(async () => {
    await checkHome(scope.home)
    if (!await directory(scope.root)) return undefined
    return await prior(scope)
  })
}

/**
 * Inspect only the local evidence for one exact request. This creates no files and makes no provider call.
 * @param home - Existing absolute DSH_HOME supplied by the Host.
 * @param owner - Stable verified account SHA-256 across logins.
 * @param operation - Reviewed official write name.
 * @param identity - Host SHA-256 of the original business request, independent of Session and approval.
 * @param accessTag - Host SHA-256 of the verified payer or key. Omission reads only untagged acknowledgments.
 * @returns Undefined for an unclaimed request, unknown for a claim without acknowledgment, otherwise the original IDs.
 * @throws OfficialProductionError if the scope or recorded evidence cannot be verified. Stop without resubmitting.
 */
export async function lookupOfficialReceipt(home: string, owner: string, operation: string, identity: string,
  accessTag?: string): Promise<Receipt | undefined> {
  return await lookup(scoped(home, owner, operation, [identity], accessTag))
}

/**
 * Read an exact set of video claims. Any partial overlap blocks submission without disclosing another batch's IDs.
 * @param home - Existing absolute DSH_HOME supplied by the Host.
 * @param owner - Verified account SHA-256.
 * @param identities - One Host SHA-256 per project and storyboard, independent of order and Session.
 * @param accessTag - Host SHA-256 of the verified payer or key. Omission reads only untagged acknowledgments.
 * @returns Undefined if all are unused, unknown for incomplete evidence, or the original exact batch acknowledgment.
 * @throws OfficialProductionError if the scope or local evidence cannot be verified.
 */
export async function lookupOfficialVideoBatchReceipt(home: string, owner: string, identities: readonly string[],
  accessTag?: string): Promise<Receipt | undefined> {
  return await lookup(scoped(home, owner, 'generate_video', identities, accessTag))
}

type Reservation = { prior: Receipt } | { claimed: Stats[] }

/** Serialize only the local check and reservation. All video sets for the same account use one short lock. */
async function reserve(scope: Scope, signal: AbortSignal): Promise<Reservation> {
  await checkHome(scope.home)
  await create(scope.root)
  if (!await directory(scope.root)) invalid()
  const previous = await prior(scope)
  if (previous) return { prior: previous }
  const lock = await existing(scope.lock + '.lock')
  if (lock && (!lock.isFile() || !owned(lock) || lock.nlink !== 1 || lock.size > 12)) invalid()
  try {
    return await withFileLock(scope.lock, async () => {
      const other = await prior(scope)
      if (other) return { prior: other }
      checkActive(signal)
      const claimed: Stats[] = []
      for (const path of scope.claims) {
        if (!await create(path)) invalid()
        const stat = await directory(path)
        if (!stat) invalid()
        claimed.push(stat)
      }
      await flush(scope.home)
      await flush(scope.root)
      return { claimed }
    }, { signal })
  } catch (error) {
    checkActive(signal)
    throw error
  }
}

async function once(scope: Scope, signal: AbortSignal, dispatch: () => Promise<object>): Promise<Outcome> {
  checkActive(signal)
  const reservation = await storage(() => reserve(scope, signal))
  checkActive(signal)
  if ('prior' in reservation) return { ...reservation.prior, reused: true }

  let response: object
  try { response = await dispatch() }
  catch (error) {
    checkActive(signal)
    if (error instanceof Error && error.name === 'AbortError') cancelled()
    return { state: 'unknown', reused: false }
  }
  checkActive(signal)
  const parsed = scope.schema.safeParse(response)
  if (!parsed.success) return { state: 'unknown', reused: false }
  const result = await storage(async () => {
    await checkHome(scope.home)
    if (!await directory(scope.root)) invalid()
    const current = await Promise.all(scope.claims.map(directory))
    if (reservation.claimed.some((stat, i) => {
      const found = current[i]
      return !found || found.dev !== stat.dev || found.ino !== stat.ino
    })) invalid()
    if (await existing(scope.path)) invalid()
    const body = encoded(scope, parsed.data, visibility(scope, parsed.data))
    await writeFileAtomic(scope.path, body, { mode: 0o600, dirMode: 0o700, durable: true })
    const saved = await readClaim(scope)
    if (saved.state !== 'acknowledged' || JSON.stringify(saved.receipt) !== JSON.stringify(parsed.data)) invalid()
    return saved
  })
  checkActive(signal)
  return { ...result, reused: false }
}

/**
 * A permanent, exclusively created directory reserves a request across processes. Only its creator may send.
 * No timeout, disconnect, cancellation or restart releases the reservation.
 * @param home - Existing absolute DSH_HOME supplied by the Host.
 * @param owner - Stable verified account SHA-256 across logins.
 * @param operation - Reviewed official write name.
 * @param identity - Host SHA-256 of the original business request, independent of Session and approval.
 * @param signal - Caller and account lifetime. The dispatch callback must observe it during I/O.
 * @param dispatch - One already authorized attempt returning only validated business IDs and counts.
 * @param accessTag - Host SHA-256 of the verified payer or key. Omission reads only untagged acknowledgments.
 * @returns The persisted acknowledgment or an unresolved claim. Reused claims never invoke dispatch.
 * @throws OfficialProductionError on cancellation or unsafe storage. Preserve the original claim and do not retry.
 */
export async function dispatchOfficialOnce(home: string, owner: string, operation: string, identity: string,
  signal: AbortSignal, dispatch: () => Promise<object>, accessTag?: string): Promise<Outcome> {
  return await once(scoped(home, owner, operation, [identity], accessTag), signal, dispatch)
}

/**
 * Reserve every storyboard before a single approved video submission. Reordering the cards reuses the same
 * acknowledgment. Splitting or mixing existing claims returns unknown and never starts a new submission.
 * @param home - Existing absolute DSH_HOME supplied by the Host.
 * @param owner - Verified account SHA-256.
 * @param identities - One Host SHA-256 per project and storyboard, independent of order and Session.
 * @param signal - Caller and account lifetime. The dispatch callback observes it during I/O.
 * @param dispatch - One authorized attempt returning only the Host-verified acknowledgment for the complete set.
 * @param accessTag - Host SHA-256 of the verified payer or key. Omission reads only untagged acknowledgments.
 * @returns The exact original receipt or unknown. Any overlapping claim sets reused and suppresses dispatch.
 * @throws OfficialProductionError on cancellation or unsafe storage. No claim is released for retry.
 */
export async function dispatchOfficialVideoBatchOnce(home: string, owner: string, identities: readonly string[],
  signal: AbortSignal, dispatch: () => Promise<object>, accessTag?: string): Promise<Outcome> {
  return await once(scoped(home, owner, 'generate_video', identities, accessTag), signal, dispatch)
}
