/** Read-only company systems, people, usage and model-request records, authorized by the signed-in administrator's Muse account. */
import { z } from 'zod'
import { museSessionToken } from './session-cookie.ts'
import { museGatewayOrigin } from './gateway.ts'
import { readMuseAccountJson } from './account-details.ts'
import { readMuseSession } from './session.ts'
import type {
  MuseAdminPeople, MuseAdminRecords, MuseAdminRecordsRequest, MuseAdminSystems, MuseAdminUsage, MuseAdminUsageRequest,
} from './types.ts'

/** Fixed failures; console response bodies and the account token are never retained. */
export type MuseAdminFailure =
  | 'sign-in-required' | 'administrator-required' | 'console-unavailable' | 'invalid-response' | 'timeout' | 'unavailable'

/** Coded company-console failure. */
export class MuseAdminError extends Error {
  /** @param code - Fixed failure category shown to the administrator. */
  constructor(readonly code: MuseAdminFailure) {
    super(`Muse admin console: ${code}`)
  }
}

/** Product origin, private session file, console route prefix and request deadline. */
export interface MuseAdminConsoleOptions {
  readonly baseUrl: string
  readonly sessionFile: string
  /** Absolute route prefix joined to the account gateway origin, ending before the view name. */
  readonly path: string
  readonly requestTimeoutMs: number
  readonly fetcher?: typeof fetch
}

const label = z.string().max(4096)
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const fen = z.number().nonnegative()
const instant = z.number().int().nonnegative()
/** Every console answer carries its format version and the time it was made. */
const answered = z.object({ version: z.literal(2), at: instant })
const systems = answered.extend({
  services: z.array(z.object({
    id: z.string().max(40), name: label, state: z.string().max(64), since: z.string().max(64).nullable(),
    restarts: count.nullable(), version: label.nullable(),
  })).max(40),
  routes: z.array(z.object({ provider: label, requests: count, people: count, failed: count, averageMs: count.nullable() })).max(500),
})
const people = answered.extend({
  organizationAt: instant.nullable(),
  members: z.array(z.object({
    id: z.string().max(64), name: label, department: label, disabled: z.boolean(), lead: z.array(z.string().max(64)).max(200),
  })).max(20_000),
})
const usage = answered.extend({
  range: z.enum(['today', '7d', 'month', 'last']),
  scope: z.object({ role: z.enum(['owner', 'admin', 'lead']), everyone: z.boolean() }),
  totals: z.object({
    tokens: z.object({ input: count, output: count, cacheRead: count }), chatCalls: count,
    imageFen: fen, videoFen: fen, images: count, videos: count, unpriced: count, totalFen: fen,
  }),
  series: z.array(z.object({ dayStart: instant, tokens: count, image: fen, video: fen })).max(400),
  people: z.array(z.object({
    account: z.string().max(64), name: label, department: label, tokens: count, calls: count,
    split: z.object({ image: fen, video: fen }), totalFen: fen, images: count, videos: count, unpriced: count,
  })).max(20_000),
  models: z.array(z.union([
    z.object({ kind: z.literal('language'), provider: label, model: label, tokens: count, count }),
    z.object({ kind: z.enum(['image', 'video']), provider: label, model: label, fen, count, unit: z.string().max(8), unpriced: count }),
  ])).max(2000),
  mediaConnected: z.boolean(),
  exportedAt: instant.nullable(),
  // A ledger answer this reader cannot use reads as none rather than failing the usage figures it rides on.
  ledger: z.object({
    error: z.string().max(400).nullable(),
    services: z.array(z.object({ key: z.string().max(64), fen: z.number() })).max(64),
  }).optional().catch(undefined),
})
const records = answered.extend({
  range: z.enum(['today', '7d', '30d']),
  rows: z.array(z.object({
    id: z.string().max(200), startedAt: instant, name: label, department: label, provider: label, model: label,
    state: z.string().max(40).nullable(),
    httpStatus: count.nullable(), inputTokens: count.nullable(), cacheReadTokens: count.nullable(), outputTokens: count.nullable(),
    durationMs: z.number().nullable(),
  })).max(200),
  next: z.string().max(256).nullable(),
  exportedAt: instant.nullable(),
})

function failure(status: number): MuseAdminFailure {
  switch (status) {
    case 401: return 'sign-in-required'
    case 403: return 'administrator-required'
    case 404: case 502: case 503: return 'console-unavailable'
    default: return 'unavailable'
  }
}

/** Reads of the company console as the administrator whose Muse login is saved on this computer. */
export class MuseAdminConsoleClient {
  private readonly origin: string
  private readonly stop = new AbortController()

  /** @param options - Product origin, private account file, route prefix and request deadline. */
  constructor(private readonly options: MuseAdminConsoleOptions) {
    this.origin = museGatewayOrigin(options.baseUrl)
  }

  /**
   * The state of every watched company service and the last 24 hours of each model route.
   * @returns Services with their start time and release, and route volume, failures and latency.
   */
  async systems(): Promise<MuseAdminSystems> {
    return systems.parse(await this.read('/systems'))
  }

  /**
   * Company accounts with their department and the leads who manage them.
   * @returns Every account the console lets this administrator see.
   */
  async people(): Promise<MuseAdminPeople> {
    return people.parse(await this.read('/people'))
  }

  /**
   * Usage for one range: chat in tokens, paid image and video generation in fen.
   * @param request - Range.
   * @returns Totals, one entry per day, one row per person and one per model.
   */
  async usage(request: MuseAdminUsageRequest): Promise<MuseAdminUsage> {
    return usage.parse(await this.read(`/usage?${new URLSearchParams({ range: request.range })}`))
  }

  /**
   * One page of model requests, newest first.
   * @param request - Range, optional filters and the cursor of the previous page.
   * @returns Request metadata without prompts or results, and the next page's cursor.
   */
  async records(request: MuseAdminRecordsRequest): Promise<MuseAdminRecords> {
    const query = new URLSearchParams({ range: request.range, limit: String(request.limit) })
    for (const key of ['account', 'department', 'provider', 'model', 'status', 'before'] as const) {
      const value = request[key]
      if (value !== undefined && value !== '') query.set(key, value)
    }
    return records.parse(await this.read(`/records?${query}`))
  }

  /** Abort requests still running. */
  dispose(): void {
    this.stop.abort()
  }

  private async read(path: string): Promise<unknown> {
    let session
    try { session = await readMuseSession(this.options.sessionFile, this.origin) }
    catch (_error) { throw new MuseAdminError('unavailable') }
    if (session === null) throw new MuseAdminError('sign-in-required')
    const token = museSessionToken(session.cookie)
    const timeout = AbortSignal.timeout(this.options.requestTimeoutMs)
    try {
      // Node fetch adds no Origin header; the console refuses account-token requests that carry one.
      const response = await (this.options.fetcher ?? fetch)(new URL(`${this.options.path}${path}`, this.origin), {
        redirect: 'manual', signal: AbortSignal.any([this.stop.signal, timeout]),
        headers: { 'x-muse-account-token': token, accept: 'application/json' },
      })
      if (!response.ok || response.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') {
        await response.body?.cancel()
        throw new MuseAdminError(response.ok ? 'invalid-response' : failure(response.status))
      }
      const value = await readMuseAccountJson(response)
      if (JSON.stringify(value).includes(token)) throw new MuseAdminError('invalid-response')
      return value
    } catch (error) {
      if (error instanceof MuseAdminError) throw error
      throw new MuseAdminError(timeout.aborted ? 'timeout' : 'unavailable')
    }
  }
}

/**
 * Read a console reply schema failure as a coded failure.
 * @param error - Thrown value from a client call.
 * @returns The coded failure for the administrator.
 */
export function museAdminFailure(error: unknown): MuseAdminError {
  if (error instanceof MuseAdminError) return error
  if (error instanceof z.ZodError) return new MuseAdminError('invalid-response')
  return new MuseAdminError('unavailable')
}
