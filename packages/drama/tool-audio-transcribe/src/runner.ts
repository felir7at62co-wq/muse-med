/** Local media staging, task receipts, and versioned transcript publication. */
import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { chmod, link, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  MUSE_ASR_SERVICES, MuseAsrError, parseMuseAsrCost, parseMuseAsrMetadata, parseMuseAsrTimeline, type MuseAsrCost, type MuseAsrMetadata,
  type MuseAsrJob, type MuseAsrPurpose, type MuseAsrQuota, type MuseAsrSegment, type MuseAsrServiceListing, type MuseAsrServiceVersion,
  type MuseAsrTimeline, type MuseAccountStatus,
} from '@deepseek-ai/dsh-muse-account'

/** Host-only account service methods consumed by the model tool. */
export interface AudioAccount {
  status(request: { verify?: boolean }): Promise<MuseAccountStatus>
  submitAudio(file: string, id: string, sha256: string, language: 'zh' | 'auto', purpose?: MuseAsrPurpose, signal?: AbortSignal,
    service?: MuseAsrServiceVersion, expectedLogin?: string): Promise<MuseAsrJob>
  audioStatus(id: string, signal?: AbortSignal): Promise<MuseAsrJob>
  audioServices(signal?: AbortSignal): Promise<MuseAsrServiceListing>
}

/**
 * What one receipt costs at the gateway's list price, over all its parts when the media was split.
 * `quoted` while a job still runs, `charged` when every job finished with audio, `not_charged` when every job failed, and
 * `partly_charged` when finished and failed jobs are mixed.
 */
export interface AudioCost {
  /** Amount in fen: the sum of the parts' amounts, each rounded up by the gateway. */
  readonly fen: number
  /** The same amount in yuan with two decimals. */
  readonly yuan: string
  readonly state: MuseAsrCost['state'] | 'partly_charged'
  /** List price per audio hour; absent when the parts ran on services with different prices. */
  readonly yuan_per_hour?: number
}

/** Process and file limits controlled by the product row. */
export interface AudioRunnerConfig {
  readonly ffmpegPath: string
  readonly ffprobePath: string
  readonly commandTimeoutMs: number
  readonly maxDurationSeconds: number
  readonly maxAudioBytes: number
  readonly chunkSeconds?: number
}

/** Injectable media operations for deterministic tests of receipt and publication behavior. */
export interface AudioMediaOperations {
  probe(source: string, signal?: AbortSignal): Promise<number>
  encode(source: string, target: string, range?: { offset: number; duration: number }, signal?: AbortSignal): Promise<void>
}

/** Agent-visible receipt path and local output state. */
export interface AudioRunResult extends Omit<MuseAsrMetadata, 'error_code'>, MuseAsrTimeline {
  readonly status: MuseAsrJob['status']
  readonly receipt: string
  readonly job_id: string
  readonly diagnostic_job_id?: string
  readonly purpose?: MuseAsrPurpose
  readonly error_code?: MuseAsrError['code'] | NonNullable<MuseAsrMetadata['error_code']>
  readonly retry_after_seconds?: number
  /** For `daily_quota`, the limit that is full and when it opens. */
  readonly quota?: MuseAsrQuota
  readonly resume_status?: { readonly method: 'inspect' | 'status'; readonly project: string; readonly receipt: string }
  readonly polling_note?: string
  readonly progress?: { readonly completed_parts: number; readonly total_parts: number }
  readonly timing_warnings?: { readonly part_id: string; readonly planned_seconds: number; readonly staged_seconds: number }[]
  readonly output_txt?: string
  readonly output_json?: string
  readonly output_srt?: string
  /** True when `status` comes from the local receipt file and this call did not query the gateway. */
  readonly remote_status_unknown?: boolean
  /** Audio seconds this receipt submitted; the sum of its parts when the media was split. */
  readonly audio_seconds?: number
  /** Submitted parts; 1 when the media was not split. */
  readonly segment_count?: number
  /** Receipts this account has not settled yet, from a live gateway response; a stored receipt never carries it. */
  readonly account_inflight?: number
  /** What the receipt costs, from the gateway's newest answers; absent from a gateway or receipt without the cost fields. */
  readonly cost?: AudioCost
  /** Observed labels in the published JSON; groups are not character identities or listening evidence. */
  readonly speaker_summary?: {
    readonly status: 'available' | 'partial' | 'not_provided'
    readonly total_segments: number
    readonly labelled_segments: number
    readonly unlabelled_segments: number
    readonly observed_groups: number
    readonly note: string
  }
}

/** Bounded native polling and media verification for original task readback. */
export interface AudioQueryOptions {
  /** Maximum read-only network wait across queries and delays; 0 makes one pass without polling. */
  readonly waitMs: number
  /** Delay between read-only queries, configured by the tool owner. */
  readonly pollIntervalMs: number
  /** Probe the unchanged staged audio when a legacy receipt understates its duration. */
  readonly probe: AudioMediaOperations['probe']
  /**
   * Ends the wait between queries early, normally when the user sends a message; the task keeps running and the
   * result still carries the original receipt. A query already in flight completes.
   */
  readonly release?: AbortSignal | undefined
}

/** Waiting allowance for gateway upload refusals that arrive with a retry delay. */
export interface AudioUploadPacing {
  /**
   * Total delay one call may spend waiting out `upload_busy` and `request_rate`
   * refusals before offering the same staged upload again, in milliseconds;
   * one batch shares it, and a call without pacing does not retry.
   */
  readonly retryBudgetMs: number
}

/** One batch entry echoing the input string as given: its single-input result, or the local error that stopped the batch. */
export type AudioBatchItem = (AudioRunResult & { readonly input: string }) | { readonly input: string; readonly error: string }

/** Batch start results in input order. */
export interface AudioBatchResult {
  /** Processed inputs in input order; an item with `error` is always the last one. */
  readonly items: AudioBatchItem[]
  /** Inputs this call did not process because the batch stopped; resending the same list continues with them. */
  readonly not_started?: string[]
  /** One note for every pending item, present when an item is pending or an input was not started. */
  readonly polling_note?: string
}

/** Remaining waiting allowance of one public call; only retry delays consume it. */
interface UploadRetryBudget { remainingMs: number }

/** Result of one receipt operation and whether this call's own submission or recovery upload was refused. */
interface ReceiptOutcome {
  readonly result: AudioRunResult
  readonly refused: boolean
  /** Whether `release` ended the wait while the task was still pending. */
  readonly released?: boolean
}

const PENDING_NOTE = '本地收据是上次查询的快照，不会自行刷新。继续调用 audio_transcribe 的 resume_status 参数；inspect 可带 wait_seconds 等待并查询云端，完成后发布本地结果。不要用 Bash 循环读取收据代替查询，也不要重新 start。'
const BATCH_NOTE = '各集收据是上次查询的快照，不会自行刷新。按各集 resume_status 继续调用 audio_transcribe，inspect 可带 wait_seconds；把同一 inputs 原样再次 start 会沿用已有收据，不会重复计费。不要用 Bash 循环读取收据，也不要删除收据。'
/** Replaces the pending note when a user message ended the wait early. */
const USER_MESSAGE_RELEASED_NOTE = '用户发来了新消息，本次等待已提前结束；转写仍在云端进行，原收据有效。先回复用户，之后按 resume_status 调用 inspect 查询；不要重新 start。'
const UNACCEPTED_NOTE = '云端没有这条任务的记录，原收据和 ID 仍有效。按 resume_status 调用 status，用原 ID 补传同一音轨，可能计费；不要删除收据或重新 start。'

/**
 * Create the waiting allowance shared by every upload of one public call.
 * @param pacing - Configured allowance; a call without pacing gets none.
 * @returns A fresh budget that only retry delays consume.
 */
function uploadRetryBudget(pacing?: AudioUploadPacing): UploadRetryBudget {
  return { remainingMs: pacing?.retryBudgetMs ?? 0 }
}

function insideReference(root: string, path: string): boolean {
  const distance = relative(root, path)
  return distance !== '..' && !distance.startsWith('..' + sep) && !isAbsolute(distance)
}

async function checkUploadSource(receipt: Receipt, file: string, sha256: string, signal?: AbortSignal): Promise<void> {
  const root = process.env.MUSE_REFERENCE_MEDIA_EGRESS_ROOT?.trim()
  const held = process.env.MUSE_HELD_MEDIA_SHA256?.trim().toLowerCase()
  if (!root && !held) return
  const blocked = new Error('Cloud transcription blocked by local media policy; check source and staged audio')
  if (root) {
    if (!isAbsolute(root)) throw blocked
    const canonicalRoot = await realpath(root).catch(() => { throw blocked })
    for (const path of [receipt.source, file]) {
      if (!isAbsolute(path) || insideReference(root, path)
        || insideReference(canonicalRoot, await realpath(path).catch(() => { throw blocked }))) throw blocked
    }
  }
  if (held) {
    const hashes = held.split(/[\s,]+/)
    if (hashes.some(hash => !/^[a-f0-9]{64}$/.test(hash)) || !receipt.sourceSha256
      || hashes.includes(receipt.sourceSha256.toLowerCase()) || hashes.includes(sha256.toLowerCase())) throw blocked
  }
  if (await digest(file, signal) !== sha256) throw blocked
}

/**
 * Upload staged audio under its persisted ID, waiting out `upload_busy` and `request_rate` refusals within the call's budget.
 * The gateway refuses both before it records the ID, and every retry sends the same file, ID, digest, language, purpose and service.
 * @param account - Current Host account operations.
 * @param file - Staged audio named by the receipt.
 * @param id - Persisted idempotency ID.
 * @param receipt - Source identity shared by every part and retry.
 * @param sha256 - Digest of the staged audio.
 * @param language - Provider recognition language from the receipt.
 * @param purpose - Receipt purpose; undefined keeps legacy routing.
 * @param service - Service the receipt asked for; undefined leaves the choice to the purpose's route.
 * @param budget - Waiting allowance shared by the call; each retry subtracts its delay.
 * @param signal - Cancellation of the upload and of the wait, rejected with the caller's reason.
 * @returns The gateway job for the persisted ID; any other refusal, a missing or
 * non-integer delay, or a delay above the remaining budget rejects unchanged.
 */
async function submitStaged(account: AudioAccount, receipt: Receipt, file: string, id: string, sha256: string, language: 'zh' | 'auto',
  purpose: MuseAsrPurpose | undefined, service: MuseAsrServiceVersion | undefined, budget: UploadRetryBudget,
  signal?: AbortSignal): Promise<MuseAsrJob> {
  while (true) {
    await checkUploadSource(receipt, file, sha256, signal)
    try { return await account.submitAudio(file, id, sha256, language, purpose, signal, service) }
    catch (error) {
      const seconds = error instanceof MuseAsrError && (error.code === 'upload_busy' || error.code === 'request_rate') ? error.retryAfterSeconds : undefined
      if (seconds === undefined || !Number.isSafeInteger(seconds) || seconds < 1 || seconds * 1000 > budget.remainingMs) throw error
      budget.remainingMs -= seconds * 1000
      try { await delay(seconds * 1000, undefined, { signal }) }
      catch (waitError) { signal?.throwIfAborted(); throw waitError }
    }
  }
}

/**
 * Probe the duration reported by the configured local media executable.
 * @param source - Local media to inspect without changing it.
 * @param config - Executable path and command deadline.
 * @param signal - Cancellation of the owned subprocess.
 * @returns Finite positive duration in seconds, or rejects invalid media.
 */
export async function probeMediaDuration(source: string, config: AudioRunnerConfig, signal?: AbortSignal): Promise<number> {
  const seconds = Number((await command(config.ffprobePath, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', source], config.commandTimeoutMs, signal)).trim())
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('Invalid media duration')
  return seconds
}

/** Sample rate of every speech track staged for cloud transcription. */
export const SPEECH_SAMPLE_RATE = 16_000

/**
 * Decode one local media file's speech track to raw 16 kHz mono signed 16-bit little-endian PCM,
 * the same decoding a receipt stages, so packed tracks and single inputs hear identical samples.
 * @param source - Local media to read without changing it.
 * @param target - Raw PCM destination; an existing file is replaced.
 * @param config - Executable path and command deadline.
 * @param signal - Cancellation of the owned subprocess.
 * @returns When FFmpeg has exited successfully.
 */
export async function extractSpeechPcm(source: string, target: string, config: AudioRunnerConfig, signal?: AbortSignal): Promise<void> {
  await command(config.ffmpegPath, ['-nostdin', '-y', '-hide_banner', '-loglevel', 'error', '-i', source, '-vn', '-ac', '1',
    '-ar', String(SPEECH_SAMPLE_RATE), '-c:a', 'pcm_s16le', '-f', 's16le', target], config.commandTimeoutMs, signal)
}

/**
 * Build the 44-byte RIFF header of a 16 kHz mono 16-bit PCM WAV.
 * @param dataBytes - Length of the PCM payload that follows the header.
 * @returns Header bytes.
 */
export function speechWavHeader(dataBytes: number): Buffer {
  if (!Number.isSafeInteger(dataBytes) || dataBytes < 0 || dataBytes % 2 !== 0 || dataBytes > 0xffff_ffff - 36) {
    throw new Error('Invalid speech PCM length')
  }
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii'); header.writeUInt32LE(36 + dataBytes, 4); header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii'); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22)
  header.writeUInt32LE(SPEECH_SAMPLE_RATE, 24); header.writeUInt32LE(SPEECH_SAMPLE_RATE * 2, 28); header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34); header.write('data', 36, 'ascii'); header.writeUInt32LE(dataBytes, 40)
  return header
}

/**
 * Read the timed segments a completed receipt published.
 * @param file - `output_json` of a complete result.
 * @param signal - Cancellation of the read.
 * @returns Segments in time order, with optional speaker labels and words.
 * @throws {Error} When the file is not a nonempty array of timed text segments.
 */
export async function readPublishedSegments(file: string, signal?: AbortSignal): Promise<MuseAsrSegment[]> {
  const rows: unknown = JSON.parse(await readFile(file, { encoding: 'utf8', signal }))
  const span = (value: unknown): value is { start: number; end: number; text: string } => typeof value === 'object' && value !== null
    && 'start' in value && 'end' in value && 'text' in value && typeof value.start === 'number' && typeof value.end === 'number'
    && Number.isFinite(value.start) && Number.isFinite(value.end) && value.end >= value.start && typeof value.text === 'string'
  if (!Array.isArray(rows) || rows.length === 0 || !rows.every((row: unknown) => span(row)
    && (!('speaker_id' in row) || row.speaker_id === undefined || typeof row.speaker_id === 'string')
    && (!('words' in row) || row.words === undefined || (Array.isArray(row.words) && row.words.every(span))))) {
    throw new Error(`Published transcription JSON is not a list of timed segments: ${file}`)
  }
  return rows as MuseAsrSegment[]
}

interface AudioPart extends MuseAsrMetadata, MuseAsrTimeline {
  readonly id: string
  readonly mp3: string
  readonly sha256: string
  readonly offset: number
  readonly retentionExpired?: boolean
  readonly duration: number
  /** Hash-checked staged duration retained for legacy result reconstruction after audio cleanup. */
  readonly verifiedDurationSeconds?: number
  readonly purpose?: MuseAsrPurpose
  /** What this part cost in the gateway's newest answer. */
  readonly cost?: MuseAsrCost
}

/** The release a source goes ahead under, from the Host's transcription releases; undefined leaves the receipt unstamped. */
export type ReleaseOf = (source: string) => string | undefined

interface Receipt extends MuseAsrMetadata, MuseAsrTimeline {
  readonly id: string
  readonly source: string
  readonly sourceSha256?: string
  readonly parts?: readonly AudioPart[]
  readonly accountUsername: string
  /** The transcription release this new task went ahead under (`owner` for the person's own turn); absent where none was checked. */
  readonly release?: string
  readonly stem: string
  readonly version: number
  readonly language: 'zh' | 'auto'
  readonly purpose?: MuseAsrPurpose
  /** The service the person asked for at start; every upload of the receipt, part or retry names it again. */
  readonly service?: MuseAsrServiceVersion
  /** What an unsplit receipt cost in the gateway's newest answer; a split receipt keeps it in each part. */
  readonly cost?: MuseAsrCost
  readonly sha256: string
  readonly mp3: string
  readonly status: MuseAsrJob['status'] | 'prepared'
  /** Audio seconds submitted; the sum of `parts` durations when split. */
  readonly audio_seconds?: number
  /** Submitted parts; 1 when not split. */
  readonly segment_count?: number
}

async function command(executable: string, args: readonly string[], timeoutMs: number, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted()
  return await new Promise((resolveCommand, reject) => {
    const child = spawn(executable, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    let stderrBytes = 0
    let exceededOutput = false
    let timedOut = false
    let processError = false
    const abort = (): void => { child.kill('SIGKILL') }
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    const timer = setTimeout(() => { timedOut = true; child.kill() }, timeoutMs)
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString()
      if (output.length > 65_536) { exceededOutput = true; child.kill() }
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.length
      if (stderrBytes > 65_536) { exceededOutput = true; child.kill() }
    })
    child.once('error', () => { processError = true })
    child.once('close', (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (signal?.aborted) {
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Preserve arbitrary AbortSignal reasons.
        reject(signal.reason)
      }
      else if (processError) reject(new Error('Bundled FFmpeg or FFprobe is unavailable'))
      else if (code === 0 && !exceededOutput && !timedOut) resolveCommand(output)
      else reject(new Error('Media extraction or probe failed'))
    })
  })
}

async function digest(file: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted()
  const hash = createHash('sha256')
  try { await pipeline(createReadStream(file), hash, { signal }) }
  catch (error) { signal?.throwIfAborted(); throw error }
  signal?.throwIfAborted()
  return hash.digest('hex')
}

function timestamp(seconds: number): string {
  const ms = Math.round(seconds * 1000)
  const hours = Math.floor(ms / 3_600_000).toString().padStart(2, '0')
  const minutes = Math.floor(ms % 3_600_000 / 60_000).toString().padStart(2, '0')
  const remainder = Math.floor(ms % 60_000 / 1000).toString().padStart(2, '0')
  return `${hours}:${minutes}:${remainder}.${(ms % 1000).toString().padStart(3, '0')}`
}

function overlappingStart(file: string): Error {
  return new Error('Another transcription has started. Inspect the receipt before retrying: ' + file.replaceAll('\\', '/'))
}

async function createReceipt(file: string, receipt: Receipt, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  const handle = await open(file, 'wx', 0o600).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') throw overlappingStart(file)
    throw error
  })
  let written = false
  try {
    await handle.writeFile(JSON.stringify(receipt, null, 2) + '\n')
    written = true
  } finally {
    await handle.close()
    if (!written) await rm(file, { force: true })
  }
}

async function save(file: string, receipt: Receipt, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  const staged = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(staged, `${JSON.stringify(receipt, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
    signal?.throwIfAborted()
    await rename(staged, file)
  }
  finally { await rm(staged, { force: true }) }
}

async function readReceipt(file: string): Promise<Receipt> {
  const value: unknown = JSON.parse(await readFile(file, 'utf8'))
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Invalid transcription receipt')
  const row = value as Record<string, unknown>
  if (typeof row.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(row.id)
    || typeof row.source !== 'string' || typeof row.accountUsername !== 'string' || !row.accountUsername
    || typeof row.stem !== 'string' || !/^[\w.-]+$/.test(row.stem)
    || typeof row.version !== 'number' || !Number.isSafeInteger(row.version) || row.version < 1
    || !['zh', 'auto'].includes(String(row.language)) || typeof row.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(row.sha256)
    || typeof row.mp3 !== 'string' || !['prepared', 'preparing', 'processing', 'submitting', 'uncertain', 'complete', 'silent', 'failed'].includes(String(row.status))) throw new Error('Invalid transcription receipt')
  if (row.sourceSha256 !== undefined && (typeof row.sourceSha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(row.sourceSha256))) throw new Error('Invalid source digest')
  if (row.purpose !== undefined && row.purpose !== 'subtitles' && row.purpose !== 'screenplay') throw new Error('Invalid transcription purpose')
  if (row.service !== undefined && (typeof row.service !== 'string' || !(MUSE_ASR_SERVICES as readonly string[]).includes(row.service))) throw new Error('Invalid transcription service')
  const cost = parseMuseAsrCost(row.cost)
  if (row.release !== undefined && (typeof row.release !== 'string' || !/^[\w-]{1,64}$/u.test(row.release))) throw new Error('Invalid transcription release')
  if (row.audio_seconds !== undefined && (typeof row.audio_seconds !== 'number' || !Number.isFinite(row.audio_seconds) || row.audio_seconds <= 0)) throw new Error('Invalid transcription receipt audio duration')
  if (row.segment_count !== undefined && (typeof row.segment_count !== 'number' || !Number.isSafeInteger(row.segment_count) || row.segment_count < 1)) throw new Error('Invalid transcription receipt part count')
  if (row.parts !== undefined && (!Array.isArray(row.parts) || row.parts.length === 0 || row.parts.some((part: unknown) => {
    if (typeof part !== 'object' || part === null) return true
    const item = part as Record<string, unknown>
    parseMuseAsrMetadata(item)
    parseMuseAsrCost(item.cost)
    return typeof item.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(item.id)
      || typeof item.mp3 !== 'string' || typeof item.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(item.sha256)
      || typeof item.offset !== 'number' || !Number.isFinite(item.offset) || item.offset < 0
      || typeof item.duration !== 'number' || !Number.isFinite(item.duration) || item.duration <= 0
      || (item.verifiedDurationSeconds !== undefined && (typeof item.verifiedDurationSeconds !== 'number'
        || !Number.isFinite(item.verifiedDurationSeconds) || item.verifiedDurationSeconds < item.duration))
  }))) throw new Error('Invalid transcription parts')
  if (Array.isArray(row.parts) && row.parts.some((part: Record<string, unknown>) => part.purpose !== row.purpose)) throw new Error('Transcription part purpose does not match its receipt')
  if (Array.isArray(row.parts)) {
    const parts = row.parts as AudioPart[]
    const duration = parts.reduce((total, part) => total + part.duration, 0)
    if (parts.some(part => part.verifiedDurationSeconds !== undefined
      && (!Number.isFinite(duration) || part.verifiedDurationSeconds > duration + 0.25))) throw new Error('Invalid verified audio duration')
  }
  return { id: row.id, source: row.source, ...(row.sourceSha256 === undefined ? {} : { sourceSha256: row.sourceSha256 }),
    ...(row.parts === undefined ? {} : { parts: row.parts as AudioPart[] }),
    accountUsername: row.accountUsername, ...(row.release === undefined ? {} : { release: row.release }),
    stem: row.stem, version: row.version,
    language: row.language as 'zh' | 'auto', ...purposeField(row.purpose),
    ...(row.service === undefined ? {} : { service: row.service as MuseAsrServiceVersion }), ...(cost === undefined ? {} : { cost }),
    sha256: row.sha256, mp3: row.mp3,
    status: row.status as Receipt['status'], ...parseMuseAsrMetadata(row), ...parseMuseAsrTimeline(row),
    ...(row.audio_seconds === undefined ? {} : { audio_seconds: row.audio_seconds }),
    ...(row.segment_count === undefined ? {} : { segment_count: row.segment_count }) }
}

function metadataFields(value: MuseAsrMetadata): MuseAsrMetadata {
  return {
    ...(value.service_version === undefined ? {} : { service_version: value.service_version }),
    ...(value.queued === undefined ? {} : { queued: value.queued }),
    ...(value.error_code === undefined ? {} : { error_code: value.error_code }),
    ...(value.provider_diagnostic === undefined ? {} : { provider_diagnostic: value.provider_diagnostic }),
    ...(value.recovery === undefined ? {} : { recovery: value.recovery }),
  }
}

function updatedReceipt(receipt: Receipt, job: MuseAsrJob): Receipt {
  const {
    queued: _queued, error_code: _error, provider_diagnostic: _diagnostic, recovery: _recovery,
    cost: _cost, finished_at: _finished, ...prior
  } = receipt
  return { ...prior, status: job.status, ...metadataFields(job), ...jobCost(job) }
}

/** The cost, submitter and times a gateway answer carries, in the form receipts and parts store them. */
function jobCost(job: MuseAsrJob): { cost?: MuseAsrCost } & MuseAsrTimeline {
  return { ...(job.cost === undefined ? {} : { cost: job.cost }), ...timelineFields([job]) }
}

/** The submitter of these jobs, their earliest submission and, once every one has ended, their latest end. */
function timelineFields(rows: readonly MuseAsrTimeline[]): MuseAsrTimeline {
  const submitted = rows.flatMap(row => row.submitted_at ?? []).sort()[0]
  const ends = rows.flatMap(row => row.finished_at ?? []).sort()
  const finished = ends.length === rows.length ? ends.at(-1) : undefined
  const by = rows.find(row => row.submitted_by !== undefined)?.submitted_by
  return { ...(submitted === undefined ? {} : { submitted_at: submitted }), ...(finished === undefined ? {} : { finished_at: finished }),
    ...(by === undefined ? {} : { submitted_by: by }) }
}

/**
 * Add up the costs of one receipt's jobs.
 * @param costs - One entry per job, in part order; an unsplit receipt has one.
 * @returns The total, or undefined when any job has no cost: a gateway before the cost fields, or a ledger that charges
 * nothing, gives none, and a part not yet submitted has none.
 */
function totalCost(costs: readonly (MuseAsrCost | undefined)[]): AudioCost | undefined {
  const known: MuseAsrCost[] = []
  for (const cost of costs) {
    if (cost === undefined) return undefined
    known.push(cost)
  }
  if (known.length === 0) return undefined
  const fen = known.reduce((total, cost) => total + cost.fen, 0)
  const states = new Set(known.map(cost => cost.state))
  const rates = new Set(known.map(cost => cost.yuan_per_hour))
  const [only] = states
  const state = states.has('quoted') ? 'quoted' : states.size === 1 && only !== undefined ? only : 'partly_charged'
  const [rate] = rates
  return { fen, yuan: (fen / 100).toFixed(2), state, ...(rates.size === 1 && rate !== undefined ? { yuan_per_hour: rate } : {}) }
}

/** The `cost` field of a result for these jobs' costs, or nothing. */
function costField(costs: readonly (MuseAsrCost | undefined)[]): { cost?: AudioCost } {
  const cost = totalCost(costs)
  return cost === undefined ? {} : { cost }
}

/** The cost and timeline fields of a result, for its jobs or the rows a receipt stored. */
function jobFacts(rows: readonly (MuseAsrTimeline & { readonly cost?: MuseAsrCost })[]): { cost?: AudioCost } & MuseAsrTimeline {
  return { ...costField(rows.map(row => row.cost)), ...timelineFields(rows) }
}

/** What a receipt stored: one row per part when split, else the receipt itself. */
function receiptFacts(receipt: Receipt): { cost?: AudioCost } & MuseAsrTimeline {
  return jobFacts(receipt.parts ?? [receipt])
}

/**
 * Read media paths from receipts that can still produce a raw result in this project.
 * @param project - Absolute project folder containing the tool's receipt directory.
 * @returns Original media paths for admitted or recoverable work with staged audio.
 */
export async function pendingTranscriptionSources(project: string): Promise<string[]> {
  const jobs = join(project, 'transcript', 'jobs')
  const files = await readdir(jobs, { withFileTypes: true }).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []
    throw error
  })
  const sources = new Set<string>()
  for (const file of files) {
    if (!file.isFile() || !/^[\w.-]+-v\d+\.json$/.test(file.name)) continue
    const receipt = await readReceipt(join(jobs, file.name))
    if (receipt.status === 'silent' || (receipt.status === 'failed' && !canResumeUpload(receipt))) continue
    const staged = receipt.parts?.map(part => part.mp3) ?? [receipt.mp3]
    for (const path of staged) {
      // The release checker resolves the project directory even when start used an alias for it.
      const exists = await lstat(join(jobs, basename(path))).then(file => file.isFile(), (error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
        throw error
      })
      if (exists) { sources.add(receipt.source); break }
    }
  }
  return [...sources]
}

/** Audio seconds and part count recorded when the receipt was created; absent on older receipts. */
function durationFields(receipt: Receipt): Pick<AudioRunResult, 'audio_seconds' | 'segment_count'> {
  return {
    ...(receipt.audio_seconds === undefined ? {} : { audio_seconds: receipt.audio_seconds }),
    ...(receipt.segment_count === undefined ? {} : { segment_count: receipt.segment_count }),
  }
}

/** Outstanding count for the account behind live gateway responses; receipts read back later cannot prove it. */
function accountFields(jobs: readonly MuseAsrJob[]): Pick<AudioRunResult, 'account_inflight'> {
  const value = jobs.find(job => job.account_inflight !== undefined)?.account_inflight
  return value === undefined ? {} : { account_inflight: value }
}

function assertJobService(job: MuseAsrJob, previous: MuseAsrMetadata): void {
  if (previous.service_version !== undefined && job.service_version !== undefined && previous.service_version !== job.service_version) {
    throw new Error('Cloud transcription service does not match its receipt')
  }
}

function canResumeUpload(job: MuseAsrMetadata): boolean {
  return job.recovery === undefined ? job.error_code === undefined : job.recovery.next_action === 'resume_upload'
}

function combinedStatus(jobs: readonly MuseAsrJob[]): MuseAsrJob['status'] {
  return jobs.some(job => ['uncertain', 'submitting'].includes(job.status)) ? 'uncertain'
    : jobs.some(job => ['processing', 'preparing'].includes(job.status)) ? 'processing'
      : jobs.some(job => job.status === 'failed') ? 'failed'
        : jobs.every(job => job.status === 'silent') ? 'silent' : 'complete'
}

function combinedMetadata(jobs: readonly MuseAsrJob[]): MuseAsrMetadata & { diagnostic_job_id?: string } {
  const inspect = jobs.filter(job => job.recovery?.next_action === 'inspect_receipt')
  const pending = jobs.filter(job => ['uncertain', 'submitting', 'failed', 'processing', 'preparing'].includes(job.status))
  return [...inspect, ...pending, ...jobs].slice(0, 1).reduce<MuseAsrMetadata & { diagnostic_job_id?: string }>((_prior, job) => {
    const metadata = metadataFields(job)
    return { ...metadata, ...(Object.keys(metadata).length === 0 ? {} : { diagnostic_job_id: job.id }) }
  }, {})
}

function purposeField(purpose: MuseAsrPurpose | undefined): { purpose?: MuseAsrPurpose } {
  return purpose === undefined ? {} : { purpose }
}

function assertJobPurpose(job: MuseAsrJob, purpose: MuseAsrPurpose | undefined): void {
  if (job.purpose !== undefined && job.purpose !== purpose) throw new Error('Cloud transcription purpose does not match its receipt')
}

function resolvePurpose(purpose: MuseAsrPurpose | undefined): MuseAsrPurpose {
  return purpose ?? 'subtitles'
}

function rejectedResult(project: string, file: string, receipt: Receipt, error: MuseAsrError): AudioRunResult {
  const timedOut = error.code === 'upload-timeout' || error.code === 'query-timeout'
  const resumable = timedOut || error.code === 'server_draining' || error.code === 'queue_full' || error.code === 'upload_busy' || error.code === 'request_rate'
    || error.code === 'provider_rate'
    || error.code === 'server-unavailable' || error.code === 'response-invalid'
  return {
    status: timedOut || error.code === 'server-unavailable' || error.code === 'response-invalid' ? 'uncertain'
      : receipt.status === 'prepared' ? 'preparing' : receipt.status,
    receipt: file, job_id: receipt.id, ...purposeField(receipt.purpose), ...metadataFields(receipt), ...receiptFacts(receipt),
    error_code: error.code,
    ...(error.retryAfterSeconds === undefined ? {} : { retry_after_seconds: error.retryAfterSeconds }),
    ...(error.quota === undefined ? {} : { quota: error.quota }),
    ...(resumable && receipt.recovery?.next_action !== 'inspect_receipt'
      ? { resume_status: { method: timedOut ? 'inspect' : 'status', project, receipt: file } as const } : {}),
  }
}

/**
 * Describe a read-only query of a task the gateway never accepted, without writing or uploading anything.
 * @param project - Resolved project root.
 * @param file - Resolved receipt path.
 * @param receipt - Unchanged receipt whose staged audio still exists.
 * @param partId - Original part ID the gateway does not know, for a split receipt.
 * @returns A `preparing` result that names `status` under the same receipt as the next call.
 */
function unacceptedResult(project: string, file: string, receipt: Receipt, partId?: string): AudioRunResult {
  return { status: 'preparing', receipt: file, job_id: receipt.id, ...(partId === undefined ? {} : { diagnostic_job_id: partId }),
    ...purposeField(receipt.purpose), error_code: 'job-not-found', resume_status: { method: 'status', project, receipt: file },
    polling_note: UNACCEPTED_NOTE }
}

function storedResult(file: string, receipt: Receipt): AudioRunResult {
  return { status: receipt.status === 'prepared' ? 'uncertain' : receipt.status, receipt: file, job_id: receipt.id,
    ...purposeField(receipt.purpose), ...metadataFields(receipt), ...durationFields(receipt), ...receiptFacts(receipt),
    remote_status_unknown: true }
}

function portableResult(result: AudioRunResult): AudioRunResult {
  const pending = ['preparing', 'processing', 'submitting', 'uncertain'].includes(result.status)
  const lifetimeQuota = result.provider_diagnostic?.quota_type?.endsWith('_lifetime') === true
  if (pending && lifetimeQuota && result.recovery?.capability !== 'no_query') {
    result = { ...result,
      resume_status: { method: 'inspect', project: dirname(dirname(dirname(result.receipt))), receipt: result.receipt },
      polling_note: '原供应商应用的试用额度已用完，需要管理员在原应用恢复对应语音资源额度。恢复后沿此原收据 inspect 查询；不要重新 start、换应用或把额度耗尽当作普通排队。' }
  } else if (pending && result.error_code === undefined && result.recovery?.next_action !== 'inspect_receipt') {
    result = { ...result, resume_status: { method: result.recovery?.next_action === 'resume_upload' ? 'status' : 'inspect', project: dirname(dirname(dirname(result.receipt))), receipt: result.receipt },
      polling_note: PENDING_NOTE }
  }
  if (pending && result.recovery?.retry_after !== undefined) {
    result = { ...result, retry_after_seconds: result.recovery.retry_after }
  }
  const path = (value: string): string => value.replaceAll('\\', '/')
  return { ...result, receipt: path(result.receipt),
    ...(result.output_txt === undefined ? {} : { output_txt: path(result.output_txt) }),
    ...(result.output_json === undefined ? {} : { output_json: path(result.output_json) }),
    ...(result.output_srt === undefined ? {} : { output_srt: path(result.output_srt) }),
    ...(result.resume_status === undefined ? {} : { resume_status: {
      ...result.resume_status, project: path(result.resume_status.project), receipt: path(result.resume_status.receipt),
    } }),
  }
}

function paths(project: string, receipt: Receipt): { txt: string; json: string; srt: string } {
  const stem = `${receipt.stem}-v${receipt.version}`
  return { txt: join(project, 'transcript', 'raw', stem + '.txt'), json: join(project, 'transcript', 'raw', stem + '.json'), srt: join(project, 'transcript', 'raw', stem + '.srt') }
}

async function withSpeakerSummary(result: AudioRunResult, signal?: AbortSignal): Promise<AudioRunResult> {
  if (result.status !== 'complete' || result.output_json === undefined) return result
  const rows: unknown = JSON.parse(await readFile(result.output_json, { encoding: 'utf8', signal }))
  signal?.throwIfAborted()
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('Published transcription JSON must contain speech segments')
  const segments: readonly unknown[] = rows
  const groups = new Set<string>()
  let labelled = 0
  for (const row of segments) {
    if (typeof row !== 'object' || row === null || !('text' in row) || typeof row.text !== 'string') {
      throw new Error('Published transcription JSON contains an invalid speech segment')
    }
    if (!('speaker_id' in row) || row.speaker_id === undefined) continue
    if (typeof row.speaker_id !== 'string' || !row.speaker_id.trim()) throw new Error('Published transcription JSON contains an invalid speaker label')
    labelled++
    groups.add(row.speaker_id)
  }
  return { ...result, speaker_summary: {
    status: labelled === 0 ? 'not_provided' : labelled === rows.length ? 'available' : 'partial',
    total_segments: rows.length, labelled_segments: labelled, unlabelled_segments: rows.length - labelled,
    observed_groups: groups.size,
    note: (labelled === 0 ? '本结果未提供说话人分组；原句与时间码见 output_json。' : '说话人分组见 output_json，TXT/SRT 不含分组。')
      + '按时间码结合画面核对角色；分组数不代表人数，缺失或单组不代表只有一人，也不构成音色试听或跨集身份确认。',
  } }
}

async function publish(
  project: string, receipt: Receipt, segments: NonNullable<MuseAsrJob['segments']>, signal?: AbortSignal,
): Promise<{ txt: string; json: string; srt: string }> {
  signal?.throwIfAborted()
  const target = paths(project, receipt)
  await mkdir(dirname(target.txt), { recursive: true, mode: 0o700 })
  signal?.throwIfAborted()
  if (process.platform !== 'win32') await chmod(dirname(target.txt), 0o700)
  const text = segments.map(row => `[${timestamp(row.start)} --> ${timestamp(row.end)}] ${row.text}\n`).join('')
  const srt = segments.map((row, index) => `${index + 1}\n${timestamp(row.start).replace('.', ',')} --> ${timestamp(row.end).replace('.', ',')}\n${row.text}\n`).join('\n')
  for (const [file, content] of [[target.txt, text], [target.json, JSON.stringify(segments, null, 2) + '\n'], [target.srt, srt]] as const) {
    signal?.throwIfAborted()
    const temporary = `${file}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, content, { flag: 'wx', mode: 0o600 })
      signal?.throwIfAborted()
      try { await link(temporary, file) }
      catch (error) {
        signal?.throwIfAborted()
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || await readFile(file, 'utf8') !== content) throw error
      }
    } finally { await rm(temporary, { force: true }) }
  }
  return target
}

/**
 * Create a local receipt before any account-scoped billable submit.
 * @param projectPath - Authorized project root.
 * @param inputPath - Local media to read without changing it; a relative path is resolved against the project root.
 * @param language - Provider recognition language.
 * @param account - Current Host account operations.
 * @param config - Local media limits and executable paths.
 * @param media - Optional deterministic media adapter for tests.
 * @param purpose - Transcription use, resolved to subtitles for a new task when omitted.
 * @param signal - Cancellation; stops new work and rejects only after staging or upload has settled.
 * @param pacing - Waiting allowance for `upload_busy` and `request_rate` refusals; omitted pacing returns them at once.
 * @param release - The release each new receipt records, from the Host's transcription releases; omitted, receipts carry none.
 * @param service - Recognition service the new receipt asks for instead of the purpose's route; recorded in the receipt, so a
 *   retry or resumed upload asks for it again. A receipt already running on another known service is not reused.
 * @returns Durable job receipt and current gateway status.
 */
export async function startAudioTranscription(projectPath: string, inputPath: string, language: 'zh' | 'auto', account: AudioAccount, config: AudioRunnerConfig, media?: AudioMediaOperations, purpose?: MuseAsrPurpose, signal?: AbortSignal, pacing?: AudioUploadPacing, release?: ReleaseOf, service?: MuseAsrServiceVersion): Promise<AudioRunResult> {
  const { result } = await startReceipt(
    projectPath, inputPath, language, account, config, media, purpose, signal, uploadRetryBudget(pacing), false, release, service)
  signal?.throwIfAborted()
  return portableResult(result)
}

/**
 * Start several local media files in list order, one receipt per file, sharing one upload waiting budget.
 * Unlike a single start, a same-purpose complete, silent or failed receipt is returned instead of a new billable version,
 * and a `prepared` receipt is completed through the query-first `status` routine under its original ID.
 * @param projectPath - Authorized project root.
 * @param inputPaths - Distinct local media files; each relative path is resolved against the project root.
 * @param language - Provider recognition language for new tasks.
 * @param account - Current Host account operations.
 * @param config - Local media limits and executable paths.
 * @param media - Optional deterministic media adapter for tests.
 * @param purpose - Transcription use, resolved to subtitles for a new task when omitted.
 * @param signal - Cancellation; rejects with its reason and returns no partial result.
 * @param pacing - Waiting allowance shared by every upload of the batch; omitted pacing returns refusals at once.
 * @param release - The release each new receipt records, by resolved source; omitted, receipts carry none.
 * @param service - Recognition service every new receipt asks for instead of the purpose's route; an earlier receipt of a source
 *   that ran on another known service is not reused, so the source is transcribed again (charged).
 * @returns Items in input order up to the first input whose own submission was refused
 * or that failed locally, the inputs not started, and one polling note;
 * a duplicate or non-file input rejects before any work.
 */
export async function startAudioTranscriptionBatch(projectPath: string, inputPaths: readonly string[], language: 'zh' | 'auto', account: AudioAccount, config: AudioRunnerConfig, media?: AudioMediaOperations, purpose?: MuseAsrPurpose, signal?: AbortSignal, pacing?: AudioUploadPacing, release?: ReleaseOf, service?: MuseAsrServiceVersion): Promise<AudioBatchResult> {
  signal?.throwIfAborted()
  const project = resolve(projectPath)
  const sources = inputPaths.map(input => resolve(project, input))
  if (new Set(sources).size !== sources.length) throw new Error('Batch transcription lists the same input more than once')
  for (const [index, source] of sources.entries()) {
    const regular = await stat(source).then(entry => entry.isFile(), () => false)
    signal?.throwIfAborted()
    if (!regular) throw new Error(`Transcription input is not a file: ${inputPaths[index]} (resolved to ${source})`)
  }
  const budget = uploadRetryBudget(pacing)
  const items: AudioBatchItem[] = []
  let notStarted: string[] = [], pendingNote = false
  for (const [index, input] of inputPaths.entries()) {
    let outcome: ReceiptOutcome
    try { outcome = await startReceipt(project, input, language, account, config, media, purpose, signal, budget, true, release, service) }
    catch (error) {
      signal?.throwIfAborted()
      items.push({ input, error: error instanceof Error ? error.message : String(error) })
      notStarted = inputPaths.slice(index + 1)
      break
    }
    signal?.throwIfAborted()
    const { polling_note: note, ...result } = portableResult(outcome.result)
    pendingNote ||= note === PENDING_NOTE
    items.push({ input, ...result, ...(note === undefined || note === PENDING_NOTE ? {} : { polling_note: note }) })
    if (outcome.refused) {
      notStarted = inputPaths.slice(index + 1)
      break
    }
  }
  return { items, ...(notStarted.length === 0 ? {} : { not_started: notStarted }),
    ...(pendingNote || notStarted.length > 0 ? { polling_note: BATCH_NOTE } : {}) }
}

async function startReceipt(projectPath: string, inputPath: string, language: 'zh' | 'auto', account: AudioAccount, config: AudioRunnerConfig,
  media: AudioMediaOperations | undefined, purpose: MuseAsrPurpose | undefined,
  signal: AbortSignal | undefined, budget: UploadRetryBudget, batch: boolean, release?: ReleaseOf,
  service?: MuseAsrServiceVersion): Promise<ReceiptOutcome> {
  signal?.throwIfAborted()
  const resolvedPurpose = resolvePurpose(purpose)
  const project = resolve(projectPath), source = resolve(project, inputPath)
  const probe: AudioMediaOperations['probe'] = media
    ? (file, probeSignal) => media.probe(file, probeSignal)
    : (file, probeSignal) => probeMediaDuration(file, config, probeSignal)
  const identity = await account.status({})
  signal?.throwIfAborted()
  if (identity.state !== 'signed-in') throw new Error('Sign in to Muse Account before cloud transcription')
  if (!(await stat(source)).isFile()) throw new Error('Transcription input is not a file')
  const transcript = join(project, 'transcript'), jobs = join(transcript, 'jobs')
  await mkdir(jobs, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') {
    await chmod(transcript, 0o700)
    await chmod(jobs, 0o700)
  }
  let sourceDigest: Promise<string> | undefined
  const currentSourceDigest = () => sourceDigest ??= digest(source, signal)
  const assertReceiptLanguage = (file: string, receipt: Receipt) => {
    if (receipt.language !== language) {
      throw new Error('The recognition language changed. Check the original transcription receipt ' + file.replaceAll('\\', '/'))
    }
  }
  // A receipt that ran on another service than the one asked for is a different task; one whose service is not known yet may be this one.
  const sameService = (prior: Receipt): boolean => {
    const ran = prior.service ?? prior.service_version
    return service === undefined || ran === undefined || ran === service
  }
  const receiptNames = new Set(await readdir(jobs))
  let finished: { file: string; receipt: Receipt } | undefined
  let unproven: string | undefined
  for (const name of receiptNames) {
    if (!name.endsWith('.json')) continue
    const file = join(jobs, name)
    const prior = await readReceipt(file)
    signal?.throwIfAborted()
    if (prior.source !== source) continue
    if (prior.sourceSha256 !== undefined && prior.sourceSha256.toLowerCase() !== await currentSourceDigest()) continue
    if (!['complete', 'silent', 'failed'].includes(prior.status) || prior.recovery?.next_action === 'resume_upload') {
      if (prior.accountUsername !== identity.username) throw new Error('Existing transcription receipt belongs to another Muse account')
      if ((prior.purpose ?? 'subtitles') !== resolvedPurpose) {
        // A different service route needs its own receipt and job ID. Require the caller
        // to name that route so an omitted purpose cannot start an unexpected paid job.
        if (purpose === undefined) throw new Error(`Existing transcription receipt has a different purpose; query status with receipt ${file} or specify purpose explicitly`)
        continue
      }
      if (!sameService(prior)) continue
      assertReceiptLanguage(file, prior)
      // A batch finishes a never-confirmed submission the way `status` does: query first, then upload under the original ID.
      if (batch && prior.status === 'prepared') {
        return await settleReceipt(project, file, account, signal, true, budget, probe)
      }
      return { result: storedResult(file, prior), refused: false }
    }
    if (batch && prior.accountUsername === identity.username && (prior.purpose ?? 'subtitles') === resolvedPurpose && sameService(prior)) {
      // A legacy receipt without a source digest cannot prove it transcribed the current bytes.
      if (prior.sourceSha256 === undefined) unproven ??= file
      else if (finished === undefined || prior.version > finished.receipt.version) finished = { file, receipt: prior }
    }
  }
  // A resent batch must not pay again for a source whose same-purpose task already ended.
  if (finished !== undefined) {
    assertReceiptLanguage(finished.file, finished.receipt)
    return { result: storedResult(finished.file, finished.receipt), refused: false }
  }
  // Nor may it pay again, unasked, for a source an older ended task may already cover.
  if (unproven !== undefined) {
    throw new Error(`An ended transcription receipt without a source digest exists for this input (${unproven}); it cannot show whether it `
      + 'transcribed the current file. Read its result with status, or start this input alone to transcribe the current file again (charged).')
  }
  const stem = basename(source).replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_').slice(0, 80) || 'media'
  signal?.throwIfAborted()
  const duration = await probe(source, signal)
  signal?.throwIfAborted()
  if (!Number.isFinite(duration) || duration <= 0 || duration > config.maxDurationSeconds) throw new Error('Media duration exceeds the cloud transcription limit')
  let version = 1
  while (true) {
    signal?.throwIfAborted()
    const prefix = `${stem}-v${version}`
    const existing = await Promise.all([join(jobs, prefix + '.json'), join(project, 'transcript', 'raw', prefix + '.txt'), join(project, 'transcript', 'raw', prefix + '.json')].map(async path => stat(path).then(() => true, () => false)))
    if (existing[0] && !receiptNames.has(prefix + '.json')) throw overlappingStart(join(jobs, prefix + '.json'))
    if (!existing.some(Boolean)) break
    version += 1
  }
  const sourceSha256 = await currentSourceDigest()
  const chunkSeconds = config.chunkSeconds ?? 600
  if (!Number.isSafeInteger(chunkSeconds) || chunkSeconds < 1 || chunkSeconds > 7200) throw new Error('Invalid cloud audio chunk duration')
  if (duration > chunkSeconds) {
    return await startParts(project, source, sourceSha256, duration, chunkSeconds,
      stem, version, language, resolvedPurpose, identity.username, account, config, media, signal, budget, release?.(source), service)
  }
  const id = randomUUID(), mp3 = join(jobs, `.${id}.wav`), receiptPath = join(jobs, `${stem}-v${version}.json`)
  let persisted = false
  try {
    const staged = await open(mp3, 'wx', 0o600)
    await staged.close()
    signal?.throwIfAborted()
    if (media) await media.encode(source, mp3, undefined, signal)
    else await command(config.ffmpegPath, ['-nostdin', '-y', '-hide_banner', '-loglevel', 'error', '-i', source, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'wav', mp3], config.commandTimeoutMs, signal)
    signal?.throwIfAborted()
    if (process.platform !== 'win32') await chmod(mp3, 0o600)
    const size = (await stat(mp3)).size
    if (!size || size > config.maxAudioBytes) throw new Error('Compressed audio exceeds the cloud transcription size limit')
    if (await digest(source, signal) !== sourceSha256) throw new Error('Media changed during audio extraction')
    const stamped = release?.(source)
    const receipt: Receipt = { id, source, sourceSha256, accountUsername: identity.username,
      ...(stamped === undefined ? {} : { release: stamped }), stem, version, language, purpose: resolvedPurpose, ...service === undefined ? {} : { service }, sha256: await digest(mp3, signal), mp3, status: 'prepared', audio_seconds: duration, segment_count: 1 }
    await createReceipt(receiptPath, receipt, signal)
    persisted = true
    signal?.throwIfAborted()
    const job = await submitStaged(account, receipt, mp3, id, receipt.sha256, language, receipt.purpose, receipt.service, budget, signal)
    signal?.throwIfAborted()
    if (job.id !== id) throw new Error('Cloud transcription returned a different task ID')
    assertJobPurpose(job, receipt.purpose)
    assertJobService(job, receipt)
    const next = updatedReceipt(receipt, job)
    await save(receiptPath, next, signal)
    return {
      result: { status: job.status, receipt: receiptPath, job_id: id, ...purposeField(receipt.purpose),
        ...metadataFields(job), ...durationFields(next), ...jobFacts([job]), ...accountFields([job]) },
      refused: false,
    }
  } catch (error) {
    if (!persisted) await rm(mp3, { force: true })
    else if (!signal?.aborted && error instanceof MuseAsrError) {
      return { result: rejectedResult(project, receiptPath, await readReceipt(receiptPath), error), refused: true }
    }
    signal?.throwIfAborted()
    throw error
  }
}

/**
 * Query an existing receipt and publish nonempty TXT/JSON only after complete recognition.
 * @param projectPath - Project containing the receipt and output directory.
 * @param receiptPath - Receipt previously returned by start; a relative path is resolved against the project root.
 * @param account - Current Host account operations.
 * @param signal - Cancellation; stops further queries, recovery uploads, and publication.
 * @param allowResumeUpload - Whether the original job may resume an explicitly recoverable upload; inspect passes false.
 * @param options - Optional bounded read-only polling and verified legacy audio-duration probe.
 * @param pacing - Waiting allowance for a refused recovery upload; only the first query of a `status` call may upload.
 * @returns Current status, original-receipt polling parameters, and completed paths
 * with observed speaker-label coverage; inspect of a task the gateway never accepted
 * returns `job-not-found` with a `status` call under the same receipt.
 */
export async function finishAudioTranscription(
  projectPath: string, receiptPath: string, account: AudioAccount, signal?: AbortSignal,
  allowResumeUpload = true, options?: AudioQueryOptions, pacing?: AudioUploadPacing,
): Promise<AudioRunResult> {
  if (options && (!Number.isFinite(options.waitMs) || options.waitMs < 0 || options.waitMs > 30_000
    || !Number.isFinite(options.pollIntervalMs) || options.pollIntervalMs <= 0)) throw new Error('Invalid transcription polling budget')
  const { result, released } = await settleReceipt(
    projectPath, receiptPath, account, signal, allowResumeUpload, uploadRetryBudget(pacing), options?.probe, options)
  const portable = portableResult(result)
  return released === true && portable.polling_note === PENDING_NOTE ? { ...portable, polling_note: USER_MESSAGE_RELEASED_NOTE } : portable
}

/** One receipt's live state from a batch refresh; a failed query is reported without stopping the rest.
 * `error_code` drops the `undefined` an indexed access of an optional property adds, so the item stays assignable to
 * the tool's schema-derived result under `exactOptionalPropertyTypes`. */
export interface AudioRefreshItem {
  readonly receipt: string
  readonly job_id?: string
  readonly status?: MuseAsrJob['status']
  readonly output_txt?: string
  readonly output_json?: string
  readonly output_srt?: string
  readonly error_code?: NonNullable<AudioRunResult['error_code']>
  readonly error?: string
  /** What the receipt costs, from the gateway's newest answer. */
  readonly cost?: AudioCost
}

/** One input's local length and what each service would charge for it before anything is uploaded. */
export interface AudioQuoteItem {
  /** The input as given. */
  readonly input: string
  /** Length of the media, in seconds. */
  readonly audio_seconds: number
  /** Parts the media is split into for upload; each is charged on its own. */
  readonly segment_count: number
  /** One entry per service that has a list price. */
  readonly by_service: readonly { readonly service_version: MuseAsrServiceVersion; readonly fen: number; readonly yuan: string }[]
}

/** The gateway's services and, for the inputs given, what each service would charge. */
export interface AudioQuoteResult extends MuseAsrServiceListing {
  /** One entry per input, in input order; absent when no input was given. */
  readonly items?: readonly AudioQuoteItem[]
}

/**
 * What one transcription of this length costs at a list price, as the gateway charges it: each part by its own length,
 * in micros rounded up, then in fen rounded up.
 * @param seconds - Length of the media.
 * @param chunkSeconds - Length of the parts the media is split into.
 * @param yuanPerHour - List price per audio hour.
 * @returns Amount in fen, an estimate because the gateway charges the verified length of the staged audio.
 */
export function estimateTranscriptionFen(seconds: number, chunkSeconds: number, yuanPerHour: number): number {
  let fen = 0
  for (let offset = 0; offset < seconds; offset += chunkSeconds) {
    fen += Math.ceil(Math.ceil(Math.min(chunkSeconds, seconds - offset) / 3600 * yuanPerHour * 1_000_000) / 10_000)
  }
  return fen
}

/**
 * Read the gateway's services and, for the given media, estimate what each service would charge, without uploading or
 * charging anything.
 * @param projectPath - Authorized project root.
 * @param inputPaths - Local media files; a relative path is resolved against the project root. May be empty.
 * @param account - Current Host account operations.
 * @param config - Local media limits and executable paths.
 * @param signal - Cancellation.
 * @param media - Optional deterministic media adapter for tests.
 * @returns The listing and one estimate per input in input order.
 * @throws A `server-not-configured` MuseAsrError from a gateway without the services route; an input that is not a file or
 * whose length is not readable or exceeds the cloud transcription limit rejects before any estimate.
 */
export async function quoteAudioTranscriptions(projectPath: string, inputPaths: readonly string[], account: AudioAccount,
  config: AudioRunnerConfig, signal?: AbortSignal, media?: Pick<AudioMediaOperations, 'probe'>): Promise<AudioQuoteResult> {
  const listing = await account.audioServices(signal)
  const project = resolve(projectPath)
  const chunkSeconds = config.chunkSeconds ?? 600
  const items: AudioQuoteItem[] = []
  for (const input of inputPaths) {
    signal?.throwIfAborted()
    const source = resolve(project, input)
    if (!(await stat(source).then(entry => entry.isFile(), () => false))) throw new Error(`Transcription input is not a file: ${input} (resolved to ${source})`)
    const seconds = media ? await media.probe(source, signal) : await probeMediaDuration(source, config, signal)
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > config.maxDurationSeconds) throw new Error('Media duration exceeds the cloud transcription limit')
    items.push({ input, audio_seconds: seconds, segment_count: Math.ceil(seconds / chunkSeconds),
      by_service: listing.services.flatMap(({ service_version, yuan_per_hour }) => {
        if (yuan_per_hour === null) return []
        const fen = estimateTranscriptionFen(seconds, chunkSeconds, yuan_per_hour)
        return [{ service_version, fen, yuan: (fen / 100).toFixed(2) }]
      }) })
  }
  return { ...listing, ...(items.length === 0 ? {} : { items }) }
}

/** Batch refresh result in receipt order. */
export interface AudioRefreshResult {
  /** One entry per receipt, in input order. */
  readonly items: AudioRefreshItem[]
}

/**
 * Query the gateway for many receipts in one call, publishing any completed result.
 * Never submits audio or resumes an upload; a receipt that cannot be queried reports its own error.
 * @param projectPath - Project containing the receipts and outputs.
 * @param receiptPaths - Receipts previously returned by start, relative to the project.
 * @param account - Current Host account operations.
 * @param config - Media binaries, used only to verify a legacy staged duration.
 * @param signal - Cancellation; stops before the next receipt.
 * @returns One entry per receipt in input order.
 */
export async function refreshAudioTranscriptions(projectPath: string, receiptPaths: readonly string[], account: AudioAccount,
  config: AudioRunnerConfig, signal?: AbortSignal): Promise<AudioRefreshResult> {
  if (receiptPaths.length === 0) throw new Error('refresh requires at least one receipt')
  const project = resolve(projectPath)
  const items: AudioRefreshItem[] = []
  for (const receipt of receiptPaths) {
    signal?.throwIfAborted()
    try {
      const result = await finishAudioTranscription(project, receipt, account, signal, false,
        { waitMs: 0, pollIntervalMs: 1, probe: (file, probeSignal) => probeMediaDuration(file, config, probeSignal) })
      items.push({ receipt: result.receipt, job_id: result.job_id, status: result.status,
        ...(result.error_code === undefined ? {} : { error_code: result.error_code }),
        ...(result.cost === undefined ? {} : { cost: result.cost }),
        ...(result.output_txt === undefined ? {} : { output_txt: result.output_txt }),
        ...(result.output_json === undefined ? {} : { output_json: result.output_json }),
        ...(result.output_srt === undefined ? {} : { output_srt: result.output_srt }) })
    } catch (error) {
      signal?.throwIfAborted()
      items.push({ receipt, ...(error instanceof MuseAsrError ? { error_code: error.code } : {}),
        error: error instanceof Error ? error.message : String(error) })
    }
  }
  return { items }
}

async function settleReceipt(
  projectPath: string, receiptPath: string, account: AudioAccount, signal: AbortSignal | undefined, allowResumeUpload: boolean,
  budget: UploadRetryBudget, probe: AudioMediaOperations['probe'] | undefined,
  polling?: Pick<AudioQueryOptions, 'waitMs' | 'pollIntervalMs' | 'release'>,
): Promise<ReceiptOutcome> {
  const waitMs = polling?.waitMs ?? 0
  const deadline = performance.now() + waitMs
  const expiry = new AbortController()
  using timer = waitMs > 0 ? setTimeout(() => { expiry.abort(new MuseAsrError('query-timeout')) }, waitMs).unref() : undefined
  const readSignal = timer === undefined ? signal : signal === undefined ? expiry.signal : AbortSignal.any([signal, expiry.signal])
  const query = async (id: string): Promise<MuseAsrJob> => {
    signal?.throwIfAborted()
    if (waitMs > 0 && performance.now() >= deadline) throw new MuseAsrError('query-timeout')
    try { return await account.audioStatus(id, readSignal) }
    finally { readSignal?.throwIfAborted() }
  }
  const release = polling?.release
  const sleepSignal = release === undefined ? signal : signal === undefined ? release : AbortSignal.any([signal, release])
  try {
    let result = await finishReceipt(projectPath, receiptPath, account, budget, query, signal, allowResumeUpload, probe)
    let released = false
    while (polling && ['preparing', 'processing', 'submitting', 'uncertain'].includes(result.status)
      && result.error_code === undefined && result.recovery?.next_action !== 'inspect_receipt' && result.recovery?.next_action !== 'resume_upload') {
      const intervalMs = Math.max(polling.pollIntervalMs, (result.recovery?.retry_after ?? 0) * 1000)
      if (intervalMs >= deadline - performance.now()) break
      try { await delay(intervalMs, undefined, { signal: sleepSignal }) }
      catch (error) {
        signal?.throwIfAborted()
        if (release?.aborted !== true) throw error
        released = true
        break
      }
      signal?.throwIfAborted()
      if (performance.now() >= deadline) break
      result = await finishReceipt(projectPath, receiptPath, account, budget, query, signal, false, probe)
    }
    signal?.throwIfAborted()
    return { result: await withSpeakerSummary(result, signal), refused: false, released }
  }
  catch (error) {
    signal?.throwIfAborted()
    if (!(error instanceof MuseAsrError) || error.code === 'job-not-found') throw error
    const project = resolve(projectPath), file = resolve(project, receiptPath)
    return { result: rejectedResult(project, file, await readReceipt(file), error), refused: true }
  }
}

type AudioQuery = (id: string) => Promise<MuseAsrJob>

async function finishReceipt(
  projectPath: string, receiptPath: string, account: AudioAccount, budget: UploadRetryBudget, query: AudioQuery, signal?: AbortSignal,
  allowResumeUpload = true, probe?: AudioMediaOperations['probe'],
): Promise<AudioRunResult> {
  signal?.throwIfAborted()
  const project = resolve(projectPath), receiptFile = resolve(project, receiptPath), jobs = join(project, 'transcript', 'jobs')
  if (dirname(receiptFile) !== jobs || !/^[\w.-]+-v\d+\.json$/.test(basename(receiptFile))) throw new Error(`Receipt must be inside this project transcript/jobs directory: ${jobs}`)
  const receipt = await readReceipt(receiptFile)
  signal?.throwIfAborted()
  const identity = await account.status({})
  signal?.throwIfAborted()
  if (identity.state !== 'signed-in' || identity.username !== receipt.accountUsername) throw new Error('Sign in to the Muse account that created this transcription receipt')
  if (![join(jobs, `.${receipt.id}.mp3`), join(jobs, `.${receipt.id}.wav`)].includes(receipt.mp3)
    || basename(receiptFile) !== `${receipt.stem}-v${receipt.version}.json`) throw new Error('Receipt paths do not match this project')
  if (receipt.parts !== undefined) {
    return await finishParts(project, receiptFile, receipt, receipt.parts, account, budget, query, signal, allowResumeUpload, probe)
  }
  const target = paths(project, receipt)
  if (receipt.status === 'complete' && await stat(target.txt).then(() => true, () => false)
    && await stat(target.json).then(() => true, () => false)) return { status: 'complete', receipt: receiptFile, job_id: receipt.id, ...purposeField(receipt.purpose), ...metadataFields(receipt), ...durationFields(receipt), ...receiptFacts(receipt), output_txt: target.txt, output_json: target.json, ...(await stat(target.srt).then(() => true, () => false) ? { output_srt: target.srt } : {}) }
  let job: MuseAsrJob
  let submitted = false
  try { job = await query(receipt.id) }
  catch (error) {
    signal?.throwIfAborted()
    const unaccepted = error instanceof MuseAsrError && error.code === 'job-not-found'
      && ['prepared', 'uncertain'].includes(receipt.status)
      && receipt.service_version === undefined && receipt.recovery === undefined
      && await stat(receipt.mp3).then(() => true, () => false)
    if (!unaccepted) throw error
    if (!allowResumeUpload) return unacceptedResult(project, receiptFile, receipt)
    signal?.throwIfAborted()
    job = await submitStaged(account, receipt, receipt.mp3, receipt.id, receipt.sha256, receipt.language, receipt.purpose, receipt.service,
      budget, signal)
    submitted = true
  }
  signal?.throwIfAborted()
  if (job.id !== receipt.id) throw new Error('Cloud transcription returned a different task ID')
  assertJobPurpose(job, receipt.purpose)
  assertJobService(job, receipt)
  if (allowResumeUpload && !submitted && canResumeUpload(job) && ['preparing', 'failed'].includes(job.status)
    && await stat(receipt.mp3).then(() => true, () => false)) {
    signal?.throwIfAborted()
    job = await submitStaged(account, receipt, receipt.mp3, receipt.id, receipt.sha256, receipt.language, receipt.purpose, receipt.service,
      budget, signal)
  }
  signal?.throwIfAborted()
  if (job.id !== receipt.id) throw new Error('Cloud transcription returned a different task ID')
  assertJobPurpose(job, receipt.purpose)
  assertJobService(job, receipt)
  if (job.status === 'complete') {
    if (!job.segments?.length) throw new Error('Cloud transcription has no timed speech segments')
    await publish(project, receipt, job.segments, signal)
    const next = updatedReceipt(receipt, job)
    await save(receiptFile, next, signal)
    signal?.throwIfAborted()
    await rm(receipt.mp3, { force: true })
    return { status: 'complete', receipt: receiptFile, job_id: receipt.id, ...purposeField(receipt.purpose), ...metadataFields(job), ...durationFields(next), ...jobFacts([job]), ...accountFields([job]), output_txt: target.txt, output_json: target.json, ...(await stat(target.srt).then(() => true, () => false) ? { output_srt: target.srt } : {}) }
  }
  const next = updatedReceipt(receipt, job)
  await save(receiptFile, next, signal)
  signal?.throwIfAborted()
  if (job.status === 'silent' || (job.status === 'failed' && !canResumeUpload(job)) || job.retentionExpired) await rm(receipt.mp3, { force: true })
  return { status: job.status, receipt: receiptFile, job_id: receipt.id, ...purposeField(receipt.purpose),
    ...metadataFields(job), ...durationFields(next), ...jobFacts([job]), ...accountFields([job]) }
}


async function startParts(project: string, source: string, sourceSha256: string, duration: number, chunkSeconds: number,
  stem: string, version: number, language: 'zh' | 'auto', purpose: MuseAsrPurpose, username: string, account: AudioAccount,
  config: AudioRunnerConfig, media: AudioMediaOperations | undefined,
  signal: AbortSignal | undefined, budget: UploadRetryBudget, release?: string, service?: MuseAsrServiceVersion): Promise<ReceiptOutcome> {
  const id = randomUUID(), jobs = join(project, 'transcript', 'jobs'), receiptFile = join(jobs, `${stem}-v${version}.json`)
  const parts: AudioPart[] = []
  const staged: string[] = []
  const submittedJobs: MuseAsrJob[] = []
  let persisted = false
  try {
    for (let offset = 0; offset < duration; offset += chunkSeconds) {
      signal?.throwIfAborted()
      const partId = randomUUID(), mp3 = join(jobs, `.${partId}.wav`), seconds = Math.min(chunkSeconds, duration - offset)
      const handle = await open(mp3, 'wx', 0o600); await handle.close(); staged.push(mp3)
      signal?.throwIfAborted()
      if (media) await media.encode(source, mp3, { offset, duration: seconds }, signal)
      else await command(config.ffmpegPath, ['-nostdin', '-y', '-hide_banner', '-loglevel', 'error', '-ss', String(offset),
        '-i', source, '-af', `aresample=16000,atrim=end_sample=${Math.round(seconds * 16000)},asetpts=N/SR/TB`, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'wav', mp3], config.commandTimeoutMs, signal)
      signal?.throwIfAborted()
      const size = (await stat(mp3)).size
      if (!size || size > config.maxAudioBytes) throw new Error('Compressed audio part exceeds cloud limit')
      parts.push({ id: partId, mp3, sha256: await digest(mp3, signal), offset, duration: seconds, purpose })
    }
    if (await digest(source, signal) !== sourceSha256) throw new Error('Media changed during audio extraction')
    let receipt: Receipt = { id, source, sourceSha256, stem, version, language, purpose, accountUsername: username,
      ...(release === undefined ? {} : { release }), ...(service === undefined ? {} : { service }),
      mp3: join(jobs, `.${id}.wav`), sha256: sourceSha256, parts, status: 'prepared', audio_seconds: duration, segment_count: parts.length }
    await createReceipt(receiptFile, receipt, signal)
    persisted = true
    for (const [index, part] of parts.entries()) {
      signal?.throwIfAborted()
      const job = await submitStaged(account, receipt, part.mp3, part.id, part.sha256,
        language, part.purpose, receipt.service, budget, signal)
      signal?.throwIfAborted()
      if (job.id !== part.id) throw new Error('Cloud transcription returned a different part ID')
      assertJobPurpose(job, part.purpose)
      assertJobService(job, part)
      submittedJobs.push(job)
      parts[index] = { ...part, ...metadataFields(job), ...jobCost(job) }
      receipt = { ...receipt, parts: [...parts], status: job.status }
      await save(receiptFile, receipt, signal)
    }
    const status = combinedStatus(submittedJobs)
    const next = { ...receipt, status, ...metadataFields(combinedMetadata(submittedJobs)) }
    await save(receiptFile, next, signal)
    return { result: { status, receipt: receiptFile, job_id: id, purpose, ...combinedMetadata(submittedJobs),
      ...durationFields(next), ...jobFacts(submittedJobs) }, refused: false }
  } catch (error) {
    signal?.throwIfAborted()
    if (persisted && error instanceof MuseAsrError) {
      return { result: rejectedResult(project, receiptFile, await readReceipt(receiptFile), error), refused: true }
    }
    throw error
  } finally {
    if (!persisted) await Promise.all(staged.map(file => rm(file, { force: true })))
  }
}

async function finishParts(
  project: string, receiptFile: string, receipt: Receipt, parts: readonly AudioPart[],
  account: AudioAccount, budget: UploadRetryBudget, query: AudioQuery, signal?: AbortSignal, allowResumeUpload = true, probe?: AudioMediaOperations['probe'],
): Promise<AudioRunResult> {
  const target = paths(project, receipt)
  if (receipt.status === 'complete' && await stat(target.json).then(() => true, () => false)
    && await stat(target.txt).then(() => true, () => false) && await stat(target.srt).then(() => true, () => false)) {
    return { status: 'complete', receipt: receiptFile, job_id: receipt.id, ...purposeField(receipt.purpose), ...metadataFields(receipt),
      progress: { completed_parts: parts.length, total_parts: parts.length }, ...partTimingFields(parts), ...durationFields(receipt),
      ...receiptFacts(receipt),
      output_txt: target.txt, output_json: target.json, output_srt: target.srt }
  }
  let offset = 0
  const ids = new Set<string>()
  for (const part of parts) {
    if (![join(project, 'transcript', 'jobs', `.${part.id}.mp3`), join(project, 'transcript', 'jobs', `.${part.id}.wav`)].includes(part.mp3) || part.offset !== offset || ids.has(part.id)) throw new Error('Invalid transcription part sequence')
    ids.add(part.id); offset += part.duration
  }
  const results: { job: MuseAsrJob; part: AudioPart }[] = []
  for (const part of parts) {
    let job: MuseAsrJob
    let submitted = false
    try { job = await query(part.id) }
    catch (error) {
      signal?.throwIfAborted()
      if (!(error instanceof MuseAsrError) || error.code !== 'job-not-found' || part.retentionExpired || part.service_version !== undefined || part.recovery !== undefined) throw error
      if (!allowResumeUpload) {
        if (!(await stat(part.mp3).then(() => true, () => false))) throw error
        return unacceptedResult(project, receiptFile, receipt, part.id)
      }
      if (await digest(part.mp3, signal) !== part.sha256) throw new Error('Staged audio part changed')
      job = await submitStaged(account, receipt, part.mp3, part.id, part.sha256,
        receipt.language, part.purpose, receipt.service, budget, signal)
      submitted = true
    }
    signal?.throwIfAborted()
    if (job.id !== part.id) throw new Error('Cloud transcription returned a different part ID')
    assertJobPurpose(job, part.purpose)
    assertJobService(job, part)
    if (allowResumeUpload && !submitted && canResumeUpload(job) && ['preparing', 'failed'].includes(job.status) && !part.retentionExpired) {
      if (await digest(part.mp3, signal) !== part.sha256) throw new Error('Staged audio part changed')
      job = await submitStaged(account, receipt, part.mp3, part.id, part.sha256,
        receipt.language, part.purpose, receipt.service, budget, signal)
    }
    signal?.throwIfAborted()
    if (job.id !== part.id) throw new Error('Cloud transcription returned a different part ID')
    assertJobPurpose(job, part.purpose)
    assertJobService(job, part)
    results.push({ job, part })
  }
  const status = combinedStatus(results.map(({ job }) => job))
  const durations = new Map(parts.flatMap(part => part.verifiedDurationSeconds === undefined
    ? [] : [[part.id, part.verifiedDurationSeconds] as const]))
  if (status === 'complete') {
    for (const { job, part } of results) {
      const maxEnd = Math.max(0, ...(job.segments ?? []).map(row => row.end))
      if (maxEnd <= part.duration + 0.25) continue
      let actual = durations.get(part.id)
      if (actual === undefined) {
        // Old FFmpeg ranges used packet timestamps; the submitted PCM can be longer.
        if (!probe) throw new Error('Recognition timestamp exceeds its audio part; inspect with the configured media probe')
        let hash: string
        try { hash = await digest(part.mp3, signal) }
        catch (error) {
          if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
            throw new Error('Legacy transcription duration was not retained; restore the original staged audio to recover missing outputs without resubmitting')
          }
          throw error
        }
        if (hash !== part.sha256) throw new Error('Staged audio part changed')
        actual = await probe(part.mp3, signal)
        if (!Number.isFinite(actual) || actual < part.duration || actual > offset + 0.25) throw new Error('Recognition timestamp exceeds its audio part')
        durations.set(part.id, actual)
      }
      if (maxEnd > actual + 0.25) throw new Error('Recognition timestamp exceeds its audio part')
    }
    const segments = results.flatMap(({ job, part }) => {
      return (job.segments ?? []).map((row) => {
        return { ...row, start: row.start + part.offset, end: row.end + part.offset,
          ...(row.speaker_id === undefined ? {} : { speaker_id: `${part.id}:${row.speaker_id}` }),
          ...(row.words === undefined ? {} : { words: row.words.map(word => ({
            ...word, start: word.start + part.offset, end: word.end + part.offset,
          })) }) }
      })
    })
    await publish(project, receipt, segments, signal)
  }
  const updatedParts = results.map(({ part, job }) => {
    const {
      queued: _queued, error_code: _error, provider_diagnostic: _diagnostic, recovery: _recovery,
      cost: _cost, finished_at: _finished, ...prior
    } = part
    const duration = durations.get(part.id)
    return { ...prior, ...(duration === undefined ? {} : { verifiedDurationSeconds: duration }),
      ...metadataFields(job), ...jobCost(job), ...(job.retentionExpired ? { retentionExpired: true } : {}) }
  })
  await save(receiptFile, { ...receipt, status, parts: updatedParts,
    ...metadataFields(combinedMetadata(results.map(({ job }) => job))) }, signal)
  for (const { part, job } of results) {
    signal?.throwIfAborted()
    if (part.retentionExpired || job.retentionExpired || (['complete', 'silent', 'failed'].includes(status)
      && (job.status !== 'failed' || !canResumeUpload(job)))) await rm(part.mp3, { force: true })
  }
  return { status, receipt: receiptFile, job_id: receipt.id, ...purposeField(receipt.purpose),
    ...combinedMetadata(results.map(({ job }) => job)), ...jobFacts(results.map(({ job }) => job)), ...accountFields(results.map(({ job }) => job)), progress: { completed_parts: results.filter(({ job }) => ['complete', 'silent'].includes(job.status)).length, total_parts: parts.length },
    ...durationFields(receipt),
    ...partTimingFields(updatedParts), ...(status === 'complete' ? { output_txt: target.txt, output_json: target.json, output_srt: target.srt } : {}) }
}

function partTimingFields(parts: readonly AudioPart[]): Pick<AudioRunResult, 'timing_warnings'> {
  const warnings = parts.flatMap(part => part.verifiedDurationSeconds === undefined ? []
    : [{ part_id: part.id, planned_seconds: part.duration, staged_seconds: part.verifiedDurationSeconds }])
  return warnings.length === 0 ? {} : { timing_warnings: warnings }
}
