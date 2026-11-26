/** Current-login transport for paid generation relayed by the Muse gateway; no supplier or storage credential reaches the Host. */
import { brandString } from '@deepseek-ai/dsh-brand'
import { z } from 'zod'
import { museGatewayOrigin } from './gateway.ts'
import { readMuseSession } from './session.ts'
import type {
  MuseGenerationFailure, MuseGenerationJob, MuseGenerationJobId, MuseGenerationKind, MuseGenerationListQuery,
  MuseGenerationMediaLink, MuseGenerationMediaType, MuseGenerationOptions, MuseGenerationPage, MuseGenerationQuote,
  MuseGenerationReceipt, MuseGenerationRef, MuseGenerationRequestId, MuseGenerationRequests,
} from './generation-types.ts'

/** Gateway job IDs and storage references are short opaque tokens. */
const token = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u
const jobId = z.string().regex(token).transform(value => brandString<MuseGenerationJobId>(value))
const requestId = z.string().regex(token).transform(value => brandString<MuseGenerationRequestId>(value))
const ref = z.string().regex(token).transform(value => brandString<MuseGenerationRef>(value))
const state = z.enum(['queued', 'running', 'done', 'failed', 'canceled', 'uncertain'])
const kind = z.enum(['image', 'video', 'upscale', 'erase'])
const mediaType = z.enum(['image', 'video'])
const positive = z.number().positive()
/** Signed storage links are HTTPS only. */
const https = z.string().max(8192).refine(value => value.startsWith('https://') && URL.canParse(value))
const fen = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable()
const text = (max: number) => z.string().max(max)
const output = z.object({ ref, type: mediaType, w: positive.optional(), h: positive.optional(), sec: positive.optional() })
const job = z.object({
  job_id: jobId, request_id: requestId.optional(), kind, state,
  progress: z.number().min(0).max(1).optional(),
  error: z.object({ kind: text(64), text: text(160) }).optional(),
  outputs: z.array(output).max(64).default([]),
  prompt: text(500).optional(), prompt_preview: text(120).optional(), model: text(200).optional(), project: text(100).optional(),
  cost: z.object({ fen, state: z.enum(['exact', 'estimated', 'unpriced']) }).optional(),
  started_at: text(64).optional(), finished_at: text(64).optional(),
}).transform(({ prompt_preview, ...rest }) => ({ ...rest,
  ...(rest.prompt === undefined && prompt_preview !== undefined ? { prompt: prompt_preview } : {}) }))
const receipt = z.object({ job_id: jobId, request_id: requestId, state })
const quote = z.object({ fen, basis: text(500) })
const page = z.object({ items: z.array(job).max(50), next: z.string().max(4096).nullable() })
const upload = z.object({
  ref, put_url: https,
  headers: z.record(z.string().max(256), z.string().max(4096)).default({}), expires_at: z.number().positive(),
})
const media = z.object({ items: z.array(z.union([
  z.object({ ref, ok: z.literal(true), url: https,
    expires_at: z.number().positive(), kind: mediaType, mime: text(128).optional(), bytes: z.number().int().positive().optional() }),
  z.object({ ref, ok: z.literal(false), code: text(32), reason: text(200).optional() }),
])).max(120) })
const failure = z.object({ code: z.string().max(64).optional(), reason: z.string().max(400).optional() })

/** Gateway refusal codes mapped to product failures; unknown codes are not trusted. */
const REFUSALS: Readonly<Record<string, MuseGenerationFailure>> = {
  quota_exhausted: 'quota-exhausted', upstream_unavailable: 'upstream-unavailable', request_conflict: 'request-conflict',
  forbidden: 'forbidden', not_found: 'not-found', not_ready: 'not-ready', gone: 'gone', invalid_request: 'invalid-input',
}

/** Fixed generation failure; the gateway's short reason is kept only for codes it owns. */
export class MuseGenerationError extends Error {
  /**
   * @param code - Safe product failure.
   * @param reason - Gateway sentence for a known refusal, at most 160 characters.
   * @param retryAfter - Optional server delay in seconds.
   */
  constructor(readonly code: MuseGenerationFailure, readonly reason?: string, readonly retryAfter?: number) {
    super(`Muse generation: ${code}`)
  }
}

function retryAfter(response: Response): number | undefined {
  const header = response.headers.get('retry-after')
  if (header === null || !/^\d+$/u.test(header)) return undefined
  const seconds = Number(header)
  return Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 86_400 ? seconds : undefined
}

async function cancelBody(response: Response | undefined): Promise<void> {
  if (response?.body == null || response.bodyUsed) return
  try { await response.body.cancel() }
  catch (_error) { /* The transport may have already errored its aborted body. */ }
}

/** Read one complete JSON reply within the byte limit. */
async function bounded(response: Response, maxBytes: number): Promise<unknown> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) throw new MuseGenerationError('invalid-response')
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.byteLength > maxBytes) throw new MuseGenerationError('invalid-response')
  try { return JSON.parse(new TextDecoder().decode(bytes)) }
  catch (_error) { throw new MuseGenerationError('invalid-response') }
}

/** Submission, query and signing requests made with the current private Muse login. */
export class MuseGenerationClient {
  private readonly origin: string

  /** @param options - Gateway origin, private session file and transport limits. */
  constructor(private readonly options: MuseGenerationOptions) {
    this.origin = museGatewayOrigin(options.baseUrl)
  }

  private async refusal(response: Response, maxBytes: number): Promise<MuseGenerationError> {
    let body: z.infer<typeof failure> = {}
    try { body = failure.parse(await bounded(response, maxBytes)) }
    catch (_error) { /* A body without the gateway's fields is an unknown refusal. */ }
    const known = body.code === undefined ? undefined : REFUSALS[body.code]
    const reason = known === undefined || body.reason === undefined ? undefined : body.reason.slice(0, 160)
    if (response.status === 429) return new MuseGenerationError('rate-limited', reason, retryAfter(response))
    if (known !== undefined) return new MuseGenerationError(known, reason, retryAfter(response))
    if (response.status === 402) return new MuseGenerationError('quota-exhausted')
    if (response.status === 400 || response.status === 422) return new MuseGenerationError('invalid-input')
    if (response.status === 403) return new MuseGenerationError('forbidden')
    if (response.status === 404 || response.status === 405) return new MuseGenerationError('server-not-configured')
    return new MuseGenerationError('unavailable', undefined, retryAfter(response))
  }

  /**
   * Send one authenticated JSON request.
   * @param paid - A paid submission: every transport or server failure after sending leaves acceptance unknown.
   */
  private async request<T>(method: 'GET' | 'POST', path: string, body: object | undefined, schema: z.ZodType<T>,
    signal: AbortSignal | undefined, paid = false): Promise<T> {
    signal?.throwIfAborted()
    const session = await readMuseSession(this.options.sessionFile, this.origin)
    signal?.throwIfAborted()
    if (session === null) throw new MuseGenerationError('sign-in-required')
    const ceiling = AbortSignal.timeout(this.options.requestTimeoutMs)
    const requestSignal = AbortSignal.any([ceiling, ...(signal === undefined ? [] : [signal])])
    let response: Response | undefined
    try {
      try {
        response = await (this.options.fetcher ?? fetch)(new URL(path, this.origin), {
          method, redirect: 'manual', signal: requestSignal,
          headers: { cookie: session.cookie, origin: this.origin, accept: 'application/json',
            ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
      } catch (_error) {
        signal?.throwIfAborted()
        throw new MuseGenerationError(paid ? 'uncertain' : 'unavailable')
      }
      if (response.status === 303 || response.status === 401) throw new MuseGenerationError('sign-in-required')
      if (!response.ok) {
        const refused = await this.refusal(response, this.options.maxReplyBytes)
        // Only a refusal the gateway names, or a client error, proves a paid submission was not accepted.
        if (paid && refused.code === 'unavailable' && response.status >= 500) throw new MuseGenerationError('uncertain')
        throw refused
      }
      const parsed = schema.safeParse(await bounded(response, this.options.maxReplyBytes))
      if (!parsed.success) throw new MuseGenerationError(paid ? 'uncertain' : 'invalid-response')
      return parsed.data
    } catch (error) {
      signal?.throwIfAborted()
      if (ceiling.aborted) throw new MuseGenerationError(paid ? 'uncertain' : 'unavailable')
      throw error
    } finally {
      await cancelBody(response)
    }
  }

  /**
   * Ask the price of one submission without spending.
   * @param operation - Paid operation.
   * @param body - The submission content; uploaded references may be omitted.
   * @param signal - Caller cancellation.
   * @returns Price in fen, or null when the gateway cannot price it.
   */
  async quote<K extends MuseGenerationKind>(operation: K, body: MuseGenerationRequests[K],
    signal?: AbortSignal): Promise<MuseGenerationQuote> {
    return await this.request('POST', `/api/muse/gen/${operation}/quote`, body, quote, signal)
  }

  /**
   * Make one billable submission under a stable key.
   * @param operation - Paid operation.
   * @param key - Stable request ID; the same key with identical content returns the original receipt.
   * @param body - The submission content.
   * @param carded - The owner confirmed this spend on the money card.
   * @param signal - Caller cancellation.
   * @returns The gateway receipt.
   * @throws {MuseGenerationError} `uncertain` when acceptance cannot be confirmed; resend the same key and content to read it.
   */
  async submit<K extends MuseGenerationKind>(operation: K, key: MuseGenerationRequestId, body: MuseGenerationRequests[K], carded: boolean,
    signal?: AbortSignal): Promise<MuseGenerationReceipt> {
    return await this.request('POST', `/api/muse/gen/${operation}`, { request_id: key, ...body, carded }, receipt, signal, true)
  }

  /**
   * Read one job; this never starts supplier work.
   * @param id - Gateway job ID.
   * @param signal - Caller cancellation.
   * @returns The job with its stored prompt head.
   */
  async job(id: MuseGenerationJobId, signal?: AbortSignal): Promise<MuseGenerationJob> {
    return await this.request('GET', `/api/muse/gen/jobs/${encodeURIComponent(id)}`, undefined, job, signal)
  }

  /**
   * Page through one person's jobs by time; the gateway enforces who may be read.
   * @param query - Filters and continuation cursor.
   * @param signal - Caller cancellation.
   * @returns Rows with prompt previews and the next cursor.
   */
  async list(query: MuseGenerationListQuery, signal?: AbortSignal): Promise<MuseGenerationPage> {
    const params = new URLSearchParams()
    for (const [name, value] of Object.entries(query)) if (value !== undefined) params.set(name, String(value))
    const suffix = params.size === 0 ? '' : `?${params.toString()}`
    return await this.request('GET', `/api/muse/gen/jobs${suffix}`, undefined, page, signal)
  }

  /**
   * Store one local file for use as a generation input. The signed upload URL stays inside this method.
   * @param file - The bytes, their media type, MIME type and SHA-256 digest.
   * @param signal - Caller cancellation.
   * @returns The storage reference to name in a request.
   */
  async upload(file: { readonly kind: MuseGenerationMediaType; readonly mime: string; readonly sha256: string; readonly body: Blob },
    signal?: AbortSignal): Promise<MuseGenerationRef> {
    const limit = file.kind === 'image' ? this.options.maxImageBytes : this.options.maxVideoBytes
    if (file.body.size > limit) throw new MuseGenerationError('file-too-large')
    const signed = await this.request('POST', '/api/muse/gen/upload',
      { kind: file.kind, mime: file.mime, bytes: file.body.size, sha256: file.sha256 }, upload, signal)
    const ceiling = AbortSignal.timeout(this.options.uploadTimeoutMs)
    let response: Response | undefined
    try {
      // The storage host receives no Muse cookie; the signature in the URL authorizes this one object.
      response = await (this.options.fetcher ?? fetch)(signed.put_url, {
        method: 'PUT', redirect: 'error', body: file.body, headers: signed.headers,
        signal: AbortSignal.any([ceiling, ...(signal === undefined ? [] : [signal])]),
      })
    } catch (_error) {
      signal?.throwIfAborted()
      throw new MuseGenerationError('upload-failed')
    } finally {
      await cancelBody(response)
    }
    if (!response.ok) throw new MuseGenerationError('upload-failed')
    return signed.ref
  }

  /**
   * Sign short-lived links for stored outputs the caller may read. Host-internal: links never reach a model or a log.
   * @param refs - Output references, at most 120.
   * @param signal - Caller cancellation.
   * @returns One entry per reference, in order: a link, or a failure code.
   */
  async media(refs: readonly MuseGenerationRef[],
    signal?: AbortSignal): Promise<Array<MuseGenerationMediaLink | { ref: MuseGenerationRef; code: string }>> {
    if (refs.length === 0) return []
    if (refs.length > 120) throw new MuseGenerationError('invalid-input')
    const signed = await this.request('POST', '/api/muse/gen/media', { refs, size: 'full' }, media, signal)
    if (signed.items.length !== refs.length || signed.items.some((item, index) => item.ref !== refs[index])) {
      throw new MuseGenerationError('invalid-response')
    }
    return signed.items.map(item => item.ok
      ? { ref: item.ref, url: item.url, expires_at: item.expires_at, kind: item.kind,
        ...(item.mime === undefined ? {} : { mime: item.mime }), ...(item.bytes === undefined ? {} : { bytes: item.bytes }) }
      : { ref: item.ref, code: item.code })
  }
}
