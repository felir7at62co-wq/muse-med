import type { Agent } from '@deepseek-ai/dsh-agent'
import { readProjectBudget, type JubianLedger } from '@deepseek-ai/dsh-jubian'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { z as schema } from 'zod'
import { paymentTarget, readVideoBatchPreviews } from './native.ts'
import { actionState, hasCurrentPreview, type paidVideoIntent, pendingOperator, sameVideoProjectDirectory } from './video-intent.ts'
import { recoveryProject } from './video-recovery-project.ts'
import { need } from './write.ts'

type Scope = ReturnType<typeof paidVideoIntent.stateSchema.parse>
const heldRow = schema.object({ status: schema.literal('waiting_for_voice_reference'), put_sent: schema.literal(false),
  storyboard_id: schema.number().int().positive(), idempotency_key: schema.string().regex(/^[a-f0-9]{64}$/u),
  preview_path: schema.string().min(1) })
const nativeOutcome = schema.object({ storyboard_id: schema.number().optional(), idempotency_key: schema.string().optional() })
const videoPreparation = schema.object({ storyboardId: schema.number().int().positive(),
  idempotencyKey: heldRow.shape.idempotency_key, preview_path: heldRow.shape.preview_path })
const submittedVideo = schema.object({ status: schema.literal('submitted'), outcome: schema.literal('accepted'),
  put_sent: schema.literal(true), task_id: schema.string().trim().min(1), storyboard_id: heldRow.shape.storyboard_id.optional(),
  idempotency_key: heldRow.shape.idempotency_key, preview_path: heldRow.shape.preview_path })
const reconciledVideo = submittedVideo.extend({
  outcome: schema.literal('unknown'), put_sent: schema.literal(false), replayed: schema.literal(true),
})
type Replacement = schema.infer<typeof videoPreparation> & { confirmed: boolean }
type HeldWait = {
  receipt: schema.infer<typeof heldRow>
  observedAt: SessionEvent['seq']
}

function objectFromText(text: string): unknown {
  if (text.length > 128 * 1024) return undefined
  try { return JSON.parse(text) } catch { return undefined }
}

/**
 * Fold recorded storyboard calls into unresolved voice waits and the evidence available to reconcile them.
 * @param events - Ordered session events for the current goal observation.
 * @returns The remaining waits with their receipt sequence and related evidence, or undefined after a directory or model switch.
 */
export function outstandingWaits(events: readonly SessionEvent[]): {
  waits: HeldWait[]
  replacements: Map<number, Replacement>
  pending: Set<string>
  readbacks: Map<string, schema.infer<typeof reconciledVideo> | null>
} | undefined {
  const calls = new Map<string, { keys: Set<string>; preparing?: number; reconcileOnly?: true }>()
  const waits = new Map<number, HeldWait>()
  const replacements = new Map<number, Replacement>()
  const readbacks = new Map<string, schema.infer<typeof reconciledVideo> | null>()
  const unconfirmedReadbacks = new Set<string>()
  for (const event of events) {
    if (event.type === 'working-directory/change' || event.type === 'model/selection') return undefined
    if (event.type === 'tool/call' && event.data.name === 'jubian_storyboard') {
      const args = schema.object({
        method: schema.enum(['prepare_video', 'submit_video', 'submit_video_batch', 'generate', 'reconcile_video']),
        storyboard_id: schema.number().int().positive().optional(),
        idempotency_key: schema.string().optional(), video_previews: schema.array(schema.object({
          idempotency_key: schema.string(),
        })).optional() }).safeParse(objectFromText(event.data.arguments))
      if (!args.success) continue
      const key = `${event.data.turn}:${event.data.step}:${event.data.callId}`
      if (args.data.method === 'prepare_video') {
        const preparing = args.data.storyboard_id
        if (preparing && waits.has(preparing)) calls.set(key, { preparing, keys: new Set() })
      } else if (args.data.method === 'reconcile_video') {
        if (args.data.idempotency_key) calls.set(key, { keys: new Set([args.data.idempotency_key]), reconcileOnly: true })
      } else calls.set(key, { keys: new Set([...(args.data.idempotency_key ? [args.data.idempotency_key] : []),
        ...(args.data.video_previews?.map(item => item.idempotency_key) ?? [])]) })
      continue
    }
    if (event.type !== 'tool/result') continue
    const { turn, step, message } = event.data
    const key = `${turn}:${step}:${message.toolCallId}`
    const requested = calls.get(key)
    if (!requested) continue
    calls.delete(key)
    const [body, extra] = message.content
    const payload = !message.isError && !extra && body?.type === 'text' ? objectFromText(body.text) : undefined
    if (requested.preparing) {
      const prepared = videoPreparation.safeParse(payload)
      const prior = waits.get(requested.preparing)?.receipt
      if (prior && prepared.success && prepared.data.storyboardId === prior.storyboard_id) {
        replacements.delete(prior.storyboard_id)
        if (prepared.data.idempotencyKey !== prior.idempotency_key) {
          replacements.set(prior.storyboard_id, { ...prepared.data, confirmed: false })
        }
      }
      continue
    }
    const batch = schema.object({ results: schema.array(schema.unknown()) }).safeParse(payload)
    const rows = batch.success ? batch.data.results : [payload]
    const confirmed = new Set<string>()
    for (const row of rows) {
      const recovered = reconciledVideo.safeParse(row)
      if (!recovered.success || !requested.keys.has(recovered.data.idempotency_key)) continue
      const order = recovered.data
      const prior = readbacks.get(order.idempotency_key)
      const conflict = prior === null || prior !== undefined && (prior.task_id !== order.task_id
        || prior.preview_path !== order.preview_path || prior.storyboard_id !== undefined
          && order.storyboard_id !== undefined && prior.storyboard_id !== order.storyboard_id)
      readbacks.set(order.idempotency_key, conflict ? null : { ...order, storyboard_id: order.storyboard_id ?? prior?.storyboard_id })
      confirmed.add(order.idempotency_key)
      unconfirmedReadbacks.delete(order.idempotency_key)
    }
    for (const orderKey of requested.keys) {
      if (readbacks.has(orderKey) && !confirmed.has(orderKey)) unconfirmedReadbacks.add(orderKey)
    }
    if (requested.reconcileOnly) continue
    const outcomes = rows.map(row => nativeOutcome.safeParse(row))
    for (const [card, { receipt: prior }] of waits) {
      const replacement = replacements.get(card)
      if (replacement && requested.keys.has(replacement.idempotencyKey)) {
        replacement.confirmed = rows.some((row) => {
          const result = submittedVideo.safeParse(row)
          return result.success && result.data.idempotency_key === replacement.idempotencyKey
            && result.data.preview_path === replacement.preview_path
            && (result.data.storyboard_id === undefined || result.data.storyboard_id === card)
        })
        continue
      }
      const matching = outcomes.some(row => row.success && (row.data.storyboard_id === card
        || row.data.idempotency_key === prior.idempotency_key))
      if (matching || requested.keys.has(prior.idempotency_key)) {
        waits.delete(card)
        replacements.delete(card)
      }
    }
    for (const row of rows) {
      const current = heldRow.safeParse(row)
      if (current.success && requested.keys.has(current.data.idempotency_key)) {
        const card = current.data.storyboard_id
        replacements.delete(card)
        waits.set(card, { receipt: current.data, observedAt: event.seq })
      }
    }
  }
  const unfinished = [...calls.values()]
  const pending = new Set(unfinished.filter(call => !call.reconcileOnly).flatMap(call => [...call.keys]))
  for (const call of unfinished) for (const orderKey of call.keys) unconfirmedReadbacks.add(orderKey)
  for (const orderKey of unconfirmedReadbacks) readbacks.delete(orderKey)
  return { waits: [...waits.values()].reverse(), replacements, pending, readbacks }
}

/**
 * Identify the original operator grant eligible for a goal progress observation.
 * @param agent - Agent whose session owns the goal.
 * @param events - Session events containing the original grant.
 * @param state - Current production scope.
 * @returns The operator message ID if the scope is still current and owned by this session.
 */
export function goalReadObservationSource(agent: Agent, events: readonly SessionEvent[],
  state: Scope | undefined): Extract<SessionEvent, { type: 'user/message' }>['data']['id'] | undefined {
  if (!state?.human || !state.cwd || state.menuOwner !== agent.session.id || state.inherited
    || !state.grantId || state.grantId !== state.messageId || state.interrupted || state.clarify || state.previewRequest
    || state.scopeNote || state.pausedBudget || state.conditions || state.projectRedirect || state.parkedEpisodes || state.parkedPack
    || agent.session.header.origin === 'subagent' || pendingOperator(agent)) return
  const owners = events.filter(event => event.type === 'user/message' && event.data.id === state.grantId)
  const [owner, extra] = owners
  if (extra || owner?.type !== 'user/message' || owner.data.source.kind !== 'user' || 'principal' in owner.data.source) return
  if (events.slice(owner.seq + 1).some(event => event.type === 'working-directory/change' || event.type === 'model/selection'
    || event.type === 'jubian/video-selection' || event.type === 'user/message'
      && event.data.source.kind === 'user' && 'principal' in event.data.source)) return
  return owner.data.id
}

/**
 * Report free work that can proceed while a voice dependency remains unresolved.
 * @param agent - Agent whose live session owns the goal.
 * @param ownerInput - Original operator grant message ID.
 * @param after - Session events after that grant.
 * @param scope - Getter for the latest effective task scope.
 * @param ledger - Ledger used to check the original tasks and budget reservations.
 * @param signal - Cancellation for local reads.
 * @returns A read-only continuation note when scope, identity and budget evidence still match.
 */
export async function goalProgressNote(agent: Agent, ownerInput: string, after: readonly SessionEvent[], scope: () => Scope | undefined,
  ledger: JubianLedger, signal: AbortSignal): Promise<string | undefined> {
  const through = agent.session.seq
  const original = scope()
  if (!original?.human || !original.cwd || original.inherited || original.messageId !== ownerInput
    || original.grantId !== ownerInput || original.interrupted || original.clarify || original.previewRequest
    || original.scopeNote || original.pausedBudget || original.conditions || original.projectRedirect
    || original.parkedEpisodes || original.parkedPack
    || agent.session.header.origin === 'subagent' || pendingOperator(agent)) return
  const state = actionState(original)
  const grant = state.grant
  if (grant?.kind !== 'episodes' || grant.serialDelivery || grant.frozen || grant.first >= grant.last
    || grant.pack !== null || state.boundary?.slices.some(row => row.unit !== 'episode' || row.include.length || row.exclude.length)) return
  const progress = outstandingWaits(after)
  if (!progress?.waits.length) return
  const project = await recoveryProject(original.cwd, signal)
  if (original.projectId !== null && original.projectId !== project.scriptId) return
  const records = (await ledger.records()).filter(record => record.script_id === project.scriptId)
  const unresolved = records.filter(record => record.outcome === null || record.outcome === 'unknown' || record.retained_video_reservation)
  for (const record of unresolved) {
    const readback = progress.readbacks.get(record.idempotency_key)
    if (record.outcome !== 'unknown' || record.retained_video_reservation || record.method !== 'storyboard_native_submit'
      || !readback || !record.before_task_ids || record.before_task_ids.includes(readback.task_id)
      || !record.video_storyboard_id || readback.preview_path !== record.video_preview_path
      || readback.storyboard_id !== undefined && readback.storyboard_id !== record.video_storyboard_id) return
  }
  const accepted = new Map(records.filter(record => record.method === 'storyboard_native_submit' && record.outcome === 'accepted')
    .map(record => [record.idempotency_key, record]))
  const waiting = progress.waits.find(({ receipt: wait }) => {
    const replacement = progress.replacements.get(wait.storyboard_id)
    if (!replacement?.confirmed || progress.pending.has(wait.idempotency_key)
      || progress.pending.has(replacement.idempotencyKey)) return true
    const record = accepted.get(replacement.idempotencyKey)
    return record?.video_storyboard_id !== wait.storyboard_id || record.video_preview_path !== replacement.preview_path
  })?.receipt
  if (!waiting) return
  const replacement = progress.replacements.get(waiting.storyboard_id)
  if (progress.pending.has(waiting.idempotency_key) || replacement && progress.pending.has(replacement.idempotencyKey)
    || records.some(record => record.outcome !== 'not_sent'
      && (record.idempotency_key === waiting.idempotency_key || record.video_storyboard_id === waiting.storyboard_id))) return
  const item = need((await readVideoBatchPreviews([waiting], 1))[0], 'preview_path')
  const target = paymentTarget(item.preview_path, item.preview)
  if (target.scriptId !== project.scriptId || target.storyboardId !== waiting.storyboard_id
    || !target.episode || !target.providerEpisodeId
    || !sameVideoProjectDirectory(project.directory, target.projectDir)
    || !await hasCurrentPreview(ledger.root, agent.id, target, ownerInput)) return
  const heldEpisode = target.episode
  const inScope = (episode: number) => episode >= grant.first && episode <= grant.last
    && (!grant.only || grant.only.includes(episode))
    && !state.excluded.includes(episode) && !state.boundary?.heldEpisodes?.includes(episode)
  if (!inScope(heldEpisode)) return
  const other = grant.only?.find(episode => episode > heldEpisode && inScope(episode))
    ?? (inScope(heldEpisode + 1) ? heldEpisode + 1 : undefined)
  if (!other) return
  const budget = await readProjectBudget(ledger, project.scriptId)
  if (!budget.accounting_complete || budget.unit !== 'CNY' || !budget.remaining_cents
    || signal.aborted || agent.session.seq !== through || pendingOperator(agent) || scope()?.messageId !== ownerInput) return
  return `第${heldEpisode}集有一张原卡等待声线，宿主未见该卡发单。保留等待回执。第${other}集在当前范围内，可以先免费核对现有分镜、原单和依赖。该集候选和可付费状态仍待核，先满足原条件。全局受阻时按实际情况停止。`
    + (unresolved.length ? '已找回的任务用原任务继续只读跟踪，保留原键和预算预留，勿重投。' : '')
}
