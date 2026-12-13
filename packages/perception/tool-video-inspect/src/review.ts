/** Complete-episode image observation with durable, source-specific progress. */
import { randomUUID, createHash } from 'node:crypto'
import { dirname, relative } from 'node:path'
import { z } from 'zod'
import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { HarnessError, isAgentLoopRequest, IMAGE_OFFLOAD_REQUIRED_CODE } from '@deepseek-ai/dsh-llm'
import { defineTool, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { probeVideo } from './media.ts'
import { extractReviewFrame, type ReviewFrameImage } from './review-frame.ts'
import { scanReviewFrames } from './review-scan.ts'
import type { DramaReadAhead } from './drama-prep.ts'
import { PREP_WAITING_PRIORITY } from './prep-scheduler.ts'
import type { PrepSource, VideoPrep } from './prep.ts'
import { frameLabels, installFrameImageState, offloadFrameImages } from './frame-images.ts'
import { installReviewState, reviewsOf, saveReview, reviewImage, reviewAttachment, pendingReview, hasReviewUncertainty, reviewEvidenceJson,
  characterChecksSchema, reviewFrameSchema, reviewImageSchema, VideoReviewId, type ReviewFrame, type VideoReview } from './review-state.ts'
import { renderReviewGrids, type ReviewGrid, type ReviewGridCell } from './review-grid.ts'
import type { Config } from './index.ts'
import { compareReviewDraft } from './review-compare.ts'
import { bindReviewEvents, reviewEventCurrent, reviewEventEvidence, reviewEventNoteSchema } from './review-events.ts'
import { reviewSpeech, type ReviewSpeech, type ReviewSpeechLink, type ReviewSpeechUnavailable } from './review-speech.ts'
import { reviewBatchAfterOffload } from './review-batch.ts'
import { buildVideoSourceTimeline, type VideoSourceTimeline } from './review-timeline.ts'
import { frameMapSummary, relaidFrames, type FrameMapSummary } from './review-frame-map.ts'
import { installSourceQaState, sourceQaOwnsReview, sourceQaStateOf, type SourceQaStateReader } from './source-qa-state.ts'
import { reviewSamplingFacts, reviewSamplingSchema } from './review-sampling.ts'

const parameters = z.object({ method: z.enum(['scan', 'next', 'revisit', 'observe', 'events', 'status', 'metadata', 'timeline', 'compare', 'close', 'reopen']).default('scan'),
  file_path: z.string().min(1).optional(), review_id: z.string().min(1).optional(), fresh_scan: z.boolean().optional(),
  include_source_records: z.boolean().optional(),
  reason: z.string().trim().min(1).max(1000).optional(), episode: z.string().min(1).max(100).optional(),
  draft_path: z.string().min(1).optional(), transcript_path: z.string().min(1).optional(),
  event_groups: z.array(reviewEventNoteSchema).optional(),
  timeline_start_seconds: z.number().nonnegative().optional(), timeline_end_seconds: z.number().positive().optional(),
  frame_ids: z.array(z.string().min(1)).optional(), contact_sheet: z.boolean().optional(),
  timestamps_seconds: z.array(z.number().nonnegative()).min(1).max(256).optional(),
  observations: z.array(z.object({ frame_id: z.string(), visible: z.string().trim().min(8).max(2000),
    change: z.string().trim().min(2).max(1000), uncertainty: z.string().trim().max(1000).default(''),
    character_checks: characterChecksSchema.optional() })).optional() })

function taskResult(review: VideoReview, limit: number, batch = false) {
  const pending = review.frames.filter(frame => frame.observation === undefined)
  const selected = (pending.length ? pending : review.frames).filter(frame => !batch || frame.image !== undefined).slice(0, limit)
  return { review_id: review.id, episode: review.episode, path: review.path, source_version: review.source_version,
    follow_up: review.follow_up ?? { status: 'active' as const },
    scan_complete: review.scan_complete, scanned_until: review.scanned_until, duration: review.duration,
    total: review.frames.length, recorded: review.frames.length - pending.length, pending: pending.length,
    complete: pendingReview(review) === 0,
    sampling: reviewSamplingFacts(review.frames),
    event_groups: (review.event_groups ?? []).map(event => ({ ...event, evidence_current: reviewEventCurrent(event, review.frames),
      evidence_source: 'model_authored_observations', evidence: reviewEventEvidence(event, review.frames) })),
    ...review.transcript_reference === undefined ? {} : { transcript_reference: review.transcript_reference },
    frames_not_shown: review.frames.length - selected.length,
    frames: selected.map((frame) => {
      const { image, decode: _decode, grid: _grid, ...data } = frame
      return { ...data, ...batch && image !== undefined ? { image } : {},
        status: frame.observation !== undefined ? '已记录' : frame.exposed ? '待记录' : '待查看' }
    }),
    next: review.follow_up?.status === 'closed' ? 'closed' : !review.scan_complete ? 'scan' : pending.length ? 'next' : 'complete',
    notice: review.follow_up?.status === 'closed' ? '已结束本视频的后续跟进；原扫描、观察和证据缺口保留，不自动继续。'
      : '逐张记录画面中可见的人物、位置、动作、神态或道具，以及相对前后画面的变化；不清楚的内容写入uncertainty并定点补看。'
      + '图片进入模型请求不代表语义判断正确。待查看或未记录帧是当前视频的证据缺口，不代表已完成；不拦截Word导出或present。'
      + 'frames仅列本批；其余仍保留在完整清单，不能据此声称全片已看完。'
      + '画面变化候选不是人物身份或动作结论；独立画面交代、人物进出、位置变化、道具操作和无对白反应按实际先后写入▲，括注只交代这句台词的表演，不重复同一动作或按帧数凑行。'
      + '可用events将连续帧归为动作事件；transcript_path保留原ASR分段并列出连续发言候选。'
      + '正文保存后可用compare和draft_path核对动作、对白和承接；可选提示，不新增交付条件。',
  }
}
type ReviewResult = ReturnType<typeof taskResult> & {
  observation_report?: string
  observation_report_sha256?: string
  observation_session_id?: string
  source_records?: ReturnType<typeof savedSourceRecords>
  comparison?: ReturnType<typeof compareReviewDraft>
  source_timeline?: VideoSourceTimeline
  source_timeline_index?: {
    available: true
    source_version: string
    total_windows: number
    pending_frames: number
    scan_complete: boolean
    window_seconds: number
    index_omitted_for_budget: boolean
    speech_status: 'available' | 'unavailable' | 'not_linked'
    speech_segment_count?: number
    windows?: {
      window_id: string
      start_seconds: number
      end_seconds: number
      frame_count: number
      recorded_count: number
      event_note_count: number
      speech_segment_ids: string[]
      continuous_speech_candidate_indexes: number[]
    }[]
  }
  speech?: ReviewSpeech
  speech_unavailable?: ReviewSpeechUnavailable
  /** Grid pages that carry this batch's frames instead of one image per frame. */
  frame_grids?: ReviewGrid[]
}

/** Return file references for the source revision without reopening media. */
function savedSourceRecords(readSourceQa: SourceQaStateReader, session: Session, review: VideoReview,
  publishedReport?: { path: string; sha256: string }) {
  const issuance = sourceQaStateOf(readSourceQa, session)
  const onSource = (record: { path: string; source_version: string }) =>
    record.path === review.path && record.source_version === review.source_version
  const ocr = Object.entries(issuance.ocr).filter(([, record]) => onSource(record))
    .map(([path, record]) => ({ path, sha256: record.sha256 }))
  let report: { path: string; sha256: string } | undefined
  if (pendingReview(review) === 0 && sourceQaOwnsReview(readSourceQa, session, review.id, review.path)) {
    report = publishedReport
    if (report === undefined) {
      const sha256 = createHash('sha256').update(reviewEvidenceJson(review)).digest('hex')
      const recorded = Object.entries(issuance.reviews).find(([, record]) =>
        onSource(record) && record.review_id === review.id && record.session_id === session.id && record.sha256 === sha256)
      if (recorded !== undefined) report = { path: recorded[0], sha256 }
    }
  }
  return { media_path: review.path, ocr, ...(report === undefined ? {} : {
    inspection: { ...report, session_id: session.id, review_id: review.id },
  }) }
}

const resultSchema = z.object({ review_id: z.string(), episode: z.string(), total: z.number(), recorded: z.number(), pending: z.number(),
  complete: z.boolean(), follow_up: z.object({ status: z.enum(['active', 'closed']), reason: z.string().optional() }).default({ status: 'active' }),
  sampling: reviewSamplingSchema.optional(),
  frames: z.array(reviewFrameSchema.extend({ status: z.string(), revisited: z.boolean().optional() })),
  frame_grids: z.array(z.object({ frame_ids: z.array(z.string()).min(2), image: reviewImageSchema })).optional() }).loose()

/** Model-facing note on frame images that later requests omit once seen. */
const FRAME_IMAGE_NOTE = '历史帧图的移除说明只记录此前展示，不代表本次图片缺失，也不否定原观察。'
  + '请按本次附带图片记录observe；重看单帧用revisit，待查看帧用next。'

/** Model-facing note for an observe whose following batch could not get a media slot. */
const NEXT_BATCH_LATER = '本批观察已记录；看视频的名额暂时都在用，下一批图片没有取出，稍后用next继续。'

/**
 * Call ownership for the review tool. `track` owns the whole call for cancellation and plugin removal; `capacity` holds
 * one shared media slot only around work that runs FFmpeg, so reading and recording never wait for one.
 */
export interface ReviewRuntime {
  track<T>(exec: ToolExecution, operation: (signal: AbortSignal) => Promise<T>): Promise<T>
  /**
   * With `wait` false the work runs only if a slot is free now and fails at once with `VIDEO_INSPECT_BUSY` if none is;
   * by default it waits in the queue.
   */
  capacity<T>(exec: ToolExecution, signal: AbortSignal, work: (signal: AbortSignal) => Promise<T>, wait?: boolean): Promise<T>
  /** Preprocessing store whose stored scans answer `scan` without a media slot; absent scans in every call. */
  prep?: VideoPrep
  /** Drama read-ahead whose window a scanned episode moves. */
  dramas?: DramaReadAhead
}

/**
 * Model-facing notice of a scan whose preparation is still running.
 * @param seconds - Estimated seconds until the source is prepared.
 * @returns One plain sentence telling the model what to do meanwhile.
 */
export function scanPreparingNotice(seconds: number): string {
  const wait = seconds < 90 ? `约 ${seconds} 秒` : `约 ${Math.round(seconds / 60)} 分钟`
  return `这一集的画面扫描正在后台准备，已排到最前，预计还要${wait}；本集还没有扫描记录。`
    + '先做别的集、语音识别或字幕识别，过后再用 scan 继续这一集。不要连续重试等待，也不要在 bash 里另跑 FFmpeg。'
}

/** Cut counts of a scan whose scene detection found few cuts, and what the model should do about it. */
export interface CutDetection {
  /** Cuts the scene score found. */
  scene_cuts: number
  /** Further cuts the grayscale frame difference found. */
  frame_diff_cuts: number
  /** Plain instruction for the model. */
  notice: string
}

/**
 * Report a scan of at least 30 seconds whose scene detection found fewer than `perMinute` cuts a minute, instead of
 * letting it pass as an ordinary result.
 * @param frames - Every candidate the scan found.
 * @param durationSeconds - Probed source duration.
 * @param perMinute - `reviewSparseCutsPerMinute`; zero reports nothing.
 * @returns The counts and notice, or undefined when the cut count is ordinary.
 */
export function sparseCuts(frames: readonly ReviewFrame[], durationSeconds: number, perMinute: number): CutDetection | undefined {
  const scene = frames.filter(frame => frame.reasons.includes('cut')).length
  if (durationSeconds < 30 || scene >= perMinute * durationSeconds / 60) return undefined
  const difference = frames.filter(frame => frame.reasons.includes('cut_frame_diff')).length
  return { scene_cuts: scene, frame_diff_cuts: difference,
    notice: `这一集的 scene 切点检测只找到 ${scene} 个切点（每分钟不到 ${perMinute} 个），AI 生成或色调相近的剧常有检测不到的换镜；`
      + `灰阶帧差另补了 ${difference} 个（原因 cut_frame_diff）。看帧时按画面实际换镜记录，别把这一集的镜头数当成准确值，有疑问的地方用 scan 的 timestamps_seconds 补看。` }
}

/** Outcome of reading one source's prepared scan: frames, nothing to use so the call scans, or still preparing. */
type PreparedScan = { kind: 'frames'; frames: ReviewFrame[] } | { kind: 'live' } | { kind: 'preparing'; waitSeconds: number }

/**
 * Read a stored scan, or put the source ahead of background work and wait up to `prepWaitMs` for it.
 * @param prep - Preprocessing store and pool.
 * @param source - Resolved source, facts, probed metadata and policy.
 * @param signal - Caller cancellation.
 * @returns The stored frames, `live` when preparation cannot answer, or `preparing` with the estimated wait.
 */
async function preparedScan(prep: VideoPrep, source: PrepSource, signal: AbortSignal): Promise<PreparedScan> {
  const key = await prep.key(source, signal), duration = source.metadata.duration_seconds
  const read = () => prep.scanResult(key, duration)
  const stored = await read()
  if (stored === 'failed') return { kind: 'live' }
  if (stored !== undefined) return { kind: 'frames', frames: stored }
  prep.request(key, source, PREP_WAITING_PRIORITY)
  const waited = await prep.await(key, read, signal)
  if (waited.kind === 'cached') return waited.cached === 'failed' ? { kind: 'live' } : { kind: 'frames', frames: waited.cached }
  if (waited.kind === 'settled') return { kind: 'live' }
  return { kind: 'preparing', waitSeconds: (await prep.progress(key, duration)).estimated_wait_seconds }
}

/**
 * Model-visible `image/offload` notice for frame images removed after the model saw them.
 * @param toolName - Registered complete-review tool name.
 * @returns Text sent after each removed frame image's identity.
 */
function frameRemovedNotice(toolName: string): string {
  return `该帧图已在之前的步骤中展示给你，为控制请求大小已从之后的请求中移除。你当时记录的observe仍有效；需要再看时，单帧用${toolName}的revisit，待查看帧用next。`
}

/**
 * Whether a `review_id/frame_id` label names a frame still awaiting observation in a review that is not closed.
 * @param reviews - Current reviews of the Session.
 * @param label - Frame label from a `VIDEO_FRAME` marker.
 * @returns True while the model has not recorded the frame.
 */
function pendingFrame(reviews: readonly VideoReview[], label: string): boolean {
  const split = label.lastIndexOf('/'), id = label.slice(0, split), frameId = label.slice(split + 1)
  const review = reviews.find(row => row.id === id)
  return review !== undefined && review.follow_up?.status !== 'closed'
    && review.frames.some(frame => frame.id === frameId && frame.observation === undefined)
}

function content(serialized: string, note: string | undefined): ContentBlock[] {
  const { frame_grids: grids = [], ...value } = resultSchema.parse(JSON.parse(serialized))
  const text = { ...value, frames: value.frames.map(({ image: _image, ...frame }) => frame) }
  const result: ContentBlock[] = [{ type: 'text', text: JSON.stringify(text) }]
  const tiled = new Set(grids.flatMap(grid => grid.frame_ids))
  for (const frame of value.frames) {
    const image = reviewImage(frame)
    if (image !== undefined && !tiled.has(frame.id) && (frame.observation === undefined || frame.revisited === true)) {
      result.push({ type: 'text', text: `VIDEO_FRAME ${value.review_id}/${frame.id} ${value.episode} 目标${frame.time}s，实际${frame.decoded_time === undefined ? '未知' : `${frame.decoded_time}s`}：`
        + (frame.revisited !== true ? '待逐图观察记录。'
          : frame.observation === undefined ? '重看缓存原图；待逐图观察记录。' : '重看缓存原图；原观察保留，供核对。') },
      { type: 'image', attachment: image })
    }
  }
  for (const [index, grid] of grids.entries()) {
    result.push({ type: 'text', text: `VIDEO_FRAME_GRID ${value.review_id}/${grid.frame_ids.join(',')} ${value.episode} `
      + `网格图${grids.length > 1 ? `${index + 1}/${grids.length}` : ''}：每格是一帧，格下标注帧号和时间，计为已查看，待逐帧观察记录；单帧原图可用revisit。` },
    { type: 'image', attachment: reviewAttachment(grid.image) })
  }
  if (note !== undefined) {
    const attached = result.filter(block => block.type === 'image').length
    result.push({ type: 'text', text: '帧图说明：' + (attached > 0
      ? `本次工具结果附带${attached}张图片${grids.length > 0 ? `（其中${grids.length}张网格图共${tiled.size}帧）` : ''}，位于各VIDEO_FRAME标记后。${note}`
      : '本次工具结果仅返回文字，没有新图片；status等进度查询不会重新附图，不能据此判断此前图片是否送达。'
        + '待记录帧仍可见时按图observe；重看单帧用revisit，待查看帧用next。') })
  }
  return result
}

const OVERVIEW_REFUSAL = 'VIDEO_REVIEW_REQUIRED: 本任务请使用 video_inspect；工具自动扫描整集，不能用概览取样替代逐图查看。'
// Spacing equal to the limit can arrive with binary rounding, e.g. 0.1-second steps that sum to 0.30000000000000004.
const SPACING_SLACK_SECONDS = 1e-6

/**
 * Complete review's decision on one `video_contact_sheet` call. A gap-free strip (`frame_interval_seconds` up to the
 * configured spacing, without other sampling) or close-read frames (`timestamps_seconds` no further apart) pass;
 * every other call is a sampled overview and is refused, so a contact sheet never stands in for per-image viewing.
 * @param args - the call's parsed model arguments, before the tool validates them.
 * @param config - whether contact sheets are enabled and the widest accepted spacing.
 * @returns the refusal text, or undefined when the call passes.
 */
function contactSheetRefusal(args: unknown, config: Pick<Config, 'reviewContactSheets' | 'reviewContactSheetMaxIntervalSeconds'>): string | undefined {
  if (!config.reviewContactSheets) return OVERVIEW_REFUSAL
  const limit = config.reviewContactSheetMaxIntervalSeconds
  const refusal = `VIDEO_REVIEW_REQUIRED: 逐集观看时 video_contact_sheet 只接受两种调用：连续画面条（frame_interval_seconds 不超过 ${limit} 秒，`
    + `不配 frame_count、timestamps_seconds 或 strategy=scene）；指定时刻的放大图（timestamps_seconds 相邻不超过 ${limit} 秒）。`
    + '不能用概览取样替代逐图查看。'
  const field = (name: string): unknown => Reflect.get(Object(args), name)
  const interval = field('frame_interval_seconds'), times = field('timestamps_seconds')
  if (field('frame_count') !== undefined || field('strategy') === 'scene') return refusal
  if (times === undefined) return typeof interval === 'number' && interval <= limit + SPACING_SLACK_SECONDS ? undefined : refusal
  if (interval !== undefined || !Array.isArray(times)) return refusal
  const moments: unknown[] = times
  if (moments.length === 0 || !moments.every((t): t is number => typeof t === 'number')) return refusal
  let previous: number | undefined
  for (const moment of [...moments].sort((a, b) => a - b)) {
    if (previous !== undefined && moment - previous > limit + SPACING_SLACK_SECONDS) return refusal
    previous = moment
  }
  return undefined
}

/**
 * Register the Muse whole-episode video tool and actual image admission.
 * @param ctx - Agent-scoped tools and Host observation services.
 * @param config - Validated product settings; model arguments cannot reduce coverage.
 * @param runtime - Call ownership and the shared media slots; see {@link ReviewRuntime}.
 * @param imageRoute - Requires the current Session's image-capable route.
 * @param toolName - Complete-review registration name; a companion preserves legacy sampling and its guards.
 */
export async function applyCompleteReview(ctx: Context, config: Config, runtime: ReviewRuntime,
  imageRoute: (ctx: Context, exec: ToolExecution) => Promise<void>,
  toolName: 'video_inspect' | 'video_source_review' = 'video_inspect'): Promise<void> {
  const llm = ctx.get('llm')
  if (ctx.get('sessionProjections') === undefined || llm === undefined) {
    throw Error('Complete video observation requires sessionProjections and llm')
  }
  const readReviews = await installReviewState(ctx)
  const readFrameImages = config.offloadObservedFrames ? await installFrameImageState(ctx) : undefined
  const readSourceQa = await installSourceQaState(ctx)
  const sessions = new Map<SessionId, Session>()
  const batchLimits = new Map<SessionId, number>()
  const removedNotice = frameRemovedNotice(toolName)
  let active = true
  ctx.on('session/event', (session) => { sessions.set(session.id, session) })
  ctx.on('session/disposed', (session) => { sessions.delete(session.id); batchLimits.delete(session.id) })
  ctx.effect(() => () => { active = false; sessions.clear(); batchLimits.clear() })

  ctx.on('llm/stream', async function* (options, next) {
    const session = options.sessionId === undefined ? undefined : sessions.get(options.sessionId)
    const model = session === undefined || !isAgentLoopRequest(options) ? undefined
      : await llm.resolveModelInfo(options.provider, options.model, options.signal)
    const delivered = new Map<string, string>()
    const requestStart: number = session?.seq ?? 0
    const retained: { labels: readonly string[]; attachment: string }[] = []
    for (const message of options.messages) {
      let labels: readonly string[] = []
      for (const block of message.content) {
        if (block.type === 'text') labels = frameLabels(block.text) ?? labels
        if (block.type === 'image' && block.offloaded !== true) {
          if (message.role === 'user' || message.role === 'tool') retained.push({ labels, attachment: block.attachment.attachmentId })
          for (const label of labels) delivered.set(label, block.attachment.attachmentId)
        }
      }
    }
    // A frame is shown by its own image or by the latest grid page that tiled it.
    const admitted = session === undefined || !model?.inputModalities?.includes('image') ? []
      : Object.values(reviewsOf(readReviews, session)).flatMap(review => review.frames.flatMap((frame) => {
        const shown = delivered.get(`${review.id}/${frame.id}`)
        return !frame.exposed && frame.image !== undefined && shown !== undefined
          && (shown === frame.image.attachmentId || shown === frame.grid?.attachmentId)
          ? [{ path: review.path, review: review.id, frame: frame.id, image: frame.image.attachmentId, shown }] : []
      }))
    const retainedPending = retained.map(image => image.labels.filter(label => admitted.some(frame =>
      `${frame.review}/${frame.frame}` === label && frame.shown === image.attachment)))
    let successful = false
    for await (const chunk of next()) {
      if (chunk.type === 'finish') {
        successful = chunk.reason.kind === 'stop' || chunk.reason.kind === 'tool-calls'
        if (chunk.reason.kind === 'error' && chunk.reason.failure.code === IMAGE_OFFLOAD_REQUIRED_CODE
          && chunk.reason.failure.offloadImages !== undefined && session !== undefined) {
          const current = batchLimits.get(session.id) ?? config.reviewBatchFrames
          const reduced = reviewBatchAfterOffload(retainedPending, chunk.reason.failure.offloadImages, current)
          if (reduced < current) batchLimits.set(session.id, reduced)
        }
      }
      yield chunk
    }
    if (!active || !successful || options.signal?.aborted || session === undefined) return
    if (readFrameImages !== undefined && isAgentLoopRequest(options)) {
      // Images logged before this request were sent in it and the model has now replied once. The newest tool-result
      // occurrence of a frame still awaiting observation stays until observe records it, whatever this reply was.
      const reviews = Object.values(reviewsOf(readReviews, session))
      offloadFrameImages(session, readFrameImages, (label, occurrence, occurrences) => occurrence.seq < requestStart
        && !(occurrence.host !== true && occurrence === occurrences.findLast(row => row.host !== true) && pendingFrame(reviews, label)),
      removedNotice)
    }
    for (const path of new Set(admitted.map(frame => frame.path))) {
      // Review projections retain source keys until their owning plugin is disposed.
      const current = reviewsOf(readReviews, session)[path] as VideoReview
      saveReview(readReviews, session, { ...current, frames: current.frames.map(frame => admitted.some(row => row.review === current.id
        && row.frame === frame.id && row.image === frame.image?.attachmentId) ? { ...frame, exposed: true } : frame) })
    }
  })

  if (toolName === 'video_inspect') ctx.tools.guard(exec => exec.name === 'video_contact_sheet'
    ? contactSheetRefusal(exec.arguments, config) : undefined)

  ctx.tools.register(defineTool({ name: toolName,
    description: '查看视频并完成逐集画面观察。scan自动扫描整集的切镜和镜头内显著画面变化，不能选择帧数或跳过区间；默认scan。'
      + 'next逐批返回全部关键帧的真实图片；observe按frame_id逐张记录具体画面、变化和疑点。status读取全部进度与记录。'
      + '完成当前用途后可自主close结束后续跟进，不改真实完成度；reopen校验原视频版本后恢复跟进。review_id可选择已保存记录，status和close无需读取原视频。'
      + 'events可把已记录帧归为动作事件；transcript_path读取已保存ASR并保留原段，列出连续发言候选。'
      + 'timeline按实际时间并列记录、事件笔记和ASR；时间窗不是换场或动作分界，不自动编造动作。'
      + 'compare配合draft_path只读对照事件、对白时间与实际正文，不自动判定覆盖或拦截交付。'
      + '待查看或未记录帧保留为当前视频的证据缺口，不拦截Word导出或present。不把声学编号当角色身份，不凭单帧编造动作。'
      + (config.offloadObservedFrames ? '图片结果注明本次附图数量；status只查进度，不重新附图。历史的“已在之前的步骤中展示给你”说明不代表图片缺失；待记录帧保留到observe，重看单帧用revisit。' : '')
      + (config.reviewObserveNextBatch ? 'observe记录后若仍有待看帧，结果直接附带下一批图片，不必再调用next。' : ''),
    parameters: { file_path: { type: 'string', description: '当前集实际完整视频路径；与review_id至少提供一项，同时提供时须指向同一记录。' },
      review_id: { type: 'string', description: '本会话已保存的review_id；不按集号或其他来源回退。status和close可仅凭此ID操作保存状态。' },
      include_source_records: { type: 'boolean', description: '与status和review_id合用。返回该源片版本在本会话已签发的OCR候选与当前审看报告引用，用于整理选源记录。候选仍须核对覆盖和文字，引用本身不表示通过。' },
      reason: { type: 'string', description: 'close或reopen的可选原因；不改变未查看、未记录帧。' },
      episode: { type: 'string', description: '首次scan时标记集号；省略则使用实际视频路径。' },
      fresh_scan: { type: 'boolean', description: '仅在scan时使用；显式新建审看并重新扫描，旧观察留在会话历史中，新帧须重新查看和记录。新帧重新编号，结果的frame_map按原片时间给出旧帧号→新帧号；引用帧以原片时间为准。' },
      method: { type: 'string', enum: ['scan', 'next', 'revisit', 'observe', 'events', 'status', 'metadata', 'timeline', 'compare', 'close', 'reopen'], description: '默认scan；next查看下一批，revisit重显缓存原图，observe逐图记录，events保存动作事件表；status读取进度，timeline并列时间线，compare对照当前稿，metadata只读元数据。close结束当前来源后续跟进，不补记图片；reopen校验来源后恢复，不重新扫描。' },
      timeline_start_seconds: { type: 'number', description: 'timeline可选的来源开始秒数；仅选择核对材料，不改变全片扫描和观察进度。' },
      timeline_end_seconds: { type: 'number', description: 'timeline可选的来源结束秒数；局部材料不代表整集已核对。省略则到本集结尾。' },
      frame_ids: { type: 'array', items: { type: 'string' }, description: 'revisit的frame_id：已记录或网格帧可在当前批上限内多选；已成功送达但未记录的非网格帧只可单选。只读原图缓存，不重新抽帧或重置记录。' },
      contact_sheet: { type: 'boolean', description: 'scan、next或observe返回一批画面时，true将本批拼成网格图：每格是一帧，标注帧号和时间，计为已查看；单帧原图可用revisit。' },
      timestamps_seconds: { type: 'array', items: { type: 'number' }, description: 'scan可选的补看来源秒数，最多256项且0≤t<真实视频时长；合入常规扫描，保留同版本已有帧ID，新帧仍须next实际看图并observe，不能凭时间补记完成。' },
      draft_path: { type: 'string', description: 'compare使用的本集已保存UTF-8剧本路径；返回完整正文与时间顺序观察记录，不写稿、不自动审核。Word请使用其对应文本源稿。' },
      transcript_path: { type: 'string', description: '可选本集audio_transcribe已保存JSON路径；返回原段、时间、声学编号和相邻同号连续发言候选，不改原话、不推定角色姓名。close、reopen及仅凭review_id的status不读取ASR。' },
      event_groups: { type: 'array', description: 'events使用；替换当前完整事件表，空数组清空。连续多帧可支持一个动作；只引用已记录frame_id，保留不确定性，不按帧数凑事件。',
        items: { type: 'object', additionalProperties: false, properties: {
          event_id: { type: 'string', required: true }, frame_ids: { type: 'array', items: { type: 'string' }, required: true },
          actor: { type: 'string', required: true }, action: { type: 'string', required: true }, object: { type: 'string', required: true },
          before: { type: 'string', required: true }, after: { type: 'string', required: true }, uncertainty: { type: 'string', required: true },
        } } },
      observations: { type: 'array', description: 'observe时按实际返回的frame_id逐图记录；不能用“已查看”或“同上”代替内容。',
        items: { type: 'object', additionalProperties: false, properties: {
          frame_id: { type: 'string', required: true }, visible: { type: 'string', required: true, description: '具体可见人物、位置、动作、神态或道具；至少8个字符。' },
          change: { type: 'string', required: true, description: '与邻近画面的变化；无变化也需据实说明。' },
          uncertainty: { type: 'string', description: '需要补看前后画面才能澄清的具体疑点；没有时可省略。填写具体疑点会安排前后补帧。' },
          character_checks: { type: 'array', description: '短剧源片角色核对。实际并排看正式参考和本帧，记录角色、正式参考资产ID、结果和可见理由。证据不足填needs_review，缺参考时可省略其ID。同一帧角色用同一标识；复看后更新该角色，其余旧记录保留。mismatch与needs_review会停住该源片的正式选源。', items: {
            type: 'object', additionalProperties: false, properties: {
              character: { type: 'string', required: true },
              reference_asset_id: { type: 'string' },
              status: { type: 'string', required: true, enum: ['match', 'mismatch', 'needs_review'] },
              reason: { type: 'string', required: true },
            },
          } },
        } } },
    }, output: { schema: { type: 'string' }, preserveBodyMeta: true, render: (_args, value) => content(value, config.offloadObservedFrames ? FRAME_IMAGE_NOTE : undefined),
      presentationMeta: (_args, serialized) => {
        const value = resultSchema.parse(JSON.parse(serialized))
        return { episode: value.episode, total: value.total, recorded: value.recorded, pending: value.pending,
          ...(typeof value.path !== 'string' || typeof value.source_version !== 'string' || typeof value.observation_report !== 'string'
            ? {} : { videoReviewEvidence: { reviewId: value.review_id, path: value.path,
              sourceVersion: value.source_version, observationReport: value.observation_report,
              ...(typeof value.observation_report_sha256 !== 'string' || typeof value.observation_session_id !== 'string' ? {}
                : { sha256: value.observation_report_sha256, sessionId: value.observation_session_id }) } }),
          complete: value.complete, follow_up: { status: value.follow_up.status,
            ...value.follow_up.reason === undefined ? {} : { reason: value.follow_up.reason } } }
      } },
    isConcurrencySafe: () => false,
    async execute(raw, exec): Promise<string> {
      const args = parameters.strict().parse(raw)
      if (args.fresh_scan === true && args.method !== 'scan') throw Error('VIDEO_REVIEW_FRESH_SCAN: fresh_scan仅用于scan。')
      if (args.timestamps_seconds !== undefined && args.method !== 'scan') throw Error('VIDEO_REVIEW_TIMESTAMPS: 补看时间仅用于scan。')
      if (args.include_source_records === true && (args.method !== 'status' || args.review_id === undefined)) {
        throw Error('VIDEO_SOURCE_RECORDS: 请与status和review_id合用。')
      }
      if (exec.agent === undefined) throw Error('Video observation requires an initiating Session')
      const session = exec.agent.session
      const batchFrames = Math.min(batchLimits.get(session.id) ?? config.reviewBatchFrames, ctx.attachments.imageLimits.maxImagesPerMessage)
      sessions.set(session.id, session)
      const result = await runtime.track(exec, async (signal): Promise<ReviewResult> => {
        const policy = ctx.sandboxPolicy.resolve({ session })
        const saved = reviewsOf(readReviews, session)
        const byId = args.review_id === undefined ? undefined : Object.values(saved).filter(review => review.id === args.review_id)
        if (byId !== undefined && byId.length !== 1) throw Error('VIDEO_REVIEW_ID: review_id须唯一对应本会话已保存的视频记录。')
        const selected = byId?.[0]
        const selectedPath = args.file_path ?? selected?.path
        if (selectedPath === undefined) throw Error('VIDEO_REVIEW_SELECTOR: 需要file_path或本会话已保存的review_id。')
        const suppliedTarget = args.file_path === undefined ? undefined
          : await ctx.fs.resolve(args.file_path, { cwd: policy.workspaceRoot, signal })
        if (selected !== undefined && suppliedTarget !== undefined) {
          const savedTarget = await ctx.fs.resolve(selected.path, { cwd: policy.workspaceRoot, signal })
          if (suppliedTarget.targetKey !== savedTarget.targetKey) throw Error('VIDEO_REVIEW_SELECTOR: file_path与review_id不指向同一保存记录。')
        }
        let snapshot = selected
        if (snapshot === undefined && suppliedTarget !== undefined) {
          snapshot = saved[suppliedTarget.displayPath]
          if (snapshot === undefined) {
            const matching: VideoReview[] = []
            for (const review of Object.values(saved)) {
              try {
                const target = await ctx.fs.resolve(review.path, { cwd: policy.workspaceRoot, signal })
                if (target.targetKey === suppliedTarget.targetKey) matching.push(review)
              } catch (_error: unknown) {
                // An unresolvable saved source cannot identify the supplied path.
                signal.throwIfAborted()
              }
            }
            if (matching.length > 1) throw Error('VIDEO_REVIEW_SELECTOR: file_path对应多个保存记录，请提供review_id。')
            snapshot = matching[0]
          }
        }
        const savedDescription = (review: VideoReview): ReviewResult => ({ ...taskResult(review, 0),
          frames: [], frames_not_shown: review.frames.length, event_groups: [],
          notice: review.follow_up?.status === 'closed'
            ? '已结束本视频的后续跟进；原扫描、观察和证据缺口保留，不自动继续。'
            : '仅返回已保存进度；未读取原视频、ASR或图片，证据缺口保持原样。' })
        if (args.method === 'close' || args.method === 'status' && args.review_id !== undefined) {
          if (snapshot === undefined) throw Error('VIDEO_REVIEW_REQUIRED: 未找到对应来源的已保存记录。')
          if (args.method === 'close') {
            const followUp = { status: 'closed' as const,
              ...args.reason === undefined ? snapshot.follow_up?.reason === undefined ? {} : { reason: snapshot.follow_up.reason }
                : { reason: args.reason } }
            const closed = { ...snapshot, follow_up: followUp }
            saveReview(readReviews, session, closed)
            return savedDescription(closed)
          }
          const status = savedDescription(snapshot)
          if (args.include_source_records !== true) return status
          const source_records = savedSourceRecords(readSourceQa, session, snapshot)
          const result = { ...status, source_records }
          if (Buffer.byteLength(JSON.stringify(result)) > config.reviewCompareMaxBytes) {
            throw Error('VIDEO_SOURCE_RECORDS_SIZE: 已签发的文件引用超出结果大小限制，可从原工具结果取用。')
          }
          return result
        }
        const unavailableNotice = '已保留原ASR引用，本次不使用不匹配或不可读的转写；可显式提供transcript_path重新关联。画面事件与正文对照可继续。'
        const speechFor = async (review: VideoReview): Promise<ReviewSpeechLink> => {
          const reference = review.transcript_reference, path = args.transcript_path ?? reference?.path
          if (path === undefined) return {}
          let currentVersion: string | undefined
          try {
            const target = await ctx.fs.resolve(path, { cwd: policy.workspaceRoot, signal })
            const before = await ctx.fs.stat(target, signal)
            currentVersion = before?.version
            if (args.transcript_path === undefined && before?.version !== reference?.version) {
              throw Error('VIDEO_TRANSCRIPT_CHANGED: 已关联ASR的版本变化或文件缺失。')
            }
            if (before?.type !== 'file' || before.size === undefined || before.size > config.maxTranscriptBytes) {
              throw Error('VIDEO_TRANSCRIPT_SIZE: ASR须为maxTranscriptBytes以内的完整本集JSON。')
            }
            const bytes = await ctx.fs.readBytes(target, signal, config.maxTranscriptBytes)
            const speech = reviewSpeech({ path: target.displayPath, version: before.version,
              text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }, review.duration)
            if ((await ctx.fs.stat(target, signal))?.version !== before.version) throw Error('VIDEO_TRANSCRIPT_CHANGED: ASR读取期间变化，请回读。')
            if (args.transcript_path === undefined && speech.source.sha256 !== reference?.sha256) {
              throw Error('VIDEO_TRANSCRIPT_CHANGED: 已关联ASR的文件摘要变化。')
            }
            ctx.emit('fs/observed', target, { kind: 'present', version: before.version }, exec)
            return { speech, transcript_reference: {
              path: speech.source.path, version: speech.source.version, sha256: speech.source.sha256,
            } }
          } catch (error) {
            if (args.transcript_path !== undefined || reference === undefined) throw error
            signal.throwIfAborted()
            return { speech_unavailable: { reference, ...currentVersion === undefined ? {} : { current_version: currentVersion },
              reason: (error instanceof Error ? error.message : String(error)).slice(0, 2000), notice: unavailableNotice } }
          }
        }
        const bounded = (result: ReviewResult): ReviewResult => {
          if (Buffer.byteLength(JSON.stringify(result)) > config.reviewCompareMaxBytes) {
            throw Error('VIDEO_COMPARE_SIZE: 完整事件、转写与正文超出reviewCompareMaxBytes；未截断材料，不影响保存与交付。')
          }
          return result
        }
        const boundedSpeech = (materialize: (link: ReviewSpeechLink) => ReviewResult, link: ReviewSpeechLink): ReviewResult => {
          try { return bounded(materialize(link)) } catch (error) {
            if (args.transcript_path !== undefined || link.speech === undefined || link.transcript_reference === undefined
              || !(error instanceof Error) || !error.message.startsWith('VIDEO_COMPARE_SIZE:')) throw error
            return bounded(materialize({ speech_unavailable: { reference: link.transcript_reference,
              current_version: link.transcript_reference.version, reason: error.message, notice: unavailableNotice } }))
          }
        }
        // Only scan and status carry the window index; per-batch results would otherwise repeat it on every observe.
        const indexed = (result: ReviewResult, review: VideoReview, link: ReviewSpeechLink): ReviewResult => {
          if (!review.id || args.method !== 'scan' && args.method !== 'status') return result
          const timeline = buildVideoSourceTimeline(review, { windowSeconds: config.reviewTimelineWindowSeconds },
            link.speech, link.speech_unavailable)
          const summary: NonNullable<ReviewResult['source_timeline_index']> = { available: true,
            source_version: review.source_version, total_windows: timeline.windows.length,
            pending_frames: review.frames.filter(frame => frame.observation === undefined).length, scan_complete: review.scan_complete,
            window_seconds: config.reviewTimelineWindowSeconds, index_omitted_for_budget: false,
            speech_status: link.speech !== undefined ? 'available' : link.speech_unavailable === undefined ? 'not_linked' : 'unavailable',
            ...link.speech === undefined ? {} : { speech_segment_count: link.speech.segments.length },
            windows: timeline.windows.map(window => ({ window_id: window.window_id, start_seconds: window.start_seconds,
              end_seconds: window.end_seconds, frame_count: window.frames.length,
              recorded_count: window.frames.filter(frame => frame.observation !== undefined).length,
              event_note_count: window.event_notes.length, speech_segment_ids: window.speech_segment_ids,
              continuous_speech_candidate_indexes: window.continuous_speech_candidate_indexes })) }
          const complete = { ...result, source_timeline_index: summary }
          if (Buffer.byteLength(JSON.stringify(complete)) <= config.reviewCompareMaxBytes) return complete
          const { windows: _windows, ...compact } = summary
          const reduced = { ...result, source_timeline_index: { ...compact, index_omitted_for_budget: true } }
          return Buffer.byteLength(JSON.stringify(reduced)) <= config.reviewCompareMaxBytes ? reduced : result
        }
        const reportFor = async (review: VideoReview) => {
          const contents = reviewEvidenceJson(review)
          const notes = review.frames.map(({ id, observation }) => ({ id, observation }))
          const digest = createHash('sha256').update(JSON.stringify(review.event_groups === undefined && review.transcript_reference === undefined ? notes
            : { frames: notes, ...review.event_groups === undefined ? {} : { event_groups: review.event_groups },
              ...review.transcript_reference === undefined ? {} : { transcript_reference: {
                ...review.transcript_reference, path: relative(dirname(review.path), review.transcript_reference.path),
              } } })).digest('hex')
          const report = await ctx.fs.resolve(`.muse/video-observations/${review.id}-${digest}.json`,
            { cwd: policy.workspaceRoot, signal })
          return { contents, report }
        }
        const prepareDescription = async (review: VideoReview, batch = false,
          revisitedFrames?: (ReviewResult['frames'][number] & { revisited: true })[]) => {
          const link = await speechFor(review)
          const linked = link.transcript_reference === undefined ? review : { ...review, transcript_reference: link.transcript_reference }
          if (link.speech !== undefined) {
            const source = await ctx.fs.resolve(review.path, { cwd: policy.workspaceRoot, signal })
            if ((await ctx.fs.stat(source, signal))?.version !== review.source_version) throw Error('VIDEO_REVIEW_SOURCE_CHANGED: 视频在读取ASR期间变化，请回读。')
          }
          const report = revisitedFrames === undefined && pendingReview(linked) === 0 ? await reportFor(linked) : undefined
          const reportReference = report === undefined ? undefined : { path: report.report.displayPath,
            sha256: createHash('sha256').update(report.contents).digest('hex') }
          const materialize = (link: ReviewSpeechLink): ReviewResult => ({ ...taskResult(linked, batchFrames, batch),
            ...revisitedFrames === undefined ? {} : {
              frames: revisitedFrames, frames_not_shown: linked.frames.length - revisitedFrames.length,
            },
            ...link.speech === undefined ? {} : { speech: link.speech },
            ...link.speech_unavailable === undefined ? {} : { speech_unavailable: link.speech_unavailable },
            ...reportReference === undefined ? {} : { observation_report: reportReference.path,
              observation_report_sha256: reportReference.sha256, observation_session_id: session.id } })
          const result = link.speech !== undefined || link.speech_unavailable !== undefined || linked.event_groups !== undefined
            || linked.transcript_reference !== undefined ? boundedSpeech(materialize, link) : materialize(link)
          const sourceLink = result.speech_unavailable === undefined ? link : { speech_unavailable: result.speech_unavailable }
          const indexedResult = indexed(result, linked, sourceLink)
          if (args.method === 'observe' && reportReference !== undefined) {
            const source_records = savedSourceRecords(readSourceQa, session, linked, reportReference)
            const handoff = { ...indexedResult, source_records }
            if (source_records.ocr.length > 0 && source_records.inspection !== undefined
              && Buffer.byteLength(JSON.stringify(handoff)) <= config.reviewCompareMaxBytes) {
              return { review: linked, result: handoff, report }
            }
          }
          return { review: linked, result: indexedResult, report }
        }
        const publishDescription = async (prepared: Awaited<ReturnType<typeof prepareDescription>>): Promise<ReviewResult> => {
          if (reviewsOf(readReviews, session)[prepared.review.path]?.id === prepared.review.id) {
            saveReview(readReviews, session, prepared.review)
          }
          if (prepared.report === undefined) return prepared.result
          const { contents, report } = prepared.report
          if (await ctx.fs.stat(report, signal) === undefined) {
            await ctx.fs.writeText(report, contents, { kind: 'createIfAbsent' }, signal, policy)
          }
          if (await ctx.fs.readText(report, signal) !== contents) {
            throw Error('VIDEO_OBSERVATION_REPORT_CHANGED: observation report bytes changed; retain the Session record')
          }
          return prepared.result
        }
        const describe = async (review: VideoReview, batch = false): Promise<ReviewResult> =>
          publishDescription(await prepareDescription(review, batch))
        const target = suppliedTarget ?? await ctx.fs.resolve(selectedPath, { cwd: policy.workspaceRoot, signal })
        const info = await ctx.fs.stat(target, signal)
        if (!info || info.type !== 'file' || info.size === undefined || info.size > config.maxSourceBytes) throw Error('Video input must be a bounded regular file')
        if (args.method === 'reopen') {
          const review = snapshot
          if (review === undefined) throw Error('VIDEO_REVIEW_REQUIRED: 未找到对应来源的已保存记录。')
          if (review.source_version !== info.version) throw Error('VIDEO_REVIEW_SOURCE_CHANGED: 视频版本已变，请重新scan；后续跟进状态未改变。')
          if (review.follow_up?.status === 'closed' || args.reason !== undefined) {
            const reopened = { ...review, follow_up: { status: 'active' as const,
              ...args.reason === undefined ? {} : { reason: args.reason } } }
            saveReview(readReviews, session, reopened)
            return savedDescription(reopened)
          }
          return savedDescription(review)
        }
        await ctx.fs.readByteRange(target, { offset: 0, length: 1 }, signal)
        const path = snapshot?.path ?? target.displayPath, source = ctx.fs.processPath(target)
        let review = reviewsOf(readReviews, session)[path]
        let cutDetection: CutDetection | undefined
        let frameMap: FrameMapSummary | undefined
        // A rescan replaces the saved review; its frames are numbered afresh, so the old numbers get a map by time.
        const replaced = args.method === 'scan' && review !== undefined && review.frames.length > 0 ? review : undefined
        if (args.method === 'metadata' || args.method === 'scan' && (args.fresh_scan === true || review === undefined || review.source_version !== info.version || !review.scan_complete)) {
          const metadata = await probeVideo(ctx, config.ffprobePath, source, policy, signal,
            { timeoutMs: config.commandTimeoutMs, graceMs: config.graceMs }, 'video')
          if (metadata.duration_seconds > config.maxDurationSeconds || metadata.width * metadata.height > config.maxSourcePixels) throw Error('Video exceeds deployment duration or pixel limits')
          if (args.timestamps_seconds?.some(time => time >= metadata.duration_seconds)) throw Error('VIDEO_REVIEW_TIMESTAMPS: 补看时间必须小于真实视频时长。')
          if (args.method === 'metadata') return describe({ id: VideoReviewId(''), path, episode: args.episode ?? path, source_version: info.version,
            duration: metadata.duration_seconds, scanned_until: 0, scan_complete: false, frames: [] })
          await imageRoute(ctx, { ...exec, signal })
          const base: NonNullable<typeof review> = { id: VideoReviewId(randomUUID()), path, episode: args.episode ?? path,
            source_version: info.version, duration: metadata.duration_seconds, scanned_until: 0, scan_complete: false, frames: [] }
          runtime.dramas?.touch(target)
          let frames: ReviewFrame[] | undefined
          if (runtime.prep !== undefined) {
            const prepared = await preparedScan(runtime.prep, { target, info, metadata, policy }, signal)
            // A scan still preparing leaves the saved review in place, as a busy slot does.
            if (prepared.kind === 'preparing') return { ...await describe(base), notice: scanPreparingNotice(prepared.waitSeconds) }
            if (prepared.kind === 'frames') frames = prepared.frames
          }
          const ffmpeg = await ctx.subprocess.resolveExecutable(config.ffmpegPath, undefined, signal)
          // A replacement keeps the earlier review current until its frame map has been written.
          frames ??= await runtime.capacity(exec, signal, (media) => {
            if (replaced === undefined) saveReview(readReviews, session, base)
            return scanReviewFrames(ctx, source, metadata.duration_seconds, ffmpeg, config, policy, media,
              (end, partial) => {
                if (replaced === undefined) saveReview(readReviews, session, { ...base, scanned_until: end, frames: partial })
              })
          })
          if ((await ctx.fs.stat(target, signal))?.version !== info.version) throw Error('VIDEO_REVIEW_SOURCE_CHANGED: source changed while scanning')
          review = { ...base, scan_complete: true, scanned_until: metadata.duration_seconds, frames }
          cutDetection = sparseCuts(frames, metadata.duration_seconds, config.reviewSparseCutsPerMinute)
          if (replaced !== undefined && replaced.id !== review.id) {
            const map = relaidFrames(replaced, review, config.reviewFrameMapToleranceSeconds)
            const file = await ctx.fs.resolve(`.muse/video-observations/frame-maps/${review.id}.json`, { cwd: policy.workspaceRoot, signal })
            await ctx.fs.writeText(file, `${JSON.stringify({ path: review.path, episode: review.episode, ...map }, null, 2)}\n`,
              { kind: 'createIfAbsent' }, signal, policy)
            frameMap = frameMapSummary(map, file.displayPath)
          }
          signal.throwIfAborted()
          saveReview(readReviews, session, review)
        }
        if (review === undefined) throw Error('VIDEO_REVIEW_REQUIRED: 先使用scan扫描当前完整视频。')
        if (review.source_version !== info.version) throw Error('VIDEO_REVIEW_SOURCE_CHANGED: 视频版本已变，请重新scan。')
        if (args.timestamps_seconds !== undefined) {
          const current = review
          const requested = [...new Set(args.timestamps_seconds)].sort((left, right) => left - right)
          if (requested.some(time => time >= current.duration)) throw Error('VIDEO_REVIEW_TIMESTAMPS: 补看时间必须小于真实视频时长。')
          const additions = requested.filter(time => !current.frames.some(frame =>
            Math.abs(frame.time - time) <= 0.000001 || frame.decoded_time !== undefined && Math.abs(frame.decoded_time - time) <= 0.000001))
          if (review.frames.length + additions.length > config.reviewMaxFrames) throw Error('VIDEO_SCAN_LIMIT: 补看帧超过部署上限，未截断。')
          const count = review.frames.length
          review = { ...review, frames: [...review.frames, ...additions.map((time, index) => ({
            id: `F${String(count + index + 1).padStart(5, '0')}`, time, reasons: ['requested_time'], exposed: false,
          }))] }
          saveReview(readReviews, session, review)
        }
        if (args.method === 'timeline') {
          const link = await speechFor(review)
          const linked = link.transcript_reference === undefined ? review : { ...review, transcript_reference: link.transcript_reference }
          const selection = { windowSeconds: config.reviewTimelineWindowSeconds,
            ...args.timeline_start_seconds === undefined ? {} : { startSeconds: args.timeline_start_seconds },
            ...args.timeline_end_seconds === undefined ? {} : { endSeconds: args.timeline_end_seconds } }
          const result = boundedSpeech(link => ({ ...taskResult(linked, batchFrames),
            source_timeline: buildVideoSourceTimeline(linked, selection, link.speech, link.speech_unavailable) }), link)
          if ((await ctx.fs.stat(target, signal))?.version !== review.source_version) throw Error('VIDEO_REVIEW_SOURCE_CHANGED: 视频在读取时间线期间变化，请回读。')
          saveReview(readReviews, session, linked)
          return result
        }
        if (args.method === 'compare') {
          if (args.draft_path === undefined) throw Error('VIDEO_COMPARE_DRAFT: compare需要本集已保存的draft_path。')
          const draft = await ctx.fs.resolve(args.draft_path, { cwd: policy.workspaceRoot, signal })
          const before = await ctx.fs.stat(draft, signal)
          if (before?.type !== 'file' || before.size === undefined || before.size > config.reviewCompareMaxBytes) {
            throw Error('VIDEO_COMPARE_SIZE: 剧本须为配置reviewCompareMaxBytes以内的完整UTF-8文本；未返回部分核对材料。')
          }
          const bytes = await ctx.fs.readBytes(draft, signal, config.reviewCompareMaxBytes)
          const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
          const link = await speechFor(review)
          const linked = link.transcript_reference === undefined ? review : { ...review, transcript_reference: link.transcript_reference }
          const result = boundedSpeech(link => ({ ...taskResult(linked, batchFrames), comparison: compareReviewDraft(linked, {
            path: draft.displayPath, version: before.version, text,
          }, link.speech, link.speech_unavailable) }), link)
          if ((await ctx.fs.stat(draft, signal))?.version !== before.version
            || (await ctx.fs.stat(target, signal))?.version !== info.version) throw Error('VIDEO_COMPARE_CHANGED: 视频或剧本读取期间变化，请回读当前版本。')
          ctx.emit('fs/observed', draft, { kind: 'present', version: before.version }, exec)
          saveReview(readReviews, session, linked)
          return result
        }
        if (args.method === 'revisit') {
          const current = review
          if (!args.frame_ids?.length || args.frame_ids.length > batchFrames || new Set(args.frame_ids).size !== args.frame_ids.length) {
            throw Error(`VIDEO_REVISIT_INPUT: frame_ids须为1至${batchFrames}个不重复的帧。`)
          }
          const single = args.frame_ids.length === 1
          const selected = args.frame_ids.map((id) => {
            const frame = current.frames.find(frame => frame.id === id)
            // Pending non-grid frames qualify only singly, after a successful image request exposed them.
            if (frame === undefined || frame.observation === undefined && frame.grid === undefined
              && !(single && frame.exposed)) {
              throw Error(`VIDEO_REVISIT_FRAME: ${id}不符合本集重看条件：已记录或网格帧可多选；其余只接受已送达单帧。`)
            }
            return frame
          })
          await imageRoute(ctx, { ...exec, signal })
          const frames: (ReviewResult['frames'][number] & { revisited: true })[] = []
          for (const frame of selected) {
            const image = reviewImage(frame)
            if (image === undefined) throw Error(`VIDEO_REVISIT_IMAGE_MISSING: ${frame.id}无原图缓存引用，不重新抽帧。`)
            try { await ctx.attachments.readImage(image, signal) } catch (error) {
              signal.throwIfAborted()
              throw Error(`VIDEO_REVISIT_IMAGE_MISSING: ${frame.id}原图缓存不可读取，不重新抽帧。`
                + (error instanceof Error ? error.message : String(error)))
            }
            const { image: _image, decode: _decode, grid: _grid, ...data } = frame
            frames.push({ ...data, image, status: '重看原图', revisited: true })
          }
          const prepared = await prepareDescription(current, false, frames)
          bounded(prepared.result)
          if ((await ctx.fs.stat(target, signal))?.version !== info.version) throw Error('VIDEO_REVIEW_SOURCE_CHANGED: 视频在重看缓存期间变化，请重新scan。')
          return publishDescription(prepared)
        }
        if (args.method === 'events') {
          if (args.event_groups === undefined) throw Error('VIDEO_EVENT_INPUT: events需要event_groups完整表；空数组可清空。')
          const updated = { ...review, event_groups: bindReviewEvents(args.event_groups, review.frames) }
          const prepared = await prepareDescription(updated)
          if ((await ctx.fs.stat(target, signal))?.version !== info.version) throw Error('VIDEO_REVIEW_SOURCE_CHANGED: 视频在记录事件期间变化，请重新scan。')
          saveReview(readReviews, session, prepared.review)
          return publishDescription(prepared)
        }
        if (args.method === 'observe') {
          if (!args.observations?.length || args.observations.length > config.reviewBatchFrames) throw Error('observe需要本批逐图记录，不能批量确认全部图片。')
          const notes = new Map(args.observations.map(note => [note.frame_id, note]))
          if (notes.size !== args.observations.length) throw Error('Duplicate observation frame_id')
          for (const [id, note] of notes) {
            const frame = review.frames.find(frame => frame.id === id)
            if (!frame?.exposed) throw Error(`VIDEO_FRAME_NOT_VIEWED: ${id}尚未进入成功的图像模型请求。`)
            if (/^(已查看|看完了|同上|已记录|无变化|same|viewed)[。.!\s]*$/iu.test(note.visible)) throw Error('请记录具体画面内容，不能只确认已查看。')
          }
          review = { ...review, frames: review.frames.map((frame) => {
            const note = notes.get(frame.id)
            if (note === undefined) return frame
            const characterChecks = new Map(frame.observation?.character_checks?.map(check => [check.character, check]))
            for (const check of note.character_checks ?? []) characterChecks.set(check.character, check)
            return { ...frame, observation: {
              visible: note.visible, change: note.change, uncertainty: note.uncertainty,
              ...(characterChecks.size === 0 ? {} : { character_checks: [...characterChecks.values()] }),
            } }
          }) }
          const contextual = review.frames.filter(frame => notes.has(frame.id) && frame.observation !== undefined
            && hasReviewUncertainty(frame.observation.uncertainty)
            && !frame.reasons.includes('uncertainty_context'))
          const closing = review.frames.reduce((end, frame) => Math.max(end, frame.time), 0)
          const frames = [...review.frames]
          for (const frame of contextual) for (const offset of [-1, 1]) {
            const time = Math.max(0, Math.min(closing, frame.time + offset / config.reviewAnalysisFps))
            if (frames.some(existing => Math.abs(existing.time - time) < 0.001)) continue
            if (frames.length >= config.reviewMaxFrames) throw Error('VIDEO_SCAN_LIMIT: context observations exceed deployment budget')
            frames.push({ id: `F${String(frames.length + 1).padStart(5, '0')}`, time,
              reasons: ['uncertainty_context', `context_for:${frame.id}`], exposed: false })
          }
          review = { ...review, frames }
          saveReview(readReviews, session, review)
          if (readFrameImages !== undefined) {
            const reviewId = review.id, reviews = Object.values(reviewsOf(readReviews, session))
            const labels = new Set([...notes.keys()].map(id => `${reviewId}/${id}`))
            // A grid page leaves once none of its tiles awaits observation, including tiles recorded by earlier calls.
            offloadFrameImages(session, readFrameImages, (label, _occurrence, _occurrences, tiles) => labels.has(label)
              || tiles.length > 1 && !pendingFrame(reviews, label), removedNotice)
          }
          // With the option, recorded observations continue into the next batch below instead of costing a separate next step.
          if (!config.reviewObserveNextBatch || !review.scan_complete || review.frames.every(frame => frame.observation !== undefined)) {
            return describe(review)
          }
        }
        if (args.method === 'status') return describe(review)
        if (!review.scan_complete) throw Error('VIDEO_SCAN_INCOMPLETE: 请先完成scan。')
        await imageRoute(ctx, { ...exec, signal })
        const next = review.frames.filter(frame => frame.observation === undefined).slice(0, batchFrames)
        const updated = new Map<string, (typeof review.frames)[number]>()
        const shown: ReviewGridCell[] = []
        const ffmpeg = await ctx.subprocess.resolveExecutable(config.ffmpegPath, undefined, signal)
        // Prepared frame images answer frames without a saved image; only frames with neither run FFmpeg here.
        const prepKey = runtime.prep === undefined ? undefined
          : await runtime.prep.keyOf(target, info, review.duration, policy, signal)
        const stored = prepKey === undefined || runtime.prep === undefined ? new Map<string, ReviewFrameImage>()
          : await runtime.prep.frameImages(prepKey, next.filter(frame => reviewImage(frame) === undefined))
        let current = review
        const extract = async (media: AbortSignal): Promise<void> => {
          for (const frame of next) {
            const cached = reviewImage(frame)
            if (cached !== undefined) { updated.set(frame.id, frame); shown.push({ frame, image: cached }); continue }
            const output = stored.get(frame.id)
              ?? await extractReviewFrame(ctx, ffmpeg, source, frame, current.duration, config, policy, media)
            const time = output.decodedTime
            const image = await ctx.attachments.saveImage({ data: output.bytes, mediaType: config.frameFormat === 'png' ? 'image/png' : 'image/jpeg',
              name: `video-${current.id}-${frame.id}.${config.frameFormat}` })
            const extracted = { ...frame, image, decoded_time: time }
            updated.set(frame.id, extracted)
            shown.push({ frame: extracted, image })
            current = { ...current, frames: current.frames.map(existing => existing.id === frame.id ? extracted : existing) }
            saveReview(readReviews, session, current)
          }
        }
        // Only frames without a saved or prepared image run FFmpeg, so only they need a slot; an observe continuing into
        // the next batch takes one only when it is free now, since its observations are already saved.
        try {
          await (next.every(frame => reviewImage(frame) !== undefined || stored.has(frame.id)) ? extract(signal)
            : runtime.capacity(exec, signal, extract, args.method !== 'observe'))
        } catch (error) {
          // The observations of this call are saved; a busy pool only moves the next batch to a later next.
          if (args.method !== 'observe' || !(error instanceof HarnessError) || error.code !== 'VIDEO_INSPECT_BUSY') throw error
          return { ...await describe(current), notice: NEXT_BATCH_LATER }
        }
        review = current
        if ((await ctx.fs.stat(target, signal))?.version !== review.source_version) throw Error('VIDEO_REVIEW_SOURCE_CHANGED: source changed during extraction')
        const grids = args.contact_sheet === true ? await renderReviewGrids(ctx, config, review.id, shown, signal) : []
        const pages = new Map(grids.flatMap(grid => grid.frame_ids.map(id => [id, grid.image] as const)))
        review = { ...review, frames: review.frames.map((frame) => {
          const current = updated.get(frame.id) ?? frame, grid = pages.get(frame.id)
          return grid === undefined ? current : { ...current, grid }
        }) }
        saveReview(readReviews, session, review)
        if (prepKey !== undefined) await runtime.prep?.releaseFrames(prepKey, review.frames)
        const result = await describe(review, true)
        return { ...result, frames: result.frames.filter(frame => updated.has(frame.id)),
          ...grids.length > 0 ? { frame_grids: grids } : {}, ...cutDetection === undefined ? {} : { cut_detection: cutDetection },
          ...frameMap === undefined ? {} : { frame_map: frameMap } }
      })
      return JSON.stringify(result)
    },
  }))
}
