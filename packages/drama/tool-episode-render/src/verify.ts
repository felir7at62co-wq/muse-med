/**
 * `verify`: the post-render check, and the delivery verdict `render` shares.
 *
 * The delivered file is judged on what it actually is — its duration, its
 * streams, its overall bitrate, its decodable frames, its black stretches, its
 * silent stretches, and whether any subtitle cue would be burned outside the
 * picture. `verify` reports every check instead of stopping at the first
 * failure, so one call is one complete repair list; nothing here writes to the
 * delivered file or the selected SRT. An active visual profile remeasures that exact claimed display SRT
 * and saves separate glyph evidence; this does not compare the video’s burned text with the SRT.
 *
 * @module @deepseek-ai/dsh-tool-episode-render/verify
 */

import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { z } from 'zod'
import { fileSha256 } from './cache.ts'
import { episodePaths, pathExists, shotFileName } from './paths.ts'
import { readVideoBans } from './video.ts'
import { DEFAULT_DELIVERY, deliveryRenderSettings, MIN_BITRATE_BPS } from './delivery.ts'
import { firstStreamOfType, frameRateOf, mediaFactsOf, probeMedia } from './ffmpeg.ts'
import { buildReport, NO_TAIL_FRAME, type ReportInput } from './report.ts'
import { sourceRecordPathFor, readSourceRecord, type DeliverySourceRecord } from './source-record.ts'
import { summarizeSourcePictureResolution, type SourcePictureObservation } from './source-picture-resolution.ts'
import { readSubtitleCues } from './subtitles.ts'
import { assertBodyOnlyAnimation, resolveDeliveryPolicy } from './delivery-policy.ts'
import { readTimeline } from './timeline.ts'
import { measureSubtitleLayout, subtitleVisualChecks } from './subtitle-layout.ts'
import type {
  DramaRenderReport,
  MediaFacts,
  MediaToolkit,
  ProbedMedia,
  RenderCheck,
  RenderSettings,
  TimelineDelivery,
  SubtitleCue,
} from './types.ts'

/** Seconds a delivered duration may differ from the timeline's own sum. */
const DURATION_TOLERANCE_SECONDS = 0.15

/** Seconds a subtitle cue may cross a boundary before it counts as out of bounds. */
const CUE_TOLERANCE_SECONDS = 0.05

/** `blackdetect` reports a stretch once it lasts this long. */
const BLACK_DETECT_SECONDS = 0.1

/** `blackdetect`'s per-pixel luminance ceiling. */
const BLACK_PIXEL_THRESHOLD = 0.1

/** A black stretch at least this long means the delivery has a hole in it. */
const BLACK_FAILURE_SECONDS = 1

/** A black stretch at least this long is worth reading, but does not block. */
const BLACK_WARNING_SECONDS = 0.3

/** Level below which `silencedetect` counts as silence. */
const SILENCE_NOISE = '-50dB'

/** `silencedetect` reports a stretch once it lasts this long. */
const SILENCE_DETECT_SECONDS = 1

/** A silent stretch at least this long means the delivery lost its sound. */
const SILENCE_FAILURE_SECONDS = 3

/** A silent stretch at least this long is worth reading, but does not block. */
const SILENCE_WARNING_SECONDS = 1

/** Where the decode probe samples the delivered file, in seconds from its start. */
const DECODE_PROBE_HEAD_SECONDS = 0.05

/** How far the decode probe stays from the end, in seconds, so the tail is still addressable. */
const DECODE_PROBE_TAIL_MARGIN_SECONDS = 0.1

/** One position the decode probe seeks to and decodes. */
export interface DecodeProbePoint {
  /** The label the check reports the position under. */
  readonly label: string
  /** Seconds from the file start. */
  readonly seconds: number
}

/** What one seek-and-decode probe produced. */
export interface DecodeProbe extends DecodeProbePoint {
  /** Video frames the decoder actually produced; 0 means this position has no picture. */
  readonly frames: number
  /** Last line of the decoder's own diagnostic when the command failed; empty otherwise. */
  readonly error: string
}

/** One detected stretch of black frames or of silence. */
export interface DetectedSegment {
  /** Seconds from the file start to the stretch's first frame. */
  readonly startSeconds: number
  /** Seconds the stretch lasts. */
  readonly durationSeconds: number
}

/** Build one check, leaving the repair instruction empty exactly when it passed. */
function verdict(
  id: string,
  severity: 'failure' | 'warning',
  ok: boolean,
  detail: string,
  fix: string,
): RenderCheck {
  return { id, severity, ok, detail, fix: ok ? '' : fix }
}

/** Join the numeric fields of a detected segment list into one detail line. */
function describeSegments(segments: readonly DetectedSegment[]): string {
  if (segments.length === 0) return '未检出'
  return segments
    .map(segment => `${segment.startSeconds.toFixed(3)}s 起持续 ${segment.durationSeconds.toFixed(3)}s`)
    .join('；')
}

/** The longest stretch in a detected list. */
function longestSeconds(segments: readonly DetectedSegment[]): number {
  return segments.reduce((longest, segment) => Math.max(longest, segment.durationSeconds), 0)
}

/**
 * Judge the delivered file against snapshot geometry and fixed encoding requirements.
 * @param media - The measured facts.
 * @param expectedDurationSeconds - The duration the timeline and the ending require.
 * @param delivery - Snapshot geometry and frame rate.
 * @returns Duration, geometry, frame rate, audio, and bitrate checks.
 */
export function deliveryChecks(
  media: MediaFacts,
  expectedDurationSeconds: number,
  delivery: TimelineDelivery = DEFAULT_DELIVERY,
): RenderCheck[] {
  const durationDelta = Math.abs(media.durationSeconds - expectedDurationSeconds)
  const geometryOk = media.width === delivery.width && media.height === delivery.height && media.videoCodec === 'h264'
  const fpsOk = Math.abs(media.fps - delivery.fps) <= 0.01
  const audioOk = media.hasAudio && media.audioCodec === 'aac' && media.audioSampleRate === 48000
  return [
    verdict('duration', 'failure', durationDelta <= DURATION_TOLERANCE_SECONDS,
      `实测 ${media.durationSeconds.toFixed(6)}s，应为 ${expectedDurationSeconds.toFixed(6)}s，差 ${durationDelta.toFixed(6)}s`,
      '请检查时间线的 body_end 与片尾长度是否与实际画面一致；'
      + `若差在 ${String(DURATION_TOLERANCE_SECONDS)}s 以内请先确认没有丢帧，否则重跑 render（加 force=true 清缓存）。`),
    verdict('video_stream', 'failure', geometryOk,
      `实测 ${String(media.width)}x${String(media.height)} ${media.videoCodec}`,
      `交付规格是 ${String(delivery.width)}x${String(delivery.height)} 的 h264。`
      + '请确认片段都是按交付样式编码后拼接的，并删掉 exports/.render_cache 后重跑 render。'),
    verdict('frame_rate', 'failure', fpsOk,
      `实测 ${media.fps.toFixed(4)}fps，应为 ${String(delivery.fps)}fps`,
      `请确认拼接的每一段都用 fps=${String(delivery.fps)} 编码；删掉 exports/.render_cache 后重跑 render。`),
    verdict('audio_stream', 'failure', audioOk,
      `实测 音轨=${media.hasAudio ? `${media.audioCodec} ${String(media.audioSampleRate)}Hz` : '缺失'}`,
      '交付规格要求 AAC 48kHz 音轨。请确认 audio/<集>.wav 存在且混音步骤成功，然后重跑 render。'),
    verdict('bitrate_floor', 'failure', media.bitrateBps >= MIN_BITRATE_BPS,
      `实测 ${(media.bitrateBps / 1_000_000).toFixed(3)} Mbps，下限 ${(MIN_BITRATE_BPS / 1_000_000).toFixed(1)} Mbps`,
      `总码率低于 ${(MIN_BITRATE_BPS / 1_000_000).toFixed(1)} Mbps 说明素材或编码参数被降档。`
      + '请确认源片段本身不是低码率转码件，并重跑 render（必要时加 force=true 重编所有片段）。'),
  ]
}

/**
 * Check real stream boundaries separately from the outer MP4 duration. A legacy
 * silent ending may omit audio after the exact body boundary.
 * @param media - Stream metadata for the finished MP4.
 * @param bodyEndSeconds - The body boundary relative to the first picture.
 * @returns No verdict when the container did not report usable stream times.
 */
export function avStreamClockChecks(media: ProbedMedia, bodyEndSeconds: number): RenderCheck[] {
  const video = firstStreamOfType(media, 'video')
  const audio = firstStreamOfType(media, 'audio')
  const fps = frameRateOf(video)
  if (video?.startSeconds === undefined || video.durationSeconds === undefined
    || audio?.startSeconds === undefined || audio.durationSeconds === undefined
    || fps <= 0 || video.durationSeconds <= 0 || audio.durationSeconds <= 0) return []

  // AAC-LC delivery uses 1024 samples per audio frame. Include ffprobe's
  // rounding when subtracting the two reported stream boundaries.
  const tolerance = Math.max(1 / fps, 1024 / 48_000) + 0.000002
  const startDelta = audio.startSeconds - video.startSeconds
  const relativeAudioEnd = startDelta + audio.durationSeconds
  const endDelta = relativeAudioEnd - video.durationSeconds
  const bodyOnly = endDelta < 0 && Math.abs(relativeAudioEnd - bodyEndSeconds) <= tolerance
  const ok = Math.abs(startDelta) <= tolerance && (Math.abs(endDelta) <= tolerance || bodyOnly)
  return [verdict('av_stream_clock', 'failure', ok,
    `音频相对画面起点 ${startDelta.toFixed(6)}s，末端差 ${endDelta.toFixed(6)}s`
    + (bodyOnly ? '，音轨止于正文边界' : ''),
    '请对照本集时间线检查原声起点、截断位置与最终混音后重渲染。容器总时长和解码成功不能证明两条流覆盖相同区间。')]
}

/**
 * Read the black stretches out of a `blackdetect` log.
 *
 * A stretch that is still black when the file ends is logged without an end
 * timestamp, so it is closed at the file's own duration.
 * @param stderr - Everything ffmpeg wrote to standard error.
 * @param totalSeconds - The probed file duration, used to close an open stretch.
 * @returns Every detected stretch, in log order.
 */
export function parseBlackSegments(stderr: string, totalSeconds: number): DetectedSegment[] {
  const segments: DetectedSegment[] = []
  let pendingStart: number | undefined
  const pattern = /black_start:\s*([\d.]+)(?:\s+black_end:\s*([\d.]+))?(?:\s+black_duration:\s*([\d.]+))?/g
  for (const match of stderr.matchAll(pattern)) {
    const start = Number(match[1])
    const duration = match[3]
    if (duration === undefined) {
      pendingStart = start
      continue
    }
    segments.push({ startSeconds: start, durationSeconds: Number(duration) })
    pendingStart = undefined
  }
  if (pendingStart !== undefined) {
    segments.push({ startSeconds: pendingStart, durationSeconds: Math.max(0, totalSeconds - pendingStart) })
  }
  return segments
}

/**
 * Read the silent stretches out of a `silencedetect` log.
 *
 * `silencedetect` writes the start and the end on separate lines and omits the
 * end when the file stops while still silent, so an unclosed start is taken to
 * the file's own duration.
 * @param stderr - Everything ffmpeg wrote to standard error.
 * @param totalSeconds - The probed file duration, used to close an open stretch.
 * @returns Every detected stretch, in log order.
 */
export function parseSilenceSegments(stderr: string, totalSeconds: number): DetectedSegment[] {
  const segments: DetectedSegment[] = []
  let pendingStart: number | undefined
  for (const line of stderr.split(/\r?\n/)) {
    const start = /silence_start:\s*(-?[\d.]+)/.exec(line)
    if (start !== null) {
      pendingStart = Number(start[1])
      continue
    }
    const duration = /silence_duration:\s*([\d.]+)/.exec(line)
    if (duration !== null && pendingStart !== undefined) {
      segments.push({ startSeconds: pendingStart, durationSeconds: Number(duration[1]) })
      pendingStart = undefined
    }
  }
  if (pendingStart !== undefined) {
    segments.push({ startSeconds: pendingStart, durationSeconds: Math.max(0, totalSeconds - pendingStart) })
  }
  return segments
}

/**
 * Detect the delivered file's black stretches.
 * @param toolkit - The binaries and channel to use.
 * @param file - Absolute path of the delivered file.
 * @param totalSeconds - The probed file duration.
 * @returns Every detected stretch, in log order.
 * @throws {Error} When the detection pass itself fails.
 */
export async function detectBlackSegments(
  toolkit: MediaToolkit,
  file: string,
  totalSeconds: number,
): Promise<DetectedSegment[]> {
  const outcome = await toolkit.channel.run(toolkit.ffmpeg, [
    '-v', 'info', '-i', file,
    '-vf', `blackdetect=d=${String(BLACK_DETECT_SECONDS)}:pix_th=${String(BLACK_PIXEL_THRESHOLD)}`,
    '-an', '-f', 'null', '-',
  ])
  if (outcome.code !== 0) {
    throw new Error(`黑帧检测失败：${file}（${outcome.stderr.trim()}）。`
      + '请确认交付文件可完整解码后重跑 verify。')
  }
  return parseBlackSegments(outcome.stderr, totalSeconds)
}

/**
 * Detect the delivered file's silent stretches.
 * @param toolkit - The binaries and channel to use.
 * @param file - Absolute path of the delivered file.
 * @param totalSeconds - The probed file duration.
 * @returns Every detected stretch, in log order.
 * @throws {Error} When the detection pass itself fails.
 */
export async function detectSilenceSegments(
  toolkit: MediaToolkit,
  file: string,
  totalSeconds: number,
): Promise<DetectedSegment[]> {
  const outcome = await toolkit.channel.run(toolkit.ffmpeg, [
    '-v', 'info', '-i', file,
    '-af', `silencedetect=noise=${SILENCE_NOISE}:d=${String(SILENCE_DETECT_SECONDS)}`,
    '-vn', '-f', 'null', '-',
  ])
  if (outcome.code !== 0) {
    throw new Error(`静音检测失败：${file}（${outcome.stderr.trim()}）。`
      + '请确认交付文件可完整解码后重跑 verify。')
  }
  return parseSilenceSegments(outcome.stderr, totalSeconds)
}

/**
 * The positions a delivered file must still decode at.
 *
 * Head, middle, and near-tail: a file whose container describes the whole
 * programme but whose picture stops early decodes at the head and nowhere else,
 * and the tail is the position a seek past the real end returns empty for.
 * @param durationSeconds - The delivered file's probed duration.
 * @returns The three probe positions, closing on the tail.
 */
export function decodeProbePoints(durationSeconds: number): DecodeProbePoint[] {
  const tail = Math.max(0, durationSeconds - DECODE_PROBE_TAIL_MARGIN_SECONDS)
  return [
    { label: '首', seconds: Math.min(DECODE_PROBE_HEAD_SECONDS, tail) },
    { label: '中', seconds: Math.max(0, durationSeconds / 2) },
    { label: '尾', seconds: tail },
  ]
}

/**
 * Seek to one position and count the video frames the decoder actually produced.
 *
 * `showinfo` logs one line per frame that reaches the filter graph, so the count
 * is what was decoded rather than what the container claims. The exit code is
 * not the verdict: a seek past a truncated file's real end exits 0 with no
 * frames, which is exactly the failure metadata-only verification misses.
 * @param toolkit - The binaries and channel to use.
 * @param file - Absolute path of the delivered file.
 * @param point - The position to seek to.
 * @returns The decoded frame count and the decoder's own diagnostic when it failed.
 */
export async function decodeAt(toolkit: MediaToolkit, file: string, point: DecodeProbePoint): Promise<DecodeProbe> {
  const outcome = await toolkit.channel.run(toolkit.ffmpeg, [
    '-v', 'info', '-ss', point.seconds.toFixed(3), '-i', file,
    '-frames:v', '1', '-vf', 'showinfo', '-an', '-f', 'null', '-',
  ])
  const frames = (outcome.stderr.match(/\]\s*n:\s*\d+/g) ?? []).length
  const diagnostic = outcome.stderr.trim()
  const error = outcome.code === 0
    ? ''
    : diagnostic.slice(diagnostic.lastIndexOf('\n') + 1).slice(0, 200)
  return { ...point, frames, error }
}

/**
 * Judge whether the delivered file still decodes throughout its own duration.
 *
 * The container's duration, frame rate, and bitrate all survived the render that
 * lost two thirds of its frames, so none of them is evidence that the picture is
 * there. Sample three positions for a truncated picture, then decode both
 * delivery streams in full to catch errors between those positions.
 * @param toolkit - The binaries and channel to use.
 * @param file - Absolute path of the delivered file.
 * @param durationSeconds - The delivered file's probed duration.
 * @returns The decode check, failed on an empty sample or any decoding error.
 */
export async function decodeChecks(
  toolkit: MediaToolkit,
  file: string,
  durationSeconds: number,
): Promise<RenderCheck[]> {
  const probes: DecodeProbe[] = []
  for (const point of decodeProbePoints(durationSeconds)) probes.push(await decodeAt(toolkit, file, point))
  const missing = probes.filter(probe => probe.frames < 1)
  const sampleDetail = probes
    .map(probe => `${probe.label} ${probe.seconds.toFixed(3)}s 解出 ${String(probe.frames)} 帧`
      + (probe.error === '' ? '' : `（${probe.error}）`))
    .join('；')
  if (missing.length > 0) {
    return [verdict('decode_probe', 'failure', false, sampleDetail,
      '按时间抽帧解不出画面：成片在自己的时长范围内就断了（容器时长/帧率/码率此时仍然正常）。'
      + '这通常来自手写滤镜链把 fps 放在 subtitles 之前，字幕滤镜会把时间基准锚回源帧率。'
      + '请重跑 render（必要时加 force=true 清缓存），并确认烧录链最后按交付帧率使用 fps 与 setpts。')]
  }
  const full = await toolkit.channel.run(toolkit.ffmpeg, [
    '-v', 'error', '-xerror', '-i', file, '-map', '0:v:0', '-map', '0:a:0', '-f', 'null', '-',
  ])
  const diagnostic = full.stderr.trim().slice(0, 400)
  const valid = full.code === 0 && diagnostic === ''
  const fullDetail = valid ? '全片音画解码通过' : `全片音画解码失败（${diagnostic || `退出码 ${full.code}`}）`
  return [verdict('decode_probe', 'failure', valid, `${sampleDetail}；${fullDetail}`,
    '请检查对应分包的编码、声道与采样率，统一参数后重新拼接或渲染，再验证交付文件。')]
}

/**
 * Judge whether every subtitle cue is burned inside the picture.
 * @param cues - The installed subtitles.
 * @param bodyEndSeconds - Where the body ends; the ending carries no dialogue.
 * @param measuredSeconds - The delivered file's measured duration.
 * @returns The bounds check, plus a warning when the subtitle carries no cue at all.
 */
export function subtitleChecks(
  cues: readonly SubtitleCue[],
  bodyEndSeconds: number,
  measuredSeconds: number,
): RenderCheck[] {
  const outside = cues.filter(cue => cue.startSeconds < 0
    || cue.endSeconds < cue.startSeconds
    || cue.endSeconds > bodyEndSeconds + CUE_TOLERANCE_SECONDS
    || cue.endSeconds > measuredSeconds + CUE_TOLERANCE_SECONDS)
  const detail = outside.length === 0
    ? `${String(cues.length)} 条字幕都在 0–${bodyEndSeconds.toFixed(3)}s 之内`
    : outside.map(cue => `第 ${String(cue.index)} 条 ${cue.startSeconds.toFixed(3)}–${cue.endSeconds.toFixed(3)}s`).join('；')
  return [
    verdict('subtitle_bounds', 'failure', outside.length === 0, detail,
      `字幕必须落在 0–${bodyEndSeconds.toFixed(3)}s（body_end）之内，片尾不承载台词。`
      + '请修正这些 cue 的起止时间后重跑 render。'),
    verdict('subtitle_present', 'warning', cues.length > 0,
      `实测 ${String(cues.length)} 条字幕`,
      '字幕文件里没有任何 cue。若这集确实没有台词请忽略；否则请检查 SRT 的时间行与空行格式。'),
  ]
}

/** Report exact output bans and current selected-source risks, without certifying historical output sources. */
async function videoBanChecks(input: VerifyInput, shots: readonly number[]): Promise<RenderCheck[]> {
  try {
    const bans = (await readVideoBans(input.project)).filter(row => row.banned)
    if (bans.length === 0) return []
    const paths = episodePaths(input.project, input.episode)
    const files = [input.output, ...shots.map(shot => resolve(paths.videoDir, shotFileName(shot)))]
    const affected: string[] = []
    for (const file of files) {
      if (!await pathExists(file)) continue
      const hash = await fileSha256(file)
      const ban = bans.find(row => row.sha256 === hash)
      if (ban !== undefined) affected.push(`${file === input.output ? '输出版本已禁用' : '当前选片含禁用素材，已有输出需复核'}：`
        + `${file} [${hash}] labels=${ban.labels.join('、')} reason=${ban.reason}`)
    }
    return [verdict('video_bans', 'failure', affected.length === 0,
      affected.length > 0 ? affected.join('；') : '当前可读输出与选片未命中禁用 SHA256；未确认历史输出的原源映射。',
      '请更换禁用版本后重新准备和渲染，或经用户同意解除禁用；解除禁用不代表审核通过。已有文件未删除。')]
  } catch (error) {
    return [verdict('video_bans', 'failure', false, String(error), '请修复禁用清单或文件读取问题后重新检查；已有文件未删除。')]
  }
}

/**
 * Check the delivery against the record of what was rendered and checked.
 *
 * A render receipt binds its episode, output location, and reviewed file bytes.
 * @param input - The resolved verify call.
 * @param recorded - The sidecar of this output, if present.
 * @returns The source record verdict for this delivery.
 */
async function sourceRecordCheck(input: VerifyInput, recorded: DeliverySourceRecord | undefined): Promise<RenderCheck> {
  if (recorded === undefined) {
    return verdict('output_source_record', 'warning', false,
      `这份成片没有来源清单（${sourceRecordPathFor(input.output)} 不存在）`,
      '无法证明当前文件就是当初检查过的那个。请重跑 render（它会写出清单），'
      + '再对此文件跑 verify；在那之前不要把这份成片的检查结论当作对当前文件生效。')
  }
  const current = await fileSha256(input.output)
  const recordedEpisode = typeof recorded.episode === 'string' && recorded.episode.length > 0 ? recorded.episode : undefined
  const recordedPath = typeof recorded.output.path === 'string' && isAbsolute(recorded.output.path) ? recorded.output.path : undefined
  const mismatches: string[] = []
  if (recordedEpisode !== undefined && recordedEpisode !== input.episode) {
    mismatches.push(`集号 ${recordedEpisode} 与当前 ${input.episode} 不符`)
  }
  if (recordedPath !== undefined && relative(recordedPath, input.output) !== '') {
    mismatches.push(`输出路径 ${recordedPath} 与当前 ${input.output} 不符`)
  }
  if (mismatches.length > 0) {
    return verdict('output_source_record', 'failure', false, `来源清单的${mismatches.join('，')}`,
      '请为当前集和当前输出路径核对原始渲染记录。续跑需要与当前集及输出一致的记录。')
  }
  if (current === recorded.output.sha256 && (recordedEpisode === undefined || recordedPath === undefined)) {
    return verdict('output_source_record', 'warning', false, '来源清单缺少有效集号或绝对输出路径。',
      '可以继续查看技术检查结果。自动续跑复用需要为当前集和输出重新生成来源清单。')
  }
  return verdict('output_source_record', 'failure', current === recorded.output.sha256,
    `清单记录 ${recorded.rendered_at} 渲染的 sha256=${recorded.output.sha256.slice(0, 16)}…，`
    + `当前文件 sha256=${current.slice(0, 16)}…`,
    '成片字节与来源清单不符：同一路径上的文件已经被换过，清单里那些检查与审核不再对应当前文件。'
    + '请对当前文件重新跑 render 与审核，不要用旧结论交付。')
}

const sourcePictureBindings = z.array(z.object({ shot: z.number().int().positive(), sha256: z.hash('sha256') }))

async function matchesPreparedPicture(path: string, sha256: string): Promise<boolean> {
  return relative(path, await realpath(path)) === '' && (await stat(path)).isFile() && await fileSha256(path) === sha256
}

/** Measure the prepared file only while its current bytes still match the delivery's source digest. */
async function readPreparedPicture(input: VerifyInput, shot: number, sha256: string): Promise<SourcePictureObservation> {
  try {
    const { videoDir } = episodePaths(await realpath(input.project), input.episode)
    const path = resolve(videoDir, shotFileName(shot))
    if (!await matchesPreparedPicture(path, sha256)) return { shot }
    const picture = firstStreamOfType(await probeMedia(input.toolkit, path), 'video')
    if (!await matchesPreparedPicture(path, sha256)) return { shot }
    return { shot, width: picture?.width ?? 0, height: picture?.height ?? 0 }
  } catch {
    return { shot }
  }
}

/** The output dimensions say nothing about the prepared shots it consumed. */
async function sourcePictureCheck(input: VerifyInput, shots: readonly number[], videos: unknown, minimum: number): Promise<RenderCheck> {
  const parsed = sourcePictureBindings.safeParse(videos)
  const digests = new Map(parsed.data?.map(row => [row.shot, row.sha256]))
  const selectedShots = new Set(shots)
  const bound = parsed.success && digests.size === parsed.data.length && digests.size === selectedShots.size
    && /^\d{2,}$/u.test(input.episode)
  const sources: SourcePictureObservation[] = []
  for (const shot of selectedShots) {
    const sha256 = bound ? digests.get(shot) : undefined
    sources.push(sha256 === undefined ? { shot } : await readPreparedPicture(input, shot, sha256))
  }
  const result = summarizeSourcePictureResolution(sources, minimum)
  return verdict('source_picture_resolution', 'warning', result.ok, result.detail,
    '请核对当前成片对应的入剪文件和来源记录。可检查本集同镜头已有的高分辨率来源。')
}

/** Everything one `verify` call needs. */
export interface VerifyInput {
  /** The binaries and channel to use, or a stub in tests. */
  readonly toolkit: MediaToolkit
  /** The deployment-varying choices this verify resolves. */
  readonly settings: RenderSettings
  /** Absolute project root. */
  readonly project: string
  /** Two-digit episode number. */
  readonly episode: string
  /** Absolute path of the delivered file to check. */
  readonly output: string
  /** Absolute path of the timeline the delivery claims to follow. */
  readonly timelinePath: string
  /** Absolute path of the subtitle the delivery claims to burn. */
  readonly subtitleSrt: string
}

/**
 * Check one delivered file against its timeline and its subtitle.
 * @param input - The resolved call.
 * @returns The canonical result; every failed check carries its own Chinese repair instruction.
 * @throws {Error} When the delivered file cannot be probed or a detection pass fails.
 */
export async function verifyEpisode(input: VerifyInput): Promise<DramaRenderReport> {
  const timeline = await readTimeline(input.timelinePath, input.settings.enforceSubtitleVisual)
  const policy = await resolveDeliveryPolicy(
    input.project, timeline.delivery, input.settings.defaultSubtitleVisual, input.settings.enforceSubtitleVisual,
    input.settings.landscapeSubtitleVisual,
  )
  assertBodyOnlyAnimation(timeline, policy)
  const expectedDurationSeconds = Number((timeline.bodyEndSeconds + policy.endingSeconds).toFixed(6))
  const probed = await probeMedia(input.toolkit, input.output)
  const media = mediaFactsOf(probed)
  const black = await detectBlackSegments(input.toolkit, input.output, media.durationSeconds)
  const silence = await detectSilenceSegments(input.toolkit, input.output, media.durationSeconds)
  const cues = await readSubtitleCues(input.subtitleSrt)
  const layout = policy.delivery.subtitle_visual?.schema_version === 1
    ? await measureSubtitleLayout({ toolkit: input.toolkit,
      settings: deliveryRenderSettings(input.settings, policy.delivery), delivery: policy.delivery,
      cues, directory: episodePaths(input.project, input.episode).cacheDir })
    : undefined
  const shots = timeline.clips.map(clip => clip.shot)
  const checks: RenderCheck[] = [
    ...(layout === undefined ? [] : subtitleVisualChecks(layout.report)),
    ...deliveryChecks(media, expectedDurationSeconds, policy.delivery),
    ...avStreamClockChecks(probed, timeline.bodyEndSeconds),
    ...await decodeChecks(input.toolkit, input.output, media.durationSeconds),
    ...await videoBanChecks(input, shots),
    verdict('black_frames', 'failure', longestSeconds(black) < BLACK_FAILURE_SECONDS,
      describeSegments(black),
      `检出持续 ${String(BLACK_FAILURE_SECONDS)} 秒以上的黑场。`
      + '请检查对应时间点的源镜头是否本身是黑场或丢帧，修好素材后重跑 render。'),
    verdict('fade_to_black', 'warning', longestSeconds(black) < BLACK_WARNING_SECONDS,
      describeSegments(black),
      `检出持续 ${String(BLACK_WARNING_SECONDS)} 秒以上的黑场，未达失败线但值得确认画面对不对。`),
    verdict('silence', 'failure', longestSeconds(silence) < SILENCE_FAILURE_SECONDS,
      describeSegments(silence),
      `检出持续 ${String(SILENCE_FAILURE_SECONDS)} 秒以上的静音。`
      + '请检查整集原声是否缺段（audio/<集>.wav 是否由 prepare 完整拼出），修好后重跑 render。'),
    verdict('long_pauses', 'warning', longestSeconds(silence) < SILENCE_WARNING_SECONDS,
      describeSegments(silence),
      `检出持续 ${String(SILENCE_WARNING_SECONDS)} 秒以上的静音，未达失败线但值得确认是否符合这集的节奏。`),
    ...subtitleChecks(cues, timeline.bodyEndSeconds, media.durationSeconds),
  ]
  const recorded = await readSourceRecord(sourceRecordPathFor(input.output))
  const sourceRecord = await sourceRecordCheck(input, recorded)
  checks.push(sourceRecord)
  const minimum = policy.delivery.min_source_short_edge_px
  if (minimum !== undefined) {
    const videos = recorded?.delivery_inputs?.videos
    checks.push(await sourcePictureCheck(input, shots, sourceRecord.ok ? videos : undefined, minimum))
  }
  const sources = new Map<number, string>()
  const reportInput: ReportInput = {
    method: 'verify',
    ...(layout === undefined ? {} : { subtitleLayout: layout.report }),
    project: input.project,
    episode: input.episode,
    timeline,
    sources,
    expectedDurationSeconds,
    written: [...layout?.written ?? []],
    output: input.output,
    encoder: '',
    gpuRequested: false,
    gpuUsed: false,
    encoderFallbackReason: '',
    encodedShots: [],
    reusedShots: [],
    tailFrame: NO_TAIL_FRAME,
    media,
    checks,
    warnings: [...policy.warnings, ...layout?.warnings ?? []],
    logPath: '',
  }
  return buildReport(reportInput)
}
