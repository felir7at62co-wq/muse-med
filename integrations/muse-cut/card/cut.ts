/**
 * The state of an edited episode, as the card keeps it and as the export and the 剪映 draft read it.
 *
 * The timeline of OpenChatCut holds clips and transitions on a project; this module turns that project into a plain
 * list of segments, transitions and subtitle cues. Subtitle cues are kept on the episode clock (the clock of the
 * finished episode file), so they follow their picture when segments are trimmed, moved or deleted.
 *
 * @module
 */
import type { EffectKind } from './effects.ts'
import { effectsOf } from './effects.ts'
import type { Direction } from './transitions.ts'
import { xfadeFor } from './transitions.ts'
import type { PlayedSegment } from './episode.ts'

/** The part of an OpenChatCut item the card reads. */
export interface ItemLike {
  readonly id: string
  readonly track: string
  readonly kind: string
  readonly startFrame: number
  readonly durationInFrames: number
  readonly srcInFrame?: number
  readonly src?: string
  readonly volume?: number
  /** Playback speed of the clip; the timeline length is the source span divided by it. */
  readonly playbackRate?: number
  readonly props?: Readonly<Record<string, unknown>>
}

/** The part of an OpenChatCut transition the card reads. */
export interface TransitionLike {
  readonly id: string
  readonly type: string
  readonly durationInFrames: number
  readonly outgoingItemId: string
  readonly incomingItemId: string
  readonly enabled?: boolean
  readonly direction?: Direction
}

/** The part of the timeline state the card reads. */
export interface StateLike {
  readonly fps: number
  readonly items: readonly ItemLike[]
  readonly transitions?: readonly TransitionLike[]
}

/** A subtitle line on the episode clock. */
export interface Cue {
  readonly id: string
  readonly startMs: number
  readonly endMs: number
  readonly text: string
  /** Who says the line, when the project names it. */
  readonly speaker?: string
}

/** A subtitle line placed on the edited timeline. A line that crosses an edit comes as several pieces. */
export interface PlacedCue {
  readonly cue: string
  readonly startMs: number
  readonly endMs: number
  readonly text: string
}

/** One segment of the edited episode, in timeline order. */
export interface CutSegment {
  readonly id: string
  /** The segment of the production this clip comes from; a clip split in two keeps it. */
  readonly segment: string
  readonly src: string
  readonly srcInMs: number
  readonly srcOutMs: number
  /** Where this stretch lies on the clock of the finished episode. */
  readonly episodeFromMs: number
  readonly startMs: number
  readonly ms: number
  readonly volume: number
  /** Picture effects that keep the length of the segment; none when absent. */
  readonly effects?: readonly EffectKind[]
  /** Playback speed; the stretch of the file is `ms * rate` long. Normal speed when absent. */
  readonly rate?: number
  /** A placeholder for a package not made yet: `src` is empty and the cut cannot be exported yet. */
  readonly waiting?: true
}

/** Text drawn on the picture besides the subtitle lines, on the closed timeline: the watermark, later titles. */
export interface OnScreenText {
  readonly id: string
  readonly kind: 'watermark'
  readonly text: string
  readonly startMs: number
  /** Where it stops; to the end of the episode when absent. */
  readonly endMs?: number
  /** Where its bottom right corner sits, as fractions of the picture's width and height. */
  readonly x: number
  readonly y: number
  /** Font size on a 1080-pixel short edge. */
  readonly size: number
}

/** The AI-content mark every episode starts with: the text, place and size of the delivery standard. */
export const DEFAULT_WATERMARK: OnScreenText = { id: 'watermark', kind: 'watermark', text: '内容由AI生成', startMs: 0, x: 1025 / 1080, y: 1810 / 1920, size: 44 }

/** Music or a sound effect laid under the picture, on the closed timeline. */
export interface CutSound {
  readonly id: string
  readonly kind: 'bgm' | 'sfx'
  /** The audio file in the project. */
  readonly src: string
  /** The name of the track or the sound, as the library gives it. */
  readonly name: string
  readonly startMs: number
  readonly ms: number
  /** Where in the file it starts. */
  readonly srcInMs: number
  readonly volume: number
}

/** A transition between two segments. */
export interface CutTransition {
  readonly type: string
  readonly ms: number
  readonly direction: Direction
  readonly from: string
  readonly to: string
  /** The `xfade` name that renders it, and how close that is. */
  readonly xfade: string
  readonly fit: 'exact' | 'approximate' | 'fallback'
}

/** What the export and the 剪映 draft read. */
export interface CutState {
  readonly version: 1
  readonly episode: number
  readonly fps: number
  readonly watermark: boolean
  readonly segments: readonly CutSegment[]
  readonly transitions: readonly CutTransition[]
  /** The lines as edited, on the episode clock. */
  readonly cues: readonly Cue[]
  /** The same lines placed on the edited timeline, ready to burn or to write into a draft. */
  readonly timelineCues: readonly PlacedCue[]
  readonly totalMs: number
  /** Music and sound effects; none when absent. */
  readonly sounds?: readonly CutSound[]
  /** Text on the picture besides the subtitle lines. A cut without it shows the default watermark when `watermark` is true. */
  readonly texts?: readonly OnScreenText[]
}

/** The track of the music and the track of the sound effects. */
export const SOUND_TRACKS = { bgm: 'A3', sfx: 'A2' } as const

const toMs = (frames: number, fps: number): number => Math.round(frames * 1000 / fps)

/**
 * The segment of the production that a clip belongs to, from its id alone.
 * @param itemId - The id of a clip.
 * @returns The id without the mark the audio track adds.
 */
export function baseSegmentId(itemId: string): string {
  return itemId.replace(/~a$/u, '')
}

/**
 * The segment of the production that a clip belongs to. The card writes it into the props of every clip it makes, and the
 * timeline copies the props to both halves of a clip it splits, whose new half gets an id of its own.
 * @param item - A clip on the video or the audio track.
 * @returns The segment id of its props, or the one its id names (a clip made before the card kept it in the props).
 */
export function segmentOfClip(item: Pick<ItemLike, 'id' | 'props'>): string {
  const segment = item.props?.['segment']
  return typeof segment === 'string' && segment !== '' ? segment : baseSegmentId(item.id)
}

/** How a clip plays a video that replaces its segment. */
export interface VersionPlacement {
  readonly id: string
  readonly src: string
  /** Frames of the new video. */
  readonly sourceFrames: number
  /** Where the new video starts on the clock of the episode: the start of the segment. */
  readonly epBaseMs: number
  readonly srcInFrame: number
  readonly durationInFrames: number
}

/**
 * Where the clips of a segment play a video that replaces the segment.
 *
 * The new video starts where the segment starts on the clock of the episode, so a clip keeps its place on that clock: a clip that
 * began a second into the segment begins a second into the new video. A video of another length than the segment is fitted: a clip
 * that would run past its end is moved back so that it ends with the video, and a clip longer than the whole video is shortened to
 * it. A clip that already plays the video (a cut that was saved and restored) is left as it is.
 * @param items - The clips of the timeline.
 * @param segment - The segment that was made again, its start on the clock of the episode, and the new video.
 * @param fps - Frames per second of the timeline.
 * @returns How each clip of the segment that does not play the video yet plays it, video and audio clips alike.
 */
export function versionPlacements(items: readonly ItemLike[], segment: { readonly id: string; readonly fromMs: number; readonly src: string; readonly ms: number }, fps: number): VersionPlacement[] {
  const sourceFrames = Math.max(1, Math.floor(segment.ms * fps / 1000))
  return items.filter(item => segmentOfClip(item) === segment.id && item.src !== segment.src).map((item) => {
    const wanted = Math.max(0, Math.round((episodeFromMs(item, fps) - segment.fromMs) * fps / 1000))
    const durationInFrames = Math.min(item.durationInFrames, sourceFrames)
    const srcInFrame = Math.min(wanted, sourceFrames - durationInFrames)
    return { id: item.id, src: segment.src, sourceFrames, epBaseMs: segment.fromMs, srcInFrame, durationInFrames }
  })
}

/**
 * The package a placeholder clip waits for.
 * @param item - A clip.
 * @returns The package number while the clip has no video yet, else `undefined`.
 */
export function waitingPackage(item: Pick<ItemLike, 'props'>): number | undefined {
  const value = item.props?.['museWaiting']
  return typeof value === 'number' ? value : undefined
}

/** The shortest run of shots a regeneration can ask for: video models make clips of 4 seconds and longer. */
export const SHORTEST_ASK_MS = 4000

/** A run of adjacent picture clips picked in a video project's episode, to be made again as one video. */
export interface ShotRun {
  /** Position of its first clip on the picture track, from 1. */
  readonly index: number
  /** The segment of its first clip, and where that segment starts on the planned clock. */
  readonly segment: string
  readonly fromMs: number
  /** Where the run lies on the edited timeline. */
  readonly atMs: number
  readonly toMs: number
  /** Its shots, in timeline order, each once. */
  readonly shots: readonly string[]
  /** The subtitle lines over it, each once. */
  readonly lines: readonly string[]
  /** How much longer it has to be before it can be asked for; 0 when it is long enough. */
  readonly shortMs: number
}

/**
 * The picked picture clips as one run, when they lie next to each other on the picture track.
 * @param pictures - The picture clips in timeline order ({@link pictureItems}).
 * @param ids - The picked item ids.
 * @param cut - The edited episode; its segments follow `pictures`.
 * @param segments - The production segments, with their shots.
 * @param placed - The subtitle lines on the edited timeline.
 * @returns The run, or undefined when nothing is picked or the picked clips have a gap between them.
 */
export function shotRun(
  pictures: readonly ItemLike[], ids: readonly string[], cut: Pick<CutState, 'segments'>,
  segments: readonly { readonly id: string; readonly fromMs: number; readonly shots: readonly { readonly id: string }[] }[], placed: readonly PlacedCue[],
): ShotRun | undefined {
  const positions = pictures.flatMap((item, index) => (ids.includes(item.id) ? [index] : []))
  const first = positions[0], last = positions.at(-1)
  if (first === undefined || last === undefined || last - first + 1 !== positions.length) return undefined
  const spans = cut.segments.slice(first, last + 1)
  const atMs = spans[0]?.startMs ?? 0, end = spans.at(-1), toMs = end === undefined ? atMs : end.startMs + end.ms
  const owners = positions.map(at => segments.find(segment => segment.id === segmentOfClip(pictures[at] ?? { id: '' })))
  const shots = [...new Set(owners.flatMap(segment => segment?.shots.map(shot => shot.id) ?? []))]
  return {
    index: first + 1, segment: owners[0]?.id ?? '', fromMs: owners[0]?.fromMs ?? 0, atMs, toMs, shots,
    lines: [...new Map(placed.filter(cue => cue.endMs > atMs && cue.startMs < toMs).map(cue => [cue.cue, cue.text])).values()],
    shortMs: Math.max(0, SHORTEST_ASK_MS - (toMs - atMs)),
  }
}

/**
 * The picture clips of the first video track, in timeline order.
 * @param state - The timeline state.
 * @returns The clips.
 */
export function pictureItems(state: StateLike): ItemLike[] {
  return state.items.filter(item => item.track === 'V1' && item.kind === 'video').toSorted((left, right) => left.startFrame - right.startFrame)
}

/**
 * Where a clip's first frame lies on the clock of the finished episode.
 * @param item - A picture clip.
 * @param fps - Frames per second of the timeline.
 * @returns Milliseconds. A clip of the finished episode itself starts where its source starts; a regenerated version adds the start of its segment.
 */
export function episodeFromMs(item: ItemLike, fps: number): number {
  const base = item.props?.['epBaseMs']
  return (typeof base === 'number' ? base : 0) + toMs(item.srcInFrame ?? 0, fps)
}

/**
 * Where each picture clip starts when the gaps between clips are closed, which is how the export and the 剪映 draft join them: a
 * stretch of the timeline with no clip shows nothing and takes no time.
 * @param state - The timeline state.
 * @returns For each picture clip, in timeline order, its start in frames once the gaps are closed.
 */
export function closedStarts(state: StateLike): number[] {
  let at = 0
  return pictureItems(state).map((item) => { const start = at; at += item.durationInFrames; return start })
}

/**
 * Turn a time on the timeline into the time on the closed timeline (see {@link closedStarts}); a time inside a gap is the start of the clip after it.
 * @param state - The timeline state.
 * @param timelineMs - A time on the timeline as it is drawn.
 * @returns The time with the gaps closed.
 */
export function closedAt(state: StateLike, timelineMs: number): number {
  const starts = closedStarts(state)
  const items = pictureItems(state)
  const index = items.findIndex(item => timelineMs < toMs(item.startFrame + item.durationInFrames, state.fps))
  const item = items[index]
  if (item === undefined) return toMs(items.reduce((sum, other) => sum + other.durationInFrames, 0), state.fps)
  return toMs(starts[index] ?? 0, state.fps) + Math.max(0, timelineMs - toMs(item.startFrame, state.fps))
}

/**
 * What the preview plays, with the transition into each segment.
 * @param state - The timeline state.
 * @returns One entry per picture clip.
 */
export function playedOf(state: StateLike): PlayedSegment[] {
  const items = pictureItems(state)
  return items.map((item) => {
    const into = (state.transitions ?? []).find(transition => transition.incomingItemId === item.id && transition.enabled !== false)
    const ms = toMs(item.durationInFrames, state.fps)
    const rate = rateOf(item)
    const effects = effectsOf(item.props)
    const played: PlayedSegment = { id: item.id, fromMs: toMs(item.startFrame, state.fps), ms, src: item.src ?? '', srcFromMs: toMs(item.srcInFrame ?? 0, state.fps),
      ...(rate === 1 ? {} : { rate }), ...(effects.length === 0 ? {} : { effects }) }
    if (into === undefined) return played
    const look = xfadeFor(into.type, into.direction)
    return { ...played, transition: { xfade: look.name, ms: Math.min(toMs(into.durationInFrames, state.fps), ms) } }
  })
}

/**
 * Place the subtitle lines on the edited timeline.
 * @param cues - The lines, on the episode clock.
 * @param state - The timeline state.
 * @returns The pieces of each line that are still on the timeline, in time order.
 */
export function placeCues(cues: readonly Cue[], state: StateLike): PlacedCue[] {
  const items = pictureItems(state)
  const spans = closedSpans(state)
  const placed: PlacedCue[] = []
  for (const cue of cues) {
    for (const [index, item] of items.entries()) {
      const span = spans[index]
      if (span === undefined) continue
      const from = episodeFromMs(item, state.fps)
      const rate = rateOf(item)
      const start = Math.max(cue.startMs, from)
      const end = Math.min(cue.endMs, from + span.ms * rate)
      if (end - start < 1) continue
      // A clip played faster or slower shows its stretch of the episode in less or more time.
      placed.push({ cue: cue.id, startMs: span.startMs + Math.round((start - from) / rate), endMs: span.startMs + Math.round((end - from) / rate), text: cue.text })
    }
  }
  return placed.toSorted((left, right) => left.startMs - right.startMs)
}

/**
 * Where each picture clip starts and how long it is on the closed timeline, in milliseconds. The start and the end are each rounded
 * once from the frame they fall on, so a clip ends exactly where the next one starts; rounding the start and the length apart could
 * make one end a millisecond after the next starts, which a 剪映 draft refuses.
 * @param state - The timeline state.
 * @returns For each picture clip, in timeline order, its start and its length.
 */
export function closedSpans(state: StateLike): { readonly startMs: number; readonly ms: number }[] {
  const items = pictureItems(state)
  return closedStarts(state).map((start, index) => {
    const startMs = toMs(start, state.fps)
    return { startMs, ms: toMs(start + (items[index]?.durationInFrames ?? 0), state.fps) - startMs }
  })
}

/**
 * The state of an edited episode.
 * @param episode - The episode number.
 * @param state - The timeline state.
 * @param cues - The subtitle lines, on the episode clock.
 * @param options - `texts`, the text on the picture (the watermark among it); without it the default watermark is on unless
 *   `watermark` says otherwise.
 * @returns What the export and the 剪映 draft read.
 */
export function cutOf(episode: number, state: StateLike, cues: readonly Cue[], options: { watermark?: boolean; texts?: readonly OnScreenText[] } = {}): CutState {
  const items = pictureItems(state)
  const spans = closedSpans(state)
  // A cut made before the sound had no track of its own keeps the volume on the audio clip beside the picture.
  const volumeOf = (item: ItemLike): number => state.items.find(other => other.track === 'A1' && other.startFrame === item.startFrame)?.volume ?? item.volume ?? 1
  const segments: CutSegment[] = items.map((item, index) => {
    const span = spans[index] ?? { startMs: 0, ms: toMs(item.durationInFrames, state.fps) }
    const srcInMs = toMs(item.srcInFrame ?? 0, state.fps)
    const rate = rateOf(item)
    const effects = effectsOf(item.props)
    // At normal speed the stretch of the file is as long as the clip on the timeline, so the two never disagree by a millisecond of rounding.
    return {
      id: item.id, segment: segmentOfClip(item), src: item.src ?? '', srcInMs, srcOutMs: srcInMs + Math.round(span.ms * rate), episodeFromMs: episodeFromMs(item, state.fps),
      startMs: span.startMs, ms: span.ms, volume: volumeOf(item), ...(effects.length === 0 ? {} : { effects }), ...(rate === 1 ? {} : { rate }),
      ...(waitingPackage(item) === undefined ? {} : { waiting: true as const, src: '' }),
    }
  })
  const sounds = soundsOf(state)
  const transitions: CutTransition[] = (state.transitions ?? []).filter(transition => transition.enabled !== false).flatMap((transition) => {
    if (!items.some(item => item.id === transition.incomingItemId) || !items.some(item => item.id === transition.outgoingItemId)) return []
    const direction = transition.direction ?? 'left'
    const look = xfadeFor(transition.type, direction)
    return [{ type: transition.type, ms: toMs(transition.durationInFrames, state.fps), direction, from: transition.outgoingItemId, to: transition.incomingItemId, xfade: look.name, fit: look.fit }]
  })
  const last = segments.at(-1)
  return {
    version: 1, episode, fps: state.fps, watermark: options.texts === undefined ? options.watermark ?? true : options.texts.some(text => text.kind === 'watermark'),
    segments, transitions, cues, ...(options.texts === undefined ? {} : { texts: options.texts }),
    timelineCues: placeCues(cues, state), totalMs: last === undefined ? 0 : last.startMs + last.ms,
    ...(sounds.length === 0 ? {} : { sounds }),
  }
}

/**
 * The playback speed of a clip.
 * @param item - A clip.
 * @returns Its rate, 1 when not set.
 */
export function rateOf(item: Pick<ItemLike, 'playbackRate'>): number {
  const rate = item.playbackRate
  return typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? rate : 1
}

/**
 * The music and sound effects on their tracks, in time order.
 * @param state - The timeline state.
 * @returns One entry per clip on the music or the sound-effect track.
 */
export function soundsOf(state: StateLike): CutSound[] {
  const kindOf = (track: string): CutSound['kind'] | undefined => (track === SOUND_TRACKS.bgm ? 'bgm' : track === SOUND_TRACKS.sfx ? 'sfx' : undefined)
  return state.items.flatMap((item): CutSound[] => {
    const kind = kindOf(item.track)
    if (kind === undefined || item.kind !== 'audio' || item.src === undefined) return []
    const name = item.props?.['name']
    return [{ id: item.id, kind, src: item.src, name: typeof name === 'string' ? name : item.src.split('/').pop() ?? item.src,
      startMs: toMs(item.startFrame, state.fps), ms: toMs(item.durationInFrames, state.fps), srcInMs: toMs(item.srcInFrame ?? 0, state.fps), volume: item.volume ?? 1 }]
  }).toSorted((left, right) => left.startMs - right.startMs || left.id.localeCompare(right.id))
}

/** What the card does with the cut it is showing when it changes: start from it, leave the host alone, or save it. */
export type SaveStep = 'seed' | 'skip' | 'save'

/**
 * Decide what to do with the cut the card is showing.
 *
 * The cut the card opens with is what the host already has, so it is never saved: two cards on one episode would otherwise fight over
 * the first save. A change that comes back to the saved cut — an edit the user undid — is not saved either.
 * @param savedKey - The cut last saved, as `keyOfCut` gives it; `undefined` until the card has started from one.
 * @param key - The cut on screen, as `keyOfCut` gives it.
 * @returns `seed` for the cut the card starts from, `skip` when it is the saved one, `save` when it is a change.
 */
export function saveStep(savedKey: string | undefined, key: string): SaveStep {
  if (savedKey === undefined) return 'seed'
  return key === savedKey ? 'skip' : 'save'
}

/**
 * The form of a cut that tells whether it changed.
 * @param cut - The cut on screen.
 * @returns Its JSON, with the keys in the order the cut gives them.
 */
export function keyOfCut(cut: CutState): string {
  return JSON.stringify(cut)
}

/**
 * Where a time of the cut (the picture clips joined without gaps, as the export plays them) lies on the timeline as it is drawn.
 * @param state - The timeline state.
 * @param closedMs - A time on the cut's clock.
 * @returns The same moment on the timeline; past the last clip, after its end.
 */
export function timelineMsOf(state: StateLike, closedMs: number): number {
  const items = pictureItems(state)
  const spans = closedSpans(state)
  for (const [index, span] of spans.entries()) {
    const item = items[index]
    if (item !== undefined && closedMs < span.startMs + span.ms) return toMs(item.startFrame, state.fps) + Math.max(0, closedMs - span.startMs)
  }
  const last = items.at(-1), span = spans.at(-1)
  return last === undefined || span === undefined ? closedMs : toMs(last.startFrame, state.fps) + closedMs - span.startMs
}

/**
 * The stretches of the picture track no clip covers, before and between the clips, in frames.
 * @param state - The timeline state.
 * @returns Each gap's first frame and the frame after it.
 */
export function gapsOf(state: StateLike): { from: number; to: number }[] {
  const gaps: { from: number; to: number }[] = []
  let end = 0
  for (const item of pictureItems(state)) {
    if (item.startFrame - end >= 1) gaps.push({ from: end, to: item.startFrame })
    end = Math.max(end, item.startFrame + item.durationInFrames)
  }
  return gaps
}
