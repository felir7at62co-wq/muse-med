/** Full administrator grants and removals through the account gateway, as the administrator signed in to Muse on this computer. */
import { z } from 'zod'
import { museSessionToken } from './session-cookie.ts'
import { museGatewayOrigin } from './gateway.ts'
import { readMuseAccountJson } from './account-details.ts'
import { readMuseSession } from './session.ts'
import type {
  MuseAdministratorChange, MuseAdministratorChangeRequest, MuseAdministratorConfirmRequest, MuseAdministratorConfirmation,
  MuseAdministrators,
} from './types.ts'

/** Fixed failures; gateway response bodies, the account token and the administrator password are never retained. */
export type MuseAdministratorFailure =
  | 'sign-in-required' | 'administrator-required' | 'not-configured' | 'password-incorrect' | 'password-locked' | 'confirmation-expired'
  | 'role-changed' | 'own-role' | 'owner-protected' | 'last-administrator' | 'company-sign-in-required' | 'account-disabled'
  | 'account-not-found' | 'record-unavailable' | 'rate-limited' | 'invalid-response' | 'timeout' | 'unavailable'

/** Coded administrator-change failure. */
export class MuseAdministratorError extends Error {
  /** @param code - Fixed failure category shown to the administrator. */
  constructor(readonly code: MuseAdministratorFailure) {
    super(`Muse administrators: ${code}`)
  }
}

/** Product origin, private session file and request deadline. */
export interface MuseAdministratorsOptions {
  readonly baseUrl: string
  readonly sessionFile: string
  readonly requestTimeoutMs: number
  readonly fetcher?: typeof fetch
}

const PATH = '/api/muse/administrators'
const GATEWAY_CODES: Readonly<Record<string, MuseAdministratorFailure>> = {
  account_session_expired: 'sign-in-required', administrator_required: 'administrator-required', host_token_required: 'administrator-required',
  not_configured: 'not-configured', owner_not_configured: 'not-configured', password_incorrect: 'password-incorrect',
  password_locked: 'password-locked', confirmation_expired: 'confirmation-expired', role_changed: 'role-changed', own_role: 'own-role',
  owner_protected: 'owner-protected', last_administrator: 'last-administrator', feishu_company_required: 'company-sign-in-required',
  account_disabled: 'account-disabled', account_not_found: 'account-not-found', record_unavailable: 'record-unavailable',
  rate_limited: 'rate-limited',
}
const id = z.string().regex(/^[a-f0-9]{16}$/u)
const label = z.string().max(4096)
const listed = z.object({
  version: z.literal(1), self: id, ownerId: id.nullable(), available: z.boolean(),
  administrators: z.array(z.object({ id, name: label })).max(20_000),
})
const prepared = z.object({
  version: z.literal(1), confirmation: z.string().regex(/^[a-f0-9]{48}$/u), expiresAt: z.number().int().nonnegative(), to: z.boolean(),
  account: z.object({
    id, name: label, admin: z.boolean(), disabled: z.boolean(), createdAt: z.string().max(64), lastLoginAt: z.string().max(64).nullable(),
    departments: z.array(label).max(100),
  }),
})
const changed = z.object({ version: z.literal(1), account: z.object({ id, admin: z.boolean() }) })
const refusal = z.object({ error: z.object({ code: z.string().max(64) }) })

/** Administrator list, prepared confirmations and confirmed changes as the administrator whose Muse login is saved on this computer. */
export class MuseAdministratorsClient {
  private readonly origin: string
  private readonly stop = new AbortController()

  /** @param options - Product origin, private account file and request deadline. */
  constructor(private readonly options: MuseAdministratorsOptions) {
    this.origin = museGatewayOrigin(options.baseUrl)
  }

  /**
   * The enabled full administrators and whether this gateway can grant or remove the role.
   * @returns The list, the signed-in account, the owner account, and availability.
   */
  async list(): Promise<MuseAdministrators> {
    const { version: _version, ...value } = listed.parse(await this.request('GET', ''))
    return value
  }

  /**
   * Ask the gateway for a one-time, two-minute confirmation of one role change; nothing changes yet.
   * @param request - The account, the role it should have, and the role the page showed.
   * @returns The confirmation and the account it names, for the administrator to check.
   */
  async prepare(request: MuseAdministratorChangeRequest): Promise<MuseAdministratorConfirmation> {
    const { version: _version, ...value } = prepared.parse(await this.request('POST', '/prepare', { id: request.id, admin: request.admin, expected: request.expected }))
    return value
  }

  /**
   * Make the prepared change with the administrator password. The confirmation is spent by any attempt.
   * @param request - The confirmation and the administrator password, sent once and kept nowhere.
   * @returns The account and its role after the change.
   */
  async confirm(request: MuseAdministratorConfirmRequest): Promise<MuseAdministratorChange> {
    return changed.parse(await this.request('POST', '/confirm', { confirmation: request.confirmation, password: request.password })).account
  }

  /** Abort requests still running. */
  dispose(): void {
    this.stop.abort()
  }

  private async request(method: 'GET' | 'POST', path: string, body?: object): Promise<unknown> {
    let session
    try { session = await readMuseSession(this.options.sessionFile, this.origin) }
    catch (_error) { throw new MuseAdministratorError('unavailable') }
    if (session === null) throw new MuseAdministratorError('sign-in-required')
    const token = museSessionToken(session.cookie)
    const timeout = AbortSignal.timeout(this.options.requestTimeoutMs)
    try {
      // The gateway requires its own Origin on a POST and the account token as a Bearer credential, never the cookie.
      const response = await (this.options.fetcher ?? fetch)(new URL(PATH + path, this.origin), {
        method, redirect: 'manual', signal: AbortSignal.any([this.stop.signal, timeout]),
        headers: { authorization: `Bearer ${token}`, accept: 'application/json',
          ...(body === undefined ? {} : { origin: this.origin, 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      if (response.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') {
        await response.body?.cancel()
        throw new MuseAdministratorError(response.ok ? 'invalid-response' : response.status === 401 ? 'sign-in-required' : 'unavailable')
      }
      const value = await readMuseAccountJson(response)
      if (JSON.stringify(value).includes(token)) throw new MuseAdministratorError('invalid-response')
      if (!response.ok) {
        const parsed = refusal.safeParse(value)
        throw new MuseAdministratorError(parsed.success ? GATEWAY_CODES[parsed.data.error.code] ?? 'unavailable' : 'unavailable')
      }
      return value
    } catch (error) {
      if (error instanceof MuseAdministratorError) throw error
      throw new MuseAdministratorError(timeout.aborted ? 'timeout' : 'unavailable')
    }
  }
}

/**
 * Read any failure from a client call as a coded failure.
 * @param error - Thrown value from a client call.
 * @returns The coded failure for the administrator.
 */
export function museAdministratorFailure(error: unknown): MuseAdministratorError {
  if (error instanceof MuseAdministratorError) return error
  if (error instanceof z.ZodError) return new MuseAdministratorError('invalid-response')
  return new MuseAdministratorError('unavailable')
}
