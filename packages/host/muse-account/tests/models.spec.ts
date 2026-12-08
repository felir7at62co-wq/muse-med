import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { createAssistantMessage, createToolResultMessage, createUserMessage, LlmAdapter, LlmError, ReasoningEffortId, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { MuseModels } from '../src/models.ts'
import { inject as accountInject } from '../src/index.ts'
import { loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import { mockServer, closeMockServers, textEvents } from '../../../llm/llm-pi-ai/tests/mock-server.ts'
import { assemble } from '../../../llm/llm-pi-ai/tests/assemble.ts'
import { writeMuseSession, readMuseSession, clearMuseSessionIfUnchanged } from '../src/session.ts'
import { buildModelCatalog, modelAvailable } from '../../../api/session-controller/src/catalog.ts'
import { agentEvents, modelSelectionProjectionDefinition } from '@deepseek-ai/dsh-agent'
import { ReactLoopAgent } from '../../../core/agent-loop/src/agent.ts'
import { inboxProjectionDefinition } from '../../../core/agent-loop/src/inbox.ts'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { directProviderFixture, oldSessionFixture as routingFixture, waitForIdle } from './model-routing-fixture.ts'
import * as sessionStorage from '../src/session.ts'

const suppliedCatalog = { providers: [
  { id: 'aa', name: 'aa', models: [{ id: 'gemini-3.8-flash', name: 'gemini-3.8-flash',
    contextWindow: 128000, maxTokens: 8192, input: ['text', 'image'], reasoningEfforts: false }] },
  { id: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'deepseek-flash', name: 'DeepSeek-Flash',
    contextWindow: 1000000, maxTokens: 256000, input: ['text', 'image'],
    reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' } }] },
] }

async function oldSessionFixture(configured: boolean) {
  return await routingFixture(configured, root)
}

class PersonalAdapter extends LlmAdapter {
  async *stream(): AsyncGenerator<StreamChunk> { yield { type: 'finish', reason: { kind: 'stop' } } }
}
let root: string
let ctx: Context
let models: MuseModels
const baseUrl = 'https://muse.test'
const catalog = { providers: [{ id: 'studio', name: '工作室', models: [{ id: 'writer', name: '编剧',
  contextWindow: 128000, maxTokens: 8192, input: ['text'], reasoningEfforts: false }] }] }
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'muse-models-'))
  ctx = new Context()
  await ctx.plugin(LlmRuntime)
  ctx.llm.registerAdapter(['personal'], new PersonalAdapter())
})
afterEach(async () => {
  await models?.dispose(); await ctx.fiber.dispose(); await closeMockServers()
  await rm(root, { recursive: true, force: true })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
const sessionFile = (): string => join(root, 'session.json')
async function login(username = 'alice', origin = baseUrl): Promise<void> {
  await writeMuseSession(sessionFile(), { baseUrl: origin, username, cookie: `__Host-muse=${username}-session` })
}
const retiredAccessFile = (): string => join(root, 'model-access.json')
const pathOf = (url: Parameters<typeof fetch>[0]): string => new URL(url instanceof Request ? url.url : url).pathname

it.each(['signed-out', 'signed-in'] as const)('deletes a retired model-access.json beside the session on every %s refresh', async (state) => {
  if (state === 'signed-in') await login()
  const session = await readMuseSession(sessionFile(), baseUrl)
  models = new MuseModels(ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(catalog) })
  for (const _refresh of [1, 2]) {
    await writeFile(retiredAccessFile(), JSON.stringify({ baseUrl: session === null ? 'fixture' : baseUrl,
      revision: session?.revision ?? 'fixture', providers: [{ id: 'studio', access: { baseURL: 'fixture', apiKey: 'fixture' } }] }))
    await models.refresh()
    await expect(readFile(retiredAccessFile())).rejects.toMatchObject({ code: 'ENOENT' })
  }
  expect(ctx.llm.listProviders().map(provider => provider.id))
    .toEqual(state === 'signed-in' ? ['personal', 'muse-cloud-studio'] : ['personal'])
})

it('rejects a refresh whose retired model-access.json path cannot be removed', async () => {
  await login()
  await mkdir(retiredAccessFile())
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(catalog))
  models = new MuseModels(ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000, fetcher })
  await expect(models.refresh()).rejects.toMatchObject({ code: 'ERR_FS_EISDIR' })
  expect(fetcher).not.toHaveBeenCalled()
  expect(ctx.llm.listProviders().map(provider => provider.id)).toEqual(['personal'])
})

it('requests the provider catalog with only the account cookie', async () => {
  await login()
  const requests: { method: string; path: string; headers: [string, string][] }[] = []
  models = new MuseModels(ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async (url, init) => {
      requests.push({ method: init?.method ?? 'GET', path: pathOf(url), headers: [...new Headers(init?.headers).entries()] })
      return Response.json(catalog)
    } })
  await models.refresh()
  expect(requests).toEqual([{ method: 'GET', path: '/api/desktop-models/providers',
    headers: [['cookie', '__Host-muse=alice-session']] }])
})

it('streams through the account relay when a catalog carries supplier transport and access fields', async () => {
  const gateway = await mockServer([{ events: textEvents }, { events: textEvents }])
  const supplier = await mockServer([])
  await login('alice', gateway.url)
  const requested: string[] = []
  models = new MuseModels(ctx, { baseUrl: gateway.url, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async (url, init) => {
      requested.push(`${init?.method ?? 'GET'} ${pathOf(url)}`)
      return Response.json({ transport: 'direct', providers: [
        { ...catalog.providers[0], transport: 'direct', access: { baseURL: `${supplier.url}/v1`, apiKey: 'fixture-supplier-key' } },
        { ...catalog.providers[0], id: 'zhipu-official', transport: 'leased' },
      ] })
    } })
  await models.refresh()
  for (const provider of ['muse-cloud-studio', 'muse-cloud-zhipu-official']) {
    expect((await assemble(ctx, { provider, model: 'writer', messages: [] })).finish).toEqual({ kind: 'stop' })
  }
  await models.refresh()
  expect(requested).toEqual(['GET /api/desktop-models/providers', 'GET /api/desktop-models/providers'])
  expect(gateway.paths).toEqual(['/api/desktop-models/studio/chat/completions', '/api/desktop-models/zhipu-official/chat/completions'])
  expect(gateway.headers.map(headers => [headers.authorization, headers.origin]))
    .toEqual(Array.from({ length: 2 }, () => ['Bearer alice-session', gateway.url]))
  expect(supplier.paths).toEqual([])
  await expect(readFile(retiredAccessFile())).rejects.toMatchObject({ code: 'ENOENT' })
})

it('cancels an account stream when its account logs out', async () => {
  const server = await mockServer([{ events: textEvents.slice(0, 2), holdOpen: true }])
  await login('alice', server.url)
  models = new MuseModels(ctx, { baseUrl: server.url, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(catalog) })
  await models.refresh()
  const result = assemble(ctx, { provider: 'muse-cloud-studio', model: 'writer', messages: [] })
  await server.requestReceived
  const session = await readMuseSession(sessionFile(), server.url)
  if (!session) throw new Error('Missing account')
  await clearMuseSessionIfUnchanged(sessionFile(), session); await models.refresh()
  expect((await result).finish).toMatchObject({ kind: 'aborted' })
  await server.responseClosed
})

it('shows the account role line beside a model, never sends it to the route, and lists a catalog without roles as before', async () => {
  const gateway = await mockServer([{ events: textEvents }])
  await login('alice', gateway.url)
  let roles = true
  models = new MuseModels(ctx, { baseUrl: gateway.url, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json({ providers: catalog.providers.map(provider => ({ ...provider,
      models: provider.models.map(model => (roles ? { ...model, description: '正常写作' } : model)) })) }) })
  await models.refresh()
  expect(await ctx.llm.listModels('muse-cloud-studio')).toMatchObject([{ id: 'writer', description: '正常写作' }])
  expect((await assemble(ctx, { provider: 'muse-cloud-studio', model: 'writer', messages: [] })).finish).toEqual({ kind: 'stop' })
  expect(JSON.stringify(gateway.requests)).not.toContain('正常写作')
  roles = false
  await models.refresh()
  expect((await ctx.llm.listModels('muse-cloud-studio'))[0]).not.toHaveProperty('description')
})

it('offers no new choice of a model the gateway marks unavailable, keeps it callable, and offers it again once cleared', async () => {
  const gateway = await mockServer([{ events: textEvents }])
  await login('alice', gateway.url)
  let marked = true
  models = new MuseModels(ctx, { baseUrl: gateway.url, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json({ providers: catalog.providers.map(provider => ({ ...provider,
      models: provider.models.map(model => (marked ? { ...model, description: '暂不可用：剧变没有该模型通道',
        unavailable: { reason: 'no_channel', since: '2026-11-30T15:00:00.000Z', until: '2026-11-30T16:00:00.000Z' } } : model)) })) }) })
  await models.refresh()
  expect(await ctx.llm.listModels('muse-cloud-studio')).toMatchObject([{ id: 'writer', selectable: false, description: '暂不可用：剧变没有该模型通道' }])
  // A Session already on it still reaches the route; the mark is never sent there.
  expect((await assemble(ctx, { provider: 'muse-cloud-studio', model: 'writer', messages: [] })).finish).toEqual({ kind: 'stop' })
  expect(JSON.stringify(gateway.requests)).not.toContain('no_channel')
  marked = false
  await models.refresh()
  expect((await ctx.llm.listModels('muse-cloud-studio'))[0]).not.toHaveProperty('selectable')
})

it('adds Muse models beside a personal adapter and removes only Muse on logout', async () => {
  models = new MuseModels(ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(catalog) })
  await models.refresh()
  expect(ctx.llm.listProviders().map(p => p.id)).toEqual(['personal'])
  await login(); await models.refresh()
  expect(ctx.llm.listProviders().map(p => p.id)).toEqual(['personal', 'muse-cloud-studio'])
  expect(await ctx.llm.listModels('muse-cloud-studio')).toMatchObject([{ id: 'writer' }])
  const session = await readMuseSession(sessionFile(), baseUrl)
  if (!session) throw new Error('Missing session')
  await clearMuseSessionIfUnchanged(sessionFile(), session); await models.refresh()
  expect(ctx.llm.listProviders().map(p => p.id)).toEqual(['personal'])
})

it('does not publish catalog fetched for an account that changed during the request', async () => {
  await login()
  let entered: (() => void) | undefined
  let release: (() => void) | undefined
  const started = new Promise<void>((resolve) => { entered = resolve })
  const pending = new Promise<void>((resolve) => { release = resolve })
  models = new MuseModels(ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => { entered?.(); await pending; return Response.json(catalog) } })
  const refresh = models.refresh(); await started
  await login('bob'); release?.(); await refresh
  expect(ctx.llm.listProviders().map(p => p.id)).toEqual(['personal'])
  await models.refresh()
  expect(ctx.llm.listProviders().map(p => p.id)).toContain('muse-cloud-studio')
})

it('withdraws Muse routes without deleting the account session when the provider catalog returns 401', async () => {
  await login()
  let rejectProviders = false, requests = 0
  models = new MuseModels(ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => { requests += 1; return rejectProviders ? new Response('', { status: 401 }) : Response.json(catalog) } })
  await models.refresh()
  expect(ctx.llm.listProviders().map(p => p.id)).toContain('muse-cloud-studio')
  rejectProviders = true
  await expect(models.refresh()).rejects.toMatchObject({ code: 'gateway-rejected' })
  expect(await readMuseSession(sessionFile(), baseUrl)).toMatchObject({ username: 'alice' })
  expect(ctx.llm.listProviders().map(p => p.id)).toEqual(['personal'])
  rejectProviders = false
  await expect(models.refresh()).rejects.toMatchObject({ code: 'gateway-rejected' })
  expect(requests).toBe(2)
  await login()
  await models.refresh()
  expect(requests).toBe(3)
  expect(ctx.llm.listProviders().map(p => p.id)).toContain('muse-cloud-studio')
})

it('rejects malformed model metadata', async () => {
  await login()
  models = new MuseModels(ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json({ providers: [{ ...catalog.providers[0], id: '../admin' }] }) })
  await expect(models.refresh()).rejects.toThrow()
  expect(ctx.llm.listProviders().map(p => p.id)).toEqual(['personal'])
})

it('uses the Muse session for real streaming and rejects a stale catalog after account replacement', async () => {
  const server = await mockServer([{ events: textEvents }])
  await writeMuseSession(sessionFile(), { baseUrl: server.url, username: 'alice', cookie: '__Host-muse=alice-session' })
  models = new MuseModels(ctx, { baseUrl: server.url, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(catalog) })
  await models.refresh()
  const result = await assemble(ctx, { provider: 'muse-cloud-studio', model: 'writer', messages: [] })
  expect(result.finish).toEqual({ kind: 'stop' })
  expect(server.paths).toEqual(['/api/desktop-models/studio/chat/completions'])
  expect(server.headers[0]?.authorization).toBe('Bearer alice-session')
  expect(server.headers[0]?.origin).toBe(server.url)
  await writeMuseSession(sessionFile(), { baseUrl: server.url, username: 'bob', cookie: '__Host-muse=bob-session' })
  expect((await assemble(ctx, { provider: 'muse-cloud-studio', model: 'writer', messages: [] })).finish).toMatchObject({ kind: 'error', failure: { code: 'MISSING_CREDENTIAL' } })
  expect(server.requests).toHaveLength(1)
})

it('selects the first Muse model through real Loader settings and preserves a custom selection', async () => {
  const fixture = await configurationFixture({ hmr: false, rows: [
    { id: 'config-editor', name: 'cordis:editor' },
    { id: 'settings', name: 'cordis:settings' },
    { id: 'agent-default-model', name: 'cordis:model', config: { provider: 'deepseek-official', model: 'deepseek-v4-flash' } },
    { id: 'llm', name: 'cordis:llm' },
  ], builtins: { llm: LlmRuntime } })
  await login()
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(catalog) })
  await models.refresh()
  expect(fixture.ctx.agentDefaultModel.currentSelection()).toMatchObject({ provider: 'muse-cloud-studio', model: 'writer' })
  await fixture.ctx.settings.replace('agent-default-model', { provider: 'personal', model: 'private-model' })
  await login('bob'); await models.refresh()
  expect(fixture.ctx.agentDefaultModel.currentSelection()).toMatchObject({ provider: 'personal', model: 'private-model' })
  await models.dispose()
})

it('completes catalog refresh while preserving a newer model selection committed during initial-default repair', async () => {
  const fixture = await directProviderFixture(false)
  await login()
  let entered!: () => void, release!: () => void
  const started = new Promise<void>((resolve) => { entered = resolve })
  const gate = new Promise<void>((resolve) => { release = resolve })
  const replace = fixture.ctx.settings.replace.bind(fixture.ctx.settings)
  vi.spyOn(fixture.ctx.settings, 'replace').mockImplementation(async (...args) => {
    entered(); await gate; await replace(...args)
  })
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    excludedProviderIds: ['aa'], fetcher: async () => Response.json(suppliedCatalog) })
  const refreshing = models.refresh()
  try {
    await started
    const newer = { provider: 'muse-cloud-deepseek-official', model: 'deepseek-flash', reasoningEffort: ReasoningEffortId('high') }
    await fixture.ctx.agentDefaultModel.saveSelection(newer)
    expect(fixture.ctx.settings.describe().find(row => row.ns === 'agent-default-model')?.revision).toBe(1)
    release()
    await expect(refreshing).resolves.toBeUndefined()
    expect(fixture.ctx.agentDefaultModel.currentSelection()).toEqual(newer)
    expect((await fixture.ctx.llm.listModels('muse-cloud-deepseek-official')).map(model => model.id)).toEqual(['deepseek-flash'])
    await models.refresh()
    expect(fixture.ctx.agentDefaultModel.currentSelection()).toEqual(newer)
  } finally {
    release()
    await Promise.allSettled([refreshing])
  }
})

it('stops waiting for the initial-default write on disposal, so an unload that waits for the refresh finishes', async () => {
  const fixture = await directProviderFixture(false)
  await login()
  let entered!: () => void, release!: () => void
  const started = new Promise<void>((resolve) => { entered = resolve })
  const gate = new Promise<void>((resolve) => { release = resolve })
  const replace = fixture.ctx.settings.replace.bind(fixture.ctx.settings)
  // Holds the write the way a Loader that is unloading this plugin holds it.
  vi.spyOn(fixture.ctx.settings, 'replace').mockImplementation(async (...args) => {
    entered(); await gate; await replace(...args)
  })
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    excludedProviderIds: ['aa'], fetcher: async () => Response.json(suppliedCatalog) })
  const refreshing = models.refresh()
  try {
    await started
    await expect(models.dispose()).resolves.toBeUndefined()
    await expect(refreshing).resolves.toBeUndefined()
  } finally {
    release()
    await Promise.allSettled([refreshing])
  }
}, 10_000)

it('rejects an unexpected initial-default write failure and allows a later explicit refresh', async () => {
  const fixture = await directProviderFixture(false)
  await login()
  const failure = new Error('Initial model settings write failed')
  vi.spyOn(fixture.ctx.settings, 'replace').mockRejectedValueOnce(failure)
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    excludedProviderIds: ['aa'], fetcher: async () => Response.json(suppliedCatalog) })
  await expect(models.refresh()).rejects.toBe(failure)
  await models.refresh()
  expect(fixture.ctx.agentDefaultModel.currentSelection()).toEqual({ provider: 'muse-cloud-deepseek-official', model: 'deepseek-flash' })
})

it.each([false, true])('repairs a saved direct default only when its own credential is unconfigured (%s)', async (configured) => {
  const fixture = await directProviderFixture(configured)
  await fixture.ctx.settings.replace('agent-default-model', { provider: 'deepseek-official', model: 'deepseek-flash' })
  await login()
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(suppliedCatalog) })
  await models.refresh()
  expect(fixture.ctx.agentDefaultModel.currentSelection()).toEqual({
    provider: configured ? 'deepseek-official' : 'muse-cloud-deepseek-official', model: 'deepseek-flash',
  })
})

it('publishes the supplied Gemini and DeepSeek metadata through the browser catalog', async () => {
  await login()
  models = new MuseModels(ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    excludedModelPrefixes: ['gpt-', 'chatgpt-', 'o1', 'o3', 'o4'],
    fetcher: async () => Response.json(suppliedCatalog) })
  await models.refresh()
  const browser = await buildModelCatalog(ctx, { provider: 'muse-cloud-aa', model: 'gemini-3.8-flash' })
  expect(browser.groups.filter(group => group.id.startsWith('muse-cloud-'))).toEqual([
    { id: 'muse-cloud-aa', name: 'Muse', models: [{ id: 'gemini-3.8-flash', name: 'gemini-3.8-flash' }] },
    { id: 'muse-cloud-deepseek-official', name: 'Muse', models: [{ id: 'deepseek-flash', name: 'DeepSeek-Flash',
      reasoning: { efforts: [{ id: 'off', name: 'Off' }, { id: 'low', name: 'Low' },
        { id: 'high', name: 'High' }, { id: 'max', name: 'Max' }] } }] },
  ])
  expect(browser.failures.filter(group => group.id.startsWith('muse-cloud-'))).toEqual([])
})

it.each([
  { provider: 'deepseek-official', modelId: 'deepseek-flash' },
  { provider: 'deepseek-official', modelId: 'deepseek-v4.1-flash-261017' },
  { provider: 'jubian', modelId: 'deepseek-v4.1-flash-abliterated' },
])(
  'keeps $provider/$modelId system updates in history', async ({ provider, modelId }) => {
    await login()
    const model = { ...suppliedCatalog.providers[1]!.models[0]!, id: modelId }
    const providers = [...suppliedCatalog.providers.filter(row => row.id !== provider),
      { id: provider, name: provider, models: [model] }, { id: 'studio', name: 'Studio', models: [model] }]
    models = new MuseModels(ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
      fetcher: async () => Response.json({ providers }) })
    await models.refresh()
    await expect(ctx.llm.resolveModelInfo(`muse-cloud-${provider}`, modelId))
      .resolves.toMatchObject({ systemPromptUpdate: 'in-history' })
    const other = await ctx.llm.resolveModelInfo('muse-cloud-aa', 'gemini-3.8-flash')
    expect(other.systemPromptUpdate).toBeUndefined()
    expect((await ctx.llm.resolveModelInfo('muse-cloud-studio', modelId)).systemPromptUpdate).toBeUndefined()
  })

it.each(['deepseek-flash', 'deepseek-v4.1-flash-261017'])(
  'keeps earlier %s wire messages when the system prompt changes', async (modelId) => {
    const fixture = await oldSessionFixture(false)
    const server = await mockServer([{ events: textEvents }, { events: textEvents }])
    const providers = suppliedCatalog.providers.map(provider => provider.id === 'deepseek-official'
      ? { ...provider, models: provider.models.map(model => ({ ...model, id: modelId })) } : provider)
    await login('alice', server.url)
    models = new MuseModels(fixture.ctx, { baseUrl: server.url, sessionFile: sessionFile(), requestTimeoutMs: 1000,
      fetcher: async () => Response.json({ providers }) })
    try {
      await models.refresh()
      fixture.agent.model.select({ provider: 'muse-cloud-deepseek-official', model: modelId })
      for (const [index, text] of ['first', 'second'].entries()) {
        if (index === 1) fixture.ctx.systemPrompt.section({ name: 'test:later-guidance',
          order: fixture.ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
          text: 'Keep the earlier script context.', interpolate: false })
        const idle = waitForIdle(fixture.ctx, fixture.agent)
        fixture.agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
        await idle
      }
      const [first, second] = server.requests as { messages: { role: string; content: unknown }[] }[]
      expect(server.paths).toEqual(Array.from({ length: 2 }, () => '/api/desktop-models/deepseek-official/chat/completions'))
      expect(second!.messages.slice(0, first!.messages.length)).toEqual(first!.messages)
      expect(second!.messages.filter(message => message.role === 'system')).toHaveLength(2)
    } finally { await fixture.ctx.fiber.dispose() }
  })

it('excludes only the specified account provider and retains Yunying Gemini and personal adapters', async () => {
  await login()
  const entry = suppliedCatalog.providers[0]!.models[0]!
  const personal = ctx.llm.registerAdapter(['aa'], new PersonalAdapter())
  try {
    models = new MuseModels(ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
      excludedProviderIds: ['aa'], fetcher: async () => Response.json({ providers: [
        suppliedCatalog.providers[0],
        { id: 'yunying', name: '云映', models: [
          { ...entry, id: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro' },
          { ...entry, id: 'gpt-5', name: 'GPT 5' },
          { ...entry, id: 'claude-opus-4-6', name: 'Claude Opus 4.6' },
        ] },
        suppliedCatalog.providers[1],
      ] }) })
    await models.refresh()
    expect(ctx.llm.listProviders().map(provider => provider.id)).toEqual([
      'personal', 'aa', 'muse-cloud-yunying', 'muse-cloud-deepseek-official',
    ])
    const browser = await buildModelCatalog(ctx, { provider: 'muse-cloud-yunying', model: 'gemini-3.1-pro' })
    expect(browser.groups.filter(group => group.id.startsWith('muse-cloud-')).map(group => ({
      id: group.id, models: group.models.map(model => model.id),
    }))).toEqual([
      { id: 'muse-cloud-yunying', models: ['gemini-3.1-pro', 'gpt-5', 'claude-opus-4-6'] },
      { id: 'muse-cloud-deepseek-official', models: ['deepseek-flash'] },
    ])
    expect((await assemble(ctx, { provider: 'aa', model: 'gemini-3.8-flash', messages: [] })).finish)
      .toEqual({ kind: 'stop' })
    await models.dispose()
    expect(ctx.llm.listProviders().map(provider => provider.id)).toEqual(['personal', 'aa'])
  } finally { personal() }
})

it('hides exact Yunying model IDs while retaining other Yunying, Zhipu, and personal routes', async () => {
  await login()
  const entry = suppliedCatalog.providers[0]!.models[0]!
  const hidden = ['claude-opus-5-5', 'claude-fable-5-1', 'gpt-6-astra', 'glm-5.3-flash']
  const excludedModels = hidden.map(modelId => ({ providerId: 'yunying', modelId }))
  const personal = ctx.llm.registerAdapter(['personal-yunying'], new PersonalAdapter())
  try {
    models = new MuseModels(ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
      excludedModels,
      fetcher: async () => Response.json({ providers: [
        { id: 'yunying', name: '云映', models: [...hidden, 'gpt-6-sol', 'claude-sonnet-5-5', 'gemini-3.1-pro']
          .map(id => ({ ...entry, id, name: id })) },
        { id: 'zhipu-official', name: '智谱官方', models: ['glm-5.3-flash', 'glm-5.3-flashx']
          .map(id => ({ ...entry, id, name: id })) },
      ] }) })
    await models.refresh()
    const groups = (await buildModelCatalog(ctx, { provider: 'muse-cloud-yunying', model: 'glm-5.3-flash' }))
      .groups.filter(group => group.id.startsWith('muse-cloud-'))
    expect(groups.map(group => [group.id, group.models.map(model => model.id)])).toEqual([
      ['muse-cloud-yunying', ['gpt-6-sol', 'claude-sonnet-5-5', 'gemini-3.1-pro']],
      ['muse-cloud-zhipu-official', ['glm-5.3-flash', 'glm-5.3-flashx']],
    ])
    expect(ctx.llm.listProviders().map(provider => provider.id)).toContain('personal-yunying')
    await expect(ctx.llm.resolveModelInfo('muse-cloud-yunying', 'glm-5.3-flash')).rejects.toThrow()
    expect((await ctx.llm.listModels('muse-cloud-zhipu-official')).map(model => model.id))
      .toEqual(['glm-5.3-flash', 'glm-5.3-flashx'])
  } finally { personal() }
})

it('makes the two allowed Yunying models selectable without hiding the same subscription model', async () => {
  await login()
  class SubscriptionAdapter extends PersonalAdapter {
    override async listModels(provider: string) { return [{ provider, id: 'gpt-6.1-sol', name: 'GPT-6.1-Sol' }] }
  }
  const disposeSubscription = ctx.llm.registerAdapter(['chatgpt-subscription'], new SubscriptionAdapter())
  const entry = suppliedCatalog.providers[0]!.models[0]!
  try {
    models = new MuseModels(ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
      hiddenProviderIds: ['yunying'], visibleModels: [
        { providerId: 'yunying', modelId: 'gemini-3.1-pro' },
        { providerId: 'yunying', modelId: 'gpt-6.1-sol' },
      ], fetcher: async () => Response.json({ providers: [{ id: 'yunying', name: '云映',
        models: ['gemini-3.1-pro', 'gpt-6.1-sol', 'gpt-6-astra'].map(id => ({ ...entry, id, name: id })) }] }) })
    await models.refresh()
    const browser = await buildModelCatalog(ctx, { provider: 'chatgpt-subscription', model: 'gpt-6.1-sol' })
    expect(browser.groups.find(group => group.id === 'muse-cloud-yunying')?.models.map(model => model.id))
      .toEqual(['gemini-3.1-pro', 'gpt-6.1-sol'])
    expect(browser.groups.find(group => group.id === 'chatgpt-subscription')?.models.map(model => model.id))
      .toEqual(['gpt-6.1-sol'])
    expect(await modelAvailable(ctx, { provider: 'muse-cloud-yunying', model: 'gpt-6-astra' })).toBe(false)
    await expect(ctx.llm.resolveModelInfo('muse-cloud-yunying', 'gpt-6-astra'))
      .resolves.toMatchObject({ provider: 'muse-cloud-yunying', id: 'gpt-6-astra' })
  } finally { disposeSubscription() }
})

it('hides Yunying from new selections while retaining its route and the visible DeepSeek and GLM providers', async () => {
  await login()
  const entry = suppliedCatalog.providers[0]!.models[0]!
  models = new MuseModels(ctx, {
    baseUrl,
    sessionFile: sessionFile(),
    requestTimeoutMs: 1000,
    hiddenProviderIds: ['yunying'],
    fetcher: async () => Response.json({ providers: [
      { id: 'yunying', name: '云映', models: [
        { ...entry, id: 'gpt-6-sol', name: 'GPT 6 Sol' },
        { ...entry, id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
        { ...entry, id: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro' },
      ] },
      suppliedCatalog.providers[1],
      { id: 'zhipu-official', name: '智谱官方', models: [
        { ...entry, id: 'glm-5.3-flash', name: 'GLM-5.3-Flash' },
      ] },
    ] }),
  })
  await models.refresh()

  expect(ctx.llm.listProviders()).toEqual([
    { id: 'personal', name: 'personal' },
    { id: 'muse-cloud-yunying', name: 'Muse', selectable: false },
    { id: 'muse-cloud-deepseek-official', name: 'Muse' },
    { id: 'muse-cloud-zhipu-official', name: 'Muse' },
  ])
  expect((await ctx.llm.listModels('muse-cloud-yunying')).map(model => model.id)).toEqual([
    'gpt-6-sol', 'claude-sonnet-5-5', 'gemini-3.1-pro',
  ])
  await expect(ctx.llm.resolveModelInfo('muse-cloud-yunying', 'gpt-6-sol')).resolves.toMatchObject({
    provider: 'muse-cloud-yunying', id: 'gpt-6-sol', name: 'GPT 6 Sol',
  })
  const browser = await buildModelCatalog(ctx, {
    provider: 'muse-cloud-deepseek-official', model: 'deepseek-flash',
  })
  expect(browser.groups.map(group => group.id)).toEqual([
    'muse-cloud-deepseek-official', 'muse-cloud-zhipu-official',
  ])
  expect(browser.groups.find(group => group.id === 'muse-cloud-deepseek-official')?.models.map(model => model.id))
    .toEqual(['deepseek-flash'])
  expect(browser.groups.find(group => group.id === 'muse-cloud-zhipu-official')?.models.map(model => model.id))
    .toEqual(['glm-5.3-flash'])
  expect(ctx.llm.listProviders().find(provider => provider.id === 'personal')).toBeDefined()
  expect(browser.groups.find(group => group.id === 'muse-cloud-yunying')).toBeUndefined()
  expect(browser.failures.find(group => group.id === 'muse-cloud-yunying')).toBeUndefined()
})

it('exposes only the allowed Yunying model while retaining hidden model routes', async () => {
  await login()
  const entry = suppliedCatalog.providers[0]!.models[0]!
  models = new MuseModels(ctx, {
    baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    hiddenProviderIds: ['yunying'], visibleModels: [{ providerId: 'yunying', modelId: 'gemini-3.1-pro' }],
    fetcher: async () => Response.json({ providers: [
      { id: 'yunying', name: '云映', models: ['gpt-6-sol', 'claude-sonnet-5-5', 'gemini-3.1-pro']
        .map(id => ({ ...entry, id, name: id })) },
      suppliedCatalog.providers[1],
    ] }),
  })
  await models.refresh()
  const provider = 'muse-cloud-yunying'
  expect(ctx.llm.listProviders().find(row => row.id === provider)).toEqual({ id: provider, name: 'Muse' })
  expect(await ctx.llm.listModels(provider)).toEqual([
    expect.objectContaining({ id: 'gpt-6-sol', selectable: false }),
    expect.objectContaining({ id: 'claude-sonnet-5-5', selectable: false }),
    expect.objectContaining({ id: 'gemini-3.1-pro' }),
  ])
  const browser = await buildModelCatalog(ctx, { provider: 'muse-cloud-deepseek-official', model: 'deepseek-flash' })
  expect(browser.groups.find(group => group.id === provider)?.models.map(model => model.id)).toEqual(['gemini-3.1-pro'])
  await expect(modelAvailable(ctx, { provider, model: 'gemini-3.1-pro' })).resolves.toBe(true)
  await expect(modelAvailable(ctx, { provider, model: 'gpt-6-sol' })).resolves.toBe(false)
  await expect(ctx.llm.resolveModelInfo(provider, 'gpt-6-sol')).resolves.toMatchObject({ provider, id: 'gpt-6-sol' })
})

it('streams Gemini and a saved hidden Yunying model through their original provider route', async () => {
  const server = await mockServer([{ events: textEvents }, { events: textEvents }])
  await login('alice', server.url)
  const entry = suppliedCatalog.providers[0]!.models[0]!
  const provider = { id: 'yunying', name: '云映', models: ['gpt-6-sol', 'gemini-3.1-pro']
    .map(id => ({ ...entry, id, name: id })) }
  models = new MuseModels(ctx, {
    baseUrl: server.url, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    hiddenProviderIds: ['yunying'], visibleModels: [{ providerId: 'yunying', modelId: 'gemini-3.1-pro' }],
    fetcher: async () => Response.json({ providers: [provider] }),
  })
  await models.refresh()
  for (const model of ['gemini-3.1-pro', 'gpt-6-sol']) {
    expect((await assemble(ctx, { provider: 'muse-cloud-yunying', model, messages: [] })).finish).toEqual({ kind: 'stop' })
  }
  expect(server.requests).toEqual([expect.objectContaining({ model: 'gemini-3.1-pro' }), expect.objectContaining({ model: 'gpt-6-sol' })])
  expect(server.paths).toEqual(Array.from({ length: 2 }, () => '/api/desktop-models/yunying/chat/completions'))
})

it.each(['plugin', 'desktop'] as const)('routes an existing unconfigured direct session through the %s Muse scope and records the actual selection and request', async (composition) => {
  const fixture = await oldSessionFixture(false)
  const server = await mockServer([{ events: textEvents }, { events: textEvents }])
  await writeMuseSession(sessionFile(), { baseUrl: server.url, username: 'alice', cookie: '__Host-muse=alice-session' })
  const desktopRow = loadOverlayPatches('muse-models-test', fileURLToPath(new URL(
    '../../../../apps/desktop-host/config/desktop.cordis.patch.yml', import.meta.url,
  ))).flatMap(patch => patch.insert ?? []).find(entry => entry.id === 'muse-account')
  if (!Array.isArray(desktopRow?.inject)) throw new Error('Muse Desktop model injections are not an array')
  const inject = composition === 'plugin' ? accountInject
    : desktopRow.inject.filter((key: unknown): key is string => typeof key === 'string'
      && ['tools', 'llm', 'sessionProjections', 'agentDefaultModel', 'sessions'].includes(key))
  const mounted = fixture.ctx.plugin({ inject, apply: (scope: Context) => {
    const owned = new MuseModels(scope, { baseUrl: server.url, sessionFile: sessionFile(), requestTimeoutMs: 1000,
      fetcher: async () => Response.json(suppliedCatalog) })
    models = owned
    scope.effect(() => () => owned.dispose())
  } })
  await mounted.await()
  await models.refresh()
  const idle = waitForIdle(fixture.ctx, fixture.agent)
  fixture.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Continue the script.' }], source: { kind: 'user' } }))
  await idle
  const end = fixture.agent.session.snapshotEvents().find(event => event.type === 'turn/end')
  expect(end?.type === 'turn/end' && end.data.reason.kind === 'error' ? end.data.reason.error : undefined).toBeUndefined()
  expect(server.paths).toEqual(['/api/desktop-models/deepseek-official/chat/completions'])
  expect(server.headers[0]?.authorization).toBe('Bearer alice-session')
  expect(fixture.agent.session.snapshotEvents().filter(event => event.type === 'model/selection').at(-1)?.data)
    .toMatchObject({ provider: 'muse-cloud-deepseek-official', model: 'deepseek-flash' })
  expect(fixture.agent.session.requestHeader()?.config)
    .toMatchObject({ provider: 'muse-cloud-deepseek-official', model: 'deepseek-flash' })
  expect(fixture.ctx.sessionProjections.snapshot(fixture.agent.session).values.modelSelection?.next)
    .toMatchObject({ provider: 'muse-cloud-deepseek-official', model: 'deepseek-flash' })
  const secondIdle = waitForIdle(fixture.ctx, fixture.agent)
  fixture.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Continue the next scene.' }], source: { kind: 'user' } }))
  await secondIdle
  expect(server.paths).toEqual([
    '/api/desktop-models/deepseek-official/chat/completions',
    '/api/desktop-models/deepseek-official/chat/completions',
  ])
  expect(fixture.agent.session.snapshotEvents().filter(event => event.type === 'assistant/message')).toHaveLength(2)
  const routingEvents = fixture.agent.session.snapshotEvents()
    .filter(event => event.type === 'model/selection' || event.type === 'request/header')
    .map(event => ({ type: event.type, data: event.data }))
  await expect(`${JSON.stringify(routingEvents, null, 2)}\n`).toMatchFileSnapshot(fileURLToPath(
    new URL('./expected/muse-direct-model-login-repair.json', import.meta.url),
  ))
})

it('preserves an existing direct session with its own configured key', async () => {
  const fixture = await oldSessionFixture(true)
  await login()
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(suppliedCatalog) })
  await models.refresh()
  const count = fixture.agent.session.snapshotEvents().length
  const config = await agentEvents(fixture.ctx, fixture.agent).waterfall('agent/request', {
    turn: 1, step: 1, signal: new AbortController().signal,
  }, () => Promise.resolve({ provider: 'deepseek-official', model: 'deepseek-flash' }))
  expect(config).toEqual({ provider: 'deepseek-official', model: 'deepseek-flash' })
  expect(fixture.agent.session.snapshotEvents()).toHaveLength(count)
})

it('leaves an existing direct selection unchanged when Muse supplies a different model', async () => {
  const fixture = await oldSessionFixture(false)
  await login()
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json({ providers: [{ ...suppliedCatalog.providers[1],
      models: [{ ...suppliedCatalog.providers[1]!.models[0], id: 'other-model' }] }] }) })
  const events = fixture.agent.session.snapshotEvents().length
  await models.refresh()
  expect(fixture.agent.model.current()).toMatchObject({ provider: 'deepseek-official', model: 'deepseek-flash' })
  expect(fixture.agent.session.snapshotEvents()).toHaveLength(events)
})

it.each(['provider', 'reasoning'] as const)('retains a newer explicit %s selection when an account-route repair reaches the Session queue', async (change) => {
  const fixture = await oldSessionFixture(false)
  await login()
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(suppliedCatalog) })
  await models.refresh()
  const wanted = change === 'provider' ? { provider: 'muse-cloud-aa', model: 'gemini-3.8-flash' }
    : { provider: 'muse-cloud-deepseek-official', model: 'deepseek-flash', reasoningEffort: 'off' }
  const userChange = fixture.controller.selectModel({ sessionId: fixture.agent.id, ...wanted })
  const repair = fixture.controller.selectModelIfCurrent({ sessionId: fixture.agent.id,
    provider: 'muse-cloud-deepseek-official', model: 'deepseek-flash' }, fixture.initialSelection)
  await userChange
  expect(await repair).toBeUndefined()
  expect(fixture.ctx.sessionProjections.snapshot(fixture.agent.session).values.modelSelection?.next)
    .toMatchObject(wanted)
})

it.each(['provider', 'reasoning'] as const)('keeps an assembled request unchanged when a newer %s selection is recorded', async (change) => {
  const fixture = await oldSessionFixture(false)
  await login()
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(suppliedCatalog) })
  await models.refresh()
  const wanted = change === 'provider' ? { provider: 'muse-cloud-aa', model: 'gemini-3.8-flash' }
    : { provider: 'muse-cloud-deepseek-official', model: 'deepseek-flash', reasoningEffort: 'off' }
  const assembled = { provider: fixture.initialSelection.provider, model: fixture.initialSelection.model,
    ...(fixture.initialSelection.reasoningEffort === undefined ? {}
      : { reasoningEffort: ReasoningEffortId(fixture.initialSelection.reasoningEffort) }) }
  const config = await agentEvents(fixture.ctx, fixture.agent).waterfall('agent/request', {
    turn: 1, step: 1, signal: new AbortController().signal,
  }, async () => {
    await fixture.controller.selectModel({ sessionId: fixture.agent.id, ...wanted })
    return assembled
  })
  expect(config).toEqual(assembled)
  expect(fixture.agent.session.snapshotEvents().filter(event => event.type === 'model/selection').at(-1)?.data)
    .toEqual(wanted)
  expect(fixture.ctx.sessionProjections.snapshot(fixture.agent.session).values.modelSelection?.next).toEqual(wanted)
})

it('excludes supplied GPT models while leaving custom adapters available', async () => {
  await login()
  const provider = catalog.providers[0]!
  models = new MuseModels(ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    excludedModelPrefixes: ['gpt-', 'chatgpt-', 'o1', 'o3', 'o4'],
    fetcher: async () => Response.json({ providers: [{ ...provider, models: [provider.models[0],
      { ...provider.models[0], id: 'openai/GPT-5' }, { ...provider.models[0], id: 'o3' }] }] }) })
  await models.refresh()
  expect((await ctx.llm.listModels('muse-cloud-studio')).map(model => model.id)).toEqual(['writer'])
  expect(ctx.llm.listProviders().map(provider => provider.id)).toContain('personal')
})


it('registers a configured provider/model pair as text-only whatever the catalog says, and leaves its siblings alone', async () => {
  await login()
  const provider = catalog.providers[0]!
  models = new MuseModels(ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    textOnlyModels: [{ providerId: provider.id, modelId: 'writer-abliterated' }, { providerId: 'other', modelId: 'writer' }],
    fetcher: async () => Response.json({ providers: [{ ...provider, models: [{ ...provider.models[0], input: ['text', 'image'] },
      { ...provider.models[0], id: 'writer-abliterated', input: ['text', 'image'] }] }] }) })
  await models.refresh()
  const listed = await ctx.llm.listModels(`muse-cloud-${provider.id}`)
  expect(listed.map(model => [model.id, model.inputModalities])).toEqual([['writer', ['text', 'image']], ['writer-abliterated', ['text']]])
})

it.each(['same-model', 'changed-model', 'changed-provider', 'missing-replay'] as const)(
  'keeps reasoning separate from answer text during %s Muse history replay', async (history) => {
    const events = [
      JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: 'private scratchpad' }, finish_reason: null }] }),
      ...textEvents.slice(0, 2),
      JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call-1',
        type: 'function', function: { name: 'lookup', arguments: '{"query":"note"}' } }] }, finish_reason: null }] }),
      JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }),
      '[DONE]',
    ]
    const server = await mockServer([{ events }, { events: textEvents }])
    await writeMuseSession(sessionFile(), { baseUrl: server.url, username: 'alice', cookie: '__Host-muse=alice-session' })
    models = new MuseModels(ctx, { baseUrl: server.url, sessionFile: sessionFile(), requestTimeoutMs: 1000,
      fetcher: async () => Response.json({ providers: ['deepseek-official', 'studio'].map(id => ({
        id, name: id, models: ['deepseek-v4-flash', 'previous'].map(id => ({
          id, name: id, contextWindow: 128000, maxTokens: 8192,
          input: ['text'], reasoningEfforts: { low: 'low', high: 'high' },
        })),
      })) }) })
    await models.refresh()
    const request = { provider: 'muse-cloud-deepseek-official', model: 'deepseek-v4-flash' }
    const first = await assemble(ctx, { ...request, messages: [] })
    expect(first.finish).toEqual({ kind: 'tool-calls' })
    expect(first.message.content).toEqual([
      { type: 'reasoning', text: 'private scratchpad' }, { type: 'text', text: 'hello' },
      { type: 'tool-call', id: 'call-1', name: 'lookup', arguments: '{"query":"note"}' },
    ])
    if (first.message.role !== 'assistant') throw new Error('Expected assistant history')
    const source = first.message.source
    const message = { ...first.message, source: {
      ...source,
      ...(history === 'missing-replay' ? { replayState: undefined } : {}),
    } }
    expect((await assemble(ctx, { ...request,
      ...(history === 'changed-model' ? { model: 'previous' } : {}),
      ...(history === 'changed-provider' ? { provider: 'muse-cloud-studio' } : {}),
      messages: [message, createToolResultMessage({ callId: ToolCallId('call-1'), isError: false, content: [{ type: 'text', text: 'found' }] })] })).finish).toEqual({ kind: 'stop' })
    const payload = server.requests[1] as { messages: { role: string; content: string; reasoning_content?: string }[] }
    const assistant = payload.messages.find(message => message.role === 'assistant')
    expect(assistant?.content).toBe('hello')
    expect(assistant?.reasoning_content).toBe(history === 'same-model' ? 'private scratchpad' : history === 'changed-provider' ? undefined : '')
  },
)

it('loads Muse GLM models through Loader and retains reasoning on a tool continuation', async () => {
  const fixture = await oldSessionFixture(false)
  const events = [
    JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: 'saved GLM reasoning' }, finish_reason: null }] }),
    JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'glm-call', type: 'function',
      function: { name: 'lookup', arguments: '{"query":"note"}' } }] }, finish_reason: null }] }),
    JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }), '[DONE]',
  ]
  const server = await mockServer([{ events }, { events: textEvents }, { events: textEvents }])
  await writeMuseSession(sessionFile(), { baseUrl: server.url, username: 'alice', cookie: '__Host-muse=alice-session' })
  fixture.ctx.loader.builtins['glm-models'] = {
    inject: accountInject,
    apply: (scope: Context) => {
      const owned = new MuseModels(scope, { baseUrl: server.url, sessionFile: sessionFile(), requestTimeoutMs: 1000,
        fetcher: async () => Response.json({ providers: [{ id: 'yunying', name: 'Yunying', models: [{
          id: 'glm-5.3-flash', name: 'GLM-5.3 Flash', contextWindow: 200000, maxTokens: 32768,
          input: ['text'], reasoningEfforts: { low: 'low' }, defaultReasoningEffort: 'low',
        }] }] }) })
      models = owned
      scope.effect(() => () => owned.dispose())
    },
  }
  const id = await fixture.ctx.loader.create({ name: 'cordis:glm-models' })
  await fixture.ctx.loader.await()
  await fixture.ctx.loader.resolve(id).fiber?.await()
  await models.refresh()
  const request = { provider: 'muse-cloud-yunying', model: 'glm-5.3-flash' }
  const first = await assemble(fixture.ctx, { ...request, messages: [] })
  expect(first.finish).toEqual({ kind: 'tool-calls' })
  const result = createToolResultMessage({ callId: ToolCallId('glm-call'), isError: false, content: [{ type: 'text', text: 'found' }] })
  expect((await assemble(fixture.ctx, { ...request, messages: [first.message, result] })).finish).toEqual({ kind: 'stop' })
  expect((await assemble(fixture.ctx, { ...request, reasoningEffort: ReasoningEffortId('low'), messages: [] })).finish).toEqual({ kind: 'stop' })
  const wire = server.requests as {
    max_tokens: number
    thinking?: object
    reasoning_effort?: string
    messages: { role: string; reasoning_content?: string }[]
  }[]
  expect(wire[0]?.max_tokens).toBe(32768)
  expect(wire[0]?.thinking).toEqual({ type: 'enabled' })
  expect(wire[0]?.reasoning_effort).toBe('low')
  expect(wire[1]?.messages.find(message => message.role === 'assistant')?.reasoning_content).toBe('saved GLM reasoning')
  expect(wire[2]?.thinking).toEqual({ type: 'enabled' })
  expect(wire[2]?.reasoning_effort).toBe('low')
  await fixture.ctx.loader.resolve(id).fiber?.dispose()
  expect(fixture.ctx.llm.listProviders().some(provider => provider.id === request.provider)).toBe(false)
})

it.each([
  { reasoningEfforts: false, defaultReasoningEffort: 'low' },
  { reasoningEfforts: { high: 'high' }, defaultReasoningEffort: 'low' },
  { reasoningEfforts: { low: null }, defaultReasoningEffort: 'low' },
  { reasoningEfforts: { low: '' }, defaultReasoningEffort: 'low' },
  { reasoningEfforts: { off: null, low: 'low' }, defaultReasoningEffort: 'off' },
])('rejects an account model default that is not an enabled offered effort (%j)', async (reasoning) => {
  await login()
  const entry = catalog.providers[0]?.models[0]
  if (!entry) throw new Error('Account model fixture has no model')
  models = new MuseModels(ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json({ providers: [{ ...catalog.providers[0], models: [
      { ...entry, ...reasoning },
    ] }] }) })
  await expect(models.refresh()).rejects.toThrow()
  expect(ctx.llm.listProviders().map(provider => provider.id)).toEqual(['personal'])
})

it.each(['network', 'http', 'oversized', 'json'] as const)(
  'rejects a failed model catalog safely and allows a later refresh (%s)', async (failure) => {
    await login()
    let failed = true
    models = new MuseModels(ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
      fetcher: async () => {
        if (!failed) return Response.json(catalog)
        if (failure === 'network') throw new Error('PRIVATE_NETWORK_DETAIL')
        return failure === 'http' ? new Response('PRIVATE_HTTP_BODY', { status: 500 })
          : new Response(failure === 'oversized' ? 'x'.repeat(2 * 1024 * 1024 + 1) : 'PRIVATE_INVALID_JSON')
      } })
    await expect(models.refresh()).rejects.toMatchObject({ code: ['network', 'http'].includes(failure) ? 'gateway-unavailable' : 'gateway-rejected' })
    expect(ctx.llm.listProviders().map(row => row.id)).toEqual(['personal'])
    failed = false
    await models.refresh()
    expect(ctx.llm.listProviders().map(row => row.id)).toContain('muse-cloud-studio')
  },
)

it('rejects duplicate provider metadata without replacing the registered model collection', async () => {
  await login()
  let duplicate = false
  models = new MuseModels(ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(duplicate ? { providers: [...catalog.providers, ...catalog.providers] } : catalog) })
  await models.refresh()
  duplicate = true
  await expect(models.refresh()).rejects.toMatchObject({ code: 'gateway-rejected' })
  expect((await ctx.llm.listModels('muse-cloud-studio')).map(row => row.id)).toEqual(['writer'])
})

it('keeps the previous collection when the LLM registry rejects a replacement', async () => {
  await login()
  let next = false
  models = new MuseModels(ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(next ? suppliedCatalog : catalog) })
  await models.refresh()
  const adapter = ctx.llm.registerAdapter(['muse-cloud-aa'], new PersonalAdapter())
  try {
    next = true
    await expect(models.refresh()).rejects.toThrow()
    expect((await ctx.llm.listModels('muse-cloud-studio')).map(row => row.id)).toEqual(['writer'])
  } finally { adapter() }
})

it('does not register a provider when all supplied models are excluded', async () => {
  await login()
  models = new MuseModels(ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    excludedModelPrefixes: ['writer'], fetcher: async () => Response.json(catalog) })
  await models.refresh()
  expect(ctx.llm.listProviders().map(row => row.id)).toEqual(['personal'])
})

it('does not fetch after disposal and cancels a catalog whose response arrives after disposal', async () => {
  await login()
  let entered!: () => void, release!: () => void
  const started = new Promise<void>((resolve) => { entered = resolve })
  const gate = new Promise<void>((resolve) => { release = resolve })
  const fetcher = vi.fn<typeof fetch>(async () => { entered(); await gate; return Response.json(catalog) })
  models = new MuseModels(ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000, fetcher })
  const refreshing = models.refresh(); await started
  const disposal = models.dispose(); release()
  await expect(refreshing).rejects.toThrow()
  await disposal
  await models.refresh()
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(ctx.llm.listProviders().map(row => row.id)).toEqual(['personal'])
})

it('uses the default transport with account cookies and refuses a malformed bearer before streaming', async () => {
  await writeMuseSession(sessionFile(), { baseUrl, username: 'alice', cookie: '__Host-muse=invalid!token' })
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(catalog))
  vi.stubGlobal('fetch', fetcher)
  models = new MuseModels(ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000 })
  await models.refresh()
  expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ headers: { cookie: '__Host-muse=invalid!token' }, redirect: 'error' })
  expect((await assemble(ctx, { provider: 'muse-cloud-studio', model: 'writer', messages: [] })).finish)
    .toMatchObject({ kind: 'error', failure: { code: 'MISSING_CREDENTIAL' } })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('retains unchanged registrations across catalog polling', async () => {
  await login()
  const register = vi.spyOn(ctx.llm, 'registerAdapter'), fetcher = vi.fn<typeof fetch>(async () => Response.json(catalog))
  models = new MuseModels(ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000, fetcher })
  await models.refresh(); await models.refresh()
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(register).toHaveBeenCalledTimes(1)
  expect((await ctx.llm.listModels('muse-cloud-studio')).map(row => row.id)).toEqual(['writer'])
})

it('preserves a configured Muse default that is still advertised', async () => {
  const fixture = await directProviderFixture(false)
  await fixture.ctx.settings.replace('agent-default-model', { provider: 'muse-cloud-studio', model: 'writer' })
  await login()
  const replace = vi.spyOn(fixture.ctx.settings, 'replace')
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(catalog) })
  await models.refresh()
  expect(replace).not.toHaveBeenCalled()
  expect(fixture.ctx.agentDefaultModel.currentSelection()).toEqual({ provider: 'muse-cloud-studio', model: 'writer' })
})

it('lets refresh settle when replacing the default starts disposing the account owner', async () => {
  const fixture = await directProviderFixture(false)
  await fixture.ctx.settings.replace('agent-default-model', { provider: 'muse-cloud-studio', model: 'old-writer' })
  await login()
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(catalog) })
  const started = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  const finished = Promise.withResolvers<undefined>()
  const replace = fixture.ctx.settings.replace.bind(fixture.ctx.settings)
  let disposal: Promise<void> | undefined
  vi.spyOn(fixture.ctx.settings, 'replace').mockImplementationOnce(async (...args) => {
    disposal = models.dispose()
    started.resolve(undefined)
    await release.promise
    try { await replace(...args) }
    finally { finished.resolve(undefined) }
  })
  const refreshing = models.refresh()
  try {
    await Promise.race([started.promise, refreshing])
    expect(disposal).toBeDefined()
    await expect(refreshing).resolves.toBeUndefined()
    await disposal
    expect(fixture.ctx.llm.listProviders().some(provider => provider.id === 'muse-cloud-studio')).toBe(false)
  } finally {
    release.resolve(undefined)
    if (disposal !== undefined) await finished.promise
  }
})

it('keeps a saved default on a hidden route and still serves its model', async () => {
  const fixture = await directProviderFixture(false)
  await fixture.ctx.settings.replace('agent-default-model', { provider: 'muse-cloud-deepseek-official', model: 'deepseek-flash' })
  await login()
  models = new MuseModels(fixture.ctx, {
    baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    hiddenProviderIds: ['deepseek-official'],
    fetcher: async () => Response.json({ providers: [
      suppliedCatalog.providers[1],
      { id: 'zhipu-official', name: 'Zhipu', models: [{ ...suppliedCatalog.providers[0]!.models[0]!, id: 'glm-5.3-flash', name: 'GLM-5.3-Flash' }] },
    ] }),
  })
  await models.refresh()

  expect(fixture.ctx.agentDefaultModel.currentSelection()).toEqual({
    provider: 'muse-cloud-deepseek-official', model: 'deepseek-flash',
  })
  expect(fixture.ctx.llm.listProviders().find(row => row.id === 'muse-cloud-deepseek-official')).toMatchObject({ selectable: false })
  expect((await fixture.ctx.llm.listModels('muse-cloud-deepseek-official')).map(model => model.id)).toEqual(['deepseek-flash'])
})

it('keeps the cloud transcription default model when its route is hidden', async () => {
  const fixture = await directProviderFixture(false)
  await fixture.ctx.settings.replace('agent-default-model', {
    provider: 'muse-cloud-deepseek-official', model: 'deepseek-v4.1-flash-261017',
  })
  await login()
  const model = { ...suppliedCatalog.providers[1]!.models[0]!, id: 'deepseek-v4.1-flash-261017' }
  models = new MuseModels(fixture.ctx, {
    baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000, hiddenProviderIds: ['deepseek-official'],
    fetcher: async () => Response.json({ providers: [
      { ...suppliedCatalog.providers[1]!, models: [model] },
      { id: 'volcengine-ark', name: 'Ark', models: [{ ...model, id: 'deepseek-v4.1-flash-261017' }] },
    ] }),
  })
  await models.refresh()
  expect(fixture.ctx.agentDefaultModel.currentSelection()).toEqual({
    provider: 'muse-cloud-deepseek-official', model: 'deepseek-v4.1-flash-261017',
  })
})

it('streams a saved model through its hidden route, not a visible route offering the same id', async () => {
  const server = await mockServer([{ events: textEvents }])
  await login('alice', server.url)
  const model = { ...suppliedCatalog.providers[1]!.models[0]!, id: 'deepseek-v4.1-flash-261017' }
  models = new MuseModels(ctx, {
    baseUrl: server.url, sessionFile: sessionFile(), requestTimeoutMs: 1000, hiddenProviderIds: ['deepseek-official'],
    fetcher: async () => Response.json({ providers: [
      { ...suppliedCatalog.providers[1]!, models: [model] }, { id: 'volcengine-ark', name: 'Ark', models: [model] },
    ] }),
  })
  await models.refresh()
  expect((await assemble(ctx, {
    provider: 'muse-cloud-deepseek-official', model: 'deepseek-v4.1-flash-261017', messages: [],
  })).finish).toEqual({ kind: 'stop' })
  expect(server.paths).toEqual(['/api/desktop-models/deepseek-official/chat/completions'])
  expect((await buildModelCatalog(ctx, { provider: 'muse-cloud-volcengine-ark', model: 'deepseek-v4.1-flash-261017' })).groups.map(group => group.id))
    .not.toContain('muse-cloud-deepseek-official')
})

it('preserves an explicitly selected Gemini default and a hidden saved default alike', async () => {
  const fixture = await directProviderFixture(false)
  await fixture.ctx.settings.replace('agent-default-model', { provider: 'muse-cloud-yunying', model: 'gpt-6-sol' })
  await login()
  const entry = suppliedCatalog.providers[0]!.models[0]!
  models = new MuseModels(fixture.ctx, {
    baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    hiddenProviderIds: ['yunying'], visibleModels: [{ providerId: 'yunying', modelId: 'gemini-3.1-pro' }],
    fetcher: async () => Response.json({ providers: [
      { id: 'yunying', name: 'Yunying', models: ['gpt-6-sol', 'gemini-3.1-pro'].map(id => ({ ...entry, id, name: id })) },
      suppliedCatalog.providers[1],
    ] }),
  })
  await models.refresh()
  expect(fixture.ctx.agentDefaultModel.currentSelection()).toEqual({ provider: 'muse-cloud-yunying', model: 'gpt-6-sol' })
  await fixture.ctx.settings.replace('agent-default-model', { provider: 'muse-cloud-yunying', model: 'gemini-3.1-pro' })
  await models.refresh()
  expect(fixture.ctx.agentDefaultModel.currentSelection()).toEqual({ provider: 'muse-cloud-yunying', model: 'gemini-3.1-pro' })
})

it('names every registered account route neutrally whatever the gateway calls it', async () => {
  await login()
  models = new MuseModels(ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(suppliedCatalog) })
  await models.refresh()
  const names = ctx.llm.listProviders().filter(row => row.id.startsWith('muse-cloud-')).map(row => row.name)
  expect(names.length).toBeGreaterThan(0)
  expect(new Set(names)).toEqual(new Set(['Muse']))
})

it('keeps a saved default when the supplied catalog contains no available model', async () => {
  const fixture = await directProviderFixture(false)
  await fixture.ctx.settings.replace('agent-default-model', { provider: 'muse-cloud-studio', model: 'previous' })
  await login()
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json({ providers: [] }) })
  await models.refresh()
  expect(fixture.ctx.agentDefaultModel.currentSelection()).toEqual({ provider: 'muse-cloud-studio', model: 'previous' })
})

it.each(['account-change', 'dispose'] as const)('does not save an initial default when credential lookup resumes after %s', async (change) => {
  const fixture = await directProviderFixture(false)
  await fixture.ctx.settings.replace('agent-default-model', { provider: 'deepseek-official', model: 'deepseek-flash' })
  await login()
  let entered!: () => void, release!: () => void
  const started = new Promise<void>((resolve) => { entered = resolve })
  const gate = new Promise<void>((resolve) => { release = resolve })
  const describe = fixture.ctx.credentials.describe.bind(fixture.ctx.credentials)
  vi.spyOn(fixture.ctx.credentials, 'describe').mockImplementation(async (ref) => { entered(); await gate; return await describe(ref) })
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(suppliedCatalog) })
  const refreshing = models.refresh()
  await started
  const disposal = change === 'dispose' ? models.dispose() : login('bob')
  if (change === 'account-change') await disposal
  release(); await Promise.all([refreshing, disposal])
  expect(fixture.ctx.agentDefaultModel.currentSelection()).toEqual({ provider: 'deepseek-official', model: 'deepseek-flash' })
})

it.each(['matching', 'primitive', 'missing', 'empty-ref', 'absent-route'] as const)(
  'resolves a provider-owned nested credential setting conservatively (%s)', async (value) => {
    const fixture = await directProviderFixture(false)
    await fixture.ctx.settings.replace('agent-default-model', { provider: 'deepseek-official', model: 'deepseek-flash' })
    const routes = fixture.ctx.llm.listConfigurableProviders()
    vi.spyOn(fixture.ctx.llm, 'listConfigurableProviders').mockReturnValue(value === 'absent-route' ? []
      : routes.map(row => ({ ...row, settingsPath: ['nested', 'profile'] })))
    const describe = fixture.ctx.settings.describe.bind(fixture.ctx.settings)
    vi.spyOn(fixture.ctx.settings, 'describe').mockImplementation(options => describe(options).map(row => String(row.ns) === 'direct-deepseek'
      ? { ...row, value: value === 'matching' ? { nested: { profile: { apiKeyEnv: 'OWN_DEEPSEEK_KEY' } } }
        : value === 'empty-ref' ? { nested: { profile: { apiKeyEnv: '' } } }
          : value === 'primitive' ? { nested: 7 } : undefined } : row))
    await login()
    models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
      fetcher: async () => Response.json(suppliedCatalog) })
    await models.refresh()
    expect(fixture.ctx.agentDefaultModel.currentSelection()).toEqual({
      provider: value === 'matching' ? 'muse-cloud-deepseek-official' : 'deepseek-official', model: 'deepseek-flash',
    })
  },
)

it('retains an assembled direct request whose own credential is configured', async () => {
  const fixture = await oldSessionFixture(true)
  await login()
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(suppliedCatalog) })
  await models.refresh()
  const config = { provider: fixture.initialSelection.provider, model: fixture.initialSelection.model,
    ...(fixture.initialSelection.reasoningEffort === undefined ? {}
      : { reasoningEffort: ReasoningEffortId(fixture.initialSelection.reasoningEffort) }) }
  expect(await agentEvents(fixture.ctx, fixture.agent).waterfall('agent/request', {
    turn: 1, step: 1, signal: new AbortController().signal,
  }, async () => config)).toEqual(config)
})

it.each(['credential', 'login', 'dispose'] as const)('retains a direct selection when %s changes while catalog repair is pending', async (boundary) => {
  const fixture = await oldSessionFixture(false)
  await login()
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(suppliedCatalog) })
  const entered = Promise.withResolvers<undefined>()
  const gate = Promise.withResolvers<undefined>()
  const original = fixture.ctx.llm.listModels.bind(fixture.ctx.llm)
  vi.spyOn(fixture.ctx.llm, 'listModels').mockImplementationOnce(async (provider) => {
    entered.resolve(undefined)
    await gate.promise
    return original(provider)
  })
  const refreshed = models.refresh()
  await entered.promise
  let disposed: Promise<void> | undefined
  try {
    if (boundary === 'credential') await fixture.ctx.credentials.set(credentialRef('OWN_DEEPSEEK_KEY'), 'new-personal-key')
    else if (boundary === 'login') await login('bob')
    else disposed = models.dispose()
  } finally { gate.resolve(undefined) }
  await refreshed
  await disposed
  expect(fixture.agent.model.current()).toEqual(fixture.initialSelection)
})

it.each(['default', 'header', 'adapter-default', 'header-effort'] as const)('repairs a future selection from its %s before request assembly', async (baseline) => {
  const fixture = await oldSessionFixture(false)
  const agent = await fixture.driver.create(SessionId(`unselected-${baseline}`), {
    provider: 'deepseek-official', model: 'deepseek-flash',
  }, { cwd: root })
  if (baseline !== 'default') agent.session.append('request/header', { reason: 'initial', header: {
    config: { provider: 'deepseek-official', model: 'deepseek-flash',
      ...(['adapter-default', 'header-effort'].includes(baseline) ? { reasoningEffort: ReasoningEffortId('low') } : {}) },
    ...(baseline === 'adapter-default' ? { adapterDefaults: { reasoningEffort: true } } : {}),
  } })
  await login()
  const noReasoning = { providers: [{ ...suppliedCatalog.providers[1], models: [{
    ...suppliedCatalog.providers[1]!.models[0], reasoningEfforts: false,
  }] }] }
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(baseline === 'header-effort' ? suppliedCatalog : noReasoning) })
  await models.refresh()
  const expected = { provider: 'muse-cloud-deepseek-official', model: 'deepseek-flash',
    ...(baseline === 'header-effort' ? { reasoningEffort: ReasoningEffortId('low') } : {}) }
  expect(agent.model.current()).toEqual(expected)
  expect(agent.session.snapshotEvents().filter(event => event.type === 'model/selection').at(-1)?.data).toEqual(expected)
  if (baseline !== 'header-effort') expect(fixture.agent.model.current()).toEqual(fixture.initialSelection)
})

it.each(['provider', 'reasoning'] as const)('retains a newer explicit %s selection across pending catalog repair', async (change) => {
  const fixture = await oldSessionFixture(false)
  await login()
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(suppliedCatalog) })
  const entered = Promise.withResolvers<undefined>()
  const gate = Promise.withResolvers<undefined>()
  const original = fixture.ctx.llm.listModels.bind(fixture.ctx.llm)
  vi.spyOn(fixture.ctx.llm, 'listModels').mockImplementationOnce(async (provider) => {
    entered.resolve(undefined)
    await gate.promise
    return original(provider)
  })
  const refreshed = models.refresh()
  await entered.promise
  const wanted = change === 'provider' ? { provider: 'muse-cloud-aa', model: 'gemini-3.8-flash' }
    : { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: ReasoningEffortId('off') }
  try { fixture.agent.model.select(wanted) }
  finally { gate.resolve(undefined) }
  await refreshed
  expect(fixture.agent.model.current()).toEqual(wanted)
  expect(fixture.agent.session.snapshotEvents().filter(event => event.type === 'model/selection').at(-1)?.data).toEqual(wanted)
})

it('repairs a newly created Agent before its first request and keeps omitted effort as an adapter default', async () => {
  const fixture = await oldSessionFixture(false)
  await login()
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(suppliedCatalog) })
  await models.refresh()
  const fresh = await fixture.driver.create(SessionId('new-direct-after-login'), {
    provider: 'deepseek-official', model: 'deepseek-flash',
  }, { cwd: root })
  expect(fresh.model.current()).toEqual({ provider: 'muse-cloud-deepseek-official', model: 'deepseek-flash' })
  expect(fresh.session.requestHeader()).toBeUndefined()
  expect(fresh.session.snapshotEvents().filter(event => event.type === 'model/selection').map(event => event.data))
    .toEqual([{ provider: 'muse-cloud-deepseek-official', model: 'deepseek-flash' }])
})

it.each(['active', 'disposed'] as const)('keeps a failed advertised-model read observable only while the catalog is %s', async (state) => {
  const fixture = await oldSessionFixture(false); await login()
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(suppliedCatalog) })
  const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>(), failure = Error('Model metadata unavailable')
  vi.spyOn(fixture.ctx.llm, 'listModels').mockImplementationOnce(async () => {
    entered.resolve(undefined); await release.promise; throw failure
  })
  const outcome = models.refresh().then(value => ({ value }), (error: unknown) => ({ error }))
  await entered.promise
  let disposed: Promise<void> | undefined
  try { if (state === 'disposed') disposed = models.dispose() } finally { release.resolve(undefined) }
  if (state === 'active') expect(await outcome).toEqual({ error: failure })
  else expect(await outcome).toEqual({ value: undefined })
  await disposed
  expect(fixture.agent.model.current()).toEqual(fixture.initialSelection)
})

it.each(['unsupported', 'active-error', 'disposed-error'] as const)('retains the direct selection after a %s resolution failure', async (state) => {
  const fixture = await oldSessionFixture(false); await login()
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(suppliedCatalog) })
  const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  const failure = state === 'unsupported' ? new LlmError('Requested effort is unavailable', 'UNSUPPORTED_REASONING_EFFORT') : Error('Resolution unavailable')
  vi.spyOn(fixture.ctx.llm, 'resolveCallConfig').mockImplementationOnce(async () => {
    entered.resolve(undefined); await release.promise; throw failure
  })
  const outcome = models.refresh().then(value => ({ value }), (error: unknown) => ({ error }))
  await entered.promise
  let disposed: Promise<void> | undefined
  try { if (state === 'disposed-error') disposed = models.dispose() } finally { release.resolve(undefined) }
  expect(await outcome).toEqual(state === 'active-error' ? { error: failure } : { value: undefined })
  await disposed
  expect(fixture.agent.model.current()).toEqual(fixture.initialSelection)
})

it('does not repair a newly announced Agent after account ownership has been disposed', async () => {
  const fixture = await oldSessionFixture(false); await login()
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(suppliedCatalog) })
  await models.refresh()
  const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  const off = fixture.ctx.on('agent/created', async () => { entered.resolve(undefined); await release.promise }, { prepend: true })
  const creating = fixture.driver.create(SessionId('creation-overlaps-disposal'), { provider: 'deepseek-official', model: 'deepseek-flash' }, { cwd: root })
  try {
    await entered.promise; await models.dispose(); release.resolve(undefined)
    expect((await creating).model.current()).toEqual({ provider: 'deepseek-official', model: 'deepseek-flash' })
  } finally { release.resolve(undefined); await creating; off() }
})

it('repairs an externally registered startup Agent using the account-owned cancellation signal', async () => {
  const fixture = await oldSessionFixture(false); await login()
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(suppliedCatalog) })
  await models.refresh()
  const selection = await fixture.ctx.sessionProjections.register(modelSelectionProjectionDefinition)
  const inbox = await fixture.ctx.sessionProjections.register(inboxProjectionDefinition)
  const session = fixture.ctx.sessions.create(SessionId('registered-account-startup'))
  const agent = new ReactLoopAgent(fixture.ctx, session.id, { provider: 'deepseek-official', model: 'deepseek-flash' }, session,
    { modelSelection: selection.readerFor(session), inbox: inbox.readerFor(session) }, 0, new AbortController().signal)
  await fixture.ctx.agents.register(agent)
  expect(agent.model.current()).toEqual({ provider: 'muse-cloud-deepseek-official', model: 'deepseek-flash' })
})

it('stops a pending credential lookup before reading model metadata after disposal', async () => {
  const fixture = await oldSessionFixture(false); await login()
  const section = fixture.ctx.settings.describe().find(row => String(row.ns) === 'agent-default-model')
  if (section === undefined) throw Error('Missing default settings')
  await fixture.ctx.settings.replace('agent-default-model', { provider: 'muse-cloud-deepseek-official', model: 'deepseek-flash' }, section.revision)
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(suppliedCatalog) })
  const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  const describe = fixture.ctx.credentials.describe.bind(fixture.ctx.credentials), list = vi.spyOn(fixture.ctx.llm, 'listModels')
  vi.spyOn(fixture.ctx.credentials, 'describe').mockImplementationOnce(async (...args) => {
    const value = await describe(...args); entered.resolve(undefined); await release.promise; return value
  })
  const refreshing = models.refresh(); await entered.promise
  const disposed = models.dispose(); release.resolve(undefined)
  await Promise.all([refreshing, disposed])
  expect(list).not.toHaveBeenCalled(); expect(fixture.agent.model.current()).toEqual(fixture.initialSelection)
})

it.each(['dispose', 'account', 'agent'] as const)('preserves the direct route when %s changes before the final account read', async (owner) => {
  const fixture = await oldSessionFixture(false); await login()
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(suppliedCatalog) })
  const resolve = fixture.ctx.llm.resolveCallConfig.bind(fixture.ctx.llm), read = sessionStorage.readMuseSession
  const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>(); let verifying = false
  vi.spyOn(fixture.ctx.llm, 'resolveCallConfig').mockImplementation(async (...args) => {
    const result = await resolve(...args); verifying = true; return result
  })
  vi.spyOn(sessionStorage, 'readMuseSession').mockImplementation(async (...args) => {
    if (verifying) { verifying = false; entered.resolve(undefined); await release.promise }
    return read(...args)
  })
  const outcome = models.refresh().then(value => ({ value }), (error: unknown) => ({ error }))
  await entered.promise
  let disposed: Promise<void> | undefined
  try {
    if (owner === 'dispose') disposed = models.dispose()
    else if (owner === 'account') await login('bob')
    else await fixture.ctx.agentLoop.shutdown()
  } finally { release.resolve(undefined) }
  expect(await outcome).toEqual({ value: undefined }); await disposed
  expect(fixture.agent.session.snapshotEvents().filter(event => event.type === 'model/selection').at(-1)?.data).toEqual(fixture.initialSelection)
})

it('repairs only Agents covered by the account plugin scope', async () => {
  const fixture = await oldSessionFixture(false)
  const other = await fixture.driver.create(SessionId('outside-account-scope'), {
    provider: 'deepseek-official', model: 'deepseek-flash',
  }, { cwd: root })
  await login()
  models = new MuseModels(fixture.agent.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(suppliedCatalog) })
  await models.refresh()
  expect(fixture.agent.model.current()).toMatchObject({ provider: 'muse-cloud-deepseek-official', model: 'deepseek-flash' })
  expect(other.model.current()).toEqual({ provider: 'deepseek-official', model: 'deepseek-flash' })
})

it('requests Google thought summaries only for the exact Yunying Gemini route', async () => {
  const events = [
    '{"choices":[{"delta":{"role":"assistant"},"index":0,"finish_reason":null}]}',
    '{"choices":[{"delta":{"reasoning_content":"plan"},"index":0,"finish_reason":null}]}',
    '{"choices":[{"delta":{"content":"answer"},"index":0,"finish_reason":null}]}',
    '{"choices":[{"delta":{},"index":0,"finish_reason":"stop"}]}',
    '[DONE]',
  ]
  const toolEvents = [
    JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: 'plan',
      reasoning_details: [{ type: 'reasoning.encrypted', data: 'opaque-test-signature' }] }, finish_reason: null }] }),
    JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call-1',
      type: 'function', function: { name: 'lookup', arguments: '{}' } }] }, finish_reason: null }] }),
    JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: 268, completion_tokens: 252, total_tokens: 520 } }),
    JSON.stringify({ choices: [], usage: { balance_rmb: 10, cost_currency: 'CNY', cost_rmb: 0.01 } }), '[DONE]',
  ]
  const server = await mockServer([{ events }, { events }, { events }, { events }, { events: toolEvents }, { events }])
  await login('alice', server.url)
  const base = suppliedCatalog.providers[0]!.models[0]!
  const providers = [
    { id: 'yunying', name: '云映', models: ['gemini-3.1-pro', 'gpt-6.1-sol'].map(id => ({ ...base, id, name: id })) },
    { id: 'deepseek-official', name: 'DeepSeek', models: [{ ...base, id: 'deepseek-flash', name: 'DeepSeek Flash' }] },
    { id: 'volcengine', name: '火山', models: [{ ...base, id: 'glm-5.3-flash', name: 'GLM Flash' }] },
  ]
  models = new MuseModels(ctx, { baseUrl: server.url, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json({ providers }) })
  await models.refresh()
  const gemini = await assemble(ctx, { provider: 'muse-cloud-yunying', model: 'gemini-3.1-pro', messages: [] })
  expect(gemini.finish).toEqual({ kind: 'stop' })
  expect(gemini.message.content).toEqual(expect.arrayContaining([{ type: 'reasoning', text: 'plan' }, { type: 'text', text: 'answer' }]))
  await assemble(ctx, { provider: 'muse-cloud-yunying', model: 'gpt-6.1-sol', messages: [] })
  await assemble(ctx, { provider: 'muse-cloud-deepseek-official', model: 'deepseek-flash', messages: [] })
  await assemble(ctx, { provider: 'muse-cloud-volcengine', model: 'glm-5.3-flash', messages: [] })
  expect(server.requests[0]).toMatchObject({ extra_body: { google: { thinking_config: { include_thoughts: true } } } })
  for (const request of server.requests.slice(1, 4)) expect(request).not.toHaveProperty('extra_body')
  const called = await assemble(ctx, { provider: 'muse-cloud-yunying', model: 'gemini-3.1-pro', messages: [] })
  expect(called.finish).toEqual({ kind: 'tool-calls' })
  expect(called.usage).toMatchObject({ inputTokens: 268, outputTokens: 252, totalTokens: 520 })
  const continued = await assemble(ctx, { provider: 'muse-cloud-yunying', model: 'gemini-3.1-pro', messages: [
    called.message, createToolResultMessage({ callId: ToolCallId('call-1'), isError: false,
      content: [{ type: 'text', text: 'found' }] }),
  ] })
  expect(continued.finish).toEqual({ kind: 'stop' })
  expect(server.requests[5]).toMatchObject({ extra_body: { google: { thinking_config: { include_thoughts: true } } },
    messages: [{ role: 'assistant',
      reasoning_details: [{ type: 'reasoning.encrypted', data: 'opaque-test-signature' }],
      tool_calls: [{ id: 'call-1' }] }, { role: 'tool' }] })
})

it('keeps the Yunying Sol high reasoning default through tool continuation and scopes its output limit field', async () => {
  const reasoning = 'Check the inputs before using the lookup result.'
  const events = [
    JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: reasoning }, finish_reason: null }] }),
    JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'sol-lookup',
      type: 'function', function: { name: 'lookup', arguments: '{"query":"note"}' } }] }, finish_reason: null }] }),
    JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: 30, completion_tokens: 12, total_tokens: 42 } }), '[DONE]',
  ]
  const server = await mockServer([{ events }, ...Array.from({ length: 5 }, () => ({ events: textEvents }))])
  await login('alice', server.url)
  const base = { contextWindow: 128000, maxTokens: 8192, input: ['text'] }
  const sol = { ...base, id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol',
    reasoningEfforts: { high: 'high' }, defaultReasoningEffort: 'high' }
  const providers = [
    { id: 'yunying', name: '云映', models: [sol,
      { ...base, id: 'gemini-3.1-pro', name: 'Gemini', reasoningEfforts: false }] },
    { id: 'deepseek-official', name: 'DeepSeek', models: [{ ...base, id: 'deepseek-flash', name: 'DeepSeek Flash',
      reasoningEfforts: { low: 'low', high: 'high', max: 'max' }, defaultReasoningEffort: 'low' }] },
    { id: 'zhipu-official', name: '智谱官方', models: [{ ...base, id: 'glm-5.3-flash', name: 'GLM Flash',
      reasoningEfforts: { low: 'low', high: 'high', max: 'max' }, defaultReasoningEffort: 'max' }] },
    { id: 'studio', name: 'Studio', models: [sol] },
  ]
  models = new MuseModels(ctx, { baseUrl: server.url, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json({ providers }) })
  await models.refresh()
  const request = { provider: 'muse-cloud-yunying', model: 'gpt-6.1-sol' }
  const prepared = await ctx.llm.prepareCall(request)
  expect(prepared.config).toEqual({ ...request, maxTokens: 8192, reasoningEffort: 'high' })
  expect(prepared.adapterDefaults).toEqual({ maxTokens: true, reasoningEffort: true })
  const called = await assemble(ctx, { ...prepared.config, messages: [] })
  expect(called.finish).toEqual({ kind: 'tool-calls' })
  expect(called.message.content).toEqual([
    { type: 'reasoning', text: reasoning },
    { type: 'tool-call', id: 'sol-lookup', name: 'lookup', arguments: '{"query":"note"}' },
  ])
  expect(called.usage).toMatchObject({ inputTokens: 30, outputTokens: 12, totalTokens: 42 })
  const continued = await assemble(ctx, { ...request, messages: [called.message,
    createToolResultMessage({ callId: ToolCallId('sol-lookup'), isError: false, content: [{ type: 'text', text: 'found' }] }),
  ] })
  expect(continued.finish).toEqual({ kind: 'stop' })
  expect(continued.message.content).toEqual([{ type: 'text', text: 'hello' }])
  for (const wire of server.requests.slice(0, 2)) {
    expect(wire).toMatchObject({ model: 'gpt-6.1-sol', reasoning_effort: 'high', max_completion_tokens: 8192,
      stream_options: { include_usage: true } })
    expect(wire).not.toHaveProperty('max_tokens')
    expect(wire).not.toHaveProperty('extra_body')
    expect(wire).not.toHaveProperty('thinking')
  }
  expect(server.requests[1]).toMatchObject({ messages: [
    { role: 'assistant', reasoning_content: reasoning, tool_calls: [{ id: 'sol-lookup' }] },
    { role: 'tool', tool_call_id: 'sol-lookup', content: 'found' },
  ] })
  for (const [provider, model] of [
    ['yunying', 'gemini-3.1-pro'], ['deepseek-official', 'deepseek-flash'],
    ['zhipu-official', 'glm-5.3-flash'], ['studio', 'gpt-6.1-sol'],
  ] as const) expect((await assemble(ctx, { provider: `muse-cloud-${provider}`, model, messages: [] })).finish).toEqual({ kind: 'stop' })
  for (const wire of server.requests.slice(2)) {
    expect(wire).toHaveProperty('max_tokens', 8192)
    expect(wire).not.toHaveProperty('max_completion_tokens')
  }
  expect(server.requests[2]).toMatchObject({ extra_body: { google: { thinking_config: { include_thoughts: true } } } })
  expect(server.requests[2]).not.toHaveProperty('reasoning_effort')
  expect(server.requests[3]).toMatchObject({ reasoning_effort: 'low', thinking: { type: 'enabled' } })
  expect(server.requests[4]).toMatchObject({ reasoning_effort: 'max', thinking: { type: 'enabled', clear_thinking: false } })
  for (const wire of server.requests.slice(3)) expect(wire).not.toHaveProperty('extra_body')
  expect(server.paths).toEqual([...Array.from({ length: 3 }, () => 'yunying'), 'deepseek-official', 'zhipu-official', 'studio']
    .map(provider => `/api/desktop-models/${provider}/chat/completions`))
})

it.each([
  ['gpt-6.1-sol', 'low'],
  ['gpt-6.1-sol', 'medium'],
  ['gpt-6.1-sol', 'high'],
  ['gpt-6.1-sol', 'xhigh'],
  ['gpt-6.1-sol', 'max'],
  ['gemini-3.1-pro', 'low'],
  ['gemini-3.1-pro', 'medium'],
  ['gemini-3.1-pro', 'high'],
] as const)('sends selected Yunying %s effort %s without changing the model default', async (model, effort) => {
  const server = await mockServer([{ events: textEvents }])
  await login('alice', server.url)
  const base = { contextWindow: 128000, maxTokens: 8192, input: ['text'] }
  const providers = [{ id: 'yunying', name: '云映', models: [
    { ...base, id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol',
      reasoningEfforts: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' } },
    { ...base, id: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro',
      reasoningEfforts: { low: 'low', medium: 'medium', high: 'high' } },
  ] }]
  const originalProviders = structuredClone(providers)
  models = new MuseModels(ctx, { baseUrl: server.url, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json({ providers }) })
  await models.refresh()
  const request = { provider: 'muse-cloud-yunying', model }
  const defaultBefore = await ctx.llm.prepareCall(request)
  expect(defaultBefore.config).not.toHaveProperty('reasoningEffort')
  const prepared = await ctx.llm.prepareCall({ ...request, reasoningEffort: ReasoningEffortId(effort) })
  expect(prepared.config).toEqual({ ...request, maxTokens: 8192, reasoningEffort: effort })
  expect(prepared.adapterDefaults).toEqual({ maxTokens: true })
  expect((await assemble(ctx, { ...prepared.config, messages: [] })).finish).toEqual({ kind: 'stop' })

  expect(server.requests).toHaveLength(1)
  const wire = server.requests[0]
  expect(wire).toMatchObject({ model, reasoning_effort: effort })
  if (model === 'gpt-6.1-sol') {
    expect(wire).toHaveProperty('max_completion_tokens', 8192)
    expect(wire).not.toHaveProperty('max_tokens')
  } else {
    expect(wire).toHaveProperty('max_tokens', 8192)
    expect(wire).not.toHaveProperty('max_completion_tokens')
    expect(wire).toHaveProperty('extra_body.google.thinking_config.include_thoughts', true)
    expect(wire).not.toHaveProperty('extra_body.google.thinking_config.thinking_level')
    expect(wire).not.toHaveProperty('thinking_level')
  }
  const defaultAfter = await ctx.llm.prepareCall(request)
  expect(defaultAfter.config).not.toHaveProperty('reasoningEffort')
  expect(defaultAfter.config).toEqual(defaultBefore.config)
  expect(providers).toEqual(originalProviders)
})

it.each([
  ['volcengine-ark', 'deepseek-v4-1-flash-260910', 'deepseek'],
  ['volcengine-ark', 'vendor/deepseek-v4.1-flash-261017', 'deepseek'],
  ['alibaba-bailian', 'deepseek-v4.1-flash-1017', 'qwen'],
  ['deepseek-flash-auto', 'deepseek-v4.1-flash', 'deepseek'],
  ['jubian-pro', 'deepseek-v4-pro', 'deepseek'],
  ['volcengine-ark', 'deepseek-v4-1-flash-other', 'default'],
  ['alibaba-bailian', 'deepseek-v4.1-flash-other', 'default'],
] as const)('uses the exact %s %s reasoning dialect without changing neighboring models', async (provider, model, dialect) => {
  const server = await mockServer([{ events: textEvents }])
  await writeMuseSession(sessionFile(), { baseUrl: server.url, username: 'alice', cookie: '__Host-muse=alice-session' })
  models = new MuseModels(ctx, { baseUrl: server.url, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json({ providers: [{ id: provider, name: provider, models: [{
      id: model, name: model, contextWindow: 128000, maxTokens: 8192,
      input: ['text'], reasoningEfforts: { high: 'high' },
    }] }] }) })
  await models.refresh()
  const route = `muse-cloud-${provider}`
  const history = createAssistantMessage({ content: [{ type: 'text', text: 'Earlier answer' }],
    source: { provider: route, model } })
  expect((await assemble(ctx, { provider: route, model, reasoningEffort: ReasoningEffortId('high'), messages: [history] })).finish)
    .toEqual({ kind: 'stop' })
  expect(server.requests).toHaveLength(1)
  const wire = server.requests[0]
  expect(wire).toMatchObject({ model, max_tokens: 8192 })
  if (dialect === 'deepseek') expect(wire).toHaveProperty('thinking.type', 'enabled')
  else if (dialect === 'qwen') expect(wire).toHaveProperty('enable_thinking', true)
  else {
    expect(wire).not.toHaveProperty('thinking')
    expect(wire).not.toHaveProperty('enable_thinking')
  }
  expect(wire).toHaveProperty('messages', expect.arrayContaining([expect.objectContaining({
    role: 'assistant', content: 'Earlier answer', ...(dialect === 'default' ? {} : { reasoning_content: '' }),
  })]))
  expect(server.headers[0]?.authorization).toBe('Bearer alice-session')
  expect(server.paths).toEqual([`/api/desktop-models/${provider}/chat/completions`])
})

it('gives every account route the configured retry policy', async () => {
  await login()
  models = new MuseModels(ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(suppliedCatalog),
    modelRetryPolicy: { mode: 'normal', maxRetries: 8, backoff: { initialDelayMs: 2000, maxDelayMs: 60000 } } })
  await models.refresh()
  const expected = { mode: 'normal', maxRetries: 8,
    retryableCodes: ['EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'],
    initialDelayMs: 2000, maxDelayMs: 60000, jitterRatio: 0.1 }
  for (const [provider, model] of [['muse-cloud-aa', 'gemini-3.8-flash'], ['muse-cloud-deepseek-official', 'deepseek-flash']] as const) {
    expect(ctx.llm.providerRetryPolicy(provider)).toEqual(expected)
    expect((await ctx.llm.prepareCall({ provider, model })).retryPolicy).toEqual(expected)
  }
  expect(ctx.llm.providerRetryPolicy('personal')).toMatchObject({ mode: 'normal', maxRetries: 5 })
})

it('keeps the adapter default retry policy when none is configured', async () => {
  await login()
  models = new MuseModels(ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000, fetcher: async () => Response.json(catalog) })
  await models.refresh()
  expect(ctx.llm.providerRetryPolicy('muse-cloud-studio'))
    .toMatchObject({ mode: 'normal', maxRetries: 5, initialDelayMs: 500, maxDelayMs: 10000 })
})

it('tries a compatible account route once per turn, preferring the same model and family', async () => {
  const fixture = await oldSessionFixture(true)
  await login()
  const effort = ReasoningEffortId('high')
  const model = { id: 'deepseek-flash', name: 'DeepSeek Flash', contextWindow: 128000, maxTokens: 8192,
    input: ['text', 'image'], reasoningEfforts: { low: 'low', high: 'high' } }
  const providers = [
    { id: 'primary', name: 'Primary', models: [model] },
    { id: 'general', name: 'General', models: [{ ...model, id: 'qwen-flash' }] },
    { id: 'family', name: 'Family', models: [{ ...model, id: 'deepseek-v4' }] },
    { id: 'backup', name: 'Backup', models: [model] },
    { id: 'smaller-context', name: 'Small context', models: [{ ...model, contextWindow: 12000 }] },
    { id: 'small-output', name: 'Small output', models: [{ ...model, maxTokens: 2048 }] },
    { id: 'unsupported-effort', name: 'Low effort', models: [{ ...model, reasoningEfforts: { low: 'low' } }] },
    { id: 'hidden', name: 'Hidden', models: [model] },
    { id: 'unavailable', name: 'Unavailable', models: [{ ...model, unavailable: { reason: 'model_disabled' } }] },
  ]
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json({ providers }), hiddenProviderIds: ['hidden'] })
  await models.refresh()
  const primary = { provider: 'muse-cloud-primary', model: model.id, reasoningEffort: effort }
  const agent = await fixture.driver.create(SessionId('account-failover'), primary, { cwd: root })
  const signal = new AbortController().signal
  const select = (selection: typeof primary) => {
    agent.model.select(selection)
    agent.session.append('request/header', { reason: 'change', header: { config: { ...selection, maxTokens: 4096 } } })
  }
  const action = (provider: string, turn = 1, code = 'SERVER', requestSignal = signal) =>
    agentEvents(fixture.ctx, agent).waterfall('agent/request-error', {
      provider, turn, step: 1, failure: { code, message: 'Fixture provider did not answer' }, retryPolicy: undefined, signal: requestSignal,
    }, () => Promise.resolve(undefined))
  select(primary)
  await expect(action(primary.provider, 1, 'INVALID_REQUEST')).resolves.toBeUndefined()
  await expect(action(primary.provider, 1, 'SERVER', AbortSignal.abort())).resolves.toBeUndefined()

  const backup = { ...primary, provider: 'muse-cloud-backup' }
  const family = { ...primary, provider: 'muse-cloud-family', model: 'deepseek-v4' }
  const general = { ...primary, provider: 'muse-cloud-general', model: 'qwen-flash' }
  await expect(action(primary.provider)).resolves.toEqual({ kind: 'switch', selection: backup })
  select(backup)
  await expect(action(backup.provider)).resolves.toEqual({ kind: 'switch', selection: family })
  select(family)
  await expect(action(family.provider)).resolves.toEqual({ kind: 'switch', selection: general })
  select(general)
  await expect(action(general.provider)).rejects.toMatchObject({ code: 'MUSE_PROVIDERS_EXHAUSTED' })

  select(primary)
  await expect(action(primary.provider, 2)).resolves.toEqual({ kind: 'switch', selection: backup })
  await login('bob')
  await expect(action(primary.provider, 3)).resolves.toBeUndefined()
})

it('keeps the route retry policy and ignores failures for a request header that is no longer selected', async () => {
  const fixture = await oldSessionFixture(true)
  await login()
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000,
    fetcher: async () => Response.json(suppliedCatalog) })
  await models.refresh()
  const selection = { provider: 'muse-cloud-deepseek-official', model: 'deepseek-flash' }
  const agent = await fixture.driver.create(SessionId('account-retry'), selection, { cwd: root })
  const events = agentEvents(fixture.ctx, agent)
  const failure = { provider: selection.provider, turn: 1, step: 1, failure: { code: 'RATE_LIMIT', message: 'Fixture rate limit' },
    retryPolicy: undefined, signal: new AbortController().signal }
  const retry = { kind: 'retry' as const }
  await expect(events.waterfall('agent/request-error', failure, () => Promise.resolve(retry))).resolves.toBe(retry)
  await expect(events.waterfall('agent/request-error', failure, () => Promise.resolve(undefined))).resolves.toBeUndefined()
  await expect(events.waterfall('agent/request-error', { ...failure, provider: 'deepseek-official' },
    () => Promise.resolve(undefined))).resolves.toBeUndefined()
  agent.session.append('request/header', { reason: 'initial', header: { config: selection } })
  await expect(events.waterfall('agent/request-error', failure, () => Promise.resolve(undefined))).resolves.toBeUndefined()
})

it.each([false, true])('explains a direct request without a usable credential before the catalog loads when signed in is %s', async (signedIn) => {
  const fixture = await directProviderFixture(false)
  if (signedIn) await login()
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 1000 })
  const answer = await assemble(fixture.ctx, { provider: 'deepseek-official', model: 'deepseek-flash', messages: [] })
  if (answer.finish.kind !== 'error') throw new Error('Expected the direct model request to be refused')
  expect(answer.finish.failure.code).toBe('MISSING_CREDENTIAL')
  expect(answer.finish.failure.message).toContain(signedIn ? 'model list is not available yet' : 'Sign in to Muse first')
})

it('repairs an Agent on its first start while the account catalog refresh is still resolving', async () => {
  const fixture = await oldSessionFixture(false)
  await login()
  const fetching = Promise.withResolvers<undefined>()
  const response = Promise.withResolvers<Response>()
  models = new MuseModels(fixture.ctx, { baseUrl, sessionFile: sessionFile(), requestTimeoutMs: 10_000, fetcher: async () => {
    fetching.resolve(undefined)
    return await response.promise
  } })
  const refresh = models.refresh()
  await fetching.promise
  const started = Promise.withResolvers<undefined>()
  const off = fixture.ctx.on('agent/created', ({ agent }) => {
    if (agent.id === 'catalog-startup') started.resolve(undefined)
  }, { prepend: true })
  const creation = fixture.driver.create(SessionId('catalog-startup'), { provider: 'deepseek-official', model: 'deepseek-flash' }, { cwd: root })
  try {
    await started.promise
    response.resolve(Response.json(suppliedCatalog))
    await refresh
    expect((await creation).model.current()).toEqual({ provider: 'muse-cloud-deepseek-official', model: 'deepseek-flash' })
  } finally {
    response.resolve(Response.json(suppliedCatalog))
    off()
    await Promise.allSettled([creation, refresh])
  }
})
