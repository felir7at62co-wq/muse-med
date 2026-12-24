import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { readProjectBudget, SPENDING_METHODS, type JubianLedger, type JubianLedgerRecord } from '@deepseek-ai/dsh-jubian'
import { nativeEpisodeScope, validateNativeVideoPreview } from '@deepseek-ai/dsh-jubian-api'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { z } from 'zod'
import { readEpisodeBytes } from './episode-delivery.ts'
import { outstandingWaits } from './goal-progress-note.ts'
import { paymentTarget, readVideoBatchPreviews } from './native.ts'
import { hasCurrentPreview, type paidVideoIntent, pendingOperator, readNamedProjectWitness, sameVideoProjectDirectory } from './video-intent.ts'
import { recordedVideoPreview, recoveryProject } from './video-recovery-project.ts'
import type { SessionVideoSelection } from './video-session-types.ts'
import { bodyHash, need } from './write.ts'

type Scope = ReturnType<typeof paidVideoIntent.stateSchema.parse>
const localPath = /^(?:[A-Za-z]:[/\\]|\/(?!\/))/u
const metadataLimit = 256 * 1024
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const goalContinuation = z.object({ kind: z.literal('goal'), round: id })
const card = z.object({ storyboard_id: id, script_id: id, episode_id: id })
const episodePage = z.object({ episodes: z.object({ total: id,
  rows: z.array(z.object({ episode_id: id, episode_count: id.nullable() })).max(200),
}) })
const episodeInventory = z.object({ script_id: id, complete: z.literal(true), episodes: z.array(z.object({
  episode_id: id, total: count, storyboards: z.array(card).max(100),
})).max(20) })
const detail = z.object({ storyboard: card.omit({ episode_id: true }).extend({
  snapshot: z.object({ episodeId: z.union([id, z.string().regex(/^[1-9]\d{0,14}$/u).transform(Number)]) }),
}) })
const input = z.object({ method: z.string(), script_id: id.optional(), storyboard_id: id.optional(),
  episode_ids: z.array(id).nonempty().max(20).optional() })
const digest = z.string().regex(/^(?:sha256:)?[0-9a-f]{64}$/u)
const taskId = z.union([id, z.string().regex(/^[1-9]\d{0,15}$/u).transform(Number).pipe(id)])
const acceptedReceipt = z.object({ status: z.literal('submitted'), outcome: z.literal('accepted'), put_sent: z.literal(true),
  task_id: taskId, storyboard_id: id.optional(), idempotency_key: z.string(), preview_path: z.string(), response_sha256: digest })
const upscaleRequest = z.object({ task_id: id, idempotency_key: z.string().min(1) })
const currentUpscale = upscaleRequest.extend({ method: z.literal('upscale'), script_id: id.optional() })
const upscaleReceipt = z.object({ outcome: z.literal('accepted'), response_sha256: digest, accepted_task_id: taskId })
const submission = z.object({ method: z.enum(['submit_video', 'submit_video_batch', 'generate']),
  storyboard_id: id.optional(), idempotency_key: z.string().optional(),
  video_previews: z.array(z.object({ idempotency_key: z.string() })).max(100).optional() })
const batch = z.object({ results: z.array(z.unknown()).max(100) })
const scopeConfig = z.object({ project_bible: z.object({ title: z.string().optional() }).optional() })
const unverifiedTitle = { actionable: false,
  text: '本地项目名称未能与本人委托核对一致。保留受阻，后续先只读核对项目身份，不据现有卡号发单。' }
const frozenModel = z.string().transform(structured).pipe(z.object({ standardId: id }))
const settingsPlanKey = /^[0-9a-f]{64}$/u
const settingsTargetKey = /^[0-9a-f]{64}:([1-9][0-9]{0,15})$/u
const readStoryboard = new Set(['list', 'get', 'reconcile_video', 'check_video_scope', 'audio_preview',
  'edit_preview', 'edit_batch_preview', 'delete_preview'])
const readVideo = new Set(['task', 'tasks', 'subtasks', 'sources', 'unresolved'])
const readAssets = new Set(['get', 'list', 'audio_get', 'audio_list', 'materials', 'generated_image'])
const knownTool = new Set(['jubian_catalog', 'jubian_storyboard', 'jubian_video', 'jubian_asset'])
const transit = z.object({ type: z.enum(['tool/ptc-dispatch-start', 'tool/ptc-dispatch']),
  data: z.object({ name: z.string(), subCallId: z.string(), arguments: z.unknown() }),
})
const transitTypes = new Set<string>(transit.shape.type.options)

function structured(text: string): unknown {
  if (text.length > metadataLimit) return undefined
  try { return JSON.parse(text) } catch { return undefined }
}

function scopedEpisodes(state: Scope, owner: string, recovered: boolean) {
  const board = state.board
  const grant = state.grant
  if (state.prepared || state.excluded.length || state.pausedPlainSource || state.scopeSourceId || state.retainBoundGrant
    || state.startEpisode !== null || state.episodeCount !== null) return
  if (grant) {
    if (grant.kind !== 'episodes' || board || grant.pack !== null || grant.serialDelivery || grant.frozen || grant.only
      || grant.first >= grant.last || grant.last - grant.first >= 500 || state.boundary) return
    return { episodes: Array.from({ length: grant.last - grant.first + 1 }, (_, index) => grant.first + index),
      terms: undefined }
  }
  const boundary = state.boundary
  if (recovered && boundary?.source === owner && !board) {
    const first = boundary.slices[0]?.episode
    if (!first || boundary.slices.length < 2 || boundary.slices.length > 500
      || Object.keys(boundary).some(key =>
        !['source', 'slices', 'missing', 'project', 'title', 'modelId', 'resolution', 'selectedModel', 'orientation'].includes(key))
      || boundary.slices.some((row, index) => row.unit !== 'episode' || row.episode !== first + index
        || row.include.length || row.exclude.length)) return
    return { episodes: boundary.slices.map(row => row.episode), terms: boundary }
  }
  if (boundary || board?.source !== owner || board.mode !== 'execute' || board.objects.counts.length
    || Object.keys(board).some(key => !['source', 'mode', 'objects', 'terms', 'skipOccupied'].includes(key))
    || Object.keys(board.terms).some(key =>
      !['missing', 'project', 'title', 'modelId', 'resolution', 'selectedModel', 'orientation'].includes(key))) return
  const [point, extra] = board.objects.points
  const first = point?.values[0]
  if (!point || extra || point.unit !== 'episode' || point.negative || !point.whole || !first || point.values.length < 2
    || point.values.length > 500 || point.values.some((episode, index) => episode !== first + index)
    || Object.keys(point).some(key => !['unit', 'negative', 'whole', 'values'].includes(key))) return
  return { episodes: point.values, terms: board.terms }
}

function callKey(turn: number, step: number, call: string): string { return JSON.stringify([turn, step, call]) }

function toolBody(message: Extract<SessionEvent, { type: 'tool/result' }>['data']['message']) {
  const [body, extra] = message.content
  return !message.isError && !extra && body?.type === 'text' ? structured(body.text) : undefined
}

/** Shared parsers for native order, inventory, and recorded tool evidence. */
export const nativeOrderFacts = { scopedEpisodes, submission, acceptedReceipt, batch, callKey, toolBody, scopeConfig }

function mutatesProject(name: string, method: string): boolean {
  return name === 'jubian_storyboard' && !readStoryboard.has(method)
    || name === 'jubian_video' && !readVideo.has(method) || name === 'jubian_asset' && !readAssets.has(method)
}

type VerifyUpscale = (request: z.infer<typeof upscaleRequest>, receipt: z.infer<typeof upscaleReceipt>,
  destination: number | undefined, cards: readonly number[]) => 'different' | 'refresh' | undefined

interface PendingRead {
  kind: 'catalog' | 'inventory' | 'detail' | 'write'
  seq: number
  episodeIds?: readonly number[]
  cardId?: number
  upscale?: z.infer<typeof upscaleRequest>
}

function inspectEpisodeInventory(after: readonly SessionEvent[], through: number, project: number, episode: number,
  verifyUpscale?: VerifyUpscale) {
  const pending = new Map<string, PendingRead>()
  const rounds = new Set<number>()
  let providerEpisode: number | undefined
  let catalogSeq = 0
  let inventory: { seq: number; cards: number[] } | undefined
  let latestMutation = 0
  let focus: number | undefined
  let contradicted = false
  let refreshFence = 0
  for (const event of after) {
    if (event.seq <= through) continue
    if (event.type === 'user/message') {
      const source = goalContinuation.safeParse(event.data.source)
      if (source.success) rounds.add(source.data.round)
    }
    if (transitTypes.has(event.type)) {
      const nested = transit.safeParse(event)
      if (!nested.success || !knownTool.has(nested.data.data.name)) continue
      const { type, data } = nested.data
      const args = input.safeParse(typeof data.arguments === 'string' ? structured(data.arguments) : data.arguments)
      if (args.success && (args.data.script_id !== undefined && args.data.script_id !== project
        || !mutatesProject(data.name, args.data.method))) continue
      latestMutation = event.seq
      const key = 'ptc:' + data.subCallId
      if (type === 'tool/ptc-dispatch-start') pending.set(key, { kind: 'write', seq: event.seq })
      else pending.delete(key)
      continue
    }
    if (event.type === 'tool/call') {
      const { turn, step, callId, name, arguments: args } = event.data
      if (!knownTool.has(name)) continue
      const key = callKey(turn, step, callId)
      const parsed = input.safeParse(structured(args))
      if (!parsed.success) {
        latestMutation = event.seq
        pending.set(key, { kind: 'write', seq: event.seq })
        continue
      }
      const { method, script_id: scriptId, storyboard_id: cardId, episode_ids: episodeIds } = parsed.data
      if (scriptId !== undefined && scriptId !== project) continue
      if (name === 'jubian_catalog' && method === 'episodes' && scriptId === project) {
        providerEpisode = undefined
        pending.set(key, { kind: 'catalog', seq: event.seq })
      } else if (name === 'jubian_storyboard' && method === 'list' && scriptId === project && providerEpisode
        && episodeIds?.includes(providerEpisode) && new Set(episodeIds).size === episodeIds.length) {
        inventory = undefined
        focus = undefined
        contradicted = false
        pending.set(key, { kind: 'inventory', seq: event.seq, episodeIds })
      } else if (name === 'jubian_storyboard' && method === 'get' && cardId && inventory?.cards.includes(cardId)) {
        pending.set(key, { kind: 'detail', seq: event.seq, cardId })
      } else if (mutatesProject(name, method)) {
        const upscale = name === 'jubian_video' && method === 'upscale' && verifyUpscale
          ? upscaleRequest.safeParse(structured(args)) : undefined
        if (upscale?.success) pending.set(key, { kind: 'write', seq: event.seq, upscale: upscale.data })
        else {
          latestMutation = event.seq
          pending.set(key, { kind: 'write', seq: event.seq })
        }
      }
      continue
    }
    if (event.type !== 'tool/result') continue
    const { turn, step, message } = event.data
    const key = callKey(turn, step, message.toolCallId)
    const request = pending.get(key)
    if (!request) continue
    pending.delete(key)
    if (request.kind === 'write') {
      const receipt = request.upscale && upscaleReceipt.safeParse(toolBody(message))
      const scope = request.upscale && receipt && receipt.success
        ? verifyUpscale?.(request.upscale, receipt.data, providerEpisode, inventory?.cards ?? []) : undefined
      if (scope === 'refresh') refreshFence = event.seq
      else if (scope !== 'different') latestMutation = event.seq
      continue
    }
    const value = toolBody(message)
    if (request.kind === 'catalog') {
      const page = episodePage.safeParse(value)
      if (!page.success || page.data.episodes.total < page.data.episodes.rows.length) continue
      const rows = page.data.episodes.rows
      const match = rows.filter(row => row.episode_count === episode)
      if (match.length !== 1 || new Set(rows.map(row => row.episode_id)).size !== rows.length) continue
      providerEpisode = match[0]?.episode_id
      catalogSeq = event.seq
    } else if (request.kind === 'inventory') {
      const listing = episodeInventory.safeParse(value)
      if (!listing.success || listing.data.script_id !== project || !providerEpisode) continue
      const entries = listing.data.episodes
      const cards = entries.flatMap(row => row.storyboards)
      const selected = entries.find(row => row.episode_id === providerEpisode)
      if (!selected?.total || entries.length !== request.episodeIds?.length
        || new Set(entries.map(row => row.episode_id)).size !== entries.length
        || entries.some(row => !request.episodeIds?.includes(row.episode_id) || row.total !== row.storyboards.length
          || row.storyboards.some(entry => entry.script_id !== project || entry.episode_id !== row.episode_id))
        || new Set(cards.map(row => row.storyboard_id)).size !== cards.length) continue
      inventory = { seq: request.seq, cards: selected.storyboards.map(row => row.storyboard_id) }
    } else {
      const checked = detail.safeParse(value)
      if (!checked.success || checked.data.storyboard.storyboard_id !== request.cardId
        || checked.data.storyboard.script_id !== project || checked.data.storyboard.snapshot.episodeId !== providerEpisode) {
        contradicted = true
      } else focus = request.cardId
    }
  }
  if (rounds.size < 2 || pending.size || !providerEpisode || !inventory || contradicted
    || inventory.seq <= Math.max(catalogSeq, latestMutation)) return
  return { providerEpisode, cards: inventory.cards, focus, refresh: inventory.seq <= refreshFence }
}

/**
 * Recover one episode's verified card inventory from the recorded session slice.
 * @param after - Session events available to the current observation.
 * @param through - Latest sequence number included in the observation.
 * @param project - Required provider project identifier.
 * @param episode - Episode number to resolve.
 * @returns The provider episode, card IDs and optionally focused card when the evidence suffices.
 */
export function localEpisodeInventory(after: readonly SessionEvent[], through: number, project: number,
  episode: number): { providerEpisode: number; cards: number[]; focus: number | undefined } | undefined {
  const evidence = inspectEpisodeInventory(after, through, project, episode)
  if (evidence) return { providerEpisode: evidence.providerEpisode, cards: evidence.cards, focus: evidence.focus }
}

function unresolvedPayment(record: JubianLedgerRecord): boolean {
  return record.retained_video_reservation === true
    || (record.outcome === null || record.outcome === 'unknown') && (SPENDING_METHODS.has(record.method)
      || record.method !== 'storyboard_save' && record.method !== 'asset_register')
}

function ledgerTime(record: JubianLedgerRecord): number | undefined {
  const time = Date.parse(record.at)
  return Number.isFinite(time) && new Date(time).toISOString() === record.at ? time : undefined
}

/**
 * Identify an old unresolved settings record that carries no payment or preview evidence.
 * @param record - Recorded ledger entry to classify.
 * @param sessionCreatedAt - Current session creation time in milliseconds.
 * @returns Whether the historical settings entry predates the session and meets all exclusions.
 */
export function historicSettingsClaim(record: JubianLedgerRecord, sessionCreatedAt: number): boolean {
  if (record.method !== 'storyboard_model_settings' || SPENDING_METHODS.has(record.method)
    || record.script_id !== null || record.outcome !== null || record.retained_video_reservation
    || record.upscale_source_task_id !== undefined || record.upscale_batch_id !== undefined
    || record.before_task_ids !== undefined || record.video_preview_path !== undefined || record.video_storyboard_id !== undefined
    || record.video_episode_id !== undefined || record.voice_sample_slots !== undefined
    || record.quoted_amount !== null || record.quote_unit !== null || record.quote_standard_id !== null || record.quote_observed_at !== null
    || record.http_status !== null || record.application_code !== null || record.response_sha256 !== null
    || !settingsPlanKey.test(record.idempotency_key) || record.request_sha256 !== `sha256:${record.idempotency_key}`) return false
  const time = ledgerTime(record)
  return time !== undefined && time < sessionCreatedAt
}

function recentSettingsMayAffect(record: JubianLedgerRecord, sessionCreatedAt: number, cards: ReadonlySet<number>): boolean {
  if (record.method !== 'storyboard_model_settings' || record.outcome !== 'accepted') return false
  const time = ledgerTime(record)
  if (time !== undefined && time < sessionCreatedAt) return false
  const target = Number(settingsTargetKey.exec(record.idempotency_key)?.[1])
  return !Number.isSafeInteger(target) || cards.has(target)
}

function mayChangeScopeSettings(args: unknown, project: number): boolean {
  const request = input.safeParse(typeof args === 'string' ? structured(args) : args)
  if (!request.success) return true
  const { script_id: scriptId, method } = request.data
  return method !== 'preview' && (scriptId === undefined || scriptId === project)
}

function nativeSourceTasks(after: readonly SessionEvent[], orders: ReadonlyMap<string, JubianLedgerRecord>,
  project: number, heldAt: number) {
  const calls = new Map<string, z.infer<typeof submission>>()
  const sources = new Map<number, { record: JubianLedgerRecord; seq: number } | null>()
  const tasksByKey = new Map<string, number>()
  const upscaleKeys = new Set<string>()
  for (const event of after) {
    if (event.type === 'tool/call' && event.data.name === 'jubian_model'
      && mayChangeScopeSettings(event.data.arguments, project)) return
    if (transitTypes.has(event.type)) {
      const nested = transit.safeParse(event)
      if (nested.success && nested.data.data.name === 'jubian_model'
        && mayChangeScopeSettings(nested.data.data.arguments, project)) return
    }
    if (event.type === 'tool/call' && event.data.name === 'jubian_video' && event.seq > heldAt) {
      const args = structured(event.data.arguments)
      const request = currentUpscale.safeParse(args)
      if (request.success && (request.data.script_id === undefined || request.data.script_id === project)) {
        upscaleKeys.add(request.data.idempotency_key)
      }
    }
    if (event.type === 'tool/call' && event.data.name === 'jubian_storyboard') {
      const call = submission.safeParse(structured(event.data.arguments))
      if (call.success) calls.set(callKey(event.data.turn, event.data.step, event.data.callId), call.data)
    } else if (event.type === 'tool/result') {
      const { turn, step, message } = event.data
      const key = callKey(turn, step, message.toolCallId)
      const call = calls.get(key)
      if (!call) continue
      calls.delete(key)
      const result = toolBody(message)
      const grouped = batch.safeParse(result)
      for (const row of grouped.success ? grouped.data.results : [result]) {
        const receipt = acceptedReceipt.safeParse(row)
        if (!receipt.success) continue
        const native = receipt.data
        if (native.idempotency_key !== call.idempotency_key
          && !call.video_previews?.some(preview => preview.idempotency_key === native.idempotency_key)) continue
        const record = orders.get(native.idempotency_key)
        if (!record || record.method !== 'storyboard_native_submit' || record.script_id !== project || record.outcome !== 'accepted'
          || !record.video_storyboard_id || record.video_preview_path !== native.preview_path
          || record.response_sha256 !== native.response_sha256
          || call.storyboard_id !== undefined && call.storyboard_id !== record.video_storyboard_id
          || native.storyboard_id !== undefined && native.storyboard_id !== record.video_storyboard_id) continue
        const previous = sources.get(native.task_id)
        const claimed = tasksByKey.get(native.idempotency_key)
        if (claimed !== undefined && claimed !== native.task_id) sources.set(claimed, null)
        else tasksByKey.set(native.idempotency_key, native.task_id)
        sources.set(native.task_id, previous === null || previous && previous.record !== record
          || claimed !== undefined && claimed !== native.task_id ? null : { record, seq: event.seq })
      }
    }
  }
  return { sources, upscaleKeys }
}

function resolveSourceEpisodes(project: Awaited<ReturnType<typeof recoveryProject>>, signal: AbortSignal) {
  const checked = new Map<JubianLedgerRecord, number | undefined>()
  let remaining = 8
  return async (record: JubianLedgerRecord): Promise<number | undefined> => {
    if (record.video_episode_id !== undefined) return record.video_episode_id
    if (checked.has(record)) return checked.get(record)
    if (remaining <= 0) return
    remaining--
    let episode: number | undefined
    const saved = record.video_preview_path
    const folder = join(project.directory, 'video_tasks')
    if (saved && localPath.test(saved) && relative(folder, dirname(saved)) === '') {
      try {
        const path = await recordedVideoPreview(record, project, signal)
        const bytes = path && await readEpisodeBytes(path, metadataLimit, signal)
        if (path && bytes) {
          const preview = validateNativeVideoPreview(structured(bytes.toString('utf8')))
          if (preview.scriptId === project.scriptId && preview.storyboardId === record.video_storyboard_id
            && preview.idempotencyKey === record.idempotency_key && bodyHash(preview.payload) === record.request_sha256) {
            const identity = nativeEpisodeScope(preview.payload)
            if (identity.episodeCount !== null) episode = identity.episodeId ?? undefined
          }
        }
      } catch {
        signal.throwIfAborted()
      }
    }
    checked.set(record, episode)
    return episode
  }
}

/**
 * Describe read-only work that can continue with the original voice dependency still pending.
 * @param agent - Agent whose session owns the production task.
 * @param owner - Operator message that granted the scope.
 * @param after - Recorded events following the grant.
 * @param scope - Reads the current task scope so late changes remain visible.
 * @param ledger - Ledger used to verify orders and reservations.
 * @param signal - Cancellation for local evidence reads.
 * @param selection - Current native model selection, when required.
 * @returns A read-only continuation note and whether its evidence is actionable, or undefined.
 */
export async function goalLocalReadHandoff(agent: Agent, owner: string, after: readonly SessionEvent[],
  scope: () => Scope | undefined, ledger: JubianLedger, signal: AbortSignal,
  selection?: SessionVideoSelection): Promise<{ text: string; actionable: boolean } | undefined> {
  const original = scope()
  const through = agent.session.seq
  if (!original?.human || !original.cwd || original.inherited || original.messageId !== owner || original.grantId !== owner
    || original.interrupted || original.clarify || original.previewRequest || original.scopeNote || original.pausedBudget
    || original.conditions || original.projectRedirect || original.parkedEpisodes || original.parkedPack
    || agent.session.header.origin === 'subagent' || pendingOperator(agent) || signal.aborted || !localPath.test(original.cwd)
    || relative(original.cwd, await realpath(original.cwd)) !== '') return
  const range = scopedEpisodes(original, owner, selection !== undefined)
  const latest = outstandingWaits(after)
  if (!range || !latest?.waits.length || latest.pending.size) return
  const project = await recoveryProject(original.cwd, signal, metadataLimit)
  if (original.projectId !== null && original.projectId !== project.scriptId
    || range.terms?.project !== undefined && range.terms.project !== project.scriptId) return
  const projectRecords = () => ledger.records().then(rows =>
    rows.filter(record => record.script_id === project.scriptId || record.script_id === null))
  const records = await projectRecords()
  const sessionCreatedAt = agent.session.header.createdAt
  let hasHistoricSettings = false
  for (const record of records) {
    if (!unresolvedPayment(record)) continue
    if (!historicSettingsClaim(record, sessionCreatedAt)) return
    hasHistoricSettings = true
  }
  const orders = new Map(records.map(record => [record.idempotency_key, record]))
  const waits = latest.waits.filter(({ receipt: wait }) => {
    const replacement = latest.replacements.get(wait.storyboard_id)
    if (!replacement?.confirmed) return true
    const accepted = orders.get(replacement.idempotencyKey)
    return accepted?.script_id !== project.scriptId || accepted.method !== 'storyboard_native_submit'
      || accepted.outcome !== 'accepted' || accepted.video_storyboard_id !== wait.storyboard_id
      || accepted.video_preview_path !== replacement.preview_path
  })
  const [hold, extra] = waits
  if (!hold || extra || latest.replacements.has(hold.receipt.storyboard_id)) return
  const { receipt: waiting, observedAt: heldAt } = hold
  const previews = join(project.directory, 'video_tasks')
  if (!localPath.test(waiting.preview_path) || relative(previews, dirname(waiting.preview_path)) !== ''
    || relative(previews, await realpath(previews)) !== '') return
  const entry = await lstat(waiting.preview_path)
  if (!entry.isFile() || entry.isSymbolicLink() || entry.size > metadataLimit) return
  const frozen = need((await readVideoBatchPreviews([waiting], 1))[0], 'preview_path')
  const target = paymentTarget(frozen.preview_path, frozen.preview)
  if (target.scriptId !== project.scriptId || target.storyboardId !== waiting.storyboard_id || !target.episode
    || !target.providerEpisodeId || !target.model || !sameVideoProjectDirectory(project.directory, target.projectDir)
    || !await hasCurrentPreview(ledger.root, agent.id, target, owner)
    || range.terms?.modelId && range.terms.modelId !== target.model.modelId
    || range.terms?.resolution && range.terms.resolution !== target.model.resolution) return
  if (selection) {
    const specification = frozenModel.safeParse(frozen.preview.payload.modelConfig)
    if (!specification.success || selection.standardId !== specification.data.standardId
      || selection.modelId !== target.model.modelId || selection.platformId !== target.model.platformId
      || selection.resolution !== target.model.resolution) return
  }
  const episode = target.episode + 1
  if (!range.episodes.includes(target.episode) || !range.episodes.includes(episode)) return
  const history = nativeSourceTasks(after, orders, project.scriptId, heldAt)
  if (!history) return
  const { sources, upscaleKeys } = history
  const releaseEpisode = resolveSourceEpisodes(project, signal)
  const trustedUpscale = new Map<string, { task: number; digest: string; card: number; episode: number | undefined }>()
  for (const key of upscaleKeys) {
    const record = orders.get(key)
    if (record?.method !== 'video_upscale' || record.script_id !== project.scriptId || record.outcome !== 'accepted'
      || !record.upscale_source_task_id || !record.response_sha256) continue
    const task = record.upscale_source_task_id
    const source = sources.get(task)?.record
    if (source?.video_storyboard_id === undefined || source.video_storyboard_id === waiting.storyboard_id) continue
    trustedUpscale.set(key, { task, digest: record.response_sha256, card: source.video_storyboard_id,
      episode: await releaseEpisode(source) })
  }
  const evidence = inspectEpisodeInventory(after, heldAt, project.scriptId, episode, (request, receipt, destination, cards) => {
    const originalOrder = trustedUpscale.get(request.idempotency_key)
    if (!originalOrder || originalOrder.task !== request.task_id || originalOrder.digest !== receipt.response_sha256
      || !destination || cards.includes(originalOrder.card) || originalOrder.episode === destination) return
    return originalOrder.episode === undefined ? 'refresh' : 'different'
  })
  if (!evidence || evidence.providerEpisode === target.providerEpisodeId || evidence.cards.includes(waiting.storyboard_id)) return
  const cards = new Set([waiting.storyboard_id, ...evidence.cards])
  if (records.some(record => record.outcome !== 'not_sent'
    && (record.idempotency_key === target.key || record.video_storyboard_id === waiting.storyboard_id
      || record.video_preview_path === frozen.preview_path)
    || recentSettingsMayAffect(record, sessionCreatedAt, cards))) return
  const budget = await readProjectBudget(ledger, project.scriptId)
  if (!budget.accounting_complete || budget.unit !== 'CNY' || !budget.remaining_cents) return
  const current = () => !signal.aborted && agent.session.seq === through && !pendingOperator(agent) && isDeepStrictEqual(scope(), original)
  const config = await readEpisodeBytes(join(project.directory, 'project_config.json'), metadataLimit, signal)
  if (!config || createHash('sha256').update(config).digest('hex') !== project.configSha256 || !current()) return
  const normalize = (value: string) => value.normalize('NFKC').trim().toLowerCase()
  const title = range.terms?.title
  let namedWitness: string | undefined
  if (title) {
    const identity = scopeConfig.safeParse(structured(config.toString('utf8').replace(/^\uFEFF/u, '')))
    if (!identity.success) return unverifiedTitle
    const localTitle = identity.data.project_bible?.title
    if (localTitle === undefined && original.projectId === project.scriptId && original.board?.terms.project === project.scriptId) {
      namedWitness = await readNamedProjectWitness(ledger.root, agent.session.id, owner, title, target, signal)
      if (!namedWitness) return unverifiedTitle
    } else if (!localTitle || normalize(localTitle) !== normalize(title)) {
      return unverifiedTitle
    }
  }
  const accepted = new Set(records.filter(record => record.script_id === project.scriptId
    && record.video_episode_id === target.providerEpisodeId && record.method === 'storyboard_native_submit'
    && record.outcome === 'accepted' && record.video_storyboard_id)
    .map(record => record.video_storyboard_id))
  for (const source of sources.values()) {
    if (source && source.seq > heldAt && source.record.video_episode_id === undefined
      && await releaseEpisode(source.record) === target.providerEpisodeId) accepted.add(source.record.video_storyboard_id)
  }
  if (!isDeepStrictEqual(records, await projectRecords())
    || !isDeepStrictEqual(budget, await readProjectBudget(ledger, project.scriptId)) || !current()) return
  if (title && namedWitness) {
    const latestConfig = await readEpisodeBytes(join(project.directory, 'project_config.json'), metadataLimit, signal)
    const latest = await readNamedProjectWitness(ledger.root, agent.session.id, owner, title, target, signal)
    if (!current()) return
    if (latest !== namedWitness || !latestConfig?.equals(config)) return unverifiedTitle
  }
  if (evidence.refresh) return {
    actionable: false,
    text: `已受理高清保留原单，不重复提交。第${episode}集最新清单仍待核；仅建议免费只读刷新，不沿用旧卡号或数量。`,
  }
  return { actionable: true,
    text: (namedWitness
      ? `已从本人同轮记录定位项目 ${project.scriptId}。本地未登记剧名，请先免费只读核对该项目的剧名（jubian_catalog script）；查不到或不一致时保留受阻。`
      : `已只读核对项目 ${project.scriptId}：`)
      + `第${target.episode}集原卡 ${waiting.storyboard_id} 等声线、未重试。`
      + (selection ? '这张原卡仍须重新核对声线绑定。' : '')
      + (hasHistoricSettings ? '旧设置批次记账不是付款或现状凭据；回补前重新只读核对原卡模型设置、声线、原单，不用旧预览重新付费。' : '')
      + `分集查询页对应第${episode}集（远端分集 ${evidence.providerEpisode}），`
      + `完整单集清单有 ${evidence.cards.length} 张卡：${evidence.cards.join('、')}。`
      + (evidence.focus ? `其中 ${evidence.focus} 的详情已按项目和分集核对。` : '')
      + (accepted.size ? `第${target.episode}集另有 ${accepted.size} 张已受理原卡，可继续只读核对回片和备料。` : '')
      + (namedWitness ? '仅在剧名一致后免费核对这些分镜、原单及依赖；' : '可先免费核对这些分镜、原单及依赖；')
      + '未核下集预览、报价和付费权限，不表示全剧盘点或允许提交。',
  }
}
