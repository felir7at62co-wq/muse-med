/** Check current episode artifacts before declaring or sending a short-drama candidate. */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-tool-present'
import type { SerialDeliveryEvidence } from '@deepseek-ai/dsh-tool-jubian'
import type {} from '@deepseek-ai/dsh-session-coordinator'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-tools'
import { createContentReviewVerifier, ENDING_AUDIO_ASSET, ENDING_EFFECT_ASSET, findShortDramaProject, parseSrtDocument,
  deliveryPictureClockSchema, formatSrtDocument, normalizeSubtitleDisplay, renderedDraftMixSchema,
  isTaskUnattended, LISTENING_PENDING, parseSubtitleVisual, parseTimelineDelivery, resolveDeliveryPolicy, selectedFaceMatches,
  unattendedReviewMode, verifyDraftSubtitleFont, verifyEpisodeContentReview,
  type ContentReviewVerifier } from '@deepseek-ai/dsh-tool-episode-render/delivery'
import type {} from '@deepseek-ai/dsh-agent'
import { z } from 'zod'
import { missingEpisodeDeliveries, pathKey } from './rejected-episode-presentations.ts'
import { shortDramaDraftRequirement } from './short-drama-completion.ts'
import { HarnessError } from '@deepseek-ai/dsh-llm'

const hash = z.string().regex(/^[a-f0-9]{64}$/u)
const absolute = z.string().refine(isAbsolute)
const candidate = z.object({ version: z.literal(1), status: z.literal('candidate'), episode: z.string().regex(/^\d{2,}$/u),
  video: absolute, draft: absolute, sha256: hash, working_output: absolute,
  render_source_sha256: hash, draft_source_sha256: hash,
  speech_evidence_sha256: z.unknown().optional(), speech_pending: z.unknown().optional(),
  draft_font: z.object({ snapshot_path: absolute, snapshot_sha256: hash }).optional(),
  content_review: z.object({ path: absolute, sha256: hash,
    files: z.array(z.object({ path: absolute, sha256: hash })).min(1),
    pending: z.array(z.string().min(1)).min(1).optional() }) })
const fileDigest = z.object({ path: absolute, sha256: hash.nullable() })
const videoDigest = z.object({ shot: z.number().int().positive(), sha256: hash })
const preparedTimeline = z.object({ delivery: z.looseObject({
  width: z.number().int().positive(), height: z.number().int().positive(), fps: z.number().positive(),
}), clips: z.array(z.object({ shot: z.number().int().positive(),
  start_us: z.number().int().nonnegative(), duration_us: z.number().int().positive() })).min(1) })
const PRODUCT_VISUAL = { schema_version: 1, reference_width: 480, reference_height: 854, font_size_px: 46,
  outline_px: 1.25, center_y_ratio: 0.736747073, max_width_ratio: 0.9 } as const
const DEFAULT_SUBTITLE_FONT = 'Zhuque Fangsong (technical preview)'
const DISPLAY_CHECKS = ['subtitle_display_text', 'subtitle_display_width', 'subtitle_display_font']
const visualVerification = z.object({ version: z.literal(1), subtitle_sha256: hash,
  report_path: absolute, report_sha256: hash, requested_font: z.string(),
  delivery: z.object({ width: z.number().int().positive(), height: z.number().int().positive(), fps: z.number().positive() }).optional(),
  visual: z.unknown().optional(),
  checks: z.array(z.object({ id: z.string(), ok: z.boolean() })) })
const renderRecord = z.object({ version: z.literal(1), episode: z.string(),
  output: z.object({ path: absolute, sha256: hash, duration_seconds: z.number().positive() }),
  delivery_inputs: z.object({ timeline_sha256: hash, subtitle_sha256: hash, master_audio_sha256: hash,
    picture_clock: z.unknown().optional(),
    subtitle_display: z.unknown().optional(),
    source_qa_sha256: hash.optional(), subtitle_visual_verification: visualVerification.optional(),
    videos: z.array(videoDigest).min(1) }),
  input_files: z.array(fileDigest).min(1), inputs: z.array(hash).min(1),
})
const draftRecord = z.object({ version: z.literal(1), episode: z.string(),
  timeline_sha256: hash, subtitle_sha256: hash, master_audio_sha256: hash.optional(),
  audio_mode: z.enum(['embedded', 'independent']), videos: z.array(videoDigest).min(1),
  files: z.array(z.object({ path: z.string(), sha256: hash })).min(2),
  materials: z.array(z.object({ path: absolute, sha256: hash })).min(1),
})
const VIDEO = new Set(['.mp4', '.mov', '.mkv', '.webm', '.m4v'])
const FORMAL = new Set(['exports', 'export', 'final', '01_可交付视频', '00-交付上传'])
const RECEIPT = '成片与草稿回执.json'

/** Upload-copy failures retain a stable tool-result classification. */
class ShortDramaUploadError extends HarnessError {
  // oxlint-disable-next-line no-useless-constructor -- restrict callers to upload failure codes
  constructor(message: string, code: 'SHORT_DRAMA_UPLOAD_UNSTAGED' | 'SHORT_DRAMA_UPLOAD_CHANGED' | 'SHORT_DRAMA_UPLOAD_SCOPE') {
    super(message, code)
  }
}

function inside(root: string, file: string): boolean {
  const part = relative(root, file)
  return part !== '..' && !part.startsWith(`..${sep}`) && !isAbsolute(part)
}

const samePath = (left: string, right: string) => pathKey(left) === pathKey(right)

async function optionalFile(path: string): Promise<boolean> {
  try { return (await lstat(path)).isFile() }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
    throw error
  }
}

async function absent(path: string): Promise<boolean> {
  try { await lstat(path); return false }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return true
    throw error
  }
}

async function digest(path: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  const info = await lstat(path)
  if (!info.isFile() || info.isSymbolicLink()) throw Error(`short_drama_delivery_changed: 需要本地普通文件：${path}`)
  const value = createHash('sha256')
  for await (const chunk of createReadStream(path, { signal })) {
    if (typeof chunk !== 'string' && !Buffer.isBuffer(chunk)) throw Error('short_drama_delivery_changed: 文件读取返回未知字节类型。')
    value.update(chunk)
  }
  signal.throwIfAborted()
  return value.digest('hex')
}

async function boundJson(path: string, expected: string, signal: AbortSignal): Promise<unknown> {
  if (await digest(path, signal) !== expected) throw Error(`short_drama_delivery_changed: 交付证据已变化：${path}`)
  const bytes = await readFile(path)
  if (createHash('sha256').update(bytes).digest('hex') !== expected) throw Error('short_drama_delivery_changed: 读取期间交付证据已变化。')
  return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, ''))
}

async function shippedCandidateEnding(path: string, sha256: string, signal: AbortSignal) {
  const asset = [ENDING_AUDIO_ASSET, ENDING_EFFECT_ASSET].find(item => item.sha256 === sha256)
  if (!asset) return false
  const manifest = fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-drama-skills/package.json'))
  const bundled = resolve(dirname(manifest), 'skills', asset.file)
  const packagePath = ['', '@deepseek-ai', 'dsh-drama-skills', 'skills', ...asset.file.split('/')].join(sep)
  if (!samePath(path, bundled) && !resolve(path).endsWith(packagePath)) return false
  return await digest(bundled, signal) === asset.sha256
}

async function checkProductEvidence(project: string, source: z.infer<typeof renderRecord>, signal: AbortSignal,
  workingPair?: { matchesPath: typeof samePath; readBound: typeof boundJson }) {
  const render = source.delivery_inputs, visual = render.subtitle_visual_verification
  const matchesPath = workingPair?.matchesPath ?? samePath
  const readBound = workingPair?.readBound ?? boundJson
  if (render.source_qa_sha256 === undefined ? !workingPair : !source.inputs.includes(render.source_qa_sha256)) {
    throw Error('short_drama_delivery_evidence: 正式短剧缺少当前选源检查证据。请按当前 Muse 配置重新 prepare、render 和 stage_delivery；旧候选或关闭项目检查不能代替。')
  }
  const timelineFile = source.input_files.find(file => file.sha256 === render.timeline_sha256
    && extname(file.path).toLowerCase() === '.json')
  if (timelineFile === undefined) throw Error('short_drama_delivery_evidence: 缺少已绑定的实际时间线，请重新 prepare 和渲染归档。')
  const timeline = preparedTimeline.parse(await readBound(timelineFile.path, render.timeline_sha256, signal))
  if (render.videos.map(video => video.shot).join(',') !== timeline.clips.map(clip => clip.shot).join(',')) {
    throw Error('short_drama_delivery_evidence: 渲染选源与已绑定时间线的镜头数量或顺序不符。')
  }
  const portrait = timeline.delivery.height > timeline.delivery.width
  if (visual === undefined && !portrait) return { timeline }
  if (visual === undefined || visual.subtitle_sha256 !== render.subtitle_sha256
    || visual.delivery === undefined || visual.delivery.width !== timeline.delivery.width
    || visual.delivery.height !== timeline.delivery.height
    || visual.delivery.fps !== timeline.delivery.fps
    || DISPLAY_CHECKS.some(id => !visual.checks.some(check => check.id === id && check.ok))
    || visual.checks.some(check => DISPLAY_CHECKS.includes(check.id) && !check.ok)
    || !source.input_files.some(file => matchesPath(file.path, visual.report_path) && file.sha256 === visual.report_sha256)) {
    throw Error('short_drama_delivery_evidence: 正式短剧缺少当前产品字幕格式及选源检查证据。请按当前 Muse 配置重新 prepare、render 和 stage_delivery；旧候选或关闭项目检查不能代替。')
  }
  const report = z.object({ schema_version: z.literal(1), status: z.literal('measured'), requested_font: z.string(),
    delivery_size: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }),
    entries: z.array(z.object({ status: z.literal('measured'), fits_available_width: z.literal(true),
      selected_fonts: z.array(z.string()).min(1), fontselect_trace: z.array(z.string()).min(1) })) })
    .parse(await readBound(visual.report_path, visual.report_sha256, signal))
  if (report.delivery_size.width !== timeline.delivery.width || report.delivery_size.height !== timeline.delivery.height
    || report.requested_font !== visual.requested_font) throw Error('short_drama_delivery_evidence: 字幕实测画布或字体与本集时间线及渲染记录不符。')
  if (!portrait) return { timeline }
  const delivery = parseTimelineDelivery(timeline.delivery, timelineFile.path)
  const effective = (await resolveDeliveryPolicy(project, delivery, PRODUCT_VISUAL)).delivery
  if (workingPair && effective.require_source_review && !render.source_qa_sha256) {
    throw candidateIssue('项目要求选源复核。请先为当前选片补齐本地选源检查，保留已有订单。')
  }
  const expected = effective.subtitle_visual
  if (expected?.schema_version !== 1) {
    throw Error('short_drama_delivery_evidence: 本集缺少可核验的共享字幕样式，请保留现有字体并补齐同版样式后重新准备。')
  }
  const expectedFamily = expected.font_family ?? (process.env.MUSE_SUBTITLE_FONT_FAMILY || DEFAULT_SUBTITLE_FONT)
  const measured = parseSubtitleVisual(visual.visual, '渲染字幕视觉回执')
  if (report.requested_font !== expectedFamily
    || JSON.stringify(measured) !== JSON.stringify({ ...expected, font_family: expectedFamily })) {
    throw Error('short_drama_delivery_evidence: 已验证字幕样式与当前集时间线和项目设置不符，请重新准备及渲染。')
  }
  if (report.entries.some(entry => entry.selected_fonts.some(name => !selectedFaceMatches(expectedFamily, name))
    || entry.fontselect_trace.some((line) => {
      const face = /\s->\s.+,\s*\d+,\s*([^,]+)$/u.exec(line)?.[1]?.trim()
      return face === undefined || !selectedFaceMatches(expectedFamily, face)
    }))) {
    throw Error('short_drama_delivery_font: 正式字幕未实测采用本集请求的字族，请修复实际字体后重新渲染归档。')
  }
  return { timeline, expectedFamily }
}

/** Identify only conventional final outputs of a project with a short-drama binding. */
async function formalProject(file: string): Promise<string | undefined> {
  let directory = dirname(file)
  while (true) {
    if (FORMAL.has(basename(directory).toLowerCase())) {
      const existing = await findShortDramaProject(dirname(directory))
      if (existing !== undefined) return existing
      // Some projects keep episode upload folders beside their short-drama production root.
      const episode = dirname(directory), video = dirname(episode)
      if (basename(directory).toLowerCase() === '00-交付上传' && /^第\d+集$/u.test(basename(episode))
        && basename(video) === '视频') {
        const production = resolve(dirname(video), 'short-drama')
        const sibling = await findShortDramaProject(production)
        if (sibling !== undefined && samePath(sibling, production)) return sibling
      }
      return undefined
    }
    const parent = dirname(directory)
    if (parent === directory) return undefined
    directory = parent
  }
}

/** Find the same episode's staged output for a named upload-folder copy. */
function stagedUploadSource(file: string, project: string): string | undefined {
  let directory = dirname(file)
  while (true) {
    if (basename(directory).toLowerCase() === '00-交付上传') {
      const episode = dirname(directory), video = dirname(episode), name = basename(episode)
      if (!/^第\d+集$/u.test(name)) return undefined
      if (inside(project, episode)) return resolve(episode, '01_可交付视频', `${name}.mp4`)
      const localVideo = resolve(project, '视频')
      const siblingVideo = basename(project).toLowerCase() === 'short-drama' ? resolve(dirname(project), '视频') : ''
      if (!siblingVideo || !samePath(video, siblingVideo)) return undefined
      return resolve(localVideo, name, '01_可交付视频', `${name}.mp4`)
    }
    const parent = dirname(directory)
    if (parent === directory) return undefined
    directory = parent
  }
}

/**
 * Recheck the candidate receipt and every retained input at the final file operation.
 * A successful result retains candidate status; this does not approve content or editor appearance.
 * @param files - Absolute paths about to be presented or sent.
 * @param signal - The initiating operation's cancellation.
 * @param registered - Native episode outputs observed by this scoped Host plugin.
 * @param contentVerifier - Actual current-Session observations and user listening answers.
 * @param fontsDir - Managed font bundle used to verify the original draft independently of OS fonts.
 * @param unattended - Host runs without a person: the receipt's pending review items are re-derived and must match.
 * @param currentDraftRequired - The operator explicitly requires the current native draft to match the staged video.
 * @param requireReviewComplete - Serial production only advances after all pending reviews are resolved.
 * @param archive - Evidence that identifies the exact artifacts staged in this Session.
 * @param deferListening - Actual caller belongs to a verified unattended production task.
 * @returns Modified draft statuses without revoking unchanged, verified MP4s; undefined when none changed.
 */
export async function validateShortDramaDelivery(
  files: readonly string[], signal: AbortSignal,
  registered: ReadonlyMap<string, string> = new Map(), contentVerifier?: ContentReviewVerifier,
  fontsDir = process.env.MUSE_FONTS_DIR, unattended = false, currentDraftRequired = false, requireReviewComplete = false,
  archive?: SerialDeliveryEvidence['archive'], deferListening = false,
): Promise<readonly { episode: string; draft: string; status: 'modified_unverified' }[] | undefined> {
  const modifiedDrafts: { episode: string; draft: string; status: 'modified_unverified' }[] = []
  for (const file of files) {
    if (!VIDEO.has(extname(file).toLowerCase())) continue
    const selected = resolve(file)
    const project = registered.get(selected) ?? registered.get(pathKey(selected)) ?? await formalProject(selected)
    if (project === undefined) continue
    const staged = stagedUploadSource(selected, project)
    if (staged !== undefined) {
      if (!(await optionalFile(staged))) {
        throw new ShortDramaUploadError('short_drama_delivery_unstaged: 常规分集目录未找到本集已归档成片；请使用 stage_delivery 返回的原始路径交付。', 'SHORT_DRAMA_UPLOAD_UNSTAGED')
      }
      const copyRoot = inside(project, selected) ? project : resolve(dirname(project), '视频')
      if (!inside(await realpath(copyRoot), await realpath(selected))) {
        throw new ShortDramaUploadError('上传副本不在本集项目或同级视频目录内，请使用已归档原件。', 'SHORT_DRAMA_UPLOAD_SCOPE')
      }
      const before = await digest(selected, signal)
      const draftChanges = await validateShortDramaDelivery(
        [staged], signal, registered, contentVerifier, fontsDir, unattended,
        currentDraftRequired, requireReviewComplete, archive, deferListening,
      )
      if (before !== await digest(staged, signal) || before !== await digest(selected, signal)) {
        throw new ShortDramaUploadError('short_drama_delivery_changed: 上传目录视频与当前已归档成片不一致，请重新归档并使用相同内容。', 'SHORT_DRAMA_UPLOAD_CHANGED')
      }
      if (draftChanges !== undefined) modifiedDrafts.push(...draftChanges)
      continue
    }
    if (basename(dirname(selected)) !== '01_可交付视频') {
      throw Error('short_drama_delivery_unstaged: 本集工作成片尚未归集。请用 drama_render stage_delivery 复验同集成片、字幕、时间线和草稿，再交付其返回的 candidate 视频。')
    }
    const episodeDir = dirname(dirname(selected)), receiptPath = resolve(episodeDir, RECEIPT)
    if (!(await optionalFile(receiptPath))) throw Error('short_drama_delivery_unstaged: 本集缺少成片与草稿回执，请先完成 stage_delivery。')
    const receiptSha = await digest(receiptPath, signal)
    const receipt = candidate.parse(await boundJson(receiptPath, receiptSha, signal))
    if (archive !== undefined && (!samePath(archive.receipt, receiptPath)
      || !samePath(archive.draft, receipt.draft) || archive.sha256 !== receipt.sha256)) {
      throw Error('short_drama_delivery_changed: 当前成片、剪映草稿及回执与本会话归档结果不同。')
    }
    if (!samePath(receipt.video, selected) || !samePath(basename(selected), `第${receipt.episode}集.mp4`) || !inside(project, selected)
      || !samePath(dirname(receipt.draft), resolve(episodeDir, '02_剪映草稿'))
      || !inside(project, receipt.working_output)) throw Error('short_drama_delivery_scope: 回执不属于本集交付路径。')
    const root = await realpath(project)
    if (![selected, receipt.draft, receipt.working_output, receiptPath].every(path => inside(project, path))
      || !inside(root, await realpath(selected)) || !inside(root, await realpath(receipt.draft))
      || !inside(root, await realpath(receipt.working_output))) {
      throw Error('short_drama_delivery_scope: 交付文件或草稿不在本集项目内。')
    }
    const sourcePath = `${receipt.working_output}.source-record.json`
    const source = renderRecord.parse(await boundJson(sourcePath, receipt.render_source_sha256, signal))
    const { timeline, expectedFamily } = await checkProductEvidence(project, source, signal)
    if (source.episode !== receipt.episode || !samePath(source.output.path, receipt.working_output)
      || source.output.sha256 !== receipt.sha256) throw Error('short_drama_delivery_changed: 成片与本集渲染回执不符。')
    const render = source.delivery_inputs
    const clipDurations = new Map(timeline.clips.map(clip => [clip.shot, clip.duration_us]))
    if (!inside(project, receipt.content_review.path)) throw Error('short_drama_delivery_content: 内容审查越出当前项目。')
    await boundJson(receipt.content_review.path, receipt.content_review.sha256, signal)
    const content = await verifyEpisodeContentReview({ project, episode: receipt.episode, output: receipt.working_output,
      outputSha256: receipt.sha256, duration: source.output.duration_seconds,
      sources: render.videos.map(row => ({ ...row, duration: Number(clipDurations.get(row.shot)) / 1_000_000 })),
      cuts: timeline.clips.slice(1).map(clip => clip.start_us / 1_000_000),
      path: receipt.content_review.path, ...(unattended ? { unattended: true } : {}),
      ...(deferListening && !unattended ? { deferListening: true } : {}),
      ...(contentVerifier === undefined ? {} : { verifier: contentVerifier }) })
    if (content.sha256 !== receipt.content_review.sha256
      || JSON.stringify(content.files) !== JSON.stringify(receipt.content_review.files)
      || JSON.stringify(content.pending ?? null) !== JSON.stringify(receipt.content_review.pending ?? null)) {
      throw Error('short_drama_delivery_content: 内容审查或实际观察文件与归档时不同。')
    }
    if (requireReviewComplete && (content.pending?.length || receipt.speech_pending !== undefined
      && !(Array.isArray(receipt.speech_pending) && receipt.speech_pending.length === 0))) {
      throw Error('short_drama_delivery_content: 本集尚有待完成的内容或对白复核。')
    }
    if (!unattended && deferListening && content.pending?.includes(LISTENING_PENDING)) {
      const pending = receipt.speech_pending
      const speechComplete = pending === undefined || (Array.isArray(pending) && pending.length === 0)
      if (!hash.safeParse(receipt.speech_evidence_sha256).success || !speechComplete) {
        throw Error('short_drama_delivery_content: 顺延试听前须完成当前成片的严格声文检查。')
      }
    }
    const inputs = new Set(source.input_files.flatMap(input => input.sha256 === null ? [] : [input.sha256]))
    if ([render.timeline_sha256, render.subtitle_sha256, render.master_audio_sha256, ...render.videos.map(row => row.sha256)]
      .some(value => !inputs.has(value))) throw Error('short_drama_delivery_unstaged: 渲染回执未完整绑定本集输入。')
    const draftSourcePath = resolve(receipt.draft, 'muse-episode-source.json')
    const rawDraft = await boundJson(draftSourcePath, receipt.draft_source_sha256, signal)
    const draft = draftRecord.parse(rawDraft)
    if (draft.episode !== receipt.episode || draft.timeline_sha256 !== render.timeline_sha256
      || draft.subtitle_sha256 !== render.subtitle_sha256 || JSON.stringify(draft.videos) !== JSON.stringify(render.videos)
      || (draft.audio_mode === 'independent' && draft.master_audio_sha256 !== render.master_audio_sha256)) {
      throw Error('short_drama_delivery_changed: 草稿与成片未使用同集字幕、时间线或选源。')
    }
    const nativeNames = ['draft_content.json', 'draft_meta_info.json']
    const nativeFiles = draft.files.filter(row => nativeNames.includes(row.path))
    if (nativeNames.some(name => !nativeFiles.some(row => row.path === name))) throw Error('short_drama_delivery_unstaged: 草稿缺少原生文件记录。')
    const nativeArchiveFiles = archive === undefined ? [] : nativeFiles.map(row => ({
      path: resolve(receipt.draft, row.path), sha256: row.sha256,
    }))
    // stage_delivery checked native draft bytes at pairing; later editor changes do not rewrite the MP4.
    for (const row of draft.materials) {
      if (!inside(project, row.path)) throw Error('short_drama_delivery_changed: 草稿引用素材已变化或越出项目。')
      const material = await realpath(row.path).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          throw Error(`short_drama_delivery_changed: 草稿引用素材缺失：${row.path}`, { cause: error })
        }
        throw error
      })
      if (!inside(root, material)) {
        throw Error('short_drama_delivery_changed: 草稿引用素材已变化或越出项目。')
      }
    }
    let fontFiles: readonly z.infer<typeof fileDigest>[] = []
    if (expectedFamily !== undefined) {
      const snapshot = receipt.draft_font, native = draft.files.find(row => row.path === 'draft_content.json')
      const subtitle = source.input_files.find(row => row.sha256 === render.subtitle_sha256 && extname(row.path).toLowerCase() === '.srt')
      if (fontsDir === undefined || snapshot === undefined || native?.sha256 !== snapshot.snapshot_sha256
        || !samePath(snapshot.snapshot_path, resolve(receipt.draft, 'muse-original-draft-content.json')) || subtitle === undefined) {
        throw Error('short_drama_delivery_font: 缺少初始草稿字体快照或随包字体目录，请重新生成并归档本集草稿。')
      }
      const subtitleBytes = await readFile(subtitle.path)
      if (createHash('sha256').update(subtitleBytes).digest('hex') !== render.subtitle_sha256) {
        throw Error('short_drama_delivery_changed: 字幕输入已变化，请重新 prepare、render 和生成同集草稿。')
      }
      fontFiles = await verifyDraftSubtitleFont({ draft: receipt.draft, source: rawDraft, fontsDir,
        expectedFamily, contentPath: snapshot.snapshot_path,
        subtitleCount: parseSrtDocument(subtitleBytes.toString('utf8'), subtitle.path).length,
        read: async (path) => {
          signal.throwIfAborted()
          const info = await lstat(path)
          if (!info.isFile() || info.isSymbolicLink() || info.size > 64 * 1024 * 1024) {
            throw Error('short_drama_delivery_font: 字体证据必须是64MiB以内的本地普通文件。')
          }
          return await readFile(path)
        } })
      const nativePath = resolve(receipt.draft, 'draft_content.json')
      if (!await optionalFile(nativePath) || await digest(nativePath, signal) !== snapshot.snapshot_sha256) {
        modifiedDrafts.push({ episode: receipt.episode, draft: receipt.draft, status: 'modified_unverified' })
      }
    }
    // Check mutable media after the asynchronous content review, once per canonical path.
    // Retained draft materials commonly also appear in input_files; hashing both is redundant.
    const finalFiles = new Map<string, z.infer<typeof fileDigest>>()
    for (const input of [{ path: selected, sha256: receipt.sha256 },
      { path: receipt.working_output, sha256: receipt.sha256 }, ...source.input_files, ...draft.materials, ...fontFiles,
      ...nativeArchiveFiles]) {
      const key = pathKey(input.path), previous = finalFiles.get(key)
      if (previous !== undefined && previous.sha256 !== input.sha256) {
        throw Error(`short_drama_delivery_changed: 同一文件的交付摘要不一致：${input.path}`)
      }
      finalFiles.set(key, input)
    }
    for (const input of finalFiles.values()) {
      if (input.sha256 === null ? !await absent(input.path) : await digest(input.path, signal) !== input.sha256) {
        throw Error(`short_drama_delivery_changed: 成片或输入已变化，需重新 prepare、render 和生成同集草稿：${input.path}`)
      }
    }
    if (currentDraftRequired) for (const file of nativeFiles) {
      const path = resolve(receipt.draft, file.path)
      if (!await optionalFile(path) || await digest(path, signal) !== file.sha256) {
        throw Error('short_drama_delivery_changed: 当前可编辑草稿缺失或已偏离本片归档版本。请复验并归档同版草稿。')
      }
    }
    if (await digest(receiptPath, signal) !== receiptSha
      || await digest(sourcePath, signal) !== receipt.render_source_sha256
      || await digest(draftSourcePath, signal) !== receipt.draft_source_sha256) throw Error('short_drama_delivery_changed: 核对期间交付回执已变化。')
  }
  return modifiedDrafts.length > 0 ? modifiedDrafts : undefined
}

async function validateAssignedDrafts(events: readonly SessionEvent[], briefSeq: number, cwd: string,
  requirement: NonNullable<ReturnType<typeof shortDramaDraftRequirement>>, signal: AbortSignal,
  verify: (file: string, project: string) => Promise<unknown>): Promise<void> {
  const project = await findShortDramaProject(cwd) ?? await findShortDramaProject(resolve(cwd, 'short-drama'))
  if (project === undefined) {
    if (requirement.episodes.length > 0 || requirement.series) throw Error('本轮要求同版成片与草稿，但没找到当前短剧项目的有效绑定。保留候选，先核对本集工作区。')
    return
  }
  const projectKey = pathKey(await realpath(project))
  const presented = new Map<number, { file: string; owner: string }>()
  for (const event of events) {
    if (event.seq <= briefSeq || event.type !== 'deliverables/presented') continue
    for (const item of event.data.files) {
      const file = resolve(cwd, item.path)
      if (!['01_可交付视频', '00-交付上传'].includes(basename(dirname(file)))) continue
      const episode = Number(/^第(\d+)集\.mp4$/iu.exec(basename(file))?.[1])
      if (!(episode > 0)) continue
      const owner = await formalProject(file)
      if (owner !== undefined && pathKey(await realpath(owner)) === projectKey) presented.set(episode, { file, owner })
    }
  }
  const requested = requirement.episodes.length > 0 ? requirement.episodes
    : requirement.series ? [] : [...presented.keys()]
  if (requested.length === 0) throw Error('本轮要求成片与同版可编辑剪映草稿，但没有可核对的交付集号。先定位本集或本批范围，保留现有候选。')
  const pending: string[] = []
  for (const episode of requested) {
    signal.throwIfAborted()
    const selection = presented.get(episode)
    if (selection === undefined) {
      pending.push(`第 ${episode} 集缺少已归档成片、同版草稿及回执`)
      continue
    }
    try {
      const { file, owner } = selection
      try { await verify(file, owner) }
      catch (error) {
        // Present records the physical path. The staged receipt can still use the assigned workspace's Windows short name.
        if (!(error instanceof Error) || !error.message.startsWith('short_drama_delivery_scope: 回执不属于本集交付路径。')
          || samePath(owner, project)) throw error
        const equivalent = resolve(project, relative(owner, file))
        if (!inside(project, equivalent) || !samePath(await realpath(equivalent), await realpath(file))) throw error
        await verify(equivalent, project)
      }
    }
    catch (error) {
      signal.throwIfAborted()
      pending.push(`第 ${episode} 集 ${String(error instanceof Error ? error.message : error).slice(0, 240)}`)
    }
  }
  if (pending.length > 0) throw Error('本轮同版草稿交付待修：' + pending.join('，')
    + '。保留候选及已完成集，使用本轮指定的输出目录生成同版草稿，运行 drama_render stage_delivery 后 present 本集成片。仍缺必要条件时逐集以 blocked 上报。')
}

function candidateIssue(message: string) {
  return Object.assign(new Error(message), { name: 'CandidateEvidenceError' })
}

/** Verify an internal candidate without creating a delivery receipt or waiving human review. */
async function verifyHumanCandidate(
  entry: { episode: number; video: string; draft: string }, cwd: string, scriptId: string, signal: AbortSignal,
): Promise<true | undefined> {
  const declaredProject = resolve(cwd)
  const project = await realpath(declaredProject)
  const projectPath = (path: string) => {
    const file = resolve(project, path)
    return inside(declaredProject, file) ? resolve(project, relative(declaredProject, file)) : file
  }
  const matchesPath = (left: string, right: string) => samePath(projectPath(left), projectPath(right))
  const stamps = new Map<string, string>()
  const stamp = async (path: string) => {
    const info = await lstat(path, { bigint: true })
    if (!info.isFile() || info.isSymbolicLink()) throw Error('候选文件必须为项目内的普通文件。')
    return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
  }
  const scopedFile = async (path: string) => {
    const file = resolve(project, path)
    const equivalent = projectPath(file)
    if (!inside(project, equivalent)) throw Error('候选文件不在当前项目内。')
    const physical = await realpath(file)
    if (!inside(project, physical) || (!samePath(file, equivalent) && !samePath(physical, await realpath(equivalent)))) {
      throw Error('候选文件不在当前项目内。')
    }
    if (!stamps.has(file)) stamps.set(file, await stamp(file))
    return file
  }
  const json = async (file: string): Promise<unknown> => {
    const path = await scopedFile(file)
    const info = await lstat(path)
    if (!info.isFile() || info.isSymbolicLink() || info.size > 8 * 1024 * 1024) throw Error('候选证据不是有效的本地 JSON 文件。')
    return JSON.parse((await readFile(path, { encoding: 'utf8', signal })).replace(/^\uFEFF/u, ''))
  }
  const config = z.object({ jubian_script_id: z.union([z.string(), z.number()]) }).parse(await json('project_config.json'))
  if (String(config.jubian_script_id) !== scriptId) return
  const video = await scopedFile(entry.video), native = await scopedFile(entry.draft)
  if (extname(video).toLowerCase() !== '.mp4' || basename(native) !== 'draft_content.json'
    || ['01_可交付视频', '00-交付上传', '交付视频'].some(folder => relative(project, projectPath(video)).split(sep).includes(folder))) return
  const folder = dirname(native), record = renderRecord.safeParse(await json(video + '.source-record.json'))
  if (!record.success) throw candidateIssue('请先找本集已有完整 render 回执（delivery_inputs、input_files）。不要改写旧回执或重新下单。')
  const source = record.data
  const rawDraft = await json(resolve(folder, 'muse-episode-source.json')), draft = draftRecord.parse(rawDraft)
  const render = source.delivery_inputs
  if (Number(source.episode) !== entry.episode || draft.episode !== source.episode || !matchesPath(source.output.path, video)
    || draft.timeline_sha256 !== render.timeline_sha256 || draft.subtitle_sha256 !== render.subtitle_sha256
    || draft.audio_mode !== 'independent' || draft.master_audio_sha256 !== render.master_audio_sha256
    || JSON.stringify(draft.videos) !== JSON.stringify(render.videos)) return
  const tracks = z.object({ track_verification: z.literal('independent-v1'), material_scope: z.string().optional(),
    picture_clock: z.unknown().optional(), rendered_mix: z.unknown().optional(),
    subtitle_font: z.object({ review_path: absolute }).optional().catch(undefined) }).safeParse(rawDraft)
  if (!tracks.success) throw candidateIssue('缺独立音轨核查。请用本集原声和当前字幕补本地草稿证据。')
  if (render.picture_clock !== undefined || tracks.data.picture_clock !== undefined) {
    const output = deliveryPictureClockSchema.safeParse(render.picture_clock)
    const saved = deliveryPictureClockSchema.safeParse(tracks.data.picture_clock)
    if (!output.success || !saved.success || !isDeepStrictEqual(output.data, saved.data)) {
      throw candidateIssue('草稿与成片画面时钟不一致。先查找同版草稿，缺失时只重出本地草稿，不重渲成片、不下单。')
    }
  }
  if (tracks.data.rendered_mix !== undefined) {
    const mix = renderedDraftMixSchema.safeParse(tracks.data.rendered_mix).data
    if (!mix || !isAbsolute(mix.path) || mix.source_mp4_sha256 !== source.output.sha256 || extname(mix.path).toLowerCase() !== '.wav'
      || !draft.materials.some(row => matchesPath(row.path, mix.path) && row.sha256 === mix.sha256)) {
      throw candidateIssue('草稿混音未绑定当前成片。请先查找同版草稿，缺失时用已有成片补本地混音草稿，不重购、不重渲成片。')
    }
  }
  const selected = render.videos.map(item => item.sha256)
  const required = [render.timeline_sha256, render.subtitle_sha256, render.master_audio_sha256, ...selected]
  if (selected.some(value => !source.inputs.includes(value))
    || required.some(value => !draft.materials.some(row => row.sha256 === value))) {
    throw candidateIssue('请核对渲染实际使用的镜头和草稿保留的时间线、字幕、原声、镜头，只补缺失或变化的本集素材。')
  }
  const bound = (name: string, value: string) => {
    const files = source.input_files.filter(file => matchesPath(file.path, name))
    return files.length > 0 && files.every(file => file.sha256 === value)
  }
  const episode = source.episode
  const original = resolve(project, 'editing', episode + '.srt')
  const subtitleFiles = source.input_files.filter(file => extname(file.path).toLowerCase() === '.srt')
  const originalHash = subtitleFiles.find(file => matchesPath(file.path, original))?.sha256
  if (!originalHash || !bound(original, originalHash)) {
    throw candidateIssue(`缺少 editing/${episode}.srt 原字幕摘要绑定。请找本集保留原字幕的完整本地回执，不能用临时显示字幕替代或覆盖修订。`)
  }
  if (render.subtitle_display !== undefined && render.subtitle_display !== 'external') {
    throw candidateIssue('覆盖字幕需要单独核对原字幕、覆盖方案与实际显示版本，不可按普通规范化放行。请保留现有成片并复核本地覆盖记录。')
  }
  const displays = subtitleFiles.filter(file => !matchesPath(file.path, original))
  const [display] = displays
  if (displays.length > 1 || (display && (display.sha256 !== render.subtitle_sha256
    || !matchesPath(dirname(dirname(display.path)), resolve(project, 'exports', '.render_cache', episode))
    || !basename(dirname(display.path)).startsWith('subtitle-display-') || basename(display.path) !== episode + '.srt'))
    || (!display && originalHash !== render.subtitle_sha256)) {
    throw candidateIssue('缺少唯一且同集的实际显示字幕回执。请找本次渲染保留的显示 SRT 与同版草稿，不要用其他集或临时字幕顶替。')
  }
  const readSubtitle = async (file: string, expected: string) => {
    const bytes = await scopedFile(file).then(path => readFile(path, { signal })).catch(() => {
      signal.throwIfAborted()
      throw candidateIssue('字幕文件缺失或路径越界。请恢复本项目内本次渲染使用的原字幕和显示 SRT。')
    })
    if (createHash('sha256').update(bytes).digest('hex') !== expected) {
      throw candidateIssue('原字幕或显示字幕已变化。保留最新修订，仅查找本集对应版本，不要回写旧稿或重新下单。')
    }
    return parseSrtDocument(bytes.toString('utf8'), file)
  }
  const cues = await readSubtitle(original, originalHash)
  const subtitles = display ? await readSubtitle(display.path, render.subtitle_sha256) : cues
  if (display && createHash('sha256').update(formatSrtDocument(normalizeSubtitleDisplay(cues))).digest('hex') !== render.subtitle_sha256) {
    throw candidateIssue('当前原字幕按渲染器规范化后与显示 SRT 不符。请核对本集渲染来源，不覆盖已修订字幕。')
  }
  if (!draft.materials.some(row => extname(row.path).toLowerCase() === '.srt' && row.sha256 === render.subtitle_sha256)) {
    throw candidateIssue('本集草稿未保留渲染使用的显示 SRT。请查找或补齐同版本地草稿。')
  }
  if (!bound(`editing/${episode}-timeline.json`, render.timeline_sha256)
    || !bound(`audio/${episode}.wav`, render.master_audio_sha256)
    || render.videos.some(item => !bound(`video/${episode}/shot_${String(item.shot).padStart(3, '0')}.mp4`, item.sha256))) {
    throw candidateIssue('本集 input_files 未绑定当前时间线、字幕、整集原声或镜头文件。请核对本地渲染输入，不要覆盖修订版。')
  }
  const verified = new Map<string, string>()
  for (const input of source.input_files) {
    if (input.sha256 === null) continue
    if (!inside(project, projectPath(input.path)) && await shippedCandidateEnding(input.path, input.sha256, signal)) continue
    const path = await scopedFile(input.path)
    if (selected.includes(input.sha256) || input.sha256 === render.master_audio_sha256 || extname(path).toLowerCase() === '.wav') {
      if (await digest(path, signal) !== input.sha256) return
      verified.set(pathKey(path), input.sha256)
    }
  }
  const readBound: typeof boundJson = async (path, expected, signal) => boundJson(await scopedFile(path), expected, signal)
  const { timeline, expectedFamily } = await checkProductEvidence(project, source, signal, { matchesPath, readBound })
  if (!render.source_qa_sha256) {
    const path = resolve(project, 'editing', episode + '-sources.json')
    const manifest = source.input_files.find(file => matchesPath(file.path, path))
    if (!manifest?.sha256) throw candidateIssue('缺同版选源清单绑定。先查本集已有的同版完整回执、选源依据和原项目交付要求。未要求声文覆盖且无选源复核时，单独重复 prepare 无效。不要改项目、手填回执或重购。')
    const selection = z.object({ shots: z.array(videoDigest), master_audio_sha256: hash,
      timeline_clips: preparedTimeline.shape.clips }).parse(await readBound(manifest.path, manifest.sha256, signal))
    if (selection.master_audio_sha256 !== render.master_audio_sha256
      || JSON.stringify(selection.timeline_clips) !== JSON.stringify(timeline.clips)
      || JSON.stringify(selection.shots) !== JSON.stringify(render.videos)) {
      throw candidateIssue('选源清单、镜头、原声或剪辑时段不一致，请核对本集现有素材与时间线。')
    }
  }
  const { width, height, fps } = timeline.delivery
  const validCanvas = width === 1080 && height === 1920 || width === 1440 && height === 2560
  if (!validCanvas || !expectedFamily || ![30, 60].includes(fps) || !process.env.MUSE_FONTS_DIR) return
  const captions: Array<{ text: unknown; start: number; duration: number }> = []
  const span = z.object({ start: z.number().int().nonnegative(), duration: z.number().int().positive() })
  let frameUs = Math.ceil(1_000_000 / fps)
  const reviewPath = tracks.data.subtitle_font?.review_path
  const fontFolder = reviewPath && matchesPath(dirname(reviewPath), folder) ? dirname(reviewPath) : folder
  await verifyDraftSubtitleFont({ draft: fontFolder, source: rawDraft, fontsDir: process.env.MUSE_FONTS_DIR,
    onNativeMismatch() {
      throw candidateIssue('剪映草稿留档后内容与原回执不一致。先保留手改稿，找同版原稿或另存副本再核对；不覆盖修订、不手填回执、不重新生成视频或转高清。')
    },
    inspectSubtitle(text, target, nativeFps) {
      const range = span.safeParse(target)
      if (!range.success) throw candidateIssue('草稿字幕时间缺失或无效。只修本集本地草稿，不重新生成成片。')
      if (nativeFps === 30 || nativeFps === 60) frameUs = Math.ceil(1_000_000 / nativeFps)
      captions.push({ text, ...range.data })
    },
    expectedFamily, contentPath: native, subtitleCount: subtitles.length, read: async (path) => {
      const info = await lstat(path).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT' && /\.(?:ttf|otf)$/iu.test(path)) {
          throw candidateIssue('本地字体文件缺失。请核对本集草稿和应用的配套字体资源，保留原稿与成片。')
        }
        throw error
      })
      if (!info.isFile() || info.isSymbolicLink() || info.size > 64 * 1024 * 1024) throw Error('候选字体证据不是有效的本地文件。')
      if (inside(project, projectPath(path))) await scopedFile(path)
      return await readFile(path, { signal })
    } })
  captions.sort((left, right) => left.start - right.start)
  for (const [index, cue] of subtitles.entries()) {
    const caption = captions[index]
    if (!caption || caption.text !== cue.text) {
      throw candidateIssue(`草稿第${index + 1}条字幕正文与显示 SRT 不符。只修本集本地草稿，不重新生成成片。`)
    }
    if (Math.abs(caption.start - Math.round(cue.startSeconds * 1_000_000)) > frameUs
      || Math.abs(caption.start + caption.duration - Math.round(cue.endSeconds * 1_000_000)) > frameUs) {
      throw candidateIssue(`草稿第${index + 1}条字幕时间与显示 SRT 相差超过一帧。只修本集本地草稿，不重新生成成片。`)
    }
  }
  const meta = draft.files.find(file => file.path === 'draft_meta_info.json')
  if (!meta || await digest(await scopedFile(resolve(folder, meta.path)), signal) !== meta.sha256) return
  const episodeRoot = tracks.data.material_scope === 'episode' ? await realpath(dirname(dirname(folder))) : undefined
  if (episodeRoot && (!inside(project, episodeRoot) || basename(episodeRoot) !== '第' + String(entry.episode) + '集')) return
  for (const material of draft.materials) {
    const path = await scopedFile(material.path)
    if (episodeRoot && !inside(episodeRoot, await realpath(path))) return
    if ((verified.get(pathKey(path)) ?? await digest(path, signal)) !== material.sha256) {
      if (extname(path).toLowerCase() === '.srt') throw candidateIssue('草稿保留的显示字幕已变化，请只核对本集同版草稿，保留原成片和最新修订。')
      return
    }
  }
  if (await digest(video, signal) !== source.output.sha256) return
  for (const [file, before] of stamps) {
    signal.throwIfAborted()
    if (await stamp(file) !== before || !inside(project, await realpath(file))) return
  }
  return true
}

/** Install episode-only checks at declared deliveries and before IM attachment registration/upload. */
export function installShortDramaDelivery(ctx: Context): void {
  const registered = new Map<string, string>()
  let contentScope: { readonly factory: Awaited<ReturnType<typeof createContentReviewVerifier>>; readonly signal: AbortSignal } | undefined
  ctx.inject(['tools', 'fs', 'sandboxPolicy', 'sessionProjections', 'agents'], async (scope) => {
    const factory = await createContentReviewVerifier(scope)
    scope.fiber.assertActive()
    scope.effect(() => {
      const owner = new AbortController(), binding = { factory, signal: owner.signal }
      contentScope = binding
      return () => {
        owner.abort(Error('short_drama_delivery_content: 真实内容观察核验服务已卸载。'))
        if (contentScope === binding) contentScope = undefined
      }
    })
  })
  const verifier = (signal: AbortSignal, session = ctx.get('agents')?.currentInitiator()?.session): ContentReviewVerifier => async (binding) => {
    const scope = contentScope
    if (scope === undefined) throw Error('short_drama_delivery_content: 缺少真实内容观察核验服务。')
    const operationSignal = AbortSignal.any([signal, scope.signal])
    await scope.factory(session, operationSignal)(binding)
    operationSignal.throwIfAborted()
  }
  ctx.effect(() => () => { registered.clear() })
  ctx.on('deliverables/validate', async (files, signal) => {
    const owner = ctx.get('agents')?.currentInitiator()
    await validateShortDramaDelivery(files, signal, registered, verifier(signal), undefined,
      unattendedReviewMode(ctx), false, false, undefined, isTaskUnattended(ctx, owner))
  })
  ctx.on('jubian/verify-serial-video-delivery', async ({ session, projectDir, scriptId, episode, file, signal, archive }) => {
    try {
      const root = await realpath(resolve(projectDir))
      if (archive !== undefined && (![archive.project, archive.draft, archive.receipt, file].every(isAbsolute)
        || !samePath(await realpath(archive.project), root))) return
      const project = resolve(archive?.project ?? projectDir)
      const config = z.object({ jubian_script_id: z.union([z.number(), z.string().regex(/^\d+$/u)]) })
        .parse(JSON.parse((await readFile(resolve(project, 'project_config.json'), { encoding: 'utf8', signal })).replace(/^\uFEFF/u, '')))
      if (Number(config.jubian_script_id) !== scriptId) return
      const physical = await realpath(resolve(project, file))
      if (!inside(root, physical)) return
      const selected = resolve(project, relative(root, physical)), label = `第${String(episode).padStart(2, '0')}集`
      if (basename(selected) !== label + '.mp4' || basename(dirname(selected)) !== '01_可交付视频'
        || basename(dirname(dirname(selected))) !== label) return
      const changed = await validateShortDramaDelivery([selected], signal, new Map([[pathKey(selected), project]]),
        verifier(signal, session), undefined, archive !== undefined || unattendedReviewMode(ctx), false, archive === undefined, archive)
      if (changed === undefined) return true
    } catch {
      signal.throwIfAborted()
      // Missing or stale delivery evidence keeps the current episode available for repair.
    }
  })
  ctx.on('deliverables/validate-completion', async (events, briefSeq, cwd, assignment) => {
    const missing = await missingEpisodeDeliveries(events, briefSeq, cwd,
      async file => registered.get(pathKey(file)) ?? await formalProject(file))
    if (missing.length > 0) throw Error('本轮仍有成片被退回，报告已可单独提交。请归档并再次呈现以下集的成片，'
      + '或用 blocked 上报待处理项：' + missing.join('、'))
    if (assignment !== undefined && !assignment.intermediateStage) {
      const requirement = shortDramaDraftRequirement(await assignment.originalMessages())
      if (requirement !== undefined) {
        const owner = ctx.get('agents')?.get(assignment.session.id)
        const deferListening = owner?.session === assignment.session && isTaskUnattended(ctx, owner)
        await validateAssignedDrafts(events, briefSeq, cwd, requirement, assignment.signal,
          (file, project) => validateShortDramaDelivery([file], assignment.signal, new Map([[pathKey(file), project]]),
            verifier(assignment.signal, assignment.session), undefined, unattendedReviewMode(ctx), true, false, undefined, deferListening))
      }
    }
  })
  ctx.on('deliverables/verify-human-candidate', async (entry, cwd, project, signal) => {
    return await verifyHumanCandidate(entry, cwd, String(project), signal)
  })
  ctx.on('tools/execute', async (exec, next) => {
    if (['dsh_im_return_file', 'send_file'].includes(exec.name)) {
      const args = z.object({ path: z.string() }).safeParse(exec.arguments)
      if (args.success) {
        const path = resolve(exec.agent?.session.header.cwd ?? process.cwd(), args.data.path)
        await validateShortDramaDelivery([path], exec.signal, registered, verifier(exec.signal, exec.agent?.session),
          undefined, unattendedReviewMode(ctx), false, false, undefined, isTaskUnattended(ctx, exec.agent))
      }
    }
    const result = await next()
    if (exec.name === 'drama_render' && !result.isError) {
      const args = z.object({ project: z.string(), method: z.enum(['render', 'stage_delivery']) }).safeParse(exec.arguments)
      const report = z.object({ ok: z.literal(true), output: z.string().min(1), project: z.string().optional() }).safeParse(result.value)
      if (args.success && report.success) {
        const cwd = exec.agent?.session.header.cwd ?? process.cwd()
        const project = resolve(cwd, report.data.project ?? args.data.project)
        registered.set(pathKey(resolve(project, report.data.output)), project)
      }
    }
    return result
  })
}
