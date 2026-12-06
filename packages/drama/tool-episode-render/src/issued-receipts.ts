/**
 * Durable Host ledger of evidence issued by real tool executions, readable from any Session.
 *
 * Each evidence projection proves that a receipt came from an actual tool result in one Session.
 * Unattended production moves work between Sessions (redispatch, worker reuse, subagents) and runs
 * longer than the projections' bounded history, so a valid receipt that is still on disk stopped
 * counting. The ledger mirrors exactly what those projections accept, keyed the same way, into Host
 * storage the agent cannot write through tool results; verifiers consult it only when the current
 * Session holds no entry, and re-validate the stored value with the projection's own schema.
 */
import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { isAbsolute, relative, sep } from 'node:path'
import { Context, CordisError, Service } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-session-projection'
import { defineDomain, domainTable, type DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type { VideoSourceQaVerifier } from '@deepseek-ai/dsh-tool-video-inspect/source-qa'
import { z, type ZodType } from 'zod'

type Session = NonNullable<Parameters<VideoSourceQaVerifier>[0]>

const entrySchema = z.object({
  kind: z.string().min(1), key: z.string().min(1), project: z.string().min(1),
  value: z.unknown(), recordedAt: z.number().int().nonnegative(),
})
type Entry = z.infer<typeof entrySchema>

/** Storage domain holding one record per issued receipt. */
export const issuedReceiptsDomain = defineDomain({
  name: 'muse_issued_receipts', version: 1, layout: 'per-record',
  tables: { receipts: domainTable<string, Entry>(entrySchema) },
})

/** Most records kept; the oldest are dropped first when a long production exceeds it. */
export const ISSUED_RECEIPT_LIMIT = 20_000

/** Host-owned record of receipts that real tool results issued in any Session. */
export interface IssuedReceiptLedger {
  /**
   * Remember one receipt that a projection accepted from an actual tool result.
   * @param session - Issuing native Session.
   * @param kind - Evidence family, e.g. the projection key.
   * @param key - The projection's own lookup key for this receipt.
   * @param value - The accepted receipt.
   */
  record(session: Session, kind: string, key: string, value: unknown): void
  /**
   * Read a receipt any Session issued, validated by the caller's schema.
   * @param session - Current Session whose active workspace must contain the project.
   * @param kind - Evidence family.
   * @param key - The projection's lookup key.
   * @param schema - The projection's receipt schema.
   * @returns The stored receipt, or undefined when none was issued or it no longer validates.
   */
  read<V>(session: Session | undefined, kind: string, key: string, schema: ZodType<V>): V | undefined
}

function recordId(kind: string, key: string): string {
  return createHash('sha256').update(JSON.stringify([kind, key])).digest('hex')
}

function inWorkspace(ctx: Context, session: Session | undefined, project: string): string | undefined {
  if (!session || session.header.origin === 'subagent' || !isAbsolute(project)) return undefined
  try {
    const root = ctx.sandboxPolicy.resolve({ session }).workspaceRoot
    const resolved = realpathSync.native(project)
    const path = relative(realpathSync.native(root), resolved)
    if (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)) return resolved
  } catch {
    // A missing or inaccessible working directory has no transferable evidence.
  }
  return undefined
}

/** One storage owner's domain and write queue, independent of any consumer's policy. */
async function createReceiptStore(ctx: Context, storage: DomainFacility) {
  const domain = await storage.open(issuedReceiptsDomain)
  const table = domain.table('receipts')
  const pending = new Map<string, Entry | false>()
  let tail: Promise<void> = Promise.resolve()
  const prune = async (): Promise<void> => {
    const size = table.size
    if (size <= ISSUED_RECEIPT_LIMIT) return
    const oldest = [...table.entries()].sort(([, a], [, b]) => a.recordedAt - b.recordedAt).slice(0, size - ISSUED_RECEIPT_LIMIT)
    await table.deleteMany(oldest.map(([id]) => id))
  }
  const bind = (consumer: Context, active: () => boolean): IssuedReceiptLedger => ({
    record(session, kind, key, value) {
      if (!active()) return
      const id = recordId(kind, key)
      if (value === false) {
        const existing = pending.get(id) ?? table.get(id)
        if (!existing || !inWorkspace(consumer, session, existing.project)) return
        pending.set(id, false)
        // Ambiguous native results revoke the previous receipt for this key, including queued writes.
        tail = tail.then(async () => {
          await table.delete(id)
          if (pending.get(id) === false) pending.delete(id)
        }).catch((error: unknown) => { ctx.logger.warn('Could not persist an invalidated production receipt', error) })
        return
      }
      const scope = z.object({ project: z.string() }).safeParse(value)
      if (!scope.success) return
      const project = inWorkspace(consumer, session, scope.data.project)
      if (!project) return
      // A failed write only keeps this receipt Session-local, as before the ledger existed.
      const row = { kind, key, project, value, recordedAt: Date.now() }
      pending.set(id, row)
      tail = tail.then(async () => {
        await table.put(id, row)
        if (pending.get(id) === row) pending.delete(id)
        await prune()
      }).catch((error: unknown) => {
        if (pending.get(id) === row) pending.delete(id)
        ctx.logger.warn('Could not persist a production receipt', error)
      })
    },
    read(session, kind, key, schema) {
      if (!active()) return undefined
      const id = recordId(kind, key)
      const row = pending.get(id) ?? table.get(id)
      if (!row || inWorkspace(consumer, session, row.project) !== row.project) return undefined
      const parsed = schema.safeParse(row.value)
      return parsed.success ? parsed.data : undefined
    },
  })
  return { bind, async close() { await tail; await domain.close() } }
}

interface SharedReceiptStore {
  readonly ready: Promise<Awaited<ReturnType<typeof createReceiptStore>>>
  readonly dispose: () => Promise<void>
  users: number
  retired: boolean
  closing?: Promise<void>
}

declare module '@deepseek-ai/cordis' {
  interface Context { episodeIssuedReceiptLedgers: IssuedReceiptLedgers }
}

/** Host-owned leases keep one domain and ordered write queue per actual storage facility. */
class IssuedReceiptLedgers extends Service {
  private readonly stores = new Map<DomainFacility, SharedReceiptStore>()
  private stopping = false

  constructor(ctx: Context) {
    super(ctx, 'episodeIssuedReceiptLedgers')
    ctx.effect(() => async () => {
      this.stopping = true
      await Promise.all([...this.stores].map(([storage, store]) => this.close(storage, store)))
    })
  }

  private open(consumer: Context, storage: DomainFacility): SharedReceiptStore {
    const ready = Promise.withResolvers<Awaited<ReturnType<typeof createReceiptStore>>>()
    const store: SharedReceiptStore = { ready: ready.promise, users: 0, retired: false, dispose: () => owner.dispose() }
    this.stores.set(storage, store)
    // Join only the consumer's storage realm; its sandbox policy remains consumer-owned.
    const label = consumer[Context.isolate].storageDomain
    const root = this.ctx.isolate('storageDomain', label)
    const owner = root.inject(['storageDomain'], async (scope) => {
      // A storage reload never resurrects leases bound to the previous domain.
      if (store.retired) return
      await scope.effect(async () => {
        const opened = await createReceiptStore(scope, storage)
        ready.resolve(opened)
        return async () => { store.retired = true; await opened.close() }
      })
    })
    // A disposed or superseded inject can settle without ever running its callback.
    // Join its real lifecycle so an acquiring consumer is not left waiting for a nonexistent open.
    void owner.await().then(() => { ready.reject(new CordisError('INACTIVE_EFFECT')) }, (error: unknown) => { ready.reject(error) })
    return store
  }

  private close(storage: DomainFacility, store: SharedReceiptStore): Promise<void> {
    store.retired = true
    // Publish the close barrier before disposal events can reenter acquisition.
    return store.closing ??= Promise.resolve().then(() => store.dispose()).then(() => {
      // Acquisition cannot replace this entry until this exact close barrier settles.
      this.stores.delete(storage)
    })
  }

  /** Acquire a policy-bound lease; the last consumer drains and closes before a replacement opens. */
  async acquire(consumer: Context, storage: DomainFacility): Promise<IssuedReceiptLedger> {
    consumer.fiber.assertActive()
    this.ctx.fiber.assertActive()
    if (this.stopping || consumer.get('storageDomain') !== storage) throw new CordisError('INACTIVE_EFFECT')
    let store = this.stores.get(storage)
    if (store?.retired || store?.closing !== undefined) {
      await this.close(storage, store)
      return await this.acquire(consumer, storage)
    }
    store ??= this.open(consumer, storage)
    const shared = store
    shared.users++
    let active = true
    const release = async () => {
      if (!active) return
      active = false
      if (--shared.users === 0) await this.close(storage, shared)
    }
    try {
      consumer.effect(() => release)
      const opened = await shared.ready
      consumer.fiber.assertActive()
      this.ctx.fiber.assertActive()
      const available = () => active && !this.stopping && !shared.retired && consumer.get('storageDomain') === storage
      if (!available()) throw new CordisError('INACTIVE_EFFECT')
      return opened.bind(consumer, available)
    } catch (error) {
      // Registration can be cancelled before the first await; observe its abandoned open as release drains it.
      void shared.ready.catch(() => undefined)
      await release()
      throw error
    }
  }
}

/**
 * Lease the Host ledger shared by consumers of the same storage facility.
 * @param ctx - Consumer scope; without storage, evidence remains Session-local. Its policy governs every access.
 * @returns The lease, or undefined without Host storage. Disposal drains and closes only after the last lease ends.
 */
export async function openIssuedReceiptLedger(ctx: Context): Promise<IssuedReceiptLedger | undefined> {
  const storage = ctx.get('storageDomain')
  if (storage === undefined) return undefined
  const owner = ctx.root.get('episodeIssuedReceiptLedgers') ?? new IssuedReceiptLedgers(ctx.root)
  return await owner.acquire(ctx, storage)
}

/**
 * Mirror the receipts one projection accepts into the ledger as Session events commit.
 * @param ctx - Host scope that receives every Session's committed events.
 * @param ledger - Destination; undefined leaves evidence Session-local.
 * @param kind - Evidence family stored with each record.
 * @param issued - Reads the projection's current receipts for one Session; `false` marks an unusable key.
 */
export function mirrorIssuedReceipts(ctx: Context, ledger: IssuedReceiptLedger | undefined, kind: string,
  issued: (session: Session) => Readonly<Record<string, unknown>>): void {
  if (ledger === undefined) return
  const seen = new WeakMap<Session, Readonly<Record<string, unknown>>>()
  ctx.on('session/event', (session) => {
    let current: Readonly<Record<string, unknown>>
    try { current = issued(session) } catch { return }
    const previous = seen.get(session)
    if (previous === current) return
    seen.set(session, current)
    for (const [key, value] of Object.entries(current)) {
      if (previous?.[key] !== value) ledger.record(session, kind, key, value)
    }
  })
}
