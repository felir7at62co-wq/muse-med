/** Project-scoped reservations for ordinary cloud HD orders. Amounts are exact millionths of CNY. */
import { createHash } from 'node:crypto'
import type { BudgetApproval, BudgetDecision } from './budget.ts'
import type { JubianLedgerRecord } from './ledger.ts'
import type { UpscaleBatchBudget } from './types.ts'

/** One provider order read back against its original source task. */
export interface UpscaleCharge {
  source_task_id: number
  order_id: string
  actual_cny: string | null
  reserved_cny?: string
  ledger_key?: string
}

/** Approved source tasks and all observations retained for their HD orders. */
export interface UpscaleBatch {
  limit_cny: string
  source_task_ids: number[]
  charges?: UpscaleCharge[]
  note?: string
  authorization_history?: (BudgetApproval & { limit_cny: string; at: string })[]
}

/** Saved upscale batches keyed first by decimal project ID and then by batch ID. */
export type UpscaleBatches = Record<string, Record<string, UpscaleBatch>>

const scale = 1_000_000n
const numericId = /^[1-9]\d{0,15}$/u
const safeBatch = /^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,127}$/u

function money(value: unknown): bigint {
  if (typeof value !== 'string' || !/^\d{1,12}(?:\.\d{1,6})?$/u.test(value)) throw new Error('高清金额须为非负、最多六位小数的人民币金额')
  const [yuan, fraction = ''] = value.split('.')
  return BigInt(yuan as string) * scale + BigInt(fraction.padEnd(6, '0'))
}
function amount(value: bigint): string {
  const digits = (value % scale).toString().padStart(6, '0').replace(/0{1,4}$/u, '')
  return (value / scale).toString() + '.' + digits
}

function dictionary(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid HD batch object')
  return value as Record<string, unknown>
}

/** Validate saved and newly constructed batch documents using identical identity and accounting rules.
 * @param value - The optional authorization.json upscale_batches table.
 * @returns A validated project-to-batches index.
 */
export function parseUpscaleBatches(value: unknown): UpscaleBatches {
  const index = dictionary(value)
  for (const [project, batches] of Object.entries(index)) {
    if (!numericId.test(project)) throw new Error('Invalid HD project ID')
    const sourceIds = new Set<number>(), orders = new Set<string>(), claimed = new Set<string>()
    for (const [id, raw] of Object.entries(dictionary(batches))) {
      if (!safeBatch.test(id) || Object.hasOwn(Object.prototype, id)) throw new Error('Invalid HD batch ID')
      const batch = dictionary(raw)
      money(batch.limit_cny)
      if (batch.authorization_history !== undefined && !Array.isArray(batch.authorization_history)) throw new Error('Invalid HD authorization history')
      if (!Array.isArray(batch.source_task_ids) || !batch.source_task_ids.length) throw new Error('HD source tasks required')
      for (const source of batch.source_task_ids as unknown[]) {
        if (typeof source !== 'number' || !Number.isSafeInteger(source) || source <= 0 || sourceIds.has(source)) {
          throw new Error('Invalid or overlapping HD source tasks')
        }
        sourceIds.add(source)
      }
      const charges = batch.charges === undefined ? [] : batch.charges
      if (!Array.isArray(charges)) throw new Error('Invalid HD charge receipts')
      for (const item of charges as unknown[]) {
        const order = dictionary(item)
        if (!batch.source_task_ids.includes(order.source_task_id) || typeof order.order_id !== 'string'
          || !numericId.test(order.order_id) || !Number.isSafeInteger(Number(order.order_id)) || orders.has(order.order_id)) {
          throw new Error('Invalid or duplicated HD order')
        }
        orders.add(order.order_id)
        if (order.actual_cny !== null) money(order.actual_cny)
        if (order.reserved_cny !== undefined) money(order.reserved_cny)
        if (order.ledger_key !== undefined) {
          if (typeof order.ledger_key !== 'string' || !order.ledger_key.trim() || claimed.has(order.ledger_key)) throw new Error('Invalid HD ledger key')
          claimed.add(order.ledger_key)
        }
      }
    }
  }
  return index as UpscaleBatches
}

/** Merge provider observations without freeing an unsettled reservation or deleting a paid receipt.
 * @param previous - Recorded observations for this batch.
 * @param observed - Fresh provider evidence.
 * @returns One observation per order.
 */
export function mergeCharges(previous: readonly UpscaleCharge[], observed: readonly UpscaleCharge[]): UpscaleCharge[] {
  const orders = new Map(previous.map(row => [row.order_id, row]))
  for (const row of observed) {
    const old = orders.get(row.order_id)
    if (old && (old.source_task_id !== row.source_task_id || (old.ledger_key && row.ledger_key && old.ledger_key !== row.ledger_key)
      || (old.actual_cny !== null && row.actual_cny !== null && money(old.actual_cny) !== money(row.actual_cny)))) {
      throw new Error('Conflicting provider evidence for the same HD order')
    }
    const next = { ...old, ...row, actual_cny: row.actual_cny ?? old?.actual_cny ?? null }
    if (old?.reserved_cny !== undefined && row.reserved_cny !== undefined && money(old.reserved_cny) > money(row.reserved_cny)) {
      next.reserved_cny = old.reserved_cny
    }
    orders.set(row.order_id, next)
  }
  return [...orders.values()]
}

/** Match a local intent to a read-back cloud order only if the original accepted response bytes match.
 * The exact legacy envelope is intentionally narrow. A changed response shape, a guessed key or a name cannot transfer spend.
 * @param project - Original project.
 * @param batches - Independently verified cloud orders for the approved sources.
 * @param records - Local immutable payment journal.
 * @returns The original intent per cloud order; null marks conflicting local claims.
 */
export function upscaleReceiptLinks(project: number, batches: Record<string, UpscaleBatch>,
  records: readonly JubianLedgerRecord[]): Map<string, JubianLedgerRecord | null> {
  const byDigest = new Map<string, JubianLedgerRecord | null>()
  for (const row of records) {
    if (row.script_id === project && row.method === 'video_upscale' && row.outcome === 'accepted' && row.response_sha256) {
      byDigest.set(row.response_sha256, byDigest.has(row.response_sha256) ? null : row)
    }
  }
  const links = new Map<string, JubianLedgerRecord | null>()
  for (const [batchId, batch] of Object.entries(batches)) {
    for (const order of batch.charges ?? []) {
      // The caller independently resolves this order against the source result on the provider.
      const receipt = { msg: '操作成功', code: 200, data: { taskId: Number(order.order_id), taskType: 20, resultList: null } }
      const digest = 'sha256:' + createHash('sha256').update(JSON.stringify(receipt)).digest('hex')
      const row = byDigest.get(digest)
      if (row === undefined) continue
      const matches = row && (!order.ledger_key || row.idempotency_key === order.ledger_key)
        && (!row.upscale_batch_id || row.upscale_batch_id === batchId)
        && (row.upscale_source_task_id === undefined || row.upscale_source_task_id === order.source_task_id)
      links.set(order.order_id, matches ? row : null)
    }
  }
  return links
}

/** Read exact settled cost and reservations without inferring a charge from an accepted submission.
 * @param project - Project identity.
 * @param id - Authorized batch.
 * @param batch - Persisted configuration and provider receipts.
 * @param records - Original local ledger.
 * @returns The balances of this funding scope only.
 */
export function upscaleBalance(project: number, id: string, batch: UpscaleBatch,
  records: readonly JubianLedgerRecord[]): UpscaleBatchBudget {
  const limit = money(batch.limit_cny)
  let actual = 0n, reserved = 0n, complete = true
  const linked = new Set<string>()
  const receipts = upscaleReceiptLinks(project, { [id]: batch }, records)
  for (const charge of batch.charges ?? []) {
    const previous = receipts.get(charge.order_id)
    const record = previous ?? records.find(row => row.idempotency_key === charge.ledger_key)
    if (previous === null) complete = false
    if (!previous && charge.ledger_key && !(record?.script_id === project && record.method === 'video_upscale'
      && record.upscale_source_task_id === charge.source_task_id && record.upscale_batch_id === id)) complete = false
    if (record) linked.add(record.idempotency_key)
    if (charge.actual_cny !== null) actual += money(charge.actual_cny)
    else {
      const localQuote = record?.quote_unit === 'CNY' ? record.quoted_amount : null
      const observed = charge.reserved_cny
      if (!observed && !localQuote) complete = false
      else {
        const provider = money(observed ?? '0'), local = money(localQuote ?? '0')
        const hold = provider > local ? provider : local
        if (hold === 0n) complete = false
        reserved += hold
      }
    }
  }
  for (const row of records) {
    if (row.script_id !== project || row.upscale_batch_id !== id || row.outcome === 'not_sent' || linked.has(row.idempotency_key)) continue
    if (row.method !== 'video_upscale' || !batch.source_task_ids.includes(row.upscale_source_task_id as number)
      || row.quote_unit !== 'CNY' || row.quoted_amount === null) complete = false
    else {
      const hold = money(row.quoted_amount)
      if (hold === 0n) complete = false
      reserved += hold
    }
  }
  const left = limit - actual - reserved
  return { batch_id: id, limit_cny: batch.limit_cny, source_task_ids: batch.source_task_ids,
    actual_cny: amount(actual), reserved_cny: amount(reserved), remaining_cny: complete ? amount(left > 0n ? left : 0n) : null,
    accounting_complete: complete }
}

/** Check a single source reservation under the ledger writer lock.
 * @param batches - Explicit scoped funding on this project.
 * @param project - Original provider project.
 * @param source - Original media task, resolved by the paid adapter.
 * @param records - Durable local intents.
 * @param quote - Current HD quote.
 * @param count - Number of operations requested.
 * @returns Authorization or a recoverable refusal.
 */
export function checkUpscale(batches: Record<string, UpscaleBatch>, project: number, source: number | undefined,
  records: readonly JubianLedgerRecord[], quote: { amount?: string | undefined; unit?: string | undefined } | undefined,
  count: number): BudgetDecision {
  const refused = (reason: string): BudgetDecision => ({ status: 'refused', reason, settledCents: 0, reservedCents: 0 })
  const pair = Object.entries(batches).find(([, batch]) => batch.source_task_ids.some(id => id === source))
  if (!pair || count !== 1) return refused('当前高清来源或渠道不在已授权的专项范围内。')
  const [id, batch] = pair
  const balance = upscaleBalance(project, id, batch, records)
  if (balance.remaining_cny === null) return refused('高清专项有未定额订单，先查原订单及预留。')
  if (batch.charges?.some(order => order.source_task_id === source)
    || records.some(row => row.script_id === project && row.upscale_source_task_id === source && row.outcome !== 'not_sent')) {
    return refused('原视频已有高清单或收费预留，请沿原单查进度和结果。')
  }
  if (quote?.unit !== 'CNY' || !quote.amount || money(quote.amount) <= 0n) return refused('高清专项缺少正数人民币报价。')
  if (money(quote.amount) > money(balance.remaining_cny)) {
    const reason = '高清报价超过专项剩余额度 ' + balance.remaining_cny + ' 元。'
    if (money(balance.reserved_cny) === 0n) return refused(reason)
    const acceptedHold = records.some((row) => {
      const original = row.upscale_source_task_id
      return row.script_id === project && row.method === 'video_upscale' && row.upscale_batch_id === id
        && row.outcome === 'accepted' && original !== undefined && batch.source_task_ids.includes(original)
        && row.quote_unit === 'CNY' && row.quoted_amount !== null && money(row.quoted_amount) > 0n
        && !batch.charges?.some(charge => charge.source_task_id === original && charge.actual_cny !== null)
    })
    if (!acceptedHold) return refused(reason)
    const refresh = { action: 'refresh_upscale_batch', script_id: project, batch_id: id }
    return { ...refused(reason + `可用 jubian_budget ${JSON.stringify(refresh)} 核对本批原单，再沿原幂等键重试。`),
      upscaleBatchId: id, upscaleBalance: balance }
  }
  return { status: 'authorized', reason: '', chargedAmount: quote.amount, chargedUnit: 'CNY',
    settledCents: 0, reservedCents: 0, upscaleBatchId: id, upscaleBalance: balance }
}
