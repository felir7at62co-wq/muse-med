/** Complete-episode image observation with durable, source-specific progress. */
import { randomUUID, createHash } from 'node:crypto'
import { dirname, relative } from 'node:path'
import { z } from 'zod'
import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { isAgentLoopRequest, IMAGE_OFFLOAD_REQUIRED_CODE } from '@deepseek-ai/dsh-llm'
import { defineTool, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { probeVideo, runMedia } from './media.ts'
import { scanReviewFrames } from './review-scan.ts'
import { installFrameImageState, installRefusedFrameProjection, offloadFrameImages } from './frame-images.ts'
import { installReviewState, reviewsOf, saveReview, reviewImage, pendingReview, hasReviewUncertainty, reviewEvidenceJson,
  characterChecksSchema, contextRequestSchema, reviewFrameSchema, VideoReviewId, type VideoReview } from './review-state.ts'
import type { Config } from './index.ts'
import { compareReviewDraft } from './review-compare.ts'
import { bindReviewEvents, reviewEventCurrent, reviewEventEvidence, reviewEventNoteSchema } from './review-events.ts'
import { reviewSpeech, type ReviewSpeech, type ReviewSpeechLink, type ReviewSpeechUnavailable } from './review-speech.ts'
import { reviewBatchAfterOffload } from './review-batch.ts'
import { buildVideoSourceTimeline, type VideoSourceTimeline } from './review-timeline.ts'
import { installSourceQaState, sourceQaOwnsReview, sourceQaStateOf, type SourceQaStateReader } from './source-qa-state.ts'

const parameters = z.object({ method: z.enum(['scan', 'next', 'revisit', 'observe', 'events', 'status', 'metadata', 'timeline', 'compare', 'close', 'reopen']).default('scan'),
  file_path: z.string().min(1).optional(), review_id: z.string().min(1).optional(), fresh_scan: z.boolean().optional(),
  context_policy: z.literal('explicit').optional(),
  include_source_records: z.boolean().optional(),
  reason: z.string().trim().min(1).max(1000).optional(), episode: z.string().min(1).max(100).optional(),
  draft_path: z.string().min(1).optional(), transcript_path: z.string().min(1).optional(),
  event_groups: z.array(reviewEventNoteSchema).optional(),
  timeline_start_seconds: z.number().nonnegative().optional(), timeline_end_seconds: z.number().positive().optional(),
  frame_ids: z.array(z.string().min(1)).optional(),
  timestamps_seconds: z.array(z.number().nonnegative()).min(1).max(256).optional(),
  observations: z.array(z.object({ frame_id: z.string(), visible: z.string().trim().min(8).max(2000),
    change: z.string().trim().min(2).max(1000), uncertainty: z.string().trim().max(1000).default(''),
    context_request: contextRequestSchema.optional(),
    character_checks: characterChecksSchema.optional() })).optional() })

function refusedIntervals(frames: VideoReview['frames']) {
  const intervals: { request_seq: number; first_sample_seconds: number; last_sample_seconds: number; samples: number }[] = []
  let previous: (typeof intervals)[number] | undefined
  for (const frame of [...frames].sort((a, b) => a.time - b.time)) {
    const seq = frame.refused_request_seq
    if (seq === undefined || frame.observation !== undefined) { previous = undefined; continue }
    if (previous?.request_seq === seq) {
      previous.last_sample_seconds = frame.time
      previous.samples++
    } else {
      previous = { request_seq: seq, first_sample_seconds: frame.time, last_sample_seconds: frame.time, samples: 1 }
      intervals.push(previous)
    }
  }
  return intervals
}

function taskResult(review: VideoReview, limit: number, batch = false) {
  const pending = review.frames.filter(frame => frame.observation === undefined)
  const refused = pending.filter(frame => frame.refused_request_seq !== undefined)
  const intervals = refused.length ? refusedIntervals(review.frames) : []
  const selected = (pending.length ? pending : review.frames)
    .filter(frame => !batch || frame.image !== undefined && frame.refused_request_seq === undefined).slice(0, limit)
  return { review_id: review.id, episode: review.episode, path: review.path, source_version: review.source_version,
    ...review.context_policy === undefined ? {} : { context_policy: review.context_policy,
      unresolved_observations: review.frames.filter(frame => frame.observation !== undefined
        && hasReviewUncertainty(frame.observation.uncertainty)).length },
    follow_up: review.follow_up ?? { status: 'active' as const },
    scan_complete: review.scan_complete, scanned_until: review.scanned_until, duration: review.duration,
    total: review.frames.length, recorded: review.frames.length - pending.length, pending: pending.length,
    complete: pendingReview(review) === 0,
    ...refused.length ? { refused_sample_count: refused.length, refused_interval_count: intervals.length,
      refused_intervals: intervals.slice(0, 100), refused_samples: refused.slice(0, 100).map(frame => ({
        frame_id: frame.id, time_seconds: frame.time, request_seq: frame.refused_request_seq,
      })) } : {},
    event_groups: (review.event_groups ?? []).map(event => ({ ...event, evidence_current: reviewEventCurrent(event, review.frames),
      evidence_source: 'model_authored_observations', evidence: reviewEventEvidence(event, review.frames) })),
    ...review.transcript_reference === undefined ? {} : { transcript_reference: review.transcript_reference },
    frames_not_shown: review.frames.length - selected.length,
    frames: selected.map((frame) => {
      const { image, decode: _decode, ...data } = frame
      return { ...data, ...batch && image !== undefined ? { image } : {},
        status: frame.observation !== undefined ? '已记录' : frame.refused_request_seq !== undefined ? '请求批次被拒，待人工核对' : frame.exposed ? '待记录' : '待查看' }
    }),
    next: review.follow_up?.status === 'closed' ? 'closed' : !review.scan_complete ? 'scan' : pending.length > refused.length ? 'next' : refused.length ? 'human_review' : 'complete',
    notice: review.follow_up?.status === 'closed' ? '已结束本视频的后续跟进；原扫描、观察和证据缺口保留，不自动继续。'
      : '逐张记录画面中可见的人物、位置、动作、神态或道具，以及相对前后画面的变化；不清楚的内容写入uncertainty并定点补看。'
      + '图片进入模型请求不代表语义判断正确。待查看或未记录帧是当前视频的证据缺口，不代表已完成；不拦截Word导出或present。'
      + 'frames仅列本批；其余仍保留在完整清单，不能据此声称全片已看完。'
      + '画面变化候选不是人物身份或动作结论；独立画面交代、人物进出、位置变化、道具操作和无对白反应按实际先后写入▲，括注只交代这句台词的表演，不重复同一动作或按帧数凑行。'
      + '可用events将连续帧归为动作事件；transcript_path保留原ASR分段并列出连续发言候选。'
      + '正文保存后可用compare和draft_path核对动作、对白和承接；可选提示，不新增交付条件。'
      + (review.context_policy === 'explicit'
        ? '本轮为显式补帧：未申请邻帧不自动补帧，疑点照实保留，可继续next。仅当相邻画面能核实具体视觉疑点时填写context_request:{needed:true,reason:具体核对问题}；'
          + '声音来源、无法核实的镜头参数等限制写在visible/change；如已记录为uncertainty，不会因不补帧而自动解决，正式选源仍需核实。'
        : ''),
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
  frames: z.array(reviewFrameSchema.extend({ status: z.string(), revisited: z.boolean().optional() })) }).loose()

/** Model-facing note on frame images that later requests omit once seen. */
const FRAME_IMAGE_NOTE = '历史帧图的移除说明只记录此前展示，不代表本次图片缺失，也不否定原观察。'
  + '请按本次附带图片记录observe；需要再看已记录帧用revisit，待查看帧用next。'

/**
 * Model-visible `image/offload` notice for frame images removed after the model saw them.
 * @param toolName - Registered complete-review tool name.
 * @returns Text sent after each removed frame image's identity.
 */
function frameRemovedNotice(toolName: string): string {
  return `该帧图已在之前的步骤中展示给你，为控制请求大小已从之后的请求中移除。你当时记录的observe仍有效；需要再看时，已记录帧用${toolName}的revisit，未记录帧用next。`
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
  const value = resultSchema.parse(JSON.parse(serialized))
  const text = { ...value, frames: value.frames.map(({ image: _image, ...frame }) => frame) }
  const result: ContentBlock[] = [{ type: 'text', text: JSON.stringify(text) }]
  for (const frame of value.frames) {
    const image = reviewImage(frame)
    if (image !== undefined && (frame.observation === undefined || frame.revisited === true)) {
      result.push({ type: 'text', text:  `VIDEO_FRAME ${value.review_id}/${frame.id} ${value.episode} ${frame.time}s附近：`
        + (frame.revisited === true ? '重看缓存原图；原观察保留，供核对。' : '待逐图观察记录。') },
      { type: 'image', attachment: image })
    }
  }
  if (note !== undefined) {
    const attached = result.filter(block => block.type === 'image').length
    result.push({ type: 'text', text: '帧图说明：' + (attached > 0
      ? `本次工具结果附带${attached}张图片，位于各VIDEO_FRAME标记后。${note}`
      : '本次工具结果仅返回文字，没有新图片；status等进度查询不会重新附图，不能据此判断此前图片是否送达。'
        + '待记录帧仍可见时按图observe；需要图片时，已记录帧用revisit，待查看帧用next。') })
  }
  return result
}

/**
 * Register the Muse whole-episode video tool and actual image admission.
 * @param ctx - Agent-scoped tools and Host observation services.
 * @param config - Validated product settings; model arguments cannot reduce coverage.
 * @param run - Existing lifecycle owner that bounds media work and waits for shutdown.
 * @param imageRoute - Requires the current Session's image-capable route.
 * @param toolName - Complete-review registration name; a companion preserves legacy sampling and its guards.
 */
export async function applyCompleteReview(ctx: Context, config: Config,
  run: <T>(exec: ToolExecution, operation: (signal: AbortSignal) => Promise<T>) => Promise<T>,
  imageRoute: (ctx: Context, exec: ToolExecution) => Promise<void>,
  toolName: 'video_inspect' | 'video_source_review' = 'video_inspect'): Promise<void> {
  const llm = ctx.get('llm')
  if (ctx.get('sessionProjections') === undefined || llm === undefined) {
    throw Error('Complete video observation requires sessionProjections and llm')
  }
  const readReviews = await installReviewState(ctx)
  installRefusedFrameProjection(ctx)
  const frameHistory = await installFrameImageState(ctx)
  const readFrameImages = config.offloadObservedFrames ? frameHistory : undefined
  const readSourceQa = await installSourceQaState(ctx)
  const sessions = new Map<SessionId, Session>()
  const batchLimits = new Map<SessionId, number>()
  const withheldRequests = new WeakMap<Session, string>()
  const removedNotice = frameRemovedNotice(toolName)
  let active = true
  ctx.on('session/event', (session) => { sessions.set(session.id, session) })
  ctx.on('session/disposed', (session) => { sessions.delete(session.id); batchLimits.delete(session.id) })
  ctx.effect(() => () => { active = false; sessions.clear(); batchLimits.clear() })
  ctx.on('agent/request-error', async ({ agent, provider, failure, signal }, next) => {
    if (failure.code !== 'CONTENT_FILTER' || signal.aborted || withheldRequests.get(agent.session) !== provider) return next()
    withheldRequests.delete(agent.session)
    return { kind: 'retry' }
  })

  ctx.on('llm/stream', async function* (options, next) {
    const session = options.sessionId === undefined ? undefined : sessions.get(options.sessionId)
    let admitsFrameImages = false
    if (session !== undefined && isAgentLoopRequest(options)) {
      withheldRequests.delete(session)
      const model = await llm.resolveModelInfo(options.provider, options.model, options.signal)
      admitsFrameImages = model.inputModalities?.includes('image') === true
    }
    const delivered = new Map<string, string>()
    const requestStart: number = session?.seq ?? 0
    const retained: { label: string | undefined; attachment: string }[] = []
    for (const message of options.messages) {
      let label: string | undefined
      for (const block of message.content) {
        if (block.type === 'text') {
          const marker = /^VIDEO_FRAME (\S+) /.exec(block.text)
          if (marker !== null) label = marker[1]
        }
        if (block.type === 'image' && block.offloaded !== true) {
          if (message.role === 'user' || message.role === 'tool') retained.push({ label, attachment: block.attachment.attachmentId })
          if (label !== undefined) delivered.set(label, block.attachment.attachmentId)
        }
      }
    }
    const admitted = session === undefined || !admitsFrameImages ? []
      : Object.values(reviewsOf(readReviews, session)).flatMap(review => review.frames
        .filter(frame => !frame.exposed && frame.refused_request_seq === undefined && frame.image !== undefined
          && delivered.get(`${review.id}/${frame.id}`) === frame.image.attachmentId)
        .map(frame => ({ path: review.path, review: review.id, frame: frame.id, image: frame.image?.attachmentId })))
    const retainedPending = retained.map(image => admitted.some(frame => `${frame.review}/${frame.frame}` === image.label
      && frame.image === image.attachment) ? image.label : undefined)
    const recordRefusal = () => {
      if (!active || !session || options.signal?.aborted || !admitsFrameImages) return
      const refused = new Set<string>()
      const sourceImages = new Map<string, string>()
      for (const review of Object.values(reviewsOf(readReviews, session))) {
        const frames = review.frames.map((frame) => {
          const label = `${review.id}/${frame.id}`
          if (frame.image === undefined || delivered.get(label) !== frame.image.attachmentId) return frame
          sourceImages.set(label, frame.image.attachmentId)
          if (frame.observation !== undefined || frame.refused_request_seq !== undefined) return frame
          refused.add(label)
          return { ...frame, refused_request_seq: requestStart }
        })
        if (frames.some((frame, index) => frame !== review.frames[index])) saveReview(readReviews, session, { ...review, frames })
      }
      if (refused.size && retained.every(image => image.label !== undefined && sourceImages.get(image.label) === image.attachment)) {
        const withheld = offloadFrameImages(session, frameHistory, label => sourceImages.has(label),
          '此批次被内容审核拒绝；保留已有记录，未审样本留待人工核对。调用 next 继续其他样本。', 'video-review/refused-images')
        if (withheld >= retained.length) withheldRequests.set(session, options.provider)
      }
    }
    let successful = false
    // The LLM service normalizes both thrown adapter failures and provider finish errors here.
    for await (const chunk of next()) {
      if (chunk.type === 'finish') {
        if (chunk.reason.kind === 'error' && chunk.reason.failure.code === 'CONTENT_FILTER') recordRefusal()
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
    ? 'VIDEO_REVIEW_REQUIRED: 本任务请使用 video_inspect；工具自动扫描整集，不能用概览取样替代逐图查看。' : undefined)

  ctx.tools.register(defineTool({ name: toolName,
    description: '查看视频并完成逐集画面观察。scan自动扫描整集的切镜和镜头内显著画面变化，不能选择帧数或跳过区间；默认scan。'
      + 'next逐批返回全部关键帧的真实图片；observe按frame_id逐张记录具体画面、变化和疑点。status读取全部进度与记录。'
      + '完成当前用途后可自主close结束后续跟进，不改真实完成度；reopen校验原视频版本后恢复跟进。review_id可选择已保存记录，status和close无需读取原视频。'
      + 'events可把已记录帧归为动作事件；transcript_path读取已保存ASR并保留原段，列出连续发言候选。'
      + 'timeline按实际时间并列记录、事件笔记和ASR；时间窗不是换场或动作分界，不自动编造动作。'
      + 'compare配合draft_path只读对照事件、对白时间与实际正文，不自动判定覆盖或拦截交付。'
      + '待查看或未记录帧保留为当前视频的证据缺口，不拦截Word导出或present。不把声学编号当角色身份，不凭单帧编造动作。'
      + (config.offloadObservedFrames ? '图片结果注明本次附图数量；status只查进度，不重新附图。历史的“已在之前的步骤中展示给你”说明不代表图片缺失；待记录帧保留到observe，重看已记录帧用revisit。' : '')
      + (config.reviewObserveNextBatch ? 'observe记录后若仍有待看帧，结果直接附带下一批图片，不必再调用next。' : ''),
    parameters: { file_path: { type: 'string', description: '当前集实际完整视频路径；与review_id至少提供一项，同时提供时须指向同一记录。' },
      review_id: { type: 'string', description: '本会话已保存的review_id；不按集号或其他来源回退。status和close可仅凭此ID操作保存状态。' },
      include_source_records: { type: 'boolean', description: '与status和review_id合用。返回该源片版本在本会话已签发的OCR候选与当前审看报告引用，用于整理选源记录。候选仍须核对覆盖和文字，引用本身不表示通过。' },
      reason: { type: 'string', description: 'close或reopen的可选原因；不改变未查看、未记录帧。' },
      episode: { type: 'string', description: '首次scan时标记集号；省略则使用实际视频路径。' },
      fresh_scan: { type: 'boolean', description: '仅在scan时使用；显式新建审看并重新扫描，旧观察留在会话历史中，新帧须重新查看和记录。' },
      context_policy: { type: 'string', enum: ['explicit'], description: '新建或fresh_scan时可选explicit：保存疑点并继续观察，仅context_request明确需要时补邻帧。省略保留原自动补帧行为；已有记录保持原模式。' },
      method: { type: 'string', enum: ['scan', 'next', 'revisit', 'observe', 'events', 'status', 'metadata', 'timeline', 'compare', 'close', 'reopen'], description: '默认scan；next查看下一批，revisit重显已记录原图，observe逐图记录，events保存动作事件表；status读取进度，timeline并列时间线，compare对照当前稿，metadata只读元数据。close结束当前来源后续跟进，不补记图片；reopen校验来源后恢复，不重新扫描。' },
      timeline_start_seconds: { type: 'number', description: 'timeline可选的来源开始秒数；仅选择核对材料，不改变全片扫描和观察进度。' },
      timeline_end_seconds: { type: 'number', description: 'timeline可选的来源结束秒数；局部材料不代表整集已核对。省略则到本集结尾。' },
      frame_ids: { type: 'array', items: { type: 'string' }, description: 'revisit需要重看的已记录frame_id，数量不超过当前批上限；返回缓存原图及原观察，不重新抽帧、不重置记录。' },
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
          uncertainty: { type: 'string', description: '具体未决疑点；没有时可省略。默认安排前后补帧；explicit模式仅context_request明确需要时补帧，不补帧不代表疑点解决。' },
          context_request: { type: 'object', description: '本帧是否需要相邻画面及原因；不补帧不代表疑点已解决。explicit模式下省略只保存疑点，不自动补帧。', additionalProperties: false,
            properties: { needed: { type: 'boolean', required: true }, reason: { type: 'string', required: true } } },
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
      if (args.context_policy !== undefined && args.method !== 'scan') throw Error('VIDEO_REVIEW_CONTEXT_POLICY: 补帧模式仅在新建scan时选择。')
      if (args.timestamps_seconds !== undefined && args.method !== 'scan') throw Error('VIDEO_REVIEW_TIMESTAMPS: 补看时间仅用于scan。')
      if (args.include_source_records === true && (args.method !== 'status' || args.review_id === undefined)) {
        throw Error('VIDEO_SOURCE_RECORDS: 请与status和review_id合用。')
      }
      if (exec.agent === undefined) throw Error('Video observation requires an initiating Session')
      const session = exec.agent.session
      const batchFrames = batchLimits.get(session.id) ?? config.reviewBatchFrames
      sessions.set(session.id, session)
      const result = await run(exec, async (signal): Promise<ReviewResult> => {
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
        const indexed = (result: ReviewResult, review: VideoReview, link: ReviewSpeechLink): ReviewResult => {
          if (!review.id) return result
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
        if (args.context_policy !== undefined && review !== undefined && review.source_version === info.version
          && args.fresh_scan !== true && review.context_policy !== args.context_policy) {
          throw Error('VIDEO_REVIEW_CONTEXT_POLICY: 已有审看保留原补帧模式；新模式请使用fresh_scan。')
        }
        if (args.method === 'metadata' || args.method === 'scan' && (args.fresh_scan === true || review === undefined || review.source_version !== info.version || !review.scan_complete)) {
          const metadata = await probeVideo(ctx, config.ffprobePath, source, policy, signal,
            { timeoutMs: config.commandTimeoutMs, graceMs: config.graceMs }, 'video')
          if (metadata.duration_seconds > config.maxDurationSeconds || metadata.width * metadata.height > config.maxSourcePixels) throw Error('Video exceeds deployment duration or pixel limits')
          if (args.timestamps_seconds?.some(time => time >= metadata.duration_seconds)) throw Error('VIDEO_REVIEW_TIMESTAMPS: 补看时间必须小于真实视频时长。')
          if (args.method === 'metadata') return describe({ id: VideoReviewId(''), path, episode: args.episode ?? path, source_version: info.version,
            duration: metadata.duration_seconds, scanned_until: 0, scan_complete: false, frames: [] })
          await imageRoute(ctx, { ...exec, signal })
          const contextPolicy = args.context_policy
            ?? (args.fresh_scan !== true && review?.source_version === info.version ? review.context_policy : undefined)
          review = { id: VideoReviewId(randomUUID()), path, episode: args.episode ?? path, source_version: info.version,
            duration: metadata.duration_seconds, scanned_until: 0, scan_complete: false, frames: [],
            ...contextPolicy === undefined ? {} : { context_policy: contextPolicy } }
          saveReview(readReviews, session, review)
          const base = review
          const ffmpeg = await ctx.subprocess.resolveExecutable(config.ffmpegPath, undefined, signal)
          const frames = await scanReviewFrames(ctx, source, metadata.duration_seconds, ffmpeg, config, policy, signal,
            (end, frames) => { saveReview(readReviews, session, { ...base, scanned_until: end, frames }) })
          if ((await ctx.fs.stat(target, signal))?.version !== info.version) throw Error('VIDEO_REVIEW_SOURCE_CHANGED: source changed while scanning')
          review = { ...base, scan_complete: true, scanned_until: metadata.duration_seconds, frames }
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
            throw Error(`VIDEO_REVISIT_INPUT: frame_ids须为1至${batchFrames}个不重复的已记录帧。`)
          }
          const selected = args.frame_ids.map((id) => {
            const frame = current.frames.find(frame => frame.id === id)
            if (frame?.observation === undefined) throw Error(`VIDEO_REVISIT_FRAME: ${id}不是本集已记录帧；未记录画面请使用next。`)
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
            const { image: _image, decode: _decode, ...data } = frame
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
            if (!frame?.exposed || frame.refused_request_seq !== undefined) throw Error(`VIDEO_FRAME_NOT_VIEWED: ${id}尚未进入成功的图像模型请求。`)
            if (/^(已查看|看完了|同上|已记录|无变化|same|viewed)[。.!\s]*$/iu.test(note.visible)) throw Error('请记录具体画面内容，不能只确认已查看。')
          }
          review = { ...review, frames: review.frames.map((frame) => {
            const note = notes.get(frame.id)
            if (note === undefined) return frame
            const characterChecks = new Map(frame.observation?.character_checks?.map(check => [check.character, check]))
            for (const check of note.character_checks ?? []) characterChecks.set(check.character, check)
            return { ...frame, observation: {
              visible: note.visible, change: note.change, uncertainty: note.uncertainty,
              ...note.context_request === undefined ? {} : { context_request: note.context_request },
              ...(characterChecks.size === 0 ? {} : { character_checks: [...characterChecks.values()] }),
            } }
          }) }
          const automaticContext = review.context_policy !== 'explicit'
          const contextual = review.frames.filter(frame => notes.has(frame.id) && frame.observation !== undefined
            && hasReviewUncertainty(frame.observation.uncertainty)
            && (frame.observation.context_request?.needed ?? automaticContext)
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
            const reviewId = review.id
            const labels = new Set([...notes.keys()].map(id => `${reviewId}/${id}`))
            offloadFrameImages(session, readFrameImages, label => labels.has(label), removedNotice)
          }
          // With the option, recorded observations continue into the next batch below instead of costing a separate next step.
          if (!config.reviewObserveNextBatch || !review.scan_complete || review.frames.every(frame => frame.observation !== undefined)) {
            return describe(review)
          }
        }
        if (args.method === 'status') return describe(review)
        if (!review.scan_complete) throw Error('VIDEO_SCAN_INCOMPLETE: 请先完成scan。')
        await imageRoute(ctx, { ...exec, signal })
        const next = review.frames.filter(frame => frame.observation === undefined && frame.refused_request_seq === undefined)
          .slice(0, batchFrames)
        const updated = new Map<string, (typeof review.frames)[number]>()
        const ffmpeg = await ctx.subprocess.resolveExecutable(config.ffmpegPath, undefined, signal)
        for (const frame of next) {
          if (frame.image !== undefined) { updated.set(frame.id, frame); continue }
          const output = await runMedia(ctx, [ffmpeg, '-nostdin', '-hide_banner', '-v', 'info', '-protocol_whitelist', 'file,pipe',
            '-ss', String(frame.decode?.start_seconds ?? frame.time), '-copyts', '-i', source, '-map', '0:v:0', '-an', '-sn', '-dn', '-frames:v', '1',
            '-vf', `${frame.decode === undefined ? '' : `select='eq(n,${frame.decode.frame_index})',`}scale=w='min(${config.frameMaxDimension},iw)':h='min(${config.frameMaxDimension},ih)':force_original_aspect_ratio=decrease,showinfo`,
            '-c:v', config.frameFormat === 'png' ? 'png' : 'mjpeg',
            ...config.frameFormat === 'jpeg' ? ['-q:v', String(config.frameJpegQuality)] : [],
            '-f', 'image2pipe', 'pipe:1'], policy, signal,
          { timeoutMs: config.commandTimeoutMs, maxBytes: config.maxFrameBytes, graceMs: config.graceMs })
          const timestamp = /\bpts_time:([\d.e+-]+)/.exec(output.diagnostic)
          const time = timestamp === null ? NaN : Number(timestamp[1])
          if (!Number.isFinite(time) || time < 0 || time >= review.duration || !output.bytes.length) throw Error('Frame extraction did not return a source timestamp and image')
          const image = await ctx.attachments.saveImage({ data: output.bytes, mediaType: config.frameFormat === 'png' ? 'image/png' : 'image/jpeg',
            name: `video-${review.id}-${frame.id}.${config.frameFormat}` })
          const extracted = { ...frame, image, decoded_time: time }
          updated.set(frame.id, extracted)
          review = { ...review, frames: review.frames.map(existing => existing.id === frame.id ? extracted : existing) }
          saveReview(readReviews, session, review)
        }
        if ((await ctx.fs.stat(target, signal))?.version !== review.source_version) throw Error('VIDEO_REVIEW_SOURCE_CHANGED: source changed during extraction')
        review = { ...review, frames: review.frames.map(frame => updated.get(frame.id) ?? frame) }
        saveReview(readReviews, session, review)
        const result = await describe(review, true)
        return { ...result, frames: result.frames.filter(frame => updated.has(frame.id)) }
      })
      return JSON.stringify(result)
    },
  }))
}
