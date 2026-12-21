import type { z } from 'zod'
import type { operatorEvidence } from './operator-boundary.ts'
import type { paidVideoIntent } from './video-intent.ts'

type State = ReturnType<typeof paidVideoIntent.stateSchema.parse>
type Evidence = Omit<z.infer<typeof operatorEvidence>, 'missing'> & { missing: readonly string[] }
type ScopeItem = {
  status: string
  confirmation_kind?: 'paid_previews' | 'project'
  prior_receipt?: boolean
  scope_feedback?: { kind: string }
}

/** Explicitly keep a blocked native submission from being delegated to a different tool or provider API. */
export const NO_ALTERNATE_VIDEO_SUBMISSION = '不得用终端、脚本、浏览器或供应商 API 代交。'

const decideAgain = '保留原预览，先按原键只读对账。已有单只查结果，状态不明不重投。'
  + '确需新付费时，由本人在原会话核对原话和预算，可复制原话修改后再决定是否发送。恢复目标、问进度或代转不算新决定。'

/** User guidance for the four local action-record failure modes. */
export const actionRecordGuidance = {
  action_record_missing: '未找到最新操作的本地记录。' + decideAgain,
  action_record_inactive: '最新操作的本地记录已失效，不能沿用旧请求。' + decideAgain,
  action_record_mismatch: '最新操作的本地记录与当前范围不一致。' + decideAgain,
  action_record_unreadable: '暂时无法读取最新操作的本地记录。保留预览，先按原键只读对账。读取恢复前不重投、不要求重发。',
} as const

const actionGuidance = '缺的是工具调用字段，不是用户的新授权。由 Agent 按原指令只读核对项目、实际分镜 ID 与 include/exclude，'
  + '沿用原预览、原键和逐卡报价，补 actions 后只重做一次 check_video_scope。不请用户填写字段或换说法。'
  + '本次未发单，不代表原单未受理；已有、在途或未知订单只查原单。证据未变不循环，不提交。'

/** Explain how to verify an existing result before considering a separately authorized upscale. */
export const existingVideoUpscaleGuidance = '当前请求只处理已有视频，不申请新的生成订单。'
  + '先用 jubian_video 的 tasks 或 subtasks 核对指定项目、采用的原结果和已有高清单；'
  + '确需新高清订单时，按高清入口的授权和预算核验后才用 jubian_video(method=upscale)。'

const guidance = {
  ...actionRecordGuidance,
  paused: '按当前暂停状态保留预览及原键。可免费查已有订单，不重问、不新增付费。',
  quote_only: '只读核对原单和同规格实时价格。向用户报告报价，不提交、不要求计费确认。',
  preparation_only: '只完成原范围内的免费准备或预览。预览不是付费授权，不要求用户重新说一遍。',
  upscale_only: existingVideoUpscaleGuidance,
  quote_missing: '由工具查当前模型目录与同规格计价依据，按原卡补估价。不要让用户填报价，不拆单或换键。',
  actions_missing: actionGuidance,
  budget_unverified: '先按原键只读核对原单与项目已结算、在途及本次预算。预算未能核实或不足，不补发、不拆单，也不要求重授权。',
  preview_version_unverified: '未能核对待选卡与同会话的原预览版本。先只读查当前采用卡和原单，确认无单后才准备当前版本；不按旧预览重发。',
  inventory_unverified: '先免费回读项目清单、卡序和原单，按已核实的对象与排除项对照原预览；不猜卡号或扩大范围。',
  prior_receipt: '只读核对上轮原预览、原键及回执。已有单只查结果，未证实本轮动作前不新增付费。',
  preview_presentation_unverified: '核对同会话上一轮实际展示的唯一原生预览、卡与原键。只生成了预览文件不算展示；找不到时保留原键，只查原单或展示待审预览，不代补审批。',
  configuration_unverified: '免费核对原生模型、画幅与已核实的限额；不能把未知规格或费用当成已通过。报告具体缺项，不要求改说法。',
  confirmation_pending: '只对已核实的原预览与原报价调用既有原生确认流程一次。未答复、已拒绝或证据未变，不另问、不代答。',
  confirmation_already_offered: '本轮原生确认入口已经使用；未有新指令或有效批准，不重复询问或提交。',
  project_unverified: '回原主会话核对已关联工作区和项目，只读确认原单。路径相似不代表归属，不猜项目。',
  evidence_unavailable: '保留原键与预览。仅在新的只读证据到齐后核对，不推断平台、账号或预算状态。',
  scope_unresolved: '先用已识别的动作、对象和限制核对真实卡、原预览及原单。仍不明确时报告具体差异，等新的本人指令；不要求照抄口令、卡号或费用。',
} as const

type RecoveryIssue = 'quote_missing' | 'inventory_unverified' | 'actions_missing' | 'actions_and_quote_missing'
  | 'budget_unverified' | 'preview_version_unverified' | 'configuration_unverified'

interface RecoveryInput {
  state?: State | undefined
  evidence?: Evidence | undefined
  items?: readonly ScopeItem[]
  issue?: RecoveryIssue | undefined
  confirmationOffered?: boolean
}

function recoveryReason(input: RecoveryInput, note: NonNullable<State['scopeNote']>['kind'] | undefined) {
  const { state, evidence, items = [], issue } = input
  const missing = evidence?.missing ?? []
  if (note) return note
  const explicitIntent = state?.grant || state?.boundary || state?.board?.mode === 'execute'
  if (missing.includes('preparation_only') || !explicitIntent && state?.previewRequest) return 'preparation_only'
  if (issue === 'quote_missing' || issue === 'inventory_unverified') return issue
  if (items.some(item => item.confirmation_kind === 'project' || item.status === 'workspace_required'
    || item.scope_feedback?.kind === 'project_unverified')) return 'project_unverified'
  if (input.confirmationOffered) return 'confirmation_already_offered'
  if (items.some(item => item.confirmation_kind === 'paid_previews')
    && items.every(item => item.status === 'needs_confirmation' || item.status === 'covered')) return 'confirmation_pending'
  if (missing.includes('preview_presentation') || items.some(item => item.scope_feedback?.kind === 'preview_presentation_unverified')) {
    return 'preview_presentation_unverified'
  }
  if (missing.includes('prior_selection') || items.some(item => item.prior_receipt === false
    || item.scope_feedback?.kind === 'continuation_needs_reconciliation')) return 'prior_receipt'
  if (missing.includes('settings')) return 'configuration_unverified'
  if (issue) return issue === 'actions_and_quote_missing' ? 'quote_missing' : issue
  if (items.length && items.every(item => item.status === 'unavailable')) return 'evidence_unavailable'
  return 'scope_unresolved'
}

type ScopeRecovery = {
  layer: 'muse_local'
  paid_provider_decision: 'not_requested'
  grants_approval: false
  reason: keyof typeof guidance
  instruction_id?: string
  recognized: {
    actions: number[]
    objects: number[]
    restrictions: number[]
    settings: number[]
    coordinates: ({ clause: number } & NonNullable<Evidence['clauses']>[number]['objects'][number])[]
  }
  unresolved: readonly string[]
  clarification: 'existing_native_confirmation_once' | 'none_from_this_result'
  retry: 'only_after_evidence_changes'
  next: string
}

/**
 * Explain local video preflight using the verified evidence already available to the Host.
 * @param input - Current intent, assembled preflight items and optional diagnostic reason.
 * @returns The recovery message and missing evidence, without a provider decision or approval.
 */
export function videoScopeRecovery(input: RecoveryInput): ScopeRecovery {
  const { state, evidence } = input
  const source = evidence?.source ?? state?.messageId ?? undefined
  const note = source && state?.scopeNote?.source === source ? state.scopeNote.kind : undefined
  const missing = evidence?.missing ?? []
  const record = input.items?.map(item => item.scope_feedback?.kind)
    .find((kind): kind is keyof typeof actionRecordGuidance => kind !== undefined && Object.hasOwn(actionRecordGuidance, kind))
  const reason = record ?? recoveryReason(input, note)
  const quoteAndActions = reason === 'quote_missing' && input.issue === 'actions_and_quote_missing'
  const clauses = evidence?.clauses ?? []
  const locate = (...roles: string[]) => clauses.filter(clause => roles.some(role => clause.roles.includes(role)))
    .map(clause => clause.index)
  return {
    layer: 'muse_local', paid_provider_decision: 'not_requested', grants_approval: false, reason,
    ...(source ? { instruction_id: source } : {}),
    recognized: {
      actions: locate('action'), objects: locate('object'), restrictions: locate('restriction', 'condition'), settings: locate('settings'),
      coordinates: clauses.flatMap(clause => clause.objects.map(object => ({ clause: clause.index, ...object }))),
    },
    unresolved: record ? [record]
      : reason === 'quote_missing' ? ['estimated_cost_cny', 'estimate_basis', ...(quoteAndActions ? ['actions'] : [])]
        : reason === 'actions_missing' ? ['actions'] : missing.length ? missing : [reason],
    clarification: reason === 'confirmation_pending' ? 'existing_native_confirmation_once' : 'none_from_this_result',
    retry: 'only_after_evidence_changes',
    next: '这是 Muse 本地预检，不是平台拒单或账号审批结论。保留原预览与原键。'
      + NO_ALTERNATE_VIDEO_SUBMISSION + guidance[reason] + (quoteAndActions ? actionGuidance : ''),
  }
}
