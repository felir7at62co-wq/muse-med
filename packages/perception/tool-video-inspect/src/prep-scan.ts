/** Preparing one source's complete-review scan ahead of the caller: the cuts and change candidates `scan` finds live. */
import type { Context } from '@deepseek-ai/cordis'
import type { FsTarget } from '@deepseek-ai/dsh-fs'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import type { Config } from './index.ts'
import { PREP_SCAN_FORMAT_VERSION, type PrepKey } from './prep-key.ts'
import type { PrepScanEntry, PrepStore, PrepWriteResult } from './prep-store.ts'
import { scanReviewFrames } from './review-scan.ts'
import type { ReviewFrame } from './review-state.ts'

/** One source whose scan is being prepared. */
export interface PrepScanRequest {
  /** Host context owning subprocess, filesystem and confinement services. */
  ctx: Context
  /** Validated deployment settings. */
  config: Config
  /** Store receiving the scan. */
  store: PrepStore
  /** Content key of the source. */
  key: PrepKey
  /** Scan processing version written into the entry. */
  processing: string
  /** Resolved source target. */
  target: FsTarget
  /** Probed duration on the basis `scan` uses. */
  durationSeconds: number
  /** Execution policy the source is read under. */
  policy: SandboxExecutionPolicy
}

/**
 * Run the same whole-video scan `video_inspect scan` runs and store its candidate list. A scan that fails is not stored
 * and the error is thrown, so the call that needs it scans in the call and reports the failure itself.
 * @param request - Source, store and deployment settings.
 * @param signal - Cancels the running media processes.
 * @returns Whether the store kept the scan.
 */
export async function prepareScan(request: PrepScanRequest, signal: AbortSignal): Promise<PrepWriteResult> {
  const { ctx, config, store, key, target, policy } = request
  const ffmpeg = await ctx.subprocess.resolveExecutable(config.ffmpegPath, undefined, signal)
  const frames = await scanReviewFrames(ctx, ctx.fs.processPath(target), request.durationSeconds, ffmpeg, config, policy,
    signal, () => undefined)
  const entry: PrepScanEntry = { format: PREP_SCAN_FORMAT_VERSION, key, processing: request.processing,
    duration_seconds: request.durationSeconds,
    frames: frames.map(frame => ({ id: frame.id, time: frame.time, reasons: [...frame.reasons],
      ...frame.decode === undefined ? {} : { decode: { ...frame.decode } } })) }
  return await store.writeScan(entry)
}

/**
 * Turn a stored scan into the frames a live scan of the same source returns.
 * @param entry - Stored scan of the source.
 * @param durationSeconds - Probed duration of the source being read.
 * @param maxFrames - Current `reviewMaxFrames`; a stored scan with more candidates reads as absent, so the call scans
 *   live and reports the limit.
 * @returns Fresh unexposed frames, or undefined when the entry does not answer this read.
 */
export function storedScanFrames(entry: PrepScanEntry, durationSeconds: number, maxFrames: number): ReviewFrame[] | undefined {
  if (entry.duration_seconds !== durationSeconds || entry.frames.length > maxFrames) return undefined
  return entry.frames.map(frame => ({ id: frame.id, time: frame.time, reasons: [...frame.reasons], exposed: false,
    ...frame.decode === undefined ? {} : { decode: { ...frame.decode } } }))
}
