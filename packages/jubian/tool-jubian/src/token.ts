/**
 * Host settings for one official MCP key per verified Muse account. Legacy writes are disabled on this channel.
 * Callers can submit a secret but cannot read one back or choose a credential address.
 * @module @deepseek-ai/dsh-tool-jubian/src/token
 */

import type { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type { CredentialInfo } from '@deepseek-ai/dsh-credentials/types'
import { JUBIAN_TOKEN_REF } from '@deepseek-ai/dsh-jubian'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { officialSettings } from './official-owner.ts'
import type { OfficialStatus } from './types.ts'

/** The legacy reference remains independent of account-specific official MCP records. */
const REF = credentialRef(JUBIAN_TOKEN_REF)

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host owner of the `jubianToken` Remote namespace. */
    jubianToken: JubianToken
  }
}

/**
 * Copy exactly the fields {@link CredentialInfo} declares.
 * @param info - the provider's answer for the Jubian reference.
 * @returns the same facts with nothing else attached.
 */
function viewOf(info: CredentialInfo): CredentialInfo {
  return {
    configured: info.configured,
    ...info.source === undefined ? {} : { source: info.source },
    writable: info.writable,
  }
}

/** The Remote Settings namespace returns only configuration and connectivity facts. */
export class JubianToken extends TypertRemoteService {
  static inject = ['credentials']

  private readonly officialEnabled: boolean
  private readonly directRetired: boolean

  /**
   * @param ctx - Host context carrying the credential provider.
   * @param options - Capability selected by the same Host that mounts the official tool.
   */
  constructor(ctx: Context, options: { officialMcp?: boolean; isolated?: boolean } = {}) {
    super(ctx, 'jubianToken')
    this.directRetired = options.officialMcp === true || process.env.MUSE_DESKTOP_HOST === '1'
    this.officialEnabled = this.directRetired && !options.isolated
  }

  /**
   * Read the official key configuration for this verified local Muse login without contacting Jubian.
   * @returns The current configuration and an opaque identifier required for subsequent actions.
   */
  @Remote
  async officialStatus(): Promise<OfficialStatus> {
    if (!this.officialEnabled) return { state: 'disabled' }
    return await officialSettings(this.ctx, { action: 'status' })
  }

  /**
   * Save the official key for the login that opened Settings.
   * @param value - Official MCP key. Blank or malformed values leave the existing key in place.
   * @param owner - Identifier returned by officialStatus for this login.
   * @returns The configuration after saving, or an unavailable state if the result could not be confirmed.
   */
  @Remote
  async officialSet(value: string, owner: string): Promise<OfficialStatus> {
    if (!this.officialEnabled) return { state: 'disabled' }
    return await officialSettings(this.ctx, { action: 'set', value, owner })
  }

  /**
   * List the official MCP tools once, without running any of them.
   * @param owner - Identifier returned by officialStatus for this login.
   * @returns A verified directory count on success. This check establishes no business permissions.
   */
  @Remote
  async officialCheck(owner: string): Promise<OfficialStatus> {
    if (!this.officialEnabled) return { state: 'disabled' }
    return await officialSettings(this.ctx, { action: 'check', owner })
  }

  /**
   * Remove this login's official key while keeping the official channel selected.
   * @param owner - Identifier returned by officialStatus for this login.
   * @returns The configuration after removal, or an unavailable state if the result could not be confirmed.
   */
  @Remote
  async officialUnset(owner: string): Promise<OfficialStatus> {
    if (!this.officialEnabled) return { state: 'disabled' }
    return await officialSettings(this.ctx, { action: 'unset', owner })
  }

  /** Refuse older clients before looking up or modifying any direct credentials. */
  private requireLegacy(): void {
    if (this.directRetired) throw new RemoteError('jubian-token/retired', 'Use the official MCP key in Settings.', {})
  }

  /**
   * Describe the stored token without reading it.
   * @returns whether a value is configured, which source supplies it, and whether this deployment can write it.
   */
  @Remote
  async describe(): Promise<CredentialInfo> {
    this.requireLegacy()
    try {
      return viewOf(await this.ctx.credentials.describe(REF))
    } catch (_providerError) {
      throw new RemoteError('jubian-token/rejected', 'Could not read the Jubian credential status. Check local storage.',
        { ref: JUBIAN_TOKEN_REF })
    }
  }

  /**
   * Store one value under the fixed reference.
   * @param value - the token; an empty or whitespace-only value is refused.
   * @returns the same facts {@link describe} reports after the write.
   * @throws RemoteError when the value is empty, or when the provider refuses the write.
   */
  @Remote
  async set(value: string): Promise<CredentialInfo> {
    this.requireLegacy()
    if (value.trim().length === 0) {
      throw new RemoteError(
        'gateway/bad-request',
        'The Jubian credential must not be empty. Use unset to clear it.',
        {},
      )
    }
    await this.write(() => this.ctx.credentials.set(REF, value))
    return await this.describe()
  }

  /**
   * Remove the stored value. Removing an absent reference is a no-op.
   * @returns the same facts {@link describe} reports after the removal.
   * @throws RemoteError when the provider refuses the write.
   */
  @Remote
  async unset(): Promise<CredentialInfo> {
    this.requireLegacy()
    await this.write(() => this.ctx.credentials.unset(REF))
    return await this.describe()
  }

  /**
   * Keep the standalone refusal code and reference. Provider messages and causes may include a submitted value.
   * @param write - the credential operation to run.
   */
  private async write(write: () => Promise<void>): Promise<void> {
    try {
      await write()
    } catch (_providerError) {
      throw new RemoteError(
        'jubian-token/rejected',
        'Jubian credential change unconfirmed. Check the saved status before making another change.',
        { ref: JUBIAN_TOKEN_REF },
      )
    }
  }
}
