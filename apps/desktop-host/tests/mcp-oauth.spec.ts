/** Exercise the panel's OAuth listener and single-use code through its Cordis-owned gateway. */
import { Context } from '@deepseek-ai/cordis'
import assert from 'node:assert/strict'
import http, { type Server } from 'node:http'
import { syncBuiltinESMExports } from 'node:module'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'

interface OAuthStartResult {
  flowId: string
  authUrl: string
  redirectUri: string
  expiresInSeconds: number
}

interface OAuthPollResult {
  status: 'pending' | 'done' | 'failed'
  serverName: string
  expiresAt?: number | null
  header?: string
  error?: string
}

interface GatewayFixture {
  readRows(): Promise<{
    path: string
    raw: string
    managed: { name: string; config: { transport: string; serverName: string; url: string } }[]
    external: never[]
    foreign: { entries: never[]; raw: string }
  }>
  dshHomeOf(): string
  patchPath(): string
  writeAuthHeader(serverName: string, value: string | undefined, signal?: AbortSignal): Promise<void>
  oauthStart(payload: unknown): Promise<OAuthStartResult>
  oauthPoll(payload: unknown): Promise<OAuthPollResult>
}

interface GatewayConstructor {
  new(ctx: Context): GatewayFixture
  readonly prototype: GatewayFixture
}

// The panel owns a separate compiler program; load its real source without adding it to the Host aggregate.
const gatewayUrl = new URL('../../../third_party/plugins/dsh-skill-mcp-panel/src/mcp/gateway.ts', import.meta.url).href
const oauthUrl = new URL('../../../third_party/plugins/dsh-skill-mcp-panel/src/oauth.ts', import.meta.url).href
const { McpManagerGateway } = await import(gatewayUrl) as { McpManagerGateway: GatewayConstructor }
const { oauthFile } = await import(oauthUrl) as { oauthFile: (home: string) => string }

const originalFetch = globalThis.fetch

/** Read a fetch input's URL without stringifying a Request object. */
function fetchUrl(input: Parameters<typeof fetch>[0]): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

/** Preserve the real gateway's unload Error as the fetch rejection reason. */
function abortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason
  assert.ok(reason instanceof Error, 'The OAuth gateway must cancel with its original Error')
  return reason
}
const metadata = {
  authorization_endpoint: 'https://oauth-fixture.invalid/authorize',
  token_endpoint: 'https://oauth-fixture.invalid/token',
  registration_endpoint: 'https://oauth-fixture.invalid/register',
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  syncBuiltinESMExports()
  globalThis.fetch = originalFetch
})

/** Isolate files and listeners; external requests never leave this process. */
async function fixture(url = 'https://oauth-fixture.invalid/mcp') {
  const home = await mkdtemp(join(tmpdir(), 'muse-oauth-lifecycle-'))
  const ctx = new Context()
  let gateway!: GatewayFixture
  const servers: Server[] = []
  const createServer = http.createServer.bind(http)
  vi.spyOn(http, 'createServer').mockImplementation((...args: Parameters<typeof createServer>) => {
    const server = createServer(...args)
    servers.push(server)
    return server
  })
  syncBuiltinESMExports()
  const fiber = ctx.plugin((scope) => { gateway = new McpManagerGateway(scope) })
  await fiber
  gateway.readRows = async () => ({ path: '', raw: '', managed: [
    { name: '@deepseek-ai/dsh-mcp-client', config: { transport: 'streamable-http', serverName: 'fixture', url } },
  ], external: [], foreign: { entries: [], raw: '' } })
  gateway.dshHomeOf = () => home
  let headerWrites = 0
  gateway.writeAuthHeader = async () => { headerWrites += 1 }
  const tokenRequested = Promise.withResolvers<RequestInit | undefined>()
  const tokenResponse = Promise.withResolvers<Response>()
  const polls: Promise<unknown>[] = []
  const poll = gateway.oauthPoll.bind(gateway)
  gateway.oauthPoll = (input) => {
    const pending = poll(input)
    polls.push(pending)
    return pending
  }
  let tokenCalls = 0
  globalThis.fetch = vi.fn<typeof fetch>(async (input, init) => {
    assert.match(fetchUrl(input), /^https:\/\/oauth-fixture\.invalid\//u)
    if (!fetchUrl(input).endsWith('/token')) return Response.json(metadata)
    tokenCalls += 1
    tokenRequested.resolve(init)
    return tokenResponse.promise
  })
  return {
    ctx, fiber, gateway, home, servers, tokenRequested, tokenResponse,
    tokenCalls: () => tokenCalls,
    headerWrites: () => headerWrites,
    async start() { return gateway.oauthStart({ serverName: 'fixture', clientId: 'fixture-client' }) },
    async authorize(start: { authUrl: string; redirectUri: string }) {
      const callback = new URL(start.redirectUri)
      callback.searchParams.set('code', 'fixture-code')
      callback.searchParams.set('state', new URL(start.authUrl).searchParams.get('state')!)
      await originalFetch(callback)
    },
    async close() {
      tokenResponse.resolve(Response.json({ access_token: 'fixture-access', expires_in: 3600 }))
      await Promise.allSettled(polls)
      await fiber.dispose()
      await ctx.fiber.dispose()
      for (const server of servers) if (server.listening) {
        server.closeAllConnections()
        await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
      }
      await rm(home, { recursive: true, force: true })
    },
  }
}

const devOrigin = 'https://dev.muse.aigc-pipeline.cn'
const devResource = devOrigin + '/api/muse/mcp'
const resourcePath = '/.well-known/oauth-protected-resource/api/muse/mcp'
const serverPath = '/.well-known/oauth-authorization-server'

/** Route all development requests into the gateway's real OAuth handlers and an in-memory connection store. */
async function developmentSite(db: DatabaseSync) {
  const { createAgentOAuth } = await import(new URL('../../../services/muse-accounts/agent-oauth.mjs', import.meta.url).href) as {
    createAgentOAuth: (options: object) => { handle(req: object, res: object, path: string): Promise<boolean> }
  }
  const { createAgentAccessStore } = await import(new URL('../../../services/muse-accounts/agent-access.mjs', import.meta.url).href) as {
    createAgentAccessStore: (db: DatabaseSync) => object
  }
  const account = { id: 'fixture', username: 'fixture', revision: 1, feishuIdentities: [{}] }
  const oauth = createAgentOAuth({
    access: createAgentAccessStore(db), accounts: { get: () => account }, publicOrigin: devOrigin,
    session: () => ({ account, token: 'test-session' }), rate: () => true, originOK: (req: { origin: string }) => req.origin === devOrigin,
    scopes: ['gen.read', 'fanqie.read', 'data.read', 'dl.use', 'fanqie.reserve', 'fanqie.publish', 'novel.use', 'knowledge.read'],
    page: (_title: string, html: string) => html, escape: (value: string) => value,
    form: (req: { body: string }) => new URLSearchParams(req.body),
    reply(res: { result?: Response }, status: number, body: string, headers: HeadersInit) {
      res.result = new Response(body, { status, headers })
    },
  })
  const calls: string[] = []
  const request: typeof fetch = async (input, init = {}) => {
    const url = new URL(fetchUrl(input), devOrigin)
    assert.equal(url.origin, devOrigin)
    calls.push(url.pathname)
    const body = init.body ?? ''
    assert.ok(typeof body === 'string')
    if (url.pathname !== '/oauth/authorize') assert.equal(init.redirect, 'error')
    if (url.pathname === '/oauth/token') assert.equal(new URLSearchParams(body).get('resource'), devResource)
    const req = Object.assign([Buffer.from(body)], {
      method: init.method ?? 'GET', url: url.href, origin: new Headers(init.headers).get('origin'), body,
    })
    const res: { result?: Response } = {}
    if (!await oauth.handle(req, res, url.pathname)) return new Response('', { status: 404 })
    assert.ok(res.result)
    return res.result
  }
  return { request, calls }
}

describe('Muse development MCP connection', () => {
  it.each([resourcePath, serverPath])('asks only for shared read access when %s offers fewer scopes', async (path) => {
    const f = await fixture(devResource)
    const db = new DatabaseSync(':memory:')
    try {
      const site = await developmentSite(db)
      globalThis.fetch = async (input, init) => {
        const response = await site.request(input, init)
        if (new URL(fetchUrl(input)).pathname !== path) return response
        const document: unknown = await response.json()
        assert.ok(document && typeof document === 'object')
        return Response.json({ ...document, scopes_supported: ['gen.read', 'data.read', 'knowledge.read'] })
      }
      const start = await f.gateway.oauthStart({ serverName: 'fixture' })
      const query = new URL(start.authUrl).searchParams
      expect(query.get('scope')).toBe('data.read')
      expect(query.get('resource')).toBe(devResource)
      expect(site.calls).toEqual([resourcePath, serverPath, '/oauth/register'])
      expect(f.headerWrites()).toBe(0)
    } finally { db.close(); await f.close() }
  })

  it.each(['read', 'download', 'deny'])('starts with the full resource URL and respects consent (%s)', async (choice) => {
    const f = await fixture(devResource)
    const db = new DatabaseSync(':memory:')
    try {
      const site = await developmentSite(db)
      globalThis.fetch = site.request
      const start = await f.gateway.oauthStart({ serverName: 'fixture' })
      expect(site.calls).toEqual([resourcePath, serverPath, '/oauth/register'])
      const auth = new URL(start.authUrl)
      expect(auth.searchParams.get('resource')).toBe(devResource)
      expect(auth.searchParams.get('scope')).toBe('fanqie.read data.read dl.use')
      expect(auth.searchParams.get('code_challenge_method')).toBe('S256')
      const first = await (await site.request(auth)).text()
      const request = /url=\/oauth\/authorize\?request=([\w-]+)"/u.exec(first)?.[1]
      assert.ok(request)
      const consent = await (await site.request('/oauth/authorize?request=' + request)).text()
      const checkbox = /<input [^>]*value="dl\.use"[^>]*>/u.exec(consent)?.[0]
      assert.ok(checkbox)
      expect(checkbox).toContain('type="checkbox"')
      expect(checkbox).not.toContain('checked')
      expect(consent).not.toMatch(/fanqie\.(?:reserve|publish)/u)
      expect(f.headerWrites()).toBe(0)
      const review = /name="review" value="([\w-]+)"/u.exec(consent)?.[1]
      assert.ok(review)
      const fields = new URLSearchParams({ request, review, decision: choice === 'deny' ? 'deny' : 'allow' })
      if (choice === 'download') fields.set('extra_scope', 'dl.use')
      const decision = await (await site.request('/oauth/authorize', {
        method: 'POST', headers: { origin: devOrigin }, body: fields.toString(),
      })).text()
      const next = /content="0;url=([^"]+)"/u.exec(decision)?.[1]
      assert.ok(next)
      assert.match(start.redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/callback$/u)
      assert.equal(next.split('?')[0], start.redirectUri)
      await originalFetch(next, { redirect: 'error' })
      const result = await f.gateway.oauthPoll({ flowId: start.flowId })
      if (choice === 'deny') {
        expect(result).toMatchObject({ status: 'failed' })
        expect(site.calls).not.toContain('/oauth/token')
        expect(f.headerWrites()).toBe(0)
        await expect(readFile(oauthFile(f.home))).rejects.toMatchObject({ code: 'ENOENT' })
        return
      }
      expect(result.status).toBe('done')
      expect(f.headerWrites()).toBe(1)
      const scope = choice === 'download' ? 'fanqie.read data.read dl.use' : 'fanqie.read data.read'
      const saved: unknown = JSON.parse(await readFile(oauthFile(f.home), 'utf8'))
      expect(saved).toMatchObject({ servers: { fixture: { scope, serverUrl: devResource, tokenEndpoint: devOrigin + '/oauth/token' } } })
      const again = await f.gateway.oauthStart({ serverName: 'fixture', scope: 'data.read' })
      const query = new URL(again.authUrl).searchParams
      expect(query.get('scope')).toBe('data.read')
      expect(query.get('client_id')).toBe(auth.searchParams.get('client_id'))
      expect(site.calls.filter(path => path === '/oauth/register')).toHaveLength(1)
    } finally { db.close(); await f.close() }
  })

  it.each([
    [resourcePath, { resource: devOrigin + '/other' }],
    [resourcePath, { authorization_servers: ['https://other.invalid'] }],
    [serverPath, { issuer: 'https://other.invalid' }],
    [serverPath, { registration_endpoint: 'https://other.invalid/register' }],
    [serverPath, { token_endpoint: 'http://dev.muse.aigc-pipeline.cn/oauth/token' }],
    [serverPath, { authorization_endpoint: devOrigin + '/other' }],
    [serverPath, { scopes_supported: ['dl.use', 'fanqie.publish'] }],
  ] as const)('stops before registration on a mismatched %s document (%j)', async (path, replacement) => {
    const f = await fixture(devResource + '/')
    const db = new DatabaseSync(':memory:')
    try {
      const site = await developmentSite(db)
      globalThis.fetch = async (input, init) => {
        const response = await site.request(input, init)
        if (new URL(fetchUrl(input)).pathname !== path) return response
        const document: unknown = await response.json()
        assert.ok(document && typeof document === 'object')
        return Response.json({ ...document, ...replacement })
      }
      await expect(f.gateway.oauthStart({ serverName: 'fixture' })).rejects.toThrow('Muse 开发站')
      expect(site.calls).toEqual(path === resourcePath ? [resourcePath] : [resourcePath, serverPath])
      expect(f.servers).toHaveLength(0)
      expect(f.headerWrites()).toBe(0)
    } finally { db.close(); await f.close() }
  })

  it('does not start a second request when the panel unloads during discovery', async () => {
    const f = await fixture(devResource)
    const entered = Promise.withResolvers<AbortSignal>()
    try {
      const requests: string[] = []
      globalThis.fetch = async (input, init) => {
        const signal = init?.signal
        assert.ok(signal)
        requests.push(fetchUrl(input))
        entered.resolve(signal)
        return new Promise<Response>((_resolve, reject) => {
          signal.addEventListener('abort', () => { reject(abortError(signal)) }, { once: true })
        })
      }
      const rejected = expect(f.start()).rejects.toThrow('面板已卸载')
      const signal = await entered.promise
      await f.fiber.dispose()
      await rejected
      expect(signal.aborted).toBe(true)
      expect(requests).toEqual([devOrigin + resourcePath])
      expect(f.servers).toHaveLength(0)
    } finally { await f.close() }
  })

  it('keeps unrelated servers on their configured discovery paths', async () => {
    const url = 'https://oauth-fixture.invalid/api/muse/mcp'
    const f = await fixture(url)
    try {
      const attempted: string[] = []
      globalThis.fetch = async (input) => {
        attempted.push(fetchUrl(input))
        return new Response('', { status: 404 })
      }
      await expect(f.start()).rejects.toThrow('OAuth')
      expect(attempted).toEqual([url + serverPath, url + '/.well-known/openid-configuration'])
    } finally { await f.close() }
  })
})

describe('MCP OAuth recovery', () => {
  it('closes the listener when dynamic registration rejects', async () => {
    const f = await fixture()
    try {
      globalThis.fetch = vi.fn<typeof fetch>(async (input) => {
        assert.match(fetchUrl(input), /^https:\/\/oauth-fixture\.invalid\//u)
        if (fetchUrl(input).endsWith('/register')) throw new Error('fixture registration rejected')
        return Response.json(metadata)
      })
      await expect(f.gateway.oauthStart({ serverName: 'fixture' })).rejects.toThrow('fixture registration rejected')
      expect(f.servers).toHaveLength(1)
      expect(f.servers[0]!.listening).toBe(false)
    } finally { await f.close() }
  })

  it('closes the listener when authorization URL construction fails', async () => {
    const f = await fixture()
    try {
      globalThis.fetch = vi.fn<typeof fetch>(async () => Response.json({ token_endpoint: metadata.token_endpoint }))
      await expect(f.start()).rejects.toThrow('authorization_endpoint')
      expect(f.servers).toHaveLength(1)
      expect(f.servers[0]!.listening).toBe(false)
    } finally { await f.close() }
  })

  it('expires abandoned listeners without requiring a client poll', async () => {
    const f = await fixture()
    try {
      vi.useFakeTimers()
      const start = await f.gateway.oauthStart({ serverName: 'fixture', clientId: 'fixture-client', timeoutSeconds: 30 })
      expect(f.servers[0]!.listening).toBe(true)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(f.servers[0]!.listening).toBe(false)
      expect(await f.gateway.oauthPoll({ flowId: start.flowId })).toMatchObject({ status: 'failed' })
      await vi.advanceTimersByTimeAsync(30_000)
      await expect(f.gateway.oauthPoll({ flowId: start.flowId })).rejects.toThrow('不存在')
    } finally { vi.useRealTimers(); await f.close() }
  })

  it('redeems a code once for overlapping polls and retains the same terminal answer', async () => {
    const f = await fixture()
    try {
      const start = await f.start()
      await f.authorize(start)
      const first = f.gateway.oauthPoll({ flowId: start.flowId })
      await f.tokenRequested.promise
      const second = f.gateway.oauthPoll({ flowId: start.flowId })
      expect(f.tokenCalls()).toBe(1)
      f.tokenResponse.resolve(Response.json({ access_token: 'fixture-access', expires_in: 3600 }))
      const result = await first
      expect(result).toMatchObject({ status: 'done' })
      expect(await second).toEqual(result)
      expect(await f.gateway.oauthPoll({ flowId: start.flowId })).toEqual(result)
      expect(f.headerWrites()).toBe(1)
      expect(f.servers[0]!.listening).toBe(false)
      const saved: unknown = JSON.parse(await readFile(oauthFile(f.home), 'utf8'))
      expect(saved).toMatchObject({ servers: { fixture: { accessToken: 'fixture-access' } } })
    } finally { await f.close() }
  })

  it('unload closes a pending flow and the retained gateway refuses new work', async () => {
    const f = await fixture()
    try {
      await f.start()
      await f.fiber.dispose()
      expect(f.servers[0]!.listening).toBe(false)
      await expect(f.start()).rejects.toThrow()
    } finally { await f.close() }
  })

  it('isolates flow identities between gateway instances', async () => {
    const f = await fixture()
    const otherCtx = new Context()
    const other = new McpManagerGateway(otherCtx)
    try {
      const start = await f.start()
      await expect(other.oauthPoll({ flowId: start.flowId })).rejects.toThrow('不存在')
    } finally { await otherCtx.fiber.dispose(); await f.close() }
  })

  it('cancels registration during unload before a flow can be published', async () => {
    const f = await fixture()
    const entered = Promise.withResolvers<undefined>()
    const cancelled = Promise.withResolvers<undefined>()
    try {
      globalThis.fetch = vi.fn<typeof fetch>(async (input, init) => {
        if (!fetchUrl(input).endsWith('/register')) return Response.json(metadata)
        const signal = init?.signal
        assert.ok(signal)
        entered.resolve(undefined)
        return new Promise<Response>((_resolve, reject) => {
          signal.addEventListener('abort', () => { cancelled.resolve(undefined); reject(abortError(signal)) }, { once: true })
        })
      })
      const started = f.gateway.oauthStart({ serverName: 'fixture' })
      const rejected = expect(started).rejects.toThrow('面板已卸载')
      await entered.promise
      await f.fiber.dispose()
      await cancelled.promise
      await rejected
      expect(f.servers[0]!.listening).toBe(false)
      expect(f.headerWrites()).toBe(0)
    } finally { await f.close() }
  })

  it('aborts and drains an in-flight exchange without writing a header', async () => {
    const f = await fixture()
    const entered = Promise.withResolvers<undefined>()
    const cancelled = Promise.withResolvers<undefined>()
    try {
      globalThis.fetch = vi.fn<typeof fetch>(async (input, init) => {
        if (!fetchUrl(input).endsWith('/token')) return Response.json(metadata)
        const signal = init?.signal
        assert.ok(signal)
        entered.resolve(undefined)
        return new Promise<Response>((_resolve, reject) => {
          signal.addEventListener('abort', () => { cancelled.resolve(undefined); reject(abortError(signal)) }, { once: true })
        })
      })
      const start = await f.start()
      await f.authorize(start)
      const poll = f.gateway.oauthPoll({ flowId: start.flowId })
      await entered.promise
      await f.fiber.dispose()
      await cancelled.promise
      expect(await poll).toMatchObject({ status: 'failed' })
      expect(f.headerWrites()).toBe(0)
      expect(f.servers[0]!.listening).toBe(false)
      await expect(readFile(oauthFile(f.home))).rejects.toMatchObject({ code: 'ENOENT' })
    } finally { await f.close() }
  })

  it('keeps disposal pending until an admitted header write settles', async () => {
    const f = await fixture()
    const writing = Promise.withResolvers<undefined>()
    const finishWrite = Promise.withResolvers<undefined>()
    try {
      f.gateway.writeAuthHeader = async () => { writing.resolve(undefined); await finishWrite.promise }
      const start = await f.start()
      await f.authorize(start)
      const poll = f.gateway.oauthPoll({ flowId: start.flowId })
      await f.tokenRequested.promise
      f.tokenResponse.resolve(Response.json({ access_token: 'fixture-access' }))
      await writing.promise
      let disposed = false
      const disposing = f.fiber.dispose().then(() => { disposed = true })
      await Promise.resolve()
      expect(disposed).toBe(false)
      finishWrite.resolve(undefined)
      await disposing
      expect(await poll).toMatchObject({ status: 'failed' })
      expect(f.servers[0]!.listening).toBe(false)
    } finally { finishWrite.resolve(undefined); await f.close() }
  })

  it('does not admit a patch write when unloading during its row lookup', async () => {
    const f = await fixture()
    const reading = Promise.withResolvers<undefined>()
    const finishRead = Promise.withResolvers<undefined>()
    try {
      const start = await f.start()
      await f.authorize(start)
      const readRows = f.gateway.readRows.bind(f.gateway)
      f.gateway.readRows = async () => { reading.resolve(undefined); await finishRead.promise; return readRows() }
      f.gateway.patchPath = () => join(f.home, 'patch-must-not-be-created.yml')
      f.gateway.writeAuthHeader = McpManagerGateway.prototype.writeAuthHeader.bind(f.gateway)
      const poll = f.gateway.oauthPoll({ flowId: start.flowId })
      await f.tokenRequested.promise
      f.tokenResponse.resolve(Response.json({ access_token: 'fixture-access' }))
      await reading.promise
      const disposing = f.fiber.dispose()
      finishRead.resolve(undefined)
      await disposing
      expect(await poll).toMatchObject({ status: 'failed' })
      await expect(readFile(f.gateway.patchPath())).rejects.toMatchObject({ code: 'ENOENT' })
    } finally { finishRead.resolve(undefined); await f.close() }
  })
})
