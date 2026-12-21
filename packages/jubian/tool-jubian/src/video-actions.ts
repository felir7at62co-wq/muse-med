/** A checked action selects frozen cards. It cannot confer authority on an agent. */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { JubianError, type BudgetDecision, type JubianLedger } from '@deepseek-ai/dsh-jubian'
import { z } from 'zod'
import { budgetCents } from './budget.ts'
import type { BoardMatch } from './board-intent.ts'
import { previewEpisode, type FrozenBatchItem } from './native.ts'
import { operatorBoundary, type operatorEvidence } from './operator-boundary.ts'
import { estimatedCostReservation } from './write.ts'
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
  description: 'check_video_scope：按用户意图提出动作和实际卡 ID 子集，同时传原预览、原键、逐卡估价与依据。按返回的 actions 和选中原预览提交；改意、换卡、改价或恢复先重新核对。提案不是授权。',
  properties: {
    operation: { type: 'string', enum: ['generate', 'fill_missing'], required: true, description: '生成或只补无原单的缺项。' },
    script_id: { type: 'integer', required: true, description: '原预览所属剧变项目。' },
    include: { type: 'array', items: { type: 'integer' }, required: true, description: '要执行的真实分镜卡 ID，不是序号、镜号或包号。' },
    exclude: { type: 'array', items: { type: 'integer' }, description: '从候选中排除的分镜卡 ID。' },
    target_refs: { type: 'array', items: { type: 'integer' },
      description: '由宿主按 include 顺序签回的原任务目标序号。首次不填，重检和提交原样带回，不可用卡号或包号代替。' },
    evidence_refs: { type: 'array', items: { type: 'string' },
      description: '可选，按选中原预览顺序关联 evidence：事件ID#动作分句号:对象分句号（上轮用 prior），从1开始。首次可省略，提交原样带回，不能用引用解除限制。' },
    max_cents: { type: 'integer', description: '可选：本组新增报价合计的额外上限（人民币分），不能提高用户或项目限额。' },
    checked_ref: { type: 'string', description: '提交时原样携带检查结果，不自填。' },
  },
} as const

function invalid(detail: string): never {
  throw new JubianError('INVALID_ARGUMENT', detail + ' 请保留原键，先查原单，再按当前指令和原预览重新核对 check_video_scope。')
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
 * @returns Checked subset and a deterministic change detector, never a payment grant.
 */
export async function checkedVideoActions(raw: unknown, cards: FrozenBatchItem[], source: readonly [string, string], submitting: boolean,
  loadOccupied: (included: FrozenBatchItem[]) => Promise<ReadonlySet<number>>,
  boundary?: z.infer<typeof operatorBoundary>, evidence?: z.infer<typeof operatorEvidence>, match?: BoardMatch): Promise<CheckedVideoPlan> {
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
  const included = cards.filter(({ preview }) => requested.has(preview.storyboardId))
  const occupied = operation === 'fill_missing' && !submitting ? await loadOccupied(included) : new Set<number>()
  const selected = included.filter(({ preview }) => !occupied.has(preview.storyboardId))
  const ids = selected.map(item => item.preview.storyboardId)
  const omitted = [...exclude, ...include.filter(card => occupied.has(card))]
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
    invalid('所引用的目标与当前任务或分镜顺序不一致。请核对当前会话的原始选择。')
  }
  const links = refs && evidence?.source === source[1] && (derived || !evidence.missing.length)
    ? locateActions(evidence, scope, refs) : undefined
  if (parsed.data.evidence_refs && JSON.stringify(parsed.data.evidence_refs) !== JSON.stringify(links)) {
    invalid('动作与对象没有对应当前用户事件，不能用旧引用或局部原话代替本轮要求。')
  }
  let total = 0
  const facts = selected.map((item) => {
    const quote = estimatedCostReservation(item)
    if (!quote) return
    total += budgetCents(quote.amount)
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
    ...(match ? [match.inventory] : [])])).digest('hex')
  if (submitting && !checked_ref || checked_ref && checked_ref !== fingerprint) {
    invalid('提案未核对或用户任务、卡片、顺序、原键、报价已变动。')
  }
  return { selected, actions: { ...binding, checked_ref: fingerprint }, ...(match ? { match } : {}) }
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
