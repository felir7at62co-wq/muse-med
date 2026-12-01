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
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-session-projection'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { VideoSourceQaVerifier } from '@deepseek-ai/dsh-tool-video-inspect/source-qa'
import { z, type ZodType } from 'zod'

type Session = NonNullable<Parameters<VideoSourceQaVerifier>[0]>

const entrySchema = z.object({
  kind: z.string().min(1), key: z.string().min(1), value: z.unknown(), recordedAt: z.number().int().nonnegative(),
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
   * @param kind - Evidence family, e.g. the projection key.
   * @param key - The projection's own lookup key for this receipt.
   * @param value - The accepted receipt.
   */
  record(kind: string, key: string, value: unknown): void
  /**
   * Read a receipt any Session issued, validated by the caller's schema.
   * @param kind - Evidence family.
   * @param key - The projection's lookup key.
   * @param schema - The projection's receipt schema.
   * @returns The stored receipt, or undefined when none was issued or it no longer validates.
   */
  read<V>(kind: string, key: string, schema: ZodType<V>): V | undefined
}

function recordId(kind: string, key: string): string {
  return createHash('sha256').update(JSON.stringify([kind, key])).digest('hex')
}

/**
 * Open the ledger in Host storage.
 * @param ctx - Host scope; without a storage domain service evidence stays Session-local as before.
 * @returns The ledger, or undefined when Host storage is unavailable.
 */
export async function openIssuedReceiptLedger(ctx: Context): Promise<IssuedReceiptLedger | undefined> {
  const storage = ctx.get('storageDomain')
  if (storage === undefined) return undefined
  const domain = await storage.open(issuedReceiptsDomain)
  const table = domain.table('receipts')
  let tail: Promise<void> = Promise.resolve()
  ctx.effect(() => async () => {
    await tail
    await domain.close()
  })
  const prune = async (): Promise<void> => {
    const size = [...table.keys()].length
    if (size <= ISSUED_RECEIPT_LIMIT) return
    const oldest = [...table.entries()].sort(([, a], [, b]) => a.recordedAt - b.recordedAt).slice(0, size - ISSUED_RECEIPT_LIMIT)
    for (const [id] of oldest) await table.delete(id)
  }
  return {
    record(kind, key, value) {
      const id = recordId(kind, key)
      const previous = table.get(id)
      if (previous !== undefined && JSON.stringify(previous.value) === JSON.stringify(value)) return
      // A failed write only keeps this receipt Session-local, as before the ledger existed.
      tail = tail.then(() => table.put(id, { kind, key, value, recordedAt: Date.now() })).then(prune).catch(() => undefined)
    },
    read(kind, key, schema) {
      const parsed = schema.safeParse(table.get(recordId(kind, key))?.value)
      return parsed.success ? parsed.data : undefined
    },
  }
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
      if (value !== false && previous?.[key] !== value) ledger.record(kind, key, value)
    }
  })
}
