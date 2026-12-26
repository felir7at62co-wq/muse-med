/** Read-only comparison of a delivered episode and the local references selected for it. */
import { lstat, readFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { inspectEpisodeFile, stageEpisodeFile, type EpisodeFileFact } from './episode-render-inputs.ts'
import { inPrivateFolder, refuseLinks } from './muse-cut-files.ts'
import { probeVideo } from './muse-cut-preview.ts'
import { MediaRunError, runMedia, type RunBounds } from './muse-cut-run.ts'
import { audioChecks, SAMPLE_RATE } from './production-media-sound.ts'
import { pictureChecks, FRAME_BYTES, FRAME_RATE, FRAME_SIZE } from './production-media-picture.ts'

/** The caller authorizes each input under the workspace and owns the executable paths. */
export interface ProductionMediaInput {
  readonly root: string
  readonly file: string
  /** Optional SRT or ASS target. Without a target the subtitle timing stays unverified. */
  readonly subtitles?: string
  /** A reference clip played once at its native speed or stretched across the ending. */
  readonly endingEffect?: string
  /** Sound starting at the beginning of the ending. Omission leaves its identity unverified. */
  readonly endingAudio?: string
  /** Complete music cues in playback order. Omission leaves music unverified. */
  readonly music?: readonly string[]
  /** Cue count from the task or edit plan, independent of the files supplied for comparison. */
  readonly expectedMusicCount?: number
  /** Duration of the final hold. Zero means body only. Omission leaves the ending undecided. */
  readonly endingSeconds?: number
  /** Trusted local programs. If omitted the Host uses ffmpeg and ffprobe on its search path. */
  readonly ffmpeg?: string
  readonly ffprobe?: string
  /** The caller can stop capture and decoding. The overall deadline also applies without a caller signal. */
  readonly signal?: AbortSignal
  /** Overall time budget including copying and final validation. Defaults to 90 seconds. */
  readonly timeoutMs?: number
}

/** Evidence for one measurable property of the decoded file. */
export interface ProductionMediaCheck {
  readonly id: 'media' | 'audio' | 'subtitles' | 'ending' | 'ending-freeze' | 'ending-effect' | 'ending-audio' | 'music'
  readonly status: 'pass' | 'fail' | 'review'
  readonly evidence: string
  readonly advice: string
}

/** The aggregate status covers only the listed observations, excluding creative and listening judgments. */
export interface ProductionMediaReport {
  readonly status: ProductionMediaCheck['status']
  readonly sha256: string
  readonly durationMs: number
  readonly width: number
  readonly height: number
  readonly references: readonly { readonly role: string; readonly sha256: string }[]
  readonly checks: readonly ProductionMediaCheck[]
  readonly manualReview: readonly string[]
}

/**
 * A measured discrepancy takes precedence over any remaining open items.
 * @param checks - Individual file and reference observations.
 * @returns The technical verdict, leaving creative acceptance to the reviewer.
 */
export function productionStatus(checks: readonly Pick<ProductionMediaCheck, 'status'>[]): ProductionMediaCheck['status'] {
  if (checks.some(item => item.status === 'fail')) return 'fail'
  return checks.length && checks.every(item => item.status === 'pass') ? 'pass' : 'review'
}

const formats = new Map([
  ['.mp4', 'mov'], ['.mov', 'mov'], ['.m4a', 'mov'], ['.wav', 'wav'], ['.mp3', 'mp3'],
  ['.flac', 'flac'], ['.ogg', 'ogg'], ['.aac', 'aac'], ['.srt', 'srt'], ['.ass', 'ass'],
])

interface Capture {
  role: string
  format: string
  source: EpisodeFileFact
  copy: EpisodeFileFact
}

async function captureFiles(input: ProductionMediaInput, directory: string, signal: AbortSignal) {
  const files: Capture[] = []
  let remaining = 4 * 1024 ** 3
  if (!isAbsolute(input.root) || /^[/\\]{2}/u.test(input.root) || !(await lstat(resolve(input.root))).isDirectory()) {
    throw new HarnessError('请选择已授权工作区的实际目录。', 'MEDIA_REVIEW_PATH')
  }
  const root = await realpath(input.root)
  async function take(name: string, role: string): Promise<Capture> {
    const path = resolve(root, relative(input.root, resolve(input.root, name)))
    const suffix = extname(path).toLowerCase()
    const format = formats.get(suffix)
    const script = role === 'subtitles'
    const localName = process.platform === 'win32' ? name.replace(/^[a-z]:[\\/]/iu, '') : name
    if (!format || script !== (format === 'srt' || format === 'ass')
      || ((role === 'film' || role === 'effect') && !['.mov', '.mp4'].includes(suffix))
      || localName.includes(':') || /^[/\\]{2}/u.test(name)) {
      throw new HarnessError('请使用工作区内的本地成片、音频或 SRT、ASS 字幕文件。', 'MEDIA_REVIEW_PATH')
    }
    await refuseLinks(root, path)
    const stat = await lstat(path)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > remaining || (script && stat.size > 1024 ** 2)) {
      throw new HarnessError('请使用常规独立文件。字幕须在 1 MiB 内，全部输入须在 4 GiB 内。', 'MEDIA_REVIEW_INPUT')
    }
    const source = await inspectEpisodeFile(path, signal)
    const copy = await stageEpisodeFile(source, join(directory, role + suffix), signal)
    remaining -= copy.bytes
    const captured = { role, format, source, copy }
    files.push(captured)
    return captured
  }
  const film = await take(input.file, 'film')
  const script = input.subtitles === undefined ? undefined : await take(input.subtitles, 'subtitles')
  const effect = input.endingEffect === undefined ? undefined : await take(input.endingEffect, 'effect')
  const sound = input.endingAudio === undefined ? undefined : await take(input.endingAudio, 'sound')
  const music: Capture[] = []
  for (const name of input.music ?? []) music.push(await take(name, 'music-' + String(music.length + 1)))
  return { root, film, script, effect, sound, music, files }
}

function decoderEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL']) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  return env
}

const FRAME_LIMIT = 96 * 1024 ** 2
const PCM_LIMIT = 8 * 1024 ** 2

async function inspect(input: ProductionMediaInput, directory: string, signal: AbortSignal,
  timeoutMs: number): Promise<ProductionMediaReport> {
  const { root, film, script, effect, sound, music, files } = await captureFiles(input, directory, signal)
  const ffprobe = input.ffprobe ?? 'ffprobe'
  const limits: RunBounds = { env: decoderEnvironment(), signal, timeoutMs }
  const ending = input.endingSeconds ?? 0
  const video = await probeVideo(film.copy.path, ffprobe, limits)
  if (!video.width || !video.height || video.durationMs * FRAME_RATE * FRAME_BYTES > FRAME_LIMIT * 1000) {
    throw new HarnessError('未找到可解码画面，或时长超出单集核验上限。请检查文件并按集核验。', 'MEDIA_REVIEW_VIDEO')
  }
  const source = (item: Capture) => ['-protocol_whitelist', 'file', '-f', item.format, '-i', item.copy.path]
  const decode = async (item: Capture, args: string[], stdoutBytes: number) => await runMedia(input.ffmpeg ?? 'ffmpeg',
    ['-nostdin', '-v', 'error', '-xerror', '-threads', '1', ...source(item), ...args, 'pipe:1'], { ...limits, stdoutBytes })
  const audio = async (item: Capture): Promise<Int16Array> => {
    const bytes = await decode(item, ['-map', '0:a:0', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le'], PCM_LIMIT)
    return new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2)
  }
  const frames = async (item: Capture, fps: number) => await decode(item, ['-map', '0:v:0', '-vf',
    `fps=${fps},scale=${FRAME_SIZE}:${FRAME_SIZE}:flags=area`, '-pix_fmt', 'gray',
    ...(item === film ? [] : ['-frames:v', String(Math.ceil(ending * FRAME_RATE))]), '-f', 'rawvideo'], FRAME_LIMIT)
  const picture = await frames(film, FRAME_RATE)
  const soundtrack = video.hasAudio ? await audio(film) : new Int16Array()
  const track = (await runMedia(ffprobe, ['-v', 'error', '-select_streams', 's:0', '-show_entries', 'stream=codec_name',
    '-of', 'csv=p=0', ...source(film)], { ...limits, stdoutBytes: 1024 })).toString().trim()
  const embedded = ['mov_text', 'subrip', 'ass'].includes(track)
    ? (await decode(film, ['-map', '0:s:0', '-f', 'srt'], 1024 ** 2)).toString() : undefined
  const overlays: Buffer[] = []
  if (effect && ending > 0) {
    const reference = await probeVideo(effect.copy.path, ffprobe, limits)
    overlays.push(await frames(effect, FRAME_RATE))
    if (Math.abs(reference.durationMs - ending * 1000) > 1000 / FRAME_RATE) {
      overlays.push(await frames(effect, FRAME_RATE * ending * 1000 / reference.durationMs))
    }
  }
  const score: Int16Array[] = []
  for (const item of music) score.push(await audio(item))
  const body = video.durationMs / 1000 - ending
  const endingSound = sound && ending > 0 ? await audio(sound) : undefined
  const frameCount = picture.length / FRAME_BYTES
  const clockOk = body > 0 && frameCount > 0 && Math.abs(frameCount / FRAME_RATE - video.durationMs / 1000) <= 0.16
  const checks: ProductionMediaCheck[] = [{
    id: 'media', status: clockOk ? 'pass' : 'fail',
    evidence: `${video.width}×${video.height}，时长 ${video.durationMs} ms，按 ${FRAME_RATE} 帧/秒解码得到 ${frameCount} 帧。`,
    advice: clockOk ? '按项目约定复核画幅。' : '请核对有效画面、时长和片尾起点后重新导出。',
  }, ...pictureChecks(picture, overlays, body, ending, script ? await readFile(script.copy.path, 'utf8') : undefined, track, embedded),
  ...await audioChecks(soundtrack, score, endingSound, body, ending, signal, input.expectedMusicCount)]
  if (input.endingSeconds === undefined) checks.push({
    id: 'ending', status: 'review', evidence: '未指定片尾范围，未核对定格、画面特效和片尾音效。',
    advice: '请按剪辑要求提供片尾时长，仅交正文时填 0。',
  })
  for (const { source: original, copy } of [...files].reverse()) {
    for (const file of [copy, original]) {
      await refuseLinks(file === copy ? directory : root, file.path)
      if ((await lstat(file.path)).nlink !== 1 || (await inspectEpisodeFile(file.path, signal)).sha256 !== file.sha256) {
        throw new HarnessError('核验期间文件已变化，请对新版本重新核验。', 'MEDIA_REVIEW_CHANGED')
      }
    }
  }
  return {
    status: productionStatus(checks), sha256: film.source.sha256, checks,
    durationMs: video.durationMs, width: video.width, height: video.height,
    references: files.slice(1).map(item => ({ role: item.role, sha256: item.source.sha256 })),
    manualReview: ['逐句核对字幕文字和对白同步。', '实听台词清晰度、配乐听感和衔接。', '逐镜核对剧情、画面和交付要求。'],
  }
}

/**
 * Decode an MP4 or MOV file and compare its content with individually authorized local inputs.
 * @param input - Paths under a trusted workspace, reference assets and Host decoder settings.
 * @returns Checks bound to the delivered bytes. Missing references leave the relevant comparisons open.
 * @throws A coded error if capture, decoding or stability checks fail. Cancellation propagates after child exit and private cleanup.
 */
export async function verifyProductionMedia(input: ProductionMediaInput): Promise<ProductionMediaReport> {
  const timeoutMs = input.timeoutMs ?? 90_000
  const ending = input.endingSeconds
  const count = input.expectedMusicCount
  if (count !== undefined && (!Number.isSafeInteger(count) || count < 1 || count > 8)) {
    throw new HarnessError('预期配乐段数须为 1–8 的整数，未知时留空。', 'INVALID_ARGS')
  }
  if (ending !== undefined && ending !== 0 && (!Number.isFinite(ending) || ending < 0.5 || ending > 15)
    || ending === 0 && (input.endingEffect !== undefined || input.endingAudio !== undefined) || (input.music?.length ?? 0) > 8
    || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new HarnessError('请提供 0.5–15 秒的片尾或仅正文（0 秒，不附片尾参考）、最多 8 段配乐和有效超时。', 'INVALID_ARGS')
  }
  const timer = AbortSignal.timeout(timeoutMs)
  const signal = input.signal ? AbortSignal.any([timer, input.signal]) : timer
  try {
    signal.throwIfAborted()
    return await inPrivateFolder(await realpath(tmpdir()), async dir => await inspect(input, dir, signal, timeoutMs))
  } catch (error) {
    input.signal?.throwIfAborted()
    if (timer.aborted) throw new HarnessError('成片核验超时，请分集检查。', 'MEDIA_REVIEW_TIMEOUT', { cause: error })
    if (error instanceof MediaRunError) throw new MediaRunError('媒体读取失败。请核对本地解码器、文件内容及音视频流。', error.code, { cause: error })
    if (error instanceof HarnessError) throw error
    throw new HarnessError('无法安全读取，或文件在核验期间发生变化。请检查工作区内的文件和引用后重试。', 'MEDIA_REVIEW_INPUT', { cause: error })
  }
}
