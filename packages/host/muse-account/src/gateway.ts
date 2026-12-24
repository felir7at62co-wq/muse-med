/** HTTP adapter for the MUSE account gateway. Credentials stay in request bodies. */
import { issuedMuseSessionCookie } from './session-cookie.ts'
import type { MuseAccountComputers, MuseAccountDetails, MuseAccountDetailsRequest, MuseAccountRelayDetails, MuseAccountRelayUsage } from './types.ts'
import { readMuseAccountComputers } from './account-computers.ts'
import { readMuseAccountDetails, readMuseAccountProfile } from './account-details.ts'
import { museAccountRelayQuery, probeMuseAccountRelayIdentity, readMuseAccountRelayIdentity, readMuseAccountRelayUsage } from './account-relay-details.ts'
import { readMuseAccountRelayWorkbench } from './account-history.ts'

/** Stable failure classes that can cross the authenticated Remote interface. */
export type MuseGatewayFailure =
  | 'invalid-credentials'
  | 'username-taken'
  | 'rate-limited'
  | 'registration-disabled'
  | 'account-not-allowed'
  | 'gateway-unavailable'
  | 'gateway-rejected'
  | 'unsupported-period'

/** Gateway failure without response bodies or credential-bearing request data. */
export class MuseGatewayError extends Error {
  constructor(readonly code: MuseGatewayFailure) {
    super(`MUSE account gateway: ${code}`)
    this.name = 'MuseGatewayError'
  }
}

/** Statuses the reverse proxy answers while the gateway behind it is restarting, stopped or too slow. */
const UNREACHABLE_STATUSES: ReadonlySet<number> = new Set([502, 503, 504])

/**
 * Classify a gateway HTTP status that the calling operation does not handle itself.
 * @param status - Response status.
 * @returns `gateway-unavailable` for 502, 503 and 504, which a caller may retry; `gateway-rejected` for every other status.
 */
export function museGatewayStatusFailure(status: number): MuseGatewayError {
  return new MuseGatewayError(UNREACHABLE_STATUSES.has(status) ? 'gateway-unavailable' : 'gateway-rejected')
}

/** Gateway fields the account UI may report. */
export interface MuseAccountIdentity {
  readonly username: string
  /** Stable 16-hex gateway account id; used only for the host account pin and never sent over Remote. */
  readonly accountId?: string
  readonly environment?: string
  readonly workspaceLabel?: string
  readonly admin?: boolean
  readonly adminUrl?: string
}

/** Network operations over one configured MUSE origin. */
export interface MuseAccountGateway {
  signIn(username: string, password: string): Promise<string>
  register(username: string, password: string): Promise<string>
  identity(cookie: string): Promise<MuseAccountIdentity>
  details(cookie: string, request: MuseAccountDetailsRequest): Promise<MuseAccountDetails>
  /** Read one account-data-v1 usage page; `request` selects its period, range and cursor. */
  usage(cookie: string, request: MuseAccountDetailsRequest): Promise<MuseAccountRelayUsage>
  /** Read only the devices bound to the supplied session. Absent on adapters without desktop support. */
  computers?(cookie: string): Promise<MuseAccountComputers>
  signOut(cookie: string): Promise<void>
}

/**
 * Canonicalize one MUSE gateway origin before any request or session read.
 * @param raw - HTTP(S) origin configured by the Desktop product.
 * @returns Canonical origin without a path.
 */
export function museGatewayOrigin(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('muse-account: baseUrl must be an HTTP(S) URL')
  }
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]'
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) || url.username !== '' || url.password !== ''
    || url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    throw new Error('muse-account: baseUrl must be an HTTPS or loopback HTTP origin without credentials or a path')
  }
  return url.origin
}

/**
 * Create a gateway client for the configured origin.
 * @param baseUrl - Canonical gateway origin.
 * @param requestTimeoutMs - Validated product request timeout.
 * @param fetcher - Fixed injected transport; omitted resolves the current global fetch per request.
 * @returns Sign-in, registration, identity and sign-out operations.
 */
export function createMuseAccountGateway(baseUrl: string, requestTimeoutMs: number, fetcher?: typeof fetch): MuseAccountGateway {
  const origin = museGatewayOrigin(baseUrl)

  async function request(path: string, options: RequestInit): Promise<Response> {
    try {
      return await (fetcher ?? globalThis.fetch)(new URL(path, origin), {
        ...options,
        redirect: 'manual',
        signal: options.signal ?? AbortSignal.timeout(requestTimeoutMs),
      })
    } catch {
      throw new MuseGatewayError('gateway-unavailable')
    }
  }

  async function post(path: string, body: URLSearchParams, cookie?: string): Promise<Response> {
    return await request(path, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        origin,
        ...(cookie === undefined ? {} : { cookie }),
      },
      body,
    })
  }

  function issuedCookie(response: Response): string {
    const cookie = issuedMuseSessionCookie(response.headers.getSetCookie())
    if (response.status !== 303) throw museGatewayStatusFailure(response.status)
    if (cookie === undefined) throw new MuseGatewayError('gateway-rejected')
    return cookie
  }

  async function personalGet(path: string, cookie: string): Promise<Response> {
    const response = await request(path, { headers: { cookie, accept: 'application/json' } })
    return await personalResponse(response)
  }

  async function personalResponse(response: Response): Promise<Response> {
    if (response.ok) return response
    try { await response.body?.cancel() }
    catch (_error) { /* Keep the bounded HTTP failure when the response connection already closed. */ }
    if (response.status === 303 || response.status === 401) throw new MuseGatewayError('invalid-credentials')
    if (response.status === 429) throw new MuseGatewayError('rate-limited')
    throw museGatewayStatusFailure(response.status)
  }

  async function optionalPersonalGet(path: string, cookie: string, signal?: AbortSignal): Promise<Response | undefined> {
    const response = await request(path, { headers: { cookie, accept: 'application/json' }, ...(signal === undefined ? {} : { signal }) })
    if (response.status !== 404) return await personalResponse(response)
    try { await response.body?.cancel() }
    catch (_error) { /* An unsupported personal endpoint supplies no account data. */ }
    return
  }

  async function probeRelayIdentity(cookie: string): Promise<MuseAccountRelayDetails['account'] | undefined> {
    const response = await request('/api/muse/identity', { headers: { cookie, accept: 'application/json' } })
    if (response.status === 303 || response.status === 401 || response.status === 429) {
      return await personalResponse(response).then(readMuseAccountRelayIdentity)
    }
    if (response.status === 200) return await probeMuseAccountRelayIdentity(response)
    try { await response.body?.cancel() }
    catch (_error) { /* An unrecognized identity endpoint does not establish a gateway protocol. */ }
    return
  }

  async function relayDetails(cookie: string, knownAccount?: MuseAccountRelayDetails['account']): Promise<MuseAccountRelayDetails> {
    const account = knownAccount ?? await readMuseAccountRelayIdentity(await personalGet('/api/muse/identity', cookie))
    const profileResponse = await optionalPersonalGet('/api/muse/profile', cookie)
    const profile = profileResponse === undefined ? undefined : await readMuseAccountProfile(profileResponse, account)
    const workbench = await readMuseAccountRelayWorkbench({ account, requestTimeoutMs,
      ...(profile === undefined ? {} : { createdAt: profile.account.createdAt }),
      read: async (range, signal) => await optionalPersonalGet('/api/workbench?' + new URLSearchParams({ scope: 'self', ...range }).toString(), cookie, signal),
    })
    const organization = profile?.organization ?? workbench.organization
    return { protocol: 'account-data-v1', account, ...(profile === undefined ? {} : { profile }),
      ...(organization === undefined ? {} : { organization }), ...(workbench.history === undefined ? {} : { history: workbench.history }),
      availability: { profile: profile === undefined ? 'unavailable' : 'available',
        groups: profile === undefined ? 'unavailable' : 'available',
        feishuOrganization: organization?.status === 'available' ? 'available' : 'unavailable' } }
  }

  return {
    async details(cookie, options) {
      const account = await probeRelayIdentity(cookie)
      if (account !== undefined) return await relayDetails(cookie, account)
      const query = new URLSearchParams()
      if (options.period !== undefined) query.set('period', options.period)
      if (options.offset !== undefined) query.set('offset', String(options.offset))
      if (options.limit !== undefined) query.set('limit', String(options.limit))
      const response = await request('/api/muse.account/details?' + query.toString(), { headers: { cookie, accept: 'application/json' } })
      try {
        if (response.status === 404) {
          try { await response.body?.cancel() }
          catch (_error) { /* The unsupported details endpoint does not supply account data. */ }
          return await relayDetails(cookie)
        }
        if (response.status === 303 || response.status === 401) throw new MuseGatewayError('invalid-credentials')
        if (response.status === 429) throw new MuseGatewayError('rate-limited')
        if (!response.ok) throw museGatewayStatusFailure(response.status)
        return await readMuseAccountDetails(response)
      } finally {
        if (!response.bodyUsed) {
          try { await response.body?.cancel() }
          catch (_error) { /* A rejected response keeps its bounded failure classification. */ }
        }
      }
    },
    async usage(cookie, options) {
      return await readMuseAccountRelayUsage(await personalGet('/api/muse/usage?' + museAccountRelayQuery(options).toString(), cookie))
    },
    async computers(cookie) {
      return await readMuseAccountComputers(await personalGet('/api/desktop/devices', cookie), cookie)
    },
    async signIn(username, password) {
      const response = await post('/login', new URLSearchParams({ username, password }))
      if (response.status === 401) throw new MuseGatewayError('invalid-credentials')
      if (response.status === 429) throw new MuseGatewayError('rate-limited')
      return issuedCookie(response)
    },
    async register(username, password) {
      const response = await post('/register', new URLSearchParams({ username, password }))
      if (response.status === 429) throw new MuseGatewayError('rate-limited')
      if (response.status === 403) throw new MuseGatewayError('registration-disabled')
      if (response.status === 409) throw new MuseGatewayError('username-taken')
      if (response.status === 400) {
        const body = await response.text().catch(() => '')
        if (/\u7528\u6237\u540d\u5df2\u88ab\u4f7f\u7528/u.test(body)) throw new MuseGatewayError('username-taken')
      }
      return issuedCookie(response)
    },
    async identity(cookie) {
      const response = await request('/api/muse.account', { headers: { cookie, accept: 'application/json' } })
      if (response.status === 303 || response.status === 401) throw new MuseGatewayError('invalid-credentials')
      if (!response.ok) throw museGatewayStatusFailure(response.status)
      let value: unknown
      try {
        value = await response.json()
      } catch {
        throw new MuseGatewayError('gateway-rejected')
      }
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new MuseGatewayError('gateway-rejected')
      }
      const fields = value as Record<string, unknown>
      if (typeof fields.username !== 'string' || fields.username.length === 0) {
        throw new MuseGatewayError('gateway-rejected')
      }
      return {
        username: fields.username,
        ...(typeof fields.accountId === 'string' && /^[0-9a-f]{16}$/u.test(fields.accountId) ? { accountId: fields.accountId } : {}),
        ...(typeof fields.environment === 'string' ? { environment: fields.environment } : {}),
        ...(typeof fields.workspaceLabel === 'string' ? { workspaceLabel: fields.workspaceLabel } : {}),
        ...(fields.admin === true && fields.adminUrl === '/admin' ? { admin: true, adminUrl: origin + '/admin' } : {}),
      }
    },
    async signOut(cookie) {
      const response = await post('/logout', new URLSearchParams(), cookie)
      if (response.status !== 303 && !response.ok) throw museGatewayStatusFailure(response.status)
    },
  }
}
