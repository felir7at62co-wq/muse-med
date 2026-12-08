/** Validate a duration-preserving edit on one measured source frame clock. */
import { z } from 'zod'

/** Limit the number of independently decoded ranges in one local repair. */
export const maxLocalClipRanges = 8

/** Sample rate of the native repair output audio clock. */
export const localClipSampleRate = 48000

const rangeSchema = z.strictObject({
  startFrame: z.number().int().nonnegative(),
  endFrame: z.number().int().positive(),
}).refine(range => range.endFrame > range.startFrame)

/** Half-open range, zero-based on the original CFR picture clock. */
export type LocalClipFrameRange = Readonly<z.infer<typeof rangeSchema>>

/** Native result metadata for the exact ordered ranges and complete input clock. */
export const localClipFrameOrderSchema = z.strictObject({
  frameRate: z.string().regex(/^[1-9]\d{0,6}\/[1-9]\d{0,6}$/u),
  sourceFrameCount: z.number().int().positive(),
  audioSampleRate: z.literal(localClipSampleRate),
  audioSampleCount: z.number().int().positive(),
  ranges: z.array(rangeSchema).min(2).max(maxLocalClipRanges),
}).refine(({ frameRate, sourceFrameCount, audioSampleCount, ranges }) => {
  const [numerator, denominator] = frameRate.split('/')
  const fps = Number(numerator) / Number(denominator)
  if (fps < 1 || fps > 120 || audioSampleCount !== Math.round(sourceFrameCount * localClipSampleRate / fps)) return false
  const ordered = [...ranges].sort((a, b) => a.startFrame - b.startFrame)
  let boundary = 0
  for (const range of ordered) {
    if (range.startFrame !== boundary) return false
    boundary = range.endFrame
  }
  return boundary === sourceFrameCount && ranges.some((range, index) => range !== ordered[index])
})

/** Source picture clock and ordered, non-overlapping partition of every frame. */
export type LocalClipFrameOrder = z.infer<typeof localClipFrameOrderSchema>
