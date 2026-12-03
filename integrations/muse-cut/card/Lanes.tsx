/**
 * The rows the card draws itself inside OpenChatCut's timeline, between its tracks: the text on the picture (subtitle lines, and the
 * watermark on a second row), the original sound of the picture clips, and their effects and transitions. OpenChatCut's own tracks
 * carry the picture (V1), the sound effects (A2) and the music (A3) with all their editing; these rows show what the card keeps
 * beside them and select what they show. Positions use the timeline's own scale, so they move with its zoom and scroll.
 *
 * @module
 */
import React from 'react'
import type { MuseLane } from '../../../third_party/openchatcut-card/src/components/timeline/timelineTypes'
import type { ItemLike, OnScreenText, PlacedCue, StateLike } from './cut.ts'
import { SOUND_TRACKS, gapsOf, pictureItems, rateOf, timelineMsOf, waitingPackage } from './cut.ts'
import { EFFECTS, effectsOf } from './effects.ts'
import { FPS } from './episode.ts'
import { TRANSITIONS, isTransitionKind } from './transitions.ts'

/** The sound of a video file: peaks over its whole length. */
export interface Peaks {
  readonly peaks: readonly number[]
  readonly durationMs: number
}

/** What the rows need from the card. */
export interface LaneInput {
  readonly state: StateLike & { readonly transitions?: readonly { readonly type: string; readonly incomingItemId: string }[] }
  readonly cues: readonly PlacedCue[]
  readonly texts: readonly OnScreenText[]
  readonly totalMs: number
  readonly peaksOf: (src: string) => Peaks | undefined
  /** Move the playhead, on the timeline. */
  readonly seek: (ms: number) => void
  /** Select a subtitle line or a text in the list. */
  readonly pickText: (id: string) => void
  /** Select a picture clip. */
  readonly selectItem: (id: string) => void
  /**
   * Drag a subtitle line or a text: `start` and `end` move one edge, `move` both. Called with the change since the drag began, on the
   * timeline's clock; `phase` brackets the drag so it is one step of the history.
   */
  readonly dragText: (id: string, kind: 'cue' | 'text', edge: DragEdge, deltaMs: number, phase: 'begin' | 'move' | 'end') => void
  readonly labels: { readonly watermark: string; readonly gap: string }
  /** The line or text picked in the list, outlined on its row. */
  readonly picked?: string | undefined
}

/** Which part of a block a drag holds. */
export type DragEdge = 'start' | 'end' | 'move'

/** How close to a block's edge, in pixels, a press takes the edge rather than the block. */
const EDGE_PX = 6

/**
 * Start a drag of a text block: the part pressed, then every move reported as a change of time until the pointer is released.
 * @param event - The press.
 * @param px - Pixels per frame.
 * @param report - Takes the edge, the change in milliseconds and the phase.
 */
function dragFrom(event: React.PointerEvent<HTMLElement>, px: number, report: (edge: DragEdge, deltaMs: number, phase: 'begin' | 'move' | 'end') => void): void {
  if (event.button !== 0) return
  event.stopPropagation()
  event.preventDefault()
  const box = event.currentTarget.getBoundingClientRect()
  const offset = event.clientX - box.left
  const edge: DragEdge = offset <= EDGE_PX ? 'start' : offset >= box.width - EDGE_PX ? 'end' : 'move'
  const startX = event.clientX
  const view = event.currentTarget.ownerDocument.defaultView ?? window
  const toMs = (clientX: number): number => msOf((clientX - startX) / Math.max(px, 1e-6))
  report(edge, 0, 'begin')
  const move = (next: PointerEvent): void => { report(edge, toMs(next.clientX), 'move') }
  const up = (next: PointerEvent): void => {
    view.removeEventListener('pointermove', move)
    view.removeEventListener('pointerup', up)
    view.removeEventListener('pointercancel', up)
    report(edge, toMs(next.clientX), 'end')
  }
  view.addEventListener('pointermove', move)
  view.addEventListener('pointerup', up)
  view.addEventListener('pointercancel', up)
}

const LANE_ICON = {
  sub: 'M4 5h12M10 5v11',
  voice: 'M10 3.5a2.5 2.5 0 0 1 2.5 2.5v4a2.5 2.5 0 0 1-5 0V6A2.5 2.5 0 0 1 10 3.5ZM5.5 10a4.5 4.5 0 0 0 9 0M10 14.5V17',
  fx: 'm10 3 1.5 4.5L16 9l-4.5 1.5L10 15l-1.5-4.5L4 9l4.5-1.5Z',
} as const

/**
 * A lane's icon, as the head of its row.
 * @param props - The icon's name and colour.
 * @returns The icon.
 */
export function LaneIcon({ name, color }: { name: keyof typeof LANE_ICON; color: string }): React.JSX.Element {
  return <svg className="ec-lane-icon" viewBox="0 0 20 20" style={{ color }} aria-hidden="true"><path d={LANE_ICON[name]} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
}

const frameOf = (ms: number): number => ms * FPS / 1000
const msOf = (frames: number): number => frames * 1000 / FPS

/** The label of a picture effect or a transition. */
const labelOf = (kind: string): string => EFFECTS.find(([name]) => name === kind)?.[1] ?? (isTransitionKind(kind) ? TRANSITIONS[kind].label ?? kind : kind)


/**
 * The rows the card adds to the timeline.
 * @param input - The timeline state, the lines and texts, the sound of the files and what a click does.
 * @returns The text and sound rows under the picture track, and the effects row under the sound-effect track.
 */
export function museLanes(input: LaneInput): MuseLane[] {
  const { state, cues, texts, totalMs } = input
  const pictures = pictureItems(state)
  const at = (closedMs: number): number => timelineMsOf(state, closedMs)
  const textLane: MuseLane = {
    key: 'text', after: 'V1', height: texts.length === 0 ? 20 : 34, head: <LaneIcon name="sub" color="var(--ec-sub)" />,
    render: (px) => <>
      {cues.map((cue, index) => {
        const left = frameOf(at(cue.startMs)) * px
        return <span key={`${cue.cue}:${String(index)}`} className={`ec-blk ec-cue-blk${cue.cue === input.picked ? ' on' : ''}`} style={{ left, width: Math.max(2, frameOf(cue.endMs - cue.startMs) * px - 2) }}
          onPointerDown={(event) => { input.pickText(cue.cue); dragFrom(event, px, (edge, deltaMs, phase) => { input.dragText(cue.cue, 'cue', edge, deltaMs, phase) }) }}>{cue.text}</span>
      })}
      {texts.map((text) => {
        const left = frameOf(at(text.startMs)) * px
        const end = Math.min(text.endMs ?? totalMs, totalMs)
        return <span key={text.id} className={`ec-blk ec-tblk${text.id === input.picked ? ' on' : ''}`} style={{ left, width: Math.max(14, frameOf(end - text.startMs) * px - 2) }}
          onPointerDown={(event) => { input.pickText(text.id); dragFrom(event, px, (edge, deltaMs, phase) => { input.dragText(text.id, 'text', edge, deltaMs, phase) }) }}><b>{input.labels.watermark}</b>{text.text}</span>
      })}
    </>,
  }
  const voiceLane: MuseLane = {
    key: 'voice', after: 'V1', height: 18, head: <LaneIcon name="voice" color="var(--ec-voice)" />,
    render: px => <>{pictures.map((item) => {
      const width = item.durationInFrames * px
      const peaks = item.src === undefined ? undefined : input.peaksOf(item.src)
      const count = Math.max(1, Math.floor(width / 4))
      const fromMs = msOf(item.srcInFrame ?? 0)
      const lengthMs = msOf(item.durationInFrames) * rateOf(item)
      return <span key={item.id} className="ec-blk ec-voice-blk" style={{ left: item.startFrame * px, width: Math.max(2, width - 2) }}>
        {peaks === undefined || peaks.peaks.length === 0 ? null : Array.from({ length: count }, (_, index) => {
          const sample = Math.floor((fromMs + lengthMs * (index + 0.5) / count) / peaks.durationMs * peaks.peaks.length)
          return <i key={index} style={{ height: `${String(Math.round(15 + 85 * (peaks.peaks[sample] ?? 0)))}%` }} />
        })}
      </span>
    })}</>,
  }
  const fxLane: MuseLane = {
    key: 'fx', after: SOUND_TRACKS.sfx, height: 18, head: <LaneIcon name="fx" color="var(--ec-fx)" />,
    render: px => <>{pictures.flatMap((item, index) => {
      const into = index === 0 ? undefined : (state.transitions ?? []).find(transition => transition.incomingItemId === item.id)
      const rate = rateOf(item)
      const kinds = [...(into === undefined ? [] : [into.type]), ...effectsOf(item.props), ...(rate === 1 ? [] : [rate < 1 ? 'slow' : 'fast'])]
      if (kinds.length === 0) return []
      return [<span key={item.id} className="ec-blk ec-fx-blk" style={{ left: item.startFrame * px, width: Math.max(14, item.durationInFrames * px - 2) }}
        onPointerDown={(event) => { event.stopPropagation(); input.selectItem(item.id) }}>{kinds.map(labelOf).join(' · ')}</span>]
    })}</>,
  }
  return [textLane, voiceLane, fxLane]
}


/**
 * The gaps between picture clips, hatched on the picture track: the export joins the clips, so a gap takes no time in the video.
 * @param state - The timeline state.
 * @param label - The words shown in a gap wide enough for them.
 * @returns What the timeline draws over a track's row.
 */
export function gapOverlay(state: StateLike, label: string): (trackId: string, px: number) => React.ReactNode {
  const gaps = gapsOf(state)
  return (trackId, px) => (trackId !== 'V1' ? null : <>{gaps.map(gap => <span key={gap.from} className="ec-gap-hint" title={label}
    style={{ left: gap.from * px, width: (gap.to - gap.from) * px }}>{(gap.to - gap.from) * px >= 84 ? label : null}</span>)}</>)
}

/**
 * The placeholder clips on the picture track, each marked with its package and where that package stands, over the clip itself.
 * @param state - The timeline state.
 * @param label - The words for a placeholder clip: its package's name and status.
 * @returns What the timeline draws over a track's row.
 */
export function waitingOverlay(
  state: StateLike, label: (pkg: number) => { readonly name: string; readonly status: string; readonly state: string; readonly reason?: string },
  packageOf: (item: ItemLike) => number | undefined = waitingPackage,
): (trackId: string, px: number) => React.ReactNode {
  const waiting = pictureItems(state).flatMap((item) => { const pkg = packageOf(item); return pkg === undefined ? [] : [{ item, pkg }] })
  return (trackId, px) => (trackId !== 'V1' ? null : <>{waiting.map(({ item, pkg }) => {
    const { name, status, state: where, reason } = label(pkg)
    return <span key={item.id} className="ec-wait-blk" data-state={where} title={[name, status, reason].filter(Boolean).join(' · ')}
      style={{ left: item.startFrame * px, width: Math.max(2, item.durationInFrames * px - 2) }}>
      <b>{status}</b><small>{name}</small></span>
  })}</>)
}
