/** Bind each analysis image to the original decoded frame whose metadata survives FPS conversion. */
import { HarnessError } from '@deepseek-ai/dsh-llm'

/** One original frame decoded after the current chunk's input seek. */
export interface ScanSourceFrame {
  /** Original presentation time relative to the chunk seek. */
  time: number
  /** Decoded frame ordinal relative to the same seek. */
  index: number
  /** Scene score emitted for this original frame. */
  score: number
}

/** Source identity of one chronological RGB analysis image. */
export interface AnalysisFrame {
  /** Original presentation time in source seconds. */
  time: number
  /** Exact original frame location consumed by the existing frame extractor. */
  decode: { start_seconds: number; frame_index: number }
}

/**
 * Refuse a scan whose images cannot be bound to their original frames.
 * @param detail - Invalid or missing source timing evidence.
 * @returns Structured failure; no affected scan interval is committed.
 */
export function incompleteScan(detail: string): HarnessError {
  return new HarnessError(`VIDEO_SCAN_INCOMPLETE: ${detail}. This interval was not committed; inspect the current source again.`,
    'VIDEO_SCAN_INCOMPLETE')
}

/**
 * Read the complete scene-score inventory of a bounded decode interval.
 * @param text - FFmpeg metadata output, one header and scene-score line per frame.
 * @param end - Exclusive local time limit, including the existing boundary-frame allowance.
 * @returns Original frame ordinals, timestamps and scores in decoder order.
 */
export function scanSourceFrames(text: string, end: number): ScanSourceFrame[] {
  const lines = text.trim().split(/\r?\n/), frames: ScanSourceFrame[] = []
  if (!text.trim() || lines.length % 2 !== 0) throw incompleteScan('no complete decoded frame metadata for scan interval')
  for (let line = 0; line < lines.length; line += 2) {
    const header = /^frame:\s*(\d+)\s+pts:\s*\S+\s+pts_time:(\S+)\s*$/.exec(lines[line] as string)
    const value = /^lavfi\.scene_score=(\S+)\s*$/.exec(lines[line + 1] as string)
    const index = header === null ? NaN : Number(header[1]), time = header === null ? NaN : Number(header[2])
    const score = value === null ? NaN : Number(value[1])
    if (index !== frames.length || !Number.isFinite(time) || !Number.isFinite(score) || time < 0 || time >= end
      || time < (frames.at(-1)?.time ?? 0)) {
      throw incompleteScan('invalid decoded timecode or frame ordinal')
    }
    frames.push({ index, time, score })
  }
  return frames
}

/**
 * Resolve per-image source times carried through `fps`, without nearest-time or image-content matching.
 * @param text - Selected-image metadata printed directly to stderr by FFmpeg.
 * @param count - Complete RGB images received from the same filter graph.
 * @param frames - Original frame inventory from the same source and input seek.
 * @param start - Source time at the chunk's input seek.
 * @param end - Exclusive source interval end.
 * @param fps - Existing analysis rate, used only to check complete output timing.
 * @returns One original frame location for every RGB image, including repeated copies of a source frame.
 */
export function bindAnalysisFrames(text: string, count: number, frames: readonly ScanSourceFrame[],
  start: number, end: number, fps: number): AnalysisFrame[] {
  const lines = text.trim().split(/\r?\n/), samples: AnalysisFrame[] = []
  if (!Number.isSafeInteger(count) || count <= 0 || lines.length !== count * 2) {
    throw incompleteScan('analysis image and source-time counts differ')
  }
  const source = new Map<number, ScanSourceFrame | null>()
  for (const frame of frames) source.set(frame.time, source.has(frame.time) ? null : frame)
  let firstPts = 0, firstTime = 0
  for (let index = 0; index < count; index++) {
    const header = /^frame:\s*(\d+)\s+pts:\s*(\d+)\s+pts_time:(\S+)\s*$/.exec(lines[index * 2] as string)
    const value = /^lavfi\.scd\.time=(\S+)\s*$/.exec(lines[index * 2 + 1] as string)
    const ordinal = header === null ? NaN : Number(header[1]), pts = header === null ? NaN : Number(header[2])
    const nominal = header === null ? NaN : Number(header[3]), time = value === null ? NaN : Number(value[1])
    if (index === 0) { firstPts = pts; firstTime = nominal }
    if (ordinal !== index || !Number.isSafeInteger(pts) || pts !== firstPts + index
      || !Number.isFinite(nominal) || nominal < 0 || nominal >= end - start || !Number.isFinite(time)) {
      throw incompleteScan('invalid analysis source-time metadata')
    }
    const original = source.get(time)
    if (original === undefined || original === null) throw incompleteScan('analysis source time is missing or ambiguous')
    samples.push({ time: start + original.time, decode: { start_seconds: start, frame_index: original.index } })
  }
  if (Math.abs(count - Math.ceil((end - start - firstTime) * fps)) > 1) {
    throw incompleteScan('analysis thumbnail coverage does not match the decoded interval')
  }
  return samples
}
