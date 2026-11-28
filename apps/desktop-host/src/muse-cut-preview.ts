/**
 * What the timeline of the edit card draws on a clip: a strip of small frames of the video and the peaks of its sound.
 *
 * The strip is one JPEG per video file, frames side by side from the first to the last, which the timeline places by the point of the
 * file a clip starts at, so trimming or moving a clip needs no new strip; a segment that was made again is a new file and gets its own.
 * Both are made with ffmpeg on the first request and kept in `exports/cut/.preview`, under a name that holds the file's path, size and
 * time, so a changed file is made again.
 *
 * @module
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { ensureDirectory, putInPlace, stagingOf, writeFileSafely } from './muse-cut-files.ts'

/** What the strip and the peaks are made from. */
export interface Probe {
  readonly durationMs: number
  readonly width: number
  readonly height: number
  readonly hasAudio: boolean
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
  readonly signal?: AbortSignal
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
/** Longest one ffmpeg or ffprobe run for a preview may take. */
const RUN_TIMEOUT_MS = 2 * 60 * 1000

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

function run(program: string, args: readonly string[], signal: AbortSignal | undefined, limit = 4 * 1024 * 1024): Promise<Buffer> {
  return new Promise<Buffer>((done, fail) => {
    const limitSignal = AbortSignal.timeout(RUN_TIMEOUT_MS)
    const child = spawn(program, [...args], { stdio: ['ignore', 'pipe', 'pipe'], signal: signal === undefined ? limitSignal : AbortSignal.any([signal, limitSignal]) })
    const out: Buffer[] = []
    let size = 0
    let tail = ''
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) { child.kill(); return }
      out.push(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => { tail = (tail + chunk.toString()).slice(-1000) })
    child.on('error', fail)
    child.on('close', (code) => {
      if (code === 0 && size <= limit) done(Buffer.concat(out))
      else fail(new Error(size > limit ? 'the output is too large' : `${program} exited with ${String(code)}: ${tail.split('\n').slice(-3).join(' | ')}`))
    })
  })
}

/**
 * Read the length, size and sound of a video.
 * @param file - The video.
 * @param ffprobe - The ffprobe executable.
 * @param signal - Stops it.
 * @returns The probe.
 * @throws When ffprobe cannot read the file or it has no length.
 */
export async function probeVideo(file: string, ffprobe: string, signal?: AbortSignal): Promise<Probe> {
  const entries = 'format=duration:stream=codec_type,width,height'
  const text = (await run(ffprobe, ['-v', 'error', '-show_entries', entries, '-of', 'json', file], signal)).toString()
  const document = JSON.parse(text) as {
    format?: { duration?: string }
    streams?: { codec_type?: string; width?: number; height?: number }[]
  }
  const video = document.streams?.find(stream => stream.codec_type === 'video')
  const seconds = Number(document.format?.duration)
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('读不出这个视频的时长')
  return {
    durationMs: Math.round(seconds * 1000), width: video?.width ?? 0, height: video?.height ?? 0,
    hasAudio: document.streams?.some(stream => stream.codec_type === 'audio') === true,
  }
}

async function exists(path: string): Promise<boolean> {
  return await access(path).then(() => true, () => false)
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
 * @returns The path of the JPEG; made now when it is not there yet.
 */
export async function filmstripOf(file: string, tools: PreviewTools): Promise<string> {
  const target = join(tools.cacheDirectory, `${await keyOf(file)}.strip.jpg`)
  if (await exists(target)) return target
  return await once(tools, target, async () => {
    const plan = stripPlan(await probeVideo(file, tools.ffprobe, tools.signal))
    await ensureDirectory(tools.root, tools.cacheDirectory)
    const staging = `${stagingOf(target)}.jpg`
    await run(tools.ffmpeg, [
      '-nostdin', '-hide_banner', '-v', 'error', '-n', '-protocol_whitelist', 'file', '-f', 'mov', '-i', file, '-an',
      '-vf', `fps=1000/${String(plan.intervalMs)},scale=-2:${String(plan.tileHeight)},tile=${String(plan.count)}x1`,
      '-frames:v', '1', '-q:v', '7', staging,
    ], tools.signal).then(
      () => putInPlace(tools.root, staging, target),
      async (error: unknown) => { await rm(staging, { force: true }); throw error },
    )
    return target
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
  if (await exists(target)) return JSON.parse(await readFile(target, 'utf8')) as Waveform
  return await once(tools, target, async () => {
    const probe = await probeVideo(file, tools.ffprobe, tools.signal)
    const peaks = probe.hasAudio
      ? await run(tools.ffmpeg, ['-nostdin', '-hide_banner', '-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov', '-i', file, '-vn', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', '-'], tools.signal, MAX_AUDIO_BYTES)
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
