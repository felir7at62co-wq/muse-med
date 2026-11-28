/**
 * Export an edited episode as one video: the segments in order, the transitions as ffmpeg `xfade` and `acrossfade`, the
 * subtitle lines and the watermark burned in with the same ASS style the episode renderer uses.
 *
 * It builds the ffmpeg command and does not run it; {@link runExport} does. A transition is centred on the seam between two
 * segments: the segment that ends goes on for half the transition and the one that starts begins half of it early, taken
 * from the source file, so the length of the episode does not change. Every segment comes out exactly as long as the cut
 * says: when its file does not reach that far, the first or the last frame is held and the sound is silent.
 *
 * @module
 */
import { writeFile } from 'node:fs/promises'
import { buildAssHeader, deliveryScaleFilter, subtitleBurnFilter, WATERMARK_POSITION, WATERMARK_TEXT, DEFAULT_DELIVERY } from '@deepseek-ai/dsh-tool-episode-render/delivery'
import { runMedia } from './muse-cut-run.ts'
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
  /** The file ffmpeg writes, in a folder of the host's own; the caller moves it into the project. */
  readonly output: string
  /** Where the ASS file is written, in the same folder; beside the output when not given. */
  readonly assPath?: string
  readonly delivery?: Delivery
  /** How long each source file plays, by path, as ffprobe reads it; a segment that runs past the end of its file is named in the notes. */
  readonly sourceMs?: ReadonlyMap<string, number>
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
  /** What the person should know: transitions whose look is not exactly OpenChatCut's, segments whose file is shorter than the cut. */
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
  const entry = Object.hasOwn(XFADE, transition.type) ? XFADE[transition.type] : undefined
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
 * A subtitle line as the text of one ASS dialogue line: it cannot open an override with a brace or a backslash, every line break
 * (also a lone carriage return, which libass reads as one) becomes `\\N`, a tab is a space, and other control characters are left out,
 * so a line can neither start a new line of the file nor cut it short.
 * @param text - The line as the person wrote it.
 * @returns The text for the dialogue line.
 */
function assText(text: string): string {
  return text.replaceAll('\\', '').replaceAll('{', '(').replaceAll('}', ')').replace(/\r\n|\r|\n/gu, '\\N').replaceAll('\t', ' ')
    .replace(/[\u0000-\u001f\u007f]/gu, '')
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
  const lines = cut.timelineCues.map(piece => `Dialogue: 0,${assTime(piece.startMs)},${assTime(piece.endMs)},Default,,0,0,0,,${assText(piece.text)}`)
  const mark = cut.watermark ? [`Dialogue: 1,${assTime(0)},${assTime(cut.totalMs)},Watermark,,0,0,0,,${WATERMARK_POSITION}${WATERMARK_TEXT}`] : []
  return `${header}${[...lines, ...mark].join('\n')}\n`
}

/**
 * Build the ffmpeg command for a cut.
 * @param cut - The cut, as the card saves it.
 * @param options - The output file, fonts, delivery and the encoder.
 * @returns The arguments, the ASS text, the length to expect and the notes for the person.
 * @throws When a segment starts after the end of its file, which leaves nothing of it to show.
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
  const short = cut.segments.flatMap((segment, index) => {
    const length = options.sourceMs?.get(segment.src)
    if (length === undefined) return []
    if (segment.srcInMs >= length) throw new Error(`第 ${String(index + 1)} 段从它的视频结束以后开始（${sec(segment.srcInMs)} 秒，视频只有 ${sec(length)} 秒）`)
    const missing = segment.srcOutMs - length
    return missing > 1000 / delivery.fps ? [`第 ${String(index + 1)} 段的视频比剪辑短 ${(missing / 1000).toFixed(1)} 秒，这段最后停在最后一帧`] : []
  })
  const notes = [
    ...cut.transitions.filter(transition => transition.fit !== 'exact').map(transition => `${transition.type}: ${transition.fit === 'fallback' ? 'rendered as a dissolve' : 'approximated'} (${transition.xfade})`),
    ...short,
  ]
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
      + `tpad=start_mode=clone:start_duration=${sec(missingHead)}:stop_mode=clone:stop_duration=${sec(lengthMs)},trim=duration=${sec(lengthMs)},setpts=PTS-STARTPTS,`
      + `${scale},fps=${String(delivery.fps)}[${video}]`)
    parts.push(`[${String(input)}:a]atrim=start=${sec(startMs)}:end=${sec(segment.srcOutMs + tail / 2)},asetpts=PTS-STARTPTS,adelay=${String(Math.round(missingHead))}:all=1,`
      + `apad=pad_dur=${sec(lengthMs)},atrim=duration=${sec(lengthMs)},asetpts=PTS-STARTPTS,volume=${String(Math.min(4, Math.max(0, segment.volume)))},aresample=48000[${audio}]`)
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
      // Both sides are given the same timebase first: a concat leaves its output on ffmpeg's default 1/1000000 while a clip is on
      // 1/fps, and xfade refuses two inputs whose timebases differ. It is the case as soon as a plain cut comes before a transition.
      const tb = `settb=1/${String(delivery.fps)}`
      parts.push(`[${accV}]${tb}[x${String(index)}a]`)
      parts.push(`[${label.v}]${tb}[x${String(index)}b]`)
      parts.push(`[x${String(index)}a][x${String(index)}b]xfade=transition=${join.xfade}:duration=${sec(join.ms)}:offset=${sec(segment.startMs - join.ms / 2)}[${outV}]`)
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

/** How an export runs. */
export interface RunOptions {
  readonly ffmpeg?: string
  /** Stops ffmpeg; the export then rejects once it has exited. */
  readonly signal?: AbortSignal | undefined
  /** Longest ffmpeg may run. */
  readonly timeoutMs: number
}

/**
 * Write the ASS file and run ffmpeg. Both go where the plan names them, which must be a new folder of the host's own (see
 * `inPrivateFolder`): ffmpeg follows a link at the name it writes, and its command line can be read by the Bot.
 * @param plan - The plan from {@link buildExportPlan}.
 * @param options - The ffmpeg to run, a signal to stop it and a time limit.
 * @returns Resolves when ffmpeg has finished and exited.
 * @throws {MediaRunError} When ffmpeg fails, is stopped or runs too long; it has exited by then.
 */
export async function runExport(plan: ExportPlan, options: RunOptions): Promise<void> {
  await writeFile(plan.assPath, plan.ass, { flag: 'wx' })
  await runMedia(options.ffmpeg ?? 'ffmpeg', plan.args, { signal: options.signal, timeoutMs: options.timeoutMs })
}
