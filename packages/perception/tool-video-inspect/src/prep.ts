/** One preprocessing store and pool for a plugin instance: content keys, cached OCR reads and waiting callers. */
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { FsInfo, FsTarget } from '@deepseek-ai/dsh-fs'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import type { Config } from './index.ts'
import { runMedia, type VideoMetadata } from './media.ts'
import { ocrBridgeHostPath, type RawOcrFrame } from './ocr.ts'
import { PREP_EDGE_BYTES, contentKey, framesProcessingVersion, ocrProcessingVersion, type PrepKey } from './prep-key.ts'
import { batchSamples, defaultBatches, prepareOcr, sampleKey, stored } from './prep-ocr.ts'
import { PrepFrameStore, type PrepFrameInput } from './prep-frame-store.ts'
import { prepareScan, storedScanFrames } from './prep-scan.ts'
import { extractReviewFrame, type ReviewFrameImage } from './review-frame.ts'
import { PrepScheduler, type PrepRunOutcome, type PrepState } from './prep-scheduler.ts'
import { PrepStore, type PrepEntry, type PrepWriteResult } from './prep-store.ts'
import type { ReviewFrame } from './review-state.ts'

/** One source file whose preprocessing is read or prepared. */
export interface PrepSource {
  /** Resolved filesystem target of the source. */
  target: FsTarget
  /** Current filesystem facts of the source; `size` is required. */
  info: FsInfo
  /** Probed metadata on the video-stream duration basis that `video_ocr` uses. */
  metadata: VideoMetadata
  /** Execution policy the source is read and prepared under. */
  policy: SandboxExecutionPolicy
}

/** Cached OCR frames for one request, in the order the live extraction would produce them. */
export interface CachedOcr {
  /** One fresh frame per planned sample, with cloned lines and a new identity. */
  frames: RawOcrFrame[]
  /** Recognition language the bridge reported while preparing. */
  languageUsed: string | undefined
}

/** Outcome of waiting for a request's prepared result. */
export type PrepWait<T> =
  | { kind: 'cached'; cached: T }
  | { kind: 'settled' }
  | { kind: 'timeout' }

/** Progress of one key that is not ready for a request. */
export interface PrepProgress {
  /** Whether the key waits for a run or is being prepared now. */
  state: 'queued' | 'running'
  /** Default-grid source intervals already prepared, merged in time order. */
  ready_ranges: { start_seconds: number; end_seconds: number }[]
  /**
   * Seconds until the whole source is expected to be ready, from this run's progress or recent run times: whole minutes
   * from one minute on, five-second steps below.
   */
  estimated_wait_seconds: number
}

/**
 * Hash the deployment values and the packaged bridge that a stored recognition depends on.
 * @param config - Validated deployment settings.
 * @returns Processing version required of every stored entry.
 */
export async function prepProcessingVersion(config: Config): Promise<string> {
  const bridge = await readFile(ocrBridgeHostPath(import.meta.url, config.ocrEngine))
  return ocrProcessingVersion({ ocrEngine: config.ocrEngine, bridgeSha256: sha256(bridge), ocrCpuThreads: config.ocrCpuThreads,
    ocrLanguage: config.ocrLanguage, ocrFrameMaxDimension: config.ocrFrameMaxDimension,
    ocrFrameJpegQuality: config.ocrFrameJpegQuality })
}

/**
 * Owns the preprocessing store and its background pool for one plugin instance. Every content key is prepared at most
 * once at a time: a second request joins the running or queued run, and a waiting caller's key goes ahead of
 * background work. With a scan processing version, a run first stores the complete-review scan and then the OCR.
 */
export class VideoPrep {
  private readonly store: PrepStore
  private readonly scheduler: PrepScheduler
  private readonly keys = new Map<string, PrepKey>()
  /** Keys whose last background scan failed; a waiting `scan` call scans in the call instead of waiting again. */
  private readonly failedScans = new Set<PrepKey>()
  /** Frame images prepared for `next`; absent without a scan or with a zero `prepFrameMaxBytes`. */
  private readonly frames: PrepFrameStore | undefined
  private sweeper: ReturnType<typeof setInterval> | undefined
  private readonly listeners = new Set<() => void>()
  private ffmpegVersion: Promise<string> | undefined

  /**
   * @param ctx - Filesystem, subprocess and confinement services.
   * @param config - Validated deployment settings.
   * @param directory - Absolute Host directory of the store.
   * @param processing - OCR processing version every stored entry must carry.
   * @param scanProcessing - Scan processing version of stored scans; undefined prepares no scan.
   */
  constructor(private readonly ctx: Context, private readonly config: Config, private readonly directory: string,
    private readonly processing: string, private readonly scanProcessing?: string) {
    this.store = new PrepStore(directory, processing, (message) => { ctx.logger.warn(message) },
      { maxBytes: config.prepMaxBytes, lockWaitMs: config.commandTimeoutMs })
    this.frames = scanProcessing === undefined || config.prepFrameMaxBytes <= 0 ? undefined
      : new PrepFrameStore(directory, framesProcessingVersion({ scanProcessing, frameMaxDimension: config.frameMaxDimension,
        frameFormat: config.frameFormat, frameJpegQuality: config.frameJpegQuality }), config.frameFormat,
      (message) => { ctx.logger.warn(message) },
      { maxBytes: config.prepFrameMaxBytes, ttlMs: config.prepFrameTtlHours * 3_600_000, lockWaitMs: config.commandTimeoutMs })
    this.scheduler = new PrepScheduler({ poolSize: config.prepPoolSize, assumedSeconds: config.prepAssumedSeconds,
      warn: (message) => { ctx.logger.warn(message) } })
  }

  /**
   * Create the store directory and prove that it accepts files, so a directory that cannot hold results fails when the
   * plugin loads instead of turning every later call into in-call recognition. Frame image sets nobody read within
   * `prepFrameTtlHours` are swept now and then every twenty-fourth of that time while the plugin is loaded, so a set
   * whose review never finished, or that a stopped process left, is deleted by the next process at the latest.
   * @throws Error naming `prepDirectory` and the filesystem cause.
   */
  async prepare(): Promise<void> {
    try {
      await this.store.prepare()
    } catch (error) {
      throw new Error(`prepDirectory ${this.directory} cannot hold preprocessing results: ${errorText(error)}`, { cause: error })
    }
    const frames = this.frames
    if (frames === undefined) return
    const sweep = () => frames.sweep().catch((error: unknown) => {
      this.ctx.logger.warn(`video preprocessing could not sweep frame images: ${errorText(error)}`)
    })
    await sweep()
    this.sweeper = setInterval(() => { void sweep() }, Math.max(60_000, this.config.prepFrameTtlHours * 3_600_000 / 24))
    this.sweeper.unref()
  }

  /**
   * Derive one source's content key from its size, both 4 MiB ends, its probed duration, the processing version and
   * the decoding FFmpeg build. The edge reads end within `commandTimeoutMs`, so a source replaced by a pipe or device
   * after it was checked cannot hold the call or the read-ahead.
   * @param source - Resolved source, current facts and probed metadata.
   * @param signal - Cancels the edge reads and the one-time FFmpeg version read.
   * @returns Content key shared by every copy of these bytes.
   */
  async key(source: PrepSource, signal: AbortSignal): Promise<PrepKey> {
    return await this.keyOf(source.target, source.info, source.metadata.duration_seconds, source.policy, signal)
  }

  /**
   * {@link key} for a source whose duration is already known, as a saved review records it.
   * @param target - Resolved source.
   * @param info - Current filesystem facts; `size` is required.
   * @param durationSeconds - Probed duration.
   * @param policy - Execution policy the source is read under.
   * @param signal - Cancels the edge reads and the one-time FFmpeg version read.
   * @returns Content key shared by every copy of these bytes.
   */
  async keyOf(target: FsTarget, info: FsInfo, durationSeconds: number, policy: SandboxExecutionPolicy,
    signal: AbortSignal): Promise<PrepKey> {
    const identity = `${target.targetKey}\0${info.version}`
    const known = this.keys.get(identity)
    if (known !== undefined) return known
    const size = info.size as number, length = Math.min(size, PREP_EDGE_BYTES)
    const reading = AbortSignal.any([signal, AbortSignal.timeout(this.config.commandTimeoutMs)])
    const head = await this.ctx.fs.readByteRange(target, { offset: 0, length }, reading)
    const tail = await this.ctx.fs.readByteRange(target, { offset: size - length, length }, reading)
    const key = contentKey({ size, headSha256: sha256(head), tailSha256: sha256(tail), durationSeconds,
      processing: `${this.processing}:${await this.decoderVersion(policy, signal)}` })
    this.keys.set(identity, key)
    return key
  }

  /**
   * Whether preparation of the whole source would answer a request: every one of its sample times is a sample time of
   * the whole-video calls at the default interval.
   * @param start - First sample time in source seconds.
   * @param count - Number of planned samples.
   * @param interval - Seconds between samples.
   * @param durationSeconds - Probed duration ending the default calls.
   * @returns True when waiting for preparation can serve the request.
   */
  covers(start: number, count: number, interval: number, durationSeconds: number): boolean {
    const prepared = new Set(defaultBatches(this.config, durationSeconds).flatMap(batch =>
      batchSamples(batch.start, batch.count, this.config.ocrFrameIntervalSeconds).map(sampleKey)))
    return this.requestSamples(start, count, interval).every(requested => prepared.has(sampleKey(requested)))
  }

  /**
   * Assemble one request's frames from stored recognitions, in the order and with the sample times of the live
   * extraction, without starting any process.
   * @param key - Content key of the source.
   * @param start - First sample time in source seconds.
   * @param count - Number of planned samples.
   * @param interval - Seconds between samples.
   * @returns Fresh frames for every sample, or undefined when any sample is not prepared.
   */
  async cached(key: PrepKey, start: number, count: number, interval: number): Promise<CachedOcr | undefined> {
    const entry = await this.store.read(key)
    if (entry === undefined) return undefined
    const frames: RawOcrFrame[] = []
    for (const requested of this.requestSamples(start, count, interval)) {
      const pts = entry.samples[sampleKey(requested)]
      const recognition = pts === undefined ? undefined : entry.recognitions[String(pts)]
      if (recognition === undefined) return undefined
      // Merging labels lines in place, so every sample gets its own copy even when it repeats a source frame.
      frames.push({ id: `frame-${randomUUID()}`, requested_seconds: requested,
        timestamp_seconds: recognition.timestamp_seconds, image_width: recognition.image_width,
        image_height: recognition.image_height, lines: structuredClone(recognition.lines) })
    }
    return { frames, languageUsed: entry.language_used }
  }

  /**
   * Read one source's stored complete-review scan without starting any process.
   * @param key - Content key of the source.
   * @param durationSeconds - Probed duration of the source being scanned.
   * @returns Fresh unexposed frames in the order a live scan returns them, or undefined when no scan answers this read.
   */
  async cachedScan(key: PrepKey, durationSeconds: number): Promise<ReviewFrame[] | undefined> {
    if (this.scanProcessing === undefined) return undefined
    const entry = await this.store.readScan(key, this.scanProcessing)
    return entry === undefined ? undefined : storedScanFrames(entry, durationSeconds, this.config.reviewMaxFrames)
  }

  /**
   * Read one source's stored scan, or learn that its last background scan failed.
   * @param key - Content key of the source.
   * @param durationSeconds - Probed duration of the source being scanned.
   * @returns The frames, `failed` when the call should scan itself, or undefined while nothing is stored yet.
   */
  async scanResult(key: PrepKey, durationSeconds: number): Promise<ReviewFrame[] | 'failed' | undefined> {
    return this.failedScans.has(key) ? 'failed' : await this.cachedScan(key, durationSeconds)
  }

  /**
   * Ask for one source's preparation, joining an existing run or lifting a queued one. With a scan processing version
   * the run stores the complete-review scan first; a scan that fails is logged and left to the call. A run that finds
   * the store at its capacity pauses with an operator warning and keeps what is stored.
   * @param key - Content key of the source.
   * @param source - Resolved source, facts and probed metadata.
   * @param priority - Queue order; {@link PREP_WAITING_PRIORITY} for a caller that waits.
   */
  request(key: PrepKey, source: PrepSource, priority: number): void {
    const label = source.target.displayPath
    this.scheduler.request({ key, priority, label, run: async (signal) => {
      if (await this.prepareScanOf(key, source, label, signal) === 'paused') return 'paused'
      let outcome: PrepRunOutcome = 'complete', failure: { error: unknown } | undefined
      try {
        outcome = await prepareOcr({ ctx: this.ctx, config: this.config, store: this.store, key, target: source.target,
          size: source.info.size as number, metadata: source.metadata, policy: source.policy,
          progress: () => { this.changed() } }, signal)
      } catch (error) {
        // The run still reports this OCR failure once the frame images, which do not depend on it, are prepared.
        signal.throwIfAborted()
        failure = { error }
      }
      if (outcome === 'paused') {
        this.ctx.logger.warn(`video preprocessing of ${label} paused: ${this.directory} reached prepMaxBytes `
          + `(${this.config.prepMaxBytes} bytes); stored recognitions are kept and video_ocr recognizes the rest in the call`)
      }
      // Frame images have their own budget, so a full text store or a failed OCR does not keep them from being prepared.
      await this.prepareFramesOf(key, source, label, signal)
      if (failure !== undefined) throw failure.error
      return outcome
    } })
  }

  /**
   * The prepared images of the frames one `next` batch needs, without starting any process. A frame counts only when
   * its scan identity, time and decode position equal the stored frame's.
   * @param key - Content key of the source.
   * @param frames - Frames of the batch that have no saved image.
   * @returns Images by frame identity; frames without one are decoded in the call.
   */
  async frameImages(key: PrepKey, frames: readonly ReviewFrame[]): Promise<Map<string, ReviewFrameImage>> {
    const images = new Map<string, ReviewFrameImage>()
    const index = frames.length === 0 ? undefined : await this.frames?.index(key)
    if (index === undefined || this.frames === undefined) return images
    const records = new Map(index.frames.map(record => [record.id, record]))
    for (const frame of frames) {
      const record = records.get(frame.id)
      if (record === undefined || record.time !== frame.time || record.decode?.start_seconds !== frame.decode?.start_seconds
        || record.decode?.frame_index !== frame.decode?.frame_index) continue
      const bytes = await this.frames.image(key, record)
      if (bytes !== undefined) images.set(frame.id, { bytes, decodedTime: record.decoded_time })
    }
    return images
  }

  /**
   * Delete one source's prepared frame images once a review holds a saved image of every one of them: the review's own
   * copies answer later batches and `revisit`, so the store's copies are no longer needed.
   * @param key - Content key of the source.
   * @param frames - Every frame of the review after this batch.
   * @returns Whether the set was deleted.
   */
  async releaseFrames(key: PrepKey, frames: readonly ReviewFrame[]): Promise<boolean> {
    const index = await this.frames?.index(key)
    if (index === undefined || this.frames === undefined) return false
    const delivered = new Set(frames.filter(frame => frame.image !== undefined).map(frame => `${frame.id}\0${frame.time}`))
    if (!index.frames.every(record => delivered.has(`${record.id}\0${record.time}`))) return false
    await this.frames.delete(key)
    return true
  }

  /**
   * Read one key's preparation state without starting work.
   * @param key - Content key of the source.
   * @returns The scheduler state, or undefined when this instance never prepared the key.
   */
  state(key: PrepKey): PrepState | undefined { return this.scheduler.state(key) }

  /**
   * Count the queued preparations that run before one key.
   * @param key - Content key of a queued source.
   * @returns Queued preparations ahead of it; zero when it is next or not queued.
   */
  ahead(key: PrepKey): number { return this.scheduler.ahead(key) }

  /**
   * Wait up to `prepWaitMs` for one request's prepared result, returning as soon as it is stored.
   * @param key - Content key of the source.
   * @param read - Reads the request's result from the store.
   * @param signal - Caller cancellation, which is rethrown.
   * @returns The stored result, `settled` when the run ended without it, or `timeout`.
   */
  async await<T>(key: PrepKey, read: () => Promise<T | undefined>, signal: AbortSignal): Promise<PrepWait<T>> {
    const deadline = Date.now() + this.config.prepWaitMs
    for (;;) {
      const cached = await read()
      if (cached !== undefined) return { kind: 'cached', cached }
      const state = this.scheduler.state(key)
      if (state === undefined || (state.status !== 'queued' && state.status !== 'running')) return { kind: 'settled' }
      const remaining = deadline - Date.now()
      if (remaining <= 0) return { kind: 'timeout' }
      await this.nextChange(key, remaining, signal)
    }
  }

  /**
   * Describe a key that is not ready: what is prepared and how long the rest should take.
   * @param key - Content key of the source.
   * @param durationSeconds - Probed duration ending the default sampling grid.
   * @returns Queue state, prepared default-grid intervals and the estimated wait.
   */
  async progress(key: PrepKey, durationSeconds: number): Promise<PrepProgress> {
    const state = this.scheduler.state(key)
    const running = state?.status === 'running'
    const entry = await this.store.read(key)
    const ready = entry === undefined ? [] : readyRanges(entry, this.config, durationSeconds)
    const done = ready.reduce((sum, range) => sum + range.end_seconds - range.start_seconds, 0) / durationSeconds
    const typical = this.scheduler.typicalSeconds()
    const elapsed = running ? (Date.now() - (state.startedAt as number)) / 1000 : 0
    const remaining = !running ? typical * (1 + Math.floor(this.scheduler.ahead(key) / this.config.prepPoolSize))
      : done > 0 ? elapsed * (1 - done) / done : typical - elapsed
    return { state: running ? 'running' : 'queued', ready_ranges: ready, estimated_wait_seconds: roundedWait(remaining) }
  }

  /**
   * Free bytes on the store's disk; the store directory is created first.
   * @returns Bytes available to this process.
   */
  async freeBytes(): Promise<number> { return await this.store.freeBytes() }

  /**
   * Whether the store is below `prepMaxBytes`, so preparing another source can keep its results.
   * @returns True while the store has room or has no capacity.
   */
  async hasRoom(): Promise<boolean> { return await this.store.hasRoom() }

  /** Abort and await every preparation run, then wake every waiting caller. */
  async dispose(): Promise<void> {
    clearInterval(this.sweeper)
    this.sweeper = undefined
    await this.scheduler.dispose()
    this.changed()
  }

  private changed(): void { for (const wake of [...this.listeners]) wake() }

  /**
   * Decode and store every frame image of one source's stored scan unless a set is stored already. Nothing is decoded
   * while the disk has fewer than `prepMinFreeBytes` free; a failure is logged and `next` decodes in the call.
   */
  private async prepareFramesOf(key: PrepKey, source: PrepSource, label: string, signal: AbortSignal): Promise<void> {
    if (this.frames === undefined || await this.frames.index(key) !== undefined) return
    const scanned = await this.cachedScan(key, source.metadata.duration_seconds)
    if (scanned === undefined || await this.store.freeBytes() < this.config.prepMinFreeBytes) return
    try {
      const ffmpeg = await this.ctx.subprocess.resolveExecutable(this.config.ffmpegPath, undefined, signal)
      const path = this.ctx.fs.processPath(source.target), images: PrepFrameInput[] = []
      for (const frame of scanned) {
        const image = await extractReviewFrame(this.ctx, ffmpeg, path, frame, source.metadata.duration_seconds, this.config,
          source.policy, signal)
        images.push({ frame: { id: frame.id, time: frame.time, ...frame.decode === undefined ? {} : { decode: frame.decode } },
          bytes: image.bytes, decodedTime: image.decodedTime })
      }
      if (!await this.frames.write(key, images)) {
        this.ctx.logger.warn(`video preprocessing kept no frame images of ${label}: they do not fit prepFrameMaxBytes`)
      }
    } catch (error) {
      signal.throwIfAborted()
      this.ctx.logger.warn(`video preprocessing of the frame images of ${label} failed and is left to next: ${errorText(error)}`)
    }
  }

  /** Store the complete-review scan of one source unless it is stored already; `paused` when the store has no room. */
  private async prepareScanOf(key: PrepKey, source: PrepSource, label: string, signal: AbortSignal): Promise<'paused' | undefined> {
    if (this.scanProcessing === undefined || await this.store.readScan(key, this.scanProcessing) !== undefined) return undefined
    let written: PrepWriteResult
    try {
      written = await prepareScan({ ctx: this.ctx, config: this.config, store: this.store, key, processing: this.scanProcessing,
        target: source.target, durationSeconds: source.metadata.duration_seconds, policy: source.policy }, signal)
    } catch (error) {
      signal.throwIfAborted()
      // The call that needs the scan runs it itself and reports the failure; the OCR of this source is still prepared.
      this.failedScans.add(key)
      this.changed()
      this.ctx.logger.warn(`video preprocessing scan of ${label} failed and is left to the call: ${errorText(error)}`)
      return undefined
    }
    if (!written.stored) {
      this.ctx.logger.warn(`video preprocessing of ${label} paused: ${this.directory} reached prepMaxBytes `
        + `(${this.config.prepMaxBytes} bytes); stored results are kept and video_inspect scans in the call`)
      return 'paused'
    }
    this.failedScans.delete(key)
    this.changed()
    return undefined
  }

  /** A request's sample times, batch by batch as the live extraction computes them. */
  private requestSamples(start: number, count: number, interval: number): number[] {
    const samples: number[] = []
    for (let offset = 0; offset < count; offset += this.config.ocrBatchFrames) {
      samples.push(...batchSamples(start + offset * interval, Math.min(this.config.ocrBatchFrames, count - offset), interval))
    }
    return samples
  }

  private async nextChange(key: PrepKey, remainingMs: number, signal: AbortSignal): Promise<void> {
    const stop = new AbortController()
    const until = AbortSignal.any([signal, stop.signal, AbortSignal.timeout(remainingMs)])
    try {
      await Promise.race([
        this.scheduler.wait(key, until).then(() => undefined, () => undefined),
        new Promise<void>((resolve) => {
          const wake = () => { this.listeners.delete(wake); until.removeEventListener('abort', wake); resolve() }
          this.listeners.add(wake)
          until.addEventListener('abort', wake, { once: true })
        }),
      ])
    } finally { stop.abort() }
    signal.throwIfAborted()
  }

  private decoderVersion(policy: SandboxExecutionPolicy, signal: AbortSignal): Promise<string> {
    this.ffmpegVersion ??= (async () => {
      const ffmpeg = await this.ctx.subprocess.resolveExecutable(this.config.ffmpegPath, undefined, signal)
      const output = await runMedia(this.ctx, [ffmpeg, '-hide_banner', '-version'], policy, signal,
        { timeoutMs: this.config.commandTimeoutMs, graceMs: this.config.graceMs, maxBytes: 256 * 1024 })
      const text = Buffer.from(output.bytes).toString('utf8')
      const end = text.indexOf('\n')
      return end === -1 ? text : text.slice(0, end)
    })()
    // A cancelled or failed read is not remembered, so the next caller reads the version itself.
    return this.ffmpegVersion.catch((error: unknown) => { this.ffmpegVersion = undefined; throw error })
  }
}

/**
 * Merge the default-interval batches whose every sample is prepared into source intervals.
 * @param entry - Stored samples and recognitions.
 * @param config - Validated OCR limits and default interval.
 * @param durationSeconds - Probed duration ending the last batch.
 * @returns Prepared intervals in time order.
 */
export function readyRanges(entry: PrepEntry, config: Config, durationSeconds: number): { start_seconds: number; end_seconds: number }[] {
  const interval = config.ocrFrameIntervalSeconds, ranges: { start_seconds: number; end_seconds: number }[] = []
  for (const batch of defaultBatches(config, durationSeconds)) {
    if (!stored(entry, batch.start, batch.count, interval)) continue
    const end = Math.min(durationSeconds, batch.start + batch.count * interval), last = ranges.at(-1)
    if (last !== undefined && Math.abs(last.end_seconds - batch.start) < 1e-6) last.end_seconds = end
    else ranges.push({ start_seconds: batch.start, end_seconds: end })
  }
  return ranges
}

/**
 * Round an estimate up to what it can honestly claim: whole minutes from one minute on, five-second steps below.
 * @param seconds - Raw estimate.
 * @returns Seconds, at least 5.
 */
function roundedWait(seconds: number): number {
  return seconds >= 60 ? Math.ceil(seconds / 60) * 60 : Math.max(5, Math.ceil(seconds / 5) * 5)
}

/** SHA-256 hex digest of one byte window. */
function sha256(bytes: Uint8Array): string { return createHash('sha256').update(bytes).digest('hex') }

/** Message of a thrown value, for an error that names its cause. */
function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error) }
