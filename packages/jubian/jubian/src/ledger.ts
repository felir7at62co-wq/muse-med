/**
 * The write-path ledger: one append-only NDJSON record per paid or
 * state-changing call, written in two phases.
 *
 * The intent line lands before the request leaves; the settle line lands after
 * the response is read. A record with an intent and no settle line is exactly
 * the unknown state a timeout produces, and it is the only way to answer "did
 * that charge actually happen?" without guessing. A repeated idempotency key
 * never sends a second request.
 *
 * Later lines attach the provider tasks a request created (`task`) and the actual
 * charge each finished task's row states (`billed`). Readers that do not know a
 * phase skip its lines, so older readers keep the quoted amounts.
 */
import { appendFile, mkdir, readdir, readFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { JubianError } from './error.ts'
import { withLedgerQueue } from './claim-queue.ts'
/** Per-process suffix for record identities created in the same millisecond. */
let recordCounter = 0

/** The write methods this ledger can record. */
export type JubianLedgerMethod =
  | 'document_upload'
  | 'manuscript_register'
  | 'project_create'
  | 'project_share'
  | 'pool_claim'
  | 'image_generate'
  | 'asset_register'
  | 'storyboard_save'
  | 'storyboard_remove'
  | 'storyboard_model_settings'
  | 'storyboard_create'
  | 'storyboard_generate'
  | 'storyboard_select_assets'
  | 'storyboard_native_submit'
  | 'erase_subtitle'
  | 'video_upscale'
  | 'video_task_retry'
  | 'video_task_execute'
  | 'video_task_terminate'
  | 'confirm_casting'
  | 'asset_remove'
  | 'asset_folder_create'
  | 'asset_move'
  | 'asset_rename'

/** A durable record of one write attempt. */
export interface JubianLedgerRecord {
  /** Monotonic per-process record identity. */
  record_id: string
  /** Set on the intent line; the settle line repeats it. */
  idempotency_key: string
  /** Tool method that produced this attempt. */
  method: JubianLedgerMethod
  /** Project the attempt belongs to, or null when the caller stated none. */
  script_id: number | null
  /** ISO timestamp of the intent line. */
  at: string
  /** Canonical hash of the request body. */
  request_sha256: string
  /** Related native video task IDs observed before dispatch; absent on older intents. */
  before_task_ids?: string[]
  /** Absolute frozen preview retained for original-key recovery; absent on older intents. */
  video_preview_path?: string
  /** Direct payer and approval digests, absent on historical and gateway records. */
  direct_payment?: { payer: string; approval: string }
  /** Accepted quote or operator estimate reserved before the request. */
  quoted_amount: string | null
  /** Currency unit of the accepted reservation, when one was available. */
  quote_unit: string | null
  /** Catalogue standard the quote came from. */
  quote_standard_id: number | null
  /** When the quote was observed. */
  quote_observed_at: string | null
  /** Response status, filled by the settle line. */
  http_status: number | null
  /** Application envelope code, filled by the settle line. */
  application_code: number | null
  /** Response body hash, filled by the settle line. */
  response_sha256: string | null
  /**
   * Accepted, unresolved, proven not sent, or awaiting settlement. A video submission 剧变 refused for an insufficient
   * balance turns `not_sent` once {@link JubianLedger.clearBalanceRefusal} records that it created no task.
   */
  outcome: 'accepted' | 'unknown' | 'not_sent' | null
  /** Present while the latest settlement was 剧变's explicit refusal for an insufficient account balance. */
  refusal?: 'insufficient_balance'
  /** Provider tasks this request created, once identified; absent until the first one is. */
  task_ids?: number[]
  /** Actual charges read from those tasks' rows, at most one per task; absent until the first is read. */
  task_charges?: JubianLedgerTaskCharge[]
}

/** One provider task's actual charge, as its task row states it. */
export interface JubianLedgerTaskCharge {
  /** Provider task the charge belongs to. */
  task_id: number
  /** The row's `real_cost`: a nonnegative CNY decimal string. */
  amount: string
  /** When the row was read. */
  observed_at: string
}

/** One finished task's actual charge offered to {@link JubianLedger.recordTaskCharges}. */
export interface JubianTaskCost {
  /** The task row's project. A direct charge requires this match. */
  script_id?: number | null
  /** Provider task ID. */
  task_id: number
  /** The row's `real_cost`: a nonnegative CNY decimal string. */
  amount: string
}

/** A request's actual charge, summed over every task it created. */
export interface JubianActualCharge {
  /** Nonnegative CNY decimal string. */
  amount: string
  unit: 'CNY'
  /** Tasks the amount covers. */
  task_ids: number[]
}

const DECIMAL = /^[0-9]+(\.[0-9]+)?$/u

function positiveTaskId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/**
 * Add decimal strings without floating-point rounding.
 * @param amounts - Nonnegative decimal strings.
 * @returns Their sum, with as many fraction digits as the longest input.
 */
function sumDecimals(amounts: readonly string[]): string {
  const places = Math.max(0, ...amounts.map(amount => amount.split('.')[1]?.length ?? 0))
  const total = amounts.reduce((sum, amount) => {
    const [whole, fraction = ''] = amount.split('.') as [string, string?]
    return sum + BigInt(whole + fraction.padEnd(places, '0'))
  }, 0n)
  if (places === 0) return total.toString()
  const digits = total.toString().padStart(places + 1, '0')
  return `${digits.slice(0, -places)}.${digits.slice(-places)}`
}

/**
 * A request's actual charge, once every task it created has a charge read from its row.
 * @param record - One folded ledger record.
 * @returns The summed CNY charge and the tasks it covers; undefined while no task is known or one has no charge yet.
 */
export function actualCharge(record: JubianLedgerRecord): JubianActualCharge | undefined {
  const taskIds = record.task_ids ?? []
  const amounts = taskIds.map(id => record.task_charges?.find(charge => charge.task_id === id)?.amount)
  if (taskIds.length === 0 || amounts.some(amount => amount === undefined)) return undefined
  return { amount: sumDecimals(amounts as string[]), unit: 'CNY', task_ids: [...taskIds] }
}

/** What one `begin` call needs. */
export interface JubianLedgerBegin {
  idempotencyKey: string
  method: JubianLedgerMethod
  requestSha256: string
  /** Related native video task IDs observed before dispatch. */
  beforeTaskIds?: string[]
  /** Absolute frozen preview retained for original-key recovery. */
  videoPreviewPath?: string
  /** Direct operation identity and one approved scope, without login data. */
  directPayment?: NonNullable<JubianLedgerRecord['direct_payment']>
  scriptId?: number
  quotedAmount?: string
  quoteUnit?: string
  quoteStandardId?: number
  quoteObservedAt?: string
  /** Number taken beforehand with `reserveRecordNumbers`, so the record id follows submission order. */
  recordNumber?: number
}

/** What one `settle` call records. */
export interface JubianLedgerSettlement {
  httpStatus: number | null
  applicationCode: number | null
  responseSha256: string | null
  outcome: 'accepted' | 'unknown'
  /** Set when 剧变 answered with an explicit refusal for an insufficient account balance; the outcome stays `unknown`. */
  refusal?: 'insufficient_balance'
}

/**
 * Trusted Host evidence that one native video submission 剧变 refused for an insufficient balance created no task: two
 * complete, equal task-list reads taken after the refusal show no new task related to its storyboard and none matching
 * its package.
 */
export interface JubianLedgerRefusalClearance {
  /** Exact identity of the existing intent. */
  recordId: string
  /** Exact idempotency key of the existing intent. */
  idempotencyKey: string
  /** Method repeated from the intent; only `storyboard_native_submit` is recoverable this way. */
  method: JubianLedgerMethod
  /** Exact request-body hash repeated from the intent. */
  requestSha256: string
  /** Trusted Host actor that read the task lists. */
  actor: string
  /** Hash of the task-list evidence the clearance rests on. */
  reconciliationEvidenceSha256: string
}

/** Evidence required to consume one balance-refusal clearance; each clearance is consumed at most once. */
export interface JubianLedgerRefusalResumeEvidence {
  recovery: 'balance_refusal'
  /** Exact identity of the intent being resumed. */
  recordId: string
  /** Actor recorded by the clearance. */
  actor: string
  /** Reconciliation-evidence hash recorded by the clearance. */
  reconciliationEvidenceSha256: string
}

/** Trusted Host evidence that an unresolved image request stopped before dispatch. */
export interface JubianLedgerPreDispatchAbort {
  /** Exact identity of the existing intent. */
  recordId: string
  /** Exact idempotency key of the existing intent. */
  idempotencyKey: string
  /** Method repeated from the intent; only `image_generate` is recoverable. */
  method: JubianLedgerMethod
  /** Exact request-body hash repeated from the intent. */
  requestSha256: string
  /** Trusted Host actor that observed the abort. */
  actor: string
  /** Hash of the guard evidence that stopped dispatch. */
  guardEvidenceSha256: string
  /** Hash of the read-only reconciliation evidence showing no remote request. */
  reconciliationEvidenceSha256: string
}

/** Evidence required to consume one pre-dispatch abort exactly once. */
export interface JubianLedgerResumeEvidence {
  /** Exact identity of the intent being resumed. */
  recordId: string
  /** Trusted Host actor recorded by the pre-dispatch abort. */
  actor: string
  /** Exact guard-evidence hash recorded by the pre-dispatch abort. */
  guardEvidenceSha256: string
  /** Exact reconciliation-evidence hash recorded by the pre-dispatch abort. */
  reconciliationEvidenceSha256: string
}

/** The verdict of a `begin`: a fresh intent, or an existing record that must not be re-sent. */
export interface JubianLedgerBeginResult {
  /** True when the key was already recorded, so nothing was or should be sent. */
  replayed: boolean
  /** The record as the ledger now holds it. */
  record: JubianLedgerRecord
}

/**
 * How a paid call is gated for a project with no saved entry in `<ledger>/authorization.json`.
 *
 * `refuse` is manual authorization: the call is refused until a person saves that project's budget.
 * `uncapped` sends the call without a ceiling; it still needs a positive CNY quote or estimate, which
 * the ledger records. A saved project entry is enforced as that project's ceiling under either policy.
 */
export type UnbudgetedProjectPolicy = 'refuse' | 'uncapped'

/** Where one ledger keeps its records. */
export interface JubianLedgerOptions {
  /** Directory holding the per-day NDJSON files. */
  root: string
  /**
   * Policy for projects without a saved budget, read at each paid claim and budget read.
   * Absent means `refuse`.
   */
  unbudgetedProjects?: () => UnbudgetedProjectPolicy
  /** In direct mode, identify the live payer before recovering an existing order. */
  directPayer?: () => Promise<string>
}

/** One folded record and the recovery events that affect future transitions. */
interface FoldedLedgerRecord {
  record: JubianLedgerRecord | undefined
  preDispatchAbort: JubianLedgerPreDispatchAbort | undefined
  resumed: boolean
  /** The latest balance-refusal clearance, and whether a resume consumed it. */
  refusalClearance: JubianLedgerRefusalClearance | undefined
  refusalResumed: boolean
}

function sameIntentIdentity(record: JubianLedgerRecord, line: Record<string, unknown>): boolean {
  return line.record_id === record.record_id
    && line.idempotency_key === record.idempotency_key
    && line.method === record.method
    && line.request_sha256 === record.request_sha256
}

function clearanceEvidence(line: Record<string, unknown>): JubianLedgerRefusalClearance | undefined {
  if (typeof line.record_id !== 'string' || typeof line.idempotency_key !== 'string'
    || typeof line.method !== 'string' || typeof line.request_sha256 !== 'string'
    || typeof line.actor !== 'string' || typeof line.reconciliation_evidence_sha256 !== 'string') return undefined
  return { recordId: line.record_id, idempotencyKey: line.idempotency_key, method: line.method as JubianLedgerMethod,
    requestSha256: line.request_sha256, actor: line.actor, reconciliationEvidenceSha256: line.reconciliation_evidence_sha256 }
}

function recoveryEvidence(line: Record<string, unknown>): JubianLedgerPreDispatchAbort | undefined {
  if (typeof line.record_id !== 'string' || typeof line.idempotency_key !== 'string'
    || typeof line.method !== 'string' || typeof line.request_sha256 !== 'string'
    || typeof line.actor !== 'string' || typeof line.guard_evidence_sha256 !== 'string'
    || typeof line.reconciliation_evidence_sha256 !== 'string') return undefined
  return { recordId: line.record_id, idempotencyKey: line.idempotency_key,
    method: line.method as JubianLedgerMethod, requestSha256: line.request_sha256, actor: line.actor,
    guardEvidenceSha256: line.guard_evidence_sha256,
    reconciliationEvidenceSha256: line.reconciliation_evidence_sha256 }
}

/**
 * Read one record and its recovery state from parsed NDJSON lines.
 * @param lines - Parsed NDJSON lines in append order.
 * @returns The merged record and its recovery state.
 */
function foldState(lines: Record<string, unknown>[]): FoldedLedgerRecord {
  let record: JubianLedgerRecord | undefined
  let preDispatchAbort: JubianLedgerPreDispatchAbort | undefined
  let resumed = false
  let refusalClearance: JubianLedgerRefusalClearance | undefined
  let refusalResumed = false
  for (const line of lines) {
    const payment = line.direct_payment
    if (line.phase === 'begin' || line.phase === 'resume') {
      if (payment !== undefined && (!payment || typeof payment !== 'object'
        || !('payer' in payment) || typeof payment.payer !== 'string' || !/^[a-f0-9]{64}$/u.test(payment.payer)
        || !('approval' in payment) || typeof payment.approval !== 'string' || !/^[a-f0-9]{64}$/u.test(payment.approval))) {
        throw new JubianError('CONTRACT_CHANGED', 'Invalid direct payment identity')
      }
      if (line.phase === 'resume' && ((payment as JubianLedgerRecord['direct_payment'])?.payer !== record?.direct_payment?.payer)) {
        throw new JubianError('CONTRACT_CHANGED', 'Direct payment identity changed before resume')
      }
    }
    if (line.phase === 'begin') {
      const beforeTaskIds = line.before_task_ids
      const previewPath = line.video_preview_path
      if (beforeTaskIds !== undefined && (!Array.isArray(beforeTaskIds)
        || !beforeTaskIds.every((id: unknown): id is string => typeof id === 'string' && id.trim().length > 0))) {
        throw new Error('Jubian ledger: invalid pre-dispatch task IDs')
      }
      if (previewPath !== undefined && (typeof previewPath !== 'string' || !isAbsolute(previewPath))) {
        throw new Error('Jubian ledger: invalid video preview path')
      }
      record = {
        record_id: String(line.record_id), idempotency_key: String(line.idempotency_key),
        method: line.method as JubianLedgerMethod,
        script_id: typeof line.script_id === 'number' ? line.script_id : null,
        at: String(line.at), request_sha256: String(line.request_sha256),
        ...(beforeTaskIds === undefined ? {} : { before_task_ids: beforeTaskIds }),
        ...(previewPath === undefined ? {} : { video_preview_path: previewPath }),
        ...(payment === undefined ? {} : { direct_payment: payment as NonNullable<JubianLedgerRecord['direct_payment']> }),
        quoted_amount: (line.quoted_amount as string | null) ?? null,
        quote_unit: (line.quote_unit as string | null) ?? null,
        quote_standard_id: (line.quote_standard_id as number | null) ?? null,
        quote_observed_at: (line.quote_observed_at as string | null) ?? null,
        http_status: null, application_code: null, response_sha256: null, outcome: null,
      }
      preDispatchAbort = undefined
      resumed = false
      refusalClearance = undefined
      refusalResumed = false
    } else if (line.phase === 'settle' && record !== undefined && record.outcome !== 'not_sent'
      && record.idempotency_key === line.idempotency_key
      && (line.outcome === 'accepted' || line.outcome === 'unknown')) {
      const { refusal: _earlier, ...settled } = record
      record = { ...settled, http_status: line.http_status as number | null,
        application_code: line.application_code as number | null,
        response_sha256: line.response_sha256 as string | null, outcome: line.outcome,
        ...(line.outcome === 'unknown' && line.refusal === 'insufficient_balance' ? { refusal: 'insufficient_balance' as const } : {}) }
    } else if (line.phase === 'balance_refusal_cleared' && record !== undefined
      && record.method === 'storyboard_native_submit' && record.outcome === 'unknown'
      && record.refusal === 'insufficient_balance' && (refusalClearance === undefined || refusalResumed)
      && sameIntentIdentity(record, line)) {
      const evidence = clearanceEvidence(line)
      if (evidence !== undefined) {
        refusalClearance = evidence
        refusalResumed = false
        record = { ...record, outcome: 'not_sent' }
      }
    } else if (line.phase === 'resume' && line.recovery === 'balance_refusal' && record !== undefined
      && refusalClearance !== undefined && !refusalResumed && record.outcome === 'not_sent' && sameIntentIdentity(record, line)
      && line.actor === refusalClearance.actor
      && line.reconciliation_evidence_sha256 === refusalClearance.reconciliationEvidenceSha256
      && line.script_id === record.script_id && line.quoted_amount === record.quoted_amount
      && line.quote_unit === record.quote_unit && line.quote_standard_id === record.quote_standard_id) {
      const { refusal: _cleared, ...resumedRecord } = record
      record = { ...resumedRecord,
        ...(payment === undefined ? {} : { direct_payment: payment as NonNullable<JubianLedgerRecord['direct_payment']> }),
        quote_observed_at: typeof line.quote_observed_at === 'string' ? line.quote_observed_at : record.quote_observed_at,
        http_status: null, application_code: null, response_sha256: null, outcome: null }
      refusalResumed = true
    } else if (line.phase === 'pre_dispatch_abort' && record !== undefined && preDispatchAbort === undefined
      && record.method === 'image_generate' && record.outcome === 'unknown'
      && record.http_status === null && record.application_code === null && record.response_sha256 === null
      && sameIntentIdentity(record, line)) {
      const evidence = recoveryEvidence(line)
      if (evidence !== undefined) {
        preDispatchAbort = evidence
        record = { ...record, outcome: 'not_sent' }
      }
    } else if (line.phase === 'resume' && line.recovery === undefined && record !== undefined && preDispatchAbort !== undefined && !resumed
      && record.outcome === 'not_sent' && sameIntentIdentity(record, line)
      && line.actor === preDispatchAbort.actor
      && line.guard_evidence_sha256 === preDispatchAbort.guardEvidenceSha256
      && line.reconciliation_evidence_sha256 === preDispatchAbort.reconciliationEvidenceSha256
      && line.script_id === record.script_id && line.quoted_amount === record.quoted_amount
      && line.quote_unit === record.quote_unit && line.quote_standard_id === record.quote_standard_id) {
      record = { ...record,
        ...(payment === undefined ? {} : { direct_payment: payment as NonNullable<JubianLedgerRecord['direct_payment']> }),
        quote_observed_at: typeof line.quote_observed_at === 'string' ? line.quote_observed_at : record.quote_observed_at,
        http_status: null, application_code: null, response_sha256: null, outcome: null }
      resumed = true
    } else if (line.phase === 'task' && record !== undefined && line.record_id === record.record_id) {
      const taskIds = line.task_ids
      if (!Array.isArray(taskIds) || taskIds.length === 0 || !taskIds.every(positiveTaskId)) {
        throw new Error('Jubian ledger: invalid task IDs')
      }
      record = { ...record, task_ids: [...new Set([...(record.task_ids ?? []), ...taskIds])] }
    } else if (line.phase === 'billed' && record !== undefined && line.record_id === record.record_id) {
      const taskId = line.task_id
      if (!positiveTaskId(taskId) || !(record.task_ids ?? []).includes(taskId) || typeof line.amount !== 'string'
        || !DECIMAL.test(line.amount) || line.unit !== 'CNY' || typeof line.observed_at !== 'string') {
        throw new Error('Jubian ledger: invalid task charge')
      }
      record = { ...record, task_charges: [...(record.task_charges ?? []).filter(charge => charge.task_id !== taskId),
        { task_id: taskId, amount: line.amount, observed_at: line.observed_at }] }
    }
  }
  return { record, preDispatchAbort, resumed, refusalClearance, refusalResumed }
}

function fold(lines: Record<string, unknown>[]): JubianLedgerRecord | undefined {
  return foldState(lines).record
}

const SHA256 = /^(?:sha256:)?[a-f0-9]{64}$/u

function requireRecoveryEvidence(input: JubianLedgerPreDispatchAbort | JubianLedgerResumeEvidence): void {
  if (!input.recordId.trim() || !input.actor.trim() || !input.guardEvidenceSha256.trim()
    || !input.reconciliationEvidenceSha256.trim()) {
    throw new Error('Jubian ledger: recovery identity, actor and evidence hashes must be nonempty')
  }
  if (!SHA256.test(input.guardEvidenceSha256) || !SHA256.test(input.reconciliationEvidenceSha256)) {
    throw new Error('Jubian ledger: recovery evidence hashes must be SHA-256 digests')
  }
}

function requireClearanceEvidence(input: JubianLedgerRefusalClearance | JubianLedgerRefusalResumeEvidence): void {
  if (!input.recordId.trim() || !input.actor.trim()) throw new Error('Jubian ledger: clearance identity and actor must be nonempty')
  if (!SHA256.test(input.reconciliationEvidenceSha256)) throw new Error('Jubian ledger: clearance evidence hash must be a SHA-256 digest')
}

function sameResumeIntent(record: JubianLedgerRecord, input: JubianLedgerBegin): boolean {
  return input.idempotencyKey === record.idempotency_key
    && input.method === record.method
    && input.requestSha256 === record.request_sha256
    && (input.scriptId ?? null) === record.script_id
    && input.directPayment?.payer === record.direct_payment?.payer
    && (input.quotedAmount ?? null) === record.quoted_amount
    && (input.quoteUnit ?? null) === record.quote_unit
    && (input.quoteStandardId ?? null) === record.quote_standard_id
}

/** Append-only, two-phase ledger for paid and state-changing Jubian calls. */
export class JubianLedger {
  /** Directory holding this ledger's records; the budget file lives beside them. */
  readonly root: string
  /** Policy for projects without a saved budget; read at each paid claim and budget read. */
  readonly unbudgetedProjects: () => UnbudgetedProjectPolicy

  /** Direct account lookup, absent on a gateway ledger. */
  readonly directPayer: JubianLedgerOptions['directPayer']

  constructor(options: JubianLedgerOptions) {
    this.directPayer = options.directPayer
    this.root = resolve(options.root)
    this.unbudgetedProjects = options.unbudgetedProjects ?? (() => 'refuse')
  }

  /**
   * Do not reassign a direct order to a different login or infer ownership of an older unbound order.
   * @param record - Original request.
   * @param payer - Payer already checked for this operation, when available.
   */
  async assertPayer(record: JubianLedgerRecord, payer?: string): Promise<void> {
    if (!this.directPayer && payer === undefined && !record.direct_payment) return
    if (!record.direct_payment || record.direct_payment.payer !== (payer ?? await this.directPayer?.())) {
      throw new JubianError('PERMISSION_DENIED', '原单付款身份未核对，保留原记录，请使用原账号核对。')
    }
  }

  private fileFor(now: Date): string {
    return join(this.root, `${now.toISOString().slice(0, 10)}.ndjson`)
  }

  /**
   * Read every line whose intent carries this key.
   * @param idempotencyKey - Caller-supplied key.
   * @returns The merged record, or undefined when the key is new.
   */
  async find(idempotencyKey: string): Promise<JubianLedgerRecord | undefined> {
    return fold(await this.linesFor(idempotencyKey))
  }

  private async linesFor(idempotencyKey: string): Promise<Record<string, unknown>[]> {
    const matches: Record<string, unknown>[] = []
    for (const file of await this.files()) {
      for (const line of (await readFile(file, 'utf8')).split('\n')) {
        if (!line.trim()) continue
        const parsed = JSON.parse(line) as Record<string, unknown>
        if (parsed.idempotency_key === idempotencyKey) matches.push(parsed)
      }
    }
    return matches
  }

  /**
   * Persist the intent line, or replay the record an earlier call already wrote.
   * Claims are serialized across instances and local Host processes sharing this root.
   * @param input - Key, method and request identity.
   * @returns Whether this call replayed an existing record, and the record itself.
   */
  async begin(input: JubianLedgerBegin): Promise<JubianLedgerBeginResult> {
    return this.beginChecked(input.idempotencyKey, () => Promise.resolve(input))
  }

  /**
   * Check a fresh key and prepare its priced intent under the same root-wide queue.
   * A replay skips preparation, so a later cap cannot turn a prior request into a new send.
   * @param idempotencyKey - Key to check before preparing the intent.
   * @param prepare - Validates authorization and supplies the intent after reading current records.
   * @returns A fresh or replayed intent; a rejected preparation writes nothing.
   */
  async beginChecked(idempotencyKey: string, prepare: () => Promise<JubianLedgerBegin>): Promise<JubianLedgerBeginResult> {
    return await withLedgerQueue(this.root, async () => {
      const existing = await this.find(idempotencyKey)
      if (existing !== undefined) return { replayed: true, record: existing }
      const input = await prepare()
      if (input.idempotencyKey !== idempotencyKey) throw new Error('Jubian ledger: prepared key differs from claim')
      return this.appendIntent(input)
    })
  }

  /**
   * Reserve a whole priced batch before any request leaves this process.
   * The callback checks the aggregate budget inside the same root-wide queue.
   * Existing keys or a rejected callback append no intents; local Host processes share the writer lock.
   * @param idempotencyKeys - Distinct keys in input order.
   * @param prepare - Returns one priced intent per key after aggregate authorization.
   * @returns Newly reserved records in input order.
   */
  async beginManyChecked(idempotencyKeys: readonly string[],
    prepare: () => Promise<readonly JubianLedgerBegin[]>): Promise<JubianLedgerRecord[]> {
    if (idempotencyKeys.length === 0 || new Set(idempotencyKeys).size !== idempotencyKeys.length) {
      throw new Error('Jubian ledger: batch keys must be distinct and nonempty')
    }
    return await withLedgerQueue(this.root, async () => {
      const existing = new Set((await this.records()).map(record => record.idempotency_key))
      if (idempotencyKeys.some(key => existing.has(key))) {
        throw new Error('Jubian ledger: batch key already has a record; reconcile the batch without resending')
      }
      const inputs = await prepare()
      if (inputs.length !== idempotencyKeys.length || inputs.some((input, index) =>
        input.idempotencyKey !== idempotencyKeys[index])) {
        throw new Error('Jubian ledger: prepared batch keys differ from the claim')
      }
      const now = new Date()
      const records = inputs.map(input => this.intentRecord(input, now))
      await mkdir(this.root, { recursive: true })
      await appendFile(this.fileFor(now), records.map(record => `${JSON.stringify({ phase: 'begin', ...record })}\n`).join(''), 'utf8')
      return records
    })
  }

  /**
   * Take consecutive record numbers before concurrent writes start. A write that passes its number as
   * `recordNumber` gets the record id of its place in the batch, not of the order in which its earlier reads
   * happened to finish.
   * @param count - How many writes will begin.
   * @returns The numbers, in submission order.
   */
  reserveRecordNumbers(count: number): number[] {
    const first = recordCounter + 1
    recordCounter += count
    return Array.from({ length: count }, (_, index) => first + index)
  }

  private intentRecord(input: JubianLedgerBegin, now: Date): JubianLedgerRecord {
    const recordNumber = input.recordNumber ?? ++recordCounter
    const record_id = `jub_${now.getTime().toString(36)}_${recordNumber.toString(36)}`
    return { record_id, idempotency_key: input.idempotencyKey, method: input.method,
      script_id: input.scriptId ?? null, at: now.toISOString(), request_sha256: input.requestSha256,
      ...(input.beforeTaskIds === undefined ? {} : { before_task_ids: input.beforeTaskIds }),
      ...(input.videoPreviewPath === undefined ? {} : { video_preview_path: input.videoPreviewPath }),
      ...(input.directPayment === undefined ? {} : { direct_payment: input.directPayment }),
      quoted_amount: input.quotedAmount ?? null, quote_unit: input.quoteUnit ?? null,
      quote_standard_id: input.quoteStandardId ?? null, quote_observed_at: input.quoteObservedAt ?? null,
      http_status: null, application_code: null, response_sha256: null, outcome: null }
  }

  private async appendIntent(input: JubianLedgerBegin): Promise<JubianLedgerBeginResult> {
    const now = new Date()
    const record = this.intentRecord(input, now)
    await mkdir(this.root, { recursive: true })
    await appendFile(this.fileFor(now), `${JSON.stringify({ phase: 'begin', ...record })}\n`, 'utf8')
    return { replayed: false, record }
  }

  /**
   * Persist the settlement line for one key.
   * @param idempotencyKey - The key whose intent line was already written.
   * @param settlement - Transport and application outcome.
   */
  async settle(idempotencyKey: string, settlement: JubianLedgerSettlement): Promise<void> {
    const suppliedOutcome: unknown = settlement.outcome
    if (suppliedOutcome !== 'accepted' && suppliedOutcome !== 'unknown') {
      throw new Error('Jubian ledger: settlement outcome must be accepted or unknown')
    }
    await withLedgerQueue(this.root, async () => {
      const now = new Date()
      await mkdir(this.root, { recursive: true })
      await appendFile(this.fileFor(now), `${JSON.stringify({ phase: 'settle', idempotency_key: idempotencyKey,
        settled_at: now.toISOString(), http_status: settlement.httpStatus,
        application_code: settlement.applicationCode, response_sha256: settlement.responseSha256,
        outcome: settlement.outcome,
        ...(settlement.outcome === 'unknown' && settlement.refusal === 'insufficient_balance' ? { refusal: settlement.refusal } : {}) })}\n`, 'utf8')
    })
  }

  /**
   * Attach the provider tasks one request created, so a later read of their rows can record the actual charge.
   * @param idempotencyKey - Key of the request.
   * @param taskIds - Positive provider task IDs; IDs already attached write nothing.
   * @returns The record with its task IDs, or undefined when the key has no record.
   */
  async linkTasks(idempotencyKey: string, taskIds: readonly number[]): Promise<JubianLedgerRecord | undefined> {
    if (taskIds.length === 0 || !taskIds.every(positiveTaskId)) throw new Error('Jubian ledger: task IDs must be positive integers')
    return await withLedgerQueue(this.root, async () => {
      const record = await this.find(idempotencyKey)
      if (record === undefined) return undefined
      const known = record.task_ids ?? []
      const fresh = [...new Set(taskIds)].filter(id => !known.includes(id))
      if (fresh.length === 0) return record
      const now = new Date()
      await mkdir(this.root, { recursive: true })
      await appendFile(this.fileFor(now), `${JSON.stringify({ phase: 'task', record_id: record.record_id,
        idempotency_key: record.idempotency_key, task_ids: fresh, linked_at: now.toISOString() })}\n`, 'utf8')
      return { ...record, task_ids: [...known, ...fresh] }
    })
  }

  /**
   * Record the actual charge of each finished task that exactly one recorded request owns.
   * A task no request or several requests own, or one already recorded at the same amount, writes nothing.
   * @param costs - Finished tasks with the `real_cost` their rows state.
   * @returns The charges written, each with the key of the request that owns the task.
   */
  async recordTaskCharges(costs: readonly JubianTaskCost[]):
  Promise<Array<JubianLedgerTaskCharge & { idempotency_key: string }>> {
    if (!costs.every(cost => positiveTaskId(cost.task_id) && DECIMAL.test(cost.amount))) {
      throw new Error('Jubian ledger: task costs need positive task IDs and nonnegative decimal amounts')
    }
    if (costs.length === 0) return []
    const payer = await this.directPayer?.()
    return await withLedgerQueue(this.root, async () => {
      const owners = new Map<number, JubianLedgerRecord[]>()
      for (const record of await this.records()) {
        for (const id of record.task_ids ?? []) owners.set(id, [...(owners.get(id) ?? []), record])
      }
      const observedAt = new Date().toISOString()
      const written: Array<JubianLedgerTaskCharge & { idempotency_key: string }> = []
      const lines: string[] = []
      for (const cost of costs) {
        const [owner, ...others] = owners.get(cost.task_id) ?? []
        if (owner === undefined || others.length > 0
          || owner.direct_payment?.payer !== payer || (payer !== undefined && owner.script_id !== cost.script_id)
          || written.some(charge => charge.task_id === cost.task_id)
          || owner.task_charges?.some(charge => charge.task_id === cost.task_id && charge.amount === cost.amount)) continue
        written.push({ idempotency_key: owner.idempotency_key, task_id: cost.task_id, amount: cost.amount,
          observed_at: observedAt })
        lines.push(`${JSON.stringify({ phase: 'billed', record_id: owner.record_id, idempotency_key: owner.idempotency_key,
          task_id: cost.task_id, amount: cost.amount, unit: 'CNY', observed_at: observedAt })}\n`)
      }
      if (lines.length > 0) {
        await mkdir(this.root, { recursive: true })
        await appendFile(this.fileFor(new Date(observedAt)), lines.join(''), 'utf8')
      }
      return written
    })
  }

  /**
   * Record trusted proof that one unresolved image request stopped before dispatch.
   * Only an `unknown` settlement with no response evidence is eligible. The event
   * repeats the full intent identity so unrelated evidence cannot release a key.
   * @param input - Existing intent identity and trusted Host evidence.
   * @returns The record folded to `not_sent` after the append succeeds.
   */
  async preDispatchAbort(input: JubianLedgerPreDispatchAbort): Promise<JubianLedgerRecord> {
    requireRecoveryEvidence(input)
    if (!input.idempotencyKey.trim() || !input.requestSha256.trim()) {
      throw new Error('Jubian ledger: recovery key and request hash must be nonempty')
    }
    return await withLedgerQueue(this.root, async () => {
      const lines = await this.linesFor(input.idempotencyKey)
      const state = foldState(lines)
      const record = state.record
      if (record === undefined) throw new Error('Jubian ledger: pre-dispatch abort has no matching intent')
      if (state.resumed) {
        throw new Error('Jubian ledger: pre-dispatch abort was already resumed')
      }
      if (state.preDispatchAbort !== undefined) {
        const prior = state.preDispatchAbort
        if (record.outcome === 'not_sent'
          && input.recordId === prior.recordId
          && input.idempotencyKey === prior.idempotencyKey
          && input.method === prior.method
          && input.requestSha256 === prior.requestSha256
          && input.actor === prior.actor
          && input.guardEvidenceSha256 === prior.guardEvidenceSha256
          && input.reconciliationEvidenceSha256 === prior.reconciliationEvidenceSha256) {
          return record
        }
        throw new Error('Jubian ledger: pre-dispatch abort was already recorded with different evidence')
      }
      if (record.method !== 'image_generate' || record.outcome !== 'unknown'
        || record.http_status !== null || record.application_code !== null || record.response_sha256 !== null) {
        throw new Error('Jubian ledger: only an unknown image request with no response evidence can be marked not sent')
      }
      if (input.recordId !== record.record_id || input.method !== record.method
        || input.requestSha256 !== record.request_sha256) {
        throw new Error('Jubian ledger: pre-dispatch abort identity differs from the intent')
      }
      const now = new Date()
      const event = { phase: 'pre_dispatch_abort', record_id: record.record_id,
        idempotency_key: record.idempotency_key, method: record.method, request_sha256: record.request_sha256,
        actor: input.actor, guard_evidence_sha256: input.guardEvidenceSha256,
        reconciliation_evidence_sha256: input.reconciliationEvidenceSha256, aborted_at: now.toISOString() }
      await mkdir(this.root, { recursive: true })
      await appendFile(this.fileFor(now), `${JSON.stringify(event)}\n`, 'utf8')
      return { ...record, outcome: 'not_sent' }
    })
  }

  /**
   * Record that a native video submission 剧变 refused for an insufficient balance created no task, so the same key may be
   * sent again once the person asks for it. It is written only after two complete, equal task-list reads; the record
   * then reads `not_sent` and reserves no project budget. The clearance stands until one {@link resumeChecked} consumes it
   * and is never withdrawn; the resumed request settles again, and a new balance refusal may be cleared again.
   * @param input - Existing intent identity and the reconciliation evidence.
   * @returns The record folded to `not_sent` after the append succeeds.
   */
  async clearBalanceRefusal(input: JubianLedgerRefusalClearance): Promise<JubianLedgerRecord> {
    requireClearanceEvidence(input)
    return await withLedgerQueue(this.root, async () => {
      const state = foldState(await this.linesFor(input.idempotencyKey))
      const record = state.record
      if (record === undefined) throw new Error('Jubian ledger: balance-refusal clearance has no matching intent')
      if (record.method !== 'storyboard_native_submit' || record.outcome !== 'unknown' || record.refusal !== 'insufficient_balance') {
        throw new Error('Jubian ledger: only an unresolved video submission refused for an insufficient balance can be cleared')
      }
      if (input.recordId !== record.record_id || input.method !== record.method || input.requestSha256 !== record.request_sha256) {
        throw new Error('Jubian ledger: balance-refusal clearance identity differs from the intent')
      }
      const now = new Date()
      const event = { phase: 'balance_refusal_cleared', record_id: record.record_id,
        idempotency_key: record.idempotency_key, method: record.method, request_sha256: record.request_sha256,
        actor: input.actor, reconciliation_evidence_sha256: input.reconciliationEvidenceSha256, cleared_at: now.toISOString() }
      await mkdir(this.root, { recursive: true })
      await appendFile(this.fileFor(now), `${JSON.stringify(event)}\n`, 'utf8')
      return { ...record, outcome: 'not_sent' }
    })
  }

  /**
   * The balance-refusal clearance a resume has not consumed yet.
   * @param idempotencyKey - Key of the record.
   * @returns The clearance, or undefined when the record has none waiting.
   */
  async pendingBalanceRefusalClearance(idempotencyKey: string): Promise<JubianLedgerRefusalClearance | undefined> {
    const state = foldState(await this.linesFor(idempotencyKey))
    return state.record?.outcome === 'not_sent' && !state.refusalResumed ? state.refusalClearance : undefined
  }

  /**
   * Recheck authorization and consume a trusted pre-dispatch abort or balance-refusal clearance once.
   * Preparation runs while the `not_sent` record does not reserve budget. Its
   * returned intent must repeat the original key, method, body, project and quote;
   * only quote observation time may advance.
   * @param idempotencyKey - Exact key of the record being resumed.
   * @param evidence - Exact abort or clearance identity and evidence hashes.
   * @param prepare - Revalidates the current guard and budget before the resume append.
   * @returns The original record folded back to an unsettled state.
   */
  async resumeChecked(idempotencyKey: string, evidence: JubianLedgerResumeEvidence | JubianLedgerRefusalResumeEvidence,
    prepare: () => Promise<JubianLedgerBegin>): Promise<JubianLedgerRecord> {
    if ('recovery' in evidence) requireClearanceEvidence(evidence)
    else requireRecoveryEvidence(evidence)
    return await withLedgerQueue(this.root, async () => {
      const lines = await this.linesFor(idempotencyKey)
      const state = foldState(lines)
      const record = state.record
      if (record === undefined) throw new Error('Jubian ledger: resume has no matching intent')
      let proof: Record<string, string>
      if ('recovery' in evidence) {
        const clearance = state.refusalClearance
        if (clearance === undefined || state.refusalResumed || record.outcome !== 'not_sent') {
          throw new Error('Jubian ledger: record has no unconsumed balance-refusal clearance')
        }
        if (evidence.recordId !== record.record_id || evidence.recordId !== clearance.recordId || evidence.actor !== clearance.actor
          || evidence.reconciliationEvidenceSha256 !== clearance.reconciliationEvidenceSha256) {
          throw new Error('Jubian ledger: resume evidence differs from the balance-refusal clearance')
        }
        proof = { recovery: 'balance_refusal', actor: clearance.actor,
          reconciliation_evidence_sha256: clearance.reconciliationEvidenceSha256 }
      } else {
        if (state.resumed) throw new Error('Jubian ledger: pre-dispatch abort was already resumed')
        if (state.preDispatchAbort === undefined || record.outcome !== 'not_sent') {
          throw new Error('Jubian ledger: record has no trusted pre-dispatch abort')
        }
        const abort = state.preDispatchAbort
        if (evidence.recordId !== record.record_id || evidence.recordId !== abort.recordId
          || evidence.actor !== abort.actor
          || evidence.guardEvidenceSha256 !== abort.guardEvidenceSha256
          || evidence.reconciliationEvidenceSha256 !== abort.reconciliationEvidenceSha256) {
          throw new Error('Jubian ledger: resume evidence differs from the pre-dispatch abort')
        }
        proof = { actor: abort.actor, guard_evidence_sha256: abort.guardEvidenceSha256,
          reconciliation_evidence_sha256: abort.reconciliationEvidenceSha256 }
      }
      const input = await prepare()
      if (!sameResumeIntent(record, input)) {
        throw new Error('Jubian ledger: prepared resume identity differs from the original intent')
      }
      const now = new Date()
      const event = { phase: 'resume', record_id: record.record_id, idempotency_key: record.idempotency_key,
        method: record.method, request_sha256: record.request_sha256, script_id: record.script_id,
        quoted_amount: record.quoted_amount, quote_unit: record.quote_unit,
        quote_standard_id: record.quote_standard_id,
        quote_observed_at: input.quoteObservedAt ?? record.quote_observed_at,
        ...(input.directPayment ? { direct_payment: input.directPayment } : {}),
        ...proof, resumed_at: now.toISOString() }
      await mkdir(this.root, { recursive: true })
      await appendFile(this.fileFor(now), `${JSON.stringify(event)}\n`, 'utf8')
      const { refusal: _cleared, ...resumed } = record
      return { ...resumed, quote_observed_at: event.quote_observed_at,
        ...(input.directPayment ? { direct_payment: input.directPayment } : {}),
        http_status: null, application_code: null, response_sha256: null, outcome: null }
    })
  }

  /**
   * List the ledger files in append order.
   * @returns Absolute paths of the per-day NDJSON files.
   */
  async files(): Promise<string[]> {
    try {
      const names = await readdir(this.root)
      return names.filter(name => name.endsWith('.ndjson')).sort().map(name => join(this.root, name))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }

  /**
   * Every record whose outcome is still open.
   *
   * A record is open while its intent has no settlement — the process died between
   * sending and reading, or the read timed out — and while a settlement says
   * `unknown`, which is the provider answering something other than success. Neither
   * state may be resolved by sending again: this is the list to reconcile read-only
   * after a restart, and the reason no caller of this ledger has to guess whether a
   * charge happened.
   * @param scriptId - Project to filter by, or undefined for every project.
   * @returns The open records, oldest first.
   */
  async unresolved(scriptId?: number): Promise<JubianLedgerRecord[]> {
    return (await this.records())
      .filter(record => record.outcome === null || record.outcome === 'unknown')
      .filter(record => scriptId === undefined || record.script_id === scriptId)
  }

  /**
   * Read the whole ledger.
   *
   * The budget gate and any recovery pass need every record, not one key, so this
   * reads each line once and folds the two phases together.
   * @returns Every record, in append order.
   */
  async records(): Promise<JubianLedgerRecord[]> {
    const byKey = new Map<string, Record<string, unknown>[]>()
    for (const file of await this.files()) {
      for (const line of (await readFile(file, 'utf8')).split('\n')) {
        if (!line.trim()) continue
        const parsed = JSON.parse(line) as Record<string, unknown>
        const key = String(parsed.idempotency_key)
        const lines = byKey.get(key) ?? []
        lines.push(parsed)
        byKey.set(key, lines)
      }
    }
    const records: JubianLedgerRecord[] = []
    for (const lines of byKey.values()) {
      const record = fold(lines)
      if (record !== undefined) records.push(record)
    }
    return records.sort((left, right) => left.at.localeCompare(right.at))
  }
}
