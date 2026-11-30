/**
 * The card's timeline: six lanes under one ruler, fitted to the width of the card — the picture (one block per segment, its frames
 * and its length), the subtitle lines, the original sound, the sound effects, the picture effects and transitions, and the music.
 * Edits go through OpenChatCut's editor commands, so they are undone and saved like every other edit: a segment is selected by a
 * click, trimmed by its edges, moved by dragging it among the others; a sound effect is moved by dragging it.
 *
 * @module
 */
import React, { useEffect, useRef, useState } from 'react'
import type { OnScreenText, PlacedCue } from './cut.ts'
import { SOUND_TRACKS, rateOf, segmentOfClip } from './cut.ts'
import { EFFECTS, effectsOf } from './effects.ts'
import { FPS } from './episode.ts'
import { TRANSITIONS, isTransitionKind } from './transitions.ts'

/** A clip as the lanes read it. */
export interface LaneItem {
  readonly id: string
  readonly track: string
  readonly kind: string
  readonly startFrame: number
  readonly durationInFrames: number
  readonly srcInFrame?: number
  readonly src?: string
  readonly playbackRate?: number
  readonly props?: Readonly<Record<string, unknown>>
}

/** A transition as the lanes read it. */
export interface LaneTransition {
  readonly id: string
  readonly type: string
  readonly incomingItemId: string
  readonly durationInFrames: number
}

/** The editor commands the lanes use. */
export interface LaneCommands {
  selectItem(id: string | null): void
  setItemTiming(id: string, timing: { srcInFrame?: number; durationInFrames?: number; ripple?: boolean }): void
  moveItem(id: string, to: { startFrame?: number; track?: string }): void
  reorderTrackItems(track: string, orderedIds: readonly string[]): void
  removeItem(id: string): void
  beginHistoryGesture(): void
  endHistoryGesture(): void
}

/** The sound of a video file: peaks over its whole length. */
export interface Peaks {
  readonly peaks: readonly number[]
  readonly durationMs: number
}

/** What the lanes need from the card. */
export interface LanesProps {
  readonly items: readonly LaneItem[]
  readonly transitions: readonly LaneTransition[]
  readonly selectedId: string | null
  readonly cues: readonly PlacedCue[]
  /** Text on the picture besides the lines (the watermark), drawn on a second row of the text lane. */
  readonly texts: readonly OnScreenText[]
  readonly totalMs: number
  readonly commands: LaneCommands
  /** Move the playhead. */
  readonly seek: (ms: number) => void
  /** Called with a function that moves the drawn playhead; the card calls it as the picture plays. */
  readonly bindHead: (move: ((ms: number) => void) | null) => void
  /** The sound of a file, once it has been read. */
  readonly peaksOf: (src: string) => Peaks | undefined
  /** A file's strip of frames (its address and width over height), once it has loaded. */
  readonly stripOf: (src: string) => { readonly url: string; readonly ratio: number } | undefined
  /** Segments being made again, by production segment id. */
  readonly busy: readonly string[]
  /** Segments that play a regenerated version, by production segment id. */
  readonly fresh: readonly string[]
  /** Pick a subtitle line by its piece on the timeline. */
  readonly pickCue: (cue: string) => void
  readonly labels: { readonly remove: string; readonly watermark: string }
}

const LANE_ICON = {
  sub: 'M4 5h12M10 5v11',
  voice: 'M10 3.5a2.5 2.5 0 0 1 2.5 2.5v4a2.5 2.5 0 0 1-5 0V6A2.5 2.5 0 0 1 10 3.5ZM5.5 10a4.5 4.5 0 0 0 9 0M10 14.5V17',
  sfx: 'M3 10h1.5M6 7v6M9 4v12M12 7v6M15 9v2M17 10h0',
  fx: 'm10 3 1.5 4.5L16 9l-4.5 1.5L10 15l-1.5-4.5L4 9l4.5-1.5Z',
  bgm: 'M8 15.5V5l8-1.5V14M8 15.5a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM16 14a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
} as const

function LaneIcon({ name, color }: { name: keyof typeof LANE_ICON; color: string }): React.JSX.Element {
  return <svg viewBox="0 0 20 20" style={{ color }} aria-hidden="true"><path d={LANE_ICON[name]} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
}

const msOf = (frames: number): number => frames * 1000 / FPS
const framesOf = (ms: number): number => Math.round(ms * FPS / 1000)

/** Ruler steps, in seconds, from fine to coarse. */
const STEPS = [1, 2, 5, 10, 15, 30, 60]

/** The label of a picture effect or a transition. */
const labelOf = (kind: string): string => EFFECTS.find(([name]) => name === kind)?.[1] ?? (isTransitionKind(kind) ? TRANSITIONS[kind].label ?? kind : kind)

/** Height of the frames in a picture block, in pixels; the CSS of `.ec-seg` gives the same. */
const FRAME_H = 50

/** The strip of frames of a block, moved so that it starts at the frame the clip starts with. */
function stripStyle(strip: { readonly url: string; readonly ratio: number }, item: LaneItem, peaks: Peaks | undefined): React.CSSProperties {
  const width = FRAME_H * strip.ratio
  const offset = peaks === undefined || peaks.durationMs <= 0 ? 0 : msOf(item.srcInFrame ?? 0) / peaks.durationMs * width
  return { backgroundImage: `url("${strip.url}")`, backgroundSize: `${String(width)}px ${String(FRAME_H)}px`, backgroundPosition: `${String(-offset)}px 0` }
}

/** A drag in progress. */
type Drag =
  | { readonly mode: 'trim-left' | 'trim-right'; readonly id: string; readonly x: number; readonly item: LaneItem }
  | { readonly mode: 'reorder'; readonly id: string; readonly x: number; readonly at: number }
  | { readonly mode: 'slide'; readonly id: string; readonly x: number; readonly item: LaneItem }
  | { readonly mode: 'seek' }

/** The timeline of the card. */
export function Lanes(props: LanesProps): React.JSX.Element {
  const { items, transitions, selectedId, cues, totalMs, commands } = props
  const box = useRef<HTMLDivElement>(null)
  const head = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(600)
  const [drag, setDrag] = useState<Drag | undefined>(undefined)
  const [reorderAt, setReorderAt] = useState<number | undefined>(undefined)
  useEffect(() => {
    const element = box.current
    if (element === null) return undefined
    const observer = new ResizeObserver(() => { setWidth(element.clientWidth) })
    observer.observe(element)
    setWidth(element.clientWidth)
    return () => { observer.disconnect() }
  }, [])
  const span = Math.max(totalMs, 1000)
  const scale = width / span
  const x = (ms: number): number => ms * scale
  useEffect(() => {
    props.bindHead((ms) => { if (head.current !== null) head.current.style.transform = `translateX(${String(x(ms))}px)` })
    return () => { props.bindHead(null) }
  }, [scale])

  const pictures = items.filter(item => item.track === 'V1' && item.kind === 'video').toSorted((left, right) => left.startFrame - right.startFrame)
  const sfx = items.filter(item => item.track === SOUND_TRACKS.sfx)
  const bgm = items.filter(item => item.track === SOUND_TRACKS.bgm)
  // Sound effects that overlap go on a second row.
  const rows = new Map<string, number>()
  const ends: number[] = []
  for (const item of sfx.toSorted((left, right) => left.startFrame - right.startFrame)) {
    const row = ends.findIndex(end => end <= item.startFrame)
    const at = row < 0 ? ends.length : row
    ends[at] = item.startFrame + item.durationInFrames
    rows.set(item.id, at)
  }
  const sfxRows = Math.max(1, ends.length)

  const msAt = (clientX: number): number => {
    const rect = box.current?.getBoundingClientRect()
    return rect === undefined ? 0 : Math.max(0, Math.min(span, (clientX - rect.left) / scale))
  }
  const begin = (event: React.PointerEvent, next: Drag): void => {
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    if (next.mode !== 'seek') commands.beginHistoryGesture()
    setDrag(next)
  }
  const move = (event: React.PointerEvent): void => {
    if (drag === undefined) return
    const deltaMs = (event.clientX - (drag.mode === 'seek' ? 0 : drag.x)) / scale
    if (drag.mode === 'seek') { props.seek(msAt(event.clientX)); return }
    if (drag.mode === 'trim-right') {
      const frames = Math.max(framesOf(500), drag.item.durationInFrames + framesOf(deltaMs))
      commands.setItemTiming(drag.id, { durationInFrames: frames, ripple: true })
    } else if (drag.mode === 'trim-left') {
      const rate = rateOf(drag.item)
      const cut = Math.min(drag.item.durationInFrames - framesOf(500), Math.max(-Math.floor((drag.item.srcInFrame ?? 0) / rate), framesOf(deltaMs)))
      commands.setItemTiming(drag.id, { srcInFrame: (drag.item.srcInFrame ?? 0) + Math.round(cut * rate), durationInFrames: drag.item.durationInFrames - cut, ripple: true })
    } else if (drag.mode === 'slide') {
      commands.moveItem(drag.id, { startFrame: Math.max(0, drag.item.startFrame + framesOf(deltaMs)) })
    } else {
      const at = msAt(event.clientX)
      const index = pictures.findIndex(item => at < msOf(item.startFrame + item.durationInFrames / 2))
      setReorderAt(index < 0 ? pictures.length : index)
    }
  }
  const end = (): void => {
    if (drag?.mode === 'reorder' && reorderAt !== undefined) {
      const ids = pictures.map(item => item.id).filter(id => id !== drag.id)
      const from = pictures.findIndex(item => item.id === drag.id)
      ids.splice(reorderAt > from ? reorderAt - 1 : reorderAt, 0, drag.id)
      if (ids.some((id, index) => id !== pictures[index]?.id)) commands.reorderTrackItems('V1', ids)
    }
    if (drag !== undefined && drag.mode !== 'seek') commands.endHistoryGesture()
    setDrag(undefined)
    setReorderAt(undefined)
  }

  const tick = STEPS.find(step => x(step * 1000) >= 56) ?? 60
  const marks = Array.from({ length: Math.floor(span / (tick * 1000)) + 1 }, (_, index) => index * tick)
  const waveBars = (item: LaneItem): React.JSX.Element[] => {
    const peaks = item.src === undefined ? undefined : props.peaksOf(item.src)
    const w = x(msOf(item.durationInFrames))
    const count = Math.max(1, Math.floor(w / 4))
    if (peaks === undefined || peaks.peaks.length === 0) return []
    const fromMs = msOf(item.srcInFrame ?? 0)
    const lengthMs = msOf(item.durationInFrames) * rateOf(item)
    return Array.from({ length: count }, (_, index) => {
      const at = Math.floor((fromMs + lengthMs * (index + 0.5) / count) / peaks.durationMs * peaks.peaks.length)
      return <i key={index} style={{ height: `${String(Math.round(15 + 85 * (peaks.peaks[at] ?? 0)))}%` }} />
    })
  }

  return <div className="ec-tl" onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
    <div className="ec-labs" aria-hidden="true">
      <span className="ec-lab-ruler" />
      <span className="ec-lab-v" />
      <span className="ec-lab-s" style={{ height: props.texts.length === 0 ? 18 : 32 }}><LaneIcon name="sub" color="var(--ec-sub)" /></span>
      <LaneIcon name="voice" color="var(--ec-voice)" />
      <span className="ec-lab-sfx" style={{ height: 16 * sfxRows }}><LaneIcon name="sfx" color="var(--ec-sfx)" /></span>
      <LaneIcon name="fx" color="var(--ec-fx)" />
      <LaneIcon name="bgm" color="var(--ec-bgm)" />
    </div>
    <div className="ec-lanes" ref={box}>
      <div className="ec-ruler" onPointerDown={(event) => { props.seek(msAt(event.clientX)); begin(event, { mode: 'seek' }) }}>
        {marks.map(second => <span key={second} style={{ left: x(second * 1000) }}>{`${String(second)}s`}</span>)}
      </div>
      <div className="ec-lane ec-lane-v">
        {pictures.map((item, index) => {
          const left = x(msOf(item.startFrame)), w = x(msOf(item.durationInFrames))
          const segment = segmentOfClip(item)
          const strip = item.src === undefined ? undefined : props.stripOf(item.src)
          const into = index === 0 ? undefined : transitions.find(transition => transition.incomingItemId === item.id)
          return <React.Fragment key={item.id}>
            <div className={`ec-seg${item.id === selectedId ? ' on' : ''}${drag?.mode === 'reorder' && drag.id === item.id ? ' lift' : ''}`} style={{ left, width: Math.max(2, w - 2) }}
              onPointerDown={(event) => { commands.selectItem(item.id); props.seek(msOf(item.startFrame)); begin(event, { mode: 'reorder', id: item.id, x: event.clientX, at: index }) }}>
              {strip === undefined ? null : <span className="ec-strip" style={stripStyle(strip, item, props.peaksOf(item.src ?? ''))} />}
              <b className="ec-n">{String(index + 1)}</b>
              {w < 44 ? null : <span className="ec-d">{(msOf(item.durationInFrames) / 1000).toFixed(1)}</span>}
              {props.fresh.includes(segment) ? <i className="ec-newdot" /> : null}
              {props.busy.includes(segment) ? <span className="ec-mk"><i className="ec-ring ec-spin" style={{ width: 18, height: 18 }} /></span> : null}
              {item.id !== selectedId ? null : <>
                <span className="ec-grip ec-grip-l" onPointerDown={(event) => { begin(event, { mode: 'trim-left', id: item.id, x: event.clientX, item }) }} />
                <span className="ec-grip ec-grip-r" onPointerDown={(event) => { begin(event, { mode: 'trim-right', id: item.id, x: event.clientX, item }) }} />
              </>}
            </div>
            {into === undefined ? null : <span className="ec-tr" style={{ left }} title={labelOf(into.type)}><LaneIcon name="fx" color="var(--ec-fx)" /></span>}
          </React.Fragment>
        })}
        {reorderAt === undefined ? null : <span className="ec-drop" style={{ left: reorderAt >= pictures.length ? x(totalMs) : x(msOf(pictures[reorderAt]?.startFrame ?? 0)) }} />}
      </div>
      <div className="ec-lane ec-lane-s" style={{ height: props.texts.length === 0 ? 18 : 32 }}>
        {props.texts.map(text => <span key={text.id} className="ec-blk ec-tblk" style={{ left: x(text.startMs), width: Math.max(14, x(Math.min(text.endMs ?? totalMs, totalMs) - text.startMs) - 2) }}
          onPointerDown={(event) => { event.stopPropagation(); props.seek(text.startMs); props.pickCue(text.id) }}><b>{props.labels.watermark}</b>{text.text}</span>)}
        {cues.map((cue, index) => <span key={`${cue.cue}:${String(index)}`} className="ec-blk" style={{ left: x(cue.startMs), width: Math.max(2, x(cue.endMs - cue.startMs) - 2) }}
          onPointerDown={(event) => { event.stopPropagation(); props.seek(cue.startMs); props.pickCue(cue.cue) }}>{cue.text}</span>)}
      </div>
      <div className="ec-lane ec-lane-o">
        {pictures.map(item => <span key={item.id} className="ec-blk" style={{ left: x(msOf(item.startFrame)), width: Math.max(2, x(msOf(item.durationInFrames)) - 2) }}>{waveBars(item)}</span>)}
      </div>
      <div className="ec-lane ec-lane-e" style={{ height: 16 * sfxRows }}>
        {sfx.map(item => {
          const name = item.props?.['name']
          return <span key={item.id} className={`ec-blk${item.id === selectedId ? ' on' : ''}`} style={{ left: x(msOf(item.startFrame)), width: Math.max(14, x(msOf(item.durationInFrames)) - 2), top: 2 + 16 * (rows.get(item.id) ?? 0) }}
            onPointerDown={(event) => { commands.selectItem(item.id); begin(event, { mode: 'slide', id: item.id, x: event.clientX, item }) }}>
            {typeof name === 'string' ? name : ''}
            {item.id !== selectedId ? null : <button type="button" className="ec-x" aria-label={props.labels.remove} onPointerDown={(event) => { event.stopPropagation() }} onClick={() => { commands.removeItem(item.id) }}>×</button>}
          </span>
        })}
      </div>
      <div className="ec-lane ec-lane-f">
        {pictures.flatMap((item, index) => {
          const into = index === 0 ? undefined : transitions.find(transition => transition.incomingItemId === item.id)
          const effects = [...(into === undefined ? [] : [into.type]), ...effectsOf(item.props), ...(rateOf(item) === 1 ? [] : [rateOf(item) < 1 ? 'slow' : 'fast'])]
          if (effects.length === 0) return []
          return [<span key={item.id} className="ec-blk" style={{ left: x(msOf(item.startFrame)), width: Math.max(14, x(msOf(item.durationInFrames)) - 2) }}
            onPointerDown={(event) => { event.stopPropagation(); commands.selectItem(item.id) }}>{effects.map(labelOf).join(' · ')}</span>]
        })}
      </div>
      <div className="ec-lane ec-lane-b">
        {bgm.map(item => {
          const name = item.props?.['name']
          return <span key={item.id} className={`ec-blk${item.id === selectedId ? ' on' : ''}`} style={{ left: x(msOf(item.startFrame)), width: Math.max(14, x(msOf(item.durationInFrames)) - 2) }}
            onPointerDown={(event) => { event.stopPropagation(); commands.selectItem(item.id) }}>
            <b className="ec-tn">{typeof name === 'string' ? name : ''}</b>
            {item.id !== selectedId ? null : <button type="button" className="ec-x" aria-label={props.labels.remove} onPointerDown={(event) => { event.stopPropagation() }} onClick={() => { commands.removeItem(item.id) }}>×</button>}
          </span>
        })}
      </div>
      <div className="ec-head" ref={head} />
    </div>
  </div>
}
