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

/** Frames per second of the timeline. */
export const FPS = 30

/** A regenerated video of one segment. */
export interface SegmentVersion {
  readonly src: string
  readonly ms: number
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
  /** Regenerated segments by segment id. */
  readonly versions?: Readonly<Record<string, SegmentVersion>>
  /** Segments that are being regenerated, by segment id. */
  readonly busy?: readonly string[]
  /** The subtitle lines, on the clock of the finished episode. */
  readonly cues?: readonly { readonly id: string; readonly startMs: number; readonly endMs: number; readonly text: string }[]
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
export function docOf(episode: EpisodeData): Record<string, unknown> {
  const played = playedSegments(episode)
  const total = played.reduce((sum, segment) => sum + segment.ms, 0)
  const sources = [...new Set(played.map(segment => segment.src))]
  const assets = sources.map(src => ({
    id: `asset:${src}`, name: src.split('/').pop() ?? src, kind: 'video', src,
    durationInFrames: frames(played.filter(segment => segment.src === src).reduce((end, segment) => Math.max(end, segment.srcFromMs + segment.ms), total)),
  }))
  let start = 0
  const items = played.flatMap((segment, index) => {
    const durationInFrames = frames(segment.ms)
    const base = {
      name: `${String(index + 1)}`, src: segment.src, sourceAssetId: `asset:${segment.src}`, srcInFrame: Math.round(segment.srcFromMs * FPS / 1000),
      durationInFrames, startFrame: start, volume: 1, props: { epBaseMs: episode.versions?.[segment.id] === undefined ? 0 : segment.fromMs },
    }
    start += durationInFrames
    return [{ ...base, id: segment.id, track: 'V1', kind: 'video' }, { ...base, id: `${segment.id}~a`, track: 'A1', kind: 'audio' }]
  })
  return {
    version: 3, assets, mediaFolders: [], activeTimelineId: 'ep',
    timelines: [{
      id: 'ep', name: `第 ${String(episode.number)} 集`, order: 0, fps: FPS, width: 1080, height: 1920, items,
      tracks: { V1: { kind: 'video' }, A1: { kind: 'audio' } }, trackOrder: ['V1', 'A1'], selectedId: null,
    }],
  }
}

/**
 * The segment a timeline item belongs to.
 * @param itemId - The id of a clip on the video or the audio track.
 * @returns The segment id.
 */
export function segmentOfItem(itemId: string): string {
  return itemId.endsWith('~a') ? itemId.slice(0, -2) : itemId
}
