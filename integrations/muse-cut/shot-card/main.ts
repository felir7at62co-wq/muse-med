/**
 * The shot card (第三版逐镜剪辑卡): the card of the 12-15 demo in the chat's frame. `third_party/plugins/ds-bot/src/client/cut-card.js`
 * loads it as `shot-card.js` and calls `EditCard.mount`; the chat polls the host's episodes and hands them over with `update`.
 *
 * A finished episode is one picture cut into its shots. An episode that is being made is its packages: each shot waits on a
 * placeholder that says where its package stands, as the host says it (the host knows no share, so a running one runs), and the
 * video lands on its shots when it is there. A single selected shot of a video project lists its versions from the gateway; using
 * one chooses it in the video project too. 引用 puts the selected shots into the message box; 再出一版 does the same and asks for a
 * new version of each. Nothing is sent and nothing is paid from the card. Every edit is saved as the episode's cut.
 *
 * @module
 */
import { root } from './skeleton.ts'
import { Cut } from '../src/cut.ts'
import type { Clip } from '../src/cut.ts'
import { poster, setLength } from './media.ts'
import { chosen, clearVersions, cut, onChange, picked, placed, putVersion, refresh, setCut, state, version, versions } from './state.ts'
import type { Version } from './state.ts'
import { closeTake, drawPlayhead, seek, showPlayhead, stop, toggle, toggleCompare, warm } from './stage.ts'
import { isSelectingMany, joinSelected, land, layout, redo, removeSelected, setSelectingMany, shiftSelected, splitAtPlayhead, tile, toggleMute, trimToPlayhead, undo } from './strip.ts'
import { onAdopt, onChoose } from './shelf.ts'
import { $, POP, flip, make, play as animate, say, still, typing } from './util.ts'
import { CLOCK, cutStateOf, planOf, selectionOf, shotOfClip, shotTakeKey, statusWords } from './episode.ts'
import type { CutState, EpisodeData, Plan, Selection, TakeData } from './episode.ts'

export type { CutState, EpisodeData, Range, Selection } from './episode.ts'

/** One version of a shot as the host lists it (`/api/muse-cut/versions`). */
export interface HostVersion {
  readonly id: string
  readonly state: 'queued' | 'running' | 'done' | 'failed' | 'uncertain'
  readonly chosen: boolean
  readonly restorable: boolean
  readonly window: { readonly fromMs: number; readonly toMs: number | null } | null
}
/** The versions of one shot. */
export interface HostVersions { readonly shotId: string; readonly chosenId: string | null; readonly truncated: boolean; readonly versions: readonly HostVersion[] }

/** The selected shots as the chat quotes them: every selected clip, and, for one, where its picture comes from. */
export interface ShotRequest extends Selection {
  /** The first selected clip's place in the cut, from 1. */
  readonly index: number
  readonly atMs: number
  readonly toMs: number
  readonly lines: readonly string[]
  readonly src?: string
  readonly srcInMs?: number
  readonly srcOutMs?: number
  /** 再出一版: a new version of each selected shot is wanted. */
  readonly again?: true
}

/** What the chat answers the card with (`cut-card.js` `host`). */
export interface CardHost {
  /** Put the selected shots into the message box. */
  cite?(request: ShotRequest): void
  /** Put the selected shots into the message box with the wish for a new version of each. */
  regenerate?(request: ShotRequest): void
  /** Save the cut of an episode. */
  save?(cut: CutState): void
  /** Leave full screen. */
  leaveFull?(): void
  /** The versions of a shot of a linked video project. */
  versionHost?: {
    versions(episodeId: string, shotId: string, signal?: AbortSignal): Promise<HostVersions>
    versionPreview(episodeId: string, shotId: string, clipId: string): string
    chooseVersion(episodeId: string, shotId: string, clipId: string, expectedClipId: string): Promise<{ readonly changed: boolean; readonly previousId?: string }>
  }
}
/** What the chat says about the place the card is in. */
export interface CardSetting { readonly full?: boolean }
/** What a mounted card offers its page. */
export interface MountedCard { update(episodes: readonly EpisodeData[], setting?: CardSetting): void; destroy(): void }

// ── the episode on the card ──
let host: CardHost = {}
let listed: readonly EpisodeData[] = []
/** The episode on the card, as last listed. */
let shown: EpisodeData | undefined
let plan: Plan | undefined
/** The episode and the epoch its cut was started from: a new one starts the card again. */
let identity = ''
/** The episode the reader picked. */
let pickedEpisode: number | undefined
/** What each shot shows unless someone chose otherwise: the take of its picture, package video or placeholder. */
let bases = new Map<string, string>()
/** Takes that play a version through the host's preview: they are not files of the project yet, so the cut waits to be saved. */
const previews = new Set<string>()
let full = false

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)
const segmentOf = (clip: Clip): string => (plan === undefined ? '' : shotOfClip(plan.shots, clip)?.segment ?? '')

/** A take of the episode as the card keeps it. */
function putTake(take: TakeData): Version {
  if (take.length !== undefined) setLength(take.source, take.length)
  const { key, video, from, to, source, lo, hi } = take
  previews.delete(key)
  return putVersion({ key, video, from, to, source, lo, hi }, {
    state: take.state, progress: take.state === 'ready' ? 1 : 0, reason: take.reason,
    ...take.waiting === undefined ? {} : { waiting: statusWords(take.waiting) }, ...take.clipId === undefined ? {} : { clipId: take.clipId },
  })
}

function basesOf(takes: readonly TakeData[], shots: Plan['shots']): Map<string, string> {
  const out = new Map<string, string>()
  for (const shot of shots) {
    const take = takes.find(item => item.base === true && item.from <= shot.fromMs + 1 && item.to >= shot.fromMs + shot.ms - 1)
    if (take !== undefined) out.set(shot.id, take.key)
  }
  return out
}

/** Show the episodes the host lists: the one picked, else the one on the card, else the first that has shots. */
function show(episodes: readonly EpisodeData[]): void {
  listed = episodes
  const usable = episodes.filter(item => item.state === 'done' || item.state === 'plan')
  const next = usable.find(item => item.number === pickedEpisode) ?? usable.find(item => item.number === shown?.number) ?? usable[0]
  drawEpisodes(usable, next)
  if (next === undefined) {
    if (identity !== '' || shown !== undefined) open(undefined)
    return
  }
  if (`${String(next.number)}|${String(next.epoch ?? 0)}` !== identity) open(next)
  else merge(next)
}

/** Start the card on an episode, from its saved cut or one clip per shot. */
function open(episode: EpisodeData | undefined): void {
  stop()
  closeTake()
  flush()
  asking?.abort()
  asking = undefined
  askedFor = ''
  issue = ''
  shown = episode
  identity = episode === undefined ? '' : `${String(episode.number)}|${String(episode.epoch ?? 0)}`
  clearVersions()
  previews.clear()
  Object.assign(state, { selected: undefined, also: new Set<string>(), selectionCleared: false, playhead: 0, view: undefined, touched: false })
  if (episode === undefined) {
    plan = undefined
    bases = new Map()
    setCut(new Cut([]))
    baseline = cut.toJson()
    layout()
    return
  }
  plan = planOf(episode)
  for (const take of plan.takes) putTake(take)
  bases = basesOf(plan.takes, plan.shots)
  setCut(new Cut(plan.clips))
  baseline = cut.toJson()
  layout()
  warm()
  for (const shot of readyLatest(episode)) void fetchVersions(shot, true)
}

/**
 * The host listed the episode on the card again: where its packages stand, videos that arrived, versions that were made or chosen.
 * The cut on the card stays the reader's; only clips that wait on a placeholder, or show a version whose file changed, follow.
 */
function merge(episode: EpisodeData): void {
  const before = shown
  shown = episode
  if (plan === undefined) return
  const next = planOf(episode, false)
  plan = { ...plan, shots: next.shots, totalMs: next.totalMs }
  for (const take of next.takes) putTake(take)
  const nextBases = basesOf(next.takes, next.shots)
  const arrived: string[] = []
  let followed = false
  for (const [shot, key] of nextBases) {
    const had = bases.get(shot)
    const take = version(key)
    if (take === undefined || take.waiting !== undefined) continue
    // A placeholder whose video came, or a shot whose version was chosen somewhere else: the clips that still show the old one follow.
    if (had !== undefined && had !== key) arrived.push(...cut.retake(had, take))
    // The same version, now a file of the project where it played through the preview before: the trim stays.
    if (cut.retake(key, take).length > 0) followed = true
  }
  bases = nextBases
  // A shot the plan did not have before joins at the end.
  const known = new Set(cut.clips().flatMap(clip => (clip.shot === undefined ? [] : [clip.shot])))
  const added = next.clips.filter(clip => clip.shot !== undefined && !known.has(clip.shot) && before?.shots?.some(shot => shot.id === clip.shot) !== true)
  if (added.length > 0) cut.arrive(added)
  // Arrivals change the cut without an edit: a cut the host has not saved yet is not saved for them.
  if ((arrived.length > 0 || added.length > 0 || followed) && !hasSavedCut()) baseline = cut.toJson()
  refresh()
  const landed = arrived.filter(id => placed(id) !== undefined)
  if (landed.length > 0) {
    say(`镜头 ${landed.map(id => String((placed(id)?.index ?? 0) + 1)).join('、')} 的视频到了`)
    void land(landed)
  }
  refetch(before, episode)
}

/** Shots of a video project whose newest version is done but not chosen: their versions are read, so the new one is there to see. */
function readyLatest(episode: EpisodeData): string[] {
  return (episode.packages ?? []).flatMap(item => (item.latest ?? []).filter(job => job.status === 'ready').map(job => job.shot))
}
function refetch(before: EpisodeData | undefined, episode: EpisodeData): void {
  const was = new Set(before === undefined ? [] : readyLatest(before).map(shot => `${shot}|${latestOf(before, shot)}`))
  for (const shot of readyLatest(episode)) if (!was.has(`${shot}|${latestOf(episode, shot)}`)) void fetchVersions(shot, true)
  // The selected shot is read again when the version being made of it moved on.
  const own = picked().length === 1 ? chosen()?.clip.shot : undefined
  if (own !== undefined && statusOfLatest(before, own) !== statusOfLatest(episode, own)) void fetchVersions(own)
}
const latestOf = (episode: EpisodeData, shot: string): string => (episode.packages ?? []).flatMap(item => item.latest ?? []).find(job => job.shot === shot)?.clipId ?? ''
const statusOfLatest = (episode: EpisodeData | undefined, shot: string): string => {
  const job = (episode?.packages ?? []).flatMap(item => item.latest ?? []).find(item => item.shot === shot)
  return job === undefined ? '' : `${job.clipId}|${job.status}`
}

const hasSavedCut = (): boolean => shown?.cut !== undefined || saved

// ── the versions of one shot of a video project ──
let asking: AbortController | undefined
let askedFor = ''
async function fetchVersions(shotId: string, background = false): Promise<void> {
  const place = shown?.place, versionHost = host.versionHost, mine = identity
  const span = plan?.shots.find(shot => shot.id === shotId)
  if (place === undefined || versionHost === undefined || span === undefined) return
  const controller = new AbortController()
  if (!background) { asking?.abort(); asking = controller }
  let list: HostVersions
  try { list = await versionHost.versions(place.episode_id, shotId, controller.signal) } catch (error) {
    if (!controller.signal.aborted && !background && identity === mine) { issue = messageOf(error); refresh() }
    return
  }
  if (identity !== mine || controller.signal.aborted) return
  for (const item of list.versions) {
    const key = shotTakeKey(item.id, shotId)
    const had = version(key)
    const stretch = { video: CLOCK, from: span.fromMs, to: span.fromMs + span.ms }
    if (item.state === 'done') {
      // A version whose part of its file is unknown cannot be shown for this shot.
      if (item.window === null || item.window.toMs === null || item.window.toMs <= item.window.fromMs) continue
      if (had?.state === 'ready' && had.source !== '') continue
      const source = versionHost.versionPreview(place.episode_id, shotId, item.id)
      putVersion({ key, ...stretch, source, lo: item.window.fromMs, hi: item.window.toMs },
        { state: 'ready', progress: 1, reason: '', clipId: item.id, fresh: had !== undefined || background })
      setLength(source, item.window.toMs)
      previews.add(key)
    } else if (had?.state !== 'ready') {
      putVersion({ key, ...stretch, source: '', lo: 0, hi: span.ms }, {
        state: item.state === 'queued' ? 'queued' : item.state === 'running' ? 'running' : 'failed', progress: 0,
        reason: item.state === 'uncertain' ? statusWords('unconfirmed') : had?.reason ?? '', clipId: item.id,
      })
    }
  }
  refresh()
}
onChange(() => {
  const own = picked().length === 1 ? chosen()?.clip.shot : undefined
  const key = own === undefined || shown?.place === undefined ? '' : `${identity}|${own}`
  if (key === askedFor) return
  askedFor = key
  issue = ''
  asking?.abort()
  asking = undefined
  if (own !== undefined && key !== '') void fetchVersions(own)
})

// A version of a video project's shot is chosen there first; a version that is not the project's clip is used here only.
onChoose(async (clipId, item) => {
  const at = placed(clipId), place = shown?.place, versionHost = host.versionHost
  if (at === undefined || item.clipId === undefined) return false
  const shot = at.clip.shot
  if (place === undefined || versionHost === undefined || shot === undefined) return true
  const expected = version(at.clip.take)?.clipId
  if (expected === undefined) { issue = '这个镜头现在的版本不在视频项目里，不能在这里换'; refresh(); return false }
  try {
    await versionHost.chooseVersion(place.episode_id, shot, item.clipId, expected)
    return true
  } catch (error) {
    issue = messageOf(error)
    refresh()
    return false
  }
})
onAdopt((draw) => { flip(() => state.layout.map(item => tile(item.clip.id)).filter((node): node is HTMLElement => node !== undefined), draw) })

/** Undo or redo; a version of a video project's shot that comes back is chosen there again. */
function step(run: () => void): void {
  const before = new Map(cut.clips().map(clip => [clip.id, clip.take]))
  run()
  const place = shown?.place, versionHost = host.versionHost
  if (place === undefined || versionHost === undefined) return
  for (const clip of cut.clips()) {
    const was = before.get(clip.id)
    if (was === undefined || was === clip.take || clip.shot === undefined) continue
    const now = version(clip.take)?.clipId, then = version(was)?.clipId
    if (now === undefined || then === undefined || now === then) continue
    void versionHost.chooseVersion(place.episode_id, clip.shot, now, then).catch((error: unknown) => { issue = messageOf(error); refresh() })
  }
}

// ── a problem the reader should see: why a version could not be used or read ──
let issue = ''
onChange(() => {
  if (issue === '') return
  const line = $('generationIssue')
  line.hidden = false
  line.textContent = issue
})

// ── saving ──
/** The cut as the host has it, or as the card started it; an edit makes the card's differ and saves it. */
let baseline = ''
let saved = false
let timer: ReturnType<typeof setTimeout> | undefined
function save(): void {
  timer = undefined
  if (shown === undefined || plan === undefined || host.save === undefined) return
  // A version that still plays through the preview is saved once it is a file of the project.
  if (cut.clips().some(clip => previews.has(clip.take))) return
  baseline = cut.toJson()
  saved = true
  host.save(cutStateOf(shown, cut.clips(), plan, segmentOf))
}
function flush(): void {
  if (timer === undefined) return
  clearTimeout(timer)
  save()
}
onChange(() => {
  if (shown === undefined || state.busy || cut.toJson() === baseline) return
  clearTimeout(timer)
  timer = setTimeout(save, 600)
})

// ── 引用 and 再出一版 ──
function requestOf(again: boolean): ShotRequest | undefined {
  if (shown === undefined || plan === undefined) return undefined
  const ids = new Set(picked().map(item => item.clip.id))
  const selection = selectionOf(shown, state.layout, ids, plan.shots, versions, plan.carried)
  const first = selection?.ranges[0], last = selection?.ranges.at(-1)
  if (selection === undefined || first === undefined || last === undefined) return undefined
  const lines = [...new Set(selection.ranges.flatMap(range => range.lines))]
  return {
    ...selection, index: first.index, atMs: first.atMs, toMs: last.toMs, lines,
    ...selection.ranges.length === 1 ? { src: first.src, srcInMs: first.srcInMs, srcOutMs: first.srcOutMs } : {},
    ...again ? { again: true as const } : {},
  }
}
function quote(again: boolean): void {
  const request = requestOf(again)
  if (request === undefined) return
  const ids = picked().map(item => item.clip.id)
  if (again) host.regenerate?.(request)
  else host.cite?.(request)
  fly(ids)
  say(again ? `${String(ids.length)} 个镜头放进了输入框，写上怎么改再发送` : `引用了 ${String(ids.length)} 个镜头`)
}
/** The quoted shots fly down out of the card, towards the message box under the chat. */
function fly(ids: readonly string[]): void {
  if (still()) return
  const bottom = document.documentElement.clientHeight
  ids.slice(0, 8).forEach((id, index) => {
    const box = tile(id)?.querySelector('.box'), clip = placed(id)?.clip
    if (!(box instanceof HTMLElement) || clip === undefined) return
    animate(box, [{ scale: '.94' }, { scale: '1' }], POP, { delay: index * 60 })
    const from = box.getBoundingClientRect()
    const height = Math.min(76, from.height), width = height * 9 / 16
    const flying = make('div', 'flying')
    flying.append(poster(clip.source, clip.inMs, clip.outMs, width, height))
    flying.style.width = `${String(width)}px`
    flying.style.height = `${String(height)}px`
    document.body.append(flying)
    const x = from.left + Math.min(from.width, 90) / 2 - width / 2, y = from.top
    const endX = x * 0.6 + (document.documentElement.clientWidth / 2 - width / 2) * 0.4, endY = Math.max(y + 40, bottom - height * 0.5)
    const flight = flying.animate([
      { transform: `translate(${String(x)}px,${String(y)}px) scale(1)`, opacity: 1 },
      { transform: `translate(${String((x + endX) / 2)}px,${String(y - 22)}px) scale(.9)`, opacity: 1, offset: 0.35 },
      { transform: `translate(${String(endX)}px,${String(endY)}px) scale(.5)`, opacity: 0 },
    ], { duration: 520, delay: index * 60, easing: 'cubic-bezier(.35,.1,.25,1)', fill: 'both' })
    const done = (): void => { flying.remove() }
    flight.onfinish = done
    flight.oncancel = done
  })
}

// ── episodes ──
function drawEpisodes(usable: readonly EpisodeData[], current: EpisodeData | undefined): void {
  const title = $('title'), box = $('episodes')
  const many = usable.length > 1
  title.hidden = many
  title.textContent = current === undefined ? '' : `第 ${String(current.number)} 集`
  box.hidden = !many
  if (!many) { box.replaceChildren(); return }
  box.replaceChildren(...usable.map((item) => {
    const button = make('button', 'ep', `第 ${String(item.number)} 集`)
    button.type = 'button'
    button.setAttribute('aria-pressed', String(item.number === current?.number))
    button.onclick = () => { pickedEpisode = item.number; show(listed) }
    return button
  }))
}

// ── tools and keys ──
$('undo').onclick = () => { step(undo) }
$('redo').onclick = () => { step(redo) }
$('split').onclick = splitAtPlayhead
$('join').onclick = joinSelected
$('remove').onclick = removeSelected
$('mute').onclick = toggleMute
$('cite').onclick = () => { quote(false) }
$('again').onclick = () => { quote(true) }
$('multi').onclick = () => {
  setSelectingMany(!isSelectingMany())
  $('multi').setAttribute('aria-pressed', String(isSelectingMany()))
  say(isSelectingMany() ? '多选已开启' : '多选已关闭')
}

function keys(event: KeyboardEvent): void {
  if (state.busy || typing(event.target) || event.defaultPrevented) return
  const command = event.metaKey || event.ctrlKey
  if (command && event.key.toLowerCase() === 'z') {
    event.preventDefault()
    step(event.shiftKey ? redo : undo)
    return
  }
  if (command) return
  const onButton = event.target instanceof HTMLElement && event.target.closest('button') !== null
  if (event.altKey) {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      shiftSelected(event.key === 'ArrowLeft' ? -1 : 1)
    }
    return
  }
  if (event.key === ' ') {
    if (onButton) return
    event.preventDefault()
    toggle()
  } else if (event.key === 'Escape') {
    if (state.view !== undefined) {
      closeTake()
      showPlayhead()
    } else if (full) host.leaveFull?.()
  } else if (event.key === 'Delete' || event.key === 'Backspace') {
    event.preventDefault()
    if (!(event.target instanceof HTMLElement && event.target.closest('#shelf') !== null)) removeSelected()
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault()
    const stepMs = (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 1000 : 100)
    seek(state.playhead + stepMs)
    drawPlayhead(true)
  } else if (event.key === '@') {
    event.preventDefault()
    if (chosen() !== undefined) quote(false)
  } else if (event.key === '[') trimToPlayhead('l')
  else if (event.key === ']') trimToPlayhead('r')
  else if (event.key.toLowerCase() === 's') splitAtPlayhead()
  else if (event.key.toLowerCase() === 'j') joinSelected()
  else if (event.key.toLowerCase() === 'm') toggleMute()
  else if (event.key.toLowerCase() === 'c' && state.view !== undefined && chosen() !== undefined) toggleCompare()
}
addEventListener('keydown', keys)

function apply(setting: CardSetting | undefined): void {
  if (setting === undefined) return
  full = setting.full === true
  document.documentElement.classList.toggle('full', full)
}

/**
 * Mount the card.
 * @param element - Where to draw it: the frame's `#root`, which the card already filled when it loaded.
 * @param options - The episodes to show, the host that answers the card, and where it is shown.
 * @returns A handle to show newer episodes and to take the card away.
 */
export function mount(element: HTMLElement, options: { readonly episodes: readonly EpisodeData[]; readonly host?: CardHost; readonly setting?: CardSetting }): MountedCard {
  const card = root.querySelector('.card')
  if (card !== null && element !== root && !element.contains(card)) element.append(card)
  host = options.host ?? {}
  apply(options.setting)
  show(options.episodes)
  return {
    update: (episodes, setting) => { apply(setting); show(episodes) },
    destroy: () => {
      flush()
      stop()
      closeTake()
      asking?.abort()
      removeEventListener('keydown', keys)
      host = {}
    },
  }
}
