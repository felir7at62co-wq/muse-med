import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local'
import LlmRuntime, { createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import { HostConnectionService, type ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import { BrowserAuth } from '../../../client/connection/src/browser-auth.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { MuseDesktopBridge, type MuseDesktopTunnelOptions } from '../src/desktop-bridge.ts'
import { MuseDesktopRemote } from '../src/desktop-remote.ts'
import { MuseAccountService } from '../src/service.ts'
import { apply, Config, inject as accountInject } from '../src/index.ts'
import { readMuseSession, writeMuseSession } from '../src/session.ts'
import { afterEach, expect, it, vi } from 'vitest'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import FsLocal from '@deepseek-ai/dsh-fs-local'
import SubprocessLocal from '@deepseek-ai/dsh-subprocess-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import { defineContentToolFixture, executeModelToolFixture, executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import { SandboxProvider } from '@deepseek-ai/dsh-sandbox'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'

import SandboxLocal from '@deepseek-ai/dsh-sandbox-local'
import { oldSessionFixture } from './model-routing-fixture.ts'

const homes: string[] = [], contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })))
  vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers()
})
const catalog = { providers: [{ id: 'studio', name: 'Studio', models: [{ id: 'writer', name: 'Writer',
  contextWindow: 128000, maxTokens: 8192, input: ['text'], reasoningEfforts: false }] }] }
const baseUrl = 'https://muse.example'
async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'muse-plugin-')); homes.push(home)
  const ctx = new Context(); contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  return { ctx, home, sessionFile: join(home, 'session.json') }
}
async function host(ctx: Context, parts: 'bridge' | 'connection' | 'complete' = 'complete', listen = '127.0.0.1') {
  const tunnels: MuseDesktopTunnelOptions[] = [], stops: MuseDesktopTunnelOptions[] = []
  class Bridge extends MuseDesktopBridge {
    createTunnel(options: MuseDesktopTunnelOptions) {
      tunnels.push(options)
      return { start: async () => {}, stop: async () => { stops.push(options) } }
    }
  }
  await ctx.plugin(Bridge)
  if (parts !== 'bridge') {
    await ctx.plugin(MemoryCredentials)
    const auth = await BrowserAuth.create(ctx.root, ctx.credentials, 1)
    await ctx.plugin({ apply: (scope: Context) => { new HostConnectionService(scope, ['127.0.0.1'], auth) } })
  }
  if (parts === 'complete') {
    await ctx.plugin(WebServer, { host: listen, port: 0, compression: 'none' })
    ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/', handler: async (request, response) => {
      if (ctx.connection.authorizeIndex(request, response)) response.end('Host')
    } }))
  }
  return { tunnels, stops }
}

function account(ctx: Context): MuseAccountService {
  const service: unknown = ctx.get('museAccount')
  if (!(service instanceof MuseAccountService)) throw new Error('Account service was not mounted')
  return service
}

it('defaults account provider filters to empty lists and rejects malformed IDs before activation', () => {
  expect(Config({ baseUrl })).toMatchObject({ excludedProviderIds: [], hiddenProviderIds: [], excludedModels: [], visibleModels: [] })
  expect(Config({
    baseUrl,
    excludedProviderIds: ['aa', 'deepseek-official'],
    hiddenProviderIds: ['yunying'],
  })).toMatchObject({
    excludedProviderIds: ['aa', 'deepseek-official'],
    hiddenProviderIds: ['yunying'],
  })
  for (const field of ['excludedProviderIds', 'hiddenProviderIds'] as const) {
    for (const value of ['aa', [1], [''], ['../aa'], ['AA']]) {
      expect(() => { Reflect.apply(Config, undefined, [{ baseUrl, [field]: value }]) }).toThrow()
    }
  }
  expect(Config({ baseUrl, excludedModels: [{ providerId: 'yunying', modelId: 'glm-5.3-flash' }] }))
    .toMatchObject({ excludedModels: [{ providerId: 'yunying', modelId: 'glm-5.3-flash' }] })
  for (const excludedModels of [[{ providerId: 'Yunying', modelId: 'glm-5.3-flash' }],
    [{ providerId: 'yunying', modelId: '' }], [{ providerId: 'yunying' }]]) {
    expect(() => { Reflect.apply(Config, undefined, [{ baseUrl, excludedModels }]) }).toThrow()
  }
  expect(Config({ baseUrl, visibleModels: [{ providerId: 'yunying', modelId: 'gemini-3.1-pro' }] }))
    .toMatchObject({ visibleModels: [{ providerId: 'yunying', modelId: 'gemini-3.1-pro' }] })
  for (const visibleModels of [[{ providerId: 'Yunying', modelId: 'gemini-3.1-pro' }],
    [{ providerId: 'yunying', modelId: '' }], [{ providerId: 'yunying' }]]) {
    expect(() => { Reflect.apply(Config, undefined, [{ baseUrl, visibleModels }]) }).toThrow()
  }
})

it('rejects invalid model image budgets before activation', () => {
  expect(Config({ baseUrl }).modelRequestImageMaxBytes).toBeUndefined()
  expect(Config({ baseUrl, modelRequestImageMaxBytes: 1048576 }).modelRequestImageMaxBytes).toBe(1048576)
  for (const modelRequestImageMaxBytes of [0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1, '1024']) {
    expect(() => { Reflect.apply(Config, undefined, [{ baseUrl, modelRequestImageMaxBytes }]) }).toThrow()
  }
})

it('validates the optional model stream idle timeout', () => {
  expect(Config({ baseUrl }).modelStreamIdleTimeoutMs).toBeUndefined()
  expect(Config({ baseUrl, modelStreamIdleTimeoutMs: 120_000 }).modelStreamIdleTimeoutMs).toBe(120_000)
  for (const modelStreamIdleTimeoutMs of [999, 1000.5, 2_147_483_648, '120000']) {
    expect(() => { Reflect.apply(Config, undefined, [{ baseUrl, modelStreamIdleTimeoutMs }]) }).toThrow()
  }
})

it('applies the configured idle timeout to an account model stream', async () => {
  const { ctx, home, sessionFile } = await fixture()
  await writeMuseSession(sessionFile, { baseUrl, username: 'alice', cookie: '__Host-muse=account-private' })
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname
    if (path === '/api/desktop-models/providers') return Response.json(catalog)
    expect(path).toBe('/api/desktop-models/studio/chat/completions')
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
    if (!signal) throw new Error('The upstream request has no abort signal')
    signal.throwIfAborted()
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener('abort', () => { reject(new Error('Mock provider request was aborted')) }, { once: true })
    })
  }))
  await apply(ctx, Config({ baseUrl, accountHome: home, modelStreamIdleTimeoutMs: 1_000 }))
  await account(ctx).status({})
  const call = await ctx.llm.prepareCall({ provider: 'muse-cloud-studio', model: 'writer' })
  const signal = AbortSignal.timeout(4_000)
  const output = call.stream({ ...call.config, signal, messages: [
    createUserMessage({ content: [{ type: 'text', text: 'Continue the draft.' }], source: { kind: 'user' } }),
  ] })
  const chunks = []
  for await (const chunk of output) chunks.push(chunk)
  expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: 'TIMEOUT' } } })
  expect(signal.aborted).toBe(false)
})

it('rejects invalid model retry policies before activation', async () => {
  expect(Config({ baseUrl }).modelRetryPolicy).toBeUndefined()
  for (const modelRetryPolicy of [{ mode: 'sometimes' }, { mode: 'normal', maxRetries: -1 }, { mode: 'normal', maxRetries: 1.5 },
    { mode: 'normal', retryableCodes: [] }, { mode: 'normal', backoff: { jitterRatio: 2 } }]) {
    expect(() => { Reflect.apply(Config, undefined, [{ baseUrl, modelRetryPolicy }]) }).toThrow()
  }
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(catalog))
  vi.stubGlobal('fetch', fetcher)
  for (const [modelRetryPolicy, message] of [
    [{ mode: 'normal', backoff: { initialDelayMs: 70000, maxDelayMs: 60000 } },
      'muse-account: modelRetryPolicy.backoff.initialDelayMs must be less than or equal to maxDelayMs'],
    [{ mode: 'normal', maxRetry: 8 }, 'muse-account: modelRetryPolicy: unknown key "maxRetry"'],
    // Assertions skip excess-property checks, so these invalid policies reach the runtime validator.
  ] as Array<[NonNullable<Config['modelRetryPolicy']>, string]>) {
    const { ctx, home, sessionFile } = await fixture()
    await writeMuseSession(sessionFile, { baseUrl, username: 'alice', cookie: '__Host-muse=account-private' })
    const config = Config({ baseUrl, accountHome: home, modelRetryPolicy })
    await expect(apply(ctx, config)).rejects.toThrow(message)
    expect(ctx.llm.listProviders().some(provider => provider.id.startsWith('muse-cloud-'))).toBe(false)
  }
  expect(fetcher).not.toHaveBeenCalled()
})

it('applies the configured retry policy to account model routes', async () => {
  const { ctx, home, sessionFile } = await fixture()
  await writeMuseSession(sessionFile, { baseUrl, username: 'alice', cookie: '__Host-muse=account-private' })
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json(catalog)))
  await apply(ctx, Config({ baseUrl, accountHome: home,
    modelRetryPolicy: { mode: 'normal', maxRetries: 8, backoff: { initialDelayMs: 2000, maxDelayMs: 60000 } } }))
  await account(ctx).status({})
  expect(ctx.llm.providerRetryPolicy('muse-cloud-studio'))
    .toMatchObject({ mode: 'normal', maxRetries: 8, initialDelayMs: 2000, maxDelayMs: 60000, jitterRatio: 0.1 })
})

it('keeps failure traces off by default and, when configured, masks the stored sign-in token in written traces', async () => {
  expect(Config({ baseUrl }).failureTrace).toBe(false)
  expect(Config({ baseUrl, failureTrace: {} }).failureTrace)
    .toEqual({ calls: 20, summaryCalls: 5, argumentChars: 160, maxFiles: 20, maxAgeDays: 14, exitSampleMs: 5000 })
  for (const failureTrace of [{ calls: 0 }, { maxFiles: 0 }, { maxAgeDays: 0 }, { maxAgeDays: 1.5 }]) {
    expect(() => Config({ baseUrl, failureTrace })).toThrow()
  }
  const { ctx, home, sessionFile } = await fixture()
  const token = 'Tk9_Tk9_Tk9_Tk9_x'
  await writeMuseSession(sessionFile, { baseUrl, username: 'alice', cookie: `__Host-muse=${token}` })
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json(catalog)))
  await ctx.plugin(SessionProjectionRegistry)
  const root = join(home, 'sessions')
  ctx.provide('sessionPersistence', {
    stat: async (id: SessionId) => ({ location: { kind: 'jsonl', path: join(root, String(id), 'session.v4.jsonl') } }),
  } as never)
  await apply(ctx, Config({ baseUrl, accountHome: home, failureTrace: { exitSampleMs: 50 } }))
  const session = ctx.sessions.create(SessionId('traced'), { meta: { cwd: home } })
  session.append('tool/call', { turn: 1, step: 1, callId: ToolCallId('read-1'), name: 'read', arguments: JSON.stringify({ path: `cat ${token}` }) })
  const agent = { id: session.id, session, status: 'idle', ctx } as Partial<Agent> as Agent
  ctx.emit('agent/error', { agent, turn: 1, step: 2, error: new Error('upstream 400') })
  await vi.waitFor(async () => {
    const folder = join(root, 'traced', 'failure-traces')
    const [name] = await readdir(folder)
    const trace = JSON.parse(await readFile(join(folder, name!), 'utf8')) as { calls: { arguments: string }[] }
    expect(trace.calls.map(call => call.arguments)).toEqual(['path=cat [redacted secret]'])
  })
  // The running call is also in the exit trace's running file of the account home, masked the same way.
  const running = join(home, 'exit-traces', `running-p${process.pid}.json`)
  await vi.waitFor(async () => {
    expect(JSON.parse(await readFile(running, 'utf8'))).toMatchObject({ pid: process.pid,
      running: [{ sessionId: 'traced', callId: 'read-1', name: 'read', arguments: 'path=cat [redacted secret]' }] })
  })
  // Without the sign-in mask the trace keeps the pattern redaction and the client line.
  const unmasked = await fixture()
  await unmasked.ctx.plugin(SessionProjectionRegistry)
  await apply(unmasked.ctx, Config({ baseUrl, accountHome: unmasked.home, maskSignInToken: false, failureTrace: {} }))
  const quiet = unmasked.ctx.sessions.create(SessionId('traced-unmasked'), { meta: { cwd: unmasked.home } })
  const quietAgent = { id: quiet.id, session: quiet, status: 'idle', ctx: unmasked.ctx } as Partial<Agent> as Agent
  expect(unmasked.ctx.waterfall('api-session/error-message', { agent: quietAgent, turn: 1, step: 1, error: 1 }, () => 'Bad request'))
    .toBe('Bad request\nLast tool calls: none')
})

it('keeps company media opt-in and validates its destination and resource limits', async () => {
  expect(Config({ baseUrl })).toMatchObject({ mediaTools: false, mediaDirectory: 'source/media/company' })
  for (const mediaDirectory of ['../outside', '/absolute', 'source//media', 'source/../media', 'source\\media']) {
    expect(() => Config({ baseUrl, mediaDirectory })).toThrow()
  }
  for (const mediaMaxFileBytes of [0, -1, 1.5, Infinity]) expect(() => Config({ baseUrl, mediaMaxFileBytes })).toThrow()
  const { ctx, home } = await fixture()
  await expect(apply(ctx, Config({ baseUrl, accountHome: home, mediaTools: true })))
    .rejects.toThrow('mediaTools requires fs, subprocess and sandboxPolicy providers')
})

it('validates the generation save folder and mounts generation tools only with their local providers', async () => {
  expect(Config({ baseUrl })).toMatchObject({ generationTools: false, generationDirectory: 'source/media/generated',
    generationMaxDownloadBytes: 2_147_483_648, generationDownloadTimeoutMs: 1_800_000 })
  for (const generationDirectory of ['../outside', '/absolute', 'source//media', 'source/../media', 'source\\media']) {
    expect(() => Config({ baseUrl, generationDirectory })).toThrow()
  }
  for (const generationMaxDownloadBytes of [0, -1, 1.5, Infinity]) expect(() => Config({ baseUrl, generationMaxDownloadBytes })).toThrow()
  const missing = await fixture()
  await expect(apply(missing.ctx, Config({ baseUrl, accountHome: missing.home, generationTools: true })))
    .rejects.toThrow('generationTools requires subprocess and sandboxPolicy providers')
  const { ctx, home } = await fixture()
  await ctx.plugin(SystemPrompt); await ctx.plugin(ToolRuntime)
  await ctx.plugin(SubprocessLocal); await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SandboxPolicy, { mode: 'danger-full-access' })
  await apply(ctx, Config({ baseUrl, accountHome: home, generationTools: true, generationDirectory: 'media/made' }))
  const job = ctx.tools.schemas().find(tool => tool.name === 'generation_job')
  expect(JSON.stringify(job)).toContain('dir defaults to media/made')
})

it('registers the video tools and runs video batches only when video generation is turned on', async () => {
  expect(Config({ baseUrl })).toMatchObject({ videoGeneration: false })
  const generationNames = (ctx: Context) => ctx.tools.schemas().map(tool => tool.name)
    .filter(name => ['image_generate', 'video_upscale', 'subtitle_erase', 'generation_job', 'video_settings', 'video_generate', 'video_batch'].includes(name))
  for (const videoGeneration of [false, true]) {
    const { ctx, home } = await fixture()
    await ctx.plugin(SystemPrompt); await ctx.plugin(ToolRuntime)
    await ctx.plugin(SubprocessLocal); await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SandboxPolicy, { mode: 'danger-full-access' })
    await apply(ctx, Config({ baseUrl, accountHome: home, generationTools: true, videoGeneration }))
    expect(generationNames(ctx).sort()).toEqual(videoGeneration
      ? ['generation_job', 'image_generate', 'subtitle_erase', 'video_batch', 'video_generate', 'video_settings', 'video_upscale']
      : ['generation_job', 'image_generate', 'subtitle_erase', 'video_upscale'])
  }
})

it('registers portraits from the native asset manifest only with video generation and leaves old routes closed', async () => {
  for (const videoGeneration of [false, true]) {
    const home = await mkdtemp(join(tmpdir(), 'muse-manifest-')); homes.push(home)
    const ctx = new Context(); contexts.push(ctx)
    const sessionFile = join(home, 'session.json')
    await writeMuseSession(sessionFile, { baseUrl, username: 'alice', cookie: '__Host-muse=Tk9_Tk9_Tk9_Tk9_x' })
    const project = join(home, 'work', 'drama')
    await mkdir(join(project, 'assets'), { recursive: true })
    await writeFile(join(project, 'assets', 'asset-card.json'), JSON.stringify({ version: 1, items: [{ id: 'a1', category: 'character',
      name: '陈山', prompt: '陈山', picked: 1, versions: [{ n: 1, state: 'done', at: '2026-12-01T00:00:00.000Z', quote_fen: 60,
        file: 'assets/角色/陈山-v1.png', ref: 'ref-1' }] }] }))
    const portraits: string[] = []
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input)
      if (!url.includes('/api/muse/gen/portraits')) return Response.json(catalog)
      portraits.push(init?.body as string)
      return Response.json({ char_id: 'c_1', status: 'pending', checked_at: null })
    }))
    const routes = new Map<string, ConnectionFetchRoute>()
    ctx.provide('connection', { fetch: { register: (route: ConnectionFetchRoute) => { routes.set(route.path, route); return async () => { routes.delete(route.path) } } } } as never)
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(FsLocal, { cwd: join(home, 'work') })
    await ctx.plugin(SubprocessLocal)
    await ctx.plugin(SandboxPolicy, { mode: 'danger-full-access' })
    const driver = await mountAgentLoopTestHarness(ctx)
    const agent = await driver.create(SessionId('manifest-reader'), {}, { cwd: join(home, 'work') })
    await apply(ctx, Config({ baseUrl, accountHome: home, generationTools: true, videoGeneration }))
    await vi.waitFor(() => { expect(ctx.tools.schemas().some(tool => tool.name === 'muse_asset_manifest')).toBe(true) })
    const read = await executeToolFixture(ctx, { name: 'muse_asset_manifest', arguments: { project: 'drama' }, agent,
      callId: ToolCallId('manifest-read'), signal: new AbortController().signal })
    expect(read).toMatchObject({ value: { manifest_file: join('assets', 'asset-card.json'), items: [{ id: 'a1' }] } })
    expect(ctx.tools.schemas().some(tool => tool.name === 'muse_asset_card')).toBe(false)
    for (const suffix of ['card', 'image', 'pick']) expect(routes.has('/api/muse-asset/' + suffix)).toBe(false)
    if (videoGeneration) await vi.waitFor(() => { expect(portraits).toEqual([JSON.stringify({ ref: 'ref-1' })]) })
    else expect(portraits).toEqual([])
  }
})

it('keeps the account service when another plugin already owns a generation tool name', async () => {
  const { ctx, home } = await fixture()
  await ctx.plugin(SystemPrompt); await ctx.plugin(ToolRuntime)
  await ctx.plugin(SubprocessLocal); await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SandboxPolicy, { mode: 'danger-full-access' })
  ctx.tools.register({ name: 'image_generate', description: 'Another plugin image tool', parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'null' }, render: () => [] }, async execute() { return null } })
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json(catalog)))
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
  await apply(ctx, Config({ baseUrl, accountHome: home, generationTools: true }))
  expect(await account(ctx).status({})).toEqual({ state: 'signed-out' })
  expect(warn).toHaveBeenCalledWith('Muse generation tools are unavailable in this Host; account sign-in and models are unaffected.', expect.any(Error))
  const names = ctx.tools.schemas().map(tool => tool.name)
  expect(names.filter(name => name === 'image_generate')).toHaveLength(1)
  expect(names).not.toContain('generation_job')
})

it('removes media tools and settles an active helper before its subprocess provider unloads', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-media-lifetime-')); homes.push(home)
  const ctx = new Context(); contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(FsLocal, { cwd: home })
  const processes = ctx.plugin(SubprocessLocal)
  await processes.await()
  await ctx.plugin(SandboxPolicy, { mode: 'danger-full-access' })
  const driver = await mountAgentLoopTestHarness(ctx)
  const agent = await driver.create(SessionId('media-unload-owner'), {}, { cwd: home })
  await writeMuseSession(join(home, 'session.json'), { baseUrl, username: 'alice', cookie: '__Host-muse=media-unload-only' })
  const jobId = '80000000-0000-4000-8000-000000000001'
  const receipt = { state: 'cloud_saved', job_id: jobId, files: [{ name: 'video.mp4', kind: 'video', bytes: 512, sha256: 'a'.repeat(64) }],
    file_coverage: { reported: 1, accepted: 1, rejected: 0, complete: true, truncated: false } }
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input) => {
    const path = (input instanceof Request ? new URL(input.url) : new URL(input)).pathname
    if (path === '/api/desktop-models/providers') return Response.json(catalog)
    if (path === `/api/media/jobs/${jobId}`) return Response.json(receipt)
    if (path.endsWith('/files/video.mp4')) return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(Buffer.from('partial bytes'))
    } }))
    throw Error('Unexpected media fixture route')
  }))
  await apply(ctx, Config({ baseUrl, accountHome: home, mediaTools: true, mediaNodePath: process.execPath }))
  const spawned = Promise.withResolvers<undefined>(), exited: Promise<boolean>[] = []
  const original = ctx.subprocess.spawn.bind(ctx.subprocess)
  vi.spyOn(ctx.subprocess, 'spawn').mockImplementation((spec) => {
    const child = original(spec)
    if (spec.stdio.control === 'pipe') { spawned.resolve(undefined); exited.push(child.waitForExit()) }
    return child
  })
  const pending = executeToolFixture(ctx, { agent, name: 'muse_media_import', callId: ToolCallId('media-unload-import'),
    arguments: { jobId, fileName: 'video.mp4' }, signal: new AbortController().signal })
  await Promise.race([spawned.promise, pending.then((result) => { throw Error(`Import settled before helper: ${JSON.stringify(result)}`) })])
  await processes.dispose()
  expect(JSON.stringify(await pending)).toContain('cancelled')
  expect(await Promise.all(exited)).toEqual([true])
  expect(ctx.tools.schemas().some(tool => tool.name.startsWith('muse_media_'))).toBe(false)
})

it('bounds activity reporting frequency and lifetime independently of account model requests', () => {
  expect(Config({ baseUrl })).toMatchObject({ activityReportIntervalMs: 30_000, activityRequestTimeoutMs: 5_000 })
  for (const [field, maximum] of [['activityReportIntervalMs', 3_600_000], ['activityRequestTimeoutMs', 30_000]] as const) {
    for (const value of [0, -1, 1.5, '1000', maximum + 1]) {
      expect(() => { Reflect.apply(Config, undefined, [{ baseUrl, [field]: value }]) }).toThrow()
    }
  }
})

it('forwards account provider exclusions without removing other account groups', async () => {
  const { ctx, home, sessionFile } = await fixture()
  const entry = catalog.providers[0]!.models[0]!
  await writeMuseSession(sessionFile, { baseUrl, username: 'alice', cookie: '__Host-muse=account-private' })
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ providers: [
    { id: 'aa', name: 'Gemini', models: [{ ...entry, id: 'gemini-3.8-flash' }] },
    { id: 'yunying', name: '云映', models: [{ ...entry, id: 'gemini-3.1-pro' }] },
    catalog.providers[0],
  ] })))
  await apply(ctx, Config({ baseUrl, accountHome: home, excludedProviderIds: ['aa'] }))
  await account(ctx).status({})
  expect(ctx.llm.listProviders().map(provider => provider.id)).toEqual(['muse-cloud-yunying', 'muse-cloud-studio'])
  expect((await ctx.llm.listModels('muse-cloud-yunying')).map(model => model.id)).toEqual(['gemini-3.1-pro'])
})

it('requests durable offloading when account model images exceed the configured byte budget', async () => {
  const { ctx, home, sessionFile } = await fixture()
  await ctx.plugin(LocalAttachmentStore, { dshHome: home })
  const ref = await ctx.attachments.saveImage({
    mediaType: 'image/png',
    data: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
  })
  await writeMuseSession(sessionFile, { baseUrl, username: 'alice', cookie: '__Host-muse=account-private' })
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ providers: [{ ...catalog.providers[0],
    models: [{ ...catalog.providers[0]!.models[0]!, input: ['text', 'image'] }],
  }] }))
  vi.stubGlobal('fetch', fetcher)
  await apply(ctx, Config({ baseUrl, accountHome: home, modelRequestImageMaxBytes: 1 }))
  await account(ctx).status({})
  const call = await ctx.llm.prepareCall({ provider: 'muse-cloud-studio', model: 'writer' })
  const chunks = []
  for await (const chunk of call.stream({ ...call.config, messages: [
    createUserMessage({ content: [{ type: 'image', attachment: ref }], source: { kind: 'user' } }),
  ] })) chunks.push(chunk)
  expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error',
    failure: { code: 'IMAGE_OFFLOAD_REQUIRED', offloadImages: 1 } } })
  expect(fetcher.mock.calls.every(([input]) => new URL(input instanceof Request ? input.url : input).pathname === '/api/desktop-models/providers')).toBe(true)
  expect((await ctx.attachments.readImage(ref)).data.byteLength).toBeGreaterThan(0)
})

it('rejects a relative product account home before mounting account services', async () => {
  const { ctx } = await fixture()
  await expect(apply(ctx, Config({ baseUrl, accountHome: 'relative/account' }))).rejects.toThrow('accountHome must be absolute')
})

it('mounts the account service using the configured product home without an MCP child', async () => {
  const { ctx, home } = await fixture()
  vi.stubEnv('MUSE_HOME', home)
  await apply(ctx, Config({ baseUrl }))
  expect(await account(ctx).status({})).toEqual({ state: 'signed-out' })
  await expect(account(ctx).feedback({ sessionId: SessionId('missing'), target: { kind: 'session' }, includeDiagnostics: false }))
    .rejects.toMatchObject({ code: 'muse-feedback/sign-in-required' })
})

it('keeps the 剧变 credential local without console sync even when signed in with other connectors enabled', async () => {
  const { ctx, home, sessionFile } = await fixture()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(MemoryCredentials)
  await writeMuseSession(sessionFile, { baseUrl, username: 'alice', cookie: '__Host-muse=local-only' })
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(catalog))
  vi.stubGlobal('fetch', fetcher)
  await apply(ctx, Config({ baseUrl, accountHome: home, connectors: true, generationTools: false, videoGeneration: false }))
  expect(await account(ctx).status({})).toMatchObject({ state: 'signed-in', username: 'alice' })
  expect(ctx.tools.get('drama_spend_query')).toBeDefined()
  expect(ctx.tools.get('muse_connector_token')).toBeUndefined()

  const ref = credentialRef('JUBIANAI_ADMIN_TOKEN')
  await ctx.credentials.set(ref, 'local-jubian-fixture')
  expect(await ctx.credentials.resolve(ref)).toMatchObject({ value: 'local-jubian-fixture' })
  ctx.tools.register(defineTool({ name: 'jubian_asset', description: 'Simulate a direct project write.', parameters: {},
    output: { schema: { type: 'json' }, render: () => [{ type: 'text', text: 'ok' }] }, async execute() { return 'ok' } }))
  const result = await executeToolFixture(ctx, { name: 'jubian_asset', callId: ToolCallId('local-register'), signal: new AbortController().signal,
    arguments: { method: 'register', script_id: 7 } })
  expect(result.isError).toBe(false)
  await expect(account(ctx).jubianConsoleSave()).rejects.toMatchObject({ code: 'muse-connector/unavailable' })
  const destinations = new Set(fetcher.mock.calls.map(([input]) => new URL(input instanceof Request ? input.url : input).href))
  expect(destinations).toEqual(new Set([`${baseUrl}/api/desktop-models/providers`]))
})

it('copies the 剧变 token for the console beside the connectors, waits for a sign-in, and refreshes after writes', async () => {
  const { ctx, home } = await fixture()
  await expect(apply(ctx, Config({ baseUrl, accountHome: home, jubianConsoleTokenRef: 'JUBIANAI_ADMIN_TOKEN' })))
    .rejects.toThrow('jubianConsoleTokenRef requires connectors')
  expect(() => Config({ baseUrl, connectors: true, jubianConsoleTokenRef: 'not a reference' })).toThrow()
  expect(Config({ baseUrl }).jubianConsoleRefreshMs).toBe(30_000)
  await ctx.plugin(SystemPrompt); await ctx.plugin(ToolRuntime); await ctx.plugin(MemoryCredentials)
  await apply(ctx, Config({ baseUrl, accountHome: home, connectors: true, jubianConsoleTokenRef: 'JUBIANAI_ADMIN_TOKEN' }))
  expect(await account(ctx).jubianConsoleSave()).toEqual({ state: 'idle' })
  await ctx.credentials.set(credentialRef('JUBIANAI_ADMIN_TOKEN'), 'jubian-token-1')
  expect(await account(ctx).jubianConsoleSave()).toEqual({ state: 'signed-out' })

  await writeMuseSession(join(home, 'session.json'), { baseUrl, username: 'alice', cookie: '__Host-muse=jubian-refresh' })
  const fetcher = vi.fn<typeof fetch>(async input =>
    (input instanceof Request ? new URL(input.url) : new URL(input)).pathname === '/api/desktop-models/providers'
      ? Response.json(catalog) : Response.json({ started: true }))
  vi.stubGlobal('fetch', fetcher)
  ctx.tools.register(defineTool({ name: 'jubian_asset', description: 'Stands in for jubian_asset.', parameters: {},
    output: { schema: { type: 'json' }, render: () => [{ type: 'text', text: 'ok' }] }, async execute() { return 'ok' } }))
  await executeToolFixture(ctx, { name: 'jubian_asset', callId: ToolCallId('jubian-register'), signal: new AbortController().signal,
    arguments: { method: 'register', script_id: 7 } })
  await vi.waitFor(() => {
    expect(fetcher.mock.calls.map(([input, init]) => [(input instanceof Request ? new URL(input.url) : new URL(input)).href, init?.body]))
      .toContainEqual([`${baseUrl}/api/muse/connectors/jubian/refresh`, JSON.stringify({ project: 7 })])
  })
})

it('stores a connector token sent in a conversation only when configured, and replays its masking wherever the plugin loads', async () => {
  const { ctx, home } = await fixture()
  await expect(apply(ctx, Config({ baseUrl, accountHome: home, connectorTokenSave: 'own-session' })))
    .rejects.toThrow('connectorTokenSave requires connectors')
  expect(() => Config({ baseUrl, connectors: true, connectorTokenSave: 'relay' as never })).toThrow()
  expect(Config({ baseUrl }).connectorTokenSave).toBeUndefined()
  await ctx.plugin(SystemPrompt); await ctx.plugin(ToolRuntime); await ctx.plugin(MemoryCredentials)
  await ctx.plugin(SessionProjectionRegistry)
  const fiber = ctx.plugin({ inject: accountInject.filter(key => key !== 'agentDefaultModel'), apply: (scope: Context) =>
    apply(scope, Config({ baseUrl, accountHome: home, connectors: true, jubianConsoleTokenRef: 'JUBIANAI_ADMIN_TOKEN', connectorTokenSave: 'own-session' })) })
  await fiber.await()
  expect(ctx.tools.get('muse_connector_token')?.deferLoading).toBe(true)
  expect(ctx.sessions.messageProjections.map(projection => projection.type)).toContain('muse-account/connector-token-masked')
  // The 剧变 account token goes to this computer's credential, which the copy to the gateway reads.
  ctx.provide('museSpend', { ask: async () => ({ go: true }), whoAsked: () => 'owner' } as never)
  const result = await executeToolFixture(ctx, { name: 'muse_connector_token', callId: ToolCallId('save-1'), signal: new AbortController().signal,
    arguments: { action: 'save', connector: 'jubian', token: 'test-token-0000-1234' } })
  expect(result).toMatchObject({ isError: false, value: { state: 'saved-here', connector: 'jubian', tail: '1234' } })
  expect((await ctx.credentials.resolve(credentialRef('JUBIANAI_ADMIN_TOKEN')))?.value).toBe('test-token-0000-1234')
  await fiber.dispose()
  expect(ctx.tools.get('muse_connector_token')).toBeUndefined()
  expect(ctx.sessions.messageProjections.map(projection => projection.type)).not.toContain('muse-account/connector-token-masked')

  const plain = await fixture()
  await plain.ctx.plugin(SystemPrompt); await plain.ctx.plugin(ToolRuntime)
  await apply(plain.ctx, Config({ baseUrl, accountHome: plain.home, connectors: true }))
  expect(plain.ctx.tools.get('muse_connector_token')).toBeUndefined()
  expect(plain.ctx.sessions.messageProjections.map(projection => projection.type)).toContain('muse-account/connector-token-masked')

  // Without this computer's 剧变 credential the tool still mounts, and every token goes to the gateway.
  const gatewayOnly = await fixture()
  await gatewayOnly.ctx.plugin(SystemPrompt); await gatewayOnly.ctx.plugin(ToolRuntime)
  await gatewayOnly.ctx.plugin(SessionProjectionRegistry)
  await apply(gatewayOnly.ctx, Config({ baseUrl, accountHome: gatewayOnly.home, connectors: true, connectorTokenSave: 'own-session' }))
  expect(gatewayOnly.ctx.tools.get('muse_connector_token')?.deferLoading).toBe(true)
})

it('mounts opt-in feedback tools in the same account service lifetime', async () => {
  const { ctx, home } = await fixture()
  await ctx.plugin(SystemPrompt); await ctx.plugin(ToolRuntime)
  await apply(ctx, Config({ baseUrl, accountHome: home, feedbackTools: true, webSearch: true }))
  expect(ctx.tools.schemas().map(tool => tool.name)).toEqual(['muse_feedback_submit', 'muse_feedback_status', 'muse_feedback_download'])
})

it('owns optional sandbox-backed media tool registrations with their providers', async () => {
  const { ctx, home } = await fixture()
  class UnavailableSandbox extends SandboxProvider {
    confine(): Promise<never> { return Promise.reject(Error('No confinement backend installed')) }
  }
  await ctx.plugin(SystemPrompt); await ctx.plugin(ToolRuntime)
  await ctx.plugin(FsLocal, { cwd: home }); await ctx.plugin(SubprocessLocal)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SandboxPolicy, { mode: 'danger-full-access' }); await ctx.plugin(UnavailableSandbox)
  await apply(ctx, Config({ baseUrl, accountHome: home, mediaTools: true }))
  expect(ctx.tools.schemas().some(tool => tool.name === 'muse_media_import')).toBe(true)
})

it.each(['none', 'bridge', 'connection'] as const)('refuses remote access before its complete Host provider composition exists (%s)', async (part) => {
  const { ctx, home } = await fixture()
  if (part !== 'none') await host(ctx, part)
  await expect(apply(ctx, Config({ baseUrl, accountHome: home, remoteAccess: true })))
    .rejects.toThrow('remoteAccess requires museDesktopBridge, connection and webServer providers')
})

it('exchanges the real loopback Host token for a cookie and stops the account tunnel on disposal', async () => {
  const { ctx, home, sessionFile } = await fixture()
  const { tunnels, stops } = await host(ctx)
  const session = ctx.sessions.create(SessionId('feedback-session'))
  session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Visible request' }] }), { surfaceOp: 'append' })
  await writeMuseSession(sessionFile, { baseUrl, username: 'alice', cookie: '__Host-muse=account-private' })
  const fetchHost = fetch
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.hostname === '127.0.0.1') return await fetchHost(input, init)
    if (url.pathname === '/api/desktop-models/providers') return Response.json(catalog)
    if (url.pathname === '/api/me') return Response.json({ username: 'alice' })
    if (url.pathname === '/api/muse.feedback') {
      if (typeof init?.body !== 'string') throw new Error('Missing feedback body')
      const value: unknown = JSON.parse(init.body)
      if (typeof value !== 'object' || value === null) throw new Error('Feedback body must be a JSON object')
      return Response.json({ ...value, id: 'a'.repeat(32), revision: 1, username: 'alice' }, { status: 201 })
    }
    throw new Error('Unexpected fixture request')
  }))
  const warn = vi.spyOn(ctx.logger, 'warn')
  await apply(ctx, Config({ baseUrl, accountHome: home, remoteAccess: true }))
  expect(await account(ctx).status({})).toMatchObject({ state: 'signed-in', username: 'alice' })
  expect(tunnels).toHaveLength(1)
  expect(tunnels[0]?.localPort).toBe(ctx.webServer.port)
  expect(tunnels[0]?.localHost).toBe('127.0.0.1')
  expect(tunnels[0]?.loopbackCookie).toMatch(/^dsh-auth-/)
  expect(tunnels[0]?.serverUrl).toBe('wss://muse.example/api/desktop/connect')
  expect(tunnels[0]).toMatchObject({
    reconnectMinIntervalMs: 1000, reconnectMaxIntervalMs: 30_000, deadAfterMs: 45_000, rejectedRetryMs: 600_000,
  })
  tunnels[0]?.onState('online')
  expect(warn).not.toHaveBeenCalled()
  tunnels[0]?.onState('rejected')
  expect(warn).toHaveBeenCalledWith('Muse desktop connection was rejected; verify your account and connected computer.')
  expect(await account(ctx).feedback({ sessionId: session.id, target: { kind: 'session' }, includeDiagnostics: true }))
    .toEqual({ id: 'a'.repeat(32), revision: 1 })
  await expect(account(ctx).feedback({ sessionId: SessionId('missing'), target: { kind: 'session' }, includeDiagnostics: false }))
    .rejects.toMatchObject({ code: 'muse-feedback/invalid-input' })
  await ctx.fiber.dispose()
  expect(stops).toEqual(tunnels)
})

it.each(['http', 'no-cookie', 'not-listening'] as const)('keeps the saved account signed in after local Host bootstrap failure and can refresh again (%s)', async (failure) => {
  const { ctx, home, sessionFile } = await fixture()
  const { tunnels } = await host(ctx)
  const port = ctx.webServer.port
  const listening = failure === 'not-listening' ? vi.spyOn(ctx.webServer, 'port', 'get').mockReturnValue(undefined) : undefined
  await writeMuseSession(sessionFile, { baseUrl, username: 'alice', cookie: '__Host-muse=account-private' })
  let failed = true
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.hostname !== '127.0.0.1') return Response.json(catalog)
    return failed ? new Response(null, { status: failure === 'http' ? 500 : 303,
      ...(failure === 'http' ? { headers: { 'set-cookie': 'host=private; Path=/' } } : {}) })
      : new Response(null, { status: 303, headers: { 'set-cookie': 'host=private; Path=/' } })
  }))
  const warn = vi.spyOn(ctx.logger, 'warn')
  await apply(ctx, Config({ baseUrl, accountHome: home, remoteAccess: true }))
  expect(await account(ctx).status({})).toMatchObject({ state: 'signed-in', username: 'alice', verified: false })
  expect(warn).toHaveBeenCalledWith(
    'Muse desktop connection refresh failed while reading account status; the saved account state remains authoritative.',
    expect.any(Error),
  )
  expect(tunnels).toHaveLength(0)
  failed = false
  listening?.mockReturnValue(port)
  expect(await account(ctx).status({})).toMatchObject({ state: 'signed-in', username: 'alice' })
  expect(tunnels).toHaveLength(1)
})

it('continues catalog polling after a bounded failure and stops its owned timer on disposal', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { ctx, home, sessionFile } = await fixture()
  await writeMuseSession(sessionFile, { baseUrl, username: 'alice', cookie: '__Host-muse=account-private' })
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(catalog))
  vi.stubGlobal('fetch', fetcher)
  const warn = vi.spyOn(ctx.logger, 'warn')
  await apply(ctx, Config({ baseUrl, accountHome: home, modelRefreshMs: 10000 }))
  await account(ctx).status({})
  const previous = fetcher.mock.calls.length
  fetcher.mockRejectedValueOnce(new Error('PRIVATE_PROVIDER_DETAIL'))
  await vi.advanceTimersByTimeAsync(10000)
  await account(ctx).status({})
  expect(fetcher.mock.calls.length).toBeGreaterThan(previous)
  expect(warn).toHaveBeenCalledWith('Muse model catalog is unavailable; open account settings to retry.')
  expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('PRIVATE_PROVIDER_DETAIL'))
  await ctx.fiber.dispose()
  const final = fetcher.mock.calls.length
  await vi.advanceTimersByTimeAsync(20000)
  expect(fetcher).toHaveBeenCalledTimes(final)
})

it('continues polling after a Desktop connection refresh fails without logging its private detail', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { ctx, home, sessionFile } = await fixture()
  await host(ctx)
  await writeMuseSession(sessionFile, { baseUrl, username: 'alice', cookie: '__Host-muse=account-private' })
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    return url.hostname === '127.0.0.1'
      ? new Response(null, { status: 303, headers: { 'set-cookie': 'host=private; Path=/' } })
      : Response.json(catalog)
  }))
  const warn = vi.spyOn(ctx.logger, 'warn')
  const refresh = vi.spyOn(MuseDesktopRemote.prototype, 'refresh')
  const timer = vi.spyOn(globalThis, 'setTimeout')
  await apply(ctx, Config({ baseUrl, accountHome: home, modelRefreshMs: 10000, remoteAccess: true }))
  await account(ctx).status({})
  await vi.waitFor(() => { expect(timer.mock.calls.some(([, delay]) => delay === 10000)).toBe(true) })
  const previous = refresh.mock.calls.length
  refresh.mockRejectedValueOnce(new Error('PRIVATE_DESKTOP_DETAIL'))
  await vi.advanceTimersByTimeAsync(10000)
  await vi.waitFor(() => {
    expect(warn).toHaveBeenCalledWith('Muse desktop connection is unavailable; open account settings to retry.')
  })
  expect(warn.mock.calls.flat().some(value => String(value).includes('PRIVATE_DESKTOP_DETAIL'))).toBe(false)
  await vi.advanceTimersByTimeAsync(10000)
  await account(ctx).status({})
  expect(refresh.mock.calls.length).toBeGreaterThan(previous + 1)
  expect(await account(ctx).status({})).toMatchObject({ state: 'signed-in', username: 'alice' })
  await ctx.fiber.dispose()
  const stopped = refresh.mock.calls.length
  await vi.advanceTimersByTimeAsync(20000)
  expect(refresh).toHaveBeenCalledTimes(stopped)
})

it('does not schedule another refresh when a pending catalog settles after disposal', async () => {
  const { ctx, home, sessionFile } = await fixture()
  await writeMuseSession(sessionFile, { baseUrl, username: 'alice', cookie: '__Host-muse=account-private' })
  let entered!: () => void, release!: () => void, settled!: () => void, cancelled!: () => void
  const started = new Promise<void>((resolve) => { entered = resolve })
  const gate = new Promise<void>((resolve) => { release = resolve })
  const completed = new Promise<void>((resolve) => { settled = resolve })
  const interrupted = new Promise<void>((resolve) => { cancelled = resolve })
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (_input, init) => {
    init?.signal?.addEventListener('abort', cancelled, { once: true })
    entered(); await gate
    try { init?.signal?.throwIfAborted(); return Response.json(catalog) }
    finally { settled() }
  }))
  const timer = vi.spyOn(globalThis, 'setTimeout')
  await apply(ctx, Config({ baseUrl, accountHome: home }))
  await started
  const disposal = ctx.fiber.dispose()
  try { await interrupted }
  finally { release() }
  await Promise.all([disposal, completed])
  expect(timer).not.toHaveBeenCalledWith(expect.any(Function), 60000)
})

it('withdraws company media tools when their real confinement backend unloads', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-media-confinement-lifetime-')); homes.push(home)
  const ctx = new Context(); contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(FsLocal, { cwd: home })
  await ctx.plugin(SubprocessLocal)
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: home })
  const sandbox = ctx.plugin(SandboxLocal)
  await sandbox.await()
  await apply(ctx, Config({ baseUrl, accountHome: home, mediaTools: true, mediaNodePath: process.execPath }))
  expect(ctx.tools.schemas().map(tool => tool.name)).toEqual([
    'muse_media_data', 'muse_media_download', 'muse_media_task', 'muse_media_import',
  ])
  await sandbox.dispose()
  expect(ctx.get('sandbox')).toBeUndefined()
  expect(ctx.tools.schemas()).toEqual([])
  expect(await account(ctx).status({})).toEqual({ state: 'signed-out' })
})

it('refuses Desktop authorization until the real Host listener binds and recovers after initialization', async () => {
  const { ctx, home, sessionFile } = await fixture()
  const { tunnels } = await host(ctx, 'connection')
  await writeMuseSession(sessionFile, { baseUrl, username: 'alice', cookie: '__Host-muse=account-private' })
  const listener = ctx.plugin({ apply: (scope: Context) => {
    new WebServer(scope, WebServer.Config({ host: '127.0.0.1', port: 0, compression: 'none' }))
  } })
  await listener.await()
  const server = ctx.get('webServer')
  if (server === undefined) throw Error('Real Host service was not registered')
  const fetchHost = fetch, fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    return url.hostname === '127.0.0.1' ? await fetchHost(input, init) : Response.json(catalog)
  })
  vi.stubGlobal('fetch', fetcher)
  const warn = vi.spyOn(ctx.logger, 'warn')
  expect(server).toBeInstanceOf(WebServer)
  expect(server.port).toBeUndefined()
  ctx.effect(() => server.register({ kind: 'exact', path: '/', handler: async (request, response) => {
    if (ctx.connection.authorizeIndex(request, response)) response.end('Host')
  } }))
  await apply(ctx, Config({ baseUrl, accountHome: home, remoteAccess: true }))
  expect(await account(ctx).status({})).toMatchObject({ state: 'signed-in', username: 'alice', verified: false })
  expect(tunnels).toEqual([])
  expect(fetcher.mock.calls.some(([input]) => new URL(input instanceof Request ? input.url : input).hostname === '127.0.0.1'))
    .toBe(false)
  expect(warn).toHaveBeenCalledWith(
    'Muse desktop connection refresh failed while reading account status; the saved account state remains authoritative.',
    expect.objectContaining({ message: 'muse-account: local Host is not listening' }),
  )
  await server[Service.init]()
  expect(ctx.webServer.port).toBeGreaterThan(0)
  expect(await account(ctx).status({})).toMatchObject({ state: 'signed-in', username: 'alice' })
  expect(tunnels).toHaveLength(1)
  expect(tunnels[0]?.localPort).toBe(ctx.webServer.port)
  expect(tunnels[0]?.loopbackCookie).toMatch(/^dsh-auth-/)
})

it('loads explicit feedback tools through Loader, submits one authenticated receipt and removes them on unload', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-feedback-plugin-')); homes.push(home)
  const loaded = await oldSessionFixture(false, home), ctx = loaded.ctx
  contexts.push(ctx)
  loaded.agent.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Private conversation request' }],
    source: { kind: 'user' } }), { surfaceOp: 'append' })
  const cookie = '__Host-muse=account-private', requestId = 'feedback-opt-in-1', bodies: unknown[] = []
  await writeMuseSession(join(home, 'session.json'), { baseUrl, username: 'alice', cookie })
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    expect(url.origin).toBe(baseUrl)
    if (url.pathname === '/api/desktop-models/providers') return Response.json(catalog)
    if (url.pathname !== '/api/muse.feedback' || typeof init?.body !== 'string') throw Error('Unexpected fixture request')
    expect(init.method).toBe('POST')
    expect(new Headers(init.headers).get('cookie')).toBe(cookie)
    expect(new Headers(init.headers).get('origin')).toBe(baseUrl)
    const body: unknown = JSON.parse(init.body)
    if (typeof body !== 'object' || body === null || Array.isArray(body)) throw Error('Feedback request must be an object')
    bodies.push(body)
    return Response.json({ ...body, id: 'b'.repeat(32), revision: 1, username: 'alice' }, { status: 201 })
  }))
  const previous = ctx.tools.schemas().map(tool => tool.name)
  ctx.loader.builtins['feedback-account'] = { inject: accountInject, Config, apply }
  const id = await ctx.loader.create({ name: 'cordis:feedback-account', config: { baseUrl, accountHome: home, feedbackTools: true } })
  await ctx.loader.await()
  const plugin = ctx.loader.resolve(id).fiber
  if (plugin === undefined) throw Error('Account plugin fiber was not created')
  await plugin.await()
  expect(ctx.tools.schemas().map(tool => tool.name)).toEqual([...previous, 'muse_feedback_submit', 'muse_feedback_status', 'muse_feedback_download'])
  expect(bodies).toEqual([])
  const receipt = await executeToolFixture(ctx, { agent: loaded.agent, name: 'muse_feedback_submit',
    callId: ToolCallId('feedback-opt-in'), signal: new AbortController().signal,
    arguments: { title: 'Feedback fixture', category: 'bug', text: 'The requested panel stayed closed.', requestId } })
  expect(receipt.isError).toBe(false)
  expect(receipt.value).toMatchObject({ state: 'submitted', requestId, id: 'b'.repeat(32), revision: 1, deduplication: 'available' })
  expect(bodies).toHaveLength(1)
  expect(bodies[0]).toMatchObject({ title: 'Feedback fixture', category: 'bug', requestId })
  expect(bodies[0]).toHaveProperty('body', expect.stringContaining('The requested panel stayed closed.'))
  expect(JSON.stringify(bodies)).not.toContain('Private conversation request')
  expect(JSON.stringify(receipt)).not.toContain(cookie)
  await plugin.dispose()
  expect(ctx.tools.schemas().map(tool => tool.name)).toEqual(previous)
}, 30_000)

it('keeps the 数据 tab data-station reads opt-in and validates their route prefix and bounds', () => {
  expect(Config({ baseUrl })).toMatchObject({ dataStation: false, dataStationRank: true, dataSearchPageSize: 10, dataStationPath: '/data/api/muse-client/data',
    dataRequestTimeoutMs: 20_000, dataMaxReplyBytes: 8_388_608 })
  for (const dataStationPath of ['data/api', '/data/', '/data/../api', '/data api']) {
    expect(() => Config({ baseUrl, dataStationPath }), dataStationPath).toThrow()
  }
  const bounds = [{ dataRequestTimeoutMs: 999 }, { dataRequestTimeoutMs: 120_001 },
    { dataMaxReplyBytes: 1023 }, { dataMaxReplyBytes: 33_554_433 }, { dataSearchPageSize: 0 }, { dataSearchPageSize: 51 }]
  for (const bound of bounds) {
    expect(() => Config({ baseUrl, ...bound }), JSON.stringify(bound)).toThrow()
  }
})

it.each([
  { dataStation: false, dataStationRank: false },
  { dataStation: true, dataStationRank: true },
])('keeps the console ranking examples with dataStation=$dataStation and dataStationRank=$dataStationRank', async (config) => {
  const home = await mkdtemp(join(tmpdir(), 'muse-rank-config-')); homes.push(home)
  const { ctx } = await oldSessionFixture(false, home)
  contexts.push(ctx)
  await apply(ctx, Config({ baseUrl, accountHome: home, consoleTools: true, refreshOnDemand: true, ...config }))
  expect(ctx.tools.get('data_station_rank') !== undefined).toBe(config.dataStation)
  const read = ctx.tools.schemas().find(tool => tool.name === 'muse_console_read')
  expect(read?.description).toContain('数据榜')
  expect(JSON.stringify(read?.parameters)).toContain('data.boards')
})

it('hides legacy rankings and their examples while keeping saved results, search, ADX and connectors', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-rank-disabled-')); homes.push(home)
  const { ctx, agent } = await oldSessionFixture(false, home)
  contexts.push(ctx)
  const callId = ToolCallId('previous-ranking')
  const message = createToolResultMessage({ callId, content: [{ type: 'text', text: '历史榜单结果' }], isError: false })
  agent.session.append('tool/call', { turn: 1, step: 1, callId, name: 'data_station_rank', arguments: '{}' })
  agent.session.append('tool/result', { turn: 1, step: 1, message }, { surfaceOp: 'append' })
  await writeMuseSession(join(home, 'session.json'), { baseUrl, username: 'alice', cookie: '__Host-muse=data-search-fixture' })
  const requests: string[] = []
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input) => {
    requests.push(new URL(input instanceof Request ? input.url : input).pathname)
    return Response.json({ items: [], total: 0, page: 1, limit: 10 })
  }))
  await apply(ctx, Config({ baseUrl, accountHome: home, dataStation: true, dataStationRank: false, consoleTools: true,
    connectors: true, refreshOnDemand: true }))
  expect(agent.session.deriveMessages()).toContainEqual(message)
  expect(ctx.tools.get('data_station_rank')).toBeUndefined()
  const schemas = ctx.tools.schemas()
  const read = schemas.find(tool => tool.name === 'muse_console_read')
  expect(read?.description).toContain('连接器')
  expect(read?.description).not.toContain('数据榜')
  expect(JSON.stringify(read?.parameters)).toContain('tasks.list')
  expect(JSON.stringify(read?.parameters)).not.toContain('data.boards')
  expect(schemas.find(tool => tool.name === 'data_station_adx_board')?.description).not.toContain('data_station_rank')
  for (const name of ['data_station_search', 'data_station_requeue', 'data_station_novel', 'data_station_adx_board',
    'data_station_douyin_curve', 'data_station_douyin_clips', 'drama_spend_query', 'drama_script_search']) {
    expect(ctx.tools.get(name)?.deferLoading, name).toBe(true)
  }
  expect(ctx.get('museHongguoTitles')).toBeDefined()
  const search = await executeToolFixture(ctx, { agent, name: 'data_station_search', arguments: { platform: 'fanqie', query: '书名' },
    callId: ToolCallId('collection-search'), signal: new AbortController().signal })
  expect(search.value).toMatchObject({ state: 'ok', total: 0, works: [] })
  expect(requests).toEqual(['/data/api/muse-client/data/works'])
})

it('loads the 数据 tab data-station reads through Loader and sends only the account token', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-data-plugin-')); homes.push(home)
  const loaded = await oldSessionFixture(false, home), ctx = loaded.ctx
  contexts.push(ctx)
  const token = 'data-account-private'
  const requests: { url: string; headers: Headers }[] = []
  await writeMuseSession(join(home, 'session.json'), { baseUrl, username: 'alice', cookie: `__Host-muse=${token}` })
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const target = new URL(input instanceof Request ? input.url : input)
    if (target.pathname === '/api/desktop-models/providers') return Response.json({ providers: [] })
    if (!target.pathname.startsWith('/station/data/')) throw Error('Unexpected fixture request')
    requests.push({ url: target.href, headers: new Headers(init?.headers) })
    return Response.json({ state: 'online', label: '已连接', message: '' })
  }))
  ctx.loader.builtins['data-account'] = { inject: accountInject, Config, apply }
  const id = await ctx.loader.create({ name: 'cordis:data-account', config: { baseUrl, accountHome: home, dataStation: true, dataStationPath: '/station/data', connectors: true } })
  await ctx.loader.await()
  const plugin = ctx.loader.resolve(id).fiber
  if (plugin === undefined) throw Error('Account plugin fiber was not created')
  await plugin.await()
  const service = ctx.get('museAccount') as import('../src/service.ts').MuseAccountService
  expect(await service.dataCollector()).toEqual({ state: 'online', label: '已连接', message: '' })
  expect(requests.map(request => request.url)).toEqual([`${baseUrl}/station/data/lvpaopao/status`])
  expect(requests[0]?.headers.get('x-muse-account-token')).toBe(token)
  expect(requests[0]?.headers.has('origin')).toBe(false)
  expect(ctx.tools.get('data_station_rank')?.deferLoading).toBe(true)
  expect(ctx.tools.schemas().find(tool => tool.name === 'data_station_adx_board')?.description).toContain('data_station_rank')
  expect(ctx.tools.get('data_station_search')?.deferLoading).toBe(true)
  expect(ctx.tools.get('data_station_requeue')?.deferLoading).toBe(true)
  for (const name of ['drama_spend_query', 'drama_script_search', 'drama_script_download', 'drama_shell_upload']) expect(ctx.tools.get(name)?.deferLoading).toBe(true)
  expect(Config({ baseUrl }).connectors).toBe(false)
  await plugin.dispose()
  expect(ctx.tools.get('data_station_rank')).toBeUndefined()
  expect(ctx.tools.get('data_station_search')).toBeUndefined()
  expect(ctx.tools.get('data_station_requeue')).toBeUndefined()
  for (const name of ['drama_spend_query', 'drama_script_search', 'drama_script_download', 'drama_shell_upload']) expect(ctx.tools.get(name)).toBeUndefined()
})

it('loads the optional company knowledge provider through Loader and removes it on unload', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-knowledge-plugin-')); homes.push(home)
  const loaded = await oldSessionFixture(false, home), ctx = loaded.ctx
  contexts.push(ctx)
  await ctx.plugin(SkillRegistry)
  expect(Config({ baseUrl }).knowledgeSkills).toBeUndefined()
  expect(Config({ baseUrl, knowledgeSkills: {} }).knowledgeSkills).toMatchObject({ rank: 550, maxChars: 20_000 })
  await writeMuseSession(join(home, 'session.json'), { baseUrl, username: 'fixture', cookie: '__Host-muse=' + 'K'.repeat(43) })
  const page = { id: 'doc-loader-fixture', title: 'Adaptation', source: 'company', path: 'methods/adapt.md',
    summary: 'Use when adapting an existing screenplay.', skill: 'company-screenplay-adaptation', sha256: '1'.repeat(64), updated: null }
  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.pathname.endsWith('/knowledge.list')) {
      calls.push('knowledge.list')
      expect(url.searchParams.get('audience')).toBe('company')
      return Response.json({ version: 2, do: 'knowledge.list', result: { audience: 'company', skillCatalog: true,
        docs: [page], docsNext: null, docsSha256: 'a'.repeat(64), sources: [{ unavailable: false }] } })
    }
    if (url.pathname.endsWith('/knowledge.read')) {
      calls.push('knowledge.read')
      return Response.json({ version: 2, do: 'knowledge.read', result: { ...page, audience: 'company', body: 'Current method.', more: null } })
    }
    return Response.json({ providers: [] })
  }))
  ctx.loader.builtins['knowledge-account'] = { inject: accountInject, Config, apply }
  const id = await ctx.loader.create({ name: 'cordis:knowledge-account', config: { baseUrl, accountHome: home, knowledgeSkills: {} } })
  await ctx.loader.await()
  const plugin = ctx.loader.resolve(id).fiber
  if (plugin === undefined) throw Error('Account plugin fiber was not created')
  await plugin.await()
  const run = <T>(action: () => Promise<T>) => ctx.agents.withInitiator(loaded.agent, action)
  expect((await run(() => ctx.skills.list({ scope: loaded.agent })))[0]?.provider).toBe('company-knowledge')
  expect(calls).toEqual(['knowledge.list'])
  expect((await run(() => ctx.skills.get(page.skill, { scope: loaded.agent })))?.content).toBe('Current method.')
  expect(calls).toContain('knowledge.read')
  await plugin.dispose()
  expect(await ctx.skills.list({ scope: loaded.agent })).toEqual([])
})

it('loads knowledgeGuard through Loader, refuses an Agent write of a held drama name into the knowledge base and stops on unload', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-guard-plugin-')); homes.push(home)
  const loaded = await oldSessionFixture(false, home), ctx = loaded.ctx
  contexts.push(ctx)
  expect(Config({ baseUrl }).knowledgeGuard).toBeUndefined()
  expect(() => { Reflect.apply(Config, undefined, [{ baseUrl, knowledgeGuard: { root: '/kb' } }]) }).toThrow()
  const root = join(home, '知识库'), fingerprints = join(home, 'exam-guard.json')
  await mkdir(root)
  const shared = JSON.parse(await readFile(new URL('../../../../services/muse-console/fixtures/exam-guard.json', import.meta.url), 'utf8')) as { document: unknown }
  await writeFile(fingerprints, JSON.stringify(shared.document))
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ providers: [] })))
  const ran: string[] = []
  ctx.tools.register(defineContentToolFixture({ name: 'write', description: 'write fixture',
    parameters: { file_path: { type: 'string' }, content: { type: 'string' } },
    async execute() { ran.push('write'); return [{ type: 'text', text: 'ran' }] } }))
  ctx.loader.builtins['guard-account'] = { inject: accountInject, Config, apply }
  const id = await ctx.loader.create({ name: 'cordis:guard-account', config: { baseUrl, accountHome: home, knowledgeGuard: { root, fingerprints } } })
  await ctx.loader.await()
  const plugin = ctx.loader.resolve(id).fiber
  if (plugin === undefined) throw Error('Account plugin fiber was not created')
  await plugin.await()
  const write = (call: string) => executeModelToolFixture(ctx, { agent: loaded.agent, name: 'write', callId: ToolCallId(call),
    signal: new AbortController().signal, arguments: { file_path: join(root, 'a.md'), content: '星河尽头的约定 第一集\n' } })
  const refused = await write('guard-refused')
  expect(refused.isError).toBe(true)
  expect(JSON.stringify(refused.content)).toContain('这段内容不能写进知识库，请换个写法')
  expect(JSON.stringify(refused.content)).not.toContain('星河')
  expect(ran).toEqual([])
  await plugin.dispose()
  expect((await write('guard-unloaded')).isError).toBe(false)
  expect(ran).toEqual(['write'])
})

it('keeps the data-station Douyin tool opt-in and validates its route prefix and bounds', () => {
  expect(Config({ baseUrl })).toMatchObject({ douyinDownloadTool: false, douyinStationPath: '/data/api/muse-client/douyin',
    douyinRequestTimeoutMs: 15_000, douyinLinkTimeoutMs: 10_000, douyinMaxReplyBytes: 1_048_576, douyinMaxWaitSeconds: 60,
    douyinPollIntervalMs: 5_000, douyinListLimit: 300 })
  for (const douyinStationPath of ['data/api', '/data/', '/data/../api', '/data/./api', '/data api', '/data?x=1']) {
    expect(() => Config({ baseUrl, douyinStationPath }), douyinStationPath).toThrow()
  }
  for (const bound of [{ douyinListLimit: 501 }, { douyinPollIntervalMs: 999 }, { douyinMaxWaitSeconds: 601 },
    { douyinRequestTimeoutMs: 999 }]) {
    expect(() => Config({ baseUrl, ...bound })).toThrow()
  }
})

it('loads the data-station Douyin tool through Loader, sends only the account token and removes it on unload', async () => {
  const home = await mkdtemp(join(tmpdir(), 'muse-douyin-plugin-')); homes.push(home)
  const loaded = await oldSessionFixture(false, home), ctx = loaded.ctx
  contexts.push(ctx)
  const token = 'douyin-account-private', awemeId = '7570000000000000001'
  const requests: { method: string | undefined; url: string; headers: Headers; body: unknown }[] = []
  const url = `https://muse.tos-cn-beijing.volces.com/download-video-date/douyin/20261115/${awemeId}/video/000-${awemeId}.mp4`
  await writeMuseSession(join(home, 'session.json'), { baseUrl, username: 'alice', cookie: `__Host-muse=${token}` })
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const target = new URL(input instanceof Request ? input.url : input)
    // An empty catalog keeps model registration and default-selection writes out of this tool lifecycle.
    if (target.pathname === '/api/desktop-models/providers') return Response.json({ providers: [] })
    if (!target.pathname.startsWith('/station/douyin/')) throw Error('Unexpected fixture request')
    requests.push({ method: init?.method, url: target.href, headers: new Headers(init?.headers), body: init?.body })
    const record = { id: 'r1', awemeId, mixId: null, episode: null, title: '作品', state: 'done', url, error: null }
    if (init?.method === 'POST') return Response.json({ queued: [record], existing: [], skipped: 0 }, { status: 202 })
    return Response.json([record])
  }))
  const previous = ctx.tools.schemas().map(tool => tool.name)
  ctx.loader.builtins['douyin-account'] = { inject: accountInject, Config, apply }
  const id = await ctx.loader.create({ name: 'cordis:douyin-account', config: { baseUrl, accountHome: home, douyinDownloadTool: true,
    douyinStationPath: '/station/douyin', douyinListLimit: 20 } })
  await ctx.loader.await()
  const plugin = ctx.loader.resolve(id).fiber
  if (plugin === undefined) throw Error('Account plugin fiber was not created')
  await plugin.await()
  expect(ctx.tools.schemas().map(tool => tool.name)).toEqual([...previous, 'douyin_download'])
  const result = await executeToolFixture(ctx, { name: 'douyin_download', callId: ToolCallId('douyin-opt-in'),
    signal: new AbortController().signal, arguments: { action: 'download', url: `https://www.douyin.com/video/${awemeId}` } })
  expect(result.value).toMatchObject({ state: 'done', works: [{ awemeId, state: 'done', url }] })
  expect(requests.map(request => [request.method, request.url, request.body])).toEqual([
    ['POST', `${baseUrl}/station/douyin/downloads`, JSON.stringify({ awemeId })],
    ['GET', `${baseUrl}/station/douyin/downloads?limit=20&awemeIds=${awemeId}`, undefined]])
  for (const request of requests) {
    expect(request.headers.get('x-muse-account-token')).toBe(token)
    expect(request.headers.has('origin')).toBe(false)
    expect(request.headers.has('cookie')).toBe(false)
  }
  expect(JSON.stringify(result)).not.toContain(token)
  await plugin.dispose()
  expect(ctx.tools.schemas().map(tool => tool.name)).toEqual(previous)
})

it('authorizes and connects a Host listening on an address other than 127.0.0.1, and names the computer from config', async () => {
  // ::1 stands in for a cloud Host's private address: nothing listens on 127.0.0.1 in this test.
  const { ctx, home, sessionFile } = await fixture()
  const { tunnels } = await host(ctx, 'complete', '::1')
  await writeMuseSession(sessionFile, { baseUrl, username: 'alice', cookie: '__Host-muse=account-private' })
  const fetchHost = fetch, local: string[] = []
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin === 'https://muse.example') return Response.json(catalog)
    local.push(url.host)
    return await fetchHost(input, init)
  }))
  await apply(ctx, Config({ baseUrl, accountHome: home, remoteAccess: true, remoteDeviceName: '云上 Muse' }))
  expect(await account(ctx).status({})).toMatchObject({ state: 'signed-in', username: 'alice', computersUrl: 'https://muse.example/computers' })
  expect(local).toEqual([`[::1]:${ctx.webServer.port}`])
  expect(tunnels).toHaveLength(1)
  expect(tunnels[0]).toMatchObject({ localHost: '::1', localPort: ctx.webServer.port, deviceName: '云上 Muse' })
  expect(tunnels[0]?.loopbackCookie).toMatch(/^dsh-auth-/)
})

it.each(['', ' ', 'name\nwith a line break', 'x'.repeat(81)])('rejects an unusable computer name %j at load', (remoteDeviceName) => {
  expect(() => Config({ baseUrl, remoteDeviceName })).toThrow()
})

it.each(['unchanged', 'rewritten', 'switched'] as const)(
  'compares the original saved Desktop login before the first account page verification (%s)', async (condition) => {
    const { ctx, home, sessionFile } = await fixture()
    const revoke = vi.fn(), changed = vi.fn()
    ctx.provide('sessionController', { revokeDesktopTurns: revoke } as never)
    ctx.on('muse-account/session-changed', changed)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    const saved = { baseUrl, username: 'writer', cookie: '__Host-muse=account-private' }
    await writeMuseSession(sessionFile, saved)
    const username = condition === 'switched' ? 'another' : saved.username
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      return Response.json(url.pathname === '/api/muse.account' ? { username } : catalog)
    }))
    await apply(ctx, Config({ baseUrl, accountHome: home, knowledgeTool: true }))
    if (condition !== 'unchanged') await writeMuseSession(sessionFile, { ...saved, username })
    await expect(account(ctx).status({ verify: true })).resolves.toMatchObject({ state: 'signed-in', username, verified: true })
    expect(changed.mock.calls).toEqual([[]])
    expect(revoke).toHaveBeenCalledTimes(condition === 'unchanged' ? 0 : 1)
    await account(ctx).status({ verify: false })
    expect(revoke).toHaveBeenCalledTimes(condition === 'unchanged' ? 0 : 1)
  },
)

it('refuses a relative account pin file at load', async () => {
  const { ctx, home } = await fixture()
  await expect(apply(ctx, Config({ baseUrl, accountHome: home, accountPinFile: 'owner-account' })))
    .rejects.toThrow('accountPinFile must be absolute')
})

it('refuses a relative hand-in folder at load', async () => {
  const { ctx, home } = await fixture()
  await expect(apply(ctx, Config({ baseUrl, accountHome: home, consoleTools: true, scriptHandInRoots: [home, 'workspace'] })))
    .rejects.toThrow('scriptHandInRoots must be absolute paths')
})

it.each([
  ['the pinned account', 'a1b2c3d4e5f60718', 1, true],
  ['another account', 'ffffffffffffffff', 0, false],
] as const)('connects a pinned Host to the computer list only for %s', async (_name, accountId, connections, kept) => {
  const { ctx, home, sessionFile } = await fixture()
  const { tunnels } = await host(ctx)
  const pinFile = join(home, 'owner-account')
  await writeFile(pinFile, 'a1b2c3d4e5f60718\n')
  await writeMuseSession(sessionFile, { baseUrl, username: 'alice', cookie: '__Host-muse=account-private' })
  const fetchHost = fetch, identities: string[] = []
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.hostname === '127.0.0.1') return await fetchHost(input, init)
    if (url.pathname === '/api/muse.account') { identities.push(url.pathname); return Response.json({ username: 'alice', accountId }) }
    return Response.json(catalog)
  }))
  await apply(ctx, Config({ baseUrl, accountHome: home, remoteAccess: true, accountPinFile: pinFile }))
  await vi.waitFor(() => { expect(identities.length).toBeGreaterThan(0) })
  await account(ctx).status({})
  expect(tunnels).toHaveLength(connections)
  expect(await readMuseSession(sessionFile, baseUrl) !== null).toBe(kept)
})

it('leaves a pinned Host unconnected while the gateway cannot confirm the saved account', async () => {
  const { ctx, home, sessionFile } = await fixture()
  const { tunnels } = await host(ctx)
  const pinFile = join(home, 'owner-account')
  await writeFile(pinFile, 'a1b2c3d4e5f60718')
  await writeMuseSession(sessionFile, { baseUrl, username: 'alice', cookie: '__Host-muse=account-private' })
  const fetchHost = fetch
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.hostname === '127.0.0.1') return await fetchHost(input, init)
    if (url.pathname === '/api/muse.account') return new Response('unavailable', { status: 503 })
    return Response.json(catalog)
  }))
  const warn = vi.spyOn(ctx.logger, 'warn')
  await apply(ctx, Config({ baseUrl, accountHome: home, remoteAccess: true, accountPinFile: pinFile }))
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('Muse desktop connection is unavailable; open account settings to retry.') })
  expect(tunnels).toEqual([])
  expect(await readMuseSession(sessionFile, baseUrl)).not.toBeNull()
})

it('reports no computer list on a Host that does not connect to it', async () => {
  const { ctx, home, sessionFile } = await fixture()
  await writeMuseSession(sessionFile, { baseUrl, username: 'alice', cookie: '__Host-muse=account-private' })
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json(catalog)))
  await apply(ctx, Config({ baseUrl, accountHome: home }))
  expect(await account(ctx).status({})).toEqual({ state: 'signed-in', username: 'alice', verified: false })
})

it('confirms the saved login once after the desktop connection is refused and detaches a login the gateway no longer accepts', async () => {
  const { ctx, home, sessionFile } = await fixture()
  const { tunnels, stops } = await host(ctx)
  await writeMuseSession(sessionFile, { baseUrl, username: 'alice', cookie: '__Host-muse=account-private' })
  let identityChecks = 0
  const fetchHost = fetch
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.hostname === '127.0.0.1') return await fetchHost(input, init)
    if (url.pathname === '/api/muse.account') { identityChecks += 1; return new Response(null, { status: 401 }) }
    return Response.json(catalog)
  }))
  vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
  await apply(ctx, Config({ baseUrl, accountHome: home, remoteAccess: true }))
  expect(await account(ctx).status({})).toMatchObject({ state: 'signed-in', username: 'alice' })
  expect(tunnels).toHaveLength(1)
  tunnels[0]?.onState('connecting')
  tunnels[0]?.onState('online')
  expect(identityChecks).toBe(0)
  const changed = new Promise<void>((resolve) => { ctx.on('muse-account/session-changed', () => { resolve() }) })
  tunnels[0]?.onState('rejected')
  await changed
  expect(identityChecks).toBe(1)
  expect(await account(ctx).status({})).toEqual({ state: 'signed-out', expired: true })
  expect(stops).toEqual(tunnels)
  expect(tunnels).toHaveLength(1)
})
