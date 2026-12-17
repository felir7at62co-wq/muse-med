/**
 * The spend cap: what this deployment is authorized to spend, and whether one more
 * paid call fits inside it.
 *
 * Explicit project limits live beside the ledger in `<ledger>/authorization.json`;
 * otherwise the live Settings default applies. Budget tools verify actual user
 * authorization before saving an amount. Every paid call checks existing accounting:
 *
 *     settled spend + in-flight reservations + this quote <= the project's limit
 *
 * Three facts make that honest rather than decorative. A call whose intent line was
 * written and never settled was sent and may have been charged, so its quote counts
 * as reserved until it settles. A paid call with no quote cannot be compared against
 * a limit at all, so it is refused instead of being counted as zero. And a spending
 * record with no project identity is refused too, because a per-project limit cannot
 * cover a charge nobody attributed.
 *
 * This is a cap against runaway spending, not a security boundary: the file sits on
 * the same disk the agent can write, so it stops an careless loop, not a hostile one.
 *
 * @module @deepseek-ai/dsh-jubian/budget
 */

import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { JubianLedger, JubianLedgerMethod, JubianLedgerRecord } from './ledger.ts'
import type { ProjectBudget, UpscaleBatchBudget } from './types.ts'
import { parseUpscaleBatches, mergeCharges, upscaleBalance, checkUpscale, upscaleReceiptLinks } from './upscale-budget.ts'
import type { UpscaleBatches, UpscaleBatch, UpscaleCharge } from './upscale-budget.ts'
import { withLedgerQueue } from './claim-queue.ts'
import { JubianError } from './error.ts'

/** Methods that spend money when they succeed. */
export const SPENDING_METHODS: ReadonlySet<JubianLedgerMethod> = new Set([
  'image_generate',
  'storyboard_generate',
  'storyboard_native_submit',
  'erase_subtitle',
  'video_upscale',
])

/** File name the authorization lives under, beside the ledger's own records. */
export const AUTHORIZATION_FILE = 'authorization.json'

/** One project's authorization. */
export interface ProjectAuthorization {
  /** Ceiling this project may spend, in the unit below, as a decimal string. */
  readonly limit: string
  /** Unit the limit and every quote are denominated in, such as `CNY`. */
  readonly unit: string
  /** Who authorized it and when, for the record. */
  readonly note?: string | undefined
  /**
   * Amount the operator accepts as one call of a method's cost, per method.
   *
   * Some provider prices cannot be derived before submitting: a token-priced video
   * model states a rate per million tokens rather than a price per task, and the
   * token count is only known from the finished task. An estimate written here is
   * what such a call is charged against, and it is recorded as that call's quote,
   * so the ledger shows an operator-accepted estimate instead of nothing.
   */
  readonly estimates?: Readonly<Record<string, string>> | undefined
}

/** Everything one deployment is authorized to spend. */
export interface BudgetAuthorization {
  /** Format version; only 1 is read. */
  readonly version: number
  /** One entry per project id, keyed as a decimal string. */
  readonly upscale_batches?: UpscaleBatches
  readonly projects: Record<string, ProjectAuthorization>
  readonly episode_video_limits?: Record<string, Record<string, number>>
}

/** What the gate decided about one paid call. */
export interface BudgetDecision {
  /** Only `authorized` may send; `refused` leaves no paid intent or provider request. */
  readonly status: 'authorized' | 'refused'
  /** Model-facing explanation, empty when the call is authorized. */
  readonly reason: string
  /** Optional independent ordinary-HD budget, resolved using the exact original source identity. */
  readonly upscaleBatchId?: string
  readonly upscaleBalance?: UpscaleBatchBudget
  /** Limit as recorded, in hundredths; absent while no authorization exists. */
  readonly limitCents?: number | undefined
  /** Accepted spend, in hundredths. */
  readonly settledCents: number
  /** In-flight reservations, in hundredths. */
  readonly reservedCents: number
  /** Accepted amount and currency persisted as the intent's reservation. */
  readonly chargedAmount?: string | undefined
  readonly chargedUnit?: string | undefined
  /** True when the amount came from the operator's estimate rather than a quote. */
  readonly estimated?: boolean | undefined
}

/**
 * Read one quoted amount as integer hundredths.
 * @param amount - The recorded decimal string.
 * @returns Hundredths, or null when there is no usable amount.
 */
export function centsOf(amount: string | null | undefined): number | null {
  if (amount === null || amount === undefined || amount.trim() === '') return null
  const value = Number(amount)
  if (!Number.isFinite(value) || value < 0) return null
  return Math.round(value * 100)
}

/**
 * The authorization file's path for one ledger.
 * @param ledgerRoot - Directory holding the ledger's per-day NDJSON files.
 * @returns Absolute path of the authorization file.
 */
export function authorizationPathFor(ledgerRoot: string): string {
  return join(ledgerRoot, AUTHORIZATION_FILE)
}

/**
 * Read the operator's authorization.
 * @param path - Absolute path of the authorization file.
 * @returns The parsed authorization, or undefined when the file is absent.
 * @throws {Error} When the file exists but is not a version 1 authorization, so a
 *   malformed file never reads as "no cap".
 */
export async function readAuthorization(path: string): Promise<BudgetAuthorization | undefined> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  return parseAuthorization(text, path)
}

/** Parse one complete authorization snapshot; revision and effective limits use identical bytes. */
function parseAuthorization(text: string, path: string): BudgetAuthorization {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new Error(`${path} 不是合法 JSON：预算文件写坏了不能当成没有上限。`, { cause: error })
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${path} must contain a JSON authorization object.`)
  const document = parsed as { version?: unknown; projects?: unknown; upscale_batches?: unknown; episode_video_limits?: unknown }
  if (document.version !== 1 || typeof document.projects !== 'object' || document.projects === null || Array.isArray(document.projects)) {
    throw new Error(`${path} 必须是 {"version":1,"projects":{"<项目ID>":{"limit":"200","unit":"CNY"}}}。`)
  }
  const projects: Record<string, ProjectAuthorization> = {}
  for (const [id, value] of Object.entries(document.projects as Record<string, unknown>)) {
    if (!/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)) || Number(id) <= 0
      || !value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${path} contains an invalid project authorization: ${id}`)
    const entry = value as { limit?: unknown; unit?: unknown; note?: unknown; estimates?: unknown }
    if (typeof entry.limit !== 'string' || typeof entry.unit !== 'string'
      || centsOf(entry.limit) === null || !Number.isSafeInteger(centsOf(entry.limit)) || entry.unit.trim() === '') {
      throw new Error(`${path} 里项目 ${id} 的 limit 与 unit 必须是非空字符串（limit 为十进制金额）。`)
    }
    const estimates: Record<string, string> = {}
    if (entry.estimates !== undefined && (!entry.estimates || typeof entry.estimates !== 'object' || Array.isArray(entry.estimates))) {
      throw new Error(`${path} project ${id} estimates must be a JSON object`)
    }
    for (const [method, amount] of Object.entries(entry.estimates ?? {})) {
      if (typeof amount !== 'string' || centsOf(amount) === null || !Number.isSafeInteger(centsOf(amount))) {
        throw new Error(`${path} 里项目 ${id} 的 estimates.${method} 必须是十进制金额字符串。`)
      }
      estimates[method] = amount
    }
    projects[id] = { limit: entry.limit, unit: entry.unit,
      ...(typeof entry.note === 'string' ? { note: entry.note } : {}),
      ...(Object.keys(estimates).length === 0 ? {} : { estimates }) }
  }
  return { version: 1, projects,
    ...(document.episode_video_limits === undefined ? {} : {
      episode_video_limits: parseEpisodeVideoLimits(document.episode_video_limits),
    }),
    ...(document.upscale_batches === undefined ? {} : { upscale_batches: parseUpscaleBatches(document.upscale_batches) }) }
}

function parseEpisodeVideoLimits(value: unknown): Record<string, Record<string, number>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid episode video budgets')
  const result: Record<string, Record<string, number>> = {}
  for (const [project, episodes] of Object.entries(value as Record<string, unknown>)) {
    projectId(Number(project))
    if (String(Number(project)) !== project || !episodes || typeof episodes !== 'object' || Array.isArray(episodes)) {
      throw new Error('Invalid episode video budget project')
    }
    const limits: Record<string, number> = {}
    for (const [episode, limit] of Object.entries(episodes as Record<string, unknown>)) {
      if (!Number.isSafeInteger(Number(episode)) || Number(episode) <= 0 || String(Number(episode)) !== episode
        || typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 0) {
        throw new Error('Invalid episode video budget entry')
      }
      limits[episode] = limit
    }
    result[project] = limits
  }
  return result
}

/** Sum one project's settled spend and in-flight reservations. */
async function summarise(ledger: JubianLedger, records: readonly JubianLedgerRecord[], scriptId: number,
  batches?: Record<string, UpscaleBatch>): Promise<{
  settled: number
  reserved: number
  unquoted: string[]
  unattributed: string[]
  units: Set<string>
}> {
  const summary = { settled: 0, reserved: 0, unquoted: [] as string[], unattributed: [] as string[],
    units: new Set<string>() }
  const matched = new Set(upscaleReceiptLinks(scriptId, batches ?? {}, records).values())
  for (const record of records) {
    if (!SPENDING_METHODS.has(record.method)) continue
    // Trusted pre-dispatch evidence makes this record a zero-cost historical intent.
    // A resume reopens the same record and makes its original quote a reservation again.
    if (record.outcome === 'not_sent') continue
    if (record.script_id === null) {
      // A charge nobody attributed cannot be counted against any project's limit.
      summary.unattributed.push(record.record_id)
      continue
    }
    if (record.script_id !== scriptId) continue
    if (matched.has(record)) continue
    if (record.method === 'video_upscale' && record.upscale_batch_id && record.upscale_source_task_id
      && batches?.[record.upscale_batch_id]?.source_task_ids.includes(record.upscale_source_task_id)) continue
    const cents = centsOf(record.quoted_amount)
    if (cents === null || record.quote_unit === null) {
      summary.unquoted.push(record.record_id)
      continue
    }
    summary.units.add(record.quote_unit)
    if (record.outcome === 'accepted') summary.settled += cents
    else summary.reserved += cents
  }
  if (ledger.unpricedVideoKeys) summary.unquoted.push(...await ledger.unpricedVideoKeys(scriptId, records))
  return summary
}

/**
 * Decide whether a paid call or an internally verified free subtitle erasure may be sent.
 * @param input - The ledger, the method about to run, its project, and the quote observed for it.
 * @returns The decision, with the amounts it was made from.
 * @throws {Error} When the authorization file is invalid or the automatic CNY limit is malformed.
 */
export async function checkBudget(input: {
  readonly ledger: JubianLedger
  readonly method: JubianLedgerMethod
  readonly scriptId?: number | undefined
  readonly quote?: { amount?: string | undefined; unit?: string | undefined } | undefined
  /** Tool-owned evidence from one exact live zero-priced Fire subtitle-erasure catalogue row. */
  readonly verifiedFreeSubtitleErase?: boolean | undefined
  /** Source identity resolved by the ordinary cloud-HD paid adapter. */
  readonly upscaleSourceTaskId?: number | undefined
  /** Identically priced requests reserved together before any is sent. */
  readonly count?: number | undefined
  readonly authorizationPath?: string | undefined
}): Promise<BudgetDecision> {
  const count = input.count ?? 1
  if (!Number.isSafeInteger(count) || count < 1) throw new TypeError('Jubian budget count must be a positive safe integer')
  const records = await input.ledger.records()
  const scriptId = input.scriptId ?? null
  const empty = { settledCents: 0, reservedCents: 0 }
  if (!SPENDING_METHODS.has(input.method)) return { status: 'authorized', reason: '', ...empty }

  if (input.method === 'erase_subtitle' && input.verifiedFreeSubtitleErase === true
    && input.quote?.amount === '0.00' && input.quote.unit === 'CNY'
    && scriptId !== null && Number.isSafeInteger(scriptId) && scriptId > 0) {
    return { status: 'authorized', reason: '', ...empty, chargedAmount: '0.00', chargedUnit: 'CNY' }
  }

  const path = input.authorizationPath ?? authorizationPathFor(input.ledger.root)
  const authorization = await readAuthorization(path)
  const autoLimitCents = input.ledger.defaultLimitCents?.()
  if (autoLimitCents !== undefined && (!Number.isSafeInteger(autoLimitCents) || autoLimitCents < 0)) {
    throw new Error('Jubian budget: automatic series limit must be nonnegative safe integer cents')
  }
  if (authorization === undefined && autoLimitCents === undefined) {
    return { status: 'refused', ...empty,
      reason: `本次是计费调用，而 ${path} 不存在，项目未获授权，不会提交。`
        + '请由使用者确认项目及预算，再由可信操作方在该文件里写'
        + ' {"version":1,"projects":{"<项目ID>":{"limit":"200","unit":"CNY","note":"谁在何时授权"}}}。' }
  }
  if (scriptId === null || !Number.isSafeInteger(scriptId) || scriptId <= 0) {
    return { status: 'refused', ...empty,
      reason: '这次计费调用没有带项目 ID，或项目 ID 无效，无法对上整部剧的授权额度。请先确认剧变 script_id。' }
  }
  const batches = authorization?.upscale_batches?.[String(scriptId)]
  const savedEntry = authorization?.projects[String(scriptId)]
  if (input.method === 'video_upscale' && batches && Object.keys(batches).length) {
    const history = await summarise(input.ledger, records, scriptId, batches)
    if ((savedEntry && savedEntry.unit !== 'CNY') || history.unattributed.length || history.unquoted.length || [...history.units].some(unit => unit !== 'CNY')) {
      return { status: 'refused', ...empty, reason: '历史收费归属、单位或预留仍未核清，保留高清原任务待对账。' }
    }
    return checkUpscale(batches, scriptId, input.upscaleSourceTaskId, records, input.quote, count)
  }
  if (authorization !== undefined && savedEntry === undefined && autoLimitCents === undefined) {
    return { status: 'refused', ...empty,
      reason: `项目 ${String(scriptId)} 没有授权记录（${path} 里没有这一项）。`
        + '请由人在该文件里写上这个项目的 limit 与 unit，模型不能自己授权消费。' }
  }
  if (autoLimitCents !== undefined && savedEntry !== undefined && savedEntry.unit !== 'CNY') {
    return { status: 'refused', ...empty,
      reason: `项目 ${String(scriptId)} 的历史授权单位 ${savedEntry.unit} 与自动预算 CNY 不一致。` }
  }
  const entry = savedEntry ?? { limit: ((autoLimitCents as number) / 100).toFixed(2), unit: 'CNY' }
  if (input.quote?.unit !== undefined && input.quote.unit !== entry.unit) {
    return { status: 'refused', ...empty,
      reason: `本次计费报价单位 ${input.quote.unit} 与项目授权单位 ${entry.unit} 不一致。` }
  }
  const limitCents = centsOf(entry.limit) as number
  const summary = await summarise(input.ledger, records, scriptId, batches)
  const base = { limitCents, settledCents: summary.settled, reservedCents: summary.reserved }
  if (summary.unattributed.length > 0) {
    return { status: 'refused', ...base,
      reason: `账本里有 ${String(summary.unattributed.length)} 笔计费记录没有项目归属（${summary.unattributed.slice(0, 5).join('、')}），`
        + '它们可能属于任何项目，无法证明本项目没超上限。请人工核对这些记录后再继续。' }
  }
  if (summary.unquoted.length > 0) {
    return { status: 'refused', ...base,
      reason: `账本里有 ${String(summary.unquoted.length)} 笔计费记录没有报价（${summary.unquoted.slice(0, 5).join('、')}），`
        + '花费未知，不能把它们当成 0。请先补齐这些调用点的报价，或人工确认金额后再继续。' }
  }
  if ([...summary.units].some(unit => unit !== entry.unit)) {
    return { status: 'refused', ...base,
      reason: `账本里的报价单位是 ${[...summary.units].join('、')}，而授权写的是 ${entry.unit}：单位不一致不能相加比较。` }
  }
  const quoteCents = centsOf(input.quote?.amount)
  const estimate = entry.estimates?.[input.method]
  const estimateCents = centsOf(estimate)
  // A call that cannot quote itself is charged against the operator's estimate for
  // that method. Without either, the amount is unknown and the call is refused:
  // counting it as zero would make the cap meaningless exactly where it matters.
  const chargeCents = quoteCents ?? estimateCents
  if (chargeCents === null) {
    return { status: 'refused', ...base,
      reason: `这次 ${input.method} 没有报价，无法证明它落在 ${(limitCents / 100).toFixed(2)} ${entry.unit} 之内。`
        + (input.method === 'image_generate'
          ? '生图需要按张人民币价格或已授权的单次估算。目录中的用量费率须换算为本次金额。'
          : input.method === 'storyboard_native_submit'
            ? '请由 Agent 先从当前项目模型目录取得计价信息，按本包内容提供 estimated_cost_cny 与 estimate_basis；'
            : '请先从当前目录取得本次操作的计价信息；')
        + '无需让用户填写单次估价；无法估价时明确报告缺失的计价依据，不把未知费用当作零。' }
  }
  if (chargeCents === 0) {
    return { status: 'refused', ...base,
      reason: `计费方法 ${input.method} 的每笔报价或估算必须至少为 0.01 ${entry.unit} 的正数；`
        + '零价或不足一分的金额不能作为预算预留。' }
  }
  const aggregate = chargeCents * count
  const total = summary.settled + summary.reserved + aggregate
  if (!Number.isSafeInteger(aggregate) || !Number.isSafeInteger(total) || total > limitCents) {
    const from = quoteCents === null ? '按授权文件里的估算' : '按报价'
    return { status: 'refused', ...base,
      reason: `本次${from}每笔 ${(chargeCents / 100).toFixed(2)} ${entry.unit}、共 ${count} 笔，`
        + `已受理报价占账 ${(summary.settled / 100).toFixed(2)}、在途预留 ${(summary.reserved / 100).toFixed(2)}，`
        + `合计将超过项目 ${String(scriptId)} 的授权上限 ${(limitCents / 100).toFixed(2)} ${entry.unit}。`
        + '占账按报价或估算计算，实扣以供应商账单为准。'
        + '额度不足时用 ask_user_question 确认新的项目总额度；用户已明确金额时，使用 jubian_budget 更新并回读，不修改配置文件或重复询问。' }
  }
  return { status: 'authorized', ...base, reason: '',
    chargedAmount: quoteCents === null ? (chargeCents / 100).toFixed(2) : input.quote?.amount,
    chargedUnit: entry.unit,
    ...(quoteCents === null ? { estimated: true } : {}) }
}

/** User evidence recorded with a project ceiling; callers verify the actual user source. */
export interface BudgetApproval {
  kind: 'user-message' | 'user-answer' | 'settings'
  reference: string
  text: string
}

/** Reviewed project ceiling and exact authorization-file revision to replace. */
export interface ProjectBudgetUpdate {
  script_id: number
  limit_cents: number
  expected_revision: string
  authorization: BudgetApproval
}

function projectId(value: number): void {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error('Budget script_id must be a positive safe integer')
}

function checksum(value: string): string { return createHash('sha256').update(value).digest('hex') }

async function contentsOf(path: string): Promise<string | undefined> {
  try { return await readFile(path, 'utf8') } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

/**
 * Read the same effective ceiling that the next paid claim uses, with real ledger totals.
 * @param ledger - Current ledger and live default-budget reader.
 * @param scriptId - Exact remote project identity.
 * @returns Authorization-file revision, effective limit and accounted spend/reservations.
 */
export async function readProjectBudget(ledger: JubianLedger, scriptId: number): Promise<ProjectBudget> {
  projectId(scriptId)
  const path = authorizationPathFor(ledger.root)
  const contents = await contentsOf(path)
  const authorization = contents === undefined ? undefined : parseAuthorization(contents, path)
  const entry = authorization?.projects[String(scriptId)]
  const fallback = ledger.defaultLimitCents?.()
  if (fallback !== undefined && (!Number.isSafeInteger(fallback) || fallback < 0)) throw new Error('Invalid default project budget')
  const limit = entry === undefined ? fallback ?? null : centsOf(entry.limit)
  const records = await ledger.records()
  const batches = authorization?.upscale_batches?.[String(scriptId)]
  const episodeLimits = authorization?.episode_video_limits?.[String(scriptId)]
  const summary = await summarise(ledger, records, scriptId, batches)
  const unit = entry?.unit ?? 'CNY'
  const complete = summary.unquoted.length === 0 && summary.unattributed.length === 0
    && [...summary.units].every(currency => currency === unit)
  return { script_id: scriptId, limit_cents: limit, unit,
    ...(batches ? { upscale_batches: Object.entries(batches).map(([id, batch]) => upscaleBalance(scriptId, id, batch, records)) } : {}),
    source: entry === undefined ? fallback === undefined ? 'unconfigured' : 'default' : 'project',
    ...(episodeLimits === undefined ? {} : { episode_video_limits_cents: episodeLimits }),
    settled_cents: summary.settled, reserved_cents: summary.reserved,
    remaining_cents: limit === null || !complete ? null : Math.max(0, limit - summary.settled - summary.reserved),
    revision: checksum(JSON.stringify([contents ?? null, fallback ?? null])), authorization_path: path,
    note: entry?.note ?? '', accounting_complete: complete }
}

async function regularFile(path: string): Promise<void> {
  try {
    const entry = await lstat(path)
    if (entry.isSymbolicLink() || !entry.isFile()) throw new Error('Budget authorization output must be a regular file')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

/**
 * Commit an explicitly approved project ceiling without changing spend or reservations.
 * Shares the ledger reservation queue, uses an exclusive writer file and atomically replaces JSON.
 * @param ledger - Current ledger and live default-budget reader.
 * @param input - Exact project, integer CNY ceiling, read revision and verified user evidence.
 * @returns Real readback of the saved ceiling and existing accounting.
 */
export async function updateProjectBudget(ledger: JubianLedger, input: ProjectBudgetUpdate): Promise<ProjectBudget> {
  projectId(input.script_id)
  if (!Number.isSafeInteger(input.limit_cents) || input.limit_cents < 0) throw new Error('Budget must be nonnegative safe integer CNY cents')
  verifyApproval(input.authorization)
  const result = await editBudget(ledger, input.script_id, input.expected_revision, (document, before) => {
    if (before.unit !== 'CNY' || !before.accounting_complete) throw new Error('Budget accounting or currency is unresolved; reconcile before changing the ceiling')
    if (input.limit_cents < before.settled_cents + before.reserved_cents) throw new Error('Budget cannot be lower than settled and reserved spend')
    const projects = document.projects as Record<string, Record<string, unknown>>
    const previous = projects[String(input.script_id)] ?? {}
    if (previous.authorization_history !== undefined && !Array.isArray(previous.authorization_history)) {
      throw new Error('Budget authorization_history must be an array')
    }
    const history: unknown[] = previous.authorization_history ?? []
    const limit = (input.limit_cents / 100).toFixed(2)
    projects[String(input.script_id)] = { ...previous, limit, unit: 'CNY', note: input.authorization.text,
      authorization_history: [...history, { limit, ...input.authorization, at: new Date().toISOString() }] }
  })
  if (result.limit_cents !== input.limit_cents || result.source !== 'project') throw new Error('Budget readback did not match the approved ceiling')
  return result
}

/**
 * Read the approved base-video ceilings from the current ledger.
 * @param ledger - The operator's local Jubian ledger.
 * @returns The stored project and episode ceilings in CNY cents, when configured.
 */
export async function readEpisodeVideoLimits(ledger: JubianLedger): Promise<BudgetAuthorization['episode_video_limits']> {
  const authorization = await readAuthorization(authorizationPathFor(ledger.root))
  return authorization?.episode_video_limits
}

/**
 * Total existing base video reservations for the selected provider episodes.
 * @param ledger - The current local reservation ledger.
 * @param scriptId - The verified project ID.
 * @param episodeIds - The positively identified provider episodes being checked.
 * @param resolveEpisode - Optional lookup of original trusted previews for untagged historical rows.
 * @param signal - Cancellation of a foreground check.
 * @returns A total in CNY cents for each requested episode.
 */
export async function readEpisodeVideoReservations(ledger: JubianLedger, scriptId: number, episodeIds: Iterable<number>,
  resolveEpisode?: (record: JubianLedgerRecord) => Promise<number | undefined>, signal?: AbortSignal): Promise<Map<number, number>> {
  const totals = new Map([...episodeIds].map((id): [number, number] => [id, 0]))
  const records = await ledger.records()
  if ((await ledger.unpricedVideoKeys?.(scriptId, records))?.length) {
    throw new JubianError('BUDGET_EXCEEDED', '存在未恢复人民币预留的视频原单。请先沿原键对账。')
  }
  for (const record of records) {
    signal?.throwIfAborted()
    if (record.outcome === 'not_sent'
      || (record.method !== 'storyboard_native_submit' && record.method !== 'storyboard_generate')
      || (record.script_id !== null && record.script_id !== scriptId)) continue
    const episodeId = record.script_id === null ? undefined : record.video_episode_id ?? await resolveEpisode?.(record)
    if (episodeId === undefined) {
      throw new JubianError('BUDGET_EXCEEDED', '旧视频订单未核实分集归属。请沿原键对账，核实后再提交新视频。')
    }
    const prior = totals.get(episodeId)
    if (prior === undefined) continue
    const cents = record.quote_unit === 'CNY' ? centsOf(record.quoted_amount) : null
    if (cents === null || !Number.isSafeInteger(prior + cents)) {
      throw new JubianError('BUDGET_EXCEEDED', '本集旧视频订单缺少可核实的人民币预留金额。请先查原单。')
    }
    totals.set(episodeId, prior + cents)
  }
  return totals
}

/** Save a separately authorized base-video ceiling for each exact provider episode.
 * @param ledger - Current project ledger, shared with paid video reservations.
 * @param input - Bound project, verified provider episode IDs, amount and decision.
 * @param resolveEpisode - Optional lookup of original trusted previews for untagged historical rows.
 * @param signal - Cancellation before a budget is written.
 * @returns A readback of the saved limits without changing the project ceiling.
 */
export async function updateEpisodeVideoBudget(ledger: JubianLedger, input: {
  script_id: number
  episode_ids: readonly number[]
  limit_cents: number
  expected_revision: string
  authorization: BudgetApproval
}, resolveEpisode?: (record: JubianLedgerRecord) => Promise<number | undefined>, signal?: AbortSignal): Promise<ProjectBudget> {
  projectId(input.script_id)
  verifyApproval(input.authorization)
  if (input.authorization.kind !== 'user-answer' || input.episode_ids.length === 0
    || new Set(input.episode_ids).size !== input.episode_ids.length
    || input.episode_ids.some(episode => !Number.isSafeInteger(episode) || episode <= 0)
    || !Number.isSafeInteger(input.limit_cents) || input.limit_cents < 0) {
    throw new Error('An exact episode video budget requires a verified human answer, episode IDs and a CNY limit')
  }
  return await editBudget(ledger, input.script_id, input.expected_revision, async (document) => {
    const totals = await readEpisodeVideoReservations(ledger, input.script_id, input.episode_ids, resolveEpisode, signal)
    signal?.throwIfAborted()
    if ([...totals.values()].some(total => total > input.limit_cents)) {
      throw new JubianError('BUDGET_EXCEEDED', '分集基础视频额度不能低于当前已受理和未结的人民币预留。')
    }
    const all = parseEpisodeVideoLimits(document.episode_video_limits ?? {})
    const prior = all[String(input.script_id)] ?? {}
    all[String(input.script_id)] = { ...prior, ...Object.fromEntries(input.episode_ids.map(id => [String(id), input.limit_cents])) }
    document.episode_video_limits = all
    const history: unknown = document.episode_video_approval_history
    if (history !== undefined && !Array.isArray(history)) throw new Error('Invalid episode video budget approval history')
    const priorApprovals: unknown[] = history ?? []
    document.episode_video_approval_history = [
      ...priorApprovals,
      { ...input.authorization, script_id: input.script_id, episode_ids: input.episode_ids, limit_cents: input.limit_cents,
        at: new Date().toISOString() },
    ]
  })
}

/** Explicit approval for a fixed group of ordinary cloud 1080p source tasks. */
export interface UpscaleBudgetUpdate {
  script_id: number
  batch_id: string
  limit_cny: string
  source_task_ids: number[]
  charges?: UpscaleCharge[]
  expected_revision: string
  authorization: BudgetApproval
}

/** Register an explicitly approved HD budget while retaining the normal production ceiling.
 * @param ledger - Existing account ledger.
 * @param input - Verified operator scope, amounts and provider order observations.
 * @returns The complete readback after the atomic update.
 */
export async function updateUpscaleBatchBudget(ledger: JubianLedger, input: UpscaleBudgetUpdate): Promise<ProjectBudget> {
  projectId(input.script_id)
  verifyApproval(input.authorization)
  return editBudget(ledger, input.script_id, input.expected_revision, (document) => {
    const all = parseUpscaleBatches(document.upscale_batches ?? {})
    const scope = all[String(input.script_id)] ?? {}
    if (!input.batch_id || Object.hasOwn(Object.prototype, input.batch_id)) throw new Error('Invalid HD batch ID')
    const prior = scope[input.batch_id]
    if (prior && (prior.source_task_ids.length !== input.source_task_ids.length
      || !prior.source_task_ids.every(source => input.source_task_ids.includes(source)))) {
      throw new Error('Existing HD budget belongs to different source tasks')
    }
    const approval = { ...input.authorization, limit_cny: input.limit_cny, at: new Date().toISOString() }
    const batch = { limit_cny: input.limit_cny, source_task_ids: input.source_task_ids,
      note: input.authorization.text, charges: mergeCharges(prior?.charges ?? [], input.charges ?? []),
      authorization_history: [...prior?.authorization_history ?? [], approval] }
    document.upscale_batches = parseUpscaleBatches({ ...all, [input.script_id]: { ...scope, [input.batch_id]: batch } })
  })
}

/** Append verified remote receipts to an existing budget. This cannot change its scope or limit.
 * @param ledger - Account ledger whose original orders are being reconciled.
 * @param input - Observed original order identities and provider costs.
 * @returns Updated balances.
 */
export async function reconcileUpscaleBatchCharges(ledger: JubianLedger,
  input: { script_id: number; batch_id: string; charges: UpscaleCharge[] }): Promise<ProjectBudget> {
  projectId(input.script_id)
  return editBudget(ledger, input.script_id, undefined, (document) => {
    const all = parseUpscaleBatches(document.upscale_batches ?? {})
    const scope = all[String(input.script_id)]
    if (!scope || !Object.hasOwn(scope, input.batch_id)) throw new Error('Original HD budget is missing')
    const batch = scope[input.batch_id] as UpscaleBatch
    batch.charges = mergeCharges(batch.charges ?? [], input.charges)
    document.upscale_batches = parseUpscaleBatches(all)
  })
}

function verifyApproval(approval: BudgetApproval): void {
  if (!['user-message', 'user-answer', 'settings'].includes(approval.kind)
    || !approval.reference.trim() || !approval.text.trim()) throw new Error('Verified user authorization is required')
}

async function editBudget(ledger: JubianLedger, scriptId: number, expectedRevision: string | undefined,
  modify: (document: Record<string, unknown>, before: ProjectBudget) => void | Promise<void>): Promise<ProjectBudget> {
  return await withLedgerQueue(ledger.root, async () => {
    await mkdir(ledger.root, { recursive: true })
    const path = authorizationPathFor(ledger.root), lockPath = join(ledger.root, '.authorization.lock')
    await regularFile(path)
    await regularFile(lockPath)
    const lock = await open(lockPath, 'wx', 0o600)
    const temporary = `${path}.${randomBytes(12).toString('hex')}.tmp`
    try {
      const before = await readProjectBudget(ledger, scriptId)
      if (expectedRevision !== undefined && before.revision !== expectedRevision) throw new Error('Budget revision changed; read the current budget and retry the same approved amount')
      const contents = await contentsOf(path)
      const document = contents === undefined ? { version: 1, projects: {} } : JSON.parse(contents) as Record<string, unknown>
      await modify(document, before)
      const handle = await open(temporary, 'wx', 0o600)
      try { await handle.writeFile(`${JSON.stringify(document, null, 2)}\n`, 'utf8') } finally { await handle.close() }
      await regularFile(path)
      await rename(temporary, path)
      return await readProjectBudget(ledger, scriptId)
    } finally {
      try {
        try { await unlink(temporary) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
      } finally {
        try { await lock.close() } finally { await unlink(lockPath) }
      }
    }
  })
}
