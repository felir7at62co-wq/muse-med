/**
 * The write path: one paid or state-changing request under a two-phase ledger.
 *
 * The intent line lands before the request leaves; the settle line lands after
 * the response is read. A record with an intent and no settle line is exactly the
 * unknown state a timeout produces, and it is the only honest answer to "did that
 * already charge me?".
 *
 * The key is never generated here. A generated key would let a retry after an
 * ambiguous outcome bypass the record of the first attempt, which is the only
 * thing standing between a timeout and a second charge.
 */
import type { DirectOrder } from './direct-payment.ts'
import { createHash } from 'node:crypto'
import type { BudgetDecision, JubianLedger, JubianLedgerBegin, JubianLedgerMethod, JubianLedgerRecord } from '@deepseek-ai/dsh-jubian'
import { JubianError, SPENDING_METHODS, actualCharge, centsOf, checkBudget, type JubianClient } from '@deepseek-ai/dsh-jubian'

/** Caller-calculated reservation, independent of the project spending limit. */
export interface CostEstimate {
  /** CNY amount calculated from current pricing and the request's content. */
  estimated_cost_cny?: string | undefined
  /** Rate, usage assumptions, or comparable completed task used for the estimate. */
  estimate_basis?: string | undefined
}

/**
 * Validate an optional caller-supplied estimate before reserving money.
 * @param input - Declared CNY amount and the pricing or comparable-cost basis.
 * @returns The positive reservation with its stated basis, or undefined when both fields were omitted.
 * @throws {JubianError} `INVALID_ARGUMENT` for an incomplete or nonpositive estimate.
 */
export function estimatedCostReservation(input: CostEstimate):
{ amount: string; unit: string; estimateBasis: string } | undefined {
  if (input.estimated_cost_cny === undefined && input.estimate_basis === undefined) return undefined
  const amount = centsOf(input.estimated_cost_cny)
  if (amount === null || amount <= 0 || !input.estimate_basis?.trim()) {
    throw new JubianError('INVALID_ARGUMENT', 'estimated_cost_cny requires a positive CNY amount and estimate_basis from current pricing or comparable actual cost')
  }
  return { amount: (amount / 100).toFixed(2), unit: 'CNY', estimateBasis: input.estimate_basis.trim() }
}

/** A request's actual charge, read from the rows of the tasks it created. */
export interface ProviderBilling {
  status: 'observed'
  /** Sum of the tasks' `real_cost`, a CNY decimal string. */
  amount: string
  unit: 'CNY'
  task_ids: number[]
}

/** Local reservation evidence, with the actual charge once the request's task rows state it. */
export interface WriteBudgetReceipt {
  /** A replay does not repeat the original authorization check. */
  status: BudgetDecision['status'] | 'not_rechecked'
  reason: string
  this_submission: {
    /** Missing historical quote data remains unavailable for a paid method. */
    reservation: { status: 'recorded'; amount: string; unit: string; basis: 'quote_or_estimate' }
      | { status: 'not_required' | 'unavailable' }
    /** True when the recorded amount came from an estimate rather than a catalogue quote. */
    estimated?: true
    /** The caller's stated pricing basis when that estimate funded this reservation. */
    estimate_basis?: string
    /** `not_observed` until every task the request created has a `real_cost` read from its row. */
    provider_billing: 'not_observed' | ProviderBilling
  }
  /** Original pre-submission totals, absent on replay or when no project cap was checked. */
  project_accounting: {
    scope: 'project_before_submission'
    basis: 'local_reservations'
    unit: string
    accepted_reservations_cents: number
    pending_reservations_cents: number
  } | null
}

/** What one ledger-guarded write produced. */
export interface WriteOutcome {
  replayed: boolean
  outcome: 'accepted' | 'unknown'
  response_sha256: string | null
  data: unknown
  /**
   * This submission's reservation and any original pre-submission project totals.
   * Neither accepted requests nor their estimates establish a provider charge.
   * A replay reports the original quote without repeating authorization.
   */
  budget?: WriteBudgetReceipt | undefined
}

/**
 * A request's actual charge as receipt evidence.
 * @param record - The request's ledger record.
 * @returns The observed charge, or `not_observed` while a task of the request has no charge read yet.
 */
export function providerBilling(record: JubianLedgerRecord): WriteBudgetReceipt['this_submission']['provider_billing'] {
  const actual = actualCharge(record)
  return actual === undefined ? 'not_observed' : { status: 'observed', ...actual }
}

/**
 * Report the actual charge read after submission on a receipt that was written before it.
 * @param receipt - The submission's receipt.
 * @param billing - The request's billing evidence now.
 * @returns The receipt with `provider_billing` replaced.
 */
export function withProviderBilling(receipt: WriteBudgetReceipt,
  billing: WriteBudgetReceipt['this_submission']['provider_billing']): WriteBudgetReceipt {
  return { ...receipt, this_submission: { ...receipt.this_submission, provider_billing: billing } }
}

/** Keep one submission's recorded estimate separate from the project's local totals. */
function budgetReceipt(method: JubianLedgerMethod, amount: string | null, unit: string | null,
  approved?: BudgetDecision, estimateBasis?: string,
  billing: WriteBudgetReceipt['this_submission']['provider_billing'] = 'not_observed'): WriteBudgetReceipt {
  const reservation: WriteBudgetReceipt['this_submission']['reservation'] = !SPENDING_METHODS.has(method)
    ? { status: 'not_required' }
    : amount === null || unit === null ? { status: 'unavailable' }
      : { status: 'recorded', amount, unit, basis: 'quote_or_estimate' }
  // The budget decision marks its own operator estimate; a caller estimate reaches
  // this receipt as a quote, so its stated basis is the evidence it is an estimate.
  const estimated = approved?.estimated === true || estimateBasis !== undefined
  return { status: approved?.status ?? 'not_rechecked', reason: approved?.reason ?? '',
    this_submission: { reservation, provider_billing: billing,
      ...(estimated ? { estimated: true as const } : {}),
      ...(estimated && estimateBasis !== undefined ? { estimate_basis: estimateBasis } : {}) },
    project_accounting: approved?.limitCents === undefined || approved.chargedUnit === undefined ? null : {
      scope: 'project_before_submission', basis: 'local_reservations', unit: approved.chargedUnit,
      accepted_reservations_cents: approved.settledCents, pending_reservations_cents: approved.reservedCents,
    } }
}

/**
 * Project a completed budget check into submission reservation evidence without another read.
 * @param method - Ledger method whose reservation requirement the check evaluated.
 * @param decision - Actual authorization decision and original pre-submission accounting.
 * @param estimateBasis - Caller's pricing basis when the decision used an estimate; omitted otherwise.
 * @returns This submission's quote or estimate, separate from project totals and provider billing.
 */
export function checkedWriteBudget(method: JubianLedgerMethod, decision: BudgetDecision,
  estimateBasis?: string): WriteBudgetReceipt {
  return budgetReceipt(method, decision.chargedAmount ?? null, decision.chargedUnit ?? null, decision, estimateBasis)
}

/**
 * Read one original intent's reservation and any actual charge already recorded, without rechecking authorization.
 * @param record - Original ledger intent, retaining absent historical quote fields as null.
 * @returns The recorded reservation or unavailable amount and the billing evidence, with no current project accounting.
 */
export function recordedWriteBudget(record: JubianLedgerRecord): WriteBudgetReceipt {
  return budgetReceipt(record.method, record.quoted_amount, record.quote_unit, undefined, undefined, providerBilling(record))
}

/** Return original-key evidence without deriving a new amount from current accounting. */
function replayedWrite(record: JubianLedgerRecord, outcome: WriteOutcome['outcome']): WriteOutcome & { budget: WriteBudgetReceipt } {
  return { replayed: true, outcome, response_sha256: record.response_sha256, data: null,
    budget: recordedWriteBudget(record) }
}

/**
 * Whether a write has the same transport and application success evidence used for ledger settlement.
 * @param transport - Provider HTTP and application envelope codes.
 * @returns True only for HTTP 2xx and application code 0 or 200.
 */
export function acceptedWriteResponse(transport: { http_status: number | null
  application_code: number | null }): boolean {
  return transport.http_status !== null && transport.http_status >= 200 && transport.http_status < 300
    && (transport.application_code === 0 || transport.application_code === 200)
}

/** What one write call states about itself beyond its body. */
export interface WriteOptions {
  /** User confirmation and catalogue verification for image and post-processing orders. */
  readonly directOrder?: DirectOrder | undefined
  readonly directLabel?: string
  readonly checkCatalogue?: () => Promise<void> | undefined
  /** Host-approved direct order and payer digests. */
  readonly directPayment?: JubianLedgerBegin['directPayment']
  /** Caller check after budget validation and before a fresh reservation. */
  readonly beforeReserve?: () => Promise<void> | void
  /** Project the charge belongs to; the budget gate refuses a paid call without it. */
  readonly scriptId?: number | undefined
  /** Frozen preview and pre-dispatch task IDs attached only to a new native intent. */
  readonly videoRecovery?: Pick<JubianLedgerBegin, 'beforeTaskIds' | 'videoPreviewPath'>
  /** Authorization file to read instead of the ledger's own; tests set this. */
  readonly authorizationPath?: string | undefined
  /** Record number taken with `reserveRecordNumbers`, for writes that run concurrently in a fixed order. */
  readonly recordNumber?: number | undefined
  /** Rebuild a recorded request and refuse replay when its body or project differs. */
  readonly verifyReplayBody?: boolean | undefined
  /** Host-only proof that this exact prior image request stopped before dispatch. */
  readonly preDispatchRecovery?: {
    readonly actor: string
    readonly guardEvidenceSha256: string
    readonly reconciliationEvidenceSha256: string
  } | undefined
  /** The balance-refusal clearance of this exact native video key, which sending the same key again consumes. */
  readonly refusalRecovery?: {
    readonly actor: string
    readonly reconciliationEvidenceSha256: string
  } | undefined
}

/**
 * Require one argument the caller must supply.
 *
 * A missing argument is a caller error this process can see without any network
 * round trip, so it reports `INVALID_ARGUMENT` rather than the envelope code: a
 * caller reading "did not match the expected envelope" would look for a provider
 * change while the request never left.
 * @param value - The argument, or undefined when it was omitted.
 * @param name - Argument name, included so the caller knows what to supply.
 * @returns The argument, once it is present.
 */
export function need<T>(value: T | undefined, name?: string): T {
  if (value === undefined) throw new JubianError('INVALID_ARGUMENT', name)
  return value
}

/**
 * Reject a write that carries no usable idempotency key.
 *
 * Every write method calls this before its first network request, including the
 * reads that compile its body: a missing key must fail without spending even a
 * read.
 * @param value - Caller-supplied key.
 * @returns The key, once it is a non-empty string.
 */
export function requireKey(value: string | undefined): string {
  if (typeof value !== 'string' || !value.trim()) throw new JubianError('INVALID_ARGUMENT', 'idempotency_key')
  return value
}

/**
 * Required caller arguments per method, checked before any request or ledger write.
 *
 * The tool schema is one JSON object shared by every method of a tool, so it
 * cannot express "required for this method only". Without this table a caller who
 * omits such an argument reaches the method body, where the failure surfaces as a
 * bare contract error with nothing naming the argument.
 *
 * Arguments a method derives from what it already reads are deliberately absent:
 * `erase_subtitle` and `upscale` read the project from the task row, and
 * `submit_video` accepts either a preview file or the pair that locates one, so
 * none of those is listed here. `generate` validates its arguments after routing
 * historical keys to read-only replay or new calls to native preparation/submission.
 * `image_generate` is absent for `asset_type`
 * because either it or `asset_category` states the category, and the pair is
 * checked against each other in the method. `idempotency_key` is absent too —
 * {@link requireKey} owns it and names it for every write method.
 */
export const REQUIRED_ARGUMENTS: Record<string, readonly string[]> = {
  'jubian_catalog.rate': ['standard_id'],
  'jubian_catalog.script': ['script_id'],
  'jubian_catalog.episodes': ['script_id'],
  'jubian_manuscript.upload_document': ['document_path', 'idempotency_key'],
  'jubian_manuscript.register': ['owner', 'metadata', 'idempotency_key'],
  'jubian_manuscript.start_produce': ['manuscript_id', 'project', 'idempotency_key'],
  'jubian_project.create': ['script_name', 'production_type', 'produce_type', 'idempotency_key'],
  'jubian_project.operation': ['idempotency_key'],
  'jubian_project.shares': ['script_id'],
  'jubian_project.share_preview': ['script_id', 'share_type', 'share_target_type'],
  'jubian_project.share_apply': ['preview_id', 'preview_fingerprint', 'confirm', 'idempotency_key'],
  'jubian_claim.claim': ['script_id', 'idempotency_key', 'authorization_basis'],
  'jubian_asset.get': ['asset_id'],
  'jubian_asset.list': ['script_id'],
  'jubian_asset.materials': ['script_id'],
  'jubian_asset.generated_image': ['asset_id'],
  'jubian_asset.confirm_casting': ['material_id'],
  'jubian_asset.register': ['script_id', 'asset_name', 'asset_type', 'asset_url'],
  'jubian_asset.remove': ['asset_id', 'script_id'],
  'jubian_asset.upload_reference': ['image_path'],
  'jubian_asset.upload_character_reference': ['script_id', 'character_reference'],
  'jubian_asset.upload_audio': ['audio_path'],
  'jubian_asset.audio_get': ['script_id', 'asset_id'],
  'jubian_asset.audio_list': ['script_id'],
  'jubian_asset.audio_delete_preview': ['script_id', 'project_dir', 'asset_id', 'delete_reason', 'authorization_basis'],
  'jubian_asset.audio_delete_apply': ['script_id', 'project_dir', 'asset_id', 'preview_path', 'checked_audio_asset_id'],
  'jubian_asset.create_folder': ['folder_name', 'asset_scope_type', 'root_category_type'],
  'jubian_asset.move': ['material_ids', 'target_folder_id', 'asset_scope_type', 'root_category_type'],
  'jubian_asset.rename': ['material_id', 'asset_name'],
  'jubian_video.task': ['task_id'],
  'jubian_video.tasks': ['script_id'],
  'jubian_video.subtasks': ['task_id'],
  'jubian_video.sources': ['script_id', 'storyboard_id'],
  'jubian_video.episode_downloads': ['script_id', 'episode_id', 'download_dir'],
  'jubian_video.image_generate': ['script_id', 'asset_name', 'prompt'],
  'jubian_video.image_generate_batch': ['script_id', 'items'],
  'jubian_video.upscale': ['task_id'],
  'jubian_video.retry': ['task_id'],
  'jubian_storyboard.get': ['storyboard_id'],
  'jubian_storyboard.list': ['script_id'],
  'jubian_storyboard.create': [],
  'jubian_storyboard.create_batch': ['script_id', 'storyboards'],
  'jubian_storyboard.save': ['storyboard_id'],
  'jubian_storyboard.edit_preview': ['script_id', 'project_dir', 'storyboard_id', 'changes'],
  'jubian_storyboard.edit_batch_preview': ['script_id', 'project_dir', 'edits'],
  'jubian_storyboard.edit_apply': ['script_id', 'project_dir', 'preview_path'],
  'jubian_storyboard.audio_preview': ['script_id', 'project_dir', 'storyboard_id', 'audio_references', 'prompt'],
  'jubian_storyboard.audio_apply': ['script_id', 'project_dir', 'storyboard_id', 'preview_path', 'expected_fingerprint'],
  'jubian_storyboard.delete_preview': ['script_id', 'project_dir', 'storyboard_ids', 'delete_reason', 'authorization_basis'],
  'jubian_storyboard.delete_apply': ['script_id', 'project_dir', 'preview_path', 'checked_storyboard_ids'],
  'jubian_storyboard.generate': [],
  'jubian_storyboard.select_assets': ['storyboard_id', 'selections'],
  'jubian_storyboard.prepare_video': ['storyboard_id', 'project_dir'],
  'jubian_storyboard.submit_video_batch': ['video_previews'],
  'jubian_storyboard.reconcile_video': ['project_dir', 'idempotency_key'],
  'jubian_storyboard.erase_subtitle': ['task_id', 'model_id', 'video_width', 'video_height'],
  'jubian_media.download': ['media_url', 'media_kind', 'output_path'],
  'jubian_organize.index': ['script_id', 'project_dir'],
  'jubian_model.preview': ['script_id', 'project_dir', 'scope', 'changes'],
  'jubian_model.apply': ['script_id', 'project_dir', 'preview_path'],
}

/**
 * Reject a call whose method cannot run without an argument the caller omitted.
 *
 * Runs before dispatch so the failure costs no request, no ledger line and no
 * provider state change.
 * @param tool - Tool name, e.g. `jubian_storyboard`.
 * @param args - The dispatched arguments.
 * @throws {JubianError} `INVALID_ARGUMENT` naming the first missing argument.
 */
export function requireArguments(tool: string, args: { method?: string } & Record<string, unknown>): void {
  const method = typeof args.method === 'string' ? args.method : ''
  if (tool === 'jubian_storyboard' && method === 'create'
    && args.body === undefined && args.body_path === undefined) {
    throw new JubianError('INVALID_ARGUMENT', 'jubian_storyboard create requires body or body_path')
  }
  for (const name of REQUIRED_ARGUMENTS[`${tool}.${method}`] ?? []) {
    if (args[name] === undefined) throw new JubianError('INVALID_ARGUMENT', `${tool} ${method} requires ${name}`)
  }
}

/**
 * Canonical hash of a request body, so the ledger can tell two attempts apart.
 * @param body - The exact body about to be sent, or undefined for a bodyless write.
 * @returns The `sha256:`-prefixed hash of the body's canonical JSON.
 */
export function bodyHash(body: Record<string, unknown> | undefined): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(body ?? null)).digest('hex')}`
}

/**
 * Run one write method under the two-phase ledger.
 *
 * The intent line lands before the request leaves; the settle line lands after
 * the response is read. A replayed key for the same method returns the recorded
 * outcome and sends nothing; a key owned by another method is rejected. When
 * `verifyReplayBody` is set, a replay rebuilds the body and checks the project
 * and exact request hash before returning the prior outcome.
 *
 * `body` is an async thunk on purpose, and it is awaited. Some bodies can only be
 * compiled by reading the provider first — an image request needs its selectors
 * from the live catalogue — and that read must not happen for a key already
 * recorded. Ordinary replays skip that read; verified image-batch replays allow
 * the read-only catalogue lookup needed to compare the current request. Awaiting
 * the body also lets the quote below observe what the catalogue returned.
 * @param client - Existing Jubian client whose policy permits or refuses new writes.
 * @param ledger - The write-path ledger.
 * @param idempotencyKey - Caller-supplied key; required, never generated here.
 * @param method - Ledger method name.
 * @param body - Computes the exact body about to be sent, or undefined for a bodyless write.
 * @param send - Performs the single request, receiving the computed body.
 * @param quote - Optional quote snapshot, observed after the body is built.
 * @param options - The project the charge belongs to, and an authorization path override.
 * @returns The outcome, replay status, envelope data and local reservation evidence; no provider charge is inferred.
 * @throws {JubianError} `BUDGET_EXCEEDED` when a paid call is not covered by the authorization.
 */
export async function writeUnderLedger(
  client: Pick<JubianClient, 'assertHistoryWritable'>,
  ledger: JubianLedger,
  idempotencyKey: string | undefined,
  method: JubianLedgerMethod,
  body: () => Promise<Record<string, unknown> | undefined> | Record<string, unknown> | undefined,
  send: (body: Record<string, unknown> | undefined) => Promise<{
    transport: { http_status: number | null; application_code: number | null }
    response_sha256: string | null
    data: unknown
    /** Set when 剧变 answered with an explicit refusal for an insufficient account balance. */
    refusal?: 'insufficient_balance'
  }>,
  quote?: () => {
    amount?: string
    unit?: string
    /** Why this call has no amount, reported with a no-quote budget refusal. */
    reason?: string
    /** Caller's pricing basis when the amount is an estimate rather than a catalogue quote. */
    estimateBasis?: string
    scriptId?: number
    standardId?: number
    observedAt?: string
    verifiedFreeSubtitleErase?: boolean
  } | undefined,
  options?: WriteOptions,
): Promise<WriteOutcome & { budget: WriteBudgetReceipt }> {
  const key = requireKey(idempotencyKey)
  const dispatch = async (payload: Record<string, unknown> | undefined, budgetSummary: WriteBudgetReceipt):
  Promise<WriteOutcome & { budget: WriteBudgetReceipt }> => {
    try {
      const response = await send(payload)
      const code = response.transport.application_code
      const http = response.transport.http_status
      const outcome = acceptedWriteResponse(response.transport) ? 'accepted' : 'unknown'
      await ledger.settle(key, { httpStatus: http, applicationCode: code,
        responseSha256: response.response_sha256, outcome,
        ...(outcome === 'unknown' && response.refusal !== undefined ? { refusal: response.refusal } : {}) })
      return { replayed: false, outcome, response_sha256: response.response_sha256, data: response.data,
        budget: budgetSummary }
    } catch (error) {
      // The provider may have applied the change; only readback can resolve this.
      // Preserve any response status and digest the client observed before it rejected
      // the envelope. A business rejection is still unknown for side effects, but no
      // longer masquerades as a transport failure with no HTTP response.
      const evidence = error instanceof JubianError ? error.responseEvidence : undefined
      await ledger.settle(key, { httpStatus: evidence?.httpStatus ?? null,
        applicationCode: evidence?.applicationCode ?? null,
        responseSha256: evidence?.responseSha256 ?? null,
        outcome: 'unknown' })
      throw error
    }
  }
  const order = options?.directOrder
  const existing = await ledger.find(key)
  if (existing !== undefined && existing.outcome !== 'not_sent') {
    if (SPENDING_METHODS.has(method)) await ledger.assertPayer(existing, options?.directPayment?.payer ?? order?.payer)
    if (existing.method !== method) throw new JubianError('CONTRACT_CHANGED', 'Idempotency key belongs to a different write')
    if (options?.verifyReplayBody) {
      const request = await body()
      if ((options.scriptId ?? null) !== existing.script_id || existing.request_sha256 !== bodyHash(request)) {
        throw new JubianError('CONTRACT_CHANGED', 'Idempotency key belongs to a different image request')
      }
      if (method === 'image_generate' && order?.claimImage(existing)) {
        client.assertHistoryWritable()
        const recorded = recordedWriteBudget(existing)
        return dispatch(request, { ...recorded, status: 'authorized' })
      }
    }
    return replayedWrite(existing, existing.outcome ?? 'unknown')
  }
  const balanceRecovery = existing?.outcome === 'not_sent' && method === 'storyboard_native_submit'
    && options?.refusalRecovery !== undefined
  if (existing?.outcome === 'not_sent' && !balanceRecovery
    && (method !== 'image_generate' || options?.verifyReplayBody !== true
      || options.preDispatchRecovery === undefined)) {
    throw new JubianError('CONTRACT_CHANGED',
      'A proven pre-dispatch image abort requires matching Host recovery evidence')
  }
  client.assertHistoryWritable()
  // Awaited on purpose: a body may be compiled from a provider read, and the
  // quote below observes what that read returned.
  const payload = await body()
  const quoted = quote?.()
  // A body may learn the project from the provider; its quote takes precedence.
  // Check the current cap and persist the reservation under one ledger claim.
  const scriptId = quoted?.scriptId ?? options?.scriptId
  const free = method === 'erase_subtitle' && quoted?.verifiedFreeSubtitleErase === true
    && quoted.amount === '0.00' && quoted.unit === 'CNY' && quoted.standardId === 67
  if (order && !free && (quoted?.unit !== 'CNY' || !quoted.amount || !scriptId || !options.checkCatalogue)) {
    throw new JubianError('BUDGET_EXCEEDED', '无可核对的剧变本次价格或项目，未提交。')
  }
  const approval = order && !free && await order.authorize(ledger, need(scriptId), [{
    key, request: bodyHash(payload), amount: need(quoted?.amount), basis: '剧变实时目录',
    label: need(options.directLabel),
  }])
  if (order) await options.checkCatalogue?.()
  const payment = options?.directPayment ?? (approval ? approval.receipt
    : order && free ? await order.freeErase(key, bodyHash(payload)) : undefined)
  if (ledger.directPayer && SPENDING_METHODS.has(method) && !free && !payment) {
    throw new JubianError('BUDGET_EXCEEDED', '未获本次剧变费用确认，未提交。')
  }
  let budget: Awaited<ReturnType<typeof checkBudget>> | undefined
  const prepare = async (): Promise<JubianLedgerBegin> => {
    if (approval) await approval.check()
    budget = await checkBudget({ ledger, method,
      ...(scriptId === undefined ? {} : { scriptId }),
      ...(quoted === undefined ? {} : { quote: quoted }),
      ...(quoted?.verifiedFreeSubtitleErase === true ? { verifiedFreeSubtitleErase: true } : {}),
      ...(options?.authorizationPath === undefined ? {} : { authorizationPath: options.authorizationPath }) })
    if (budget.status === 'refused') throw new JubianError('BUDGET_EXCEEDED', budget.reason)
    const intent: JubianLedgerBegin = { idempotencyKey: key, method, requestSha256: bodyHash(payload),
      ...options?.videoRecovery,
      ...(payment ? { directPayment: payment } : {}),
      ...(options?.recordNumber === undefined ? {} : { recordNumber: options.recordNumber }),
      ...(scriptId === undefined ? {} : { scriptId }),
      ...(budget.chargedAmount === undefined ? {} : { quotedAmount: budget.chargedAmount }),
      ...(budget.chargedUnit === undefined ? {} : { quoteUnit: budget.chargedUnit }),
      ...(quoted?.standardId === undefined ? {} : { quoteStandardId: quoted.standardId }),
      ...(quoted?.observedAt === undefined ? {} : { quoteObservedAt: quoted.observedAt }) }
    if (existing?.outcome === 'not_sent'
      && (intent.method !== existing.method
        || intent.requestSha256 !== existing.request_sha256
        || (intent.scriptId ?? null) !== existing.script_id
        || (intent.quotedAmount ?? null) !== existing.quoted_amount
        || (intent.quoteUnit ?? null) !== existing.quote_unit
        || (intent.quoteStandardId ?? null) !== existing.quote_standard_id)) {
      throw new JubianError('CONTRACT_CHANGED', 'Recovered image request differs from the recorded intent')
    }
    await options?.beforeReserve?.()
    return intent
  }
  if (existing?.outcome === 'not_sent' && balanceRecovery) {
    const recovery = options.refusalRecovery
    await ledger.resumeChecked(key, { recovery: 'balance_refusal', recordId: existing.record_id,
      actor: recovery.actor, reconciliationEvidenceSha256: recovery.reconciliationEvidenceSha256 }, prepare)
  } else if (existing?.outcome === 'not_sent') {
    const recovery = options?.preDispatchRecovery as NonNullable<WriteOptions['preDispatchRecovery']>
    await ledger.resumeChecked(key, {
      recordId: existing.record_id,
      actor: recovery.actor,
      guardEvidenceSha256: recovery.guardEvidenceSha256,
      reconciliationEvidenceSha256: recovery.reconciliationEvidenceSha256,
    }, prepare)
  } else {
    const begun = await ledger.beginChecked(key, prepare)
    if (begun.replayed) {
      if (SPENDING_METHODS.has(method)) await ledger.assertPayer(begun.record, payment?.payer)
      if (begun.record.method !== method || begun.record.request_sha256 !== bodyHash(payload)) {
        throw new JubianError('CONTRACT_CHANGED', 'Idempotency key belongs to a different write')
      }
      if (begun.record.outcome === 'not_sent') {
        throw new JubianError('CONTRACT_CHANGED', 'Recovery state changed while the request was prepared')
      }
      return replayedWrite(begun.record, begun.record.outcome ?? 'unknown')
    }
  }
  // A fresh beginChecked result has completed its authorization callback; replay skips it.
  const approved = budget as Awaited<ReturnType<typeof checkBudget>>
  const budgetSummary = checkedWriteBudget(method, approved, quoted?.estimateBasis)
  return dispatch(payload, budgetSummary)
}
