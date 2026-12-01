/**
 * Old→new frame identities when a video is scanned again. A new scan numbers its frames afresh, so a frame number
 * written in a review note before the rescan can name a different picture after it; the map pairs frames by source
 * time, which stays the reference for citing a frame.
 */
import type { VideoReview } from './review-state.ts'

/** One old frame and the new frame at the same source time. */
export interface FrameMapPair {
  from: string
  to: string
  /** Source time of the old frame, in seconds. */
  from_seconds: number
  /** Source time of the new frame, in seconds. */
  to_seconds: number
}

/** The pairing of an earlier review's frames with a rescan's frames. */
export interface FrameMap {
  from_review_id: string
  to_review_id: string
  /** The rescan read a different version of the video; times may no longer show the same picture. */
  source_changed: boolean
  tolerance_seconds: number
  pairs: FrameMapPair[]
  /** Old frames with no new frame within the tolerance. */
  unmatched: { from: string; from_seconds: number }[]
}

const seconds = (frame: VideoReview['frames'][number]) => frame.decoded_time ?? frame.time

/**
 * Pair each old frame with the nearest new frame by source time, one to one, closest pairs first.
 * @param previous - The review the rescan replaces.
 * @param next - The rescan's review.
 * @param toleranceSeconds - Largest time difference two paired frames may have.
 * @returns The map; frames without a partner within the tolerance are listed as unmatched.
 */
export function relaidFrames(previous: VideoReview, next: VideoReview, toleranceSeconds: number): FrameMap {
  const candidates: { old: number; fresh: number; gap: number }[] = []
  previous.frames.forEach((old, oldIndex) => {
    next.frames.forEach((fresh, freshIndex) => {
      const gap = Math.abs(seconds(old) - seconds(fresh))
      if (gap <= toleranceSeconds) candidates.push({ old: oldIndex, fresh: freshIndex, gap })
    })
  })
  candidates.sort((a, b) => a.gap - b.gap || a.old - b.old || a.fresh - b.fresh)
  const taken = new Map<number, number>()
  const used = new Set<number>()
  for (const { old, fresh } of candidates) {
    if (taken.has(old) || used.has(fresh)) continue
    taken.set(old, fresh)
    used.add(fresh)
  }
  const pairs: FrameMapPair[] = []
  const unmatched: FrameMap['unmatched'] = []
  previous.frames.forEach((old, index) => {
    const fresh = next.frames[taken.get(index) ?? -1]
    if (fresh === undefined) unmatched.push({ from: old.id, from_seconds: seconds(old) })
    else pairs.push({ from: old.id, to: fresh.id, from_seconds: seconds(old), to_seconds: seconds(fresh) })
  })
  return { from_review_id: previous.id, to_review_id: next.id, source_changed: previous.source_version !== next.source_version,
    tolerance_seconds: toleranceSeconds, pairs, unmatched }
}

/** The `frame_map` field of a rescan's result. */
export interface FrameMapSummary {
  from_review_id: string
  /** Display path of the archived complete map. */
  file: string
  source_changed: boolean
  /** Old frames whose number changed, with the new frame's source time. */
  changed: { from: string; to: string; seconds: number }[]
  /** How many paired frames kept their number. */
  unchanged: number
  unmatched: FrameMap['unmatched']
}

/**
 * The part of a map the tool result shows: the archived file, the frames whose number changed, the count that kept
 * theirs, and the frames with no partner.
 * @param map - The full map.
 * @param file - Display path of the archived map.
 * @returns A compact result field.
 */
export function frameMapSummary(map: FrameMap, file: string): FrameMapSummary {
  const changed = map.pairs.filter(pair => pair.from !== pair.to)
  return { from_review_id: map.from_review_id, file, source_changed: map.source_changed,
    changed: changed.map(pair => ({ from: pair.from, to: pair.to, seconds: pair.to_seconds })),
    unchanged: map.pairs.length - changed.length, unmatched: map.unmatched }
}
