/** Verify a previously downloaded Jubian erase-then-upscale chain from native Session results. */
import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { MEDIA_LIMITS } from '@deepseek-ai/dsh-jubian-api'
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-projection'
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import { z } from 'zod'
import { readEpisodeBytes } from './episode-delivery.ts'
import { contained, currentDigest, projectConfig, samePath } from './prior-video-source.ts'

const id = z.number().int().positive()
const sha = z.hash('sha256')
const path = z.string().min(1).max(32767).refine(isAbsolute)
const mediaUrl = z.string().min(1).max(32767).regex(/^https?:\/\//iu)
const stageSchema = z.enum(['generate', 'erase_subtitle', 'upscale'])
const status = z.enum(['running', 'succeeded', 'completed'])
const operation = z.enum(['erase_subtitle', 'upscale'])
const asset = z.strictObject({ taskId: id, subtaskId: id, resultId: id, path, sha256: sha, receiptPath: path, urlSha256: sha })
const projectFacts = z.object({ projectDir: path, scriptId: id, storyboardId: id, original: asset, erasure: asset, upscaled: asset })

/** Request an exact chain from a single ordinary Session in the same authorized workspace. */
export interface JubianEraseUpscaleSourceInput extends z.infer<typeof projectFacts> {
  /** Defaults to the requesting Session. A historical producer must belong to the same workspace. */
  readonly evidenceSessionId?: SessionId
}

/** Read existing Jubian tool results and verify the exact local video and download receipt for each stage. */
export interface JubianEraseUpscaleSourceVerifier {
  /**
   * Verify the native chain and completed downloads within the owning workspace.
   * @param session - The current Session requesting source approval.
   * @param input - The exact three-stage media and receipt identities.
   * @param signal - Cancellation for local evidence reads.
   */
  (session: Session | undefined, input: JubianEraseUpscaleSourceInput, signal: AbortSignal): Promise<void>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    jubianEraseUpscaleSource: JubianEraseUpscaleSourceVerifier
  }
}

const taskArgs = z.object({ script_id: id.optional(), task_id: id, method: z.enum(['subtasks', 'erase_subtitle', 'upscale']),
  upscale_provider: z.literal('jubian').optional() })
const downloadArgs = z.object({ method: z.literal('download'), media_kind: z.literal('video'), media_url: mediaUrl,
  output_path: path, resume: z.literal(true).optional() })
const submitResult = z.object({ outcome: z.literal('accepted'), replayed: z.literal(false),
  accepted_task_id: z.string().regex(/^[1-9]\d*$/u).transform(Number).pipe(id), data: z.unknown() })
const historicalAccepted = z.object({ taskId: id })
const matchDownload = z.object({ path, source_sha256: sha, sha256: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  kind: z.literal('video'), media_type: z.literal('video/mp4'), bytes: z.number().int().positive().max(MEDIA_LIMITS.video) })
const downloadResult = matchDownload.extend({ download_receipt_path: path, reused: z.literal(false) })
const downloadReceipt = matchDownload.extend({ version: z.literal(1) })
const rowSchema = z.object({ parent_task_id: id, subtask_id: id, first_result_id: id, storyboard_id: id.optional(),
  last_stage: stageSchema, last_task_type: id, status, video_url: mediaUrl, subtitle_erased: z.boolean(), upscaled: z.boolean(),
  versions: z.array(z.object({ stage: stageSchema, task_type: id, result_id: id, status, video_url: mediaUrl.nullish() })).max(64) })
const subtasks = z.object({ subtasks: z.object({ rows: z.array(z.unknown()).max(512) }) })
const rowId = rowSchema.pick({ subtask_id: true })
const address = z.object({ callId: z.string(), turn: z.number(), step: z.number() })
const task = address.extend({ taskId: id })
const pending = z.discriminatedUnion('kind', [task.extend({ kind: z.literal('query'), scriptId: id }),
  task.extend({ kind: z.literal('submit'), stage: operation, scriptId: id.optional() }),
  address.extend({ kind: z.literal('download'), path, urlSha256: sha })])
const readback = z.object({ kind: z.literal('query'), scriptId: id, taskId: id, subtaskId: id, resultId: id,
  storyboardId: id.optional(), stage: stageSchema, status, urlSha256: sha })
const processingInput = z.strictObject({ subtaskId: id, resultId: id, urlSha256: sha })
const acceptedProcessingSource = z.strictObject({ stage: operation, scriptId: id, inputTaskId: id, taskId: id, source: processingInput })
/** Host-only source facts from a freshly accepted native processing submission. */
export type AcceptedJubianProcessingSource = z.infer<typeof acceptedProcessingSource>
/** Protected Session metadata key for the exact native processing input. */
export const JUBIAN_PROCESSING_SOURCE_META_KEY = 'jubian_processing_source'
const processingMeta = z.object({ [TOOL_BODY_META_KEY]: z.object({ [JUBIAN_PROCESSING_SOURCE_META_KEY]: z.unknown() }).optional() })
const submission = acceptedProcessingSource.extend({ kind: z.literal('submit'), source: processingInput.optional() })
const download = z.object({ kind: z.literal('download'), path, receiptPath: path, sha256: sha, urlSha256: sha, bytes: id })
const fact = z.discriminatedUnion('kind', [readback, submission, download])
const limit = 1024
const stateSchema = z.object({ inheritedEventCount: z.number(), pending: z.record(z.string(), pending), facts: z.array(fact).max(limit) })
type State = z.infer<typeof stateSchema>
type Pending = z.infer<typeof pending>
type Fact = z.infer<typeof fact>
type Download = z.infer<typeof download>
type Asset = z.infer<typeof asset>

const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const providerTaskType = { generate: 1, erase_subtitle: 10, upscale: 20 } as const

function json(raw: string): unknown {
  if (raw.length > 1024 * 1024) return undefined
  try { return JSON.parse(raw) } catch { return undefined }
}

function pendingCall(event: Extract<SessionEvent, { type: 'tool/call' }>): Pending | undefined {
  const { name, arguments: raw, callId, turn, step } = event.data
  if (name !== 'jubian_video' && name !== 'jubian_storyboard' && name !== 'jubian_media') return
  const addr = { callId, turn, step }
  const args = json(raw)
  if (name === 'jubian_media') {
    const item = downloadArgs.safeParse(args).data
    if (item) return { ...addr, kind: 'download', path: item.output_path, urlSha256: digest(item.media_url) }
    return
  }
  const item = taskArgs.safeParse(args).data
  if (!item) return
  const target = { ...addr, taskId: item.task_id }
  if (name === 'jubian_video' && item.method === 'subtasks' && item.script_id !== undefined) {
    return { ...target, kind: 'query', scriptId: item.script_id }
  }
  if ((name === 'jubian_video' && item.method === 'upscale') || (name === 'jubian_storyboard' && item.method === 'erase_subtitle')) {
    return { ...target, kind: 'submit', stage: item.method, scriptId: item.script_id }
  }
}

function observedReadback(call: Extract<Pending, { kind: 'query' }>, raw: unknown): Fact[] {
  const rows = subtasks.safeParse(raw).data?.subtasks.rows ?? []
  const counts = new Map<number, number>()
  for (const raw of rows) {
    const id = rowId.safeParse(raw).data?.subtask_id
    if (id !== undefined) counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return rows.flatMap((value): Fact[] => {
    const row = rowSchema.safeParse(value).data
    if (!row || row.parent_task_id !== call.taskId || counts.get(row.subtask_id) !== 1) return []
    const stage = row.last_stage, taskType = providerTaskType[stage]
    if (row.last_task_type !== taskType) return []
    const version = row.versions.filter(item => item.stage === stage && item.result_id === row.first_result_id
      && item.task_type === taskType && item.status === row.status)
    const observed = version[0]?.video_url
    if (version.length !== 1 || (observed !== row.video_url && (row.status !== 'running' || observed != null))) return []
    if (row.status !== 'running' && ((stage === 'erase_subtitle' && !row.subtitle_erased) || (stage === 'upscale' && !row.upscaled))) return []
    return [{ kind: 'query', scriptId: call.scriptId, taskId: call.taskId, subtaskId: row.subtask_id, resultId: row.first_result_id,
      storyboardId: row.storyboard_id, stage, status: row.status, urlSha256: digest(row.video_url) }]
  })
}

function capture(state: State, event: SessionEvent): State {
  if (event.seq < state.inheritedEventCount) return state
  if (event.type === 'tool/call') {
    const call = pendingCall(event)
    if (!call) return state
    const entries = Object.entries<Pending>({ ...state.pending, [event.seq]: call }).slice(-limit)
    return { ...state, pending: Object.fromEntries(entries) }
  }
  if (event.type !== 'tool/result' || event.sourceEventSeqs?.length !== 1) return state
  const source = event.sourceEventSeqs[0]
  if (source === undefined) return state
  const { [source]: call, ...pending } = state.pending
  if (!call) return state
  const { turn, step, message } = event.data
  const block = message.content[0]
  const settled = { ...state, pending }
  if (turn !== call.turn || step !== call.step || message.toolCallId !== call.callId || message.isError !== false
    || message.source.callId !== call.callId || message.content.length !== 1 || block?.type !== 'text') return settled
  const raw = json(block.text)
  let facts: Fact[]
  if (call.kind === 'query') facts = observedReadback(call, raw)
  else if (call.kind === 'submit') {
    const item = submitResult.safeParse(raw).data
    const meta = processingMeta.safeParse(event.data.meta).data?.[TOOL_BODY_META_KEY]?.[JUBIAN_PROCESSING_SOURCE_META_KEY]
    const bound = acceptedProcessingSource.safeParse(meta).data
    const taskId = item?.accepted_task_id
    facts = []
    if (taskId !== undefined) {
      if (bound !== undefined && (call.scriptId === undefined || bound.scriptId === call.scriptId) && bound.stage === call.stage
        && bound.inputTaskId === call.taskId && bound.taskId === taskId) facts = [{ ...bound, kind: 'submit' }]
      else if (meta === undefined && call.scriptId !== undefined && historicalAccepted.safeParse(item?.data).data?.taskId === taskId) {
        facts = [{ kind: 'submit', scriptId: call.scriptId, stage: call.stage, inputTaskId: call.taskId, taskId }]
      }
    }
  } else {
    const item = downloadResult.safeParse(raw).data
    facts = item && samePath(call.path, item.path) && call.urlSha256 === item.source_sha256
      ? [{ kind: 'download', path: item.path, receiptPath: item.download_receipt_path, sha256: item.sha256.slice(7),
        urlSha256: item.source_sha256, bytes: item.bytes }] : []
  }
  return facts.length ? { ...settled, facts: [...state.facts, ...facts].slice(-limit) } : settled
}

function recordedChain(facts: readonly Fact[], input: JubianEraseUpscaleSourceInput): Download[] | undefined {
  const { scriptId, storyboardId, original, erasure, upscaled } = input
  let cursor = -1
  const take = (check: (fact: Fact) => boolean): Fact | undefined => {
    for (let index = cursor + 1; index < facts.length; index++) {
      const fact = facts[index]
      if (fact !== undefined && check(fact)) { cursor = index; return fact }
    }
  }
  const terminal = (media: Asset, stage: z.infer<typeof stageSchema>) => take(item =>
    item.kind === 'query' && item.scriptId === scriptId && item.taskId === media.taskId && item.subtaskId === media.subtaskId
    && item.resultId === media.resultId && item.stage === stage && item.urlSha256 === media.urlSha256 && item.status !== 'running'
    && (stage === 'generate' ? item.storyboardId === storyboardId : item.storyboardId === undefined || item.storyboardId === storyboardId))
  const processed = (source: Asset, destination: Asset, stage: z.infer<typeof operation>) => {
    const accepted = take(item => item.kind === 'submit' && item.stage === stage && item.scriptId === scriptId
      && item.inputTaskId === source.taskId && item.taskId === destination.taskId)
    const afterSubmit = cursor + 1
    if (accepted?.kind !== 'submit' || !terminal(destination, stage)) return false
    let matched = false
    for (const item of facts.slice(afterSubmit, cursor)) {
      if (item.kind !== 'query' || item.taskId !== destination.taskId || item.status !== 'running') continue
      if (item.scriptId !== scriptId || item.stage !== stage || item.urlSha256 !== source.urlSha256
        || (item.storyboardId !== undefined && item.storyboardId !== storyboardId)) return false
      matched ||= item.subtaskId === destination.subtaskId && item.resultId === destination.resultId
    }
    const captured = accepted.source
    return captured === undefined ? matched : captured.subtaskId === source.subtaskId
      && captured.resultId === source.resultId && captured.urlSha256 === source.urlSha256
  }
  const downloaded = (media: Asset): Download | undefined => facts.find((item, index): item is Download => index > cursor
    && item.kind === 'download' && item.sha256 === media.sha256 && item.urlSha256 === media.urlSha256
    && samePath(media.path, item.path) && samePath(media.receiptPath, item.receiptPath))
  if (!terminal(original, 'generate')) return
  const originalDownload = downloaded(original)
  if (!originalDownload || !processed(original, erasure, 'erase_subtitle')) return
  const erasedDownload = downloaded(erasure)
  if (!erasedDownload || !processed(erasure, upscaled, 'upscale')) return
  const upscaledDownload = downloaded(upscaled)
  if (upscaledDownload) return [originalDownload, erasedDownload, upscaledDownload]
}

/** Install the private, read-only source verifier in the Jubian Host scope.
 * @param ctx - Scope that owns the Session projection and workspace registry.
 * @returns A verifier for the complete native chain and current local media.
 */
export async function createJubianEraseUpscaleSourceVerifier(ctx: Context): Promise<JubianEraseUpscaleSourceVerifier> {
  const projection = await ctx.sessionProjections.register({ key: 'jubianEraseUpscaleSource', stateVersion: 2, stateSchema,
    init: (_header, inheritedEventCount) => ({ inheritedEventCount, pending: {}, facts: [] }), apply: capture })
  return async (session, input, signal) => {
    signal.throwIfAborted()
    const evidenceId = input.evidenceSessionId ?? session?.id
    const ownerError = () => Error('SOURCE_ERASE_UPSCALE_OWNER: 当前会话及处理会话须属于本项目的同一授权工作区。')
    const changed = () => Error('SOURCE_ERASE_UPSCALE_CHANGED: 原片、去字幕片或高清片的下载回执或文件已变化。')
    const project = projectFacts.safeParse(input).data
    if (session === undefined || evidenceId === undefined || session.header.origin === 'subagent' || project === undefined) throw ownerError()
    const media = [project.original, project.erasure, project.upscaled]
    const files = media.flatMap(item => [item.path, item.receiptPath])
    if (new Set(files.map(file => process.platform === 'win32' ? file.toLowerCase() : file)).size !== files.length
      || [media.map(item => item.taskId), media.map(item => item.sha256), media.map(item => item.urlSha256)]
        .some(values => new Set<string | number>(values).size !== media.length)) throw changed()
    const registry = ctx.get('workspaceRegistry')
    const workspaces = registry?.list() ?? []
    const owner = workspaces.filter(item => item.sessionIds.includes(session.id))
    const producer = workspaces.filter(item => item.sessionIds.includes(evidenceId))
    const workspace = owner[0]
    if (owner.length !== 1 || producer.length !== 1 || workspace === undefined || producer[0]?.id !== workspace.id) throw ownerError()
    const owned = () => {
      const current = registry?.get(workspace.id)
      return current !== undefined && current.createdAt === workspace.createdAt && current.path === workspace.path
        && current.sessionIds.includes(session.id) && current.sessionIds.includes(evidenceId)
    }
    const [workspaceRoot, projectRoot] = await Promise.all([realpath(workspace.path), realpath(project.projectDir)])
    if (!owned() || !samePath(projectRoot, project.projectDir)
      || (!samePath(workspaceRoot, projectRoot) && !contained(workspaceRoot, projectRoot))) throw ownerError()
    const configPath = resolve(projectRoot, 'project_config.json')
    const config = await readEpisodeBytes(configPath, 1024 * 1024, signal)
    if (config === undefined) throw ownerError()
    const parsed = projectConfig.safeParse(json(config.toString('utf8').replace(/^\uFEFF/u, ''))).data
    if (!parsed || (parsed.script_id ?? parsed.jubian_script_id) !== project.scriptId
      || (parsed.jubian_script_id ?? parsed.script_id) !== project.scriptId) throw ownerError()
    const inspect = (saved: Session) => saved.id === evidenceId && saved.header.origin !== 'subagent'
      ? recordedChain(projection.stateOf(saved).facts, project) : undefined
    const live = evidenceId === session.id ? session : ctx.get('sessions')?.get(evidenceId)
    const chain = live === undefined ? await ctx.get('sessionQuery')?.inspectSession(evidenceId, inspect, signal) : inspect(live)
    if (!chain) throw Error('SOURCE_ERASE_UPSCALE_EVIDENCE: 未找到同一原生会话完整的原片、去字幕和转高清下载记录。')
    await Promise.all(chain.map(async (item) => {
      const [file, receipt] = await Promise.all([realpath(item.path), realpath(item.receiptPath)])
      if (!samePath(file, item.path) || !samePath(receipt, item.receiptPath)
        || !contained(projectRoot, file) || !contained(projectRoot, receipt)) throw changed()
      const bytes = await readEpisodeBytes(receipt, 64 * 1024, signal)
      const saved = downloadReceipt.safeParse(bytes === undefined ? undefined : json(bytes.toString('utf8'))).data
      if (!saved || !samePath(saved.path, file) || saved.bytes !== item.bytes || saved.sha256 !== `sha256:${item.sha256}`
        || saved.source_sha256 !== item.urlSha256 || await currentDigest(file, item.bytes, signal) !== item.sha256) throw changed()
    }))
    const currentConfig = await readEpisodeBytes(configPath, 1024 * 1024, signal)
    if (!owned() || currentConfig === undefined || !currentConfig.equals(config)
      || !samePath(projectRoot, await realpath(project.projectDir))
      || !samePath(workspaceRoot, await realpath(workspace.path))) throw ownerError()
    signal.throwIfAborted()
  }
}
