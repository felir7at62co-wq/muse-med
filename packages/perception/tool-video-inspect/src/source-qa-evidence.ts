/** Read-only binding of video observations and OCR to real current-Session tool evidence. */
import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { SessionId, type Session } from '@deepseek-ai/dsh-session'
import type { FsTarget } from '@deepseek-ai/dsh-fs'
import { hasReviewUncertainty, installReviewState, reviewEvidenceJson, reviewsOf, type ReviewFrame, type VideoReviewReader } from './review-state.ts'
import { installSourceQaState, sourceQaOwnsReview, sourceQaStateOf, type SourceQaStateReader } from './source-qa-state.ts'

/** Exact video and observation files already hashed by a Host consumer. */
export interface VideoObservationEvidenceBinding {
  /** Host-validated project for replaying an issuing Session's evidence after worker handoff. */
  readonly project?: string
  /** Current video, in the same Host filesystem. */
  readonly mediaPath: string
  /** SHA-256 independently checked by the caller against the current media bytes. */
  readonly mediaSha256: string
  /** Actual video_inspect observation_report path. */
  readonly inspectionPath: string
  /** Expected complete observation artifact SHA-256. */
  readonly inspectionSha256: string
  /** Owning current Session identity; another Session cannot lend approval. */
  readonly sessionId: string
  /** Current durable review identity. */
  readonly reviewId: string
}

/** Exact files already hashed by a formal source-adoption caller, including OCR. */
export interface VideoSourceQaEvidenceBinding extends VideoObservationEvidenceBinding {
  /** Complete actual video_ocr evidence file. */
  readonly ocrPath: string
  /** Expected complete OCR artifact SHA-256. */
  readonly ocrSha256: string
}

function hash(value: Uint8Array | string): string { return createHash('sha256').update(value).digest('hex') }

type ObservedFrame = ReviewFrame & { observation: NonNullable<ReviewFrame['observation']> }

function isObservedFrame(frame: ReviewFrame): frame is ObservedFrame {
  return frame.exposed && frame.image !== undefined && frame.observation !== undefined
}

/** Host verifier retaining the review and issuance projections for its owning scope.
 * @param session - Initiating Session, or undefined when no Session owns the call.
 * @param binding - Exact source and evidence artifacts.
 * @param signal - Cancels bounded evidence reads.
 * @returns A promise that resolves after current source evidence is verified.
 */
export type VideoSourceQaVerifier = (session: Session | undefined, binding: VideoSourceQaEvidenceBinding,
  signal: AbortSignal) => Promise<void>

/** Prepare private readers before publishing the source evidence consumer.
 * @param ctx - Owning plugin scope with the Session projection registry.
 * @returns A verifier retaining both projection handles for the scope lifetime.
 */
export async function createVideoSourceQaVerifier(ctx: Context): Promise<VideoSourceQaVerifier> {
  const readReviews = await installReviewState(ctx)
  const readSourceQa = await installSourceQaState(ctx)
  return (session, binding, signal) => verifyVideoEvidence(ctx, session, binding, signal, readReviews, readSourceQa, binding)
}

/** Host observation verifier retaining its owning scope's review and issuance readers.
 * @param session - Actual tool initiator, including a restored instance of the same Session.
 * @param binding - Exact media and report identities; the caller independently checks the media SHA-256.
 * @param signal - Cancels bounded reads without starting extraction, OCR or paid operations.
 * @returns Only after complete exposed observations, report bytes and successful tool issuance agree.
 */
export type VideoObservationVerifier = (session: Session | undefined, binding: VideoObservationEvidenceBinding,
  signal: AbortSignal) => Promise<void>

/** Prepare retained readers for complete current-Session observations without requiring OCR.
 * @param ctx - Owning plugin scope with filesystem, policy and Session projection services.
 * @returns A verifier retaining both projection handles for the scope lifetime.
 */
export async function createVideoObservationVerifier(ctx: Context): Promise<VideoObservationVerifier> {
  const readReviews = await installReviewState(ctx)
  const readSourceQa = await installSourceQaState(ctx)
  return (session, binding, signal) => verifyVideoEvidence(ctx, session, binding, signal, readReviews, readSourceQa)
}

/** Verify actual OCR issuance and the current complete durable review without acquiring new evidence.
 * @param ctx - Same-world filesystem, policy and projection services.
 * @param session - Actual tool initiator; restored copies of this same Session retain its durable evidence.
 * @param binding - Exact artifacts chosen by the caller, never an approval receipt supplied by a model.
 * @param signal - Cancels bounded reads; no OCR, frame extraction or paid operation is started.
 * @param readReviews - Owning scope's observation reader.
 * @param readSourceQa - Owning scope's issuance reader.
 * @param ocrBinding - Required OCR artifacts for strict source adoption; omitted for observation-only checks.
 * @returns Only after current source versions, artifact bytes and successful tool origins agree.
 * @throws Error for another Session, unbound old OCR, edited reports, incomplete or uncertain reviews.
 */
async function verifyVideoEvidence(ctx: Context, session: Session | undefined,
  binding: VideoObservationEvidenceBinding, signal: AbortSignal, readReviews: VideoReviewReader,
  readSourceQa: SourceQaStateReader,
  ocrBinding?: Pick<VideoSourceQaEvidenceBinding, 'ocrPath' | 'ocrSha256'>): Promise<void> {
  if (session === undefined) throw Error('SOURCE_QA_SESSION: 需要发起核验的会话。')
  signal.throwIfAborted()
  const policy = ctx.sandboxPolicy.resolve({ session })
  const source = await ctx.fs.resolve(binding.mediaPath, { cwd: policy.workspaceRoot, signal })
  const reviewTool = ctx.tools.get('video_source_review') === undefined ? 'video_inspect' : 'video_source_review'
  const sameTarget = async (file: string, target: FsTarget): Promise<boolean> => {
    try { return (await ctx.fs.resolve(file, { cwd: policy.workspaceRoot, signal })).targetKey === target.targetKey }
    catch { signal.throwIfAborted(); return false }
  }
  const readOwner = (owner: Session) => ({
    workspace: ctx.sandboxPolicy.resolve({ session: owner }).workspaceRoot,
    delegated: owner.header.origin === 'subagent',
    reviews: Object.values(reviewsOf(readReviews, owner)).filter(row => row.id === binding.reviewId)
      .map(row => ({ row, owned: sourceQaOwnsReview(readSourceQa, owner, row.id, row.path) })),
    issuance: sourceQaStateOf(readSourceQa, owner),
  })
  const capture = async () => {
    if (session.id === binding.sessionId) return readOwner(session)
    if (binding.project === undefined || session.header.origin === 'subagent') throw Error('SOURCE_QA_SESSION: 需要已核实的项目和原始审看会话。')
    const { workspaceRoot } = policy
    const project = await ctx.fs.resolve(binding.project, { cwd: workspaceRoot, signal })
    const containsProject = async (path: string) => ctx.fs.contains(await ctx.fs.resolve(path, { cwd: workspaceRoot, signal }), project)
    if (!await containsProject(workspaceRoot) || !ctx.fs.contains(project, source)) throw Error('SOURCE_QA_SESSION: 视频必须属于接手工作区和本项目。')
    const id = SessionId(binding.sessionId)
    const live = ctx.get('sessions')?.get(id)
    const saved = live === undefined ? await ctx.get('sessionQuery')?.inspectSession(id, readOwner, signal) : readOwner(live)
    if (saved === undefined || saved.delegated || !await containsProject(saved.workspace)) throw Error('SOURCE_QA_SESSION: 找不到同项目的原始审看会话。')
    return saved
  }
  const owner = await capture()
  let review: ReturnType<typeof reviewsOf>[string] | undefined
  for (const { row: candidate } of owner.reviews) {
    if (candidate.id === binding.reviewId && await sameTarget(candidate.path, source)) { review = candidate; break }
  }
  if (review === undefined || !review.scan_complete || review.frames.length === 0
    || review.scanned_until < review.duration || !review.frames.every(isObservedFrame)) {
    throw Error(`SOURCE_QA_REVIEW: 当前视频仍需${reviewTool}完整scan、next实际看图及observe；缺口可通过scan.timestamps_seconds免费补看。`)
  }
  if (!owner.reviews.some(entry => entry.row === review && entry.owned)) {
    throw Error('SOURCE_QA_SESSION: 源片审看来自继承会话，当前会话须重新扫描并实际审看。')
  }
  const captured = JSON.stringify(review)
  if ((await ctx.fs.stat(source, signal))?.version !== review.source_version) throw Error(ocrBinding === undefined
    ? 'SOURCE_QA_CHANGED: 视频版本变化，须重新审看。' : 'SOURCE_QA_CHANGED: 视频版本变化，须重新审看和OCR。')
  const read = async (file: string, expected: string) => {
    const target = await ctx.fs.resolve(file, { cwd: policy.workspaceRoot, signal })
    const before = await ctx.fs.stat(target, signal)
    if (before?.type !== 'file') throw Error('SOURCE_QA_ARTIFACT: 需要实际工具文件。')
    const bytes = await ctx.fs.readBytes(target, signal, 64 * 1024 * 1024)
    if (hash(bytes) !== expected || (await ctx.fs.stat(target, signal))?.version !== before.version) throw Error('SOURCE_QA_ARTIFACT: 证据文件已变化。')
    return { target, bytes }
  }
  const ocr = ocrBinding === undefined ? undefined : await read(ocrBinding.ocrPath, ocrBinding.ocrSha256)
  const inspection = await read(binding.inspectionPath, binding.inspectionSha256)
  if (new TextDecoder('utf-8', { fatal: true }).decode(inspection.bytes) !== reviewEvidenceJson(review)) throw Error('SOURCE_QA_REVIEW: 报告不是当前会话的准确完整观察记录。')
  const issuance = owner.issuance
  const pending = (names: readonly string[]) => [...Object.values(issuance.native), ...Object.values(issuance.nested)]
    .some(name => names.includes(name))
  const pendingMessage = ocrBinding === undefined
    ? 'SOURCE_QA_TOOL_PENDING: 实际工具结果尚在提交。结束当前run_code，在下一次独立调用继续；保留已有审看文件。'
    : 'SOURCE_QA_TOOL_PENDING: 实际工具结果尚在提交。结束当前run_code，在下一次独立调用继续render或stage_delivery；保留已有OCR和审看文件。'
  if (ocr !== undefined && ocrBinding !== undefined) {
    let ocrIssued = false
    for (const [file, issued] of Object.entries(issuance.ocr)) {
      if (issued.source_version === review.source_version && issued.sha256 === ocrBinding.ocrSha256
        && await sameTarget(file, ocr.target) && await sameTarget(issued.path, source)) { ocrIssued = true; break }
    }
    if (!ocrIssued) {
      if (pending(['video_ocr'])) throw Error(pendingMessage)
      throw Error('SOURCE_QA_OCR: 未找到当前会话成功且绑定完整摘要的video_ocr结果；旧记录须实际重扫。')
    }
  }
  let inspected = false
  for (const [file, issued] of Object.entries(issuance.reviews)) {
    if (issued.review_id === review.id && issued.source_version === review.source_version && issued.session_id === binding.sessionId
      && issued.sha256 === binding.inspectionSha256 && await sameTarget(file, inspection.target)
      && await sameTarget(issued.path, source)) { inspected = true; break }
  }
  if (!inspected) {
    if (pending(['video_inspect', 'video_source_review'])) throw Error(pendingMessage)
    throw Error(`SOURCE_QA_REVIEW: 报告路径不是当前会话成功${reviewTool}完整审看输出。`)
  }
  if ((await ctx.fs.stat(source, signal))?.version !== review.source_version
    || !(await capture()).reviews.some(entry => entry.owned && JSON.stringify(entry.row) === captured)) throw Error('SOURCE_QA_CHANGED: 核验期间源片或观察记录变化。')
  const unresolved = review.frames.filter(frame => hasReviewUncertainty(frame.observation.uncertainty))
  if (unresolved.length > 0) {
    const frameIds = unresolved.slice(0, 4).map(frame => frame.id)
    throw Error(`SOURCE_QA_REVIEW: review_id=${review.id} 已完成扫描，仍有 ${unresolved.length} 帧的观察待核实。`
      + `请在原审看会话中用 ${reviewTool} 对同一 review_id 按批次上限 revisit 缓存原图，从 frame_ids=${JSON.stringify(frameIds)} 开始，`
      + '再用 observe 更新实际观察。')
  }
  if (ocrBinding !== undefined) {
    for (const frame of review.frames) {
      const check = frame.observation.character_checks?.find(item => item.status !== 'match')
      if (check !== undefined) {
        const time = (frame.decoded_time ?? frame.time).toFixed(2)
        const reference = check.reference_asset_id === undefined ? '' : `参考资产 ID ${check.reference_asset_id}。`
        throw Error(`SOURCE_QA_CHARACTER_IDENTITY: ${review.episode} 源片 ${time} 秒，${check.character} ${check.status === 'mismatch' ? '与正式角色参考不一致' : '需要补看角色证据'}。${check.reason} 视频文件 ${basename(binding.mediaPath)}。${reference} 先复核该分包或复看对应帧，再用当前证据重新选源。`)
      }
    }
  }
}
