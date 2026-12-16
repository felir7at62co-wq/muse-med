/**
 * Export an edited episode as one video: the segments in order, the transitions as ffmpeg `xfade` and `acrossfade`, the
 * subtitle lines and the watermark burned in with the same ASS style the episode renderer uses.
 *
 * It builds the ffmpeg command and does not run it; {@link runExport} does. A transition is centred on the seam between two
 * segments: the segment that ends goes on for half the transition and the one that starts begins half of it early, taken
 * from the source file, so the length of the episode does not change. Segment boundaries follow the delivery frame grid;
 * when a file does not reach a segment's end, the first or last frame is held and the sound is silent.
 *
 * @module
 */
import { writeFile } from 'node:fs/promises'
import { buildAssHeader, deliveryScaleFilter, subtitleBurnFilter, WATERMARK_TEXT, DEFAULT_DELIVERY } from '@deepseek-ai/dsh-tool-episode-render/delivery'
import { runMedia } from './muse-cut-run.ts'
import type { CutSound, CutState, CutTransition, Direction, EffectKind } from './muse-cut-state.ts'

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
  /** Sources known to have no audio; absent means every source has an audio stream. */
  readonly silentSources?: ReadonlySet<string>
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
  const texts = cut.texts
  const header = buildAssHeader(fonts, options.delivery ?? DEFAULT_DELIVERY, texts === undefined ? cut.watermark : texts.length > 0)
  const lines = cut.timelineCues.map(piece => `Dialogue: 0,${assTime(piece.startMs)},${assTime(piece.endMs)},Default,,0,0,0,,${assText(piece.text)}`)
  const width = Number(/PlayResX: (\d+)/u.exec(header)?.[1] ?? 1080)
  const height = Number(/PlayResY: (\d+)/u.exec(header)?.[1] ?? 1920)
  if (texts === undefined) {
    // Match the default card mark's relative position on either orientation of the ASS canvas.
    const position = `{\\an3\\pos(${String(Math.round(width * 1025 / 1080))},${String(Math.round(height * 1810 / 1920))})}`
    const mark = cut.watermark ? [`Dialogue: 1,${assTime(0)},${assTime(cut.totalMs)},Watermark,,0,0,0,,${position}${WATERMARK_TEXT}`] : []
    return `${header}${[...lines, ...mark].join('\n')}\n`
  }
  // Each text sits where the card placed it, on the script canvas the header declares; its size is given for a 1080-pixel short edge.
  const scale = Math.min(width, height) / 1080
  const marks = texts.flatMap((text) => {
    const end = Math.min(text.endMs ?? cut.totalMs, cut.totalMs)
    if (end <= text.startMs) return []
    const place = `{\\an3\\pos(${String(Math.round(text.x * width))},${String(Math.round(text.y * height))})\\fs${String(Math.round(text.size * scale))}}`
    return [`Dialogue: 1,${assTime(text.startMs)},${assTime(end)},Watermark,,0,0,0,,${place}${assText(text.text)}`]
  })
  return `${header}${[...lines, ...marks].join('\n')}\n`
}

/**
 * Build the ffmpeg command for a cut.
 * @param cut - The cut, as the card saves it.
 * @param options - The output file, fonts, delivery and the encoder.
 * @returns The arguments, the ASS text, the length to expect and the notes for the person.
 * @throws When a segment starts after its file ends, or a segment or transition has no frame on the delivery grid.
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
    ...cut.segments.flatMap((segment, index) => (segment.rate === undefined ? [] : [`第 ${String(index + 1)} 段${segment.rate < 1 ? '慢放' : '快放'}，声音跟着变速`])),
    ...cut.transitions.filter(transition => transition.fit !== 'exact').map(transition => `${transition.type}: ${transition.fit === 'fallback' ? 'rendered as a dissolve' : 'approximated'} (${transition.xfade})`),
    ...short,
  ]
  const scale = deliveryScaleFilter('yuv420p', delivery)
  const frameAt = (ms: number): number => Math.round(ms * delivery.fps / 1000)
  const frameSeconds = (frames: number): string => (frames / delivery.fps).toFixed(9)
  let timelineMs = 0
  const parts: string[] = []
  const labels: { v: string; a: string }[] = []
  cut.segments.forEach((segment, index) => {
    const head = seam(index)?.ms ?? 0
    const tail = seam(index + 1)?.ms ?? 0
    const rate = segment.rate ?? 1
    // Times on the timeline become times in the file at the segment's speed.
    const wantedStart = segment.srcInMs - head / 2 * rate
    const startMs = Math.max(0, wantedStart)
    const missingHead = (startMs - wantedStart) / rate
    const lengthMs = segment.ms + head / 2 + tail / 2
    const frames = frameAt(timelineMs + segment.ms + tail / 2) - frameAt(timelineMs - head / 2)
    if (frames < 1) throw new Error(`第 ${String(index + 1)} 段短于输出帧率可显示的长度，请延长这一段或提高帧率`)
    timelineMs += segment.ms
    const endMs = segment.srcOutMs + tail / 2 * rate
    const input = sources.indexOf(segment.src)
    const video = `v${String(index)}`
    const audio = `a${String(index)}`
    const look = effectFilters(segment.effects ?? [], delivery)
    const freeze = (segment.effects ?? []).includes('freeze') ? freezeFilter(head / 2 + segment.ms, lengthMs) : ''
    // Anchor the first picture to the source clock before filling any gap at the beginning.
    const videoTime = `PTS-${sec(startMs)}/TB`
    parts.push(`[${String(input)}:v]trim=start=${sec(startMs)}:end=${sec(endMs)},setpts=${rate === 1 ? videoTime : `(${videoTime})/${String(rate)}`},fps=${String(delivery.fps)}:start_time=0,`
      + `tpad=start_mode=clone:start_duration=${sec(missingHead)}:stop_mode=clone:stop_duration=${sec(lengthMs)},trim=duration=${sec(lengthMs)},setpts=PTS-STARTPTS,`
      + `${scale},fps=${String(delivery.fps)}${look}${freeze},trim=end_frame=${String(frames)},setpts=PTS-STARTPTS[${video}]`)
    if (options.silentSources?.has(segment.src) === true) {
      parts.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${sec(lengthMs)},asetpts=PTS-STARTPTS[${audio}]`)
    } else {
      parts.push(`[${String(input)}:a]atrim=start=${sec(startMs)}:end=${sec(endMs)},asetpts=PTS-${sec(startMs)}/TB,`
        + `aresample=48000:async=1:first_pts=0,${tempoFilter(rate)}adelay=${String(Math.round(missingHead))}:all=1,`
        + `apad=pad_dur=${sec(lengthMs)},atrim=duration=${sec(lengthMs)},asetpts=PTS-STARTPTS,volume=${String(Math.min(4, Math.max(0, segment.volume)))}[${audio}]`)
    }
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
      const firstFrame = frameAt(segment.startMs - join.ms / 2)
      const lastFrame = frameAt(segment.startMs + join.ms / 2)
      if (lastFrame <= firstFrame) throw new Error(`第 ${String(index + 1)} 段之前的转场短于一帧，请延长转场或提高帧率`)
      const tb = `settb=1/${String(delivery.fps)}`
      parts.push(`[${accV}]${tb}[x${String(index)}a]`)
      parts.push(`[${label.v}]${tb}[x${String(index)}b]`)
      parts.push(`[x${String(index)}a][x${String(index)}b]xfade=transition=${join.xfade}:duration=${frameSeconds(lastFrame - firstFrame)}:offset=${frameSeconds(firstFrame)}[${outV}]`)
      parts.push(`[${accA}][${label.a}]acrossfade=d=${sec(join.ms)}:c1=tri:c2=tri[${outA}]`)
    }
    accV = outV
    accA = outA
  })
  const sounds = cut.sounds ?? []
  const soundFiles = [...new Set(sounds.map(sound => sound.src))]
  if (sounds.length > 0) {
    const mixed = sounds.map((sound, index) => {
      const label = `s${String(index)}`
      parts.push(`[${String(sources.length + soundFiles.indexOf(sound.src))}:a]${soundFilter(sound)}[${label}]`)
      return label
    })
    // The mix keeps the length of the picture's sound and adds the clips at their own volume instead of dividing it among the inputs.
    parts.push(`[${accA}]${mixed.map(label => `[${label}]`).join('')}amix=inputs=${String(mixed.length + 1)}:duration=first:dropout_transition=0:normalize=0[mix]`)
    accA = 'mix'
  }
  const burn = options.burn ?? true
  const assPath = options.assPath ?? `${options.output}.ass`
  const burnedV = burn ? `${accV}f` : accV
  if (burn) parts.push(`[${accV}]${subtitleBurnFilter(assPath, options.fonts.dir, delivery)}[${burnedV}]`)
  const finalV = `${accV}z`
  parts.push(`[${burnedV}]trim=end_frame=${String(frameAt(timelineMs))},setpts=PTS-STARTPTS[${finalV}]`)
  const encoder = options.encoder ?? ['-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart']
  const args = [
    // The sources are read as mp4 files from the disk only: no other format, and no network or other protocol.
    '-nostdin', '-hide_banner', '-n', ...sources.flatMap(source => ['-protocol_whitelist', 'file', '-f', 'mov', '-i', source]),
    ...soundFiles.flatMap(file => ['-protocol_whitelist', 'file', '-f', demuxerOf(file), '-i', file]),
    '-filter_complex', parts.join(';'), '-map', `[${finalV}]`, '-map', `[${accA}]`, ...encoder, options.output,
  ]
  return { args, ass: assOf(cut, options), assPath, expectedMs: cut.totalMs, output: options.output, notes }
}

/** The ffmpeg demuxer of a sound file, by its extension; only the audio types the card downloads reach the export. */
function demuxerOf(file: string): string {
  const extension = file.slice(file.lastIndexOf('.')).toLowerCase()
  return extension === '.wav' ? 'wav' : extension === '.ogg' ? 'ogg' : extension === '.aac' ? 'aac' : extension === '.m4a' ? 'mov' : 'mp3'
}

/**
 * The `atempo` chain of a speed: one `atempo` takes 0.5 to 2, so 0.25 and 4 take two.
 * @param rate - The segment's speed.
 * @returns The filters with a trailing comma, or nothing at normal speed.
 */
export function tempoFilter(rate: number): string {
  if (rate === 1) return ''
  const steps: number[] = []
  let left = rate
  while (left > 2) { steps.push(2); left /= 2 }
  while (left < 0.5) { steps.push(0.5); left /= 0.5 }
  steps.push(left)
  return steps.map(step => `atempo=${step.toFixed(4)},`).join('')
}

/**
 * The filters of a segment's picture effects that keep its length; `freeze` is placed by {@link freezeFilter}.
 * @param effects - The effects of the segment.
 * @param delivery - The size the picture is scaled to; a shake crops and scales back to it.
 * @returns The filters with a leading comma, or nothing.
 */
export function effectFilters(effects: readonly EffectKind[], delivery: Delivery): string {
  const filters: string[] = []
  if (effects.includes('shake')) {
    filters.push(`crop=w=iw*0.94:h=ih*0.94:x=iw*0.03+iw*0.025*sin(n*2.1):y=ih*0.03+ih*0.025*cos(n*2.7),scale=${String(delivery.width)}:${String(delivery.height)}`)
  }
  if (effects.includes('mono')) filters.push('hue=s=0')
  if (effects.includes('flashback')) filters.push('colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131,eq=brightness=0.05:saturation=0.85,gblur=sigma=0.8')
  if (effects.includes('vignette')) filters.push('vignette=angle=PI/4')
  return filters.map(filter => `,${filter}`).join('')
}

/** How long a freeze holds the last frame of its segment, in milliseconds; the card shows the same. */
export const FREEZE_MS = 1000

/**
 * Hold the frame at the start of the last second of a segment until its end; the sound goes on.
 * @param segmentEndMs - Where the segment's own picture ends in its clip (after the half transition it starts with).
 * @param lengthMs - The length of the clip, with the half transitions at both ends.
 * @returns The filters with a leading comma.
 */
export function freezeFilter(segmentEndMs: number, lengthMs: number): string {
  const at = Math.max(1000 / 240, segmentEndMs - FREEZE_MS)
  return `,trim=end=${sec(at)},tpad=stop_mode=clone:stop_duration=${sec(lengthMs - at)},trim=duration=${sec(lengthMs)}`
}

/**
 * The filters that place one sound on the timeline: its stretch of the file, its volume, its start, and a short fade at the end of music.
 * @param sound - Music or a sound effect.
 * @returns The filter chain, without labels.
 */
export function soundFilter(sound: CutSound): string {
  const fade = sound.kind === 'bgm' && sound.ms > 1600 ? `,afade=t=out:st=${sec(sound.ms - 800)}:d=0.800` : ''
  return `atrim=start=${sec(sound.srcInMs)}:duration=${sec(sound.ms)},asetpts=PTS-STARTPTS,volume=${String(Math.min(4, Math.max(0, sound.volume)))}${fade},`
    + `adelay=${String(Math.round(sound.startMs))}:all=1,aresample=48000`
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
