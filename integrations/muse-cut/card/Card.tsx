/**
 * The edit card. One strip on top carries the episodes and the card's actions (undo, redo, quote, export). Under it, three columns:
 * on the left the things to pick (music, sound effects, transitions and picture effects, and the two volumes), the picture in the
 * middle, the subtitle lines on the right. Below, the bar of the selected segment and the six lanes of the timeline. OpenChatCut's
 * editor keeps the edit, so every change, the subtitle lines included, is undone and saved the same way. The card only asks; the host
 * confirms money, downloads sounds, makes files and opens what was made.
 *
 * @module
 */
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useEditor } from '../../../third_party/openchatcut-card/src/editor/store'
import { copyFor } from './copy.ts'
import type { Translate } from './copy.ts'
import { SOUND_TRACKS, closedAt, cutOf, keyOfCut, pictureItems, placeCues, playedOf, rateOf, saveStep, segmentOfClip, shotRun, soundsOf, versionPlacements, waitingPackage } from './cut.ts'
import type { Cue, CutState, ItemLike, OnScreenText, StateLike } from './cut.ts'
import { EFFECTS, SPEEDS, effectsOf, isEffectKind, previewLook, speedOf } from './effects.ts'
import type { EffectKind, SpeedKind } from './effects.ts'
import { FPS, MAGNET, docOf, filledDoc, packagesBySegment, refilledDoc, reopened, segmentsOfEpisode } from './episode.ts'
import type { EpisodeData, LeftCut, PackageStatus, PlanDoc } from './episode.ts'
import { Timeline } from '../../../third_party/openchatcut-card/src/components/timeline/Timeline'
import type { TimelineShortcutApi } from '../../../third_party/openchatcut-card/src/shortcuts/timelineApi'
import { gapOverlay, museLanes, waitingOverlay } from './Lanes.tsx'
import type { DragEdge, Peaks } from './Lanes.tsx'
import { useCardShortcuts } from './shortcuts.ts'
import { SequencePlayer } from './player.ts'
import { SoundMix } from './sound-mix.ts'
import { offeredTransitions } from './transitions.ts'
import type { MuseMagnet } from '../../../third_party/openchatcut-card/src/editor/museMagnet'

/** What the card asks the host to regenerate. */
export interface RegenerateRequest {
  readonly episode: number
  readonly segment: string
  readonly shots: readonly string[]
  readonly fromMs: number
  readonly ms: number
  /** The number of the segment on the timeline, from 1. */
  readonly index?: number
  /** Where the segment lies on the edited timeline. */
  readonly atMs?: number
  readonly toMs?: number
  /** The subtitle lines it holds. */
  readonly lines?: readonly string[]
  /** For a video project's episode: where the selected shots live, so a quote can ask to regenerate exactly them. */
  readonly place?: { readonly project_id: string; readonly episode_id: string; readonly shot_ids: readonly string[] }
}

/** A stretch of the episode put into the message box, for the person to say what to do with it. */
export interface CiteRequest {
  readonly episode: number
  /** The production segment, when one segment is cited; the whole episode otherwise. */
  readonly segment?: string
  /** The number of the segment on the timeline, from 1. */
  readonly index?: number
  /** Where the stretch lies on the edited timeline. */
  readonly fromMs: number
  readonly toMs: number
  /** Where it lies in its video file, and the file. */
  readonly src?: string
  readonly srcInMs?: number
  readonly srcOutMs?: number
  /** The subtitle lines it holds. */
  readonly lines: readonly string[]
  /** The shots of the production it covers. */
  readonly shots: readonly string[]
}

/** What an export is making, and what it made: a video or a 剪映 draft, for one episode. */
export type ExportKind = 'video' | 'draft'

/** The state of the last export of an episode. */
export type ExportState =
  | { readonly status: 'running'; readonly kind: ExportKind }
  | { readonly status: 'done'; readonly kind: ExportKind; readonly name: string; readonly path: string; readonly notes: readonly string[] }
  | { readonly status: 'failed'; readonly kind: ExportKind; readonly message: string }

/** An entry of a sound library. */
export interface LibraryEntry {
  readonly id: string
  readonly name: string
  readonly ms?: number
  readonly tags: readonly string[]
}

/** A library entry once it is in the project. */
export interface FetchedSound {
  /** The file in the project. */
  readonly path: string
  /** The address the card plays it from. */
  readonly src: string
  readonly name: string
  readonly ms?: number
}

/** What the host gives the card. */
export interface CardHost {
  /** The estimated cost of regenerating a segment, in fen; null when there is no price yet. */
  quote(request: RegenerateRequest): number | null
  /** Ask for a regeneration: the host puts the segment into the message box for the person to say how to change it, and the cost is
   * confirmed before anything is made. */
  regenerate(request: RegenerateRequest): void
  /** Put a segment or the episode into the message box. */
  cite?(request: CiteRequest): void
  /** The cut changed. The host keeps it where the export and the 剪映 draft can read it. */
  save?(cut: CutState): void
  /** Export the episode as a video, or as a 剪映 draft; the host reports the result through `exports`. */
  export?(cut: CutState, kind: ExportKind): void
  /** Open what an export made with its default application, or show it in the file manager. */
  open?(path: string, action: 'open' | 'reveal'): void
  /** Throw the saved cut of an episode away and start it again from the shots. */
  reset?(episode: number): void
  /** The entries of a sound library. */
  library?(kind: 'bgm' | 'sfx'): Promise<readonly LibraryEntry[]>
  /** Put a library entry into the project. */
  fetchSound?(kind: 'bgm' | 'sfx', id: string): Promise<FetchedSound>
  /** Turn a file of the project into the address the card plays it from. */
  soundUrl?(path: string): string
  /** Take the card out of full screen; Esc inside the card's frame does not reach the page. */
  leaveFull?(): void
}

/** What the card needs to know about the machine and the language. */
export interface CardSetting {
  readonly language?: string
  readonly draft?: boolean
  readonly canOpen?: boolean
  readonly fileManager?: 'finder' | 'explorer' | 'directory' | null
  readonly exports?: Readonly<Record<number, ExportState>>
  /** The sound libraries the deployment offers. */
  readonly library?: readonly ('bgm' | 'sfx')[]
  /** The card fills the window. */
  readonly full?: boolean
}

type AnyAction = Record<string, unknown> & { readonly type: string }
interface Commands {
  selectItem(id: string | null): void
  selectAll(): void
  setItemTiming(id: string, timing: { srcInFrame?: number; durationInFrames?: number; ripple?: boolean }): void
  addTransition(incomingItemId: string, type: string): string
  setTransition(id: string, patch: Record<string, unknown>): void
  removeTransition(id: string): void
  relinkTimelineItem(id: string, next: { src: string; name: string; kind: string; durationInFrames: number }): unknown
  updateItemProps(id: string, patch: Record<string, unknown>): void
  setItemSpeed(id: string, rate: number): void
  setItemVolume(id: string, volume: number): void
  splitItem(id: string, atFrame: number): void
  rippleDeleteItem(id: string): void
  applyDoc(doc: unknown): void
  applyState(state: unknown): void
  beginHistoryGesture(): void
  endHistoryGesture(): void
  batch(actions: readonly AnyAction[], label?: string): void
  undo(): void
  redo(): void
}
interface EditorLike {
  readonly state: StateLike & { readonly selectedId: string | null; readonly selectedIds?: readonly string[]; readonly items: readonly ItemLike[]; readonly museMagnet?: MuseMagnet }
  readonly doc: PlanDoc & { readonly museCues?: readonly Cue[]; readonly museTexts?: readonly OnScreenText[] }
  readonly commands: Commands
  readonly canUndo: boolean
  readonly canRedo: boolean
}

/** The words of a failure; an error from the page that holds the card is not an Error of this frame, so its message is read directly. */
const reasonOf = (error: unknown): string => (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string' ? error.message : String(error))
const yuan = (fen: number): string => `¥${(fen / 100).toFixed(fen % 100 === 0 ? 0 : 1)}`
const clock = (ms: number): string => `${String(Math.floor(ms / 60000))}:${(ms % 60000 / 1000).toFixed(1).padStart(4, '0')}`
const seconds = (ms: number): string => (ms / 1000).toFixed(1)
const parseSeconds = (text: string): number | undefined => { const value = Number(text.trim().replace(/^0*:/u, '')); return text.trim() !== '' && Number.isFinite(value) && value >= 0 ? Math.round(value * 1000) : undefined }
const msOf = (frames: number): number => frames * 1000 / FPS
const framesOf = (ms: number): number => Math.round(ms * FPS / 1000)

/** The preview line is the viewer's own choice, kept in the browser; it is on until they turn it off. */
const SCRUB_KEY = 'muse-cut.preview-line'
const scrubStored = (): boolean => { try { return localStorage.getItem(SCRUB_KEY) !== 'off' } catch { return true } }
const storeScrub = (on: boolean): void => { try { localStorage.setItem(SCRUB_KEY, on ? 'on' : 'off') } catch { /* storage refused (private window): the choice lasts this card only */ } }

/** The line icons of the card, drawn on a 20 by 20 grid like DS Bot's own. */
const ICONS = {
  check: 'm4.5 10.5 3.6 3.5 7.4-8',
  play: 'M7 4.8v10.4a.6.6 0 0 0 .9.5l8-5.2a.6.6 0 0 0 0-1L7.9 4.3a.6.6 0 0 0-.9.5Z',
  pause: 'M7 4.5v11M13 4.5v11',
  export: 'M10 3.5v9M6.5 7 10 3.5 13.5 7M4 12.5V15a1.5 1.5 0 0 0 1.5 1.5h9A1.5 1.5 0 0 0 16 15v-2.5',
  chevron: 'm6 8 4 4 4-4',
  film: 'M4.5 4h11a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM7 4v12M13 4v12M3.5 8H7M3.5 12H7M13 8h3.5M13 12h3.5',
  draft: 'M4.5 5.5h11M4.5 10h11M4.5 14.5H11',
  regenerate: 'M16 10a6 6 0 1 1-1.8-4.3M16 4v3.7h-3.7',
  open: 'M8.5 4.5H5a1 1 0 0 0-1 1V15a1 1 0 0 0 1 1h9.5a1 1 0 0 0 1-1v-3.5M11.5 4H16v4.5M16 4l-7 7',
  folder: 'M3.5 6A1.5 1.5 0 0 1 5 4.5h3l1.5 1.8H15a1.5 1.5 0 0 1 1.5 1.5V14a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 14Z',
  close: 'M5.5 5.5l9 9M14.5 5.5l-9 9',
  undo: 'M7.5 6.5 4 10l3.5 3.5M4 10h8a4 4 0 0 1 0 8h-1',
  redo: 'M12.5 6.5 16 10l-3.5 3.5M16 10H8a4 4 0 0 0 0 8h1',
  quote: 'M5 13.5c0-3 1-5 3-6.5M5 13.5h2.5V11H5M11.5 13.5c0-3 1-5 3-6.5M11.5 13.5H14V11h-2.5',
  split: 'M10 3v14M6.5 7 4 10l2.5 3M13.5 7l2.5 3-2.5 3',
  trash: 'M4.5 6h11M8 6V4.5h4V6M6 6l.7 9.5h6.6L14 6',
  music: 'M8 15.5V5l8-1.5V14M8 15.5a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM16 14a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
  sfx: 'M3 10h1.5M6 7v6M9 4v12M12 7v6M15 9v2',
  fx: 'm10 3 1.5 4.5L16 9l-4.5 1.5L10 15l-1.5-4.5L4 9l4.5-1.5Z',
  text: 'M4 5h12M10 5v11',
  voice: 'M10 3.5a2.5 2.5 0 0 1 2.5 2.5v4a2.5 2.5 0 0 1-5 0V6A2.5 2.5 0 0 1 10 3.5ZM5.5 10a4.5 4.5 0 0 0 9 0M10 14.5V17',
  magnet: 'M5 3.5v6.5a5 5 0 0 0 10 0V3.5M5 7h3M12 7h3M8 3.5V10a2 2 0 0 0 4 0V3.5',
  link: 'M8.5 11.5a3.2 3.2 0 0 0 4.6 0l2.4-2.4a3.2 3.2 0 0 0-4.6-4.6l-.8.8M11.5 8.5a3.2 3.2 0 0 0-4.6 0l-2.4 2.4a3.2 3.2 0 0 0 4.6 4.6l.8-.8',
  scrub: 'M10 3v14M7 3h6M3.5 8h3.5v4H3.5ZM13 8h3.5v4H13Z',
  plus: 'M10 5v10M5 10h10',
} as const

function Glyph({ name }: { name: keyof typeof ICONS }): React.JSX.Element {
  return <svg className="ec-g" viewBox="0 0 20 20" aria-hidden="true"><path d={ICONS[name]} /></svg>
}

function Ring({ percent, size = 16 }: { percent: number; size?: number }): React.JSX.Element {
  return <i className="ec-ring" style={{ '--p': percent, width: size, height: size } as React.CSSProperties} />
}

/** The word for where a package stands. */
const STATUS_WORDS: Readonly<Record<PackageStatus, 'Not started' | 'Queued' | 'Generating' | 'Failed' | 'Needs a check' | 'Arrived' | 'Video unavailable'>> = {
  waiting: 'Not started', queued: 'Queued', making: 'Generating', failed: 'Failed', unconfirmed: 'Needs a check', ready: 'Arrived',
  'media-unavailable': 'Video unavailable',
}

/** Where a watermark can sit: its bottom right corner as fractions of the picture, the delivery standard first. */
const PLACES: readonly (readonly ['Bottom right' | 'Bottom left' | 'Top right' | 'Top left', number, number])[] = [
  ['Bottom right', 1025 / 1080, 1810 / 1920], ['Bottom left', 0.32, 1810 / 1920], ['Top right', 1025 / 1080, 0.08], ['Top left', 0.32, 0.08],
]

/** The sizes a watermark can take, on a 1080-pixel short edge; 44 is the delivery standard. */
const SIZES: readonly (readonly ['Small' | 'Medium' | 'Large', number])[] = [['Small', 32], ['Medium', 44], ['Large', 60]]

/** The colours a speaker's lines take, in the order speakers first speak: the original-sound colour, then the second voice colour. */
const SPEAKER_COLORS = ['var(--ec-voice)', 'var(--ec-voice2)', 'var(--ec-sub)', 'var(--ec-bgm)', 'var(--ec-fx)']

/** The export button and its menu: a video, or a 剪映 draft where the host can make one. */
function ExportMenu({ t, draft, busy, blocked, onPick }: { t: Translate; draft: boolean; busy: boolean; blocked?: string; onPick: (kind: ExportKind) => void }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return undefined
    const away = (event: PointerEvent): void => { if (box.current !== null && !box.current.contains(event.target as Node)) setOpen(false) }
    // Esc closes the menu only: it is heard first, while the key goes down, so full screen stays.
    const key = (event: KeyboardEvent): void => { if (event.key === 'Escape') { event.preventDefault(); setOpen(false); box.current?.querySelector('button')?.focus() } }
    box.current?.ownerDocument.addEventListener('pointerdown', away)
    box.current?.ownerDocument.addEventListener('keydown', key, true)
    box.current?.querySelector<HTMLButtonElement>('[role=menuitem]')?.focus()
    return () => {
      box.current?.ownerDocument.removeEventListener('pointerdown', away)
      box.current?.ownerDocument.removeEventListener('keydown', key, true)
    }
  }, [open])
  const pick = (kind: ExportKind): void => { setOpen(false); onPick(kind) }
  // Without a draft there is nothing to choose: the button exports the video at once.
  return <div className="ec-menuwrap" ref={box}>
    <button type="button" className="ec-btn ec-export" aria-haspopup={draft ? 'menu' : undefined} aria-expanded={draft ? open : undefined} disabled={busy || blocked !== undefined} title={blocked}
      onClick={() => { if (draft) setOpen(value => !value); else onPick('video') }}>
      <Glyph name="export" /><span>{t('Export')}</span>
    </button>
    {!open ? null : <div className="ec-menu" role="menu">
      <button type="button" role="menuitem" onClick={() => { pick('video') }}><Glyph name="film" /><span>{t('Export video')}</span></button>
      <button type="button" role="menuitem" onClick={() => { pick('draft') }}><Glyph name="draft" /><span>{t('Export 剪映 draft')}</span></button>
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

/** The strip on top: episodes, the length of the cut, and the card's actions. */
function Head({ t, episodes, current, onPick, total, children }: { t: Translate; episodes: readonly EpisodeData[]; current: number | undefined; onPick: (n: number) => void; total?: number; children?: React.ReactNode }): React.JSX.Element {
  return <div className="ec-headbar">
    <nav className="ec-eps" aria-label={t('Episodes')}>
      {episodes.map(item => <button key={item.number} type="button" className={`ec-ep${item.number === current ? ' on' : ''}${item.state === 'done' || item.state === 'plan' ? '' : ' wait'}`}
        aria-current={item.number === current ? 'true' : undefined} title={t('Episode {n}', { n: item.number })} onClick={() => { onPick(item.number) }}>
        {String(item.number)}
        <span className="ec-st">{item.state === 'done' ? <i className="ec-ok" /> : <Ring percent={item.progress ?? 0} size={9} />}</span>
      </button>)}
    </nav>
    {total === undefined ? null : <span className="ec-dur">{clock(total)}</span>}
    <span className="ec-gap" />
    {children}
  </div>
}

type PickTab = 'bgm' | 'sfx' | 'fx'

/** The left column: music, sound effects, transitions and picture effects, and the two volumes under them. */
function Pick({ t, tab, setTab, tabs, host, at, chosenIndex, chosen, into, canTransition, music, voice, onMusicVolume, onVoiceVolume, onMusic, onEffect, onSpeed, onTransition }: {
  t: Translate; tab: PickTab; setTab: (tab: PickTab) => void; tabs: readonly PickTab[]; host: CardHost; at: number
  chosenIndex: number; chosen: { effects: readonly EffectKind[]; speed: SpeedKind | undefined } | undefined; into: string | undefined; canTransition: boolean
  music: number; voice: number; onMusicVolume: (value: number) => void; onVoiceVolume: (value: number) => void
  onMusic: (kind: 'bgm' | 'sfx', entry: LibraryEntry) => Promise<void>; onEffect: (kind: EffectKind) => void; onSpeed: (kind: SpeedKind) => void; onTransition: (type: string) => void
}): React.JSX.Element {
  const [entries, setEntries] = useState<Partial<Record<'bgm' | 'sfx', readonly LibraryEntry[] | string>>>({})
  const [pending, setPending] = useState<string | undefined>(undefined)
  const [hearing, setHearing] = useState<{ id: string; audio: HTMLAudioElement } | undefined>(undefined)
  const [failed, setFailed] = useState<string | undefined>(undefined)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if ((tab !== 'bgm' && tab !== 'sfx') || Array.isArray(entries[tab]) || host.library === undefined) return
    const kind = tab
    void host.library(kind).then(list => { setEntries(current => ({ ...current, [kind]: list })) }, (error: unknown) => {
      setEntries(current => ({ ...current, [kind]: t('The library could not be read: {reason}', { reason: reasonOf(error) }) }))
    })
  }, [tab, attempt])
  useEffect(() => () => { hearing?.audio.pause() }, [hearing])
  const listen = (kind: 'bgm' | 'sfx', entry: LibraryEntry): void => {
    if (hearing?.id === entry.id) { hearing.audio.pause(); setHearing(undefined); return }
    hearing?.audio.pause()
    void host.fetchSound?.(kind, entry.id).then((sound) => {
      const audio = new Audio(sound.src)
      audio.addEventListener('ended', () => { setHearing(current => (current?.audio === audio ? undefined : current)) })
      void audio.play().catch(() => undefined)
      setHearing({ id: entry.id, audio })
    })
  }
  const use = (kind: 'bgm' | 'sfx', entry: LibraryEntry): void => {
    setPending(entry.id)
    setFailed(undefined)
    void onMusic(kind, entry).catch((error: unknown) => { setFailed(t('{name} could not be added: {reason}', { name: entry.name, reason: reasonOf(error) })) })
      .finally(() => { setPending(undefined) })
  }
  const list = tab === 'fx' ? undefined : entries[tab]
  const target = tab === 'bgm' ? t('From {s}s on', { s: seconds(at) }) : tab === 'sfx' ? t('At {s}s', { s: seconds(at) })
    : chosenIndex < 0 ? t('Pick a segment first') : t('To segment {n}', { n: chosenIndex + 1 })
  const groups = tab === 'sfx' && Array.isArray(list) ? [...new Set(list.map(entry => entry.tags[0] ?? ''))] : []
  return <div className="ec-panel ec-left">
    <div className="ec-tabs" role="tablist">
      {tabs.map(name => <button key={name} type="button" role="tab" aria-selected={tab === name} className={`ec-t-${name}${tab === name ? ' on' : ''}`} onClick={() => { setTab(name) }}>
        <Glyph name={name === 'bgm' ? 'music' : name} /><span>{t(name === 'bgm' ? 'Music' : name === 'sfx' ? 'Sound effects' : 'Effects')}</span>
      </button>)}
    </div>
    <div className={`ec-plist ec-p-${tab}`}>
      {typeof list === 'string' ? <button type="button" className="ec-empty" role="alert" onClick={() => { setAttempt(value => value + 1) }}>{list}<b>{t('Try again')}</b></button> : null}
      {tab === 'bgm' && Array.isArray(list) ? list.map(entry => <div key={entry.id} className={`ec-row${pending === entry.id ? ' on' : ''}`}>
        <button type="button" className="ec-pv" aria-label={hearing?.id === entry.id ? t('Pause') : t('Listen')} onClick={() => { listen('bgm', entry) }}><Glyph name={hearing?.id === entry.id ? 'pause' : 'play'} /></button>
        <button type="button" className="ec-nm" title={entry.name} onClick={() => { use('bgm', entry) }}>{entry.name}</button>
        {entry.ms === undefined ? null : <span className="ec-ln">{clock(entry.ms).replace(/\.\d$/u, '')}</span>}
        <button type="button" className="ec-use" aria-label={t('Use')} onClick={() => { use('bgm', entry) }}>{pending === entry.id ? <Ring percent={40} size={12} /> : <Glyph name="plus" />}</button>
      </div>) : null}
      {tab === 'sfx' && Array.isArray(list) ? groups.map(group => <React.Fragment key={group}>
        {group === '' ? null : <div className="ec-grp">{group}</div>}
        <div className="ec-chips">{list.filter(entry => (entry.tags[0] ?? '') === group).map(entry => <button key={entry.id} type="button" className={`ec-chipb${pending === entry.id ? ' flash' : ''}`}
          title={entry.name} onClick={() => { use('sfx', entry) }} onContextMenu={(event) => { event.preventDefault(); listen('sfx', entry) }}><i />{entry.name}</button>)}</div>
      </React.Fragment>) : null}
      {tab !== 'fx' ? null : <>
        <div className="ec-grp">{t('Transitions')}</div>
        <div className="ec-chips">{offeredTransitions().map(([type, label]) => <button key={type} type="button" disabled={!canTransition} aria-pressed={into === type}
          className={`ec-chipb${into === type ? ' flash' : ''}`} onClick={() => { onTransition(into === type ? '' : type) }}><i />{label}</button>)}</div>
        <div className="ec-grp">{t('Picture')}</div>
        <div className="ec-chips">{EFFECTS.map(([kind, label]) => {
          const on = chosen !== undefined && (isEffectKind(kind) ? chosen.effects.includes(kind) : chosen.speed === kind)
          return <button key={kind} type="button" disabled={chosen === undefined} aria-pressed={on} className={`ec-chipb${on ? ' flash' : ''}`}
            onClick={() => { if (isEffectKind(kind)) onEffect(kind); else onSpeed(kind) }}><i />{label}</button>
        })}</div>
      </>}
    </div>
    <div className={`ec-target${failed === undefined ? '' : ' ec-failed-line'}`} role={failed === undefined ? undefined : 'alert'}>{failed ?? target}</div>
    <div className="ec-mix">
      {tabs.includes('bgm') ? <label className="ec-mixr ec-mix-bgm"><Glyph name="music" /><input type="range" min={0} max={100} value={Math.round(music * 100)} aria-label={t('Music volume')}
        onChange={(event) => { onMusicVolume(Number(event.target.value) / 100) }} /><span>{String(Math.round(music * 100))}</span></label> : null}
      <label className="ec-mixr ec-mix-voice"><Glyph name="voice" /><input type="range" min={0} max={100} value={Math.round(voice * 100)} aria-label={t('Original sound volume')}
        onChange={(event) => { onVoiceVolume(Number(event.target.value) / 100) }} /><span>{String(Math.round(voice * 100))}</span></label>
    </div>
  </div>
}

function Edit({ episodes, episode, host, onCut, onPick, setting, t }: {
  episodes: readonly EpisodeData[]; episode: EpisodeData; host: CardHost; onCut: (cut: CutState) => void; onPick: (n: number) => void; setting: CardSetting; t: Translate
}): React.JSX.Element {
  const editor = useEditor(useMemo(() => docOf(episode), [])) as EditorLike
  const commands = editor.commands
  const player = useMemo(() => new SequencePlayer(), [])
  const mix = useMemo(() => new SoundMix(), [])
  const stage = useRef<HTMLDivElement>(null)
  const line = useRef<HTMLDivElement>(null)
  const time = useRef<HTMLSpanElement>(null)
  const tag = useRef<HTMLSpanElement>(null)
  const waitPic = useRef<HTMLDivElement>(null)
  const playerRef = useRef(player)
  const shortcutApi = useRef<TimelineShortcutApi | null>(null)
  const [playing, setPlaying] = useState(false)
  // The picture's width over its height, from the video once it is read; a vertical drama until then.
  const [aspect, setAspect] = useState(9 / 16)
  const [now, setNow] = useState(0)
  const [hidden, setHidden] = useState<ExportState | undefined>(undefined)
  const tabs: PickTab[] = [...(setting.library ?? []).filter(kind => kind === 'bgm' || kind === 'sfx'), 'fx']
  const [tab, setTab] = useState<PickTab>(tabs[0] ?? 'fx')
  const [narrow, setNarrow] = useState<PickTab | 'sub'>('sub')
  const [picked, setPicked] = useState<string | undefined>(undefined)
  const [peaks, setPeaks] = useState<Readonly<Record<string, Peaks>>>({})
  const [scrub, setScrub] = useState(scrubStored)
  const state = editor.state
  const cues: readonly Cue[] = editor.doc.museCues ?? []
  const stateRef = useRef(state)
  stateRef.current = state
  const placed = useMemo(() => placeCues(cues, state), [cues, state.items])
  const texts: readonly OnScreenText[] = editor.doc.museTexts ?? []
  const cut = useMemo(() => cutOf(episode.number, state, cues, { texts }), [state, cues, texts])
  const played = useMemo(() => playedOf(state), [state.items, state.transitions])

  useEffect(() => {
    stage.current?.prepend(player.node)
    return () => { player.destroy(); mix.destroy() }
  }, [])
  useEffect(() => {
    const on = (): void => { setPlaying(true) }
    const off = (): void => { setPlaying(false); mix.pause() }
    const size = (event: { detail: { width?: number; height?: number } }): void => {
      const { width, height } = event.detail
      if (width !== undefined && height !== undefined) setAspect(width / height)
    }
    player.addEventListener('play', on)
    player.addEventListener('pause', off)
    player.addEventListener('ended', off)
    player.addEventListener('resize', size)
    return () => { player.removeEventListener('play', on); player.removeEventListener('pause', off); player.removeEventListener('ended', off); player.removeEventListener('resize', size) }
  }, [])
  // Space plays and pauses when the focus is in the card but outside the timeline, whose own shortcuts handle it there.
  useEffect(() => {
    const card = stage.current?.closest('.ec')
    if (!(card instanceof HTMLElement)) return undefined
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target
      const typing = target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/u.test(target.tagName))
      if (event.code !== 'Space' || typing || (target instanceof HTMLElement && (target.tagName === 'BUTTON' || target.closest('.cc-timeline') !== null))) return
      event.preventDefault()
      player.toggle()
    }
    card.addEventListener('keydown', onKey)
    return () => { card.removeEventListener('keydown', onKey) }
  }, [])
  // The preview and the sound follow every edit.
  useEffect(() => { player.setSegments(played) }, [played])
  useEffect(() => {
    const url = host.soundUrl
    mix.setClips(url === undefined ? [] : soundsOf(state).map(sound => ({ ...sound, src: url(sound.src) })))
  }, [state.items])
  // The sound of each video, for the row of the original sound; the timeline fetches the frames itself.
  useEffect(() => {
    const preview = (window as { museClipPreview?: { previewable: (src: string) => boolean; filmstrip: (src: string) => string; waveform: (src: string) => string } }).museClipPreview
    if (preview === undefined) return
    for (const src of new Set(pictureItems(state).map(item => item.src ?? ''))) {
      if (src === '' || !preview.previewable(src) || peaks[src] !== undefined) continue
      void fetch(preview.waveform(src), { credentials: 'same-origin' }).then(async response => (response.ok ? await response.json() as Peaks : undefined)).then((found) => {
        if (found !== undefined) setPeaks(current => ({ ...current, [src]: { peaks: found.peaks, durationMs: found.durationMs } }))
      }, () => undefined)
    }
  }, [state.items])
  // The subtitle over the picture, the time under it, the playhead, the effect tag and the sound follow the picture without drawing the card again.
  const paintRef = useRef<(frame: number) => void>(() => undefined)
  useEffect(() => {
    const paint = (frame: number): number => {
      const timelineMs = frame * 1000 / FPS
      const ms = closedAt(stateRef.current, timelineMs)
      const hit = placed.find(cue => ms >= cue.startMs && ms < cue.endMs)
      if (line.current !== null) line.current.textContent = hit?.text ?? ''
      if (time.current !== null) time.current.textContent = clock(ms)
      const segment = played.find(item => timelineMs >= item.fromMs && timelineMs < item.fromMs + item.ms)
      // A placeholder shows its package and where it stands instead of a picture.
      const clip = segment?.src === '' ? stateRef.current.items.find(item => item.id === segment.id) : undefined
      const pkg = clip === undefined ? undefined : packageOf(clip)
      if (waitPic.current !== null) { waitPic.current.hidden = pkg === undefined; if (pkg !== undefined) { const named = packageLabel(pkg); waitPic.current.textContent = `${named.name} · ${named.status}` } }
      const effects = (segment?.effects ?? []).filter(isEffectKind)
      const look = previewLook(effects)
      player.node.style.filter = look.filter
      player.node.classList.toggle('ec-shake', look.shake)
      stage.current?.classList.toggle('ec-vig', look.vignette)
      const speed = speedOf(segment?.rate)
      const names = [...effects, ...(speed === undefined ? [] : [speed])].map(kind => EFFECTS.find(([name]) => name === kind)?.[1] ?? '')
      if (tag.current !== null) { tag.current.textContent = names.join(' · '); tag.current.hidden = names.length === 0 }
      for (const mark of stage.current?.querySelectorAll<HTMLElement>('[data-text]') ?? []) {
        const to = mark.dataset['to']
        mark.hidden = ms < Number(mark.dataset['from']) || (to !== undefined && to !== '' && ms >= Number(to))
      }
      return timelineMs
    }
    paintRef.current = (frame) => { paint(frame) }
    const show = (event: { detail: { frame: number } }): void => {
      const timelineMs = paint(event.detail.frame)
      mix.follow(timelineMs, player.isPlaying())
      setNow(previous => (Math.abs(previous - timelineMs) >= 100 ? timelineMs : previous))
    }
    player.addEventListener('frameupdate', show)
    show({ detail: { frame: player.getCurrentFrame() } })
    return () => { player.removeEventListener('frameupdate', show) }
  }, [placed, played, texts, episode.packages])
  // A change is saved 300 ms after it is made, and at once when the card goes away before that time is up. What the card starts from is
  // not saved again: opening an episode must not write its cut, or two cards on one episode would fight over the first save.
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
        commands.relinkTimelineItem(placement.id, { src: placement.src, name: placement.src.split('/').pop() ?? placement.src, kind, durationInFrames: placement.sourceFrames })
        commands.updateItemProps(placement.id, { epBaseMs: placement.epBaseMs })
        commands.setItemTiming(placement.id, { srcInFrame: placement.srcInFrame, durationInFrames: placement.durationInFrames })
      }
    }
  }, [episode.versions])

  // A package that is made while the card is open plays in its placeholders at once, as one step of the history; the edits around
  // them stay. The packages made before the card opened were filled when it opened.
  const docRef = useRef(editor.doc)
  docRef.current = editor.doc
  const filledPackages = useRef(new Set((episode.packages ?? []).filter(item => item.status === 'ready').map(item => item.package)))
  useEffect(() => {
    const packages = episode.packages ?? []
    const fresh = new Set(packages.filter(item => item.status === 'ready' && item.video !== undefined && !filledPackages.current.has(item.package)).map(item => item.package))
    for (const number of fresh) filledPackages.current.add(number)
    // A video project's shots move between packages as clips are made, and a shot made again takes its new clip in place.
    const next = episode.byShot === true ? refilledDoc(docRef.current, packages) : fresh.size === 0 ? undefined : filledDoc(docRef.current, packages, fresh)
    if (next !== undefined) commands.applyDoc(next)
  }, [episode.packages])
  const segmentPackages = useMemo(() => packagesBySegment(episode.packages ?? []), [episode.packages])
  // Which package a clip's label names: its placeholder's, or for a video project the one its shot lies in now, also over a shot
  // whose clip is being made again.
  const packageOf = (item: ItemLike): number | undefined => {
    if (episode.byShot !== true) return waitingPackage(item)
    const number = segmentPackages.get(segmentOfClip(item))
    const status = (episode.packages ?? []).find(pkg => pkg.package === number)?.status
    return waitingPackage(item) !== undefined || status === 'queued' || status === 'making' || status === 'unconfirmed' || status === 'media-unavailable' ? number : undefined
  }
  const packageLabel = (number: number): { name: string; status: string; state: PackageStatus; reason?: string } => {
    const found = (episode.packages ?? []).find(item => item.package === number)
    const state = found?.status ?? 'waiting'
    return { name: found?.name ?? `P${String(number)}`, status: t(STATUS_WORDS[state]), state, ...(found?.reason === undefined ? {} : { reason: found.reason }) }
  }

  const seek = (ms: number): void => { player.seekTo(framesOf(ms)) }
  const segments = segmentsOfEpisode(episode)
  const pictures = pictureItems(state)
  const waitingCount = pictures.filter(item => waitingPackage(item) !== undefined).length
  const selectedItem = state.selectedId === null ? undefined : state.items.find(item => item.id === state.selectedId)
  const selected = selectedItem === undefined ? undefined : pictures.find(item => item.id === selectedItem.id)
  const position = selected === undefined ? -1 : pictures.indexOf(selected)
  const chosen = selected === undefined ? undefined : segments.find(segment => segment.id === segmentOfClip(selected))
  const busy = chosen !== undefined && (episode.busy ?? []).includes(chosen.id)
  // The new video replaces the whole segment from its start, so it is asked for at the length of the segment; where it lies in the edit
  // and its lines go along for the person and the Bot to read.
  const editSpan = selected === undefined ? undefined : cut.segments[position]
  const request: RegenerateRequest | undefined = chosen === undefined || selected === undefined || waitingPackage(selected) !== undefined
    ? undefined
    : {
      episode: episode.number, segment: chosen.id, shots: chosen.shots.map(shot => shot.id), fromMs: chosen.fromMs, ms: chosen.ms, index: position + 1,
      ...(editSpan === undefined ? {} : {
        atMs: editSpan.startMs, toMs: editSpan.startMs + editSpan.ms,
        lines: placed.filter(cue => cue.endMs > editSpan.startMs && cue.startMs < editSpan.startMs + editSpan.ms).map(cue => cue.text),
      }),
    }
  // A video project's episode asks for a run of adjacent shots at once, at least SHORTEST_ASK_MS long on the edited timeline.
  const run = episode.byShot === true ? shotRun(pictures, (state.selectedIds?.length ?? 0) > 0 ? state.selectedIds ?? [] : state.selectedId === null ? [] : [state.selectedId], cut, segments, placed) : undefined
  const shotRequest: RegenerateRequest | undefined = run === undefined ? undefined : {
    episode: episode.number, segment: run.segment, shots: run.shots, fromMs: run.fromMs, ms: run.toMs - run.atMs, index: run.index, atMs: run.atMs, toMs: run.toMs,
    lines: run.lines, ...(episode.place === undefined ? {} : { place: { ...episode.place, shot_ids: run.shots } }),
  }
  const short = run?.shortMs ?? 0
  const price = request === undefined ? null : host.quote(request)
  const into = selected === undefined ? undefined : (state.transitions ?? []).find(transition => transition.incomingItemId === selected.id)
  const span = editSpan
  const total = cut.totalMs
  const music = state.items.find(item => item.track === SOUND_TRACKS.bgm)?.volume ?? 0.35
  const voice = pictures[0]?.volume ?? 1

  // Subtitle lines live on the document, so an edit is one step of the editor's history; typing in one line is one step.
  const setCues = (next: readonly Cue[]): void => { commands.applyDoc({ ...editor.doc, museCues: next }) }
  const editCue = (id: string, text: string): void => { setCues(cues.map(cue => (cue.id === id ? { ...cue, text } : cue))) }
  // A line's start or end is typed on the edited timeline; the line keeps its time on the clock of the episode, moved by the same amount.
  const retimeCue = (id: string, which: 'startMs' | 'endMs', shownMs: number, typed: string): void => {
    const wanted = parseSeconds(typed)
    const cue = cues.find(item => item.id === id)
    if (wanted === undefined || cue === undefined) return
    const next = Math.max(0, cue[which] + wanted - shownMs)
    setCues(cues.map(item => (item.id !== id ? item : which === 'startMs' ? { ...item, startMs: Math.min(next, item.endMs - 100) } : { ...item, endMs: Math.max(next, item.startMs + 100) })))
  }
  // A drag on the text row moves a line or a text, or one of its edges, from where it was when the drag began; the whole drag is one
  // step of the history. The document is read through a ref, since the drag's handlers outlive the render that made them.
  const dragBase = useRef<{ readonly cues: readonly Cue[]; readonly texts: readonly OnScreenText[] } | undefined>(undefined)
  const shift = (from: number, to: number, edge: DragEdge, delta: number): { start: number; end: number } => {
    if (edge === 'move') { const start = Math.max(0, from + delta); return { start, end: start + to - from } }
    return edge === 'start' ? { start: Math.max(0, Math.min(from + delta, to - 100)), end: to } : { start: from, end: Math.max(to + delta, from + 100) }
  }
  const dragText = (id: string, kind: 'cue' | 'text', edge: DragEdge, deltaMs: number, phase: 'begin' | 'move' | 'end'): void => {
    if (phase === 'begin') { dragBase.current = { cues: docRef.current.museCues ?? [], texts: docRef.current.museTexts ?? [] }; commands.beginHistoryGesture(); return }
    const base = dragBase.current
    if (base === undefined) return
    if (kind === 'cue') {
      const next = base.cues.map((cue) => { if (cue.id !== id) return cue; const { start, end } = shift(cue.startMs, cue.endMs, edge, deltaMs); return { ...cue, startMs: start, endMs: end } })
      commands.applyDoc({ ...docRef.current, museCues: next })
    } else {
      const next = base.texts.map((text) => {
        if (text.id !== id) return text
        const { start, end } = shift(text.startMs, text.endMs ?? total, edge, deltaMs)
        return { ...text, startMs: start, ...(text.endMs === undefined && edge === 'start' ? {} : { endMs: end }) }
      })
      commands.applyDoc({ ...docRef.current, museTexts: next })
    }
    if (phase === 'end') { commands.endHistoryGesture(); dragBase.current = undefined }
  }
  // Text on the picture (the watermark) lives on the edited timeline, beside the lines and in the same history.
  const setTexts = (next: readonly OnScreenText[]): void => { commands.applyDoc({ ...editor.doc, museTexts: next }) }
  const editText = (id: string, patch: Partial<OnScreenText>): void => { setTexts(texts.map(text => (text.id === id ? { ...text, ...patch } : text))) }
  const retimeText = (id: string, which: 'startMs' | 'endMs', typed: string): void => {
    const text = texts.find(item => item.id === id)
    if (text === undefined) return
    if (which === 'endMs' && typed.trim() === '') { const { endMs: _end, ...rest } = text; setTexts(texts.map(item => (item.id === id ? rest : item))); return }
    const wanted = parseSeconds(typed)
    if (wanted === undefined) return
    if (which === 'startMs') editText(id, { startMs: Math.max(0, Math.min(wanted, (text.endMs ?? total) - 100)) })
    else editText(id, { endMs: Math.max(wanted, text.startMs + 100) })
  }
  const setTransition = (type: string): void => {
    if (selected === undefined || position < 1) return
    if (type === '') { if (into !== undefined) commands.removeTransition(into.id); return }
    if (into === undefined) commands.addTransition(selected.id, type)
    else commands.setTransition(into.id, { type })
  }
  const toggleEffect = (kind: EffectKind): void => {
    if (selected === undefined) return
    const effects = effectsOf(selected.props)
    commands.updateItemProps(selected.id, { effects: effects.includes(kind) ? effects.filter(effect => effect !== kind) : [...effects, kind] })
  }
  const toggleSpeed = (kind: SpeedKind): void => {
    if (selected === undefined) return
    commands.setItemSpeed(selected.id, speedOf(rateOf(selected)) === kind ? 1 : SPEEDS[kind])
  }
  const volumeAll = (track: string, value: number): void => {
    const ids = state.items.filter(item => (track === 'V1' ? item.track === 'V1' && item.kind === 'video' : item.track === track)).map(item => item.id)
    commands.batch(ids.map(id => ({ type: 'setVolume', id, volume: value })), 'volume')
  }
  const placeSound = async (kind: 'bgm' | 'sfx', entry: LibraryEntry): Promise<void> => {
    if (host.fetchSound === undefined) return
    const sound = await host.fetchSound(kind, entry.id)
    const atFrame = framesOf(now)
    const totalFrames = pictures.reduce((end, item) => Math.max(end, item.startFrame + item.durationInFrames), 0)
    const ms = sound.ms ?? entry.ms ?? (kind === 'bgm' ? total - now : 2000)
    const track = SOUND_TRACKS[kind]
    const actions: AnyAction[] = []
    let durationInFrames = Math.max(1, framesOf(ms))
    if (kind === 'bgm') {
      // New music replaces the music from the playhead on: what started before is cut there, what started after goes.
      for (const item of state.items.filter(other => other.track === track)) {
        if (item.startFrame >= atFrame) actions.push({ type: 'remove', id: item.id })
        else if (item.startFrame + item.durationInFrames > atFrame) actions.push({ type: 'retime', id: item.id, durationInFrames: atFrame - item.startFrame })
      }
      durationInFrames = Math.max(1, Math.min(durationInFrames, totalFrames - atFrame))
    }
    const id = `${kind}:${String(Date.now().toString(36))}`
    actions.push({ type: 'add', startFrame: atFrame, item: {
      id, track, kind: 'audio', name: sound.name, src: sound.path, srcInFrame: 0, durationInFrames, volume: kind === 'bgm' ? music : 1, props: { name: sound.name },
    } })
    commands.batch(actions, kind === 'bgm' ? 'music' : 'sound effect')
  }
  // Quote one picture clip, or the whole episode when no picture clip is given.
  const citeClip = (itemId: string | undefined): void => {
    if (host.cite === undefined) return
    const index = itemId === undefined ? -1 : pictures.findIndex(item => item.id === itemId)
    const clip = pictures[index], part = cut.segments[index]
    const segment = clip === undefined ? undefined : segments.find(item => item.id === segmentOfClip(clip))
    if (clip === undefined || part === undefined || segment === undefined) {
      host.cite({ episode: episode.number, fromMs: 0, toMs: total, lines: placed.map(cue => cue.text), shots: segments.flatMap(item => item.shots.map(shot => shot.id)) })
      return
    }
    host.cite({
      episode: episode.number, segment: segment.id, index: index + 1, fromMs: part.startMs, toMs: part.startMs + part.ms,
      src: part.src, srcInMs: part.srcInMs, srcOutMs: part.srcOutMs,
      lines: placed.filter(cue => cue.endMs > part.startMs && cue.startMs < part.startMs + part.ms).map(cue => cue.text), shots: segment.shots.map(shot => shot.id),
    })
  }
  const cite = (whole: boolean): void => { citeClip(whole ? undefined : selected?.id) }
  // OpenChatCut's "add to AI chat" on clips quotes each picture clip into Muse's message box.
  const citeRef = useRef(citeClip)
  citeRef.current = citeClip
  useEffect(() => {
    const onRef = (event: Event): void => {
      const detail = (event as CustomEvent<{ itemId?: unknown }>).detail
      if (typeof detail.itemId === 'string') citeRef.current(detail.itemId)
    }
    window.addEventListener('muse-selection-ref', onRef)
    return () => { window.removeEventListener('muse-selection-ref', onRef) }
  }, [])
  // The episode fills the width of the timeline when the card opens and whenever the timeline's width changes (full screen, a narrower
  // or wider window); zooming in between is the person's.
  const timelineBox = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const box = timelineBox.current
    if (box === null) return undefined
    let fitted = -1
    let timer: ReturnType<typeof setTimeout> | undefined
    const refit = (): void => {
      const width = box.clientWidth
      if (Math.abs(width - fitted) < 24) return
      clearTimeout(timer)
      // The timeline measures its own width a moment after the card's changes, and fits to what it last measured: fit once it has.
      timer = setTimeout(() => { fitted = width; shortcutApi.current?.fitToView(); timer = setTimeout(() => { shortcutApi.current?.fitToView() }, 350) }, 250)
    }
    const observer = new ResizeObserver(refit)
    observer.observe(box)
    refit()
    return () => { observer.disconnect(); clearTimeout(timer) }
  }, [])
  useCardShortcuts({
    undo: () => { commands.undo() }, redo: () => { commands.redo() }, timeline: shortcutApi, fps: FPS, selectAll: () => { commands.selectAll() },
    exportVideo: () => { if (waitingCount === 0) host.export?.(cut, 'video') }, quote: () => { cite(selected === undefined) },
  })
  // The three switches of the timeline: the magnetic picture track and its linked clips live in the edit, so undo covers them; the
  // preview line is the viewer's.
  const magnet = state.museMagnet
  const setMagnet = (next: MuseMagnet | undefined): void => { commands.applyState({ ...state, museMagnet: next }) }
  const peek = (frame: number | null): void => {
    if (!scrub || player.isPlaying()) return
    player.peek(frame)
    paintRef.current(frame ?? player.getCurrentFrame())
  }
  const gaps = gapOverlay(state, t('Joined when exported'))
  const waits = waitingOverlay(state, packageLabel, packageOf)
  const trackOverlay = (trackId: string, px: number): React.ReactNode => <>{gaps(trackId, px)}{waits(trackId, px)}</>
  const split = (): void => {
    const target = pictures.find(item => framesOf(now) > item.startFrame && framesOf(now) < item.startFrame + item.durationInFrames)
    if (target !== undefined) commands.splitItem(target.id, framesOf(now))
  }

  const speakers = [...new Set(cues.flatMap(cue => (cue.speaker === undefined ? [] : [cue.speaker])))]
  const rows = cues.flatMap((cue) => {
    const pieces = placed.filter(piece => piece.cue === cue.id)
    const first = pieces[0]
    return first === undefined ? [] : [{ cue, first, last: pieces.at(-1) ?? first }]
  })
  const current = rows.find(row => now >= msOf(framesOf(row.first.startMs)) && now < row.last.endMs)?.cue.id
  const exported = setting.exports?.[episode.number]
  const shown = exported === undefined || exported === hidden ? undefined : exported
  const subs = <div className="ec-panel ec-right" aria-label={t('Subtitles')}>
    <div className="ec-subhead"><Glyph name="text" /><span className="ec-cnt">{String(rows.length + texts.length)}</span><span className="ec-gap" /><span className="ec-styletag">{t('Zhuque Fangsong')}</span></div>
    <div className="ec-plist">
      {texts.map(text => <div key={text.id} className={`ec-line ec-tline${text.id === picked ? ' now' : ''}`}>
        <button type="button" className="ec-lt" onClick={() => { seek(text.startMs); setPicked(text.id) }}>{seconds(text.startMs)}</button>
        <div className="ec-lx">
          <small>{t('Watermark')}</small>
          <input value={text.text} aria-label={t('Watermark')} onFocus={() => { commands.beginHistoryGesture(); setPicked(text.id) }} onBlur={() => { commands.endHistoryGesture() }}
            onChange={(event) => { editText(text.id, { text: event.target.value }) }} />
          {text.id !== picked ? null : <div className="ec-ledit">
            <span className="ec-times">
              <input defaultValue={seconds(text.startMs)} key={`s${String(text.startMs)}`} aria-label={t('Start')} onBlur={(event) => { retimeText(text.id, 'startMs', event.target.value) }} />
              <i>–</i>
              <input defaultValue={text.endMs === undefined ? '' : seconds(text.endMs)} key={`e${String(text.endMs)}`} placeholder={t('To the end')} aria-label={t('End')}
                onBlur={(event) => { retimeText(text.id, 'endMs', event.target.value) }} />
            </span>
            <span className="ec-seg-choice" role="group" aria-label={t('Place')}>{PLACES.map(([key, x, y]) => <button key={key} type="button" aria-pressed={Math.abs(text.x - x) < 1e-3 && Math.abs(text.y - y) < 1e-3}
              title={t(key)} aria-label={t(key)} onClick={() => { editText(text.id, { x, y }) }}><i className={`ec-corner ec-${key.replaceAll(' ', '-').toLowerCase()}`} /></button>)}</span>
            <span className="ec-seg-choice" role="group" aria-label={t('Size')}>{SIZES.map(([key, size]) => <button key={key} type="button" aria-pressed={text.size === size}
              onClick={() => { editText(text.id, { size }) }}>{t(key)}</button>)}</span>
          </div>}
        </div>
      </div>)}
      {rows.map(({ cue, first, last }) => {
        const color = cue.speaker === undefined ? 'var(--ec-line2)' : SPEAKER_COLORS[speakers.indexOf(cue.speaker) % SPEAKER_COLORS.length]
        return <div key={cue.id} className={`ec-line${cue.id === current || cue.id === picked ? ' now' : ''}`} style={{ '--rc': color } as React.CSSProperties}>
          <button type="button" className="ec-lt" onClick={() => { seek(first.startMs); setPicked(cue.id) }}>{seconds(first.startMs)}</button>
          <div className="ec-lx">
            {cue.speaker === undefined ? null : <small>{cue.speaker}</small>}
            <input value={cue.text} aria-label={t('Subtitle text')} onFocus={() => { commands.beginHistoryGesture(); setPicked(cue.id) }} onBlur={() => { commands.endHistoryGesture() }}
              onChange={(event) => { editCue(cue.id, event.target.value) }} />
            {cue.id !== picked ? null : <div className="ec-ledit"><span className="ec-times">
              <input defaultValue={seconds(first.startMs)} key={`s${String(first.startMs)}`} aria-label={t('Start')} onBlur={(event) => { retimeCue(cue.id, 'startMs', first.startMs, event.target.value) }} />
              <i>–</i>
              <input defaultValue={seconds(last.endMs)} key={`e${String(last.endMs)}`} aria-label={t('End')} onBlur={(event) => { retimeCue(cue.id, 'endMs', last.endMs, event.target.value) }} />
            </span></div>}
          </div>
        </div>
      })}
    </div>
  </div>
  return <>
    <Head t={t} episodes={episodes} current={episode.number} onPick={onPick} total={total}>
      <button type="button" className="ec-icon" disabled={!editor.canUndo} aria-label={t('Undo')} title={t('Undo')} onClick={() => { commands.undo() }}><Glyph name="undo" /></button>
      <button type="button" className="ec-icon" disabled={!editor.canRedo} aria-label={t('Redo')} title={t('Redo')} onClick={() => { commands.redo() }}><Glyph name="redo" /></button>
      {host.cite === undefined ? null : <button type="button" className="ec-icon" aria-label={t('Quote the episode')} title={t('Quote the episode')} onClick={() => { cite(true) }}><Glyph name="quote" /></button>}
      {host.export === undefined ? null : <ExportMenu t={t} draft={setting.draft === true} busy={exported?.status === 'running'}
        blocked={waitingCount === 0 ? undefined : t('{n} segments are not made yet', { n: waitingCount })} onPick={(kind) => { setHidden(undefined); host.export?.(cut, kind) }} />}
    </Head>
    {episode.stale !== true ? null : <div className="ec-warn" role="alert">
      <span>{t('The video of this episode changed after it was cut; the cut may not match the picture')}</span>
      {host.reset === undefined ? null : <button type="button" className="ec-btn ec-quiet" onClick={() => { unsaved.current = undefined; host.reset?.(episode.number) }}>{t('Start again')}</button>}
    </div>}
    {shown === undefined ? null : <ExportResult t={t} state={shown} setting={setting} host={host} onClose={() => { setHidden(shown) }} />}
    <div className="ec-body" data-nt={narrow}>
      <Pick t={t} tab={narrow === 'sub' ? tab : narrow} setTab={(next) => { setTab(next); setNarrow(next) }} tabs={tabs} host={host} at={now}
        chosenIndex={position} chosen={selected === undefined ? undefined : { effects: effectsOf(selected.props), speed: speedOf(rateOf(selected)) }}
        into={into?.type} canTransition={position >= 1} music={music} voice={voice}
        onMusicVolume={(value) => { volumeAll(SOUND_TRACKS.bgm, value) }} onVoiceVolume={(value) => { volumeAll('V1', value) }}
        onMusic={placeSound} onEffect={toggleEffect} onSpeed={toggleSpeed} onTransition={setTransition} />
      <div className="ec-stagecol">
        <div className={`ec-stage${aspect > 1 ? ' ec-wide' : ''}`} ref={stage} style={{ '--ar': aspect } as React.CSSProperties}>
          <span className="ec-fxtag" ref={tag} hidden />
          <div className="ec-waitpic" ref={waitPic} hidden />
          <div className="ec-sub" ref={line} />
          {texts.map(text => <div key={text.id} className="ec-mark" data-text={text.id} data-from={text.startMs} data-to={text.endMs ?? ''}
            style={{ right: `${String((1 - text.x) * 100)}%`, bottom: `${String((1 - text.y) * 100)}%`, fontSize: `calc(${String(text.size)} / 1080 * 100cqmin)` }}>{text.text}</div>)}
          <button type="button" className={`ec-stagebtn${playing ? ' on' : ''}`} aria-label={playing ? t('Pause') : t('Play')} onClick={() => { player.toggle() }}>
            {playing ? null : <span className="ec-bigplay"><Glyph name="play" /></span>}
          </button>
        </div>
        <div className="ec-transport">
          <button type="button" className="ec-play" aria-label={playing ? t('Pause') : t('Play')} onClick={() => { player.toggle() }}><Glyph name={playing ? 'pause' : 'play'} /></button>
          <span className="ec-time"><span ref={time}>0:00.0</span><i>/</i>{clock(total)}</span>
        </div>
      </div>
      {subs}
      <div className="ec-ntabs" role="tablist">
        {[...tabs, 'sub' as const].map(name => <button key={name} type="button" role="tab" aria-selected={narrow === name} className={`ec-t-${name}${narrow === name ? ' on' : ''}`}
          onClick={() => { setNarrow(name); if (name !== 'sub') setTab(name) }}>
          <Glyph name={name === 'bgm' ? 'music' : name === 'sub' ? 'text' : name} /><span>{t(name === 'bgm' ? 'Music' : name === 'sfx' ? 'Sound effects' : name === 'fx' ? 'Effects' : 'Subtitles')}</span>
        </button>)}
      </div>
    </div>
    <div className="ec-segbar">
      {selected === undefined || span === undefined ? <span className="ec-hint" /> : <>
        <b className="ec-segn">{String(position + 1)}</b>
        <span className="ec-segd">{`${seconds(span.ms)}s`}</span>
        {[...(into === undefined ? [] : [{ key: into.type, label: offeredTransitions().find(([type]) => type === into.type)?.[1] ?? into.type, drop: () => { setTransition('') } }]),
          ...effectsOf(selected.props).map(kind => ({ key: kind, label: EFFECTS.find(([name]) => name === kind)?.[1] ?? kind, drop: () => { toggleEffect(kind) } })),
          ...(speedOf(rateOf(selected)) === undefined ? [] : [{ key: 'speed', label: EFFECTS.find(([name]) => name === speedOf(rateOf(selected)))?.[1] ?? '', drop: () => { commands.setItemSpeed(selected.id, 1) } }]),
        ].map(chip => <span key={chip.key} className="ec-fxc">{chip.label}<button type="button" aria-label={t('Remove')} onClick={chip.drop}><Glyph name="close" /></button></span>)}
      </>}
      <span className="ec-gap" />
      <span className="ec-switches">
        <button type="button" className="ec-switch" aria-pressed={magnet !== undefined} aria-label={t('Main track magnet')} title={t('Main track magnet')}
          onClick={() => { setMagnet(magnet === undefined ? MAGNET : undefined) }}><Glyph name="magnet" /></button>
        <button type="button" className="ec-switch" aria-pressed={magnet?.linked === true} disabled={magnet === undefined} aria-label={t('Linked clips')} title={t('Linked clips')}
          onClick={() => { if (magnet !== undefined) setMagnet({ ...magnet, linked: !magnet.linked }) }}><Glyph name="link" /></button>
        <button type="button" className="ec-switch" aria-pressed={scrub} aria-label={t('Preview line')} title={t('Preview line')}
          onClick={() => { const next = !scrub; if (!next) peek(null); setScrub(next); storeScrub(next) }}><Glyph name="scrub" /></button>
      </span>
      <button type="button" className="ec-icon" aria-label={t('Split at the playhead')} title={t('Split at the playhead')} onClick={split}><Glyph name="split" /></button>
      <button type="button" className="ec-icon" disabled={selected === undefined || pictures.length < 2} aria-label={t('Delete')} title={t('Delete')}
        onClick={() => { if (selected !== undefined) commands.rippleDeleteItem(selected.id) }}><Glyph name="trash" /></button>
      {episode.byShot === true
        ? (shotRequest === undefined ? null : <button type="button" className="ec-btn ec-line-btn" disabled={short > 0}
          title={short > 0 ? t('{n} s short', { n: (short / 1000).toFixed(1) }) : undefined} onClick={() => { host.regenerate(shotRequest) }}>
          <Glyph name="quote" /><span>{t('Quote')}</span>{short > 0 ? <small>{t('{n} s short', { n: (short / 1000).toFixed(1) })}</small> : null}
        </button>)
        : <>
          {host.cite === undefined || selected === undefined ? null : <button type="button" className="ec-btn ec-line-btn" onClick={() => { cite(false) }}><Glyph name="quote" /><span>{t('Quote')}</span></button>}
          {request === undefined ? null : <button type="button" className="ec-btn ec-line-btn" disabled={busy} onClick={() => { host.regenerate(request) }}>
            {busy ? <Ring percent={40} size={14} /> : <Glyph name="regenerate" />}<span>{t('Regenerate')}</span>{price === null ? null : <small>{yuan(price)}</small>}
          </button>}
        </>}
    </div>
    <div className="ec-tl" ref={timelineBox}>
      <Timeline state={state as never} commands={commands as never} playerRef={playerRef as never} projectId={`ep${String(episode.number)}`} shortcutApiRef={shortcutApi}
        museRowHeight={trackId => (trackId === SOUND_TRACKS.sfx || trackId === SOUND_TRACKS.bgm ? 30 : undefined)}
        museLanes={museLanes({ state, cues: placed, texts, totalMs: total, peaksOf: src => peaks[src], seek, labels: { watermark: t('Watermark'), gap: t('Joined when exported') },
          picked, pickText: (id) => { setPicked(id); setNarrow('sub') }, selectItem: (id) => { commands.selectItem(id) }, dragText })}
        museTrackOverlay={trackOverlay} onHoverPreviewFrameChange={peek} />
    </div>
  </>
}

/** The card. */
export function Card({ episodes, host, setting = {} }: { episodes: readonly EpisodeData[]; host: CardHost; setting?: CardSetting }): React.JSX.Element {
  const t = useMemo(() => copyFor(setting.language), [setting.language])
  // Only episodes that exist are listed; the one being made shows a small mark. A finished episode opens first, then one whose plan
  // can be edited.
  const listed = episodes.filter(item => item.state !== 'wait')
  const [chosen, setChosen] = useState<number | undefined>(undefined)
  const episode = listed.find(item => item.number === chosen) ?? listed.find(item => item.state === 'done') ?? listed.find(item => item.state === 'plan') ?? listed[0]
  // Where each episode was left: going back to one starts from there, not from the cut the page last read, which can be older
  // than the edits this card saves a moment after they are made.
  const left = useRef(new Map<number, LeftCut>())
  // Esc leaves full screen from inside the frame, where the page's own handler cannot hear it.
  useEffect(() => {
    if (setting.full !== true) return undefined
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape' && !event.defaultPrevented) host.leaveFull?.() }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [setting.full])
  return <section className={`ec${setting.full === true ? ' ec-full' : ''}`} tabIndex={-1}>
    {episode === undefined ? null : episode.state === 'done' || episode.state === 'plan'
      ? <Edit key={`${String(episode.number)}:${String(episode.epoch ?? 0)}`} episodes={listed} episode={reopened(episode, left.current.get(episode.number))} host={host} setting={setting} t={t}
        onPick={setChosen} onCut={(cut) => { left.current.set(episode.number, { epoch: episode.epoch ?? 0, cut }) }} />
      : <><Head t={t} episodes={listed} current={episode.number} onPick={setChosen} /><div className="ec-making"><div className="ec-bigwrap"><div className="ec-big" style={{ '--p': episode.progress ?? 0 } as React.CSSProperties} /><b>{`${String(episode.progress ?? 0)}%`}</b></div></div></>}
  </section>
}
