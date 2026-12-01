/** Pairing an earlier review's frames with a rescan's frames by source time. */
import { expect, it } from 'vitest'
import { frameMapSummary, relaidFrames } from '../src/review-frame-map.ts'
import { VideoReviewId, type VideoReview } from '../src/review-state.ts'

const review = (id: string, version: string, times: number[], decoded: (number | undefined)[] = []): VideoReview => ({
  id: VideoReviewId(id), path: '/drama/原片/0001.mp4', episode: '第1集', source_version: version, duration: 60,
  scanned_until: 60, scan_complete: true, frames: times.map((time, index) => ({ id: `F${String(index + 1).padStart(5, '0')}`, time,
    reasons: ['cut'], exposed: false, ...decoded[index] === undefined ? {} : { decoded_time: decoded[index] } })) })

it('pairs frames one to one by nearest source time and lists frames with no partner within the tolerance', () => {
  // The rescan found one more cut at 4 s, so every later frame moved up one number.
  const before = review('old', 'v1', [0, 10, 20, 50])
  const after = review('new', 'v1', [0, 4, 10.2, 20.4, 30], [undefined, undefined, 10.1])
  const map = relaidFrames(before, after, 0.5)
  expect(map).toMatchObject({ from_review_id: 'old', to_review_id: 'new', source_changed: false, tolerance_seconds: 0.5 })
  expect(map.pairs).toEqual([
    { from: 'F00001', to: 'F00001', from_seconds: 0, to_seconds: 0 },
    { from: 'F00002', to: 'F00003', from_seconds: 10, to_seconds: 10.1 },
    { from: 'F00003', to: 'F00004', from_seconds: 20, to_seconds: 20.4 },
  ])
  expect(map.unmatched).toEqual([{ from: 'F00004', from_seconds: 50 }])
  expect(frameMapSummary(map, '.muse/video-observations/frame-maps/new.json')).toEqual({ from_review_id: 'old',
    file: '.muse/video-observations/frame-maps/new.json', source_changed: false,
    changed: [{ from: 'F00002', to: 'F00003', seconds: 10.1 }, { from: 'F00003', to: 'F00004', seconds: 20.4 }],
    unchanged: 1, unmatched: [{ from: 'F00004', from_seconds: 50 }] })
})

it('gives a new frame to only the closest old frame and marks a map across video versions', () => {
  const map = relaidFrames(review('old', 'v1', [9.8, 10.1]), review('new', 'v2', [10]), 0.5)
  expect(map.source_changed).toBe(true)
  expect(map.pairs).toEqual([{ from: 'F00002', to: 'F00001', from_seconds: 10.1, to_seconds: 10 }])
  expect(map.unmatched).toEqual([{ from: 'F00001', from_seconds: 9.8 }])
})
