/**
 * How an episode's shots become the segments a person selects and regenerates.
 *
 * Video generation makes no clip shorter than 4 seconds, so a shot shorter than that cannot be regenerated alone.
 * Shots always join forward: a short shot takes the shots after it until the sum reaches 4 seconds; a short tail
 * that is left at the end joins the segment before it. A shot of 4 seconds or more stands alone when nothing short
 * waits in front of it. Times are whole milliseconds.
 *
 * @module
 */

/** The shortest segment, in milliseconds. */
export const MIN_SEGMENT_MS = 4000

/** One shot of the production, in the order of the episode. */
export interface Shot {
  readonly id: string
  readonly ms: number
}

/** A run of shots that is selected and regenerated as one. */
export interface Segment {
  /** `seg:` and the id of its first shot. */
  readonly id: string
  readonly shots: readonly Shot[]
  readonly fromMs: number
  readonly ms: number
}

/**
 * Group the shots of an episode into segments.
 * @param shots - The shots in order.
 * @param minMs - The shortest segment; a lone short shot at the end of an episode that has nothing before it stays shorter.
 * @returns The segments, in order, without gaps.
 */
export function segmentsOf(shots: readonly Shot[], minMs: number = MIN_SEGMENT_MS): Segment[] {
  const groups: { shots: Shot[]; ms: number }[] = []
  let current: Shot[] = []
  let sum = 0
  for (const shot of shots) {
    current.push(shot)
    sum += shot.ms
    if (sum >= minMs) {
      groups.push({ shots: current, ms: sum })
      current = []
      sum = 0
    }
  }
  if (current.length > 0) {
    const last = groups.at(-1)
    if (last === undefined) groups.push({ shots: current, ms: sum })
    else {
      last.shots.push(...current)
      last.ms += sum
    }
  }
  let at = 0
  return groups.map((group) => {
    const segment: Segment = { id: `seg:${group.shots[0]?.id ?? String(at)}`, shots: group.shots, fromMs: at, ms: group.ms }
    at += group.ms
    return segment
  })
}
