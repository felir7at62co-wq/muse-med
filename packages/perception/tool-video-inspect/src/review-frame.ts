/** Decoding one complete-review frame image: the command `next` runs and frame preparation runs ahead of it. */
import type { Context } from '@deepseek-ai/cordis'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import { runMedia } from './media.ts'
import type { ReviewFrame } from './review-state.ts'

/** Deployment settings that decide a review frame image's bytes and the extraction's limits. */
export interface ReviewFrameConfig {
  frameMaxDimension: number
  frameFormat: 'png' | 'jpeg'
  frameJpegQuality: number
  commandTimeoutMs: number
  maxFrameBytes: number
  graceMs: number
}

/** One decoded frame image and the source time of the frame FFmpeg selected. */
export interface ReviewFrameImage {
  /** Encoded image bytes. */
  bytes: Uint8Array
  /** Presentation time of the decoded frame in source seconds. */
  decodedTime: number
}

/**
 * Decode one review frame at its retained source-frame position when available, otherwise at its requested time.
 * @param ctx - Same-world subprocess runtime.
 * @param ffmpeg - Resolved media executable.
 * @param source - Verified process-local video path.
 * @param frame - Scanned frame to decode.
 * @param durationSeconds - Probed source duration; the decoded time must fall before it.
 * @param config - Image encoding and command limits.
 * @param policy - Initiator-owned filesystem policy.
 * @param signal - Cancels the command and awaits its exit.
 * @returns The image and its decoded source time.
 * @throws Error when FFmpeg returns no image or no valid source timestamp.
 */
export async function extractReviewFrame(ctx: Context, ffmpeg: string, source: string, frame: ReviewFrame,
  durationSeconds: number, config: ReviewFrameConfig, policy: SandboxExecutionPolicy, signal: AbortSignal): Promise<ReviewFrameImage> {
  const output = await runMedia(ctx, [ffmpeg, '-nostdin', '-hide_banner', '-v', 'info', '-protocol_whitelist', 'file,pipe',
    '-ss', String(frame.decode?.start_seconds ?? frame.time), '-copyts', '-i', source, '-map', '0:v:0', '-an', '-sn', '-dn', '-frames:v', '1',
    '-vf', `${frame.decode === undefined ? '' : `select='eq(n,${frame.decode.frame_index})',`}scale=w='min(${config.frameMaxDimension},iw)':h='min(${config.frameMaxDimension},ih)':force_original_aspect_ratio=decrease,showinfo`,
    '-c:v', config.frameFormat === 'png' ? 'png' : 'mjpeg',
    ...config.frameFormat === 'jpeg' ? ['-q:v', String(config.frameJpegQuality)] : [],
    '-f', 'image2pipe', 'pipe:1'], policy, signal,
  { timeoutMs: config.commandTimeoutMs, maxBytes: config.maxFrameBytes, graceMs: config.graceMs })
  const timestamp = /\bpts_time:([\d.e+-]+)/.exec(output.diagnostic)
  const time = timestamp === null ? NaN : Number(timestamp[1])
  if (!Number.isFinite(time) || time < 0 || time >= durationSeconds || !output.bytes.length) {
    throw Error('Frame extraction did not return a source timestamp and image')
  }
  return { bytes: output.bytes, decodedTime: time }
}
