/** Muse source downloads: each platform episode is stored once on the server, and the signed-in account fetches it. */
import { createHash } from 'node:crypto'
import { open, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { z } from 'zod'
import { museGatewayOrigin } from './gateway.ts'
import { readMuseSession } from './session.ts'
import type { MuseStoredSession } from './session.ts'

/** Fixed failures; service reply bodies and the account token are never retained. */
export type MuseSourceFailure =
  | 'sign-in-required' | 'invalid-input' | 'catalog-unavailable' | 'service-unavailable' | 'account-changed'
  | 'invalid-response' | 'unconfirmed' | 'timeout' | 'cancelled' | 'download-failed' | 'file-too-large' | 'checksum-mismatch'
  | 'unavailable'

/** Coded source-service failure. */
export class MuseSourceError extends Error {
  /**
   * @param code - Fixed failure category.
   * @param reason - The service's own short sentence for a refused request, when it gave one.
   */
  constructor(readonly code: MuseSourceFailure, readonly reason?: string) {
    super(`Muse source download: ${code}`)
  }
}

/** Episodes of one work, at one quality, for one use. */
export interface MuseSourceJob {
  readonly platform: 'hongguo'
  /** Decimal work ID on the platform. */
  readonly workId: string
  /** Episode numbers; omitted asks for the whole work. */
  readonly episodes?: readonly number[]
  readonly quality: 'auto' | '720p' | '1080p'
  /** `transcribe` accepts the small transcription copy; `edit` and `view` receive full copies only. */
  readonly purpose: 'transcribe' | 'edit' | 'view'
}

/** Facts the service verified for one stored episode file. */
export interface MuseSourceEpisodeFacts {
  readonly index: number
  readonly bytes: number
  readonly sha256: string
  readonly width: number | null
  readonly height: number | null
  readonly durationSeconds: number | null
  readonly videoCodec: string | null
}

/** One episode file fetched into the caller's temporary directory, already checked against the service's size and SHA-256. */
export interface MuseSourceEpisode extends MuseSourceEpisodeFacts {
  readonly tempPath: string
}

/** An episode the request did not deliver. */
export interface MuseSourceShortfall {
  readonly episode: number
  /**
   * `failed`: the server gave up on it; `skipped`: the account's daily allowance was used up; `missing`: the server keeps
   * no record of it; `retry`: the server will try again at `retryAt`.
   */
  readonly kind: 'failed' | 'skipped' | 'missing' | 'retry'
  /** Last platform or server code, when there is one. */
  readonly code: string | null
  /** The server's short sentence about the failure, when there is one. */
  readonly reason: string | null
  /** Milliseconds since the epoch of the scheduled retry, for `retry`. */
  readonly retryAt: number | null
}

/** Progress of a request on the server. */
export interface MuseSourceProgress {
  readonly total: number
  readonly ready: number
  readonly preparing: number
  readonly failed: number
  readonly skipped: number
}

/** How a fetch hands its results to the caller. */
export interface MuseSourceControl {
  readonly signal: AbortSignal
  /** Existing private directory where episode files are written as `NNNN.part` before `onEpisode` takes them. */
  readonly tempDir: string
  /** Called once with the work's title and episode count before any episode. */
  readonly onStart?: (work: { readonly title: string | null; readonly episodeCount: number | null }) => Promise<void> | void
  /** True when the caller already holds these exact bytes; the episode is then not fetched again. */
  readonly have?: (episode: MuseSourceEpisodeFacts) => Promise<boolean>
  /** Takes one checked episode; it must move or delete `tempPath` before resolving. */
  readonly onEpisode: (episode: MuseSourceEpisode) => Promise<void>
  readonly onProgress?: (progress: MuseSourceProgress) => Promise<void> | void
}

/** What a fetch delivered. */
export interface MuseSourceResult {
  readonly title: string | null
  readonly episodeCount: number | null
  /** Episodes fetched and handed to `onEpisode`. */
  readonly fetched: number
  /** Episodes `have` reported as already held. */
  readonly held: number
  /** Requested episodes not delivered, in episode order. */
  readonly shortfalls: readonly MuseSourceShortfall[]
}

/** One danmaku entry; danmaku carry no sender. */
export interface MuseSourceDanmaku {
  /** Playback position in the episode, in milliseconds. */
  readonly offsetMs: number
  readonly text: string
  readonly likes: number
  readonly plusOnes: number
  readonly createdAt?: string | undefined
}

/** One episode's danmaku as the server read them. */
export interface MuseSourceDanmakuRead {
  readonly episode: number
  readonly ok: true
  /** The platform's own count of the episode's danmaku, when it gives one; it is usually far above what it hands out. */
  readonly total: number | null
  /** Pages read, each about 30 seconds of playback. */
  readonly pages: number
  /** Whether more pages were left unread at the configured bound. */
  readonly truncated: boolean
  readonly items: readonly MuseSourceDanmaku[]
}

/** Why the platform did not give one episode's danmaku. */
export interface MuseSourceDanmakuRefusal {
  readonly episode: number
  readonly ok: false
  readonly code: string
  /** Whether asking again later can succeed. */
  readonly retryable: boolean
}

/** The danmaku of one episode, or why the platform did not give them. */
export type MuseSourceDanmakuEpisode = MuseSourceDanmakuRead | MuseSourceDanmakuRefusal

/** Platform downloads and data through the server's source service, for the signed-in account. */
export interface MuseSource {
  /**
   * Whether the account is signed in and the service answers.
   * @param signal - Caller cancellation.
   * @returns False whenever a download through the service could not start now.
   */
  available(signal: AbortSignal): Promise<boolean>
  /**
   * Ask the service for episodes and fetch each one as soon as the server has stored it.
   * @param job - Work, episodes, quality and use.
   * @param control - Temporary directory and the caller's handlers.
   * @returns Counts and the episodes not delivered.
   */
  fetch(job: MuseSourceJob, control: MuseSourceControl): Promise<MuseSourceResult>
  /**
   * Read the danmaku of some episodes of one work; the server reads the platform and reuses recent answers.
   * @param request - Platform, work and episode numbers.
   * @param signal - Caller cancellation.
   * @returns One entry per requested episode, in the requested order.
   */
  danmaku(request: { readonly platform: 'hongguo'; readonly workId: string; readonly episodes: readonly number[] },
    signal: AbortSignal): Promise<readonly MuseSourceDanmakuEpisode[]>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    museSource: MuseSource
  }
}

/** Product origin, private session file, route prefix and validated limits. */
export interface MuseSourceOptions {
  readonly baseUrl: string
  readonly sessionFile: string
  /** Absolute route prefix joined to the account gateway origin. */
  readonly path: string
  /** Client label the service records with each request. */
  readonly client: string
  readonly requestTimeoutMs: number
  readonly pollIntervalMs: number
  /** Longest time polling may keep failing before a waiting fetch gives up. */
  readonly outageMs: number
  readonly maxReplyBytes: number
  readonly fileTimeoutMs: number
  readonly maxFileBytes: number
  readonly fetcher?: typeof fetch
}

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const positive = count.min(1)
const text = (max: number) => z.string().max(max)
const signedUrl = z.string().max(8192).refine((value) => {
  if (!URL.canParse(value)) return false
  const url = new URL(value)
  return url.protocol === 'https:' && url.username === '' && url.password === ''
})
const waiting = {
  episode: positive, attempts: count.optional(), code: text(64).nullable().optional(), retryAt: count.nullable().optional(),
}
const episodeState = z.discriminatedUnion('state', [
  z.object({ episode: positive, state: z.literal('ready'), bytes: positive, sha256: z.string().regex(/^[0-9a-f]{64}$/u),
    width: count.nullable(), height: count.nullable(), durationMs: count.nullable(), codec: text(64).nullable().optional(),
    url: signedUrl }),
  z.object({ state: z.literal('queued'), ...waiting }),
  z.object({ state: z.literal('running'), ...waiting }),
  z.object({ episode: positive, state: z.literal('failed'), code: text(64).nullable(), error: text(500).nullable() }),
  z.object({ episode: positive, state: z.literal('skipped') }),
  z.object({ episode: positive, state: z.literal('missing') }),
])
const description = z.object({
  id: z.string().regex(/^[0-9a-f-]{36}$/u), title: text(4096).nullable(), episodeCount: positive.nullable().optional(),
  episodes: z.array(episodeState).max(100_000),
})
const status = z.object({ enabled: z.boolean() })
const danmakuEntry = z.object({ offsetMs: count, text: text(400), likes: count, plusOnes: count, createdAt: text(64).optional() })
const danmakuAnswer = z.object({ episodes: z.array(z.discriminatedUnion('ok', [
  z.object({ episode: positive, ok: z.literal(true), total: count.nullable(), pages: count, truncated: z.boolean(),
    items: z.array(danmakuEntry).max(10_000) }),
  z.object({ episode: positive, ok: z.literal(false), code: text(64), retryable: z.boolean() }),
])).max(100) })
const refusal = z.object({ error: text(64), message: text(300) })

type Description = z.output<typeof description>
type EpisodeState = z.output<typeof episodeState>

/** Validate a service reply; a reply that does not match the expected fields is `invalid-response`. */
function parsed<Schema extends z.ZodType>(schema: Schema, value: unknown): z.output<Schema> {
  const result = schema.safeParse(value)
  if (!result.success) throw new MuseSourceError('invalid-response')
  return result.data
}

/**
 * Map a refused reply. Only the service's own `catalog-unavailable` answer means the platform catalog failed; any other
 * 502 or 503, such as the proxy's while the service restarts, means the service is briefly unavailable.
 */
function failure(status: number, write: boolean, error?: string): MuseSourceFailure {
  switch (status) {
    case 400: case 413: return 'invalid-input'
    case 401: return 'sign-in-required'
    case 502: return error === 'catalog-unavailable' ? 'catalog-unavailable' : 'service-unavailable'
    case 503: return 'service-unavailable'
    default: return write && status >= 500 ? 'unconfirmed' : 'unavailable'
  }
}

/** Polling failures that a short outage of the service explains. */
const transient = new Set<MuseSourceFailure>(['service-unavailable', 'unavailable', 'timeout', 'invalid-response'])

/** Owns account-token requests and file fetches until disposal has settled them. */
export class MuseSourceClient implements MuseSource {
  private readonly origin: string
  private readonly stop = new AbortController()
  private readonly pending = new Set<Promise<unknown>>()

  /** @param options - Product origin, private account file, route prefix and validated limits. */
  constructor(private readonly options: MuseSourceOptions) {
    this.origin = museGatewayOrigin(options.baseUrl)
  }

  async available(signal: AbortSignal): Promise<boolean> {
    try {
      return await this.track(signal, async (operation) => {
        const session = await this.session(operation)
        return parsed(status, await this.exchange(session, operation, '/status')).enabled
      })
    } catch (_error) {
      // Any failure means a download through the service cannot start now; the caller decides what to do instead.
      return false
    }
  }

  async fetch(job: MuseSourceJob, control: MuseSourceControl): Promise<MuseSourceResult> {
    return await this.track(control.signal, async (signal) => {
      const session = await this.session(signal)
      const body = JSON.stringify({ platform: job.platform, workId: job.workId, quality: job.quality, purpose: job.purpose,
        ...(job.episodes === undefined ? {} : { episodes: job.episodes }) })
      let current = parsed(description, await this.exchange(session, signal, '/downloads', body))
      await control.onStart?.({ title: current.title, episodeCount: current.episodeCount ?? null })
      const handled = new Set<number>()
      let fetched = 0, held = 0, outageSince: number | undefined
      for (;;) {
        for (const item of current.episodes) {
          if (item.state !== 'ready' || handled.has(item.episode)) continue
          handled.add(item.episode)
          const facts: MuseSourceEpisodeFacts = { index: item.episode, bytes: item.bytes, sha256: item.sha256, width: item.width,
            height: item.height, durationSeconds: item.durationMs === null ? null : item.durationMs / 1000, videoCodec: item.codec ?? null }
          if (await control.have?.(facts) === true) { held++; continue }
          const tempPath = join(control.tempDir, `${String(item.episode).padStart(4, '0')}.part`)
          await this.file(item.url, tempPath, facts, signal)
          await control.onEpisode({ ...facts, tempPath })
          fetched++
          await control.onProgress?.(progress(current, handled))
        }
        await control.onProgress?.(progress(current, handled))
        // Waiting ends when no episode is running or due. One that failed and waits for a retry later, or at a time the
        // service does not give, is reported instead.
        const soon = Date.now() + this.options.pollIntervalMs
        if (!current.episodes.some(item => item.state === 'running'
          || (item.state === 'queued' && (!(item.attempts ?? 0) || (item.retryAt ?? Infinity) <= soon)))) break
        await delay(this.options.pollIntervalMs, undefined, { signal })
        try {
          current = parsed(description, await this.exchange(session, signal, `/downloads/${current.id}`))
          outageSince = undefined
        } catch (error) {
          // Cancellation arrives as the transport's own abort error, never as a transient code.
          if (!(error instanceof MuseSourceError) || !transient.has(error.code)) throw error
          outageSince ??= Date.now()
          if (Date.now() - outageSince >= this.options.outageMs) throw error
        }
      }
      const shortfalls = current.episodes.flatMap(item => item.state === 'ready' || item.state === 'running' ? [] : [shortfall(item)])
      return { title: current.title, episodeCount: current.episodeCount ?? null, fetched, held, shortfalls }
    })
  }

  async danmaku(request: { readonly platform: 'hongguo'; readonly workId: string; readonly episodes: readonly number[] },
    signal: AbortSignal): Promise<readonly MuseSourceDanmakuEpisode[]> {
    return await this.track(signal, async (operation) => {
      const session = await this.session(operation)
      const query = new URLSearchParams({ platform: request.platform, workId: request.workId, episodes: request.episodes.join(',') })
      const answer = parsed(danmakuAnswer, await this.exchange(session, operation, `/danmaku?${query.toString()}`))
      if (answer.episodes.length !== request.episodes.length
        || answer.episodes.some((item, index) => item.episode !== request.episodes[index])) throw new MuseSourceError('invalid-response')
      return answer.episodes
    })
  }

  /** Abort active operations and wait for them to settle. */
  async dispose(): Promise<void> {
    this.stop.abort()
    await Promise.allSettled([...this.pending])
  }

  private async track<Result>(caller: AbortSignal, work: (signal: AbortSignal) => Promise<Result>): Promise<Result> {
    const signal = AbortSignal.any([this.stop.signal, caller])
    const operation = (async () => {
      try {
        signal.throwIfAborted()
        return await work(signal)
      } catch (error) {
        if (signal.aborted) throw new MuseSourceError('cancelled')
        throw error
      }
    })()
    this.pending.add(operation)
    try { return await operation }
    finally { this.pending.delete(operation) }
  }

  private async session(signal: AbortSignal): Promise<MuseStoredSession> {
    let session: MuseStoredSession | null
    try { session = await readMuseSession(this.options.sessionFile, this.origin) }
    catch (_error) { throw new MuseSourceError('unavailable') }
    signal.throwIfAborted()
    if (session === null) throw new MuseSourceError('sign-in-required')
    return session
  }

  private async assertCurrent(original: MuseStoredSession, signal: AbortSignal): Promise<void> {
    let current: MuseStoredSession | null
    try { current = await readMuseSession(this.options.sessionFile, this.origin) }
    catch (_error) { throw new MuseSourceError('account-changed') }
    signal.throwIfAborted()
    if (current?.revision !== original.revision) throw new MuseSourceError('account-changed')
  }

  private async exchange(original: MuseStoredSession, signal: AbortSignal, path: string, body?: string): Promise<unknown> {
    await this.assertCurrent(original, signal)
    const token = original.cookie.slice('__Host-muse='.length)
    const timeout = AbortSignal.timeout(this.options.requestTimeoutMs)
    let reply: { readonly ok: boolean; readonly status: number; readonly text: string }
    try {
      reply = await this.read(path, token, AbortSignal.any([signal, timeout]), body)
    } catch (error) {
      if (error instanceof MuseSourceError || signal.aborted) throw error
      throw new MuseSourceError(body !== undefined ? 'unconfirmed' : timeout.aborted ? 'timeout' : 'unavailable')
    }
    if (reply.text.includes(token)) throw new MuseSourceError('invalid-response')
    let value: unknown
    try { value = JSON.parse(reply.text) }
    catch (_error) { throw new MuseSourceError('invalid-response') }
    if (!reply.ok) {
      const said = refusal.safeParse(value)
      const code = failure(reply.status, body !== undefined, said.success ? said.data.error : undefined)
      throw new MuseSourceError(code, said.success && (code === 'invalid-input' || code === 'catalog-unavailable') ? said.data.message : undefined)
    }
    await this.assertCurrent(original, signal)
    return value
  }

  private async read(path: string, token: string, signal: AbortSignal,
    body?: string): Promise<{ ok: boolean; status: number; text: string }> {
    // Node fetch adds no Origin header; the token travels only in its own header and never in a URL.
    const response = await (this.options.fetcher ?? fetch)(new URL(`${this.options.path}${path}`, this.origin), {
      method: body === undefined ? 'GET' : 'POST', redirect: 'manual', signal,
      headers: { 'x-muse-account-token': token, 'x-muse-client': this.options.client, accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body }),
    })
    if (!/^application\/json\s*(?:;|$)/iu.test(response.headers.get('content-type') ?? '')) {
      await response.body?.cancel()
      throw new MuseSourceError(response.ok ? 'invalid-response' : failure(response.status, body !== undefined))
    }
    const reader = response.body?.getReader()
    if (reader === undefined) throw new MuseSourceError('invalid-response')
    const chunks: Uint8Array[] = []
    let bytes = 0
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      bytes += next.value.byteLength
      if (bytes > this.options.maxReplyBytes) {
        await reader.cancel()
        throw new MuseSourceError('invalid-response')
      }
      chunks.push(next.value)
    }
    let text: string
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes)) }
    catch (_error) { throw new MuseSourceError('invalid-response') }
    return { ok: response.status >= 200 && response.status <= 299, status: response.status, text }
  }

  /**
   * Fetch one signed storage link into a new file and check it against the service's size and SHA-256. The storage
   * host receives no Muse credential; a mismatching or interrupted file is deleted.
   */
  private async file(url: string, path: string, facts: MuseSourceEpisodeFacts, caller: AbortSignal): Promise<void> {
    if (facts.bytes > this.options.maxFileBytes) throw new MuseSourceError('file-too-large')
    const signal = AbortSignal.any([caller, AbortSignal.timeout(this.options.fileTimeoutMs)])
    let complete = false
    // The caller owns the temporary directory; a part left by an interrupted earlier fetch is replaced.
    await rm(path, { force: true })
    const file = await open(path, 'wx')
    try {
      let response: Response
      try { response = await (this.options.fetcher ?? fetch)(url, { redirect: 'error', signal }) }
      catch (_error) { caller.throwIfAborted(); throw new MuseSourceError('download-failed') }
      const body = response.body
      if (!response.ok || body === null) {
        await body?.cancel()
        throw new MuseSourceError('download-failed')
      }
      const hash = createHash('sha256')
      let bytes = 0
      const reader = body.getReader()
      try {
        for (;;) {
          const chunk = await reader.read().catch((_error: unknown) => { caller.throwIfAborted(); throw new MuseSourceError('download-failed') })
          if (chunk.done) break
          bytes += chunk.value.byteLength
          if (bytes > facts.bytes) throw new MuseSourceError('checksum-mismatch')
          hash.update(chunk.value)
          for (let offset = 0; offset < chunk.value.byteLength;) offset += (await file.write(chunk.value, offset)).bytesWritten
        }
      } finally {
        try { await reader.cancel() } catch (_error) { /* A failed transfer can reject cancellation after the original error. */ }
        reader.releaseLock()
      }
      if (bytes !== facts.bytes || hash.digest('hex') !== facts.sha256) throw new MuseSourceError('checksum-mismatch')
      complete = true
    } finally {
      await file.close()
      if (!complete) await rm(path, { force: true })
    }
  }
}

function progress(current: Description, handled: ReadonlySet<number>): MuseSourceProgress {
  let preparing = 0, failed = 0, skipped = 0
  for (const item of current.episodes) {
    if (item.state === 'queued' || item.state === 'running') preparing++
    else if (item.state === 'failed' || item.state === 'missing') failed++
    else if (item.state === 'skipped') skipped++
  }
  return { total: current.episodes.length, ready: handled.size, preparing, failed, skipped }
}

function shortfall(item: Exclude<EpisodeState, { state: 'ready' | 'running' }>): MuseSourceShortfall {
  switch (item.state) {
    case 'failed': return { episode: item.episode, kind: 'failed', code: item.code, reason: item.error, retryAt: null }
    case 'skipped': return { episode: item.episode, kind: 'skipped', code: null, reason: null, retryAt: null }
    case 'missing': return { episode: item.episode, kind: 'missing', code: null, reason: null, retryAt: null }
    case 'queued': return { episode: item.episode, kind: 'retry', code: item.code ?? null, reason: null, retryAt: item.retryAt ?? null }
    /* v8 ignore next -- the episode states form a closed union validated by the reply schema. */
    default: return assertNever(item, 'muse source episode state')
  }
}
