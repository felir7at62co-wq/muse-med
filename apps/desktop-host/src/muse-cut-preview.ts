/**
 * What the timeline of the edit card draws on a clip: a strip of small frames of the video and the peaks of its sound.
 *
 * The strip is one JPEG per video file, frames side by side from the first to the last, which the timeline places by the point of the
 * file a clip starts at, so trimming or moving a clip needs no new strip; a segment that was made again is a new file and gets its own.
 * Both are made with ffmpeg on the first request and kept in `exports/cut/.preview`, under a name that holds the file's path, size and
 * time, so a changed file is made again. ffmpeg writes both to its standard output and the host writes the files, since ffmpeg would
 * follow a link the Bot put at a name in the project.
 *
 * @module
 */
import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { readFileSafely, writeFileSafely } from './muse-cut-files.ts'
import { runMedia, type RunBounds } from './muse-cut-run.ts'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** What the strip and the peaks are made from. */
export interface Probe {
  readonly durationMs: number
  readonly width: number
  readonly height: number
  readonly hasAudio: boolean
  /** Duration of the video stream when the container supplies it. */
  readonly videoDurationMs?: number
  /** Duration of the first audio stream when the container supplies it. */
  readonly audioDurationMs?: number
}

/** How the frames of a strip are taken. */
export interface StripPlan {
  /** Time between two frames. */
  readonly intervalMs: number
  /** Number of frames side by side. */
  readonly count: number
  /** Height of one frame in pixels; the width follows the picture. */
  readonly tileHeight: number
}

/** The ffmpeg and ffprobe to use, where the finished files are kept, and the jobs that are running. */
export interface PreviewTools {
  readonly ffmpeg: string
  readonly ffprobe: string
  /** The project folder; the files are written below it and never through a link. */
  readonly root: string
  readonly cacheDirectory: string
  /** Jobs that run now, by the file they make, so a second request for it waits for the first. One map for each plugin. */
  readonly running: Map<string, Promise<unknown>>
  /** Stops every job, when the plugin goes away. */
  readonly signal?: AbortSignal | undefined
  /** Longest one ffmpeg or ffprobe run may take. */
  readonly timeoutMs: number
}

/** Peaks of the sound as the timeline reads them. */
export interface Waveform {
  readonly peaks: readonly number[]
  readonly peaksPerSecond: number
  readonly durationMs: number
}

/** Height of the part of a clip that shows frames (62% of a clip about 50 pixels high), which the frames are made for. */
const DISPLAY_HEIGHT = 31
/** Pixels per second of the timeline at its usual zoom; a frame shown at this zoom has the shape of the picture. */
const USUAL_PIXELS_PER_SECOND = 40
const TILE_HEIGHT = 64
const MIN_INTERVAL_MS = 300
const MAX_INTERVAL_MS = 1500
const MAX_TILES = 1500
const PEAKS_PER_SECOND = 50
const SAMPLE_RATE = 8000
const MAX_AUDIO_BYTES = 128 * 1024 * 1024
/** Widest a JPEG may be, with some room (the format allows 65535). */
const MAX_STRIP_WIDTH = 60_000
/** Largest strip kept: 60000 by 64 pixels of JPEG is far below it. */
const MAX_STRIP_BYTES = 32 * 1024 * 1024
/** Largest answer of ffprobe kept. */
const MAX_PROBE_BYTES = 4 * 1024 * 1024

/**
 * Decide how many frames a strip has and how far apart they are.
 * @param probe - The video.
 * @returns A frame about as wide as it is shown at the usual zoom, at most {@link MAX_TILES} of them.
 */
export function stripPlan(probe: Pick<Probe, 'durationMs' | 'width' | 'height'>): StripPlan {
  const aspect = probe.height > 0 ? probe.width / probe.height : 9 / 16
  const wanted = Math.round(DISPLAY_HEIGHT * aspect / USUAL_PIXELS_PER_SECOND * 1000)
  const most = Math.max(1, Math.min(MAX_TILES, Math.floor(MAX_STRIP_WIDTH / Math.max(1, TILE_HEIGHT * aspect))))
  const intervalMs = Math.max(Math.min(Math.max(wanted, MIN_INTERVAL_MS), MAX_INTERVAL_MS), Math.ceil(probe.durationMs / most))
  return { intervalMs, count: Math.max(1, Math.ceil(probe.durationMs / intervalMs)), tileHeight: TILE_HEIGHT }
}

/**
 * The loudest sample of each stretch of a sound.
 * @param samples - Signed 16-bit mono samples.
 * @param sampleRate - Samples per second.
 * @param perSecond - Peaks per second of sound.
 * @returns Values from 0 to 1, rounded to three decimals.
 */
export function peaksOf(samples: Int16Array, sampleRate: number, perSecond: number): number[] {
  const step = Math.max(1, Math.round(sampleRate / perSecond))
  const peaks: number[] = []
  for (let start = 0; start < samples.length; start += step) {
    let loudest = 0
    for (let at = start; at < Math.min(samples.length, start + step); at += 1) loudest = Math.max(loudest, Math.abs(samples[at] ?? 0))
    peaks.push(Math.round(Math.min(1, loudest / 32768) * 1000) / 1000)
  }
  return peaks
}

/**
 * Read the length, size and sound of a video.
 * @param file - The video, an mp4 or mov file; ffprobe reads it as that format from the disk only.
 * @param ffprobe - The ffprobe executable.
 * @param limits - What stops it and its time limit.
 * @returns The probe.
 * @throws When ffprobe cannot read the file or it has no length.
 */
export async function probeVideo(file: string, ffprobe: string, limits: RunBounds): Promise<Probe> {
  const entries = 'format=duration:stream=codec_type,width,height,duration'
  const args = ['-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov', '-show_entries', entries, '-of', 'json', file]
  const parsed: unknown = JSON.parse((await runMedia(ffprobe, args, { ...limits, stdoutBytes: MAX_PROBE_BYTES })).toString())
  const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {})
  const document = record(parsed)
  const streams = Array.isArray(document['streams']) ? document['streams'].map(record) : []
  const video = streams.find(stream => stream['codec_type'] === 'video')
  const audio = streams.find(stream => stream['codec_type'] === 'audio')
  const seconds = Number(record(document['format'])['duration'])
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('读不出这个视频的时长')
  const size = (value: unknown): number => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0)
  const duration = (stream: Record<string, unknown> | undefined): number | undefined => {
    const value = Number(stream?.['duration'])
    return Number.isFinite(value) && value > 0 ? Math.round(value * 1000) : undefined
  }
  const videoDurationMs = duration(video)
  const audioDurationMs = duration(audio)
  return {
    durationMs: Math.round(seconds * 1000), width: size(video?.['width']), height: size(video?.['height']), hasAudio: audio !== undefined,
    ...videoDurationMs === undefined ? {} : { videoDurationMs }, ...audioDurationMs === undefined ? {} : { audioDurationMs },
  }
}

/** The name the finished files of one video are kept under: it changes when the path, the size or the time of the file does. */
async function keyOf(file: string): Promise<string> {
  const info = await stat(file)
  return createHash('sha1').update(`v1|${file}|${String(info.size)}|${String(info.mtimeMs)}`).digest('hex').slice(0, 20)
}

/** Run a job once for a name; a second request while it runs waits for the same one. */
async function once<T>(tools: PreviewTools, name: string, job: () => Promise<T>): Promise<T> {
  const running = (tools.running.get(name) ?? job().finally(() => { tools.running.delete(name) })) as Promise<T>
  tools.running.set(name, running)
  return await running
}

/**
 * The strip of frames of a video.
 * @param file - Absolute path of the video.
 * @param tools - ffmpeg, ffprobe and the folder the strips are kept in.
 * @returns The JPEG; made now when it is not kept yet.
 */
export async function filmstripOf(file: string, tools: PreviewTools): Promise<Buffer<ArrayBuffer>> {
  const target = join(tools.cacheDirectory, `${await keyOf(file)}.strip.jpg`)
  const kept = await readFileSafely(tools.root, target)
  if (kept !== undefined) return kept
  return await once(tools, target, async () => {
    const plan = stripPlan(await probeVideo(file, tools.ffprobe, tools))
    const jpeg = await runMedia(tools.ffmpeg, [
      '-nostdin', '-hide_banner', '-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov', '-i', file, '-an',
      '-vf', `fps=1000/${String(plan.intervalMs)},scale=-2:${String(plan.tileHeight)},tile=${String(plan.count)}x1`,
      '-frames:v', '1', '-q:v', '7', '-c:v', 'mjpeg', '-f', 'image2pipe', 'pipe:1',
    ], { ...tools, stdoutBytes: MAX_STRIP_BYTES })
    if (jpeg.length === 0) throw new Error('ffmpeg 没有做出缩略图')
    await writeFileSafely(tools.root, target, jpeg)
    return jpeg
  })
}

/**
 * The peaks of the sound of a video.
 * @param file - Absolute path of the video.
 * @param tools - ffmpeg, ffprobe and the folder the peaks are kept in.
 * @returns The peaks, empty when the video has no sound, with the length of the video, which the timeline needs to place the strip.
 */
export async function waveformOf(file: string, tools: PreviewTools): Promise<Waveform> {
  const target = join(tools.cacheDirectory, `${await keyOf(file)}.wave.json`)
  const kept = await readFileSafely(tools.root, target)
  const keptWaveform = kept === undefined ? undefined : waveformFrom(parsedOrNothing(kept.toString('utf8')))
  if (keptWaveform !== undefined) return keptWaveform
  return await once(tools, target, async () => {
    const probe = await probeVideo(file, tools.ffprobe, tools)
    const peaks = probe.hasAudio
      ? await runMedia(tools.ffmpeg, ['-nostdin', '-hide_banner', '-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov', '-i', file, '-vn', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', 'pipe:1'], { ...tools, stdoutBytes: MAX_AUDIO_BYTES })
        .then((bytes) => {
          const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length - (bytes.length % 2))
          return peaksOf(new Int16Array(copy), SAMPLE_RATE, PEAKS_PER_SECOND)
        })
      : []
    const waveform: Waveform = { peaks, peaksPerSecond: PEAKS_PER_SECOND, durationMs: probe.durationMs }
    await writeFileSafely(tools.root, target, JSON.stringify(waveform))
    return waveform
  })
}

/** The peaks kept in a file, or `undefined` when the file is not peaks the host wrote (it lies in the project, where the Bot can write). */
function waveformFrom(value: unknown): Waveform | undefined {
  if (!isRecord(value)) return undefined
  const { peaks, peaksPerSecond, durationMs } = value
  if (!Array.isArray(peaks) || !peaks.every((peak): peak is number => typeof peak === 'number' && peak >= 0 && peak <= 1)) return undefined
  if (typeof peaksPerSecond !== 'number' || typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs <= 0) return undefined
  return { peaks, peaksPerSecond, durationMs }
}

/** The value of a kept file, or `undefined` when it is not JSON: the file lies in the project, where anything may be written. */
function parsedOrNothing(text: string): unknown {
  try { return JSON.parse(text) } catch (error) { if (error instanceof SyntaxError) return undefined; throw error }
}
