/** Check current episode artifacts before declaring or sending a short-drama candidate. */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type {} from '@deepseek-ai/dsh-tool-present'
import type {} from '@deepseek-ai/dsh-tools'
import { createContentReviewVerifier, deliveryPictureClockSchema, findShortDramaProject, parseSrtDocument,
  verifyDraftSubtitleFont, verifyEpisodeContentReview,
  type ContentReviewVerifier } from '@deepseek-ai/dsh-tool-episode-render/delivery'
import type {} from '@deepseek-ai/dsh-agent'
import { z } from 'zod'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { GuardianMediaChannel } from './episode-guardian-media.ts'

const hash = z.string().regex(/^[a-f0-9]{64}$/u)
const absolute = z.string().refine(isAbsolute)
const candidate = z.object({ version: z.literal(1), status: z.literal('candidate'), episode: z.string().regex(/^\d{2,}$/u),
  video: absolute, draft: absolute, sha256: hash, working_output: absolute,
  render_source_sha256: hash, draft_source_sha256: hash,
  draft_font: z.object({ snapshot_path: absolute, snapshot_sha256: hash }).optional(),
  content_review: z.object({ path: absolute, sha256: hash,
    files: z.array(z.object({ path: absolute, sha256: hash })).min(1) }) })
const fileDigest = z.object({ path: absolute, sha256: hash.nullable() })
const videoDigest = z.object({ shot: z.number().int().positive(), sha256: hash })
const preparedTimeline = z.object({ delivery: z.object({
  width: z.number().int().positive(), height: z.number().int().positive(), fps: z.number().positive(),
}), clips: z.array(z.object({ shot: z.number().int().positive(),
  start_us: z.number().int().nonnegative(), duration_us: z.number().int().positive() })).min(1) })
const PRODUCT_FONT = 'Zhuque Fangsong (technical preview)'
const productVisual = z.object({ schema_version: z.literal(1), reference_width: z.literal(480), reference_height: z.literal(854),
  font_size_px: z.literal(46), outline_px: z.literal(1.25), center_y_ratio: z.literal(0.736747073), max_width_ratio: z.literal(0.9),
  font_family: z.literal(PRODUCT_FONT) })
/** Landscape product subtitles: half the portrait glyph on the same short side, centred at 86% of the height. */
const landscapeProductVisual = z.object({ schema_version: z.literal(1), reference_width: z.literal(854), reference_height: z.literal(480),
  font_size_px: z.literal(23), outline_px: z.literal(0.625), center_y_ratio: z.literal(0.86), max_width_ratio: z.literal(0.9),
  font_family: z.literal(PRODUCT_FONT) })
const DISPLAY_CHECKS = ['subtitle_display_text', 'subtitle_display_width', 'subtitle_display_font']
const visualVerification = z.object({ version: z.literal(1), subtitle_sha256: hash,
  report_path: absolute, report_sha256: hash, requested_font: z.string(),
  delivery: z.object({ width: z.number().int().positive(), height: z.number().int().positive(), fps: z.number().positive() }).optional(),
  visual: z.unknown().optional(),
  checks: z.array(z.object({ id: z.string(), ok: z.boolean() })) })
const renderRecord = z.object({ version: z.literal(1), episode: z.string(),
  output: z.object({ path: absolute, sha256: hash, duration_seconds: z.number().positive() }),
  delivery_inputs: z.object({ timeline_sha256: hash, subtitle_sha256: hash, master_audio_sha256: hash,
    source_qa_sha256: hash.optional(), subtitle_visual_verification: visualVerification.optional(),
    videos: z.array(videoDigest).min(1) }),
  input_files: z.array(fileDigest).min(1), inputs: z.array(hash).min(1),
})

const selectionRecord = renderRecord.extend({
  delivery_inputs: renderRecord.shape.delivery_inputs.extend({ picture_clock: deliveryPictureClockSchema.optional() }),
})

// render.ts sorts videos by shot number, but consumes source/encoded pairs in timeline order.
// The output hash follows the subtitled picture, before optional subtitle and QA evidence.
// An ending adds one effect before those pairs and one encoded ending after them.
function consumedSources({ inputs, output, delivery_inputs: render }: z.infer<typeof selectionRecord>) {
  const count = render.videos.length
  // A source-only list already records one digest per cut. The caller checks its exact contents.
  if (inputs.length === count) return inputs
  const bodyOnly = inputs[2 * count + 1] === output.sha256
  const ending = inputs[2 * count + 3] === output.sha256
  const clock = render.picture_clock
  if (bodyOnly === ending || clock && ending !== (clock.total_frames > clock.body_end_frame)) return undefined
  const start = ending ? 1 : 0
  return inputs.slice(start, start + 2 * count).filter((_, i) => i % 2 === 0)
}

/**
 * Compare an explicitly supplied render receipt with independently selected files.
 * Never follow paths in the receipt. This comparison does not grant staged delivery or content approval.
 * @param record - Authorized source-record JSON, absent when the exporter supplied none.
 * @param output - Hash of the actual movie, including a byte-identical copy.
 * @param selected - Ordered shot numbers and hashes of the selected originals. An incomplete list requires review.
 * @returns Evidence of agreement, a specific discrepancy or the missing evidence.
 */
export function checkShortDramaSources(record: string | undefined, output: string,
  selected: readonly z.infer<typeof videoDigest>[]): { status: 'pass' | 'fail' | 'review'; evidence: string } {
  if (record === undefined) return { status: 'review', evidence: '未提供渲染来源记录，无法从合成画面确定原片版本。' }
  let receipt: unknown
  try {
    receipt = JSON.parse(record.replace(/^\uFEFF/u, ''))
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return { status: 'review', evidence: '来源记录无法解析。' }
  }
  const result = selectionRecord.safeParse(receipt)
  if (!result.success) return { status: 'review', evidence: '来源记录缺少可核对的渲染输入或输出。' }
  const source = result.data
  if (source.output.sha256 !== output) return { status: 'fail', evidence: '所交成片与渲染记录的文件摘要不符。' }
  const { videos, picture_clock: clock } = source.delivery_inputs
  const files = new Set(source.input_files.map(item => item.sha256))
  const actual = new Map(videos.map(item => [item.shot, item.sha256]))
  if (actual.size !== videos.length || videos.some(item => !files.has(item.sha256))) {
    return { status: 'review', evidence: '渲染记录中的镜头编号重复或缺少原片输入摘要。' }
  }
  for (const item of selected) {
    if (actual.get(item.shot) !== item.sha256) {
      return { status: 'fail', evidence: `镜头 ${item.shot} 的指定原片与成片渲染记录不符或未入片。` }
    }
  }
  if (selected.length !== videos.length) {
    return { status: 'review', evidence: `已提供 ${selected.length} 个镜头的原片，渲染记录包含 ${videos.length} 个镜头。` }
  }
  const order = consumedSources(source)
  const expected = videos.map(item => item.sha256).sort()
  if (!order || order.toSorted().some((value, i) => value !== expected[i]) || clock && clock.clips.length !== videos.length) {
    return { status: 'review', evidence: '无法从渲染输入中确认镜头顺序，请对照时间线复核。' }
  }
  if (selected.some((item, i) => item.sha256 !== order[i] || clock && item.shot !== clock.clips[i]?.shot)) {
    return { status: 'fail', evidence: '指定镜头顺序与实际渲染输入或画面时钟不符。' }
  }
  if (!clock && new Set(order).size !== order.length) {
    return { status: 'review', evidence: '多个镜头使用相同原片，缺少可区分各段的画面时钟，请逐段复核。' }
  }
  return { status: 'pass', evidence: `成片摘要和所选 ${videos.length} 个镜头的编号、顺序及原片摘要均与渲染记录一致。` }
}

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

function pathKey(path: string): string {
  const absolute = resolve(path)
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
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

async function checkProductEvidence(source: z.infer<typeof renderRecord>, signal: AbortSignal): Promise<z.infer<typeof preparedTimeline>> {
  const render = source.delivery_inputs, visual = render.subtitle_visual_verification
  if (render.source_qa_sha256 === undefined || !source.inputs.includes(render.source_qa_sha256)) {
    throw Error('short_drama_delivery_evidence: 正式短剧缺少当前选源检查证据。请按当前 Muse 配置重新 prepare、render 和 stage_delivery；旧候选或关闭项目检查不能代替。')
  }
  const timelineFile = source.input_files.find(file => file.sha256 === render.timeline_sha256
    && extname(file.path).toLowerCase() === '.json')
  if (timelineFile === undefined) throw Error('short_drama_delivery_evidence: 缺少已绑定的实际时间线，请重新 prepare 和渲染归档。')
  const timeline = preparedTimeline.parse(await boundJson(timelineFile.path, render.timeline_sha256, signal))
  if (render.videos.map(video => video.shot).join(',') !== timeline.clips.map(clip => clip.shot).join(',')) {
    throw Error('short_drama_delivery_evidence: 渲染选源与已绑定时间线的镜头数量或顺序不符。')
  }
  const { width, height } = timeline.delivery
  const product = height > width ? productVisual : width > height ? landscapeProductVisual : undefined
  if (visual === undefined && product === undefined) return timeline
  if (visual === undefined || (product !== undefined && visual.requested_font !== PRODUCT_FONT)
    || visual.subtitle_sha256 !== render.subtitle_sha256
    || visual.delivery === undefined || visual.delivery.width !== timeline.delivery.width
    || visual.delivery.height !== timeline.delivery.height
    || visual.delivery.fps !== timeline.delivery.fps || (product !== undefined && !product.safeParse(visual.visual).success)
    || DISPLAY_CHECKS.some(id => !visual.checks.some(check => check.id === id && check.ok))
    || visual.checks.some(check => DISPLAY_CHECKS.includes(check.id) && !check.ok)
    || !source.input_files.some(file => samePath(file.path, visual.report_path) && file.sha256 === visual.report_sha256)) {
    throw Error('short_drama_delivery_evidence: 正式短剧缺少当前产品字幕格式及选源检查证据。请按当前 Muse 配置重新 prepare、render 和 stage_delivery；旧候选或关闭项目检查不能代替。')
  }
  const report = z.object({ schema_version: z.literal(1), status: z.literal('measured'), requested_font: z.string(),
    delivery_size: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }),
    entries: z.array(z.object({ status: z.literal('measured'), fits_available_width: z.literal(true),
      selected_fonts: z.array(z.string()).min(1), fontselect_trace: z.array(z.string()).min(1) })) })
    .parse(await boundJson(visual.report_path, visual.report_sha256, signal))
  if (report.delivery_size.width !== timeline.delivery.width || report.delivery_size.height !== timeline.delivery.height
    || report.requested_font !== visual.requested_font) throw Error('short_drama_delivery_evidence: 字幕实测画布或字体与本集时间线及渲染记录不符。')
  if (product === undefined) return timeline
  const knownFace = (name: string) => name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') === 'zhuquefangsongregular'
  if (report.entries.some(entry => entry.selected_fonts.some(name => !knownFace(name))
    || entry.fontselect_trace.some((line) => {
      const face = /\s->\s.+,\s*\d+,\s*([^,]+)$/u.exec(line)?.[1]?.trim()
      return face === undefined || !knownFace(face)
    }))) {
    throw Error('short_drama_delivery_font: 正式字幕未实测采用产品朱雀字族，请修复实际字体后重新渲染归档。')
  }
  return timeline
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

type DeliveryToolkit = NonNullable<Parameters<typeof verifyEpisodeContentReview>[0]['toolkit']>
type DeliveryMedia = (project: string, signal: AbortSignal) => DeliveryToolkit | undefined

function playbackToolkit(subprocess: SubprocessRuntime, project: string, signal: AbortSignal): DeliveryToolkit {
  const ffmpeg = 'ffmpeg', ffprobe = 'ffprobe'
  let operation: AbortSignal | undefined
  return { ffmpeg, ffprobe, channel: {
    async run(command, args) {
      const configured = command === ffmpeg ? process.env.DSH_FFMPEG_PATH ?? ffmpeg
        : command === ffprobe ? process.env.DSH_FFPROBE_PATH ?? ffprobe : undefined
      if (configured === undefined) throw Error('Unexpected episode playback executable.')
      const bounded = operation ??= AbortSignal.any([signal, AbortSignal.timeout(120_000)])
      try {
        bounded.throwIfAborted()
        const executable = await subprocess.resolveExecutable(configured, undefined, bounded)
        const channel = new GuardianMediaChannel({ subprocess, cwd: project, ffmpeg: executable, ffprobe: executable,
          signal: bounded, graceMs: 1000, stdoutBytes: 8 * 1024 * 1024, stderrBytes: 64 * 1024 })
        try {
          return await channel.run(executable, args)
        } finally {
          if ((await channel.stopAndJoin()).kind !== 'empty') throw Error('Episode playback process exit was not confirmed.')
        }
      } catch (error) {
        signal.throwIfAborted()
        throw Error('CONTENT_REVIEW_PENDING: 无法完整核验用于交付的两版播放音轨。请检查本机媒体工具或实际试听当前版本。', { cause: error })
      }
    },
  } }
}

/**
 * Recheck the candidate receipt and every retained input at the final file operation.
 * A successful result retains candidate status; this does not approve content or editor appearance.
 * @param files - Absolute paths about to be presented or sent.
 * @param signal - The initiating operation's cancellation.
 * @param registered - Native episode outputs observed by this scoped Host plugin.
 * @param contentVerifier - Actual current-Session observations and user listening answers.
 * @param fontsDir - Managed font bundle used to verify the original draft independently of OS fonts.
 * @param media - Host playback verification used when a prior listening answer is referenced.
 * @returns Modified draft statuses without revoking unchanged, verified MP4s; undefined when none changed.
 */
export async function validateShortDramaDelivery(files: readonly string[], signal: AbortSignal,
  registered: ReadonlyMap<string, string> = new Map(), contentVerifier?: ContentReviewVerifier,
  fontsDir = process.env.MUSE_FONTS_DIR, media?: DeliveryMedia): Promise<readonly { episode: string; draft: string; status: 'modified_unverified' }[] | undefined> {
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
      const draftChanges = await validateShortDramaDelivery([staged], signal, registered, contentVerifier, fontsDir, media)
      if (before !== await digest(staged, signal) || before !== await digest(selected, signal)) {
        throw new ShortDramaUploadError('short_drama_delivery_changed: 上传目录视频与当前已归档成片不一致，请重新归档并使用相同内容。', 'SHORT_DRAMA_UPLOAD_CHANGED')
      }
      if (draftChanges !== undefined) modifiedDrafts.push(...draftChanges)
      continue
    }
    if (basename(dirname(selected)) !== '01_可交付视频') {
      throw Error('short_drama_delivery_unstaged: 本集工作成片尚未归集到正式交付位置，临时合成文件不能直接交付。'
        + '正式成片是本集目录 01_可交付视频/ 下的 第N集.mp4；只有 exports/、export/、final/、01_可交付视频/ 和 00-交付上传/ 下的短剧视频按正式交付检查，'
        + '00-交付上传/ 只放与归档成片字节一致的上传副本。请先把临时文件归集到该位置：运行 drama_render stage_delivery 复验同集成片、字幕、时间线和草稿，再交付工具返回的 candidate 视频。')
    }
    const episodeDir = dirname(dirname(selected)), receiptPath = resolve(episodeDir, RECEIPT)
    if (!(await optionalFile(receiptPath))) throw Error('short_drama_delivery_unstaged: 本集缺少成片与草稿回执，请先完成 stage_delivery。')
    const receiptSha = await digest(receiptPath, signal)
    const receipt = candidate.parse(await boundJson(receiptPath, receiptSha, signal))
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
    const timeline = await checkProductEvidence(source, signal)
    if (source.episode !== receipt.episode || !samePath(source.output.path, receipt.working_output)
      || source.output.sha256 !== receipt.sha256) throw Error('short_drama_delivery_changed: 成片与本集渲染回执不符。')
    const render = source.delivery_inputs
    const clipDurations = new Map(timeline.clips.map(clip => [clip.shot, clip.duration_us]))
    if (!inside(project, receipt.content_review.path)) throw Error('short_drama_delivery_content: 内容审查越出当前项目。')
    await boundJson(receipt.content_review.path, receipt.content_review.sha256, signal)
    const toolkit = media?.(project, signal)
    const content = await verifyEpisodeContentReview({ project, episode: receipt.episode, output: receipt.working_output,
      outputSha256: receipt.sha256, duration: source.output.duration_seconds,
      sources: render.videos.map(row => ({ ...row, duration: Number(clipDurations.get(row.shot)) / 1_000_000 })),
      cuts: timeline.clips.slice(1).map(clip => clip.start_us / 1_000_000),
      path: receipt.content_review.path, ...(contentVerifier === undefined ? {} : { verifier: contentVerifier }),
      ...(toolkit === undefined ? {} : { toolkit }) })
    if (content.sha256 !== receipt.content_review.sha256
      || JSON.stringify(content.files) !== JSON.stringify(receipt.content_review.files)) {
      throw Error('short_drama_delivery_content: 内容审查或实际观察文件与归档时不同。')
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
    const nativeNames = new Set(draft.files.map(row => row.path))
    if (!['draft_content.json', 'draft_meta_info.json'].every(name => nativeNames.has(name))) throw Error('short_drama_delivery_unstaged: 草稿缺少原生文件记录。')
    // stage_delivery checked native draft bytes at pairing; later editor changes do not rewrite the MP4.
    for (const row of draft.materials) {
      if (!inside(project, row.path) || !inside(root, await realpath(row.path))) {
        throw Error('short_drama_delivery_changed: 草稿引用素材已变化或越出项目。')
      }
    }
    let fontFiles: readonly z.infer<typeof fileDigest>[] = []
    if (timeline.delivery.height !== timeline.delivery.width) {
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
        expectedFamily: PRODUCT_FONT, contentPath: snapshot.snapshot_path,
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
      { path: receipt.working_output, sha256: receipt.sha256 }, ...source.input_files, ...draft.materials, ...fontFiles]) {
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
    if (await digest(receiptPath, signal) !== receiptSha
      || await digest(sourcePath, signal) !== receipt.render_source_sha256
      || await digest(draftSourcePath, signal) !== receipt.draft_source_sha256) throw Error('short_drama_delivery_changed: 核对期间交付回执已变化。')
  }
  return modifiedDrafts.length > 0 ? modifiedDrafts : undefined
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
  const media: DeliveryMedia = (project, signal) => {
    const subprocess = ctx.get('subprocess'), owner = contentScope
    if (subprocess === undefined || owner === undefined) return undefined
    return playbackToolkit(subprocess, project, AbortSignal.any([signal, owner.signal]))
  }
  ctx.effect(() => () => { registered.clear() })
  ctx.on('deliverables/validate', async (files, signal) => { await validateShortDramaDelivery(files, signal, registered, verifier(signal), undefined, media) })
  ctx.on('tools/execute', async (exec, next) => {
    if (['dsh_im_return_file', 'send_file'].includes(exec.name)) {
      const args = z.object({ path: z.string() }).safeParse(exec.arguments)
      if (args.success) {
        const path = resolve(exec.agent?.session.header.cwd ?? process.cwd(), args.data.path)
        await validateShortDramaDelivery([path], exec.signal, registered, verifier(exec.signal, exec.agent?.session), undefined, media)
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
