/** A checked action selects frozen cards. It cannot confer authority on an agent. */
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { JubianError, type BudgetDecision, type JubianLedger } from '@deepseek-ai/dsh-jubian'
import { z } from 'zod'
import { budgetCents } from './budget.ts'
import type { BoardMatch } from './board-intent.ts'
import type { VideoPaymentTarget } from './video-intent.ts'
import { previewEpisode, type FrozenBatchItem } from './native.ts'
import { operatorBoundary, type operatorEvidence } from './operator-boundary.ts'
import { estimatedCostReservation } from './write.ts'
import { checkedQuote, VideoQuoteMismatch, type CheckVideoQuote } from './video-quote.ts'
import { assertProposalExposure } from './request-exposure.ts'

const id = z.number().int().positive()
const proposal = z.strictObject({
  operation: z.enum(['generate', 'fill_missing']),
  script_id: id,
  include: z.array(id).nonempty(),
  exclude: z.array(id).optional(),
  target_refs: z.array(id).optional(),
  evidence_refs: z.array(z.string().min(1)).optional(),
  max_cents: id.optional(),
  checked_ref: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
})

/** Model-facing proposal; only native scope checks decide whether these cards can be submitted. */
export const videoActionArgument = {
  type: 'object', additionalProperties: false,
  description: 'check_video_scope 只读预检。按本人委托传本次操作、项目和真实卡 ID，保留排除项、限额、原预览、原键、逐卡报价与依据。新目标不复制上次回执。仅同一目标提交时原样回传核准的 actions 和选中原预览。改意、换卡、改价或恢复先重新核对。提案不是授权。',
  properties: {
    operation: { type: 'string', enum: ['generate', 'fill_missing'], required: true, description: '生成或只补无原单的缺项。' },
    script_id: { type: 'integer', required: true, description: '原预览所属剧变项目。' },
    include: { type: 'array', items: { type: 'integer' }, required: true, description: '要执行的真实分镜卡 ID，不是序号、镜号或包号。' },
    exclude: { type: 'array', items: { type: 'integer' }, description: '从候选中排除的分镜卡 ID。' },
    target_refs: { type: 'array', items: { type: 'integer' },
      description: '宿主按 include 顺序返回的目标序号。首次或新目标预检不传，不用卡号或包号代替。' },
    evidence_refs: { type: 'array', items: { type: 'string' },
      description: '宿主按选中原预览顺序返回的用户指令证据。首次或新目标预检不传，不自行编写或用引用解除限制。' },
    max_cents: { type: 'integer', description: '可选：本组新增报价合计的额外上限（人民币分），不能提高用户或项目限额。' },
    checked_ref: { type: 'string', description: '仅用于对应提交。首次或新目标预检不传，不自填。' },
  },
} as const

const staleReference = '新目标预检不传旧引用 target_refs、evidence_refs、checked_ref。仅按当前委托修正提案，不改目标、排除项、报价、限额或原键，不要求用户重发。'

function invalid(detail: string): never {
  throw new JubianError('INVALID_ARGUMENT', detail + ' 请保留原键，先查原单，再按当前指令和原预览重新核对 check_video_scope。')
}

/**
 * Manage a local witness for the currently recorded video order scope.
 * @param path - Local witness file owned by this order context.
 * @returns Operations to read, invalidate and assert the witness remains current.
 */
export function videoOrderContext(path: string): {
  read: () => Promise<string | undefined>
  invalidate(): Promise<void>
  assertCurrent(previous: string | undefined): Promise<void>
} {
  let pending: Promise<void> | undefined
  const read = async () => {
    const write = pending
    let value: string | undefined
    try {
      await write
      value = await readFile(path, 'utf8').catch((error: unknown) => {
        if (!write && error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
        throw error
      })
    } catch {
      return invalid('结算配置变更记录无法核实。')
    }
    if (pending !== write || value !== undefined && !z.uuid().safeParse(value).success) {
      invalid('结算配置记录已变动或无法核实。')
    }
    return value
  }
  return {
    read,
    invalidate() {
      const next = randomUUID()
      const previous = pending ?? Promise.resolve()
      pending = previous.catch(() => undefined).then(() => writeFileAtomic(path, next, { mode: 0o600, dirMode: 0o700 }))
      return pending
    },
    async assertCurrent(previous: string | undefined) {
      const observed = pending
      const current = await read()
      if (observed !== pending || current !== previous) invalid('结算配置已更新，旧付费预检已失效。')
    },
  }
}

/** A rejected reference with a proposal for a fresh read-only check, never a receipt. */
export class VideoActionRecheck extends JubianError {
  constructor(detail: string, readonly recheck: Omit<z.infer<typeof proposal>, 'target_refs' | 'evidence_refs' | 'checked_ref'>) {
    super('INVALID_ARGUMENT', detail + ' 保留原键，先查原单，不重投。')
  }
}

/** An otherwise valid selection lacks a per-card price or its basis. */
export class VideoEstimateRequired extends JubianError {
  constructor() {
    super('INVALID_ARGUMENT', '缺少逐卡 estimated_cost_cny 和 estimate_basis，先免费查同规格报价。'
      + ' 请保留原键，先查原单，再按当前指令和原预览重新核对 check_video_scope。')
  }
}

function previewOrientation(raw: unknown) {
  if (typeof raw !== 'string') return
  let payload: unknown
  try { payload = JSON.parse(raw) } catch { return }
  const config = z.object({ ratio: z.string().regex(/^[1-9]\d{0,5}:[1-9]\d{0,5}$/u) }).safeParse(payload)
  if (!config.success) return
  const [width, height] = config.data.ratio.split(':').map(Number)
  if (!width || !height || width === height) return
  return width < height ? 'portrait' : 'landscape'
}

interface CheckedVideoPlan {
  checkQuote?: CheckVideoQuote
  object?: NonNullable<VideoPaymentTarget['checkedAction']>['object']
  selected: FrozenBatchItem[]
  actions: z.infer<typeof proposal> & { checked_ref: string }
  match?: BoardMatch
  rows?: Record<string, unknown>[] | undefined
}

function locateActions(evidence: z.infer<typeof operatorEvidence>, boundary: z.infer<typeof operatorBoundary>, refs: number[]) {
  const actions = evidence.clauses.filter(part => part.roles.includes('action'))
  const links: string[] = []
  for (const ref of refs) {
    const episode = boundary.slices[ref - 1]?.episode
    if (!episode) return
    const subjects = evidence.clauses.filter(part => part.objects.some(group =>
      !group.negative && group.unit === 'episode' && group.values.includes(episode)))
    const subject = subjects.length === 1 ? subjects[0] : undefined
    const action = subject?.roles.includes('action') ? subject : actions.length === 1 ? actions[0] : undefined
    if (!action || !subject && !boundary.priorRound && !boundary.choiceRound) return
    links.push(evidence.source + '#' + String(action.index) + ':' + String(subject?.index ?? 'prior'))
  }
  return links
}

/**
 * Join the model's proposal to the Host's live operator turn and original previews.
 * @param raw - Untrusted tool argument.
 * @param cards - Validated, distinct cards and keys in one physical project.
 * @param source - Owner and effective operator event, not a caller-supplied identity.
 * @param submitting - Require an exact echo of the checked subset at dispatch.
 * @param loadOccupied - Read-only reconciliation for a fill-only request, before pricing the missing subset.
 * @param boundary - Host-projected terms of the original operator event, including any earlier preparation.
 * @param evidence - Host-only source locations for the effective turn. Locations never widen a boundary.
 * @param match - Optional private proof from the complete live board and original request.
 * @param orderContext - Optional frozen order witness checked against the current scope.
 * @param object - Host-only identification of the proposed original card.
 * @returns Checked subset and a deterministic change detector, never a payment grant.
 */
export async function checkedVideoActions(raw: unknown, cards: FrozenBatchItem[], source: readonly [string, string], submitting: boolean,
  loadOccupied: (included: FrozenBatchItem[]) => Promise<ReadonlySet<number>>,
  boundary?: z.infer<typeof operatorBoundary>, evidence?: z.infer<typeof operatorEvidence>, match?: BoardMatch,
  orderContext?: string, object?: CheckedVideoPlan['object']): Promise<CheckedVideoPlan> {
  const parsed = proposal.safeParse(raw)
  if (!parsed.success) invalid('操作提案字段不完整或不支持。')
  const { operation, script_id, include, exclude = [], max_cents, checked_ref } = parsed.data
  const requested = new Set(include)
  const blocked = new Set(exclude)
  if (requested.size !== include.length || blocked.size !== exclude.length || include.some(card => blocked.has(card))
    || cards.some(({ preview }) => preview.scriptId !== script_id || !(requested.has(preview.storyboardId)
      || !submitting && blocked.has(preview.storyboardId)))
    || cards.filter(({ preview }) => requested.has(preview.storyboardId)).length !== requested.size) {
    invalid('提案项目、目标、排除项与原预览不一致，不猜测卡号。')
  }
  if (match?.completeInput && !submitting) {
    const [episode, extra] = match.inventory
    if (!episode || extra || requested.size !== episode.length || episode.some(card => !requested.has(card))) {
      invalid('整集已建分镜与提案不一致。请先按本集原卡完整核对，再按原单只补缺项。')
    }
  }
  const included = cards.filter(({ preview }) => requested.has(preview.storyboardId))
  const occupied = (operation === 'fill_missing' || object) && !submitting ? await loadOccupied(included) : new Set<number>()
  const selected = included.filter(({ preview }) => !occupied.has(preview.storyboardId))
  const ids = selected.map(item => item.preview.storyboardId)
  const excluded = object?.excluded
  if (excluded && exclude.length && (excluded.length !== blocked.size || excluded.some(id => !blocked.has(id)))) {
    invalid('排除提案与本轮原卡核验不一致。保留原预览、原键和原报价，按原委托重新免费核对。')
  }
  const omitted = [...excluded ?? exclude, ...include.filter(card => occupied.has(card))]
  const derived = evidence?.source === source[1] ? evidence.relations : undefined
  const terms = boundary ?? derived ?? match?.boundary
  const scope = terms && operatorBoundary.parse(terms)
  if (scope?.orientation && selected.some(({ preview }) => previewOrientation(preview.payload.modelConfig) !== scope.orientation)) {
    invalid('预览画幅缺失或与用户指定方向不符。请保留原单，核对分镜比例后免费更新预览。')
  }
  const refs = scope && selected.map(({ preview }) => {
    const { episode } = previewEpisode(preview.payload)
    return scope.slices.findIndex(row => row.episode === episode) + 1
  })
  if (parsed.data.target_refs && JSON.stringify(parsed.data.target_refs) !== JSON.stringify(refs)) {
    const detail = '所引用的目标与当前任务或分镜顺序不一致。' + staleReference
    const prior = parsed.data.target_refs
    const [card] = cards
    if (!submitting && !checked_ref && operation === 'generate' && card && cards.length === 1 && prior.length === 1
      && scope?.source === source[1] && evidence?.source === source[1] && !evidence.missing.length
      && refs?.[0] && locateActions(evidence, scope, refs) && parsed.data.evidence_refs
      && JSON.stringify(parsed.data.evidence_refs) === JSON.stringify(locateActions(evidence, scope, prior))) {
      const price = estimatedCostReservation(card)
      if (price && (max_cents === undefined || budgetCents(price.amount) <= max_cents)) {
        const { target_refs: _targets, evidence_refs: _links, checked_ref: _receipt, ...recheck } = parsed.data
        throw new VideoActionRecheck(detail, recheck)
      }
    }
    invalid(detail)
  }
  const links = refs && evidence?.source === source[1] && (derived || !evidence.missing.length || scope.exclusion && excluded)
    ? locateActions(evidence, scope, refs) : undefined
  if (parsed.data.evidence_refs && JSON.stringify(parsed.data.evidence_refs) !== JSON.stringify(links)) {
    invalid('动作与对象没有对应当前用户事件，不能用旧引用或局部原话代替本轮要求。' + staleReference)
  }
  const menuPrices = match?.completeInput && match.boundary.menuReferenceSeq !== undefined
    ? new Map<string, number>() : undefined
  let total = 0
  const facts = selected.map((item) => {
    const quote = estimatedCostReservation(item)
    if (!quote) return
    const cents = budgetCents(quote.amount)
    total += cents
    menuPrices?.set(item.idempotency_key, cents)
    return [item.preview_path, item.idempotency_key, quote.amount, item.estimate_basis]
  })
  if (!Number.isSafeInteger(total) || max_cents !== undefined && total > max_cents) {
    throw new JubianError('BUDGET_EXCEEDED', '候选清单报价合计超出提案上限。仅保留预览，不拆单、不自动提高预算。')
  }
  if (facts.includes(undefined)) {
    if (checked_ref) invalid('核对回执缺少原报价，不能用旧引用代替本次核对。')
    throw new VideoEstimateRequired()
  }
  const binding = { operation, script_id, include: ids, ...(omitted.length ? { exclude: omitted } : {}),
    ...(refs ? { target_refs: refs } : {}),
    ...(links ? { evidence_refs: links } : {}),
    ...(max_cents === undefined ? {} : { max_cents }) }
  const fingerprint = createHash('sha256').update(JSON.stringify([source, binding, facts, scope,
    ...(match ? [match.inventory] : []), ...(match?.placeholders ? [match.placeholders] : []),
    ...(match?.collection ? [match.collection] : []),
    ...(object ? [object.digest] : []),
    ...(orderContext === undefined ? [] : [{ orderContext }])])).digest('hex')
  if (submitting && !checked_ref || checked_ref && checked_ref !== fingerprint) {
    const changed = orderContext === undefined ? '' : '结算配置或提案已变动，先免费重新核对。'
    invalid(changed + '提案未核对或用户任务、卡片、顺序、原键、报价已变动。' + staleReference)
  }
  let checkQuote: CheckVideoQuote | undefined
  if (match?.priceLink !== undefined) checkQuote = checkedQuote(match.priceLink, match.receiptCards, selected)
  else if (menuPrices) {
    checkQuote = (key, current) => {
      if (!current || menuPrices.get(key) !== current.cents) {
        throw new VideoQuoteMismatch('INVALID_ARGUMENT', '整集原卡的当前目录估价与本次提案不一致。保留原键，先免费核对同规格报价。')
      }
    }
  }
  return { selected, actions: { ...binding, checked_ref: fingerprint }, ...(match ? { match } : {}),
    ...(object ? { object } : {}), ...(checkQuote ? { checkQuote } : {}) }
}

/**
 * Check one operator batch cumulatively. Inside the native reservation lock remember the selected
 * keys before the ledger write. Keys without an intent are not orders. No other project's or prior
 * task's spend is subtracted from this allowance; the project budget remains independently binding.
 * @param ledger - Host ledger.
 * @param scope - Private live operator receipt and ceiling, in cents.
 * @param plan - Original priced keys verified against the current operator event.
 * @param reservation - Aggregate decision only while holding the native writer lock.
 */
export async function checkActionBudget(ledger: JubianLedger, scope: { file: string; limit: number },
  plan: CheckedVideoPlan, reservation?: BudgetDecision): Promise<void> {
  const script = plan.actions.script_id
  const refuse = () => new JubianError('BUDGET_EXCEEDED', '本批累计预留超出用户指定金额或原记录不完整。请核对原单，不拆批、不调整项目限额。')
  const old = await readFile(scope.file, 'utf8').then(value => z.array(z.string().min(1)).parse(JSON.parse(value)))
    .catch(() => { throw refuse() })
  const keys = new Set(old)
  const records = new Map((await ledger.records()).map(record => [record.idempotency_key, record]))
  let remaining = scope.limit
  for (const key of keys) {
    const entry = records.get(key)
    if (!entry || entry.outcome === 'not_sent') continue
    if (entry.script_id !== script || entry.quote_unit !== 'CNY' || !entry.quoted_amount) throw refuse()
    remaining -= budgetCents(entry.quoted_amount)
  }
  const estimates = []
  for (const item of plan.selected) {
    const quote = estimatedCostReservation(item)
    if (!quote) throw refuse()
    const existing = records.get(item.idempotency_key)
    if (!existing || existing.outcome === 'not_sent') {
      estimates.push(budgetCents(quote.amount))
      keys.add(item.idempotency_key)
    }
  }
  const total = estimates.reduce((sum, amount) => sum + amount, 0)
  if (!Number.isSafeInteger(total) || total > remaining) throw refuse()
  if (!reservation) {
    if (estimates.length) await assertProposalExposure(ledger, script, Number.MAX_SAFE_INTEGER, estimates)
    return
  }
  if (reservation.status !== 'authorized' || reservation.chargedUnit !== 'CNY'
    || !reservation.chargedAmount || budgetCents(reservation.chargedAmount) !== total) throw refuse()
  if (keys.size !== old.length) await writeFileAtomic(scope.file, JSON.stringify([...keys]), { mode: 0o600 })
}
