/** Read-only company systems, people, spend and generation records, authorized by the signed-in administrator's Muse account. */
import { z } from 'zod'
import { museGatewayOrigin } from './gateway.ts'
import { readMuseAccountJson } from './account-details.ts'
import { readMuseSession } from './session.ts'
import type {
  MuseAdminPeople, MuseAdminRecords, MuseAdminRecordsRequest, MuseAdminSpend, MuseAdminSpendRequest, MuseAdminSystems,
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
const money = z.number().nonnegative()
const instant = z.number().int().nonnegative()
const answered = z.object({ version: z.literal(1), at: instant })
const exported = answered.extend({ exportedAt: instant.nullable() })
const systems = exported.extend({
  services: z.array(z.object({
    id: z.string().max(40), name: label, state: z.string().max(64), since: z.string().max(64).nullable(),
    restarts: count.nullable(), version: label.nullable(),
  })).max(40),
  routes: z.array(z.object({ provider: label, requests: count, people: count, failed: count, averageMs: count.nullable() })).max(500),
})
const device = z.object({
  name: label, role: z.string().max(40), platform: label.nullable(), botStatus: z.string().max(40),
  mainBot: label.nullable(), activeTasks: count,
})
const person = z.object({
  id: z.string().max(64), name: label, department: label.nullable(), admin: z.boolean(), disabled: z.boolean(),
  requestsToday: count.nullable(),
  devices: z.array(device).max(100),
})
const people = answered.extend({
  organization: z.string().max(40), departments: z.array(z.object({ id: z.string().max(256), name: label })).max(5000),
  total: count, online: count, members: z.array(person).max(20_000),
})
const spend = exported.extend({
  range: z.enum(['month', 'last', '7d', '30d']), group: z.enum(['department', 'person', 'model']),
  totals: z.object({ requests: count, people: count, failed: count, yuan: money, unpricedRequests: count }),
  days: z.array(z.object({ dayStart: instant, requests: count, yuan: money })).max(400),
  ranking: z.array(z.object({ key: label, label, sub: label, requests: count, yuan: money })).max(200), ranked: count,
})
const records = exported.extend({
  range: z.enum(['today', '7d', '30d']),
  rows: z.array(z.object({
    id: z.string().max(200), startedAt: instant, name: label, department: label, provider: label, model: label,
    state: z.string().max(40).nullable(),
    httpStatus: count.nullable(), inputTokens: count.nullable(), cacheReadTokens: count.nullable(), outputTokens: count.nullable(),
    durationMs: z.number().nullable(), yuan: money.nullable(),
  })).max(200),
  next: z.string().max(256).nullable(),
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
   * Company accounts with their department, role, and connected computers.
   * @returns Every account the gateway lets this administrator see.
   */
  async people(): Promise<MuseAdminPeople> {
    return people.parse(await this.read('/people'))
  }

  /**
   * Estimated spend for one range, ranked by department, person or model.
   * @param request - Range and ranked dimension.
   * @returns Totals, one entry per day and the largest rows.
   */
  async spend(request: MuseAdminSpendRequest): Promise<MuseAdminSpend> {
    return spend.parse(await this.read(`/spend?${new URLSearchParams({ range: request.range, group: request.group })}`))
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
    const token = session.cookie.slice('__Host-muse='.length)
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
