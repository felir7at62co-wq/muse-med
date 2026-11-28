/**
 * The edit card: a narrow column of the episodes that are ready, and for the chosen episode the cut with OpenChatCut's own
 * timeline. The person plays the cut, trims, moves and deletes segments, puts a transition between two of them, edits the
 * subtitle lines, regenerates a segment, and exports the episode as a video or a 剪映 draft. The card only asks; the host
 * confirms money and makes files, and opens what was made.
 *
 * @module
 */
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Timeline } from '../../../third_party/openchatcut-card/src/components/timeline/Timeline'
import { useEditor } from '../../../third_party/openchatcut-card/src/editor/store'
import { copyFor } from './copy.ts'
import type { Translate } from './copy.ts'
import { closedAt, cutOf, keyOfCut, pictureItems, placeCues, playedOf, saveStep, segmentOfClip, versionPlacements } from './cut.ts'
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

/** What an export is making, and what it made: a video or a 剪映 draft, for one episode. */
export type ExportKind = 'video' | 'draft'

/** The state of the last export of an episode, as the card shows it under the episode's title. */
export type ExportState =
  | { readonly status: 'running'; readonly kind: ExportKind }
  | { readonly status: 'done'; readonly kind: ExportKind; readonly name: string; readonly path: string; readonly notes: readonly string[] }
  | { readonly status: 'failed'; readonly kind: ExportKind; readonly message: string }

/** What the host gives the card. */
export interface CardHost {
  /** The estimated cost of regenerating a segment, in fen; null when there is no price yet. */
  quote(request: RegenerateRequest): number | null
  /** Ask for a regeneration. The host confirms the cost with the person before anything is made. */
  regenerate(request: RegenerateRequest): void
  /** The cut changed. The host keeps it where the export and the 剪映 draft can read it. */
  save?(cut: CutState): void
  /** Export the episode as a video with the subtitles and the watermark burned in, or as a 剪映 draft; the host reports the result through `exports`. */
  export?(cut: CutState, kind: ExportKind): void
  /** Open what an export made with its default application, or show it in the file manager. */
  open?(path: string, action: 'open' | 'reveal'): void
  /** Throw the saved cut of an episode away and start it again from the shots. */
  reset?(episode: number): void
}

/** What the card needs to know about the machine and the language. */
export interface CardSetting {
  /** The language of the page, such as `zh-CN`. */
  readonly language?: string
  /** Whether a 剪映 draft can be made here. */
  readonly draft?: boolean
  /** Whether the machine can open a file; without it the card offers no 打开 or 在访达中显示. */
  readonly canOpen?: boolean
  /** Which file manager shows a file: Finder names the action 在访达中显示. */
  readonly fileManager?: 'finder' | 'explorer' | 'directory' | null
  /** The last export of each episode. */
  readonly exports?: Readonly<Record<number, ExportState>>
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

const yuan = (fen: number): string => `¥${(fen / 100).toFixed(2)}`
const clock = (ms: number): string => `${String(Math.floor(ms / 60000))}:${(ms % 60000 / 1000).toFixed(1).padStart(4, '0')}`
const seconds = (ms: number): string => (ms / 1000).toFixed(1)
const parseSeconds = (text: string): number | undefined => { const value = Number(text.trim().replace(/^0*:/u, '')); return Number.isFinite(value) ? Math.round(value * 1000) : undefined }

/** The line icons of the card, drawn on a 20 by 20 grid like DS Bot's own. */
const ICONS = {
  check: 'm4.500 10.500 3.600 3.500 7.400-8',
  play: 'M7 4.800v10.400a.6.6 0 0 0 .9.5l8-5.200a.6.6 0 0 0 0-1L7.900 4.300a.6.6 0 0 0-.9.5Z',
  pause: 'M7 4.500v11M13 4.500v11',
  export: 'M10 3.500v9M6.500 7 10 3.500 13.500 7M4 12.500v2.500A1.500 1.500 0 0 0 5.500 16.500h9a1.500 1.500 0 0 0 1.500-1.500v-2.500',
  chevron: 'm6 8 4 4 4-4',
  film: 'M4.500 4h11a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM7 4v12M13 4v12M3.500 8H7M3.500 12H7M13 8h3.500M13 12h3.500',
  draft: 'M4.500 5.500h11M4.500 10h11M4.500 14.500h6.500',
  regenerate: 'M16 10a6 6 0 1 1-1.800-4.300M16 4v3.700h-3.700',
  open: 'M8.500 4.500H5a1 1 0 0 0-1 1V15a1 1 0 0 0 1 1h9.500a1 1 0 0 0 1-1v-3.500M11.500 4h4.500v4.500M16 4l-7 7',
  folder: 'M3.500 6a1.500 1.500 0 0 1 1.500-1.500h3l1.500 1.800h5.500A1.500 1.500 0 0 1 16.500 7.800V14a1.500 1.500 0 0 1-1.500 1.500H5A1.500 1.500 0 0 1 3.500 14Z',
  close: 'M5.500 5.500l9 9M14.500 5.500l-9 9',
} as const

function Glyph({ name }: { name: keyof typeof ICONS }): React.JSX.Element {
  return <svg className="ec-g" viewBox="0 0 20 20" aria-hidden="true"><path d={ICONS[name]} /></svg>
}

function Ring({ percent, size = 16 }: { percent: number; size?: number }): React.JSX.Element {
  return <i className="ec-ring" style={{ '--p': percent, width: size, height: size } as React.CSSProperties} />
}

function Making({ episode }: { episode: EpisodeData }): React.JSX.Element {
  return <div className="ec-making"><div className="ec-bigwrap"><div className="ec-big" style={{ '--p': episode.progress ?? 0 } as React.CSSProperties} /><b>{episode.state === 'make' ? `${String(episode.progress ?? 0)}%` : ''}</b></div></div>
}

/** The export button and its menu: a video, or a 剪映 draft where the host can make one. */
function ExportMenu({ t, draft, busy, onPick }: { t: Translate; draft: boolean; busy: boolean; onPick: (kind: ExportKind) => void }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return undefined
    const away = (event: PointerEvent): void => { if (box.current !== null && !box.current.contains(event.target as Node)) setOpen(false) }
    const key = (event: KeyboardEvent): void => { if (event.key === 'Escape') { setOpen(false); box.current?.querySelector('button')?.focus() } }
    box.current?.ownerDocument.addEventListener('pointerdown', away)
    box.current?.ownerDocument.addEventListener('keydown', key)
    box.current?.querySelector<HTMLButtonElement>('[role=menuitem]')?.focus()
    return () => {
      box.current?.ownerDocument.removeEventListener('pointerdown', away)
      box.current?.ownerDocument.removeEventListener('keydown', key)
    }
  }, [open])
  const pick = (kind: ExportKind): void => { setOpen(false); onPick(kind) }
  return <div className="ec-menuwrap" ref={box}>
    <button type="button" className="ec-btn ec-export" aria-haspopup="menu" aria-expanded={open} disabled={busy} onClick={() => { setOpen(value => !value) }}>
      <Glyph name="export" /><span>{t('Export')}</span><Glyph name="chevron" />
    </button>
    {!open ? null : <div className="ec-menu" role="menu">
      <button type="button" role="menuitem" onClick={() => { pick('video') }}><Glyph name="film" /><span>{t('Export video')}</span></button>
      {!draft ? null : <button type="button" role="menuitem" onClick={() => { pick('draft') }}><Glyph name="draft" /><span>{t('Export 剪映 draft')}</span></button>}
    </div>}
  </div>
}

/** What the last export made, with the ways to open it; while it runs, a quiet line that says so. */
function ExportResult({ t, state, setting, host, onClose }: { t: Translate; state: ExportState; setting: CardSetting; host: CardHost; onClose: () => void }): React.JSX.Element {
  if (state.status === 'running') {
    return <div className="ec-result ec-running" role="status"><Ring percent={35} size={14} /><span>{t(state.kind === 'video' ? 'Exporting…' : 'Making the draft…')}</span></div>
  }
  if (state.status === 'failed') {
    return <div className="ec-result ec-failed" role="alert"><span className="ec-result-text" title={state.message}>{state.message}</span>
      <button type="button" className="ec-icon" aria-label={t('Close')} title={t('Close')} onClick={onClose}><Glyph name="close" /></button></div>
  }
  const canOpen = setting.canOpen === true && host.open !== undefined
  const reveal = setting.fileManager === 'finder' ? t('Show in Finder') : t('Show in folder')
  return <div className="ec-result" role="status">
    <span className="ec-result-icon"><Glyph name={state.kind === 'video' ? 'film' : 'draft'} /></span>
    <span className="ec-result-text"><b title={state.name}>{state.name}</b>{state.notes.length === 0 ? null : <small title={state.notes.join('\n')}>{state.notes.join('；')}</small>}</span>
    {!canOpen ? null : <>
      {state.kind !== 'video' ? null : <button type="button" className="ec-btn ec-quiet" onClick={() => { host.open?.(state.path, 'open') }}><Glyph name="open" /><span>{t('Open')}</span></button>}
      <button type="button" className="ec-btn ec-quiet" onClick={() => { host.open?.(state.path, 'reveal') }}><Glyph name="folder" /><span>{reveal}</span></button>
    </>}
    <button type="button" className="ec-icon" aria-label={t('Close')} title={t('Close')} onClick={onClose}><Glyph name="close" /></button>
  </div>
}

function Edit({ episode, host, onCut, setting, t }: { episode: EpisodeData; host: CardHost; onCut: (cut: CutState) => void; setting: CardSetting; t: Translate }): React.JSX.Element {
  const editor: EditorLike = useEditor(useMemo(() => docOf(episode), []))
  const player = useMemo(() => new SequencePlayer(), [])
  const playerRef = useRef(player)
  const stage = useRef<HTMLDivElement>(null)
  const line = useRef<HTMLDivElement>(null)
  const time = useRef<HTMLSpanElement>(null)
  const [playing, setPlaying] = useState(false)
  const [cues, setCues] = useState<readonly Cue[]>(episode.cut?.cues ?? episode.cues ?? [])
  const [hidden, setHidden] = useState<ExportState | undefined>(undefined)
  const state = editor.state
  const stateRef = useRef(state)
  stateRef.current = state
  const placed = useMemo(() => placeCues(cues, state), [cues, state.items])
  const cut = useMemo(() => cutOf(episode.number, state, cues), [state, cues])

  useEffect(() => {
    stage.current?.prepend(player.node)
    return () => { player.destroy() }
  }, [])
  useEffect(() => {
    const on = (): void => { setPlaying(true) }
    const off = (): void => { setPlaying(false) }
    player.addEventListener('play', on)
    player.addEventListener('pause', off)
    player.addEventListener('ended', off)
    return () => { player.removeEventListener('play', on); player.removeEventListener('pause', off); player.removeEventListener('ended', off) }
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
  // The subtitle over the picture and the time under it follow the playhead without drawing the card again.
  useEffect(() => {
    const show = (event: { detail: { frame: number } }): void => {
      const ms = closedAt(stateRef.current, event.detail.frame * 1000 / FPS)
      const hit = placed.find(cue => ms >= cue.startMs && ms < cue.endMs)
      if (line.current !== null) line.current.textContent = hit?.text ?? ''
      if (time.current !== null) time.current.textContent = clock(ms)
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
    const key = keyOfCut(cut)
    const step = saveStep(savedKey.current, key)
    if (step === 'seed') { savedKey.current = key; return undefined }
    if (step === 'skip') { unsaved.current = undefined; return undefined }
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
  const price = request === undefined ? null : host.quote(request)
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
  const exported = setting.exports?.[episode.number]
  const shown = exported === undefined || exported === hidden ? undefined : exported
  return <div className="ec-pane">
    {episode.stale !== true ? null : <div className="ec-warn" role="alert">
      <span>{t('The video of this episode changed after it was cut; the cut may not match the picture')}</span>
      {host.reset === undefined ? null : <button type="button" className="ec-btn ec-quiet" onClick={() => { unsaved.current = undefined; host.reset?.(episode.number) }}>{t('Start again')}</button>}
    </div>}
    <div className="ec-top">
      <h1>{t('Episode {n}', { n: episode.number })}</h1>
      <span className="ec-total">{clock(total)}</span>
      <span className="ec-gap" />
      {request === undefined ? null : <button type="button" className="ec-btn ec-quiet" disabled={busy} onClick={() => { host.regenerate(request) }}>
        {busy ? <Ring percent={40} size={14} /> : <Glyph name="regenerate" />}
        <span>{t('Regenerate')}</span>{price === null ? null : <small>{yuan(price)}</small>}
      </button>}
      {host.export === undefined ? null : <ExportMenu t={t} draft={setting.draft === true} busy={exported?.status === 'running'} onPick={(kind) => { setHidden(undefined); host.export?.(cut, kind) }} />}
    </div>
    {shown === undefined ? null : <ExportResult t={t} state={shown} setting={setting} host={host} onClose={() => { setHidden(shown) }} />}
    <div className="ec-center">
      <div className="ec-preview">
        <div className="ec-stage" ref={stage}>
          <div className="ec-sub" ref={line} />
          <div className="ec-mark">{t('Content made by AI')}</div>
          <button type="button" className={`ec-stagebtn${playing ? ' on' : ''}`} aria-label={playing ? t('Pause') : t('Play')} onClick={() => { player.toggle() }}>
            {playing ? null : <span className="ec-bigplay"><Glyph name="play" /></span>}
          </button>
        </div>
        <div className="ec-transport">
          <button type="button" className="ec-play" aria-label={playing ? t('Pause') : t('Play')} title={playing ? t('Pause') : t('Play')} onClick={() => { player.toggle() }}>
            <Glyph name={playing ? 'pause' : 'play'} />
          </button>
          <span className="ec-time"><span ref={time}>0:00.0</span><i>/</i>{clock(total)}</span>
        </div>
      </div>
      <div className="ec-cues" aria-label={t('Subtitles')}>
        {rows.map(({ cue, first, last }) => <div className="ec-cue" key={cue.id}>
          <div className="ec-times">
            <input defaultValue={seconds(first.startMs)} key={`s${String(first.startMs)}`} onBlur={(event) => { nudge(cue.id, 'startMs', first.startMs, event.target.value) }} aria-label={t('Start')} />
            <i>–</i>
            <input defaultValue={seconds(last.endMs)} key={`e${String(last.endMs)}`} onBlur={(event) => { nudge(cue.id, 'endMs', last.endMs, event.target.value) }} aria-label={t('End')} />
          </div>
          <input className="ec-text" value={cue.text} onChange={(event) => { edit(cue.id, { text: event.target.value }) }} aria-label={t('Subtitle text')} />
        </div>)}
      </div>
    </div>
    <div className="ec-tl">
      {position < 1 ? null : <select className="ec-sel" value={into?.type ?? ''} onChange={(event) => { setTransition(event.target.value) }} aria-label={t('Transition')}>
        <option value="">{t('Transition')}</option>
        {offeredTransitions().map(([type, label]) => <option key={type} value={type}>{label}</option>)}
      </select>}
      <Timeline state={state as never} commands={editor.commands as never} playerRef={playerRef as never} projectId={`ep${String(episode.number)}`} />
    </div>
  </div>
}

/** The card. */
export function Card({ episodes, host, setting = {} }: { episodes: readonly EpisodeData[]; host: CardHost; setting?: CardSetting }): React.JSX.Element {
  const t = useMemo(() => copyFor(setting.language), [setting.language])
  // Only episodes that exist are listed; the one being made shows a small mark.
  const listed = episodes.filter(item => item.state !== 'wait')
  const [chosen, setChosen] = useState<number | undefined>(undefined)
  const episode = listed.find(item => item.number === chosen) ?? listed.find(item => item.state === 'done') ?? listed[0]
  // Where each episode was left: going back to one starts from there, not from the cut the page last read, which can be older
  // than the edits this card saves a moment after they are made.
  const left = useRef(new Map<number, LeftCut>())
  return <section className="ec" tabIndex={-1}>
    <nav className="ec-eps" aria-label={t('Episodes')}>
      {listed.map(item => <button key={item.number} type="button" className={`ec-ep${item.number === episode?.number ? ' on' : ''}`} aria-current={item.number === episode?.number ? 'true' : undefined}
        title={t('Episode {n}', { n: item.number })} onClick={() => { setChosen(item.number) }}>
        <span className="ec-epn">{String(item.number)}</span>
        <span className="ec-st">{item.state === 'done' ? <Glyph name="check" /> : <Ring percent={item.progress ?? 0} size={12} />}</span>
      </button>)}
    </nav>
    {episode === undefined ? null : episode.state === 'done' ? <Edit key={`${String(episode.number)}:${String(episode.epoch ?? 0)}`} episode={reopened(episode, left.current.get(episode.number))} host={host} setting={setting} t={t}
      onCut={(cut) => { left.current.set(episode.number, { epoch: episode.epoch ?? 0, cut }) }} /> : <div className="ec-pane"><div className="ec-top"><h1>{t('Episode {n}', { n: episode.number })}</h1></div><Making episode={episode} /></div>}
  </section>
}
