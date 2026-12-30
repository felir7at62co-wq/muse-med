/**
 * Bind each official Jubian operation to a verified local Muse login.
 * Only the host sees the account record, private login fingerprint and key.
 */
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { credentialKey, type CredentialKey, type CredentialRecord } from '@deepseek-ai/dsh-credentials'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { MuseAccountService } from '@deepseek-ai/dsh-muse-account'
import { principalOf } from '@deepseek-ai/dsh-typert-protocol'
import { OfficialFileError } from './official-file-error.ts'
import { OfficialProductionError } from './official-production-error.ts'
import { OfficialQuoteError } from './official-quote-rights.ts'
import { callOfficialMcp, OfficialMcpError } from './official-transport.ts'
import type { OfficialStatus } from './types.ts'

const failures = {
  ABORTED: 'Jubian MCP was cancelled. Check any dispatched task before resubmitting.',
  JUBIAN_MCP_LOCAL_ONLY: 'Use Jubian MCP from the local Muse account.',
  JUBIAN_MCP_SIGNED_OUT: 'Sign in to Muse before using Jubian MCP.',
  JUBIAN_MCP_MISSING_KEY: 'Set the official Jubian MCP key in Muse settings.',
  JUBIAN_MCP_OWNER_CHANGED: 'The Muse login or key changed. Refresh settings and check any pending receipt.',
  JUBIAN_MCP_UNAVAILABLE: 'Muse could not confirm the Jubian MCP account or key. Check settings and any pending receipt.',
  JUBIAN_MCP_OPERATION_FAILED: 'Jubian MCP did not confirm the operation. Check any pending receipt before resubmitting.',
}

/** Login and credential failures may carry secrets even in their causes. */
class OfficialOwnerError extends HarnessError {
  constructor(code: keyof typeof failures) {
    super(failures[code], code)
    if (code === 'ABORTED') this.name = 'AbortError'
  }
}

/** Only these local classes own fixed diagnostics. Never pass through arbitrary provider or storage errors. */
function publicFailure(error: unknown): boolean {
  return (error instanceof OfficialOwnerError || error instanceof OfficialMcpError
    || error instanceof OfficialFileError || error instanceof OfficialProductionError || error instanceof OfficialQuoteError)
    && !('cause' in error)
}

function unavailable(): never {
  throw new OfficialOwnerError('JUBIAN_MCP_UNAVAILABLE')
}

function changed(): never {
  throw new OfficialOwnerError('JUBIAN_MCP_OWNER_CHANGED')
}

function digest(...parts: string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

/**
 * Use the gateway that verified this account. A separate console session, if
 * installed, must agree. Never inspect cookies or derive identity from UI links.
 */
function requireGateway(ctx: Context, origin: string): void {
  const consoleSession: unknown = ctx.get('museConsoleSession')
  if (consoleSession !== undefined && (typeof consoleSession !== 'object' || consoleSession === null
    || !('origin' in consoleSession) || consoleSession.origin !== origin)) unavailable()
  const url = new URL(origin)
  if (url.origin !== origin || (url.protocol !== 'https:'
    && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) unavailable()
}

/** Snapshot the values separately from the account service's response. */
async function verifiedOwner(ctx: Context) {
  const account: MuseAccountService | undefined = ctx.get('museAccount')
  if (!account?.verifiedLoginOwner) unavailable()
  const profile = await account.verifiedLoginOwner()
  if (profile === undefined) throw new OfficialOwnerError('JUBIAN_MCP_SIGNED_OUT')
  const { username, id, login, origin } = profile
  if (!username.trim() || !id.trim() || !login.trim()) unavailable()
  requireGateway(ctx, origin)
  return { origin, login, username, owner: digest(origin, id) }
}

interface Login {
  /** Stable across a fresh login to the same account, including receipt recovery. */
  readonly owner: string
  /** Valid only while the exact login that opened Settings is current. */
  readonly view: string
  readonly address: CredentialKey
  readonly signal: AbortSignal
  readonly current: () => Promise<void>
  readonly revalidate: (key: string) => Promise<void>
}

/** Observe login changes before the first identity lookup, including the lookup itself. */
async function withLogin<T>(ctx: Context, use: (login: Login) => Promise<T>,
  { caller, writing }: { caller?: AbortSignal | undefined; writing?: boolean } = {}): Promise<T> {
  if (principalOf(ctx.invocation) !== undefined) throw new OfficialOwnerError('JUBIAN_MCP_LOCAL_ONLY')
  const stop = new AbortController()
  const peer = ctx.invocation?.signal
  const signal = AbortSignal.any([stop.signal, ...caller ? [caller] : [], ...peer ? [peer] : []])
  const dispose = ctx.effect(() => () => { stop.abort() }, 'tool-jubian: cancel official MCP on disposal')
  const active = (): void => {
    if (!signal.aborted) return
    if (signal.reason instanceof OfficialOwnerError) throw signal.reason
    throw new OfficialOwnerError('ABORTED')
  }
  try {
    active()
    const revoke = () => { stop.abort(new OfficialOwnerError('JUBIAN_MCP_OWNER_CHANGED')) }
    const off = ctx.on('muse-account/session-changed', revoke)
    try {
      const { login: first, origin, username, owner } = await verifiedOwner(ctx)
      active()
      const current = async (): Promise<void> => {
        active()
        const service = ctx.get('museAccount')
        const identity = await service?.loginIdentity()
        active()
        if (first !== identity) changed()
        requireGateway(ctx, origin)
      }
      await current()
      const address = credentialKey('tool-jubian', 'official-' + owner)
      // Only an explicit checkpoint can observe a remote revocation without a local login event.
      const revalidate = async (key: string): Promise<void> => {
        try {
          await current()
          const fresh = await verifiedOwner(ctx)
          active()
          if (fresh.login !== first || fresh.origin !== origin || fresh.username !== username || fresh.owner !== owner) changed()
          if (key !== keyOf(await ctx.credentials.readRecord(address))) changed()
          await current()
        } catch (error) {
          active()
          const failure = error instanceof OfficialOwnerError ? error : new OfficialOwnerError('JUBIAN_MCP_UNAVAILABLE')
          // A failed check ends this operation even if a downstream consumer catches its rejection.
          stop.abort(failure)
          throw failure
        }
      }
      // A writer compares the locked record instead. Its own commit emits the same change event.
      const offKey = writing ? undefined : ctx.on('credentials/record-updated', (updated) => {
        if (address === updated) revoke()
      })
      try {
        const result = await use({ owner, view: digest(owner, first), address, signal, current, revalidate })
        await current()
        return result
      } finally {
        offKey?.()
      }
    } finally {
      off()
    }
  } catch (error) {
    active()
    if (publicFailure(error)) throw error
    return unavailable()
  } finally {
    await dispose()
  }
}

function validKey(value: string): boolean {
  return typeof value === 'string' && /^[!-~]{1,2048}$/u.test(value)
}

/** A keyless record remembers an explicit removal. It never resolves environment variables. */
function keyOf(record: CredentialRecord | undefined): string | undefined {
  if (record === undefined) return undefined
  if (record.kind !== 'api-key' || record.env !== undefined
    || (record.key !== undefined && !validKey(record.key))) unavailable()
  return record.key
}

type OfficialOperation<T> = (key: string, owner: string, signal: AbortSignal, revalidate: () => Promise<void>) => Promise<T>

/** Only successful operations need a final owner check. Failures never trigger a follow-up request. */
async function withKey<T>(ctx: Context, login: Login, run: OfficialOperation<T>): Promise<T> {
  const key = keyOf(await ctx.credentials.readRecord(login.address))
  if (!key) throw new OfficialOwnerError('JUBIAN_MCP_MISSING_KEY')
  await login.current()
  const revalidate = () => login.revalidate(key)
  let result: T
  try {
    result = await run(key, login.owner, login.signal, revalidate)
  } catch (error) {
    if (publicFailure(error)) throw error
    throw new OfficialOwnerError('JUBIAN_MCP_OPERATION_FAILED')
  }
  await revalidate()
  return result
}

/**
 * Use the official key within the current Muse login. Revocation is checked at explicit steps and before returning
 * successful results. There is no polling, and a cancelled call may already have reached the provider.
 * @param ctx - Local tool context with Muse and credential services.
 * @param run - Trusted operation. Await revalidate before each subsequent request and before committing a file.
 * Stop on rejection. Never persist or return the supplied key.
 * @param signal - Optional cancellation in addition to login, key, peer and host invalidation.
 * @returns The operation result after rechecking the login and key.
 * @throws HarnessError for missing authority, invalidation, cancellation or an unconfirmed operation.
 */
export async function withOfficialOwner<T>(ctx: Context, run: OfficialOperation<T>, signal?: AbortSignal): Promise<T> {
  return await withLogin(ctx, async login => await withKey(ctx, login, run), { caller: signal })
}

/**
 * Check whether a standalone profile has an official record. Desktop always uses the official channel.
 * @param ctx - Local tool context.
 * @param scoped - Require the account service if this Host has advertised or already used it.
 * @returns False on a standalone Host without Muse, or for a verified account with no official record.
 * This describes stored selection only. It never authorizes using another channel.
 * @throws HarnessError if selection is unknown. Callers must stop without trying another channel.
 */
export async function isOfficialSelected(ctx: Context, scoped = false): Promise<boolean> {
  if (!scoped && !ctx.get('museAccount') && !ctx.get('museConsoleSession') && !ctx.get('museDesktopBridge')) return false
  return await withLogin(ctx, async login => (await ctx.credentials.readRecord(login.address)) !== undefined)
}

type SettingsRequest = { action: 'status' } | { action: 'check' | 'unset'; owner: string }
  | { action: 'set'; owner: string; value: string }

/**
 * Apply one Settings action to the current login. Only a check contacts Jubian.
 * @param ctx - Local Remote invocation context.
 * @param request - The requested action with the displayed login identifier for any change or check.
 * @returns Coarse status only. Unavailable after a write leaves its outcome unknown until the next read.
 */
export async function officialSettings(ctx: Context, request: SettingsRequest): Promise<OfficialStatus> {
  try {
    return await withLogin<OfficialStatus>(ctx, async (login) => {
      const owner = login.view
      if (request.action !== 'status' && owner !== request.owner) changed()
      const previous = await ctx.credentials.readRecord(login.address)
      const key = keyOf(previous)
      await login.current()
      if (request.action === 'status' || (!key && request.action !== 'set')) {
        return { state: key ? 'configured' : 'missing', owner, selected: previous !== undefined }
      }
      if (request.action === 'check') {
        const toolCount = await withKey(ctx, login, async (secret, _account, signal) => {
          const catalog = await callOfficialMcp(secret, null, signal)
          if (!catalog || typeof catalog !== 'object' || !('tools' in catalog) || !Array.isArray(catalog.tools) || catalog.tools.length === 0
            || !catalog.tools.every((tool: unknown) => typeof tool === 'object' && tool !== null && 'name' in tool
              && typeof tool.name === 'string' && tool.name.length > 0)) unavailable()
          return catalog.tools.length
        })
        return { state: 'verified', owner, selected: true, toolCount }
      }
      const value = request.action === 'set' ? request.value : undefined
      if (request.action === 'set' && !validKey(request.value)) unavailable()
      const saved = await ctx.credentials.modifyRecord(login.address, async (current) => {
        await login.current()
        if (keyOf(current) !== key || (current === undefined) !== (previous === undefined)) changed()
        return value === undefined ? { kind: 'api-key' } : { kind: 'api-key', key: value }
      })
      const stored = await ctx.credentials.readRecord(login.address)
      if (!saved || !stored || keyOf(saved) !== value || keyOf(stored) !== value) unavailable()
      return { state: value ? 'configured' : 'missing', owner, selected: true }
    }, { writing: request.action === 'set' || request.action === 'unset' })
  } catch (error) {
    if (request.action === 'check' && error instanceof OfficialMcpError && error.code !== 'ABORTED') {
      const checkFailure = error.code === 'JUBIAN_MCP_AUTH' ? 'denied'
        : error.code === 'JUBIAN_MCP_RATE_LIMIT' ? 'rate-limited'
          : error.code === 'JUBIAN_MCP_TIMEOUT' ? 'timeout' : 'connection'
      return { state: 'configured', owner: request.owner, selected: true, checkFailure }
    }
    return { state: error instanceof OfficialOwnerError && error.code === 'JUBIAN_MCP_SIGNED_OUT' ? 'signed-out' : 'unavailable' }
  }
}
