/** Bounded sampling facts over one review's actual decoded timestamps. */
import { z } from 'zod'
import type { ReviewFrame } from './review-state.ts'

/** Additive tool-result fields; absent in results written before sampling facts were available. */
export const reviewSamplingSchema = z.object({
  completion_scope: z.literal('scan_and_candidate_observations'),
  coverage: z.literal('decoded_samples_only'),
  candidates_with_decoded_time: z.number().int().nonnegative(),
  distinct_decoded_time_count: z.number().int().nonnegative(),
  repeated_decoded_time_candidates: z.number().int().nonnegative(),
  candidates_without_decoded_time: z.number().int().nonnegative(),
  decoded_span: z.object({ first_seconds: z.number(), last_seconds: z.number() }).nullable(),
  largest_gap: z.object({ start_seconds: z.number(), end_seconds: z.number(), seconds: z.number() }).nullable(),
})

/** Sampling facts describe decoded points, without asserting image admission or continuous viewing. */
export type ReviewSamplingFacts = z.infer<typeof reviewSamplingSchema>

/**
 * Summarize only actual decoded points; planned times and image identities do not supply missing times.
 * @param frames - Current review candidates, already bounded by the review's frame limit.
 * @returns Fixed-size counts, decoded extent and the widest adjacent interval; ties keep the earliest interval.
 */
export function reviewSamplingFacts(frames: readonly Pick<ReviewFrame, 'decoded_time'>[]): ReviewSamplingFacts {
  const decoded = frames.flatMap(frame => frame.decoded_time === undefined ? [] : [frame.decoded_time])
  const times = [...new Set(decoded)].sort((left, right) => left - right)
  let largest: ReviewSamplingFacts['largest_gap'] = null
  let previous: number | undefined
  for (const time of times) {
    if (previous !== undefined && (largest === null || time - previous > largest.seconds)) {
      largest = { start_seconds: previous, end_seconds: time, seconds: time - previous }
    }
    previous = time
  }
  const first = times[0], last = times.at(-1)
  return {
    completion_scope: 'scan_and_candidate_observations', coverage: 'decoded_samples_only',
    candidates_with_decoded_time: decoded.length, distinct_decoded_time_count: times.length,
    repeated_decoded_time_candidates: decoded.length - times.length, candidates_without_decoded_time: frames.length - decoded.length,
    decoded_span: first === undefined || last === undefined ? null : { first_seconds: first, last_seconds: last },
    largest_gap: largest,
  }
}
