/** Host grants for project editing use the real local credential owner and a simulated official read. */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { registerOfficialBinding } from '../src/official-binding.ts'
import * as transport from '../src/official-transport.ts'
import { JubianToken } from '../src/token.ts'

const fixtureKey = 'offline-binding-secret'
const digest = 'a'.repeat(64)

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function fixture() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Unexpected network request') }))
  const read = vi.spyOn(transport, 'callOfficialMcp').mockResolvedValue({ scriptId: '42', projectId: 42 })
  await ctx.plugin(MemoryCredentials, { JUBIANAI_ADMIN_TOKEN: 'unused-old-key' })
  await ctx.plugin(JubianToken, { officialMcp: true })
  const profile = { id: 'person', username: 'local', login: 'private-view', origin: 'https://muse.example' }
  const account = vi.fn(async () => ({ ...profile }))
  ctx.provide('museAccount', { verifiedLoginOwner: account, loginIdentity: async () => profile.login })
  const { owner } = await ctx.jubianToken.officialStatus()
  if (!owner) throw new Error('Missing fixture owner')
  await expect(ctx.jubianToken.officialSet(fixtureKey, owner)).resolves.toMatchObject({ state: 'configured' })
  const plugin = ctx.plugin({ name: 'offline-binding', inject: ['credentials'], apply: registerOfficialBinding })
  await plugin.await()
  const verify = ctx.get('jubianOfficialBinding')
  if (!verify) throw new Error('Missing official binding verifier')
  const abort = new AbortController()
  const check = (reviewed?: string) => verify(42, digest, abort.signal, reviewed)
  return { ctx, account: account.mockClear(), profile, owner, verify, check, abort, plugin, read }
}

it('requires a safe positive ID before opening an account, and uses only the official detail operation', async () => {
  const f = await fixture()
  for (const invalid of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await expect(f.verify(invalid, digest, f.abort.signal)).rejects.toMatchObject({ code: 'INVALID_ARGS' })
  }
  expect(f.account).not.toHaveBeenCalled()
  expect(f.read).not.toHaveBeenCalled()
  const permit = await f.check()
  expect(permit.fingerprint).toMatch(/^[0-9a-f]{64}$/u)
  expect(permit.fingerprint).not.toBe(digest)
  expect(JSON.stringify(permit)).toEqual(JSON.stringify({ fingerprint: permit.fingerprint }))
  expect(f.read).toHaveBeenCalledExactlyOnceWith(fixtureKey, { name: 'get_script_detail', args: { scriptId: 42 } }, expect.any(AbortSignal))
  await expect(f.verify(43, digest, f.abort.signal, permit.fingerprint)).rejects.toMatchObject({ code: 'INVALID_ARGS' })
  await expect(f.verify(42, 'b'.repeat(64), f.abort.signal, permit.fingerprint)).rejects.toMatchObject({ code: 'INVALID_ARGS' })
  expect(f.read).toHaveBeenCalledTimes(1)
  expect(permit.assertCurrent).not.toThrow()
  await expect(f.check(permit.fingerprint)).resolves.toMatchObject({ fingerprint: permit.fingerprint })
  expect(f.read).toHaveBeenCalledTimes(2)
  expect(fetch).not.toHaveBeenCalled()
})

it.each([
  [{ scriptId: 42 }], [{ projectId: '42' }], [{ scriptId: '42', projectId: 42 }],
])('accepts matching official identifiers %j', async (data) => {
  const f = await fixture()
  f.read.mockResolvedValueOnce(data)
  expect((await f.check()).assertCurrent).not.toThrow()
})

it.each([
  [null], [[]], [{}], [{ id: 42 }], [{ scriptId: 41 }], [{ projectId: '43' }],
  [{ scriptId: 42, projectId: '042' }], [{ scriptId: 42, projectId: null }],
  [{ scriptId: '42.0', projectId: 42 }], [{ projectId: 42, scriptId: 43 }],
  [{ scriptId: 42, success: false }], [{ scriptId: 42, code: 403 }], [{ projectId: 42, isError: true }],
])('rejects absent, malformed or contradictory project evidence %j', async (data) => {
  const f = await fixture()
  f.read.mockResolvedValueOnce(data)
  await expect(f.check()).rejects.toMatchObject({ code: 'JUBIAN_MCP_PROJECT_UNCONFIRMED' })
  expect(f.read).toHaveBeenCalledTimes(1)
})

it('does not retry an official authorization failure or reveal the provider response', async () => {
  const f = await fixture()
  f.read.mockRejectedValueOnce(new transport.OfficialMcpError('JUBIAN_MCP_AUTH'))
  const blocked = f.check()
  await expect(blocked).rejects.toMatchObject({ code: 'JUBIAN_MCP_AUTH' })
  await expect(blocked).rejects.not.toThrow(fixtureKey)
  expect(f.read).toHaveBeenCalledTimes(1)
  expect(f.account).toHaveBeenCalledTimes(1)
})

it('drops a grant on an account event, official key rotation, cancellation or disposal, including after the read', async () => {
  const f = await fixture()
  const first = await f.check()
  f.ctx.emit('muse-account/session-changed')
  expect(first.assertCurrent).toThrow(/connection changed/u)
  await expect(f.check(first.fingerprint)).rejects.toMatchObject({ code: 'INVALID_ARGS' })
  const second = await f.check()
  await f.ctx.jubianToken.officialSet('rotated-fixture', f.owner)
  expect(second.assertCurrent).toThrow(/connection changed/u)
  await expect(f.check(second.fingerprint)).rejects.toMatchObject({ code: 'INVALID_ARGS' })
  const third = await f.check()
  const other = await f.verify(42, digest, new AbortController().signal)
  f.abort.abort()
  expect(third.assertCurrent).toThrow()
  expect(other.assertCurrent).not.toThrow()
  await f.plugin.dispose()
  expect(f.ctx.get('jubianOfficialBinding')).toBeUndefined()
  expect(other.assertCurrent).toThrow(/connection changed/u)
  expect(f.read).toHaveBeenCalledTimes(4)
})
