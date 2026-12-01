/** Preparing one source's OCR ahead of the caller: the live `video_ocr` batches at the default grid, stored per source frame. */
import type { Context } from '@deepseek-ai/cordis'
import type { FsTarget } from '@deepseek-ai/dsh-fs'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import type { Config } from './index.ts'
import type { VideoMetadata } from './media.ts'
import { extractOcrBatch, matchRecognitions, ocrBridgeExecutable, ocrBridgeHostPath, openBridge, OcrTimestampOriginError,
  type BridgeRunner, type ExtractedFrame } from './ocr.ts'
import { PREP_FORMAT_VERSION, type PrepKey } from './prep-key.ts'
import type { PrepRunOutcome } from './prep-scheduler.ts'
import type { PrepEntry, PrepStore, StoredRecognition } from './prep-store.ts'

/** One source whose OCR is being prepared. */
export interface PrepOcrRequest {
  /** Host context owning subprocess, filesystem and confinement services. */
  ctx: Context
  /** Validated deployment settings; preparation samples at the default interval and language. */
  config: Config
  /** Store receiving the prepared recognitions. */
  store: PrepStore
  /** Content key of the source. */
  key: PrepKey
  /** Resolved source target. */
  target: FsTarget
  /** Current byte size of the source. */
  size: number
  /** Probed source metadata on the `video_ocr` duration basis. */
  metadata: VideoMetadata
  /** Execution policy the source is read under. */
  policy: SandboxExecutionPolicy
  /** Called after each stored batch, so a waiting caller can read its range as soon as it is ready. */
  progress(): void
}

/** One batch of samples: the first sample time and the number of samples spaced by the default interval. */
export interface PrepBatch {
  /** First sample time in source seconds. */
  start: number
  /** Number of samples. */
  count: number
}

/**
 * Run the calls a model makes to OCR a whole video at the default interval, starting at zero and continuing from each
 * `next_start_seconds`, and store, batch by batch, the source frame the live extraction selected for each sample time
 * and that frame's recognition. A rerun skips batches whose samples are already stored and starts no process when every
 * batch is stored. A batch that cannot be decoded or recognized stays unprepared, so a call that needs it decodes it
 * itself and reports the failure. When the store is at `prepMaxBytes` the run pauses before decoding another batch,
 * and when the grown entry does not fit it pauses without replacing the stored one: stored text is never given up.
 * @param request - Source, store and deployment settings.
 * @param signal - Cancels running media processes; stored batches stay usable.
 * @returns `complete` when every batch was tried, `paused` when the store had no room for more.
 */
export async function prepareOcr(request: PrepOcrRequest, signal: AbortSignal): Promise<PrepRunOutcome> {
  const { ctx, config, store, key, target, metadata, policy } = request
  let entry: PrepEntry = await store.read(key) ?? { format: PREP_FORMAT_VERSION, key, processing: store.processing,
    size: request.size, duration_seconds: metadata.duration_seconds, language_requested: config.ocrLanguage, samples: {},
    recognitions: {} }
  const interval = config.ocrFrameIntervalSeconds
  const batches = defaultBatches(config, metadata.duration_seconds)
    .filter(batch => !stored(entry, batch.start, batch.count, interval))
  if (batches.length === 0) return 'complete'
  const script = ctx.fs.processPathFromHostPath(ocrBridgeHostPath(import.meta.url, config.ocrEngine))
  if (script === undefined) throw new Error('the local OCR bridge is outside this execution world')
  const ffmpeg = await ctx.subprocess.resolveExecutable(config.ffmpegPath, undefined, signal)
  const executable = await ctx.subprocess.resolveExecutable(ocrBridgeExecutable(config), undefined, signal)
  const source = ctx.fs.processPath(target)
  let bridge: BridgeRunner | undefined
  try {
    for (const batch of batches) {
      // Decoding a batch the store cannot keep would only spend CPU.
      if (!await store.hasRoom()) return 'paused'
      let extracted: ExtractedFrame[]
      try {
        extracted = await extractOcrBatch(ctx, config, source, ffmpeg, policy, signal, batch.start, batch.count, interval,
          metadata.duration_seconds)
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof OcrTimestampOriginError) throw error
        // An undecodable batch stays unprepared; a call that needs it decodes it itself and reports the failure.
        continue
      }
      const unique = [...new Map(extracted.map(frame => [frame.pts, frame])).values()]
      // A batch whose first selected frame produced no image stays unprepared, as an undecodable batch does.
      if (unique.length === 0) continue
      bridge ??= openBridge(ctx, config, policy, signal, executable, script)
      const result = await bridge.run(config.ocrLanguage, unique)
      if (!result.ok) throw new Error(`the local OCR bridge failed: ${result.code}`)
      const recognized = new Map<number, StoredRecognition>()
      for (const { frame, answer } of matchRecognitions(unique, result.frames).matched) {
        recognized.set(frame.pts, { timestamp_seconds: answer.timestamp_seconds, image_width: answer.image_width,
          image_height: answer.image_height, lines: answer.lines })
      }
      const samples = { ...entry.samples }, recognitions = { ...entry.recognitions }
      for (const frame of extracted) {
        const recognition = recognized.get(frame.pts)
        if (recognition === undefined) continue
        samples[sampleKey(frame.requested_seconds)] = frame.pts
        recognitions[String(frame.pts)] = recognition
      }
      const next: PrepEntry = { ...entry, language_used: result.language_used, samples, recognitions }
      // The stored entry stays as it was when the directory has no room for the grown one.
      if (!(await store.write(next)).stored) return 'paused'
      entry = next
      request.progress()
    }
  } finally {
    await bridge?.close()
  }
  return 'complete'
}

/**
 * The batches of the whole-video `video_ocr` calls a model makes at the default interval: each call starts at the
 * previous call's `next_start_seconds` and plans its samples exactly as the tool does.
 * @param config - Validated OCR limits and default interval.
 * @param durationSeconds - Probed source duration.
 * @returns Every batch's first sample time and sample count, in time order.
 */
export function defaultBatches(config: Config, durationSeconds: number): PrepBatch[] {
  const interval = config.ocrFrameIntervalSeconds, batches: PrepBatch[] = []
  for (let start = 0; start < durationSeconds;) {
    const end = Math.min(durationSeconds, start + config.ocrMaxRangeSeconds, start + config.ocrMaxFrames * interval)
    const planned = Array.from({ length: Math.min(config.ocrMaxFrames, Math.ceil((end - start) / interval)) },
      (_, index) => start + index * interval).filter(timestamp => timestamp < end).length
    for (let offset = 0; offset < planned; offset += config.ocrBatchFrames) {
      batches.push({ start: start + offset * interval, count: Math.min(config.ocrBatchFrames, planned - offset) })
    }
    start = end
  }
  return batches
}

/**
 * The sample times of one batch, computed exactly as the live extraction computes them.
 * @param start - First sample time.
 * @param count - Number of samples.
 * @param interval - Seconds between samples.
 * @returns Requested sample times in order.
 */
export function batchSamples(start: number, count: number, interval: number): number[] {
  return Array.from({ length: count }, (_, index) => start + index * interval)
}

/**
 * Key of one sample time: whole microseconds, the precision at which the live extraction selects frames.
 * @param seconds - Requested sample time.
 * @returns Decimal microsecond key.
 */
export function sampleKey(seconds: number): string { return String(Math.round(seconds * 1_000_000)) }

/**
 * Whether every sample of one batch has a stored source frame with a stored recognition.
 * @param entry - Stored samples and recognitions.
 * @param start - First sample time.
 * @param count - Number of samples.
 * @param interval - Seconds between samples.
 * @returns True when the whole batch can be answered from the store.
 */
export function stored(entry: PrepEntry, start: number, count: number, interval: number): boolean {
  return batchSamples(start, count, interval).every((requested) => {
    const pts = entry.samples[sampleKey(requested)]
    return pts !== undefined && entry.recognitions[String(pts)] !== undefined
  })
}
