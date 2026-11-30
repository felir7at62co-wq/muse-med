/**
 * An episode as the card holds it, and the timeline project the OpenChatCut timeline is given for it.
 *
 * The finished episode is one video file with its subtitles, voice and watermark already in it. Each segment shows its
 * own stretch of that file until a regenerated version of the segment replaces it.
 *
 * @module
 */
import { segmentsOf } from './segments.ts'
import type { Segment, Shot } from './segments.ts'
import { DEFAULT_WATERMARK } from './cut.ts'
import type { OnScreenText } from './cut.ts'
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
  }[]
  readonly sounds?: readonly { readonly id: string; readonly kind: 'bgm' | 'sfx'; readonly src: string; readonly name: string; readonly startMs: number; readonly ms: number; readonly srcInMs: number; readonly volume: number }[]
  readonly texts?: readonly OnScreenText[]
  readonly watermark?: boolean
  readonly transitions: readonly { readonly type: string; readonly ms: number; readonly direction: 'left' | 'right' | 'up' | 'down'; readonly from: string; readonly to: string }[]
  readonly cues: readonly { readonly id: string; readonly startMs: number; readonly endMs: number; readonly text: string; readonly speaker?: string }[]
  /** How many times the host saved this cut; a page's copy with a higher one was saved after the card last saw it. */
  readonly revision?: number
}

/** One episode of a request. */
export interface EpisodeData {
  readonly number: number
  /** `wait` is queued, `make` is being made, `done` can be watched and edited. */
  readonly state: 'wait' | 'make' | 'done'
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
  return segmentsOf(episode.shots ?? [])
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

/** A cut saved with gaps opens closed up, as it exports, its sound effects moved with their clips. */
const closedUp = <T extends MagnetTimeline<ProjectItem>>(timeline: T): T => magnetize(timeline, timeline)

function docFromCut(episode: EpisodeData, saved: SavedCut, cues: readonly CueLike[]): ProjectDocument {
  const sources = [...new Set(saved.segments.map(segment => segment.src))]
  const assets = sources.map((src): ProjectAsset => ({
    id: `asset:${src}`, name: src.split('/').pop() ?? src, kind: 'video', src,
    durationInFrames: frames(saved.segments.filter(segment => segment.src === src).reduce((end, segment) => Math.max(end, segment.srcOutMs), 0)),
  }))
  let start = 0
  const items: ProjectItem[] = saved.segments.map((segment, index) => {
    const durationInFrames = frames(segment.ms)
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
  return projectOf(episode, [...items, ...sounds], assets, transitions, cues)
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
