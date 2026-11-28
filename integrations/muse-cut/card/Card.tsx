/**
 * The edit card: a column of the episodes that are ready, and for the chosen episode the cut with OpenChatCut's own
 * timeline. The person trims, moves and deletes segments, puts a transition between two of them, edits the subtitle
 * lines, regenerates a segment and exports the episode. The card only asks; the host confirms money and makes files.
 *
 * @module
 */
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Timeline } from '../../../third_party/openchatcut-card/src/components/timeline/Timeline'
import { useEditor } from '../../../third_party/openchatcut-card/src/editor/store'
import { closedAt, cutOf, pictureItems, placeCues, playedOf, segmentOfClip, versionPlacements } from './cut.ts'
import type { Cue, CutState, StateLike } from './cut.ts'
import { FPS, docOf, reopened, segmentsOfEpisode } from './episode.ts'
import type { EpisodeData, LeftCut } from './episode.ts'
import { SequencePlayer } from './player.ts'
import { offeredTransitions } from './transitions.ts'

/** What the card asks the host to do. */
export interface RegenerateRequest {
  readonly episode: number
  readonly segment: string
  readonly shots: readonly string[]
  readonly fromMs: number
  readonly ms: number
}

/** What the host gives the card. */
export interface CardHost {
  /** The estimated cost of regenerating a segment, in fen; null when there is no price yet. */
  quote(request: RegenerateRequest): number | null
  /** Ask for a regeneration. The host confirms the cost with the person before anything is made. */
  regenerate(request: RegenerateRequest): void
  /** The cut changed. The host keeps it where the export and the 剪映 draft can read it. */
  save?(cut: CutState): void
  /** Export the episode as a video with the subtitles and the watermark burned in. */
  export?(cut: CutState): void
  /** Throw the saved cut of an episode away and start it again from the shots. */
  reset?(episode: number): void
}

interface Commands {
  addTransition(incomingItemId: string, type: string): string
  setTransition(id: string, patch: Record<string, unknown>): void
  removeTransition(id: string): void
  /** `durationInFrames` is the length of the new file, which the editor keeps the clip within. */
  relinkTimelineItem(id: string, next: { src: string; name: string; kind: string; durationInFrames: number }): unknown
  updateItemProps(id: string, patch: Record<string, unknown>): void
  setItemTiming(id: string, timing: { srcInFrame?: number; durationInFrames?: number }): void
}
interface EditorLike { readonly state: StateLike & { readonly selectedId: string | null }; readonly commands: Commands }

const yuan = (fen: number | null): string => (fen === null ? '¥ —' : `¥${(fen / 100).toFixed(2)}`)
const clock = (ms: number): string => `${String(Math.floor(ms / 60000))}:${(ms % 60000 / 1000).toFixed(1).padStart(4, '0')}`
const seconds = (ms: number): string => (ms / 1000).toFixed(1)
const parseSeconds = (text: string): number | undefined => { const value = Number(text.trim().replace(/^0*:/u, '')); return Number.isFinite(value) ? Math.round(value * 1000) : undefined }

function Ring({ percent, size = 16 }: { percent: number; size?: number }): React.JSX.Element {
  return <i className="ec-ring" style={{ '--p': percent, width: size, height: size } as React.CSSProperties} />
}

function Making({ episode }: { episode: EpisodeData }): React.JSX.Element {
  return <div className="ec-making"><div className="ec-bigwrap"><div className="ec-big" style={{ '--p': episode.progress ?? 0 } as React.CSSProperties} /><b>{episode.state === 'make' ? `${String(episode.progress ?? 0)}%` : ''}</b></div></div>
}

function Edit({ episode, host, onCut }: { episode: EpisodeData; host: CardHost; onCut: (cut: CutState) => void }): React.JSX.Element {
  const editor: EditorLike = useEditor(useMemo(() => docOf(episode), []))
  const player = useMemo(() => new SequencePlayer(), [])
  const playerRef = useRef(player)
  const stage = useRef<HTMLDivElement>(null)
  const line = useRef<HTMLDivElement>(null)
  const [cues, setCues] = useState<readonly Cue[]>(episode.cut?.cues ?? episode.cues ?? [])
  const state = editor.state
  const stateRef = useRef(state)
  stateRef.current = state
  const placed = useMemo(() => placeCues(cues, state), [cues, state.items])
  const cut = useMemo(() => cutOf(episode.number, state, cues), [state, cues])

  useEffect(() => {
    stage.current?.append(player.node)
    return () => { player.destroy() }
  }, [])
  // Space plays and pauses while the card has the focus, as in the upstream editor.
  useEffect(() => {
    const card = stage.current?.closest('.ec')
    if (!(card instanceof HTMLElement)) return undefined
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target
      if (event.code !== 'Space' || (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/u.test(target.tagName)))) return
      event.preventDefault()
      player.toggle()
    }
    card.addEventListener('keydown', onKey)
    return () => { card.removeEventListener('keydown', onKey) }
  }, [])
  // The preview follows every edit.
  useEffect(() => { player.setSegments(playedOf(state)) }, [state.items, state.transitions])
  // The subtitle shown over the picture follows the playhead without drawing the card again.
  useEffect(() => {
    const show = (event: { detail: { frame: number } }): void => {
      const ms = closedAt(stateRef.current, event.detail.frame * 1000 / FPS)
      const hit = placed.find(cue => ms >= cue.startMs && ms < cue.endMs)
      if (line.current !== null) line.current.textContent = hit?.text ?? ''
    }
    player.addEventListener('frameupdate', show)
    show({ detail: { frame: player.getCurrentFrame() } })
    return () => { player.removeEventListener('frameupdate', show) }
  }, [placed])
  // The host keeps the cut where the export and the draft can read it. A change is saved 300 ms after it is made, and at once when the
  // card goes away before that time is up, so the last change is not lost. What the card starts from is not saved again: opening an
  // episode must not write its cut, or two cards on one episode would fight over the first save.
  const unsaved = useRef<CutState | undefined>(undefined)
  const savedKey = useRef<string | undefined>(undefined)
  useEffect(() => {
    onCut(cut)
    const key = JSON.stringify(cut)
    if (savedKey.current === undefined) { savedKey.current = key; return undefined }
    if (key === savedKey.current) { unsaved.current = undefined; return undefined }
    unsaved.current = cut
    const timer = setTimeout(() => { unsaved.current = undefined; savedKey.current = key; host.save?.(cut) }, 300)
    return () => { clearTimeout(timer) }
  }, [cut])
  useEffect(() => () => {
    if (unsaved.current !== undefined) host.save?.(unsaved.current)
  }, [])
  // A regenerated segment replaces the picture of its clips in place; the edits around it stay, and a new file of another length is fitted.
  const applied = useRef(new Set<string>())
  useEffect(() => {
    for (const [segment, version] of Object.entries(episode.versions ?? {})) {
      const key = `${segment}=${version.src}`
      if (applied.current.has(key)) continue
      applied.current.add(key)
      const fromMs = segmentsOfEpisode(episode).find(item => item.id === segment)?.fromMs ?? 0
      for (const placement of versionPlacements(state.items, { id: segment, fromMs, src: version.src, ms: version.ms }, FPS)) {
        const kind = state.items.find(item => item.id === placement.id)?.kind ?? 'video'
        editor.commands.relinkTimelineItem(placement.id, { src: placement.src, name: placement.src.split('/').pop() ?? placement.src, kind, durationInFrames: placement.sourceFrames })
        editor.commands.updateItemProps(placement.id, { epBaseMs: placement.epBaseMs })
        editor.commands.setItemTiming(placement.id, { srcInFrame: placement.srcInFrame, durationInFrames: placement.durationInFrames })
      }
    }
  }, [episode.versions])

  const segments = segmentsOfEpisode(episode)
  const pictures = pictureItems(state)
  // A clip of the audio track selects the picture that plays beside it.
  const selectedItem = state.selectedId === null ? undefined : state.items.find(item => item.id === state.selectedId)
  const selected = selectedItem === undefined ? undefined : pictures.find(item => item.id === selectedItem.id) ?? pictures.find(item => item.startFrame === selectedItem.startFrame)
  const chosen = selected === undefined ? undefined : segments.find(segment => segment.id === segmentOfClip(selected))
  const busy = chosen !== undefined && (episode.busy ?? []).includes(chosen.id)
  // The new video replaces the whole segment from its start, so it is asked for at the length of the segment; the clips of the
  // segment then keep their trims in it.
  const request: RegenerateRequest | undefined = chosen === undefined
    ? undefined
    : { episode: episode.number, segment: chosen.id, shots: chosen.shots.map(shot => shot.id), fromMs: chosen.fromMs, ms: chosen.ms }
  const position = selected === undefined ? -1 : pictures.indexOf(selected)
  const into = selected === undefined ? undefined : (state.transitions ?? []).find(transition => transition.incomingItemId === selected.id)

  const setTransition = (type: string): void => {
    if (selected === undefined || position < 1) return
    if (type === '') { if (into !== undefined) editor.commands.removeTransition(into.id); return }
    if (into === undefined) editor.commands.addTransition(selected.id, type)
    else editor.commands.setTransition(into.id, { type })
  }
  const edit = (id: string, patch: Partial<Cue>): void => { setCues(current => current.map(cue => (cue.id === id ? { ...cue, ...patch } : cue))) }
  const nudge = (id: string, which: 'startMs' | 'endMs', pieceMs: number, typed: string): void => {
    const wanted = parseSeconds(typed)
    const cue = cues.find(item => item.id === id)
    if (wanted === undefined || cue === undefined) return
    const next = Math.max(0, cue[which] + wanted - pieceMs)
    edit(id, which === 'startMs' ? { startMs: Math.min(next, cue.endMs - 100) } : { endMs: Math.max(next, cue.startMs + 100) })
  }
  const total = cut.totalMs
  const rows = cues.flatMap((cue) => {
    const pieces = placed.filter(piece => piece.cue === cue.id)
    const first = pieces[0]
    const last = pieces.at(-1)
    return first === undefined || last === undefined ? [] : [{ cue, first, last }]
  })
  return <div className="ec-pane">
    {episode.stale !== true ? null : <div className="ec-warn" role="alert">
      <span>这一集的视频在剪辑之后变过了，剪辑可能对不上画面</span>
      {host.reset === undefined ? null : <button type="button" className="ec-pill" onClick={() => { unsaved.current = undefined; host.reset?.(episode.number) }}>重新开始</button>}
    </div>}
    <div className="ec-top"><h1>{`第 ${String(episode.number)} 集`}</h1><span className="ec-total">{clock(total)}</span>
      {host.export === undefined ? null : <button type="button" className="ec-pill ec-white" onClick={() => { host.export?.(cut) }}>导出</button>}
    </div>
    <div className="ec-center">
      <div className="ec-stagewrap"><div className="ec-stage" ref={stage}><div className="ec-sub" ref={line} /><div className="ec-mark">内容由AI生成</div></div></div>
      <div className="ec-cues" aria-label="字幕">
        {rows.map(({ cue, first, last }) => <div className="ec-cue" key={cue.id}>
          <div className="ec-times">
            <input defaultValue={seconds(first.startMs)} key={`s${String(first.startMs)}`} onBlur={(event) => { nudge(cue.id, 'startMs', first.startMs, event.target.value) }} aria-label="开始" />
            <input defaultValue={seconds(last.endMs)} key={`e${String(last.endMs)}`} onBlur={(event) => { nudge(cue.id, 'endMs', last.endMs, event.target.value) }} aria-label="结束" />
          </div>
          <input className="ec-text" value={cue.text} onChange={(event) => { edit(cue.id, { text: event.target.value }) }} aria-label="字幕文字" />
        </div>)}
      </div>
    </div>
    <div className="ec-bar">
      {position < 1 ? null : <select className="ec-sel" value={into?.type ?? ''} onChange={(event) => { setTransition(event.target.value) }} aria-label="转场">
        <option value="">转场</option>
        {offeredTransitions().map(([type, label]) => <option key={type} value={type}>{label}</option>)}
      </select>}
      <span className="ec-gap" />
      {request === undefined ? null : <button type="button" className="ec-pill" disabled={busy} onClick={() => { host.regenerate(request) }}>
        {busy ? <Ring percent={40} size={14} /> : <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M16 10a6 6 0 1 1-1.800-4.300" /><path d="M16 4v3.700h-3.700" /></svg>}
        重新生成<small>{yuan(host.quote(request))}</small>
      </button>}
    </div>
    <div className="ec-tl"><Timeline state={state as never} commands={editor.commands as never} playerRef={playerRef as never} projectId={`ep${String(episode.number)}`} /></div>
  </div>
}

/** The card. */
export function Card({ episodes, host }: { episodes: readonly EpisodeData[]; host: CardHost }): React.JSX.Element {
  // Only episodes that exist are listed; the one being made shows a small mark.
  const listed = episodes.filter(item => item.state !== 'wait')
  const [chosen, setChosen] = useState<number | undefined>(undefined)
  const episode = listed.find(item => item.number === chosen) ?? listed.find(item => item.state === 'done') ?? listed[0]
  // Where each episode was left: going back to one starts from there, not from the cut the page last read, which can be older
  // than the edits this card saves a moment after they are made.
  const left = useRef(new Map<number, LeftCut>())
  return <section className="ec" tabIndex={-1}>
    <nav className="ec-eps" aria-label="集">
      {listed.map(item => <button key={item.number} type="button" className={`ec-ep${item.number === episode?.number ? ' on' : ''}`} onClick={() => { setChosen(item.number) }}>
        <span>{`第 ${String(item.number)} 集`}</span>
        <span className="ec-st">{item.state === 'done' ? <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m4.500 10.500 3.600 3.500 7.400-8" /></svg> : <Ring percent={item.progress ?? 0} />}</span>
      </button>)}
    </nav>
    {episode === undefined ? null : episode.state === 'done' ? <Edit key={`${String(episode.number)}:${String(episode.epoch ?? 0)}`} episode={reopened(episode, left.current.get(episode.number))} host={host}
      onCut={(cut) => { left.current.set(episode.number, { epoch: episode.epoch ?? 0, cut }) }} /> : <div className="ec-pane"><div className="ec-top"><h1>{`第 ${String(episode.number)} 集`}</h1></div><Making episode={episode} /></div>}
  </section>
}
