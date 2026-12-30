/** Exercise the actual Cordis Settings service with isolated credentials and a simulated Muse account. */
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { OfficialFileError } from '../src/official-file-error.ts'
import { isOfficialSelected, withOfficialOwner } from '../src/official-owner.ts'
import { OfficialProductionError } from '../src/official-production-error.ts'
import { OfficialQuoteError } from '../src/official-quote-rights.ts'
import * as transport from '../src/official-transport.ts'
import { JubianToken } from '../src/token.ts'

const contexts: Context[] = []
const legacy = credentialRef('JUBIANAI_ADMIN_TOKEN')
const secret = 'fixture-only-key'
const blocked = { state: 'unavailable' }

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Unexpected network request') }))
  vi.spyOn(transport, 'callOfficialMcp').mockResolvedValue({ tools: [{ name: 'example', description: secret }] })
})

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(async ctx => ctx.fiber.dispose()))
  expect(fetch).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function boot(path?: string) {
  const ctx = new Context()
  contexts.push(ctx)
  if (path) await ctx.plugin(LocalCredentialProvider, { path, watch: false })
  else await ctx.plugin(MemoryCredentials, { JUBIANAI_ADMIN_TOKEN: 'old-reference' })
  await ctx.plugin(JubianToken, { officialMcp: true })
  const identity = {
    active: true, verified: true, id: 'employee-a', username: 'employee', revision: 'private-login',
    origin: 'https://muse.example', originOverride: undefined as string | undefined,
  }
  const cookie = vi.fn(async () => { throw new Error('Do not request the saved cookie') })
  const consoleOff = ctx.provide('museConsoleSession', { get origin() { return identity.origin }, current: cookie })
  const account = {
    status: vi.fn(async () => { throw new Error('Do not use the dashboard for authorization') }),
    verifiedLoginOwner: vi.fn(async () => {
      if (!identity.active) return undefined
      if (!identity.verified) throw new Error('No identity')
      return { id: identity.id, username: identity.username, origin: identity.originOverride ?? identity.origin,
        login: identity.revision }
    }),
    loginIdentity: vi.fn(async () => {
      if (!identity.active) throw new Error('No login')
      return identity.revision
    }),
    details: vi.fn(async () => { throw new Error('Do not request profile or usage data') }),
  }
  const accountOff = ctx.provide('museAccount', account)
  const api = ctx.jubianToken
  const owner = async (): Promise<string> => {
    const status = await api.officialStatus()
    if (!status.owner) throw new Error('Expected an authenticated login')
    return status.owner
  }
  const configure = async (): Promise<string> => {
    const view = await owner()
    await expect(api.officialSet(secret, view)).resolves.toEqual({ state: 'configured', owner: view, selected: true })
    return view
  }
  return { ctx, api, identity, account, accountOff, consoleOff, cookie, owner, configure }
}

describe('official Jubian settings', () => {
  it('persists only account-scoped keys across local restarts and preserves the other account after a clear', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'muse-official-owner-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const path = join(dir, 'local.yaml')
    const a = await boot(path)
    const first = await a.configure()
    const other = 'fixture-other-account'
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600)
    a.identity.id = 'employee-b'
    a.identity.revision = 'private-second-login'
    a.ctx.emit('muse-account/session-changed')
    const second = await a.owner()
    await expect(a.api.officialStatus()).resolves.toMatchObject({ state: 'missing' })
    await expect(a.api.officialUnset(first)).resolves.toEqual(blocked)
    await expect(a.api.officialSet(other, second)).resolves.toEqual({ state: 'configured', owner: second, selected: true })
    await a.ctx.fiber.dispose()

    const b = await boot(path)
    b.identity.revision = 'fresh-login'
    await expect(b.api.officialUnset(first)).resolves.toEqual(blocked)
    await expect(withOfficialOwner(b.ctx, async key => key === secret)).resolves.toBe(true)
    await expect(b.api.officialUnset(await b.owner())).resolves.toMatchObject({ state: 'missing', selected: true })
    await b.ctx.fiber.dispose()

    const c = await boot(path)
    await expect(c.api.officialStatus()).resolves.toMatchObject({ state: 'missing', selected: true })
    await expect(withOfficialOwner(c.ctx, vi.fn())).rejects.toMatchObject({ code: 'JUBIAN_MCP_MISSING_KEY' })
    c.identity.id = 'employee-b'
    c.identity.revision = 'fresh-second-login'
    c.ctx.emit('muse-account/session-changed')
    await expect(withOfficialOwner(c.ctx, async key => key === other)).resolves.toBe(true)
    expect(transport.callOfficialMcp).not.toHaveBeenCalled()
  })

  it('does not restore direct access when an isolated run suppresses the official channel', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(MemoryCredentials, { JUBIANAI_ADMIN_TOKEN: 'old-reference' })
    await ctx.plugin(JubianToken, { officialMcp: true, isolated: true })
    const api = ctx.jubianToken
    await expect(api.officialStatus()).resolves.toEqual({ state: 'disabled' })
    await expect(api.officialSet(secret, 'owner')).resolves.toEqual({ state: 'disabled' })
    await expect(api.officialCheck('owner')).resolves.toEqual({ state: 'disabled' })
    await expect(api.officialUnset('owner')).resolves.toEqual({ state: 'disabled' })
    await expect(api.describe()).rejects.toMatchObject({ code: 'jubian-token/retired' })
    await expect(api.set('changed')).rejects.toMatchObject({ code: 'jubian-token/retired' })
    await expect(api.unset()).rejects.toMatchObject({ code: 'jubian-token/retired' })
    await expect(ctx.credentials.resolve(legacy)).resolves.toMatchObject({ value: 'old-reference' })
    expect(transport.callOfficialMcp).not.toHaveBeenCalled()
  })

  it('keeps the key out of legacy references and returns only configuration or a directory count', async () => {
    const { ctx, api, account, cookie, owner, configure } = await boot()
    const referenceUpdated = vi.fn()
    ctx.on('credentials/reference-updated', referenceUpdated)
    const view = await owner()
    expect(view).toMatch(/^[a-f0-9]{64}$/u)
    await expect(api.officialStatus()).resolves.toEqual({ state: 'missing', owner: view, selected: false })
    await expect(api.officialCheck(view)).resolves.toEqual({ state: 'missing', owner: view, selected: false })
    await expect(api.officialUnset(view)).resolves.toEqual({ state: 'missing', owner: view, selected: false })
    await expect(isOfficialSelected(ctx)).resolves.toBe(false)
    await configure()
    expect(transport.callOfficialMcp).not.toHaveBeenCalled()
    await expect(api.officialCheck(view)).resolves.toEqual({ state: 'verified', owner: view, toolCount: 1, selected: true })
    expect(transport.callOfficialMcp).toHaveBeenCalledExactlyOnceWith(secret, null, expect.any(AbortSignal))
    await expect(api.officialStatus()).resolves.toEqual({ state: 'configured', owner: view, selected: true })
    expect(account.verifiedLoginOwner).toHaveBeenCalled()
    expect(account.status).not.toHaveBeenCalled()
    expect(account.details).not.toHaveBeenCalled()
    expect(cookie).not.toHaveBeenCalled()
    expect(referenceUpdated).not.toHaveBeenCalled()
    await expect(ctx.credentials.resolve(legacy)).resolves.toMatchObject({ value: 'old-reference' })
    const records = await ctx.credentials.listRecords()
    expect(records).toHaveLength(1)
    expect(records[0]?.kind).toBe('api-key')
    expect(records[0]?.key).toMatch(/^tool-jubian\/official-[a-f0-9]{64}$/u)
  })

  it('clears only the official key and keeps the selected route closed to legacy fallback', async () => {
    const { ctx, api, configure } = await boot()
    const view = await configure()
    for (const attempt of [() => api.describe(), () => api.set('changed-legacy'), () => api.unset()]) {
      await expect(attempt()).rejects.toMatchObject({ code: 'jubian-token/retired' })
    }
    await expect(api.officialCheck(view)).resolves.toMatchObject({ state: 'verified' })
    expect(transport.callOfficialMcp).toHaveBeenCalledWith(secret, null, expect.any(AbortSignal))
    await expect(api.officialUnset(view)).resolves.toEqual({ state: 'missing', owner: view, selected: true })
    await expect(isOfficialSelected(ctx)).resolves.toBe(true)
    const run = vi.fn()
    await expect(withOfficialOwner(ctx, run)).rejects.toMatchObject({ code: 'JUBIAN_MCP_MISSING_KEY' })
    expect(run).not.toHaveBeenCalled()
    const [record] = await ctx.credentials.listRecords()
    await expect(ctx.credentials.readRecord(record!.key)).resolves.toEqual({ kind: 'api-key' })
    await expect(ctx.credentials.resolve(legacy)).resolves.toMatchObject({ value: 'old-reference' })
  })

  it.each([
    ['JUBIAN_MCP_AUTH', 'denied'], ['JUBIAN_MCP_RATE_LIMIT', 'rate-limited'],
    ['JUBIAN_MCP_TIMEOUT', 'timeout'], ['JUBIAN_MCP_TRANSPORT', 'connection'],
  ] as const)('reports %s without retrying, echoing credentials or claiming success', async (code, checkFailure) => {
    const { api, configure } = await boot()
    const owner = await configure()
    vi.mocked(transport.callOfficialMcp).mockRejectedValueOnce(new transport.OfficialMcpError(code))
    await expect(api.officialCheck(owner)).resolves.toEqual({ state: 'configured', owner, selected: true, checkFailure })
    expect(transport.callOfficialMcp).toHaveBeenCalledOnce()
  })

  it('rejects an empty directory and never replaces the original key with an environment value', async () => {
    const { api, configure } = await boot()
    const owner = await configure()
    vi.mocked(transport.callOfficialMcp).mockResolvedValueOnce({ tools: [] })
    await expect(api.officialCheck(owner)).resolves.toEqual(blocked)
    await expect(api.officialSet('fixture-only-replacement', owner)).resolves.toMatchObject({ state: 'configured' })
    await expect(api.officialCheck(owner)).resolves.toMatchObject({ state: 'verified' })
    expect(transport.callOfficialMcp).toHaveBeenLastCalledWith('fixture-only-replacement', null, expect.any(AbortSignal))
  })

  it('denies a stale view across account changes, gateway changes and a fresh login with the same username', async () => {
    const { api, ctx, identity, configure, owner } = await boot()
    const initial = await configure()
    const receipt = await withOfficialOwner(ctx, async (_key, id) => id)
    expect(receipt).not.toBe(initial)
    identity.id = 'employee-b'
    await expect(api.officialSet('wrong-account', initial)).resolves.toEqual(blocked)
    await expect(api.officialCheck(initial)).resolves.toEqual(blocked)
    await expect(api.officialUnset(initial)).resolves.toEqual(blocked)
    await expect(api.officialStatus()).resolves.toMatchObject({ state: 'missing', selected: false })
    identity.id = 'employee-a'
    identity.origin = 'https://other.example'
    await expect(api.officialStatus()).resolves.toMatchObject({ state: 'missing', selected: false })
    identity.origin = 'https://muse.example'
    identity.revision = 'different-private-login'
    const current = await owner()
    expect(current).not.toBe(initial)
    await expect(api.officialUnset(initial)).resolves.toEqual(blocked)
    await expect(withOfficialOwner(ctx, async (key, id) => key === secret && id === receipt)).resolves.toBe(true)
    expect(transport.callOfficialMcp).not.toHaveBeenCalled()
  })

  it('accepts the trusted gateway origin, rejects conflicting or absent sources and distinguishes standalone hosts', async () => {
    const { api, ctx, identity, accountOff, consoleOff, configure } = await boot()
    const view = await configure()
    identity.originOverride = 'https://other.example'
    await expect(api.officialStatus()).resolves.toEqual(blocked)
    await expect(isOfficialSelected(ctx)).rejects.toMatchObject({ code: 'JUBIAN_MCP_UNAVAILABLE' })
    consoleOff()
    identity.originOverride = undefined
    await expect(api.officialStatus()).resolves.toEqual({ state: 'configured', selected: true, owner: view })
    identity.origin = ''
    await expect(api.officialStatus()).resolves.toEqual(blocked)
    accountOff()
    await expect(isOfficialSelected(ctx)).resolves.toBe(false)
    await expect(withOfficialOwner(ctx, vi.fn())).rejects.toMatchObject({ code: 'JUBIAN_MCP_UNAVAILABLE' })
  })

  it('refuses sign-out, unverified identity and absent profile IDs before touching credentials', async () => {
    const { ctx, api, identity, account, configure } = await boot()
    const view = await configure()
    const read = vi.spyOn(ctx.credentials, 'readRecord')
    const write = vi.spyOn(ctx.credentials, 'modifyRecord')
    identity.active = false
    await expect(api.officialStatus()).resolves.toEqual({ state: 'signed-out' })
    await expect(api.officialCheck(view)).resolves.toEqual({ state: 'signed-out' })
    await expect(isOfficialSelected(ctx)).rejects.toMatchObject({ code: 'JUBIAN_MCP_SIGNED_OUT' })
    identity.active = true
    identity.verified = false
    await expect(api.officialSet('new', view)).resolves.toEqual(blocked)
    await expect(withOfficialOwner(ctx, vi.fn())).rejects.toMatchObject({ code: 'JUBIAN_MCP_UNAVAILABLE' })
    identity.verified = true
    identity.id = ''
    await expect(api.officialUnset(view)).resolves.toEqual(blocked)
    account.verifiedLoginOwner.mockRejectedValueOnce(new Error(secret))
    await expect(api.officialStatus()).resolves.toEqual(blocked)
    expect(read).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
    expect(transport.callOfficialMcp).not.toHaveBeenCalled()
  })

  it('never lets a guest use the desktop login even with a valid view', async () => {
    const { ctx, account, configure } = await boot()
    const view = await configure()
    account.verifiedLoginOwner.mockClear()
    const guest = ctx.extend({ invocation: { peer: { principal: { kind: 'guest' } } } })
    await expect(guest.jubianToken.officialStatus()).resolves.toEqual(blocked)
    await expect(guest.jubianToken.officialCheck(view)).resolves.toEqual(blocked)
    await expect(guest.jubianToken.officialSet(secret, view)).resolves.toEqual(blocked)
    await expect(guest.jubianToken.officialUnset(view)).resolves.toEqual(blocked)
    await expect(withOfficialOwner(guest, vi.fn())).rejects.toMatchObject({ code: 'JUBIAN_MCP_LOCAL_ONLY' })
    await expect(isOfficialSelected(guest)).rejects.toMatchObject({ code: 'JUBIAN_MCP_LOCAL_ONLY' })
    expect(account.verifiedLoginOwner).not.toHaveBeenCalled()
    expect(transport.callOfficialMcp).not.toHaveBeenCalled()
  })

  it('preserves the stored key when settings receive an invalid replacement', async () => {
    const { ctx, api, configure } = await boot()
    const view = await configure()
    for (const value of ['', ' ', 'one two', 'key\r\nvalue', '界', 'x'.repeat(2049)]) {
      await expect(api.officialSet(value, view)).resolves.toEqual(blocked)
    }
    await expect(withOfficialOwner(ctx, async key => key === secret)).resolves.toBe(true)
  })

  it('rejects an invalid official record without falling back to a legacy token', async () => {
    const { ctx, api, configure } = await boot()
    await configure()
    const [record] = await ctx.credentials.listRecords()
    await ctx.credentials.modifyRecord(record!.key, async () => ({ kind: 'api-key', env: { JUBIANAI_ADMIN_TOKEN: secret } }))
    await expect(isOfficialSelected(ctx)).resolves.toBe(true)
    await expect(api.officialStatus()).resolves.toEqual(blocked)
    const run = vi.fn()
    await expect(withOfficialOwner(ctx, run)).rejects.toMatchObject({ code: 'JUBIAN_MCP_UNAVAILABLE' })
    expect(run).not.toHaveBeenCalled()
  })

  it('reports no directory check success for malformed responses or storage failures', async () => {
    const { ctx, api, configure } = await boot()
    const view = await configure()
    vi.mocked(transport.callOfficialMcp).mockResolvedValueOnce({ tools: [{ secret }] })
      .mockRejectedValueOnce(new Error(secret))
    await expect(api.officialCheck(view)).resolves.toEqual(blocked)
    await expect(api.officialCheck(view)).resolves.toEqual(blocked)
    expect(transport.callOfficialMcp).toHaveBeenCalledTimes(2)
    vi.spyOn(ctx.credentials, 'modifyRecord').mockRejectedValueOnce(new Error(secret))
    await expect(api.officialSet('new-key', view)).resolves.toEqual(blocked)
    vi.spyOn(ctx.credentials, 'readRecord').mockRejectedValueOnce(new Error(secret))
    await expect(isOfficialSelected(ctx)).rejects.toMatchObject({ code: 'JUBIAN_MCP_UNAVAILABLE' })
  })
})

describe('in-flight official access', () => {
  it('rejects an identity change during the first lookup before accessing credentials', async () => {
    const { ctx, api, account } = await boot()
    const read = vi.spyOn(ctx.credentials, 'readRecord')
    const original = account.verifiedLoginOwner.getMockImplementation()!
    account.verifiedLoginOwner.mockImplementationOnce(async () => {
      ctx.emit('muse-account/session-changed')
      return await original()
    })
    await expect(api.officialStatus()).resolves.toEqual(blocked)
    expect(read).not.toHaveBeenCalled()
  })

  it('rejects a login revision change during identity lookup without a session event', async () => {
    const { api, ctx, identity, account, configure } = await boot()
    const view = await configure()
    account.verifiedLoginOwner.mockImplementationOnce(async () => {
      const login = identity.revision
      identity.revision = 'another-login'
      return { id: identity.id, username: identity.username, origin: identity.origin, login }
    })
    await expect(api.officialSet('other', view)).resolves.toEqual(blocked)
    await expect(withOfficialOwner(ctx, async key => key === secret)).resolves.toBe(true)
  })

  it('refuses a queued save when a different login owns the host by the time the write lock opens', async () => {
    const { ctx, identity, api, configure } = await boot()
    const view = await configure()
    const write = ctx.credentials.modifyRecord.bind(ctx.credentials)
    vi.spyOn(ctx.credentials, 'modifyRecord').mockImplementationOnce(async (address, mutate) => {
      identity.revision = 'another-login'
      return await write(address, mutate)
    })
    await expect(api.officialSet('other', view)).resolves.toEqual(blocked)
    await expect(withOfficialOwner(ctx, async key => key === secret)).resolves.toBe(true)
  })

  it('prevents a stale legacy selection when an official key appears during the read', async () => {
    const { ctx } = await boot()
    const read = ctx.credentials.readRecord.bind(ctx.credentials)
    vi.spyOn(ctx.credentials, 'readRecord').mockImplementationOnce(async (address) => {
      const initial = await read(address)
      await ctx.credentials.modifyRecord(address, async () => ({ kind: 'api-key', key: secret }))
      return initial
    })
    await expect(isOfficialSelected(ctx)).rejects.toMatchObject({ code: 'JUBIAN_MCP_OWNER_CHANGED' })
    await expect(isOfficialSelected(ctx)).resolves.toBe(true)
  })

  it('keeps a newer key if another writer replaces the stored record while a removal waits', async () => {
    const { ctx, api, configure } = await boot()
    const view = await configure()
    const write = ctx.credentials.modifyRecord.bind(ctx.credentials)
    vi.spyOn(ctx.credentials, 'modifyRecord').mockImplementationOnce(async (address, mutate) => {
      await write(address, async () => ({ kind: 'api-key', key: 'newer' }))
      return await write(address, mutate)
    })
    await expect(api.officialUnset(view)).resolves.toEqual(blocked)
    await expect(withOfficialOwner(ctx, async key => key === 'newer')).resolves.toBe(true)
  })

  it('cancels a listing when the local sign-in changes even if the server still replies', async () => {
    const { ctx, api, configure } = await boot()
    const view = await configure()
    let stopped = false
    vi.mocked(transport.callOfficialMcp).mockImplementationOnce(async (_key, _operation, signal) => {
      ctx.emit('muse-account/session-changed')
      stopped = signal?.aborted === true
      return { tools: [{ name: 'late' }] }
    })
    await expect(api.officialCheck(view)).resolves.toEqual(blocked)
    expect(stopped).toBe(true)
    expect(transport.callOfficialMcp).toHaveBeenCalledOnce()
  })

  it('interrupts a model operation when its key changes and discards a late result', async () => {
    const { ctx, api, configure } = await boot()
    const view = await configure()
    let stopped = false
    const action = withOfficialOwner(ctx, async (_key, _id, signal) => {
      await api.officialUnset(view)
      stopped = signal.aborted
      return 'late result'
    })
    await expect(action).rejects.toMatchObject({ code: 'JUBIAN_MCP_OWNER_CHANGED' })
    expect(stopped).toBe(true)
  })

  it('rejects a silent session replacement after dispatch even without a change event', async () => {
    const { ctx, identity, configure } = await boot()
    await configure()
    const run = vi.fn(async () => {
      identity.revision = 'replacement'
      return 'late result'
    })
    await expect(withOfficialOwner(ctx, run)).rejects.toMatchObject({ code: 'JUBIAN_MCP_OWNER_CHANGED' })
    expect(run).toHaveBeenCalledOnce()
  })

  it('honors cancellation before dispatch and while active without copying a private reason', async () => {
    const { ctx, configure } = await boot()
    await configure()
    const run = vi.fn()
    const controller = new AbortController()
    const aborted = { name: 'AbortError', code: 'ABORTED' }
    await expect(withOfficialOwner(ctx, run, AbortSignal.abort(secret))).rejects.toMatchObject(aborted)
    expect(run).not.toHaveBeenCalled()
    const action = withOfficialOwner(ctx, async (_key, _id, signal) => {
      controller.abort(secret)
      signal.throwIfAborted()
    }, controller.signal)
    await expect(action).rejects.toMatchObject(aborted)
    await expect(action).rejects.not.toThrow(secret)
  })

  it('cancels an owner check on peer disconnect and ignores a late directory', async () => {
    const { ctx, configure } = await boot()
    const view = await configure()
    const peer = new AbortController()
    const local = ctx.extend({ invocation: { peer: { principal: { kind: 'owner' } }, signal: peer.signal } })
    let stopped = false
    vi.mocked(transport.callOfficialMcp).mockImplementationOnce(async (_key, _operation, signal) => {
      peer.abort(secret)
      stopped = signal?.aborted === true
      return { tools: [] }
    })
    await expect(local.jubianToken.officialCheck(view)).resolves.toEqual(blocked)
    expect(stopped).toBe(true)
    expect(transport.callOfficialMcp).toHaveBeenCalledOnce()
  })

  it('aborts work on host disposal and suppresses stale output', async () => {
    const { ctx, configure } = await boot()
    await configure()
    let stopped = false
    const action = withOfficialOwner(ctx, async (_key, _id, signal) => {
      await ctx.fiber.dispose()
      stopped = signal.aborted
      return 'late'
    })
    await expect(action).rejects.toMatchObject({ name: 'AbortError', code: 'ABORTED' })
    expect(stopped).toBe(true)
  })

  it('preserves a structured vendor refusal but never attaches a raw foreign error', async () => {
    const { ctx, configure } = await boot()
    await configure()
    const refusal = new transport.OfficialMcpError('JUBIAN_MCP_AUTH')
    await expect(withOfficialOwner(ctx, async () => { throw refusal })).rejects.toBe(refusal)
    const file = new OfficialFileError('JUBIAN_MCP_FILE_RECEIPT')
    await expect(withOfficialOwner(ctx, async () => { throw file })).rejects.toBe(file)
    const rejected = new OfficialProductionError('JUBIAN_MCP_APPROVAL')
    await expect(withOfficialOwner(ctx, async () => { throw rejected })).rejects.toBe(rejected)
    const rights = new OfficialQuoteError('JUBIAN_MCP_QUOTE_RIGHTS')
    await expect(withOfficialOwner(ctx, async () => { throw rights })).rejects.toBe(rights)
    const tainted = Object.assign(new OfficialQuoteError('JUBIAN_MCP_QUOTE_TARIFF'), { cause: new Error(secret) })
    const safe = withOfficialOwner(ctx, async () => { throw tainted })
    await expect(safe).rejects.toMatchObject({ code: 'JUBIAN_MCP_OPERATION_FAILED' })
    await expect(safe).rejects.not.toHaveProperty('cause')
    const stopped = new OfficialProductionError('ABORTED')
    await expect(withOfficialOwner(ctx, async () => { throw stopped })).rejects.toMatchObject({ name: 'AbortError', code: 'ABORTED' })
    const lookalike = Object.assign(new Error(secret, { cause: secret }), { code: rejected.code, name: rejected.name })
    const outcome = withOfficialOwner(ctx, async () => { throw lookalike })
    await expect(outcome).rejects.toMatchObject({ code: 'JUBIAN_MCP_OPERATION_FAILED' })
    await expect(outcome).rejects.not.toThrow(secret)
    await expect(outcome).rejects.not.toHaveProperty('cause')
    const action = withOfficialOwner(ctx, async (key) => { throw new Error(key, { cause: key }) })
    await expect(action).rejects.toMatchObject({ code: 'JUBIAN_MCP_OPERATION_FAILED' })
    await expect(action).rejects.not.toThrow(secret)
    await expect(action).rejects.not.toHaveProperty('cause')
  })
})

describe('official authorization checkpoints', () => {
  it('uses one owner lookup for each local action and checks again only after a successful directory read', async () => {
    const { ctx, api, account, owner } = await boot()
    const lookup = account.verifiedLoginOwner
    const view = await owner()
    expect(lookup).toHaveBeenCalledOnce()
    await api.officialSet(secret, view)
    expect(lookup).toHaveBeenCalledTimes(2)
    await isOfficialSelected(ctx)
    expect(lookup).toHaveBeenCalledTimes(3)
    await expect(api.officialStatus()).resolves.toMatchObject({ state: 'configured' })
    expect(lookup).toHaveBeenCalledTimes(4)
    await expect(api.officialCheck(view)).resolves.toMatchObject({ state: 'verified' })
    expect(lookup).toHaveBeenCalledTimes(6)
    await api.officialUnset(view)
    expect(lookup).toHaveBeenCalledTimes(7)
    await expect(api.officialCheck(view)).resolves.toMatchObject({ state: 'missing' })
    expect(lookup).toHaveBeenCalledTimes(8)
    expect(transport.callOfficialMcp).toHaveBeenCalledOnce()
    expect(account.details).not.toHaveBeenCalled()
    expect(account.status).not.toHaveBeenCalled()
  })

  it('checks the owner between reads and once on return without repeating either provider call', async () => {
    const { ctx, account, configure } = await boot()
    await configure()
    const lookup = account.verifiedLoginOwner.mockClear()
    const action = withOfficialOwner(ctx, async (key, _owner, signal, revalidate) => {
      await transport.callOfficialMcp(key, { name: 'get_balance', args: {} }, signal)
      await revalidate()
      await transport.callOfficialMcp(key, { name: 'get_quota_user_available', args: {} }, signal)
      return 'complete'
    })
    await expect(action).resolves.toBe('complete')
    const [before, middle, after] = lookup.mock.invocationCallOrder
    const [first, second] = vi.mocked(transport.callOfficialMcp).mock.invocationCallOrder
    expect(lookup).toHaveBeenCalledTimes(3)
    expect(transport.callOfficialMcp).toHaveBeenCalledTimes(2)
    expect([before, first, middle, second, after]).toEqual([...lookup.mock.invocationCallOrder,
      ...vi.mocked(transport.callOfficialMcp).mock.invocationCallOrder].sort((a, b) => a - b))
  })

  it.each([
    ['account-not-allowed', 'JUBIAN_MCP_UNAVAILABLE'],
    ['invalid-credentials', 'JUBIAN_MCP_UNAVAILABLE'],
    ['gateway-unavailable', 'JUBIAN_MCP_UNAVAILABLE'],
    ['missing', 'JUBIAN_MCP_SIGNED_OUT'],
    ['different-account', 'JUBIAN_MCP_OWNER_CHANGED'],
    ['different-origin', 'JUBIAN_MCP_OWNER_CHANGED'],
    ['different-username', 'JUBIAN_MCP_OWNER_CHANGED'],
    ['different-login', 'JUBIAN_MCP_OWNER_CHANGED'],
    ['different-key', 'JUBIAN_MCP_OWNER_CHANGED'],
  ] as const)('stops before the next provider request on %s without a local change event', async (reason, code) => {
    const { ctx, identity, account, configure, consoleOff } = await boot()
    await configure()
    const lookup = account.verifiedLoginOwner.mockClear()
    let stopped = false
    const action = withOfficialOwner(ctx, async (key, _owner, signal, revalidate) => {
      await transport.callOfficialMcp(key, { name: 'get_balance', args: {} }, signal)
      switch (reason) {
        case 'missing': lookup.mockResolvedValueOnce(undefined); break
        case 'different-account': identity.id = 'employee-b'; break
        case 'different-origin': consoleOff(); identity.origin = 'https://other.example'; break
        case 'different-username': identity.username = 'other'; break
        case 'different-login':
          lookup.mockResolvedValueOnce({ id: identity.id, username: identity.username, origin: identity.origin, login: 'changed' })
          break
        case 'different-key':
          vi.spyOn(ctx.credentials, 'readRecord').mockResolvedValueOnce({ kind: 'api-key', key: 'silent-rotation' })
          break
        default: lookup.mockRejectedValueOnce(Object.assign(new Error(secret), { code: reason }))
      }
      try { await revalidate() } finally { stopped = signal.aborted }
      return await transport.callOfficialMcp(key, { name: 'query_task', args: { taskId: 1 } }, signal)
    })
    await expect(action).rejects.toMatchObject({ name: 'OfficialOwnerError', code })
    await expect(action).rejects.not.toThrow(secret)
    await expect(action).rejects.not.toHaveProperty('cause')
    expect(stopped).toBe(true)
    expect(lookup).toHaveBeenCalledTimes(2)
    expect(transport.callOfficialMcp).toHaveBeenCalledOnce()
  })

  it('discards a successful reply when permission was withdrawn remotely before return', async () => {
    const { ctx, account, configure } = await boot()
    await configure()
    const lookup = account.verifiedLoginOwner.mockClear()
    const action = withOfficialOwner(ctx, async (key, _owner, signal) => {
      await transport.callOfficialMcp(key, { name: 'get_balance', args: {} }, signal)
      lookup.mockRejectedValueOnce(Object.assign(new Error(secret), { code: 'account-not-allowed' }))
      return 'restricted output'
    })
    await expect(action).rejects.toMatchObject({ name: 'OfficialOwnerError', code: 'JUBIAN_MCP_UNAVAILABLE' })
    expect(lookup).toHaveBeenCalledTimes(2)
    expect(transport.callOfficialMcp).toHaveBeenCalledOnce()
  })

  it('refuses a late directory result and does not recheck a malformed provider response', async () => {
    const { api, account, configure } = await boot()
    const view = await configure()
    const lookup = account.verifiedLoginOwner.mockClear()
    vi.mocked(transport.callOfficialMcp).mockImplementationOnce(async () => {
      lookup.mockRejectedValueOnce(new Error(secret))
      return { tools: [{ name: 'late' }] }
    }).mockResolvedValueOnce({ tools: [{ invalid: true }] })
    await expect(api.officialCheck(view)).resolves.toEqual(blocked)
    expect(lookup).toHaveBeenCalledTimes(2)
    await expect(api.officialCheck(view)).resolves.toEqual(blocked)
    expect(lookup).toHaveBeenCalledTimes(3)
    expect(transport.callOfficialMcp).toHaveBeenCalledTimes(2)
  })

  it('preserves a rejected checkpoint even when the consumer catches it and returns a value', async () => {
    const { ctx, account, configure } = await boot()
    await configure()
    const lookup = account.verifiedLoginOwner.mockClear()
    const action = withOfficialOwner(ctx, async (_key, _owner, _signal, revalidate) => {
      lookup.mockResolvedValueOnce(undefined)
      return await revalidate().catch(() => 'discard me')
    })
    await expect(action).rejects.toMatchObject({ name: 'OfficialOwnerError', code: 'JUBIAN_MCP_SIGNED_OUT' })
    expect(lookup).toHaveBeenCalledTimes(2)
    expect(transport.callOfficialMcp).not.toHaveBeenCalled()
  })

  it.each(['JUBIAN_MCP_AUTH', 'JUBIAN_MCP_RATE_LIMIT', 'JUBIAN_MCP_TIMEOUT', 'foreign'] as const)(
    'ends on %s without a provider retry or a further Muse identity check', async (code) => {
      const { ctx, account, configure } = await boot()
      await configure()
      const lookup = account.verifiedLoginOwner.mockClear()
      const failure = code === 'foreign' ? new Error(secret) : new transport.OfficialMcpError(code)
      vi.mocked(transport.callOfficialMcp).mockRejectedValueOnce(failure)
      const action = withOfficialOwner(ctx, async (key, _owner, signal) =>
        await transport.callOfficialMcp(key, { name: 'get_balance', args: {} }, signal))
      if (code === 'foreign') await expect(action).rejects.toMatchObject({ code: 'JUBIAN_MCP_OPERATION_FAILED' })
      else await expect(action).rejects.toBe(failure)
      await expect(action).rejects.not.toThrow(secret)
      expect(lookup).toHaveBeenCalledOnce()
      expect(transport.callOfficialMcp).toHaveBeenCalledOnce()
    })
})
