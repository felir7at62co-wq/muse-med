/** Host-only cloud transcription client using the saved MUSE account session. */
import { openAsBlob } from 'node:fs'
import { readMuseAccountJson } from './account-details.ts'
import { museSessionIdentity, readMuseSession } from './session.ts'

/** Transcription use chosen by the caller; the gateway routes each use to a recognition service unless the caller names one. */
export type MuseAsrPurpose = 'subtitles' | 'screenplay'

/** The recognition services a gateway can run: 极速版, 标准版 1.0 and 标准版 2.0. */
export const MUSE_ASR_SERVICES = ['flash', 'standard-v1', 'standard-v2'] as const
/** One recognition service, as `X-Muse-Asr-Service` names it and a job answer reports it. */
export type MuseAsrServiceVersion = typeof MUSE_ASR_SERVICES[number]

/** What the gateway's money ledger charges one transcription at the service's list price. */
export interface MuseAsrCost {
  /** List price per audio hour, in yuan. */
  readonly yuan_per_hour: number
  /** Amount in fen: the verified audio length at the list price, rounded up. */
  readonly fen: number
  /** The same amount in yuan with two decimals. */
  readonly yuan: string
  /** `quoted` while the job runs, `charged` once it finished with audio, `not_charged` when it failed. */
  readonly state: 'quoted' | 'charged' | 'not_charged'
}

/** The services a gateway offers, with the list price per audio hour, and which service each use routes to by default. */
export interface MuseAsrServiceListing {
  readonly services: readonly { readonly service_version: MuseAsrServiceVersion; readonly yuan_per_hour: number | null }[]
  /** The service a transcription without a use runs on. */
  readonly default: MuseAsrServiceVersion
  /** The service each use runs on when the caller names none. */
  readonly routes: { readonly subtitles: MuseAsrServiceVersion; readonly screenplay: MuseAsrServiceVersion }
}

/** Who submitted a job and when; a gateway without these fields reports none. */
export interface MuseAsrTimeline {
  /** ISO time the gateway sent the job to the recognition provider. */
  readonly submitted_at?: string
  /** ISO time the job ended; absent while it runs. */
  readonly finished_at?: string
  /** The Muse account that submitted the job, with the session label when the client sent one. */
  readonly submitted_by?: { readonly account_id: string; readonly session?: string }
}

/** The daily limit a refused transcription ran into. */
export interface MuseAsrQuota {
  /** `account` is this account's own day; `service` is the day of the whole transcription service. */
  readonly scope: 'account' | 'service'
  readonly unit: 'jobs' | 'audio_seconds'
  readonly used: number
  readonly limit: number
  /** Seconds until the limit opens again; a submission before then is refused too. */
  readonly opens_in_seconds?: number
}

/** Bounded status returned by the account gateway, with optional safe routing metadata. */
export type MuseAsrJob = MuseAsrMetadata & MuseAsrTimeline & {
  readonly id: string
  readonly status: 'preparing' | 'processing' | 'submitting' | 'uncertain' | 'complete' | 'silent' | 'failed'
  readonly purpose?: MuseAsrPurpose
  readonly retentionExpired?: boolean
  readonly segments?: readonly MuseAsrSegment[]
  /** Receipts this account has not settled yet, as reported with a live response; absent from older gateways and receipts. */
  readonly account_inflight?: number
  /** What this job costs; absent from gateways before the cost fields and while the ledger charges nothing. */
  readonly cost?: MuseAsrCost
}

/** Safe gateway recovery instructions; no credential or provider response body is retained. */
export interface MuseAsrMetadata {
  readonly service_version?: MuseAsrServiceVersion
  readonly queued?: boolean
  readonly error_code?: 'provider_rejected' | 'provider_unavailable' | 'storage_unavailable'
  readonly provider_diagnostic?: {
    readonly reason?: 'timeout' | 'transport' | 'http' | 'response' | 'json' | 'result' | 'audio'
    readonly operation?: 'submit' | 'query' | 'flash'
    readonly http_status?: number
    readonly provider_code?: string
    readonly quota_type?: 'qps' | 'concurrency' | 'audio_duration' | 'audio_duration_saas' | 'audio_duration_lifetime' | 'text_words_lifetime' | 'tokens_lifetime'
  }
  readonly recovery?: {
    readonly capability: 'query_original_task' | 'no_query' | 'none'
    readonly next_action: 'poll_original' | 'wait' | 'inspect_receipt' | 'use_result' | 'resume_upload'
    readonly automatic_resubmit: false
    /** Seconds before the gateway's next original-task query; does not authorize resubmission. */
    readonly retry_after?: number
  }
}

/**
 * Validate and retain only safe routing and recovery fields from a gateway response or receipt.
 * @param row - Parsed JSON object with optional gateway metadata.
 * @returns Validated metadata; unknown response fields are omitted.
 */
export function parseMuseAsrMetadata(row: Record<string, unknown>): MuseAsrMetadata {
  const { service_version, queued, error_code, provider_diagnostic, recovery } = row
  if ((service_version !== undefined && (typeof service_version !== 'string' || !['flash', 'standard-v1', 'standard-v2'].includes(service_version)))
    || (queued !== undefined && typeof queued !== 'boolean')
    || (error_code !== undefined && (typeof error_code !== 'string' || !['provider_rejected', 'provider_unavailable', 'storage_unavailable'].includes(error_code)))) {
    throw new MuseAsrError('response-invalid')
  }
  let diagnostic: MuseAsrMetadata['provider_diagnostic']
  if (provider_diagnostic !== undefined) {
    if (typeof provider_diagnostic !== 'object' || provider_diagnostic === null || Array.isArray(provider_diagnostic)) throw new MuseAsrError('response-invalid')
    const { reason, operation, http_status, provider_code, quota_type } = provider_diagnostic as Record<string, unknown>
    if ((reason !== undefined && (typeof reason !== 'string' || !['timeout', 'transport', 'http', 'response', 'json', 'result', 'audio'].includes(reason)))
      || (operation !== undefined && (typeof operation !== 'string' || !['submit', 'query', 'flash'].includes(operation)))
      || (http_status !== undefined && (typeof http_status !== 'number' || !Number.isInteger(http_status) || http_status < 100 || http_status > 599))
      || (provider_code !== undefined && (typeof provider_code !== 'string' || !/^\d{5,10}$/.test(provider_code)))
      || (quota_type !== undefined && (typeof quota_type !== 'string' || !['qps', 'concurrency', 'audio_duration', 'audio_duration_saas', 'audio_duration_lifetime', 'text_words_lifetime', 'tokens_lifetime'].includes(quota_type)))) throw new MuseAsrError('response-invalid')
    diagnostic = {
      ...(reason === undefined ? {} : { reason: reason as NonNullable<NonNullable<MuseAsrMetadata['provider_diagnostic']>['reason']> }),
      ...(operation === undefined ? {} : { operation: operation as NonNullable<NonNullable<MuseAsrMetadata['provider_diagnostic']>['operation']> }),
      ...(http_status === undefined ? {} : { http_status }),
      ...(provider_code === undefined ? {} : { provider_code }),
      ...(quota_type === undefined ? {} : { quota_type: quota_type as NonNullable<NonNullable<MuseAsrMetadata['provider_diagnostic']>['quota_type']> }),
    }
  }
  let instruction: MuseAsrMetadata['recovery']
  if (recovery !== undefined) {
    if (typeof recovery !== 'object' || recovery === null || Array.isArray(recovery)) throw new MuseAsrError('response-invalid')
    const { capability, next_action, automatic_resubmit, retry_after } = recovery as Record<string, unknown>
    if (typeof capability !== 'string' || !['query_original_task', 'no_query', 'none'].includes(capability)
      || typeof next_action !== 'string' || !['poll_original', 'wait', 'inspect_receipt', 'use_result', 'resume_upload'].includes(next_action)
      || automatic_resubmit !== false
      || (retry_after !== undefined && (typeof retry_after !== 'number' || !Number.isSafeInteger(retry_after) || retry_after < 1 || retry_after > 86400))) throw new MuseAsrError('response-invalid')
    instruction = { capability: capability as NonNullable<MuseAsrMetadata['recovery']>['capability'],
      next_action: next_action as NonNullable<MuseAsrMetadata['recovery']>['next_action'], automatic_resubmit,
      ...(retry_after === undefined ? {} : { retry_after }) }
  }
  return {
    ...(service_version === undefined ? {} : { service_version: service_version as NonNullable<MuseAsrMetadata['service_version']> }),
    ...(queued === undefined ? {} : { queued }),
    ...(error_code === undefined ? {} : { error_code: error_code as NonNullable<MuseAsrMetadata['error_code']> }),
    ...(diagnostic === undefined ? {} : { provider_diagnostic: diagnostic }),
    ...(instruction === undefined ? {} : { recovery: instruction }),
  }
}

const GATEWAY_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isLabel(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128
}

function isAmount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/**
 * Keep the submitter and times of a gateway answer or stored receipt. They only inform, so a field that is
 * absent or malformed is left out and never fails the transcription.
 * @param row - Parsed JSON object.
 * @returns The fields that are present and well formed.
 */
export function parseMuseAsrTimeline(row: Record<string, unknown>): MuseAsrTimeline {
  const { submitted_at, finished_at, submitted_by } = row
  const by = isRecord(submitted_by) ? submitted_by : undefined
  return {
    ...(typeof submitted_at === 'string' && GATEWAY_TIME.test(submitted_at) ? { submitted_at } : {}),
    ...(typeof finished_at === 'string' && GATEWAY_TIME.test(finished_at) ? { finished_at } : {}),
    ...(by !== undefined && isLabel(by.account_id)
      ? { submitted_by: { account_id: by.account_id, ...(isLabel(by.session) ? { session: by.session } : {}) } }
      : {}),
  }
}

/** Read which daily limit a refusal names; undefined from a gateway that does not say. */
function readQuota(detail: Record<string, unknown> | undefined): MuseAsrQuota | undefined {
  const quota = detail?.quota
  if (!isRecord(quota)) return undefined
  const { scope, unit, used, limit } = quota
  if ((scope !== 'account' && scope !== 'service') || (unit !== 'jobs' && unit !== 'audio_seconds')
    || !isAmount(used) || !isAmount(limit)) return undefined
  const opens = detail?.retry_after
  return { scope, unit, used, limit, ...(isAmount(opens) && opens > 0 ? { opens_in_seconds: opens } : {}) }
}

function isMuseAsrService(value: unknown): value is MuseAsrServiceVersion {
  return typeof value === 'string' && (MUSE_ASR_SERVICES as readonly string[]).includes(value)
}

/**
 * Validate the cost a gateway answer or a stored receipt carries.
 * @param value - The `cost` field as parsed from JSON; undefined when the gateway reported none.
 * @returns The cost, or undefined when the field is absent.
 * @throws {MuseAsrError} `response-invalid` for a field that is not a complete cost.
 */
export function parseMuseAsrCost(value: unknown): MuseAsrCost | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new MuseAsrError('response-invalid')
  const { yuan_per_hour, fen, yuan, state } = value as Record<string, unknown>
  if (typeof yuan_per_hour !== 'number' || !Number.isFinite(yuan_per_hour) || yuan_per_hour < 0
    || typeof fen !== 'number' || !Number.isSafeInteger(fen) || fen < 0
    || typeof yuan !== 'string' || !/^\d+\.\d{2}$/.test(yuan)
    || (state !== 'quoted' && state !== 'charged' && state !== 'not_charged')) throw new MuseAsrError('response-invalid')
  return { yuan_per_hour, fen, yuan, state }
}

/**
 * Validate the gateway's list of transcription services.
 * @param value - The parsed JSON answer of `GET /api/asr/services`.
 * @returns The services, the default and the use routes.
 * @throws {MuseAsrError} `response-invalid` for an answer that is not a complete listing.
 */
export function parseMuseAsrServiceListing(value: unknown): MuseAsrServiceListing {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new MuseAsrError('response-invalid')
  const { services, default: fallback, routes } = value as Record<string, unknown>
  if (!Array.isArray(services) || services.length === 0 || !isMuseAsrService(fallback)
    || typeof routes !== 'object' || routes === null || Array.isArray(routes)) throw new MuseAsrError('response-invalid')
  const { subtitles, screenplay } = routes as Record<string, unknown>
  if (!isMuseAsrService(subtitles) || !isMuseAsrService(screenplay)) throw new MuseAsrError('response-invalid')
  return {
    services: services.map((row: unknown) => {
      if (typeof row !== 'object' || row === null) throw new MuseAsrError('response-invalid')
      const { service_version, yuan_per_hour } = row as Record<string, unknown>
      if (!isMuseAsrService(service_version)
        || (yuan_per_hour !== null && (typeof yuan_per_hour !== 'number' || !Number.isFinite(yuan_per_hour) || yuan_per_hour < 0))) throw new MuseAsrError('response-invalid')
      return { service_version, yuan_per_hour }
    }),
    default: fallback, routes: { subtitles, screenplay },
  }
}

/** A sentence with optional recognized words, timed in seconds from the submitted audio start. */
export interface MuseAsrSegment {
  readonly start: number
  readonly end: number
  readonly text: string
  /** Provider-local speaker identity; it does not establish a screenplay character name. */
  readonly speaker_id?: string
  readonly words?: readonly { readonly start: number; readonly end: number; readonly text: string }[]
}

function validSpan(value: unknown): value is { start: number; end: number; text: string } {
  if (typeof value !== 'object' || value === null) return false
  const span = value as Record<string, unknown>
  return typeof span.start === 'number' && Number.isFinite(span.start) && span.start >= 0
    && typeof span.end === 'number' && Number.isFinite(span.end) && span.end > span.start
    && typeof span.text === 'string'
}

function validSegments(value: unknown): boolean {
  if (!Array.isArray(value) || value.length === 0) return false
  let previous = 0
  return value.every((row: unknown) => {
    if (!validSpan(row) || row.start < previous) return false
    previous = row.start
    const speaker = (row as Record<string, unknown>).speaker_id
    if (speaker !== undefined && (typeof speaker !== 'string' || speaker.trim().length === 0)) return false
    const words = (row as Record<string, unknown>).words
    if (words === undefined) return true
    if (!Array.isArray(words)) return false
    let cursor = row.start
    return words.every((word: unknown) => {
      if (!validSpan(word) || word.start < cursor || word.end > row.end) return false
      cursor = word.start
      return true
    })
  })
}

/** Fixed failure classes without upstream response bodies or signed object URLs. */
export class MuseAsrError extends Error {
  constructor(readonly code: 'sign-in-required' | 'server-unavailable' | 'server-not-configured' | 'job-not-found' | 'request-rejected' | 'response-invalid'
    | 'server_draining' | 'queue_full' | 'upload_busy' | 'request_rate' | 'provider_rate' | 'daily_quota' | 'idempotency_conflict'
    | 'quota_exhausted' | 'service_not_enabled' | 'upload-timeout' | 'query-timeout', readonly retryAfterSeconds?: number,
  /** For `daily_quota`, the limit that is full. */
  readonly quota?: MuseAsrQuota) {
    super(`MUSE cloud transcription: ${code}`)
  }
}

function retryAfterSeconds(response: Response): number | undefined {
  const seconds = response.headers.get('retry-after')
  return seconds !== null && /^\d+$/.test(seconds) && Number.isSafeInteger(Number(seconds)) ? Number(seconds) : undefined
}

async function rejection(response: Response, method: string | undefined): Promise<MuseAsrError> {
  const { status } = response
  if (status === 405 || (status === 404 && method !== 'GET')) return new MuseAsrError('server-not-configured')
  if (status >= 500 && status !== 503) return new MuseAsrError('server-unavailable', retryAfterSeconds(response))
  let value: unknown
  try { value = await readMuseAccountJson(response) }
  catch { value = undefined }
  const detail = typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
  const code = detail?.error_code
  if (status === 404) {
    // Only the gateway's job lookup can confirm absence and permit upload recovery under the original ID.
    return new MuseAsrError(detail?.error === 'ASR job not found' ? 'job-not-found' : 'server-not-configured')
  }
  if (status === 429 && (code === 'queue_full' || code === 'upload_busy' || code === 'request_rate' || code === 'provider_rate' || code === 'daily_quota')) {
    return new MuseAsrError(code, retryAfterSeconds(response), code === 'daily_quota' ? readQuota(detail) : undefined)
  }
  if (status === 503) {
    const retryAfter = retryAfterSeconds(response)
    if (code === 'server_draining') return new MuseAsrError(code, retryAfter)
    if (detail?.error === 'Muse cloud transcription is not configured on this server') return new MuseAsrError('server-not-configured')
    return new MuseAsrError('server-unavailable', retryAfter)
  }
  if (status === 409 && code === 'idempotency_conflict') return new MuseAsrError(code)
  // The money ledger refused before anything was uploaded or charged; sending again is refused the same way.
  if (status === 402 && code === 'quota_exhausted') return new MuseAsrError(code)
  // The gateway refuses a service it has no recognition resource for, by this text, before it records the ID.
  if (status === 400 && detail?.error === 'This transcription service is not enabled on this server') return new MuseAsrError('service_not_enabled')
  return new MuseAsrError('request-rejected')
}

/** Current gateway origin and the same product-home session used by knowledge-base reads. */
export interface MuseAsrOptions {
  readonly baseUrl: string
  readonly sessionFile: string
  /** Total request ceiling, including an upload and the gateway response. */
  readonly requestTimeoutMs: number
  /** Inactivity limit for uploads. Omission uses only the total request ceiling. */
  readonly uploadIdleTimeoutMs?: number
  /** Shorter ceiling for status requests. Omission uses the total request ceiling. */
  readonly queryTimeoutMs?: number
  readonly fetcher?: typeof fetch
}

/** Keep streaming the original bytes while observing fetch demand and response inactivity. */
function watchUpload(file: Blob, idleMs: number) {
  const chunks = file.stream().getReader()
  const timeout = new AbortController()
  const timer = setTimeout(() => { timeout.abort() }, idleMs).unref()
  let stopping: Promise<void> | undefined
  const stopReading = () => stopping ??= chunks.cancel()
  return {
    signal: timeout.signal,
    body: new ReadableStream<Uint8Array>({
      async pull(consumer) {
        const chunk = await chunks.read()
        if (chunk.done) { consumer.close(); return }
        if (stopping === undefined && !timeout.signal.aborted) timer.refresh()
        consumer.enqueue(chunk.value)
      },
      cancel: stopReading,
    }, { highWaterMark: 0 }),
    async [Symbol.asyncDispose]() {
      clearTimeout(timer)
      try { await stopReading() }
      catch (_error) { /* The body already reported its read failure to fetch. */ }
      finally { chunks.releaseLock() }
    },
  }
}

/** Validate one job answer and keep only its safe fields. */
function readJob(job: Record<string, unknown>): MuseAsrJob {
  const accountInflight = job.account_inflight
  if (typeof job.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(job.id)
    || !['preparing', 'processing', 'submitting', 'uncertain', 'complete', 'silent', 'failed'].includes(String(job.status))
    || (job.purpose !== undefined && job.purpose !== 'subtitles' && job.purpose !== 'screenplay')
    || (job.service_version !== undefined && !isMuseAsrService(job.service_version))
    || (job.retentionExpired !== undefined && typeof job.retentionExpired !== 'boolean')
    || (accountInflight !== undefined && (typeof accountInflight !== 'number' || !Number.isSafeInteger(accountInflight) || accountInflight < 0))) {
    throw new MuseAsrError('response-invalid')
  }
  if (job.status === 'complete' && !validSegments(job.segments)) throw new MuseAsrError('response-invalid')
  const cost = parseMuseAsrCost(job.cost)
  return {
    id: job.id, status: job.status as MuseAsrJob['status'],
    ...(job.purpose === undefined ? {} : { purpose: job.purpose }),
    ...parseMuseAsrMetadata(job),
    ...parseMuseAsrTimeline(job),
    ...(accountInflight === undefined ? {} : { account_inflight: accountInflight }),
    ...(cost === undefined ? {} : { cost }),
    ...(job.retentionExpired === undefined ? {} : { retentionExpired: job.retentionExpired }),
    ...(job.status === 'complete' ? { segments: job.segments as readonly MuseAsrSegment[] } : {}),
  }
}

/** Submit or query by one caller-persisted UUID; no provider credential reaches the Host. */
export class MuseAsrClient {
  constructor(private readonly options: MuseAsrOptions) {}

  /** One gateway request whose JSON object answer `read` turns into the result; time limits and error classes are shared by every route. */
  private async send<T>(path: string, init: RequestInit, read: (row: Record<string, unknown>) => T,
    signal?: AbortSignal, idle?: AbortSignal, expectedLogin?: string): Promise<T> {
    signal?.throwIfAborted()
    const session = await readMuseSession(this.options.sessionFile, this.options.baseUrl)
    signal?.throwIfAborted()
    // Compare exactly the saved session whose cookie is about to be attached, including its revision.
    if (session === null || (expectedLogin !== undefined && expectedLogin !== museSessionIdentity(session))) {
      throw new MuseAsrError('sign-in-required')
    }
    const query = init.method === 'GET'
    const total = this.options.requestTimeoutMs
    const ceiling = AbortSignal.timeout(query ? Math.min(this.options.queryTimeoutMs ?? total, total) : total)
    const requestSignal = AbortSignal.any([ceiling, ...(signal === undefined ? [] : [signal]), ...(idle === undefined ? [] : [idle])])
    let response: Response | undefined
    try {
      const headers = new Headers(init.headers)
      headers.set('cookie', session.cookie)
      try {
        response = await (this.options.fetcher ?? fetch)(new URL(path, this.options.baseUrl), {
          ...init, headers, redirect: 'manual', signal: requestSignal,
        })
      } catch (_error) {
        throw new MuseAsrError('server-unavailable')
      }
      requestSignal.throwIfAborted()
      if (response.status === 303 || response.status === 401) throw new MuseAsrError('sign-in-required')
      if (!response.ok) throw await rejection(response, init.method)
      let value: unknown
      try { value = await response.json() } catch { throw new MuseAsrError('response-invalid') }
      if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new MuseAsrError('response-invalid')
      const result = read(value as Record<string, unknown>)
      requestSignal.throwIfAborted()
      return result
    } catch (error) {
      signal?.throwIfAborted()
      if (ceiling.aborted || idle?.aborted === true) throw new MuseAsrError(query ? 'query-timeout' : 'upload-timeout')
      throw error
    } finally {
      if (response?.body != null && !response.bodyUsed) {
        try { await response.body.cancel() }
        catch (_error) { /* The transport may have already errored its aborted body. */ }
      }
    }
  }

  /**
   * Make one billable attempt under a caller-persisted key.
   * @param file - Staged local audio.
   * @param id - Durable idempotency UUID.
   * @param sha256 - Digest verified by the gateway.
   * @param language - Recognition language.
   * @param purpose - Persisted transcription use; omission retains legacy gateway routing.
   * @param signal - Caller cancellation; awaited transport/body settlement preserves its reason.
   * @param service - Recognition service to run instead of the one the purpose routes to; a gateway before the service
   *   header ignores it, so ask `services()` first. Resending the same ID with another service is refused.
   * @param expectedLogin - Only the saved login that approved this upload may supply the request cookie.
   * @returns Account-scoped job status.
   * @throws {MuseAsrError} An upload deadline leaves acceptance unknown; query the original ID; `service_not_enabled`
   *   when the gateway has no recognition resource for the service.
   */
  async submit(file: string, id: string, sha256: string, language: 'zh' | 'auto', purpose?: MuseAsrPurpose, signal?: AbortSignal,
    service?: MuseAsrServiceVersion, expectedLogin?: string): Promise<MuseAsrJob> {
    signal?.throwIfAborted()
    const audio = await openAsBlob(file)
    const headers = { origin: this.options.baseUrl, 'content-type': file.toLowerCase().endsWith('.wav') ? 'audio/wav' : 'audio/mpeg',
      'content-length': String(audio.size), 'idempotency-key': id, 'x-audio-sha256': sha256, 'x-audio-language': language,
      ...(purpose === undefined ? {} : { 'x-muse-asr-purpose': purpose }),
      ...(service === undefined ? {} : { 'x-muse-asr-service': service }) }
    const init: RequestInit & { duplex: 'half' } = { method: 'POST', headers, duplex: 'half' }
    if (this.options.uploadIdleTimeoutMs === undefined) {
      init.body = audio
      return await this.send('/api/asr/jobs', init, readJob, signal, undefined, expectedLogin)
    }
    await using upload = watchUpload(audio, this.options.uploadIdleTimeoutMs)
    init.body = upload.body
    return await this.send('/api/asr/jobs', init, readJob, signal, upload.signal, expectedLogin)
  }

  /**
   * Read a previously submitted job; this never starts a new provider request.
   * @param id - Durable idempotency UUID.
   * @param signal - Caller cancellation; awaited transport/body settlement preserves its reason.
   * @returns Account-scoped job status.
   * @throws {MuseAsrError} A query deadline leaves the last known receipt intact.
   */
  async get(id: string, signal?: AbortSignal): Promise<MuseAsrJob> {
    return await this.send(`/api/asr/jobs/${encodeURIComponent(id)}`, { method: 'GET' }, readJob, signal)
  }

  /**
   * List the recognition services the gateway can run with their list prices; nothing is uploaded or charged.
   * @param signal - Caller cancellation.
   * @returns The services, the default service and the service each purpose routes to.
   * @throws {MuseAsrError} `server-not-configured` from a gateway that has no such route, which also ignores the
   *   service header; `sign-in-required` without a Muse login.
   */
  async services(signal?: AbortSignal): Promise<MuseAsrServiceListing> {
    return await this.send('/api/asr/services', { method: 'GET' }, parseMuseAsrServiceListing, signal)
  }
}
