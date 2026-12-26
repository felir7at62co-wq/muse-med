/** Verify CLI account isolation against synthetic sessions and a closed, in-process transport. */
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { createUserMessage, LlmAdapter, type StreamChunk } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, expect, it, vi } from 'vitest'
import { MuseActivityReporter } from '../src/activity.ts'
import { apply, Config, MuseAccountService } from '../src/index.ts'
import { MuseModels } from '../src/models.ts'
import { writeMuseSession } from '../src/session.ts'

const baseUrl = 'https://muse.test'
const identity = { username: 'alice', accountId: '0123456789abcdef', environment: 'test' }
const saved = { baseUrl, username: identity.username, environment: identity.environment, cookie: '__Host-muse=synthetic-login' }
const writer = { id: 'writer', name: 'Writer', contextWindow: 128000, maxTokens: 8192, input: ['text'], reasoningEfforts: false }
const studio = { id: 'studio', name: 'Studio', models: [writer] }
const catalog = { providers: [studio] }
const route = { provider: 'muse-cloud-studio', model: 'writer' }
const identityPath = '/api/muse.account'
const catalogPath = '/api/desktop-models/providers'
const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'muse-cli-'))
  roots.push(root)
  const accountHome = join(root, 'desktop'), runtimeHome = join(root, 'cli')
  const sessionFile = join(accountHome, 'session.json'), legacy = join(accountHome, 'model-access.json')
  const pin = join(root, 'pin')
  await writeMuseSession(sessionFile, saved)
  await writeFile(legacy, 'existing desktop state')
  await writeFile(pin, identity.accountId)
  const before = await readFile(sessionFile, 'utf8')
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  const paths: string[] = []
  const responses = new Map<string, () => Response | Promise<Response>>([
    [identityPath, () => Response.json(identity)],
    [catalogPath, () => Response.json(catalog)],
  ])
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    paths.push(url.pathname)
    const reply = responses.get(url.pathname)
    if (!reply || url.origin !== baseUrl || (init?.method ?? 'GET') !== 'GET') throw new Error('Unexpected request')
    return await reply()
  }))
  const mount = async (options: NonNullable<Parameters<typeof Config>[0]> = { baseUrl }) => {
    await apply(ctx, Config({ accountHome, runtimeHome, refreshOnDemand: true, ...options }))
    const service = ctx.get('museAccount')
    if (!(service instanceof MuseAccountService)) throw new Error('Account service was not mounted')
    return service
  }
  const unchanged = async () => {
    expect(await readFile(sessionFile, 'utf8')).toBe(before)
    expect(await readFile(legacy, 'utf8')).toBe('existing desktop state')
    expect((await readdir(accountHome)).sort()).toEqual(['model-access.json', 'session.json'])
    await expect(readFile(join(runtimeHome, 'session.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  }
  return { ctx, accountHome, runtimeHome, sessionFile, pin, paths, responses, mount, unchanged }
}

it('makes no startup or turn requests and puts even the exit trace under the isolated runtime', async () => {
  const f = await fixture()
  const refresh = vi.spyOn(MuseModels.prototype, 'refresh')
  const observe = vi.spyOn(MuseActivityReporter.prototype, 'observe')
  const account = await f.mount({ baseUrl, failureTrace: { exitSampleMs: 50 } })
  expect(remoteMethods(account).map(entry => entry.method)).not.toContain('verifyCliLogin')
  const session = f.ctx.sessions.create(SessionId('cli'))
  session.append('turn/start', { turn: 1 })
  session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'fixture' }] }), { surfaceOp: 'append' })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await vi.waitFor(async () => {
    const trace = await readFile(join(f.runtimeHome, 'exit-traces', `running-p${process.pid}.json`), 'utf8')
    expect(JSON.parse(trace)).toMatchObject({ pid: process.pid })
    expect(trace).not.toContain('synthetic-login')
  })
  expect(refresh).not.toHaveBeenCalled()
  expect(observe).not.toHaveBeenCalled()
  expect(f.paths).toEqual([])
  await f.unchanged()
})

it('rejects a relative runtime directory before any account effects', async () => {
  const f = await fixture()
  await expect(f.mount({ baseUrl, runtimeHome: 'relative' })).rejects.toThrow('runtimeHome must be absolute')
  expect(f.paths).toEqual([])
  await f.unchanged()
})

it('refuses the CLI verification method in a shared runtime', async () => {
  const f = await fixture()
  const service = await f.mount({ baseUrl, runtimeHome: f.accountHome })
  await expect(service.verifyCliLogin()).rejects.toMatchObject({ code: 'gateway-unavailable' })
  expect(f.paths).toEqual([])
  await f.unchanged()
})

it('publishes only selectable, exact account routes and no identity or login data', async () => {
  const f = await fixture()
  f.responses.set(catalogPath, () => Response.json({ providers: [
    { ...studio, models: [writer, { ...writer, id: 'down', unavailable: { reason: 'offline' } }, { ...writer, id: 'excluded' }] },
    { ...studio, id: 'hidden' }, { ...studio, id: 'other' },
  ] }))
  const account = await f.mount({ baseUrl, hiddenProviderIds: ['hidden'], excludedProviderIds: ['other'],
    excludedModels: [{ providerId: 'studio', modelId: 'excluded' }] })
  const login = await account.verifyCliLogin()
  expect(login.accountKey).toMatch(/^[a-f0-9]{64}$/)
  expect(login.routes).toEqual([route])
  expect(login.allowsModel(route.provider, route.model)).toBe(true)
  expect(login.allowsModel('personal', route.model)).toBe(false)
  expect(login.allowsModel(route.provider, 'writer-v2')).toBe(false)
  expect(login.allowsModel('muse-cloud-hidden', route.model)).toBe(false)
  expect(login.allowsModel(route.provider, 'down')).toBe(false)
  expect(await login.isCurrent()).toBe(true)
  expect(JSON.parse(JSON.stringify(login))).toEqual({ accountKey: login.accountKey, routes: [route] })
  expect(f.paths).toEqual([identityPath, catalogPath])
  await f.unchanged()
})

it('keys resumption by environment and gateway id, independent of the saved login generation', async () => {
  const f = await fixture(), account = await f.mount()
  const original = await account.verifyCliLogin()
  await writeMuseSession(f.sessionFile, saved)
  expect(await original.isCurrent()).toBe(false)
  expect(original.allowsModel(route.provider, route.model)).toBe(false)
  const renewed = await account.verifyCliLogin()
  expect(renewed.accountKey).toBe(original.accountKey)
  f.responses.set(identityPath, () => Response.json({ ...identity, accountId: 'abcdef0123456789' }))
  await writeMuseSession(f.sessionFile, { ...saved, cookie: '__Host-muse=second-login' })
  const second = await account.verifyCliLogin()
  expect(second.accountKey).not.toBe(original.accountKey)
  expect(await renewed.isCurrent()).toBe(false)
  expect(await second.isCurrent()).toBe(true)
  f.responses.set(identityPath, () => Response.json({ ...identity, environment: 'another' }))
  await writeMuseSession(f.sessionFile, { ...saved, environment: 'another' })
  expect((await account.verifyCliLogin()).accountKey).not.toBe(original.accountKey)
})

it.each(['absent', 'wrong-origin', 'malformed'] as const)('rejects a %s desktop login locally', async (state) => {
  const f = await fixture()
  if (state === 'absent') await rm(f.sessionFile)
  else if (state === 'malformed') await writeFile(f.sessionFile, 'invalid synthetic-login')
  else await writeMuseSession(f.sessionFile, { ...saved, baseUrl: 'https://elsewhere.test' })
  const account = await f.mount()
  await expect(account.verifyCliLogin()).rejects.toMatchObject({ code: state === 'malformed' ? 'gateway-rejected' : 'invalid-credentials' })
  expect(f.paths).toEqual([])
})

it.each([
  ['missing id', { username: 'alice', environment: 'test' }],
  ['other user', { ...identity, username: 'bob' }],
  ['other environment', { ...identity, environment: 'different' }],
  ['wrong pin', { ...identity, accountId: 'abcdef0123456789' }],
] as const)('stops before model discovery for %s', async (_label, reply) => {
  const f = await fixture()
  f.responses.set(identityPath, () => Response.json(reply))
  const account = await f.mount({ baseUrl, accountPinFile: f.pin })
  await expect(account.verifyCliLogin()).rejects.toMatchObject({ code: 'account-not-allowed' })
  expect(f.paths).toEqual([identityPath])
  await f.unchanged()
})

it.each([
  [identityPath, 401, 'invalid-credentials'], [identityPath, 403, 'gateway-rejected'],
  [identityPath, 503, 'gateway-unavailable'], [catalogPath, 401, 'gateway-rejected'],
  [catalogPath, 403, 'gateway-rejected'], [catalogPath, 429, 'rate-limited'], [catalogPath, 502, 'gateway-unavailable'],
] as const)('invalidates earlier routes after %s returns %i without retrying or clearing desktop state', async (path, status, code) => {
  const f = await fixture(), account = await f.mount()
  const first = await account.verifyCliLogin()
  f.responses.set(path, () => new Response('synthetic-login', { status }))
  await expect(account.verifyCliLogin()).rejects.toMatchObject({ code, message: `MUSE account gateway: ${code}` })
  expect(await first.isCurrent()).toBe(false)
  expect(f.ctx.llm.listProviders()).toEqual([])
  expect(f.paths.slice(2)).toEqual(path === identityPath ? [identityPath] : [identityPath, catalogPath])
  await f.unchanged()
})

it.each(['malformed', 'empty', 'hidden'] as const)('does not fall back on a %s catalog', async (state) => {
  const f = await fixture()
  if (state === 'malformed') f.responses.set(catalogPath, () => new Response('broken'))
  if (state === 'empty') f.responses.set(catalogPath, () => Response.json({ providers: [] }))
  const account = await f.mount({ baseUrl, hiddenProviderIds: state === 'hidden' ? ['studio'] : [] })
  await expect(account.verifyCliLogin()).rejects.toMatchObject({ code: 'gateway-rejected' })
  expect(f.ctx.llm.listProviders()).toEqual([])
  expect(f.paths).toEqual([identityPath, catalogPath])
  await f.unchanged()
})

it.each([identityPath, catalogPath])('discards late %s after a concurrent desktop account switch', async (path) => {
  const f = await fixture(), account = await f.mount()
  f.responses.set(path, async () => {
    await writeMuseSession(f.sessionFile, { ...saved, username: 'bob', cookie: '__Host-muse=other-user' })
    return Response.json(path === identityPath ? identity : catalog)
  })
  await expect(account.verifyCliLogin()).rejects.toMatchObject({ code: 'invalid-credentials' })
  expect(f.ctx.llm.listProviders()).toEqual([])
  expect(f.paths).toEqual(path === identityPath ? [identityPath] : [identityPath, catalogPath])
  expect(JSON.parse(await readFile(f.sessionFile, 'utf8'))).toMatchObject({ username: 'bob' })
})

it('blocks an actual stream on a personal adapter and rejects a formerly valid account route after local revocation', async () => {
  const f = await fixture(), account = await f.mount({ baseUrl, accountPinFile: f.pin })
  let calls = 0
  class PersonalAdapter extends LlmAdapter {
    async *stream(): AsyncGenerator<StreamChunk> {
      calls++
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  f.ctx.llm.registerAdapter(['personal'], new PersonalAdapter())
  const collect = async (provider: string) => {
    const chunks: StreamChunk[] = []
    for await (const chunk of f.ctx.llm.stream({ ...route, provider, messages: [] })) chunks.push(chunk)
    return chunks
  }
  const failure = [{ type: 'finish', reason: { kind: 'error', failure: { code: 'MISSING_CREDENTIAL' } } }]
  const login = await account.verifyCliLogin()
  expect(await collect('personal')).toMatchObject(failure)
  expect(calls).toBe(0)
  await rm(f.pin)
  expect(await collect(route.provider)).toMatchObject(failure)
  expect(await login.isCurrent()).toBe(false)
  expect(login.allowsModel(route.provider, route.model)).toBe(false)
  expect(f.paths).toEqual([identityPath, catalogPath])
  await f.unchanged()
})
