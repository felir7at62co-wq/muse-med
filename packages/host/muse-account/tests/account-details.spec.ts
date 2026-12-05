import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { MuseAccountController } from '../src/account.ts'
import { createMuseAccountGateway, MuseGatewayError } from '../src/gateway.ts'
import { MuseAccountService } from '../src/service.ts'
import { readMuseSession, writeMuseSession } from '../src/session.ts'
import { accountDetailsFixture } from './account-details-fixture.ts'
import { readMuseAccountDetails } from '../src/account-details.ts'

const roots: string[] = []
const contexts: Context[] = []
const baseUrl = 'https://muse.example'
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

function fullDetailsTransport(fetcher: typeof fetch): typeof fetch {
  return async (input, init) => new URL(input instanceof Request ? input.url : input).pathname === '/api/muse/identity'
    ? new Response(null, { status: 404 }) : fetcher(input, init)
}

async function controller(fetcher: typeof fetch): Promise<{ account: MuseAccountController; file: string }> {
  const root = await mkdtemp(join(tmpdir(), 'muse-account-details-'))
  roots.push(root)
  const file = join(root, 'session.json')
  return { file, account: new MuseAccountController({ baseUrl, sessionFile: file,
    gateway: createMuseAccountGateway(baseUrl, 1000, fullDetailsTransport(fetcher)) }) }
}

it('returns only validated own profile and usage fields through the Remote account service', async () => {
  const expected = accountDetailsFixture()
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    expect(new URL(url instanceof Request ? url.url : url).href).toBe(baseUrl + '/api/muse.account/details?period=7d&offset=50&limit=50')
    expect(new Headers(init?.headers).get('cookie')).toBe('__Host-muse=writer')
    return Response.json({ ...expected, cookie: 'PRIVATE_COOKIE', account: { ...expected.account, token: 'PRIVATE_TOKEN' } })
  })
  const { account, file } = await controller(fetcher)
  await writeMuseSession(file, { baseUrl, cookie: '__Host-muse=writer', username: 'writer' })
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(MuseAccountService, { controller: account })
  expect(await ctx.museAccount.details({ period: '7d', offset: 50, limit: 50 })).toEqual(expected)
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it.each(['invalid JSON', 'negative tokens', 'invalid group', 'invalid date', 'too many recent rows'])(
  'rejects %s without returning raw gateway data', async (kind) => {
    const data = accountDetailsFixture()
    let body = JSON.stringify(data)
    if (kind === 'invalid JSON') body = 'PRIVATE_RAW_BODY'
    if (kind === 'negative tokens') body = JSON.stringify({ ...data, usage: { ...data.usage, summary: { ...data.usage.summary, inputTokens: -1 } } })
    if (kind === 'invalid group') body = JSON.stringify({ ...data, groups: [{ id: 'bad', name: 'private', description: '' }] })
    if (kind === 'invalid date') body = JSON.stringify({ ...data, account: { ...data.account, createdAt: 'bad date' } })
    if (kind === 'too many recent rows') body = JSON.stringify({ ...data, usage: { ...data.usage, recent: Array(101).fill(data.usage.recent[0]) } })
    const gateway = createMuseAccountGateway(baseUrl, 1000, fullDetailsTransport(async () => new Response(body)))
    await expect(gateway.details('__Host-muse=private', {})).rejects.toMatchObject({ code: 'gateway-rejected',
      message: 'MUSE account gateway: gateway-rejected' })
  },
)

it('rejects an oversized response and releases the reader', async () => {
  let cancelled = false
  const gateway = createMuseAccountGateway(baseUrl, 1000, fullDetailsTransport(async () => new Response(new ReadableStream({
    pull(stream) { stream.enqueue(new Uint8Array(4 * 1024 * 1024 + 1)) },
    cancel() { cancelled = true },
  }))))
  await expect(gateway.details('__Host-muse=private', {})).rejects.toMatchObject({ code: 'gateway-rejected' })
  expect(cancelled).toBe(true)
})

it('preserves legacy identities without inventing a synchronized department', async () => {
  const expected = accountDetailsFixture()
  const identity = expected.account.feishuIdentities[0]!
  const legacy = { ...expected, account: { ...expected.account, feishuIdentities: [{
    name: identity.name, tenantKey: identity.tenantKey, boundAt: identity.boundAt, lastLoginAt: null,
  }] } }
  expect(await readMuseAccountDetails(Response.json(legacy))).toEqual(legacy)
})

it('preserves all 257 legal Feishu bindings in full personal details', async () => {
  const expected = accountDetailsFixture()
  const identities = Array.from({ length: 257 }, (_, index) => ({ ...expected.account.feishuIdentities[0], name: 'Member ' + String(index) }))
  const gateway = createMuseAccountGateway(baseUrl, 1000, fullDetailsTransport(async () => Response.json({ ...expected,
    account: { ...expected.account, feishuIdentities: identities },
  })))
  const result = await gateway.details('__Host-muse=private', {})
  if (result.protocol === 'account-data-v1') throw new Error('Expected full details protocol')
  expect(result.account.feishuIdentities).toEqual(identities)
  expect(result.account.feishuIdentities).toHaveLength(257)
})

it.each([
  ['missing capability', 404, null], ['unknown route error', 503, 'PRIVATE_ROUTE_ERROR'],
  ['unsupported capability', 403, 'PRIVATE_ROUTE_REFUSAL'], ['empty response', 204, null],
  ['HTML page', 200, '<html>PRIVATE_HTML_PAGE</html>'], ['non-capability JSON', 200, '{"version":2}'],
] as const)('reads full details after an unrecognized %s response', async (_kind, status, body) => {
  const expected = accountDetailsFixture(), calls: URL[] = []
  const gateway = createMuseAccountGateway(baseUrl, 1000, async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    calls.push(url)
    expect(new Headers(init?.headers).get('cookie')).toBe('__Host-muse=writer')
    expect(init?.redirect).toBe('manual')
    if (url.pathname === '/api/muse/identity') return new Response(body, { status })
    if (url.pathname === '/api/muse.account/details') return Response.json(expected)
    throw new Error('Unexpected personal API request')
  })
  await expect(gateway.details('__Host-muse=writer', {})).resolves.toEqual(expected)
  expect(calls.map(url => url.pathname)).toEqual(['/api/muse/identity', '/api/muse.account/details'])
})

it.each([303, 401, 429])('retains capability-probe HTTP %i without reading full details', async (status) => {
  const fetcher = vi.fn<typeof fetch>(async () => new Response('PRIVATE_CAPABILITY_ERROR', { status }))
  await expect(createMuseAccountGateway(baseUrl, 1000, fetcher).details('__Host-muse=writer', {}))
    .rejects.toMatchObject({ code: status === 429 ? 'rate-limited' : 'invalid-credentials' })
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(fetcher.mock.calls.map(([input]) => new URL(input instanceof Request ? input.url : input).pathname)).toEqual(['/api/muse/identity'])
})

it.each([
  { version: 1 }, { version: 1, accountId: 'invalid', username: 'writer' },
  { version: 1, accountId: '0123456789abcdef', username: '' },
])('rejects a malformed declared personal capability %j', async (identity) => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ ...identity, private: 'PRIVATE_CAPABILITY_FIELD' }))
  await expect(createMuseAccountGateway(baseUrl, 1000, fetcher).details('__Host-muse=writer', {}))
    .rejects.toMatchObject({ code: 'gateway-rejected', message: 'MUSE account gateway: gateway-rejected' })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('preserves a full-details service failure after a missing personal capability', async () => {
  const calls: string[] = []
  const gateway = createMuseAccountGateway(baseUrl, 1000, async (input) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname
    calls.push(path)
    return path === '/api/muse/identity' ? new Response(null, { status: 404 }) : new Response('PRIVATE_FULL_FAILURE', { status: 503 })
  })
  await expect(gateway.details('__Host-muse=writer', {}))
    .rejects.toMatchObject({ code: 'gateway-unavailable', message: 'MUSE account gateway: gateway-unavailable' })
  expect(calls).toEqual(['/api/muse/identity', '/api/muse.account/details'])
})

it('bounds absent and interrupted response bodies without retaining transport diagnostics', async () => {
  await expect(readMuseAccountDetails(new Response(null))).rejects.toMatchObject({ code: 'gateway-rejected' })
  const interrupted = new Response(new ReadableStream({ start(stream) { stream.error(new Error('PRIVATE_NETWORK_DETAIL')) } }))
  await expect(readMuseAccountDetails(interrupted)).rejects.toMatchObject({ code: 'gateway-unavailable',
    message: 'MUSE account gateway: gateway-unavailable' })
})

it('does not make a details request while signed out', async () => {
  const fetcher = vi.fn<typeof fetch>()
  const { account } = await controller(fetcher)
  await expect(account.details({})).rejects.toMatchObject({ code: 'invalid-credentials' })
  expect(fetcher).not.toHaveBeenCalled()
})

it('discards an old account response after another login is saved', async () => {
  let entered!: () => void, release!: () => void
  const started = new Promise<void>((resolve) => { entered = resolve })
  const gate = new Promise<void>((resolve) => { release = resolve })
  const { account, file } = await controller(async () => { entered(); await gate; return Response.json(accountDetailsFixture()) })
  await writeMuseSession(file, { baseUrl, cookie: '__Host-muse=writer', username: 'writer' })
  const request = account.details({})
  await started
  await writeMuseSession(file, { baseUrl, cookie: '__Host-muse=new', username: 'new' })
  release()
  await expect(request).rejects.toMatchObject({ code: 'invalid-credentials' })
  expect((await readMuseSession(file, baseUrl))?.username).toBe('new')
})

it.each([401, 429, 503])('contains details HTTP %i and preserves storage except confirmed invalid login', async (status) => {
  const { account, file } = await controller(async () => new Response('PRIVATE_BODY', { status }))
  await writeMuseSession(file, { baseUrl, cookie: '__Host-muse=writer', username: 'writer' })
  await expect(account.details({})).rejects.toMatchObject({ code: status === 401 ? 'invalid-credentials'
    : status === 429 ? 'rate-limited' : 'gateway-unavailable' })
  expect(await readMuseSession(file, baseUrl)).toEqual(status === 401 ? null : expect.objectContaining({ username: 'writer' }))
})

it('uses a bounded service failure when private details or usage transport fails', async () => {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(MuseAccountService, { controller: {
    status: async () => ({ state: 'signed-out' }), login: async () => { throw new Error('unused') }, logout: async () => ({ state: 'signed-out' }),
    details: async () => { throw new MuseGatewayError('gateway-unavailable') },
    usage: async () => { throw new MuseGatewayError('rate-limited') },
  } })
  await expect(ctx.museAccount.details({})).rejects.toMatchObject({ code: 'muse-account/gateway-unavailable' })
  await expect(ctx.museAccount.usage({})).rejects.toMatchObject({ code: 'muse-account/rate-limited' })
})

it('returns the controller usage page through the Remote account service', async () => {
  const page = { version: 1 as const, coverage: { transport: 'relay-only' as const, direct: 'unobserved' as const }, from: '2026-11-11',
    to: '2026-11-17', summary: { requests: 0, completedRequests: 0, failedRequests: 0, pendingRequests: 0, unknownRequests: 0,
      reportedUsageRequests: 0, partialUsageRequests: 0, unreportedUsageRequests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    items: [], nextCursor: null, health: { state: 'ok' as const } }
  const usage = vi.fn(async () => page)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(MuseAccountService, { controller: {
    status: async () => ({ state: 'signed-out' }), login: async () => { throw new Error('unused') }, logout: async () => ({ state: 'signed-out' }),
    details: async () => { throw new Error('unused') }, usage,
  } })
  expect(await ctx.museAccount.usage({ period: '7d' })).toBe(page)
  expect(usage).toHaveBeenCalledExactlyOnceWith({ period: '7d' })
})
