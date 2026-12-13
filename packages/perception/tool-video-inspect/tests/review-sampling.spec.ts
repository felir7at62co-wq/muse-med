/** Decoded sampling facts do not infer viewing, motion coverage or missing legacy times. */
import { expect, it } from 'vitest'
import { reviewSamplingFacts } from '../src/review-sampling.ts'
import type { ReviewFrame } from '../src/review-state.ts'

it('keeps absent decoded times unknown instead of treating requested times as decoded evidence', () => {
  const frames: Pick<ReviewFrame, 'time' | 'decoded_time'>[] = [{ time: 0 }, { time: 5 }, { time: 10 }]
  expect(reviewSamplingFacts(frames)).toEqual({
    completion_scope: 'scan_and_candidate_observations', coverage: 'decoded_samples_only',
    candidates_with_decoded_time: 0, distinct_decoded_time_count: 0,
    repeated_decoded_time_candidates: 0, candidates_without_decoded_time: 3,
    decoded_span: null, largest_gap: null,
  })
})

it('reports no extent or gap when there are no candidates', () => {
  expect(reviewSamplingFacts([])).toMatchObject({ candidates_with_decoded_time: 0, candidates_without_decoded_time: 0,
    distinct_decoded_time_count: 0, decoded_span: null, largest_gap: null })
})

it('counts repeated decoded points independently from requested times and identical pictures at different times', () => {
  const frames: (Pick<ReviewFrame, 'time' | 'decoded_time'> & { attachmentId: string })[] = [
    { time: 99, decoded_time: 2, attachmentId: 'same-picture' },
    { time: 0, decoded_time: 0.3, attachmentId: 'same-picture' },
    { time: 1, decoded_time: 0.3, attachmentId: 'another-picture' },
    { time: 10, attachmentId: 'same-picture' },
  ]
  const original = structuredClone(frames)
  expect(reviewSamplingFacts(frames)).toEqual({
    completion_scope: 'scan_and_candidate_observations', coverage: 'decoded_samples_only',
    candidates_with_decoded_time: 3, distinct_decoded_time_count: 2,
    repeated_decoded_time_candidates: 1, candidates_without_decoded_time: 1,
    decoded_span: { first_seconds: 0.3, last_seconds: 2 }, largest_gap: { start_seconds: 0.3, end_seconds: 2, seconds: 1.7 },
  })
  expect(frames).toEqual(original)
})

it('does not invent a zero-width gap when only one decoded point is known', () => {
  expect(reviewSamplingFacts([{ decoded_time: 0.4 }, { decoded_time: 0.4 }])).toMatchObject({
    candidates_with_decoded_time: 2, distinct_decoded_time_count: 1, repeated_decoded_time_candidates: 1,
    decoded_span: { first_seconds: 0.4, last_seconds: 0.4 }, largest_gap: null,
  })
})

it('reports the widest actual interval without a time threshold and uses the earliest equal interval', () => {
  expect(reviewSamplingFacts([{ decoded_time: 0.75 }, { decoded_time: 0.25 }, { decoded_time: 0.5 }]).largest_gap)
    .toEqual({ start_seconds: 0.25, end_seconds: 0.5, seconds: 0.25 })
})

it('keeps the emitted summary fixed-size at the supported maximum candidate count', () => {
  const facts = reviewSamplingFacts(Array.from({ length: 10_000 }, (_, index) => ({ decoded_time: index / 2 })))
  expect(facts).toMatchObject({ candidates_with_decoded_time: 10_000, distinct_decoded_time_count: 10_000,
    repeated_decoded_time_candidates: 0, candidates_without_decoded_time: 0,
    largest_gap: { start_seconds: 0, end_seconds: 0.5, seconds: 0.5 } })
  expect(Buffer.byteLength(JSON.stringify(facts))).toBeLessThan(512)
})
