/**
 * Export an edited episode as one video: the segments in order, the transitions as ffmpeg `xfade` and `acrossfade`, the
 * subtitle lines and the watermark burned in with the same ASS style the episode renderer uses.
 *
 * It builds the ffmpeg command and does not run it; {@link runExport} does. A transition is centred on the seam between two
 * segments: the segment that ends goes on for half the transition and the one that starts begins half of it early, taken
 * from the source file, so the length of the episode does not change. When the file does not reach that far, the first or
 * the last frame is held.
 *
 * @module
 */
import { spawn } from 'node:child_process'
import { rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { buildAssHeader, deliveryScaleFilter, subtitleBurnFilter, WATERMARK_POSITION, WATERMARK_TEXT, DEFAULT_DELIVERY } from '@deepseek-ai/dsh-tool-episode-render/delivery'
import { ensureDirectory, putInPlace, stagingOf, writeFileSafely } from './muse-cut-files.ts'
import type { CutState, CutTransition, Direction } from './muse-cut-state.ts'

/** The geometry of the delivered video. */
export interface Delivery {
  readonly width: number
  readonly height: number
  readonly fps: number
}

/** What the export needs to know about the machine and the look. */
export interface ExportOptions {
  /** Path of the ffmpeg to run. */
  readonly ffmpeg?: string
  readonly output: string
  /** Where the ASS file is written; beside the output when not given. */
  readonly assPath?: string
  readonly delivery?: Delivery
  /** Fonts for the subtitle lines and the watermark: families and the folder that holds them. */
  readonly fonts: { readonly subtitle: string; readonly watermark: string; readonly dir: string }
  /** False leaves the subtitle lines and the watermark out (an ffmpeg without libass cannot burn them). */
  readonly burn?: boolean
  /** ffmpeg arguments for the encoder; a light software encode when not given. */
  readonly encoder?: readonly string[]
}

/** The command to run and what was decided on the way. */
export interface ExportPlan {
  readonly args: readonly string[]
  /** The ASS file to write before running. */
  readonly ass: string
  readonly assPath: string
  readonly expectedMs: number
  /** The file the video goes to. */
  readonly output: string
  /** Transitions whose look is not exactly OpenChatCut's, with what is lost. */
  readonly notes: readonly string[]
}

const sec = (ms: number): string => (ms / 1000).toFixed(3)

const BY_DIRECTION = (prefix: string) => (direction: Direction): string => `${prefix}${direction}`
/** The `xfade` of each transition type. It is worked out here from the type, never read from the file, as it goes into a filter. */
const XFADE: Readonly<Record<string, string | ((direction: Direction) => string)>> = {
  'cross-dissolve': 'fade', 'dip-to-black': 'fadeblack', flash: 'fadewhite', 'dip-to-color': 'fadeblack',
  'soft-wipe': BY_DIRECTION('smooth'), 'clean-line-wipe': BY_DIRECTION('wipe'), 'whip-pan': BY_DIRECTION('slide'),
  'circle-wipe': 'circleopen', 'anticipation-zoom': 'zoomin', 'organic-dissolve': 'dissolve', 'glitch-cut': 'pixelize',
  'luma-blend': 'fade',
}

/**
 * The `xfade` name of a transition.
 * @param transition - A transition of a cut.
 * @returns The name for its type and direction; a type the table does not know is a cross dissolve.
 */
export function xfadeOf(transition: Pick<CutTransition, 'type' | 'direction'>): string {
  const entry = XFADE[transition.type]
  return typeof entry === 'function' ? entry(transition.direction) : entry ?? 'fade'
}

function assTime(ms: number): string {
  const total = Math.max(0, Math.round(ms / 10))
  const cs = total % 100
  const s = Math.floor(total / 100) % 60
  const m = Math.floor(total / 6000) % 60
  const h = Math.floor(total / 360000)
  return `${String(h)}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
}

/**
 * The ASS file of the cut: the style header of the episode renderer, one dialogue line per placed subtitle piece, and the
 * watermark for the whole episode.
 * @param cut - The cut.
 * @param options - Fonts and delivery.
 * @returns The text of the file.
 */
export function assOf(cut: CutState, options: Pick<ExportOptions, 'fonts' | 'delivery'>): string {
  const fonts = { subtitleFontFamily: options.fonts.subtitle, watermarkFontFamily: options.fonts.watermark }
  const header = buildAssHeader(fonts, options.delivery ?? DEFAULT_DELIVERY, cut.watermark)
  const lines = cut.timelineCues.map(piece => `Dialogue: 0,${assTime(piece.startMs)},${assTime(piece.endMs)},Default,,0,0,0,,${piece.text.replaceAll('\\', '').replaceAll('{', '(').replaceAll('}', ')').replaceAll('\n', '\\N')}`)
  const mark = cut.watermark ? [`Dialogue: 1,${assTime(0)},${assTime(cut.totalMs)},Watermark,,0,0,0,,${WATERMARK_POSITION}${WATERMARK_TEXT}`] : []
  return `${header}${[...lines, ...mark].join('\n')}\n`
}

/**
 * Build the ffmpeg command for a cut.
 * @param cut - The cut, as the card saves it.
 * @param options - The output file, fonts, delivery and the encoder.
 * @returns The arguments, the ASS text, the length to expect and the notes about transitions.
 */
export function buildExportPlan(cut: CutState, options: ExportOptions): ExportPlan {
  const delivery = options.delivery ?? DEFAULT_DELIVERY
  const sources = [...new Set(cut.segments.map(segment => segment.src))]
  const seam = (index: number): { ms: number; xfade: string } | undefined => {
    const into = cut.transitions.find(transition => transition.to === cut.segments[index]?.id
      && transition.from === cut.segments[index - 1]?.id)
    const segment = cut.segments[index]
    const before = cut.segments[index - 1]
    if (into === undefined || segment === undefined || before === undefined) return undefined
    return { ms: Math.min(into.ms, segment.ms, before.ms), xfade: xfadeOf(into) }
  }
  const notes = cut.transitions.filter(transition => transition.fit !== 'exact').map(transition => `${transition.type}: ${transition.fit === 'fallback' ? 'rendered as a dissolve' : 'approximated'} (${transition.xfade})`)
  const scale = deliveryScaleFilter('yuv420p', delivery)
  const parts: string[] = []
  const labels: { v: string; a: string }[] = []
  cut.segments.forEach((segment, index) => {
    const head = seam(index)?.ms ?? 0
    const tail = seam(index + 1)?.ms ?? 0
    const wantedStart = segment.srcInMs - head / 2
    const startMs = Math.max(0, wantedStart)
    const missingHead = startMs - wantedStart
    const lengthMs = segment.ms + head / 2 + tail / 2
    const input = sources.indexOf(segment.src)
    const video = `v${String(index)}`
    const audio = `a${String(index)}`
    parts.push(`[${String(input)}:v]trim=start=${sec(startMs)}:end=${sec(segment.srcOutMs + tail / 2)},setpts=PTS-STARTPTS,`
      + `tpad=start_mode=clone:start_duration=${sec(missingHead)}:stop_mode=clone:stop_duration=${sec(tail / 2 + 1000)},trim=duration=${sec(lengthMs)},setpts=PTS-STARTPTS,`
      + `${scale},fps=${String(delivery.fps)}[${video}]`)
    parts.push(`[${String(input)}:a]atrim=start=${sec(startMs)}:end=${sec(segment.srcOutMs + tail / 2)},asetpts=PTS-STARTPTS,adelay=${String(Math.round(missingHead))}:all=1,`
      + `apad=pad_dur=${sec(tail / 2 + 1000)},atrim=duration=${sec(lengthMs)},asetpts=PTS-STARTPTS,volume=${String(Math.min(4, Math.max(0, segment.volume)))},aresample=48000[${audio}]`)
    labels.push({ v: video, a: audio })
  })
  let accV = labels[0]?.v ?? ''
  let accA = labels[0]?.a ?? ''
  cut.segments.forEach((segment, index) => {
    if (index === 0) return
    const label = labels[index]
    if (label === undefined) return
    const join = seam(index)
    const outV = `m${String(index)}`
    const outA = `n${String(index)}`
    if (join === undefined) {
      parts.push(`[${accV}][${label.v}]concat=n=2:v=1:a=0[${outV}]`)
      parts.push(`[${accA}][${label.a}]concat=n=2:v=0:a=1[${outA}]`)
    } else {
      parts.push(`[${accV}][${label.v}]xfade=transition=${join.xfade}:duration=${sec(join.ms)}:offset=${sec(segment.startMs - join.ms / 2)}[${outV}]`)
      parts.push(`[${accA}][${label.a}]acrossfade=d=${sec(join.ms)}:c1=tri:c2=tri[${outA}]`)
    }
    accV = outV
    accA = outA
  })
  const burn = options.burn ?? true
  const assPath = options.assPath ?? `${options.output}.ass`
  const finalV = burn ? `${accV}f` : accV
  if (burn) parts.push(`[${accV}]${subtitleBurnFilter(assPath, options.fonts.dir, delivery)}[${finalV}]`)
  const encoder = options.encoder ?? ['-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart']
  const args = [
    // The sources are read as mp4 files from the disk only: no other format, and no network or other protocol.
    '-nostdin', '-hide_banner', '-n', ...sources.flatMap(source => ['-protocol_whitelist', 'file', '-f', 'mov', '-i', source]),
    '-filter_complex', parts.join(';'), '-map', `[${finalV}]`, '-map', `[${accA}]`, ...encoder, options.output,
  ]
  return { args, ass: assOf(cut, options), assPath, expectedMs: cut.totalMs, output: options.output, notes }
}

/** Where and how an export runs. */
export interface RunOptions {
  /** The project folder; nothing is written outside it or through a link. */
  readonly root: string
  readonly ffmpeg?: string
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
}

/** Longest an export may run before it is stopped. */
const EXPORT_TIMEOUT_MS = 30 * 60 * 1000

/**
 * Write the ASS file, run ffmpeg into a new file and put it in place.
 * @param plan - The plan from {@link buildExportPlan}.
 * @param options - The project folder, the ffmpeg to run, a signal to stop it and a time limit.
 * @returns Resolves when the video is in place; rejects with the end of ffmpeg's messages when it fails, leaving what was there.
 */
export async function runExport(plan: ExportPlan, options: RunOptions): Promise<void> {
  await writeFileSafely(options.root, plan.assPath, plan.ass)
  await ensureDirectory(options.root, dirname(plan.output))
  const staging = `${stagingOf(plan.output)}.mp4`
  const limit = AbortSignal.timeout(options.timeoutMs ?? EXPORT_TIMEOUT_MS)
  const signal = options.signal === undefined ? limit : AbortSignal.any([options.signal, limit])
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(options.ffmpeg ?? 'ffmpeg', [...plan.args.slice(0, -1), staging], { stdio: ['ignore', 'ignore', 'pipe'], signal })
      let tail = ''
      child.stderr.on('data', (chunk: Buffer) => { tail = (tail + chunk.toString()).slice(-2000) })
      child.on('error', reject)
      child.on('close', (code) => {
        if (code === 0) resolve()
        else reject(new Error(`ffmpeg exited with ${String(code)}: ${tail.split('\n').slice(-6).join(' | ')}`))
      })
    })
    await putInPlace(options.root, staging, plan.output)
  } finally {
    await rm(staging, { force: true })
  }
}
