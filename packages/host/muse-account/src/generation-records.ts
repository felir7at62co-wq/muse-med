/**
 * The list of the signed-in account's image and video generations, read from the company console's copy of the
 * gateway's records. The console decides whose records the account may see; nothing here judges that. Rows carry
 * output references only. One job's live state and links to its outputs come from the gateway through
 * `MuseGenerationClient` (generation.ts).
 */
import { z } from 'zod'
import { generationProgressFields } from './generation.ts'
import { museSessionToken } from './session-cookie.ts'
import { museGatewayOrigin } from './gateway.ts'
import { readMuseAccountJson } from './account-details.ts'
import { museSessionIdentity, readMuseSession } from './session.ts'
import type { MuseGenerationRecords, MuseGenerationRecordsRequest } from './types.ts'

/** Fixed failures; response bodies and the account token are never retained. */
export type MuseGenerationRecordsFailure =
  | 'sign-in-required' | 'forbidden' | 'cursor-mismatch' | 'not-offered' | 'invalid-response' | 'timeout' | 'unavailable'

/** Coded records failure; `reason` is the console's own sentence for the reader where it gave one. */
export class MuseGenerationRecordsError extends Error {
  /**
   * @param code - Fixed failure category.
   * @param reason - The console's short Chinese sentence, when it gave one.
   */
  constructor(readonly code: MuseGenerationRecordsFailure, readonly reason?: string) {
    super(`Muse generation records: ${code}`)
  }
}

/** Product origin, private session file, console route prefix and request deadline. */
export interface MuseGenerationRecordsOptions {
  readonly baseUrl: string
  readonly sessionFile: string
  /** Absolute console route prefix joined to the gateway origin, ending before `/generations`. */
  readonly consolePath: string
  readonly requestTimeoutMs: number
  readonly fetcher?: typeof fetch
}

/** Job states the console reports. */
const GENERATION_STATES = ['queued', 'running', 'done', 'failed', 'canceled', 'uncertain'] as const

const text = (max: number) => z.string().max(max)
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const when = z.union([z.string().max(40), z.number().int().nonnegative()]).nullable()
const output = z.object({
  ref: text(200), type: z.enum(['image', 'video', 'audio']),
  w: count.nullish(), h: count.nullish(), sec: z.number().nonnegative().nullish(),
  thumb: z.boolean().nullish(), adopted: z.boolean().nullish(),
})
const row = z.object({
  ...generationProgressFields,
  id: text(120), kind: text(40), status: z.enum(GENERATION_STATES),
  who: z.object({ account: text(120), name: text(120) }).nullish(),
  project: text(200).nullish(), purpose: text(40).nullish(), episode: count.nullish(),
  model: text(200).nullish(), prompt_preview: text(600).nullish(),
  startedAt: when.optional(), finishedAt: when.optional(),
  cost: z.object({ fen: count.nullable(), state: z.enum(['exact', 'estimated', 'unpriced']), records: count.nullish() }).nullish(),
  outputs: z.array(output).max(50).default([]), moreOutputs: count.nullish(),
  error: z.object({ kind: text(60), text: text(400) }).nullish(),
})
const page = z.object({
  items: z.array(row).max(50),
  next: text(512).nullable(),
  window: z.object({ from: when, to: when }).nullish(),
})
function failure(status: number): MuseGenerationRecordsFailure {
  switch (status) {
    case 401: return 'sign-in-required'
    case 403: return 'forbidden'
    case 404: case 502: case 503: return 'not-offered'
    default: return 'unavailable'
  }
}

// The server's sentence for the reader, never anything that holds the token.
async function reasonOf(response: Response, token: string): Promise<{ code?: string; reason?: string }> {
  try {
    const value = await readMuseAccountJson(response) as { code?: unknown; reason?: unknown } | null
    const said = typeof value?.reason === 'string' ? value.reason : undefined
    const reason = said !== undefined && said.length <= 200 && !said.includes(token) ? said : undefined
    return { ...(typeof value?.code === 'string' ? { code: value.code } : {}), ...(reason === undefined ? {} : { reason }) }
  } catch (_error) {
    // A refusal without a JSON body has only its status.
    return {}
  }
}

/** Reads of generation records as the account whose Muse login is saved on this computer. */
export class MuseGenerationRecordsClient {
  private readonly origin: string
  private readonly stop = new AbortController()

  /** @param options - Product origin, private account file, console route prefix and request deadline. */
  constructor(private readonly options: MuseGenerationRecordsOptions) {
    this.origin = museGatewayOrigin(options.baseUrl)
  }

  /**
   * One page of generation records, newest first, from the console's copy of the gateway's records.
   * @param request - Filters, and the previous page's cursor.
   * @param fingerprint - Expected login in history mode. Other Hosts use the current login.
   * @param signal - History lifetime. Without it the caller uses the original client lifetime and timeout.
   * @returns Rows with output references only, the next page's cursor, and the time range read.
   */
  async records(request: MuseGenerationRecordsRequest, fingerprint?: string, signal?: AbortSignal): Promise<MuseGenerationRecords> {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(request)) if (value !== undefined && value !== '') query.set(key, String(value))
    const found = query.size === 0 ? '' : `?${query}`
    return page.parse(await this.read(`${this.options.consolePath}/generations${found}`, fingerprint, signal))
  }

  /** Abort requests still running. */
  dispose(): void {
    this.stop.abort()
  }

  private async read(path: string, fingerprint?: string, signal?: AbortSignal): Promise<unknown> {
    let session
    try { session = await readMuseSession(this.options.sessionFile, this.origin) }
    catch (_error) { throw new MuseGenerationRecordsError('unavailable') }
    if (session === null) throw new MuseGenerationRecordsError('sign-in-required')
    if (fingerprint !== undefined && museSessionIdentity(session) !== fingerprint) throw new MuseGenerationRecordsError('forbidden')
    const token = museSessionToken(session.cookie)
    const timeout = AbortSignal.timeout(this.options.requestTimeoutMs)
    try {
      // Node fetch adds no Origin header, which the console refuses on account-token requests.
      const response = await (this.options.fetcher ?? fetch)(new URL(path, this.origin), {
        redirect: 'manual', signal: AbortSignal.any([this.stop.signal, timeout, ...(signal ? [signal] : [])]),
        headers: { 'x-muse-account-token': token, accept: 'application/json' },
      })
      if (!response.ok) {
        const { code, reason } = await reasonOf(response, token)
        const refused = response.status === 400 && code === 'cursor_mismatch' ? 'cursor-mismatch' : failure(response.status)
        throw new MuseGenerationRecordsError(refused, reason)
      }
      if (response.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') {
        await response.body?.cancel()
        throw new MuseGenerationRecordsError('invalid-response')
      }
      const value = await readMuseAccountJson(response)
      if (JSON.stringify(value).includes(token)) throw new MuseGenerationRecordsError('invalid-response')
      return value
    } catch (error) {
      if (error instanceof MuseGenerationRecordsError) throw error
      throw new MuseGenerationRecordsError(timeout.aborted ? 'timeout' : 'unavailable')
    }
  }
}

/**
 * Read a reply schema failure as a coded failure.
 * @param error - Thrown value from a client call.
 * @returns The coded failure.
 */
export function museGenerationRecordsFailure(error: unknown): MuseGenerationRecordsError {
  if (error instanceof MuseGenerationRecordsError) return error
  if (error instanceof z.ZodError) return new MuseGenerationRecordsError('invalid-response')
  return new MuseGenerationRecordsError('unavailable')
}
