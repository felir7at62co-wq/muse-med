/**
 * An episode as the card holds it, and the timeline project the OpenChatCut timeline is given for it.
 *
 * The finished episode is one video file with its subtitles, voice and watermark already in it. Each segment shows its
 * own stretch of that file until a regenerated version of the segment replaces it. Before the episode is finished, its production
 * plan opens the card: each segment of a package is a placeholder clip (no file, `museWaiting` names its package) until the
 * package's video is in the project, and then plays its stretch of that video.
 *
 * @module
 */
import { MIN_SEGMENT_MS, segmentsOf } from './segments.ts'
import type { Segment, Shot } from './segments.ts'
import { DEFAULT_WATERMARK, episodeFromMs, segmentOfClip, waitingPackage } from './cut.ts'
import type { ItemLike, OnScreenText, VersionPlacement } from './cut.ts'
import { isEffectKind } from './effects.ts'
import { isTransitionKind } from './transitions.ts'
import { magnetize } from '../../../third_party/openchatcut-card/src/editor/museMagnet'
import type { MagnetTimeline, MuseMagnet } from '../../../third_party/openchatcut-card/src/editor/museMagnet'
import type { Direction, TransitionKind } from './transitions.ts'

/** Frames per second of the timeline. */
export const FPS = 30

/** A regenerated video of one segment. */
export interface SegmentVersion {
  readonly src: string
  readonly ms: number
}

/** An edit state that was saved, as the card restores it: the segments and transitions as they were left, and the subtitle lines as edited. */
export interface SavedCut {
  readonly segments: readonly {
    readonly id: string; readonly src: string; readonly srcInMs: number; readonly srcOutMs: number
    readonly episodeFromMs: number; readonly startMs: number; readonly ms: number; readonly volume: number
    /** The segment of the production the clip comes from; a cut saved before it was kept names it by the clip's id. */
    readonly segment?: string
    readonly effects?: readonly string[]
    readonly rate?: number
    /** A placeholder for a package not made yet; its `src` is empty. */
    readonly waiting?: true
  }[]
  readonly sounds?: readonly { readonly id: string; readonly kind: 'bgm' | 'sfx'; readonly src: string; readonly name: string; readonly startMs: number; readonly ms: number; readonly srcInMs: number; readonly volume: number }[]
  readonly texts?: readonly OnScreenText[]
  readonly watermark?: boolean
  readonly transitions: readonly { readonly type: string; readonly ms: number; readonly direction: 'left' | 'right' | 'up' | 'down'; readonly from: string; readonly to: string }[]
  readonly cues: readonly { readonly id: string; readonly startMs: number; readonly endMs: number; readonly text: string; readonly speaker?: string }[]
  /** How many times the host saved this cut; a page's copy with a higher one was saved after the card last saw it. */
  readonly revision?: number
}

/**
 * Where a video package of an episode stands while the episode is made: not started, queued at 剧变, generating, failed, to be
 * checked (it could not be verified; not to be submitted again blindly), or arrived in the project.
 */
export type PackageStatus = 'waiting' | 'queued' | 'making' | 'failed' | 'unconfirmed' | 'ready'

/** One video package of an episode's production plan. */
export interface PackageData {
  /** From 1. */
  readonly package: number
  readonly name: string
  /** Its shots, with their planned lengths. */
  readonly shots: readonly Shot[]
  readonly status: PackageStatus
  /** Why it failed or needs a check. */
  readonly reason?: string
  /** The address of its video, once it is made. */
  readonly video?: string
  /** The length of the video, when the host measured it. */
  readonly ms?: number
  /**
   * The stretch of the video it plays, when the video also covers shots outside it (a video project's clip of which some shots were
   * made again); the whole video when absent.
   */
  readonly part?: { readonly fromMs: number; readonly ms: number }
}

/** One episode of a request. */
export interface EpisodeData {
  readonly number: number
  /** `wait` is queued, `make` is being made, `plan` is being made and its plan can be edited, `done` can be watched and edited. */
  readonly state: 'wait' | 'make' | 'plan' | 'done'
  /** The packages of its production plan, when the host knows them. */
  readonly packages?: readonly PackageData[]
  /** 0 to 100 while the episode is made. */
  readonly progress?: number
  /** The finished episode. */
  readonly video?: string
  readonly shots?: readonly Shot[]
  /** The edit state left by an earlier visit; the card starts from it instead of from the shots. */
  readonly cut?: SavedCut
  /** Changes when the host wants the card to start this episode again from `cut` (the cut on disk changed under it). */
  readonly epoch?: number
  /** The videos the saved cut reads were changed after it was saved, so the cut may point at other content now. */
  readonly stale?: boolean
  /** Regenerated segments by segment id. */
  readonly versions?: Readonly<Record<string, SegmentVersion>>
  /** Each shot is its own segment: the episode comes from a video project, where a run of adjacent shots is regenerated together. */
  readonly byShot?: boolean
  /** The video project and episode the shots belong to, carried into a regeneration quote. */
  readonly place?: { readonly project_id: string; readonly episode_id: string }
  /** Segments that are being regenerated, by segment id. */
  readonly busy?: readonly string[]
  /** The subtitle lines, on the clock of the finished episode. */
  readonly cues?: readonly { readonly id: string; readonly startMs: number; readonly endMs: number; readonly text: string; readonly speaker?: string }[]
}

/** What the preview plays for one segment. */
export interface PlayedSegment {
  readonly id: string
  readonly fromMs: number
  readonly ms: number
  readonly src: string
  /** Where in `src` the segment starts. */
  readonly srcFromMs: number
  /** The transition into this segment from the one before it, centred on the seam. */
  readonly transition?: { readonly xfade: string; readonly ms: number }
  /** Playback speed; normal when absent. */
  readonly rate?: number
  /** Picture effects shown while the segment plays. */
  readonly effects?: readonly string[]
}

/**
 * The segments of an episode.
 * @param episode - The episode.
 * @returns The segments, or none when the episode has no shots.
 */
export function segmentsOfEpisode(episode: EpisodeData): Segment[] {
  return episode.state === 'plan' ? planSegments(episode.packages ?? [], shortestOf(episode)).map(entry => entry.segment) : segmentsOf(episode.shots ?? [], shortestOf(episode))
}

/**
 * The shortest segment of an episode: every shot on its own for a video project's episode, else {@link MIN_SEGMENT_MS}.
 * @param episode - The episode.
 * @returns Milliseconds.
 */
export function shortestOf(episode: Pick<EpisodeData, 'byShot'>): number {
  return episode.byShot === true ? 0 : MIN_SEGMENT_MS
}

/** A segment of a planned episode, with the package it lies in and where that package starts on the planned clock. */
export interface PlannedSegment {
  readonly segment: Segment
  readonly package: number
  readonly packageFromMs: number
}

/**
 * The segments of a planned episode: the shots of each package grouped as {@link segmentsOf} groups them, so no segment spans two
 * packages (each package becomes one video) and none is shorter than 4 seconds unless its package is.
 * @param packages - The packages in order.
 * @returns The segments on the planned clock of the episode.
 */
export function planSegments(packages: readonly PackageData[], minMs: number = MIN_SEGMENT_MS): PlannedSegment[] {
  let at = 0
  return packages.flatMap((item) => {
    const from = at
    const segments = segmentsOf(item.shots, minMs).map(segment => ({ segment: { ...segment, fromMs: from + segment.fromMs }, package: item.package, packageFromMs: from }))
    at += item.shots.reduce((sum, shot) => sum + shot.ms, 0)
    return segments
  })
}

/**
 * Where the placeholder clips of the packages that are made play their videos. A clip keeps its place on the planned clock, stretched
 * to the video's real length: a clip that began a second into its package's plan begins that second, scaled, into the video.
 * @param items - The clips of the timeline.
 * @param packages - The packages, with their status and video.
 * @param fps - Frames per second of the timeline.
 * @returns One placement for each placeholder whose package is ready.
 */
/**
 * How a made package's planned clock maps onto its video.
 * @param made - The package.
 * @param fps - Frames per second of the timeline.
 * @returns Video milliseconds per planned millisecond, the frames of the whole video, and the frame its stretch starts at.
 */
function stretchOf(made: PackageData, fps: number): { scale: number; sourceFrames: number; offset: number } {
  const planned = Math.max(1, made.shots.reduce((sum, shot) => sum + shot.ms, 0))
  const sourceFrames = Math.max(1, Math.floor((made.ms ?? planned) * fps / 1000))
  const offset = Math.min(Math.round((made.part?.fromMs ?? 0) * fps / 1000), sourceFrames - 1)
  return { scale: (made.part?.ms ?? made.ms ?? planned) / planned, sourceFrames, offset }
}

export function packagePlacements(items: readonly ItemLike[], packages: readonly PackageData[], fps: number): VersionPlacement[] {
  let at = 0
  const starts = new Map(packages.map((item) => { const from = at; at += item.shots.reduce((sum, shot) => sum + shot.ms, 0); return [item.package, from] }))
  return items.flatMap((item): VersionPlacement[] => {
    const number = waitingPackage(item)
    const made = packages.find(entry => entry.package === number)
    if (number === undefined || made?.status !== 'ready' || made.video === undefined) return []
    const { scale, sourceFrames, offset } = stretchOf(made, fps)
    const from = starts.get(number) ?? 0
    const wanted = offset + Math.max(0, Math.round((episodeFromMs(item, fps) - from) * scale * fps / 1000))
    const durationInFrames = Math.max(1, Math.min(Math.round(item.durationInFrames * scale), sourceFrames))
    return [{ id: item.id, src: made.video, sourceFrames, epBaseMs: from, srcInFrame: Math.min(wanted, sourceFrames - durationInFrames), durationInFrames }]
  })
}

/**
 * What to play, segment by segment.
 * @param episode - A finished episode.
 * @returns One entry per segment; a regenerated segment plays its own file from the start.
 */
export function playedSegments(episode: EpisodeData): PlayedSegment[] {
  const video = episode.video ?? ''
  return segmentsOfEpisode(episode).map((segment) => {
    const version = episode.versions?.[segment.id]
    return version === undefined
      ? { id: segment.id, fromMs: segment.fromMs, ms: segment.ms, src: video, srcFromMs: segment.fromMs }
      : { id: segment.id, fromMs: segment.fromMs, ms: segment.ms, src: version.src, srcFromMs: 0 }
  })
}

const frames = (ms: number): number => Math.max(1, Math.round(ms * FPS / 1000))

/**
 * The timeline project of a finished episode: one video track and one audio track, a clip per segment.
 * @param episode - A finished episode.
 * @returns The project document for the timeline's editor.
 */
export function docOf(episode: EpisodeData): ProjectDocument {
  const cues = [...(episode.cut?.cues ?? episode.cues ?? [])]
  if (episode.cut !== undefined && episode.cut.segments.length > 0) return docFromCut(episode, episode.cut, cues)
  if (episode.state === 'plan') return docOfPlan(episode, cues)
  const played = playedSegments(episode)
  const total = played.reduce((sum, segment) => sum + segment.ms, 0)
  const sources = [...new Set(played.map(segment => segment.src))]
  const assets = sources.map((src): ProjectAsset => ({
    id: `asset:${src}`, name: src.split('/').pop() ?? src, kind: 'video', src,
    durationInFrames: frames(played.filter(segment => segment.src === src).reduce((end, segment) => Math.max(end, segment.srcFromMs + segment.ms), total)),
  }))
  let start = 0
  const items = played.map((segment, index): ProjectItem => {
    const durationInFrames = frames(segment.ms)
    const item: ProjectItem = {
      id: segment.id, track: 'V1', kind: 'video', name: `${String(index + 1)}`, src: segment.src, sourceAssetId: `asset:${segment.src}`,
      srcInFrame: Math.round(segment.srcFromMs * FPS / 1000), durationInFrames, startFrame: start, volume: 1,
      props: { epBaseMs: episode.versions?.[segment.id] === undefined ? 0 : segment.fromMs, segment: segment.id },
    }
    start += durationInFrames
    return item
  })
  return projectOf(episode, items, assets, [], cues)
}

/**
 * The text on the picture an episode starts with: the saved cut's, or the default watermark (none when an older cut turned it off).
 * @param cut - The saved cut, when there is one.
 * @returns The texts.
 */
export function textsOf(cut: SavedCut | undefined): OnScreenText[] {
  if (cut?.texts !== undefined) return [...cut.texts]
  return cut?.watermark === false ? [] : [DEFAULT_WATERMARK]
}

function projectOf(episode: EpisodeData, items: ProjectItem[], assets: ProjectAsset[], transitions: ProjectTransition[], cues: readonly CueLike[]): ProjectDocument {
  return {
    version: 3, assets, mediaFolders: [], activeTimelineId: 'ep', museCues: cues, museTexts: textsOf(episode.cut),
    timelines: [closedUp({
      id: 'ep', name: `第 ${String(episode.number)} 集`, order: 0, fps: FPS, width: 1080, height: 1920, items, transitions,
      tracks: { V1: { kind: 'video' }, A2: { kind: 'audio' }, A3: { kind: 'audio' } }, trackOrder: ['V1', 'A2', 'A3'], selectedId: null, museMagnet: MAGNET,
    })],
  }
}

/** The picture track is magnetic from the start, and the sound effects ride on its clips; the music stays where it is laid. */
export const MAGNET: MuseMagnet = { track: 'V1', linked: true, fixed: ['A3'] }

/** The parts of the editor's document the fill of a package changes: the media pool and the clips of the open timeline. */
export interface PlanDoc {
  readonly assets: readonly { readonly id: string }[]
  readonly activeTimelineId: string
  readonly timelines: readonly { readonly id: string; readonly items: readonly ItemLike[]; readonly museMagnet?: MuseMagnet }[]
}

/**
 * The editor's document once the packages that just arrived fill their placeholders: each placeholder gets its file, its stretch and
 * its length together, the magnetic main track closes up around the new lengths, and the videos join the media pool. One document
 * change, so it is one step of the history.
 * @param doc - The editor's document.
 * @param packages - All the packages, with their status and video.
 * @param fresh - The numbers of the packages to fill now.
 * @returns The new document, or `undefined` when no placeholder of those packages is on the timeline.
 */
export function filledDoc<D extends PlanDoc>(doc: D, packages: readonly PackageData[], fresh: ReadonlySet<number>): D | undefined {
  const timeline = doc.timelines.find(item => item.id === doc.activeTimelineId)
  if (timeline === undefined) return undefined
  const places = packagePlacements(timeline.items, packages, FPS).filter(place => fresh.has(waitingPackage(timeline.items.find(item => item.id === place.id) ?? {}) ?? -1))
  if (places.length === 0) return undefined
  const items = timeline.items.map((item) => {
    const place = places.find(entry => entry.id === item.id)
    if (place === undefined) return item
    const { museWaiting: _waiting, ...props } = item.props ?? {}
    return { ...item, src: place.src, sourceAssetId: `asset:${place.src}`, srcInFrame: place.srcInFrame, durationInFrames: place.durationInFrames, props: { ...props, epBaseMs: place.epBaseMs } }
  })
  const known = new Set(doc.assets.map(asset => asset.id))
  const assets = [...new Map(places.filter(place => !known.has(`asset:${place.src}`)).map(place => [place.src, {
    id: `asset:${place.src}`, name: packages.find(item => item.video === place.src)?.name ?? place.src, kind: 'video', src: place.src, durationInFrames: place.sourceFrames,
  }])).values()]
  return { ...doc, assets: [...doc.assets, ...assets], timelines: doc.timelines.map(item => (item === timeline ? magnetize(timeline, { ...timeline, items }) : item)) }
}

/**
 * The package each segment of a planned episode lies in now. A video project's episode groups its shots by the clip that covers
 * them, so a shot can move to another package while the card is open; the number its placeholder was made with can be stale.
 * @param packages - The packages in order.
 * @returns Segment id to package number.
 */
export function packagesBySegment(packages: readonly PackageData[]): ReadonlyMap<string, number> {
  return new Map(planSegments(packages, 0).map(entry => [entry.segment.id, entry.package]))
}

/**
 * The editor's document of a video project's episode once every shot plays the clip that covers it now: a placeholder whose clip
 * arrived and a shot whose clip was made again both take the new file, the shot's stretch of it and its length (a shot the person
 * split shares that length in the same proportions), the magnetic main track closes up, and the new videos join the media pool.
 * @param doc - The editor's document.
 * @param packages - All the packages, with their status and video.
 * @returns The new document, or `undefined` when every shot already plays its clip.
 */
export function refilledDoc<D extends PlanDoc>(doc: D, packages: readonly PackageData[]): D | undefined {
  const timeline = doc.timelines.find(item => item.id === doc.activeTimelineId)
  if (timeline === undefined) return undefined
  const plan = new Map(planSegments(packages, 0).map(entry => [entry.segment.id, entry]))
  const stale = new Map<string, ItemLike[]>()
  for (const item of timeline.items.filter(entry => entry.track === 'V1' && entry.kind === 'video').toSorted((a, b) => a.startFrame - b.startFrame)) {
    const segment = segmentOfClip(item), entry = plan.get(segment)
    const made = packages.find(pkg => pkg.package === entry?.package)
    if (made?.status !== 'ready' || made.video === undefined || item.src === made.video) continue
    stale.set(segment, [...stale.get(segment) ?? [], item])
  }
  const places = new Map<string, { src: string; srcInFrame: number; durationInFrames: number; epBaseMs: number; sourceFrames: number; name: string }>()
  for (const [segment, items] of stale) {
    const entry = plan.get(segment), made = packages.find(pkg => pkg.package === entry?.package)
    if (entry === undefined || made?.video === undefined) continue
    const { scale, sourceFrames, offset } = stretchOf(made, FPS)
    const total = Math.max(1, Math.round(entry.segment.ms * scale * FPS / 1000))
    const had = Math.max(1, items.reduce((sum, item) => sum + item.durationInFrames, 0))
    let at = Math.min(offset + Math.round((entry.segment.fromMs - entry.packageFromMs) * scale * FPS / 1000), sourceFrames - 1)
    for (const item of items) {
      const durationInFrames = Math.max(1, Math.min(Math.round(item.durationInFrames / had * total), sourceFrames - at))
      places.set(item.id, { src: made.video, srcInFrame: at, durationInFrames, epBaseMs: entry.packageFromMs, sourceFrames, name: made.name })
      at = Math.min(at + durationInFrames, sourceFrames - 1)
    }
  }
  if (places.size === 0) return undefined
  const items = timeline.items.map((item) => {
    const place = places.get(item.id)
    if (place === undefined) return item
    const { museWaiting: _waiting, ...props } = item.props ?? {}
    return { ...item, src: place.src, sourceAssetId: `asset:${place.src}`, srcInFrame: place.srcInFrame, durationInFrames: place.durationInFrames, props: { ...props, epBaseMs: place.epBaseMs } }
  })
  const known = new Set(doc.assets.map(asset => asset.id))
  const assets = [...new Map([...places.values()].filter(place => !known.has(`asset:${place.src}`)).map(place => [place.src, {
    id: `asset:${place.src}`, name: place.name, kind: 'video', src: place.src, durationInFrames: place.sourceFrames,
  }])).values()]
  return { ...doc, assets: [...doc.assets, ...assets], timelines: doc.timelines.map(item => (item === timeline ? magnetize(timeline, { ...timeline, items }) : item)) }
}

/** A placeholder clip of a planned segment: no file, its package in `museWaiting`, its start on the planned clock in `epBaseMs`. */
function placeholder(id: string, segment: string, index: number, number: number, fromMs: number, ms: number, startFrame: number): ProjectItem {
  return {
    id, track: 'V1', kind: 'video', name: `${String(index + 1)}`, src: '', sourceAssetId: '', srcInFrame: 0, durationInFrames: frames(ms), startFrame, volume: 1,
    props: { epBaseMs: fromMs, segment, museWaiting: number },
  }
}

/** The clips with the packages that are made playing their videos. */
function filled(items: ProjectItem[], packages: readonly PackageData[]): ProjectItem[] {
  const placements = packagePlacements(items, packages, FPS)
  return items.map((item) => {
    const place = placements.find(entry => entry.id === item.id)
    if (place === undefined) return item
    const { museWaiting: _waiting, ...props } = item.props
    return { ...item, src: place.src, sourceAssetId: `asset:${place.src}`, srcInFrame: place.srcInFrame, durationInFrames: place.durationInFrames, props: { ...props, epBaseMs: place.epBaseMs } }
  })
}

function assetsOf(items: readonly ProjectItem[], packages: readonly PackageData[]): ProjectAsset[] {
  return [...new Set(items.filter(item => item.src !== '').map(item => item.src))].map(src => ({
    id: `asset:${src}`, name: src.split('/').pop() ?? src, kind: 'video', src,
    durationInFrames: frames(packages.find(item => item.video === src)?.ms ?? items.filter(item => item.src === src).reduce((end, item) => Math.max(end, (item.srcInFrame + item.durationInFrames) * 1000 / FPS), 0)),
  }))
}

function docOfPlan(episode: EpisodeData, cues: readonly CueLike[]): ProjectDocument {
  const packages = episode.packages ?? []
  let start = 0
  const items = filled(planSegments(packages, shortestOf(episode)).map(({ segment, package: number }, index) => {
    const item = placeholder(segment.id, segment.id, index, number, segment.fromMs, segment.ms, start)
    start += item.durationInFrames
    return item
  }), packages)
  return projectOf(episode, items, assetsOf(items, packages), [], cues)
}

/** A cut saved with gaps opens closed up, as it exports, its sound effects moved with their clips. */
const closedUp = <T extends MagnetTimeline<ProjectItem>>(timeline: T): T => magnetize(timeline, timeline)

function docFromCut(episode: EpisodeData, saved: SavedCut, cues: readonly CueLike[]): ProjectDocument {
  const sources = [...new Set(saved.segments.map(segment => segment.src))]
  const assets = sources.map((src): ProjectAsset => ({
    id: `asset:${src}`, name: src.split('/').pop() ?? src, kind: 'video', src,
    durationInFrames: frames(saved.segments.filter(segment => segment.src === src).reduce((end, segment) => Math.max(end, segment.srcOutMs), 0)),
  }))
  let start = 0
  const plan = planSegments(episode.packages ?? [], shortestOf(episode))
  const items: ProjectItem[] = saved.segments.map((segment, index) => {
    const durationInFrames = frames(segment.ms)
    if (segment.waiting === true) {
      const name = segment.segment ?? segment.id
      const planned = plan.find(entry => entry.segment.id === name)
      const item = placeholder(segment.id, name, index, planned?.package ?? 0, segment.episodeFromMs, segment.ms, start)
      start += durationInFrames
      return item
    }
    const effects = (segment.effects ?? []).filter(isEffectKind)
    const rate = typeof segment.rate === 'number' && segment.rate > 0 ? segment.rate : undefined
    const item: ProjectItem = {
      id: segment.id, track: 'V1', kind: 'video', name: `${String(index + 1)}`, src: segment.src, sourceAssetId: `asset:${segment.src}`,
      srcInFrame: Math.round(segment.srcInMs * FPS / 1000), durationInFrames, startFrame: start, volume: segment.volume,
      ...(rate === undefined ? {} : { playbackRate: rate }),
      props: { epBaseMs: Math.max(0, segment.episodeFromMs - segment.srcInMs), segment: segment.segment ?? segment.id.replace(/~a$/u, ''), ...(effects.length === 0 ? {} : { effects }) },
    }
    start += durationInFrames
    return item
  })
  const sounds = (saved.sounds ?? []).map((sound): ProjectItem => ({
    id: sound.id, track: sound.kind === 'bgm' ? 'A3' : 'A2', kind: 'audio', name: sound.name, src: sound.src, sourceAssetId: `asset:${sound.src}`,
    srcInFrame: Math.round(sound.srcInMs * FPS / 1000), durationInFrames: frames(sound.ms), startFrame: Math.round(sound.startMs * FPS / 1000), volume: sound.volume,
    props: { name: sound.name },
  }))
  const ids = new Set(saved.segments.map(segment => segment.id))
  const transitions = saved.transitions.flatMap((transition, index): ProjectTransition[] => {
    const type = transition.type
    if (!ids.has(transition.from) || !ids.has(transition.to) || !isTransitionKind(type)) return []
    return [{
      id: `t${String(index + 1)}`, type, durationInFrames: frames(transition.ms), outgoingItemId: transition.from, incomingItemId: transition.to,
      trackId: 'V1', direction: transition.direction,
    }]
  })
  const placed = filled(items, episode.packages ?? [])
  return projectOf(episode, [...placed, ...sounds], [...assets.filter(asset => asset.src !== ''), ...assetsOf(placed.filter(item => !sources.includes(item.src)), episode.packages ?? [])], transitions, cues)
}

/**
 * The segment a timeline item belongs to.
 * @param itemId - The id of a clip on the video or the audio track.
 * @returns The segment id.
 */
export function segmentOfItem(itemId: string): string {
  return itemId.endsWith('~a') ? itemId.slice(0, -2) : itemId
}

/** A video file of the timeline project. */
export interface ProjectAsset {
  id: string
  name: string
  kind: 'video'
  src: string
  durationInFrames: number
}

/** A subtitle line as the document keeps it, on the clock of the episode. */
export interface CueLike {
  readonly id: string
  readonly startMs: number
  readonly endMs: number
  readonly text: string
  readonly speaker?: string
}

/** A clip of the timeline project: the picture of a segment on the video track, a sound effect on A2, music on A3. */
export interface ProjectItem {
  id: string
  name: string
  track: 'V1' | 'A2' | 'A3'
  kind: 'video' | 'audio'
  playbackRate?: number
  src: string
  sourceAssetId: string
  srcInFrame: number
  durationInFrames: number
  startFrame: number
  volume: number
  /** `epBaseMs`, where the file starts on the clock of the episode, and `segment`, the segment of the production. */
  props: Record<string, unknown>
}

/** A transition of the timeline project, between two clips of the video track. */
export interface ProjectTransition {
  id: string
  type: TransitionKind
  durationInFrames: number
  outgoingItemId: string
  incomingItemId: string
  trackId: 'V1'
  direction: Direction
}

/**
 * The timeline project the card gives OpenChatCut's editor: one timeline with the picture, the sound effects and the music. The
 * subtitle lines ride on the document (`museCues`), which OpenChatCut's reducers carry along, so its undo and redo cover them too.
 */
export interface ProjectDocument {
  version: 3
  assets: ProjectAsset[]
  mediaFolders: []
  activeTimelineId: string
  museCues: readonly CueLike[]
  /** The text on the picture besides the subtitle lines, kept beside them for the same undo. */
  museTexts: readonly OnScreenText[]
  timelines: {
    id: string; name: string; order: number; fps: number; width: number; height: number
    items: ProjectItem[]; transitions?: ProjectTransition[]
    tracks: { V1: { kind: 'video' }; A2: { kind: 'audio' }; A3: { kind: 'audio' } }; trackOrder: string[]; selectedId: null; museMagnet?: MuseMagnet
  }[]
}

/** Where an episode was left in the card, and in which epoch of it. */
export interface LeftCut {
  readonly epoch: number
  readonly cut: SavedCut
}

/**
 * The episode as the card opens it again.
 * @param episode - The episode as the page gives it.
 * @param left - Where the card left this episode, when it was open before.
 * @returns The episode with the cut the card left it at, while the page has not started the episode again (its epoch is the same) and
 *   has no newer cut. The page's cut is usually older than the card's last edits, which it saves a moment later; when it is newer,
 *   someone else saved the cut while the card was away, and the page's is the one to show. Without a left cut, the page's.
 */
export function reopened(episode: EpisodeData, left: LeftCut | undefined): EpisodeData {
  if (left === undefined || left.epoch !== (episode.epoch ?? 0)) return episode
  return (episode.cut?.revision ?? 0) > (left.cut.revision ?? 0) ? episode : { ...episode, cut: left.cut }
}
