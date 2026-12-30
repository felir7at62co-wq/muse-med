/** Account operations shared by the Desktop Remote service and status-only MCP child. */

import { clearMuseSessionIfUnchanged, museSessionIdentity, readMuseSession, writeMuseSession, type MuseStoredSession } from './session.ts'
import { museAccountAllowed } from './account-pin.ts'
import { MuseGatewayError, museGatewayOrigin, type MuseAccountGateway, type MuseAccountIdentity } from './gateway.ts'
import type { MuseAccountComputers, MuseAccountDetails, MuseAccountDetailsRequest, MuseAccountLoginRequest, MuseAccountLoginResult, MuseAccountRelayUsage, MuseAccountStatus, MuseAccountStatusRequest } from './types.ts'

/** Invalid credential fields supplied over the authenticated Remote request. */
export class MuseAccountInputError extends Error {
  /** Stable code returned to the Settings client for invalid fields. */
  readonly code = 'invalid-input'

  constructor() {
    super('MUSE account login fields are invalid')
  }
}

/** Dependencies resolved by the product, without a password or cookie in config. */
export interface MuseAccountControllerOptions {
  readonly baseUrl: string
  readonly sessionFile: string
  readonly gateway: MuseAccountGateway
  /** Absolute file holding the only account id this host accepts; omitted accepts any account. */
  readonly accountPinFile?: string
  /** Gateway computer-list page reported with every signed-in status; omitted on a Host that does not connect to it. */
  readonly computersUrl?: string
}

/** One signed-in status projected from a confirmed or locally stored identity. */
function signedIn(identity: MuseAccountIdentity, verified: boolean, computersUrl: string | undefined): Extract<MuseAccountStatus, { readonly state: 'signed-in' }> {
  return {
    state: 'signed-in',
    username: identity.username,
    verified,
    ...(identity.environment === undefined ? {} : { environment: identity.environment }),
    ...(identity.workspaceLabel === undefined ? {} : { workspaceLabel: identity.workspaceLabel }),
    ...(verified && identity.admin === true && identity.adminUrl !== undefined ? { admin: true, adminUrl: identity.adminUrl } : {}),
    ...(computersUrl === undefined ? {} : { computersUrl }),
  }
}

/** Product-home MUSE account controller. No method returns a password or cookie. */
export class MuseAccountController {
  /** True after this process removed a saved login that the gateway refused, until a saved login is read again or the user signs out. */
  private loginExpired = false

  constructor(private readonly options: MuseAccountControllerOptions) {}

  /**
   * Read the saved account's online profile and groups; legacy gateways also return paginated token usage.
   * @param request - Usage range and page for legacy gateways; omissions use gateway defaults.
   * @returns Details only while the same local login remains saved; rejection never returns another account's data.
   */
  async details(request: MuseAccountDetailsRequest): Promise<MuseAccountDetails> {
    return await this.readSaved(cookie => this.options.gateway.details(cookie, request))
  }

  /**
   * Read one account-data-v1 usage page of the saved account.
   * @param request - Usage period, range and cursor; omissions use gateway defaults.
   * @returns The page only while the same local login remains saved; rejection never returns another account's data.
   */
  async usage(request: MuseAccountDetailsRequest): Promise<MuseAccountRelayUsage> {
    return await this.readSaved(cookie => this.options.gateway.usage(cookie, request))
  }

  /**
   * List this account's devices even when this Host does not offer a remote connection.
   * @returns Display metadata only while the saved login and any configured account pin still match.
   */
  async computers(): Promise<MuseAccountComputers> {
    const { gateway, accountPinFile } = this.options
    return await this.readSaved(async (cookie) => {
      if (!gateway.computers) throw new MuseGatewayError('gateway-unavailable')
      if (accountPinFile === undefined) return await gateway.computers(cookie)
      const identity = await gateway.identity(cookie)
      if (!await museAccountAllowed(accountPinFile, identity)) throw new MuseGatewayError('account-not-allowed')
      const result = await gateway.computers(cookie)
      if (!await museAccountAllowed(accountPinFile, identity)) throw new MuseGatewayError('account-not-allowed')
      return result
    }, 'preserve')
  }

  /** A refused login expires by default. Optional device reads must never alter the saved session. */
  private async readSaved<T>(read: (cookie: string) => Promise<T>, onRefusal: 'expire' | 'preserve' = 'expire'): Promise<T> {
    const stored = await readMuseSession(this.options.sessionFile, this.options.baseUrl)
    if (stored === null) throw new MuseGatewayError('invalid-credentials')
    try {
      const result = await read(stored.cookie)
      const current = await readMuseSession(this.options.sessionFile, this.options.baseUrl)
      if (current?.revision !== stored.revision) throw new MuseGatewayError('invalid-credentials')
      return result
    } catch (error) {
      if (onRefusal === 'expire' && error instanceof MuseGatewayError && error.code === 'invalid-credentials') await this.expire(stored)
      throw error
    }
  }

  /**
   * Read local identity or verify the saved cookie with the gateway.
   * @param request - Whether to make a network request.
   * @returns Account identity, or signed-out after absence or a confirmed rejection.
   * Signed-out carries `expired: true` while the last saved login was removed because the gateway refused it.
   */
  async status(request: MuseAccountStatusRequest = {}): Promise<MuseAccountStatus> {
    const stored = await readMuseSession(this.options.sessionFile, this.options.baseUrl)
    if (stored === null) return this.loginExpired ? { state: 'signed-out', expired: true } : { state: 'signed-out' }
    this.loginExpired = false
    if (request.verify !== true) return signedIn(stored, false, this.options.computersUrl)
    try {
      const identity = await this.options.gateway.identity(stored.cookie)
      if (!await museAccountAllowed(this.options.accountPinFile, identity)) {
        await clearMuseSessionIfUnchanged(this.options.sessionFile, stored)
        return await this.status()
      }
      const current = await readMuseSession(this.options.sessionFile, this.options.baseUrl)
      return current?.revision === stored.revision ? signedIn(identity, true, this.options.computersUrl) : await this.status()
    } catch (error) {
      if (error instanceof MuseGatewayError && error.code === 'invalid-credentials') {
        await this.expire(stored)
        return await this.status()
      }
      throw error
    }
  }

  /** Remove a refused saved login unless another login replaced it meanwhile. */
  private async expire(stored: MuseStoredSession): Promise<void> {
    if (await clearMuseSessionIfUnchanged(this.options.sessionFile, stored)) this.loginExpired = true
  }

  /**
   * Sign in and, only on explicit request, register an unknown username.
   * @param request - UI-submitted username, password and registration choice.
   * @returns Confirmed identity and which action succeeded.
   */
  async login(request: MuseAccountLoginRequest): Promise<MuseAccountLoginResult> {
    if (typeof request.username !== 'string' || typeof request.password !== 'string'
      || typeof request.registerIfMissing !== 'boolean'
      || request.username.length < 2 || request.username.length > 32
      || request.password.length < 1 || request.password.length > 128) {
      throw new MuseAccountInputError()
    }
    let cookie: string
    let outcome: MuseAccountLoginResult['outcome'] = 'signed-in'
    try {
      cookie = await this.options.gateway.signIn(request.username, request.password)
    } catch (error) {
      if (!(error instanceof MuseGatewayError) || error.code !== 'invalid-credentials' || !request.registerIfMissing) throw error
      try {
        cookie = await this.options.gateway.register(request.username, request.password)
        outcome = 'registered'
      } catch (registrationError) {
        if (registrationError instanceof MuseGatewayError && registrationError.code === 'username-taken') throw error
        throw registrationError
      }
    }
    const identity = await this.options.gateway.identity(cookie)
    if (!await museAccountAllowed(this.options.accountPinFile, identity)) {
      await this.options.gateway.signOut(cookie).catch(() => undefined)
      throw new MuseGatewayError('account-not-allowed')
    }
    await writeMuseSession(this.options.sessionFile, {
      username: identity.username,
      ...(identity.environment === undefined ? {} : { environment: identity.environment }),
      ...(identity.workspaceLabel === undefined ? {} : { workspaceLabel: identity.workspaceLabel }),
      cookie, baseUrl: this.options.baseUrl,
    })
    this.loginExpired = false
    return { outcome, status: signedIn(identity, true, this.options.computersUrl) }
  }

  /**
   * Decide whether a saved login may connect this host to the account's computer list.
   * @param stored - Saved login the caller is about to connect.
   * @returns True without a pin, without a network request. With a pin: true when the gateway confirms the pinned
   * account; false after removing a saved login that the gateway names as another account.
   * @throws MuseGatewayError when the gateway cannot confirm the identity; the saved login stays for a later attempt.
   */
  async admits(stored: MuseStoredSession): Promise<boolean> {
    if (this.options.accountPinFile === undefined) return true
    const identity = await this.options.gateway.identity(stored.cookie)
    if (await museAccountAllowed(this.options.accountPinFile, identity)) return true
    await clearMuseSessionIfUnchanged(this.options.sessionFile, stored)
    return false
  }

  /**
   * Verify the saved login and its account pin with one identity request. Keep the session intact on refusal.
   * @returns Host-only account identity and login fingerprint, or undefined without a login for this origin.
   * @throws MuseGatewayError on an incomplete identity, a rejected pin, a replaced login or a failed read.
   */
  async verifiedLoginOwner(): Promise<{ id: string; username: string; origin: string; login: string } | undefined> {
    const { sessionFile, baseUrl, gateway, accountPinFile } = this.options
    try {
      const origin = museGatewayOrigin(baseUrl)
      const saved = await readMuseSession(sessionFile, origin)
      if (!saved) return undefined
      const identity = await gateway.identity(saved.cookie)
      const { accountId: id, username } = identity
      if (!id || !/^[0-9a-f]{16}$/u.test(id) || !username.trim()) throw new MuseGatewayError('gateway-rejected')
      if (username !== saved.username) throw new MuseGatewayError('invalid-credentials')
      if (!await museAccountAllowed(accountPinFile, identity)) throw new MuseGatewayError('account-not-allowed')
      const login = museSessionIdentity(saved)
      const current = await readMuseSession(sessionFile, origin)
      if (!current || current.username !== username || museSessionIdentity(current) !== login) {
        throw new MuseGatewayError('invalid-credentials')
      }
      return { id, username, origin, login }
    } catch (error) {
      // Storage and transport errors can contain private paths or credentials.
      if (error instanceof MuseGatewayError) throw error
      throw new MuseGatewayError('gateway-unavailable')
    }
  }

  /**
   * Identify the saved login locally, without a network request.
   * @returns A private hash of the gateway origin, cookie and session revision that changes whenever the saved session is replaced.
   */
  async loginIdentity(): Promise<string> {
    const stored = await readMuseSession(this.options.sessionFile, this.options.baseUrl)
    if (stored === null) throw new MuseGatewayError('invalid-credentials')
    return museSessionIdentity(stored)
  }

  /**
   * End the saved gateway session, then forget it locally.
   * @returns Signed-out status; a failed gateway call leaves the local session for retry.
   */
  async logout(): Promise<MuseAccountStatus> {
    const stored = await readMuseSession(this.options.sessionFile, this.options.baseUrl)
    this.loginExpired = false
    if (stored === null) return { state: 'signed-out' }
    await this.options.gateway.signOut(stored.cookie)
    await clearMuseSessionIfUnchanged(this.options.sessionFile, stored)
    return await this.status()
  }
}
