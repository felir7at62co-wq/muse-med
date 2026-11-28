/**
 * The state of an edited episode, as the card keeps it and as the export and the 剪映 draft read it.
 *
 * The timeline of OpenChatCut holds clips and transitions on a project; this module turns that project into a plain
 * list of segments, transitions and subtitle cues. Subtitle cues are kept on the episode clock (the clock of the
 * finished episode file), so they follow their picture when segments are trimmed, moved or deleted.
 *
 * @module
 */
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
}

const toMs = (frames: number, fps: number): number => Math.round(frames * 1000 / fps)

/**
 * The segment of the production that a clip belongs to.
 * @param itemId - The id of a clip.
 * @returns The id without the marks that splitting and the audio track add.
 */
export function baseSegmentId(itemId: string): string {
  return itemId.replace(/~a$/u, '').replace(/~\d+$/u, '')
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
    const played: PlayedSegment = { id: item.id, fromMs: toMs(item.startFrame, state.fps), ms, src: item.src ?? '', srcFromMs: toMs(item.srcInFrame ?? 0, state.fps) }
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
  const starts = closedStarts(state)
  const placed: PlacedCue[] = []
  for (const cue of cues) {
    for (const [index, item] of items.entries()) {
      const from = episodeFromMs(item, state.fps)
      const length = toMs(item.durationInFrames, state.fps)
      const start = Math.max(cue.startMs, from)
      const end = Math.min(cue.endMs, from + length)
      if (end - start < 1) continue
      const at = toMs(starts[index] ?? 0, state.fps) - from
      placed.push({ cue: cue.id, startMs: start + at, endMs: end + at, text: cue.text })
    }
  }
  return placed.toSorted((left, right) => left.startMs - right.startMs)
}

/**
 * The state of an edited episode.
 * @param episode - The episode number.
 * @param state - The timeline state.
 * @param cues - The subtitle lines, on the episode clock.
 * @param options - `watermark` is on unless told otherwise.
 * @returns What the export and the 剪映 draft read.
 */
export function cutOf(episode: number, state: StateLike, cues: readonly Cue[], options: { watermark?: boolean } = {}): CutState {
  const items = pictureItems(state)
  const starts = closedStarts(state)
  const volumeOf = (item: ItemLike): number => state.items.find(other => other.track === 'A1' && other.startFrame === item.startFrame)?.volume ?? 1
  const segments: CutSegment[] = items.map((item, index) => ({
    id: item.id, segment: baseSegmentId(item.id), src: item.src ?? '', srcInMs: toMs(item.srcInFrame ?? 0, state.fps),
    srcOutMs: toMs((item.srcInFrame ?? 0) + item.durationInFrames, state.fps), episodeFromMs: episodeFromMs(item, state.fps),
    startMs: toMs(starts[index] ?? 0, state.fps), ms: toMs(item.durationInFrames, state.fps), volume: volumeOf(item),
  }))
  const transitions: CutTransition[] = (state.transitions ?? []).filter(transition => transition.enabled !== false).flatMap((transition) => {
    if (!items.some(item => item.id === transition.incomingItemId) || !items.some(item => item.id === transition.outgoingItemId)) return []
    const direction = transition.direction ?? 'left'
    const look = xfadeFor(transition.type, direction)
    return [{ type: transition.type, ms: toMs(transition.durationInFrames, state.fps), direction, from: transition.outgoingItemId, to: transition.incomingItemId, xfade: look.name, fit: look.fit }]
  })
  const last = segments.at(-1)
  return {
    version: 1, episode, fps: state.fps, watermark: options.watermark ?? true, segments, transitions, cues,
    timelineCues: placeCues(cues, state), totalMs: last === undefined ? 0 : last.startMs + last.ms,
  }
}
