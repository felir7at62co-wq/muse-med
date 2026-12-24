/** The personal computer list passes through the real account service, saved-session reader and HTTP adapter. */
import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as accountPlugin from '../src/index.ts'
import { oldSessionFixture } from './model-routing-fixture.ts'
import { MuseAccountController } from '../src/account.ts'
import { createMuseAccountGateway } from '../src/gateway.ts'
import { MuseAccountService } from '../src/service.ts'
import { readMuseSession, writeMuseSession } from '../src/session.ts'

const baseUrl = 'https://muse.example'
const username = 'writer'
const token = 'fixture-session-value'
const cookie = '__Host-muse-dev=' + token
const device = {
  id: 'd4cb93a1-55e5-4aff-a81c-0c1784db8be7', name: '工作室', platform: 'darwin',
  lastSeenAt: 1798099200000, state: 'online',
}
const legacy = {
  id: 'b275618f-8a6d-4b7c-b245-246a53157faa', name: '电脑 · b275618f', platform: 'unknown',
  lastSeenAt: null, state: 'offline',
}

async function fixture(fetcher: typeof fetch, pinned = false) {
  const root = await mkdtemp(join(tmpdir(), 'muse-computers-'))
  const context = new Context()
  onTestFinished(async () => {
    await context.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const sessionFile = join(root, 'session.json')
  const pin = join(root, 'account-pin')
  const controller = new MuseAccountController({
    baseUrl, sessionFile, gateway: createMuseAccountGateway(baseUrl, 2000, fetcher),
    ...(pinned ? { accountPinFile: pin } : {}),
  })
  await context.plugin(MuseAccountService, { controller })
  const call = (kind: string) => context.extend({ invocation: { peer: { principal: { kind } } } }).museAccount.computers()
  const save = async (name = username, origin = baseUrl) => writeMuseSession(sessionFile, { baseUrl: origin, cookie, username: name })
  return { call, save, pin, stored: async () => readMuseSession(sessionFile, baseUrl) }
}

it('uses only the owner cookie on a fixed GET without requiring this desktop to connect, and strips unrelated fields', async () => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({
    accountId: 'private', cookie,
    devices: [{ ...device, localAuthorization: cookie, url: '/desktop/other/' }, { ...legacy, password: 'private' }],
  }))
  const f = await fixture(fetcher)
  await f.save()
  const stored = await f.stored()
  await expect(f.call('guest')).rejects.toMatchObject({ code: 'muse-account/not-owner' })
  expect(fetcher).not.toHaveBeenCalled()
  await expect(f.call('owner')).resolves.toEqual({ devices: [device, legacy] })
  expect(fetcher).toHaveBeenCalledOnce()
  const [input, init] = fetcher.mock.calls[0]!
  const request = new Request(input, init)
  expect(request.url).toBe(baseUrl + '/api/desktop/devices')
  expect(request.method).toBe('GET')
  expect(request.redirect).toBe('manual')
  expect(request.headers.get('cookie')).toBe(cookie)
  expect(request.headers.get('accept')).toBe('application/json')
  expect(request.body).toBeNull()
  expect(await f.stored()).toEqual(stored)
})

it('keeps a device label from echoing the cookie or its value', async () => {
  const f = await fixture(async () => Response.json({ devices: [{ ...device, name: cookie + ' ' + token }] }))
  await f.save()
  const result = await f.call('owner')
  expect(result.devices[0]?.name).toBe('[redacted secret] [redacted secret]')
})

it('distinguishes an absent or wrong-origin login from an empty list', async () => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ devices: [] }))
  const f = await fixture(fetcher)
  await expect(f.call('owner')).rejects.toMatchObject({ code: 'muse-account/invalid-credentials' })
  await f.save(username, 'https://other.example')
  await expect(f.call('owner')).rejects.toMatchObject({ code: 'muse-account/invalid-credentials' })
  expect(fetcher).not.toHaveBeenCalled()
  await f.save()
  await expect(f.call('owner')).resolves.toEqual({ devices: [] })
})

it.each(['another-user', username])('discards an in-flight response after a new login for %s', async (name) => {
  const f = await fixture(async () => {
    await f.save(name)
    return Response.json({ devices: [device] })
  })
  await f.save()
  const before = await f.stored()
  await expect(f.call('owner')).rejects.toMatchObject({ code: 'muse-account/invalid-credentials' })
  const after = await f.stored()
  expect(after?.revision).not.toBe(before?.revision)
  expect(after?.username).toBe(name)
})

it('checks a pinned account before fetching and before returning the list without altering the login', async () => {
  const id = '123456789abcdeff'
  const paths: string[] = []
  const f = await fixture(async (input) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input)
    paths.push(pathname)
    if (pathname === '/api/muse.account') return Response.json({ username, accountId: id })
    await writeFile(f.pin, '0000000000000000')
    return Response.json({ devices: [device] })
  }, true)
  await f.save()
  const saved = await f.stored()
  await expect(f.call('owner')).rejects.toMatchObject({ code: 'muse-account/account-not-allowed' })
  expect(paths).toEqual(['/api/muse.account'])
  await writeFile(f.pin, id)
  await expect(f.call('owner')).rejects.toMatchObject({ code: 'muse-account/account-not-allowed' })
  expect(paths).toEqual(['/api/muse.account', '/api/muse.account', '/api/desktop/devices'])
  expect(await f.stored()).toEqual(saved)
})

it.each([
  [303, 'invalid-credentials'], [401, 'invalid-credentials'], [404, 'gateway-rejected'],
  [429, 'rate-limited'], [503, 'gateway-unavailable'],
] as const)('reports HTTP %i once without leaking response data or signing the user out', async (status, code) => {
  const fetcher = vi.fn<typeof fetch>(async () => new Response(cookie, { status, headers: { location: 'https://other.example' } }))
  const f = await fixture(fetcher)
  await f.save()
  const saved = await f.stored()
  const message: unknown = expect.not.stringContaining(token)
  await expect(f.call('owner')).rejects.toMatchObject({ code: 'muse-account/' + code, details: {}, message })
  expect(fetcher).toHaveBeenCalledOnce()
  expect(await f.stored()).toEqual(saved)
})

it.each([
  ['invalid UUID', { ...device, id: '../other' }], ['non-printing name', { ...device, name: '\n' }],
  ['unsupported platform', { ...device, platform: 'other' }], ['unsupported state', { ...device, state: 'pending' }],
  ['invalid timestamp', { ...device, lastSeenAt: 8640000000000001 }], ['duplicate device', device],
] as const)('refuses the complete response for %s', async (reason, row) => {
  const f = await fixture(async () => Response.json({ devices: [reason === 'duplicate device' ? device : legacy, row] }))
  await f.save()
  await expect(f.call('owner')).rejects.toMatchObject({ code: 'muse-account/gateway-rejected', details: {} })
})

it('accepts the gateway device limit and rejects one extra binding without silently truncating', async () => {
  const devices = Array.from({ length: 1001 }, (_, i) => ({
    ...device, name: '机'.repeat(80), id: '00000000-0000-0000-0000-' + String(i).padStart(12, '0'),
  }))
  let count = 1000
  const f = await fixture(async () => Response.json({ devices: devices.slice(0, count) }))
  await f.save()
  expect((await f.call('owner')).devices).toHaveLength(1000)
  count += 1
  await expect(f.call('owner')).rejects.toMatchObject({ code: 'muse-account/gateway-rejected' })
})

it('loads the owner query from the product plugin with remote access disabled and no browser shortcut', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-computers-loader-'))
  const { ctx } = await oldSessionFixture(false, root)
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.origin !== baseUrl || url.pathname !== '/api/desktop/devices') return new Response(null, { status: 404 })
    return Response.json({ devices: [legacy] })
  })
  try {
    ctx.loader.builtins['account-under-test'] = accountPlugin
    const id = await ctx.loader.create({ name: 'cordis:account-under-test', config: { baseUrl, accountHome: root, remoteAccess: false } })
    await ctx.loader.await()
    await ctx.loader.resolve(id).fiber?.await()
    const service = ctx.get('museAccount')
    if (!(service instanceof MuseAccountService)) throw new Error('Account service was not mounted')
    await writeMuseSession(join(root, 'session.json'), { baseUrl, cookie, username })
    await expect(service.computers()).resolves.toEqual({ devices: [legacy] })
    await expect(service.status({})).resolves.toEqual({ state: 'signed-in', username, verified: false })
  } finally {
    await ctx.fiber.dispose()
    fetcher.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})
