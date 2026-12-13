/** Whole-video cuts and cumulative image-change candidates; no inferred character identities. */
import type { Context } from '@deepseek-ai/cordis'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import { runMedia } from './media.ts'
import type { ReviewFrame } from './review-state.ts'
import { bindAnalysisFrames, incompleteScan, scanSourceFrames, type AnalysisFrame } from './review-analysis.ts'

/** Product-owned scan sensitivity and resource budgets, never model-selected. */
export interface ReviewScanConfig {
  reviewAnalysisFps: number
  reviewChangeThreshold: number
  reviewCheckpointSeconds: number
  reviewDiffCutThreshold: number
  reviewDiffCutRatio: number
  reviewChunkSeconds: number
  reviewMaxFrames: number
  reviewMaxScanBytes: number
  sceneThreshold: number
  scenePaddingSeconds: number
  commandTimeoutMs: number
  graceMs: number
}

/**
 * Find cumulative appearance changes against the last retained observation.
 * @param bytes - Complete 48 by 32 RGB thumbnail frames.
 * @param config - Product sensitivity and checkpoint frequency.
 * @param samples - Original frame locations in RGB-image order.
 * @returns RGB-image indices of chronological appearance or continuity candidates.
 */
export function appearanceCandidates(bytes: Uint8Array, config: ReviewScanConfig, samples: readonly AnalysisFrame[]): number[] {
  const size = 48 * 32 * 3
  if (!bytes.length || bytes.length !== samples.length * size) throw incompleteScan('thumbnail stream is incomplete')
  const indices: number[] = [0]
  let anchor = bytes.subarray(0, size), anchorTime = (samples[0] as AnalysisFrame).time
  for (let offset = size; offset < bytes.length; offset += size) {
    const index = offset / size, time = (samples[index] as AnalysisFrame).time
    const frame = bytes.subarray(offset, offset + size)
    let difference = 0
    const reference = new DataView(anchor.buffer, anchor.byteOffset, anchor.byteLength)
    let pixel = 0
    for (const value of frame) difference += Math.abs(value - reference.getUint8(pixel++))
    if (difference / (size * 255) >= config.reviewChangeThreshold || time - anchorTime >= config.reviewCheckpointSeconds) {
      indices.push(index); anchor = frame; anchorTime = time
    }
  }
  return indices
}

/**
 * Find abrupt grayscale jumps between consecutive analysis thumbnails: cuts the scene score can miss when two shots
 * share colours and light, as generated footage often does. A jump counts when it reaches `reviewDiffCutThreshold` and
 * `reviewDiffCutRatio` times the median difference of the surrounding second, so steady motion does not.
 * @param bytes - Complete 48 by 32 RGB thumbnail frames.
 * @param config - Product sensitivity.
 * @returns RGB-image indices of the thumbnails that start a new shot, in image order.
 */
export function differenceCuts(bytes: Uint8Array, config: ReviewScanConfig): number[] {
  const size = 48 * 32 * 3, count = bytes.length / size
  if (config.reviewDiffCutThreshold <= 0 || count < 2) return []
  const gray = (frame: number, pixel: number) => {
    const offset = frame * size + pixel * 3
    return 0.299 * (bytes[offset] as number) + 0.587 * (bytes[offset + 1] as number) + 0.114 * (bytes[offset + 2] as number)
  }
  const differences = [0]
  for (let frame = 1; frame < count; frame += 1) {
    let total = 0
    for (let pixel = 0; pixel < 48 * 32; pixel += 1) total += Math.abs(gray(frame, pixel) - gray(frame - 1, pixel))
    differences.push(total / (48 * 32 * 255))
  }
  const window = Math.max(1, Math.round(config.reviewAnalysisFps)), cuts: number[] = []
  for (let frame = 1; frame < count; frame += 1) {
    const value = differences[frame] as number
    if (value < config.reviewDiffCutThreshold) continue
    const around: number[] = []
    for (let other = Math.max(1, frame - window); other <= Math.min(count - 1, frame + window); other += 1) {
      if (other !== frame) around.push(differences[other] as number)
    }
    around.sort((left, right) => left - right)
    const median = around.length === 0 ? 0 : around[Math.floor(around.length / 2)] as number
    // Only the largest jump of a run counts, so one cut spread over two thumbnails adds one candidate.
    const peak = value >= (differences[frame - 1] ?? 0) && value >= (differences[frame + 1] ?? 0)
    if (peak && value >= config.reviewDiffCutRatio * median) cuts.push(frame)
  }
  return cuts
}

/**
 * Scan the entire source using every decoded frame for cuts, a separate cumulative appearance pass, and grayscale jumps
 * between its thumbnails for cuts the scene score missed (`cut_frame_diff`, with the thumbnail before it as `before_cut`;
 * skipped near a scene cut).
 * @param ctx - Same-world subprocess runtime.
 * @param source - Verified process-local video path.
 * @param duration - Full probed video duration.
 * @param ffmpeg - Resolved media executable.
 * @param config - Product-owned scan parameters.
 * @param policy - Initiator-owned filesystem policy.
 * @param signal - Cancels scanning and awaits process exit.
 * @param progress - Commits each completed interval; no candidate is silently dropped.
 * @returns Every detected candidate plus opening and closing observations.
 */
export async function scanReviewFrames(ctx: Context, source: string, duration: number, ffmpeg: string,
  config: ReviewScanConfig, policy: SandboxExecutionPolicy, signal: AbortSignal,
  progress: (end: number, frames: ReviewFrame[]) => void): Promise<ReviewFrame[]> {
  const candidates = new Map<number, { reasons: Set<string>; decode?: { start_seconds: number; frame_index: number } }>()
  const add = (time: number, reason: string, decode?: { start_seconds: number; frame_index: number }) => {
    const key = Math.round(Math.max(0, Math.min(duration - 0.001, time)) * 1_000_000) / 1_000_000
    const entry = candidates.get(key) ?? { reasons: new Set<string>() }; entry.reasons.add(reason)
    candidates.set(key, decode === undefined ? entry : { ...entry, decode })
    if (candidates.size > config.reviewMaxFrames) throw Error('VIDEO_SCAN_LIMIT: too many detected changes; increase the deployment budget, do not truncate the episode')
  }
  const frames = (): ReviewFrame[] => [...candidates].sort(([left], [right]) => left - right)
    .map(([time, entry], index) => ({ id: `F${String(index + 1).padStart(5, '0')}`, time, reasons: [...entry.reasons],
      exposed: false, ...entry.decode === undefined ? {} : { decode: entry.decode } }))
  add(0, 'opening')
  let closing = 0
  for (let start = 0, end = 0; start < duration; start = end) {
    signal.throwIfAborted()
    // A remainder shorter than one analysis sample can hold no thumbnail, so it joins this interval.
    end = Math.min(duration, start + config.reviewChunkSeconds)
    if (duration - end < 1 / config.reviewAnalysisFps) end = duration
    const maxLocalTime = end - start + 0.001
    const common = [ffmpeg, '-nostdin', '-hide_banner', '-v', 'error', '-protocol_whitelist', 'file,pipe',
      '-ss', String(start), '-i', source, '-map', '0:v:0', '-an', '-sn', '-dn']
    const limits = { timeoutMs: config.commandTimeoutMs, graceMs: config.graceMs }
    // Output -t does not bound upstream filter metadata or thumbnail lookahead.
    // Keep the boundary frame for cut continuity without admitting later frames.
    const cuts = await runMedia(ctx, [...common, '-t', String(end - start), '-vf',
      `scale=320:-2,select='gte(scene,0)*lt(t,${maxLocalTime})',metadata=print:key=lavfi.scene_score:file=-`,
      '-f', 'null', '-'], policy, signal,
    { ...limits, maxBytes: config.reviewMaxScanBytes })
    const decoded = scanSourceFrames(new TextDecoder('utf-8', { fatal: true }).decode(cuts.bytes), maxLocalTime)
    const sceneCuts: number[] = []
    for (const { index, time: local, score } of decoded) {
      closing = Math.max(closing, start + local)
      if (score > config.sceneThreshold) {
        add(start + local - config.scenePaddingSeconds, 'before_cut')
        add(start + local, 'cut', { start_seconds: start, frame_index: index })
        sceneCuts.push(start + local)
        add(start + local + config.scenePaddingSeconds, 'after_cut')
      }
    }
    // An output -t can discard an RGB image after printing its source metadata; the filter owns both cutoffs.
    const thumbnails = await runMedia(ctx, [...common, '-vf',
      `trim=end=${maxLocalTime},scdet=threshold=0,fps=${config.reviewAnalysisFps},select='lt(t,${end - start})',`
        + 'scale=48:32,format=rgb24,metadata=print:key=lavfi.scd.time:file=\'pipe\\:2\'',
      '-fps_mode', 'passthrough', '-f', 'rawvideo', 'pipe:1'], policy, signal,
    { ...limits, maxBytes: Math.ceil((end - start) * config.reviewAnalysisFps + 2) * 48 * 32 * 3,
      maxDiagnosticBytes: config.reviewMaxScanBytes })
    const samples = bindAnalysisFrames(thumbnails.diagnostic, thumbnails.bytes.length / (48 * 32 * 3), decoded,
      start, end, config.reviewAnalysisFps)
    for (const index of appearanceCandidates(thumbnails.bytes, config, samples)) {
      const frame = samples[index] as AnalysisFrame
      add(frame.time, 'appearance_or_continuity', frame.decode)
    }
    const near = 1 / config.reviewAnalysisFps + config.scenePaddingSeconds
    for (const index of differenceCuts(thumbnails.bytes, config)) {
      const frame = samples[index] as AnalysisFrame, time = frame.time
      if (sceneCuts.some(cut => Math.abs(cut - time) <= near)) continue
      const before = samples[index - 1] as AnalysisFrame
      add(before.time, 'before_cut', before.decode)
      add(time, 'cut_frame_diff', frame.decode)
    }
    progress(end, frames())
  }
  for (const time of [...candidates.keys()]) if (time > closing) candidates.delete(time)
  add(Math.max(0, closing - 0.000001), 'closing')
  return frames()
}
