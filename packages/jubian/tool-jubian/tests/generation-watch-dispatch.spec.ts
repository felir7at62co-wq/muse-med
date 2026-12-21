/** Ordinary Host routing preserves the original watch and never repeats an unknown paid submission. */
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, sep } from 'node:path'
import { randomInt, randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { modelSelectionProjectionDefinition } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import Subagents from '@deepseek-ai/dsh-subagent'
import * as Spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import Llm, { ReasoningEffortId, ToolCallId, createUserMessage, type GenerateOptions, type ToolResultMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { Session, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import * as Present from '@deepseek-ai/dsh-tool-present'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { COVERAGE_TEST_TIMEOUT_ENV, parseCoverageTestTimeout } from '../../../../scripts/coverage-partitions.ts'
import { createSessionTestController } from '../../../api/session-controller/tests/test-remote.ts'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import * as JsonlSessionPersistence from '../../../session/session-persistence-jsonl/src/index.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'
import { paidVideoIntent, assertPaidVideoIntent } from '../src/video-intent.ts'
import * as scopeEvidence from '../src/video-intent.ts'
import { checkActionBudget, checkedVideoActions } from '../src/video-actions.ts'
import * as exposure from '../src/request-exposure.ts'
import * as nativeVideo from '../src/native.ts'
import { GenerationWatchStore, GenerationWatchOwnershipConflict } from '../src/generation-watch-store.ts'
import * as Binding from '../src/generation-binding.ts'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import Storage from '@deepseek-ai/dsh-storage'
import * as JsonStorage from '@deepseek-ai/dsh-storage-json'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import WorkspaceRegistry from '@deepseek-ai/dsh-workspace'
import * as WorkspaceOwned from '../../../../apps/desktop-host/src/workspace-owned-storage.ts'
import { acquireGenerationSessionBinding, captureGenerationSessionBinding, generationWorkspaceIdentitySchema } from '../src/generation-binding.ts'
import { ReactLoopAgent } from '../../../core/agent-loop/src/agent.ts'
import { inboxProjectionDefinition } from '../../../core/agent-loop/src/inbox.ts'
import { GenerationWatchRuntime } from '../src/generation-watch.ts'

// This suite isolates native dispatch; handoff process visibility has dedicated process tests.
vi.mock('../../../../apps/desktop-host/src/workspace-handoff.ts', () => ({ assertWorkspaceMigrationHandoff: vi.fn(async () => undefined) }))
import { bodyHash } from '../src/write.ts'
import * as voiceEvidence from '../src/generated-voice.ts'
import * as audioLibrary from '../src/audio-asset-register.ts'
import { projectPreviewPath, resolveVideoSubmitPaths, sameFrozenPreview } from '../src/video-submit-paths.ts'

const selection = { provider: 'mock', model: 'mock' }

function closeLoopback(server: Server) {
  return new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error)
      else resolve()
    })
  })
}

async function listenForFetch(createFixtureServer: () => Server) {
  const rejected: Server[] = []
  let readyServer: Server | undefined
  try {
    for (let attempt = 1; ; attempt++) {
      const server = createFixtureServer()
      const port = rejected.length ? randomInt(49152, 65536) : 0
      try { await once(server.listen(port, '127.0.0.1'), 'listening') }
      catch (error) {
        const collision = error instanceof Error && 'code' in error && (error.code === 'EADDRINUSE' || error.code === 'EACCES')
        if (!port || attempt >= 3 || !collision) throw error
        continue
      }
      try {
        const address = server.address()
        if (!address || typeof address === 'string') throw new Error('Missing local Jubian fixture port')
        const origin = 'http://127.0.0.1:' + String(address.port)
        const ready = await fetch(origin + '/fixture-ready', { method: 'HEAD', redirect: 'error' })
        if (ready.status !== 204) throw new Error('Unexpected Jubian fixture readiness status: ' + String(ready.status))
        readyServer = server
        return { server, origin }
      } catch (error) {
        rejected.push(server)
        if (attempt >= 3 || !(error instanceof TypeError && error.cause instanceof Error && error.cause.message === 'bad port')) {
          throw error
        }
      }
    }
  } finally {
    try {
      await Promise.all(rejected.map(closeLoopback))
    } catch (error) {
      if (readyServer) await closeLoopback(readyServer)
      throw error
    }
  }
}

it('keeps a Fetch-rejected fixture port occupied until a usable loopback server is ready', async () => {
  const allocated: Server[] = []
  const originalFetch = globalThis.fetch
  let first = true
  const fetchProbe = vi.spyOn(globalThis, 'fetch').mockImplementation((request, init) => {
    if (first) {
      first = false
      return Promise.reject(new TypeError('fetch failed', { cause: new Error('bad port') }))
    }
    expect(allocated[0]?.listening).toBe(true)
    return originalFetch(request, init)
  })
  let readyServer: Server | undefined
  try {
    const fixture = await listenForFetch(() => {
      const server = createServer((_request, response) => response.writeHead(204).end())
      allocated.push(server)
      return server
    })
    readyServer = fixture.server
    expect(allocated.length).toBeGreaterThan(1)
    expect(allocated[0]?.listening).toBe(false)
    const port = Number(new URL(fixture.origin).port)
    expect(port).toBeGreaterThanOrEqual(49152)
    expect(port).toBeLessThan(65536)
    expect((await originalFetch(fixture.origin + '/fixture-ready', { method: 'HEAD' })).status).toBe(204)
  } finally {
    fetchProbe.mockRestore()
    if (readyServer) await closeLoopback(readyServer)
  }
})

async function host(options: {
  sourceVerification?: boolean
  recorded?: boolean
  missingSelection?: boolean
  reasoningEffort?: ReasoningEffortId
  projectId?: number
  generationWatch?: boolean
  sessionVideoSelection?: boolean
  nestedProject?: boolean | 'managed'
  parentSession?: boolean
  sharedWatch?: string
  requireVideoIntent?: boolean
  videoBatchMaxItems?: number
  humanRequest?: string
  responses?: ConstructorParameters<typeof MockAdapter>[0]
  sharedLedger?: string
  numberedBoards?: boolean
  referenceModel?: boolean
  loopback?: boolean
  rejectPaidBoard?: number
  sharedCanvas?: boolean
  canvasTitles?: Record<number, string>
  canvasEpisode?: { episodeId: number; episodeCount: number }
  placements?: Record<number, { episodeId: number; episodeCount: number; sortOrder: number }>
  canvasPrompt?: string
  canvasPrompts?: Record<number, string>
  sourceEpisodes?: number
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'muse-watch-dispatch-'))
  const project = options.nestedProject === 'managed' ? join(root, 'short-drama', 'projects', 'current-project')
    : options.nestedProject ? join(root, 'current-project') : root
  const scriptId = options.projectId ?? 2708
  const ledgerRoot = options.sharedLedger ?? join(root, 'ledger')
  const watchRoot = options.sharedWatch ?? join(root, 'jubian', 'generation-watches')
  const resources: { ctx?: Context; restoreTransport?: () => Promise<void> | void } = {}
  onTestFinished(async () => {
    try { await resources.ctx?.fiber.dispose() }
    finally { await resources.restoreTransport?.(); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }) }
  })
  vi.stubEnv('DSH_HOME', root)
  const imageUrl = 'https://cdn.invalid/lead.png'
  const modelId = options.referenceModel ? 'happywan' : 'doubao-seedance-2-0-260128'
  const resolution = options.referenceModel ? '480p' : '720p'
  const model = { platformId: 'YU_DIAN', modelId, standardId: 11, genType: 3,
    modelGenerationTypeId: 7, videoStandardId: 91, duration: 8, ratio: '9:16', resolution, genNum: 1,
    materialList: [], backupModelList: [], prompt: '@[Lead](lead) waits quietly in the courtyard without dialogue.' }
  const board = { id: 1, scriptId, episodeId: 9, isGenerate: 0, storyboardName: 'EP09-P1',
    modelConfig: JSON.stringify(model), storyboardMaterialList: [{ assetId: 'asset-lead', materialAssetId: 81285,
      fileName: 'Lead', materialKey: 'lead', materialType: 'image', materialUrl: imageUrl, sortOrder: 1 }] }
  const requests: { method: string; path: string }[] = []
  const historicalTasks: Record<string, unknown>[] = []
  const historicalChildren: Record<string, unknown>[] = []
  const paidWrites: number[] = []
  const dispatch = (method: string, path: string) => {
    requests.push({ method, path })
    if (method === 'PUT' && path === '/aigc/storyboard' && options.recorded === false) return Response.json({ code: 200, data: 1 })
    if (method === 'POST' && path === '/admin/aigc/video/task/sub/list') {
      return Response.json({ code: 200, data: { rows: historicalChildren, total: historicalChildren.length } })
    }
    if (method !== 'GET') throw new Error('Offline dispatch fixture rejects unexpected writes')
    let data: unknown
    if (path === '/admin/aigc/video/task/42') data = { id: 42, scriptId, episodeCount: 9, taskType: 1, taskStatus: 'failed', realCost: '0.0' }
    else if (path === '/admin/aigc/video/task/47') data = historicalTasks[0]
    else if (path === '/aigc/storyboard/1') data = board
    else if (path === '/aigc/storyboard/2') data = { ...board, id: 2, storyboardName: 'EP09-P2' }
    else if (path === '/aigc/storyboard/list' && options.canvasTitles) {
      const rows = Object.entries(options.canvasTitles).map(([key, name], index) =>
        ({ ...board, id: Number(key), storyboardName: name, episodeCount: 11, ...options.canvasEpisode, sortOrder: [2, 1, 3][index],
          ...options.placements?.[Number(key)],
          ...(options.canvasPrompts?.[Number(key)]
            ? { modelConfig: JSON.stringify({ ...model, prompt: options.canvasPrompts[Number(key)] }) } : {}) }))
      data = { total: rows.length, rows }
    }
    else if (options.sharedCanvas && /^\/aigc\/storyboard\/(?:20[1-9]|210)$/u.test(path)) {
      const id = Number(path.split('/').at(-1))
      const titles: Record<number, string> = { 201: 'EP26-P1', 202: 'EP26-P2', 203: 'EP27-P1', 204: '庭院' }
      const prompt = options.canvasPrompts?.[id] ?? options.canvasPrompt
      data = { ...board, id, episodeCount: 5, ...options.canvasEpisode, storyboardName: options.canvasTitles?.[id] ?? titles[id],
        ...options.placements?.[id],
        ...(prompt ? { modelConfig: JSON.stringify({ ...model, prompt }) } : {}) }
    }
    else if (options.numberedBoards && /^\/aigc\/storyboard\/1\d\d$/u.test(path)) {
      const id = Number(path.split('/').at(-1)), episodeCount = id - 100
      data = { ...board, id, episodeCount, episodeId: id + 100, storyboardName: `EP${episodeCount}-${options.loopback ? 'G' : 'P'}1` }
    }
    else if (path === '/model/charge/getSelectList') data = [{ id: 11, standardId: 11,
      modelId: model.modelId, platformId: model.platformId, genTypes: [{ id: 7, type: 3 }],
      videoStandards: [{ id: 91, ratio: '9:16', resolution, genNum: 1 }] }]
    else if (path === '/aigc/asset/81285') data = { id: 81285, scriptId, assetUrl: imageUrl, name: 'Lead' }
    else if (path === '/aigc/material/list') data = { total: 1, rows: [{ id: 1, scriptId,
      assetId: 81285, hsAssetId: 'asset-lead', assetUrl: imageUrl, assetName: 'Lead', hsAssetStatus: 'Active', isUsed: 1 }] }
    else if (path === '/admin/aigc/video/task/list') data = { total: historicalTasks.length, rows: historicalTasks }
    else throw new Error(`Unexpected offline route: ${method} ${path}`)
    return Response.json({ code: 200, data })
  }
  let baseUrl = 'https://watch-dispatch.invalid'
  if (options.loopback) {
    const serve = async (request: IncomingMessage, response: ServerResponse) => {
      try {
        request.setEncoding('utf8')
        let body = ''
        for await (const chunk of request) body += String(chunk)
        if (request.method === 'PUT') {
          const payload = JSON.parse(body) as { isGenerate?: number; id?: number }
          if (payload.isGenerate === 1 && payload.id !== undefined) {
            paidWrites.push(payload.id)
            if (payload.id === options.rejectPaidBoard) {
              response.writeHead(503).end()
              return
            }
          }
        }
        const result = dispatch(request.method ?? '', new URL(request.url ?? '/', baseUrl).pathname)
        response.writeHead(result.status, { 'content-type': 'application/json' }).end(await result.text())
      } catch (error) {
        response.writeHead(500).end(String(error))
      }
    }
    const { server, origin } = await listenForFetch(() => createServer((request, response) => {
      if (request.method === 'HEAD' && request.url === '/fixture-ready') response.writeHead(204).end()
      else void serve(request, response)
    }))
    baseUrl = origin
    resources.restoreTransport = () => closeLoopback(server)
  } else {
    const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input.toString())
      if (url.origin !== baseUrl) throw new Error('Offline dispatch fixture rejects external traffic')
      return dispatch(String(init?.method), url.pathname)
    })
    resources.restoreTransport = () => { transport.mockRestore() }
  }
  if (options.nestedProject) await mkdir(project, { recursive: true })
  await writeFile(join(project, 'project_config.json'), JSON.stringify({ jubian_script_id: scriptId }))
  if (options.sourceEpisodes) {
    await mkdir(join(project, 'source'))
    await writeFile(join(project, 'source', 'source_script.txt'), Array.from({ length: options.sourceEpisodes }, (_, i) => `第${i + 1}集\n正文`).join('\n'))
  }
  const configured = await configurationFixture({ hmr: false, rows: [
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
    { id: 'native', name: 'cordis:native-executor' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline' } },
    { id: 'llm', name: 'cordis:llm' }, { id: 'sessions', name: 'cordis:sessions' },
    { id: 'projections', name: 'cordis:projections' }, { id: 'agents', name: 'cordis:agents' },
    { id: 'persistence', name: 'cordis:persistence', config: { root: join(root, 'sessions'), compression: 'none' } },
    { id: 'loop', name: 'cordis:loop', config: { agents: [] } },
    { id: 'controller', name: 'cordis:controller' },
    { id: 'jubian', name: 'cordis:jubian', config: { baseUrl, workspaceSecrets: false,
      historicalVideoSourceVerification: options.sourceVerification ?? false,
      ledgerRoot, generationWatchRoot: watchRoot, generationWatch: options.generationWatch !== false,
      watchPollIntervalMs: 60_000, watchTimeoutMs: 60_000,
      requireVideoIntent: options.requireVideoIntent ?? false, videoBatchMaxItems: options.videoBatchMaxItems ?? 2,
      sessionVideoSelection: options.missingSelection === true || options.sessionVideoSelection === true } },
  ], builtins: { prompt: SystemPrompt, tools: Tools, 'native-executor': NativeExecutor, credentials: MemoryCredentials, llm: Llm, sessions: SessionStore,
    projections: SessionProjections, agents: AgentRegistry, loop: AgentLoop, persistence: JsonlSessionPersistence,
    controller: { inject: ['llm', 'sessions', 'sessionProjections', 'agents'], apply: async (scope: Context) => {
      await createSessionTestController(scope, { cwd: root, defaultModelSelection: () => selection })
    } }, jubian: Jubian } })
  resources.ctx = configured.ctx
  const current = configured.ctx
  for (const entry of current.loader.entries()) await entry.fiber?.await()
  current.llm.registerAdapter(['mock'], new MockAdapter(options.responses ?? Array.from({ length: 4 }, () => textResponse('Keep the original operation.')),
    options.reasoningEffort === undefined ? undefined : { efforts: [{ id: options.reasoningEffort, name: 'High' }] }))
  await current.plugin(LocalFileSystem, { cwd: root })
  const directoryFiber = current.plugin(WorkingDirectory); await directoryFiber
  const agent = await current.agentLoop.create(SessionId('ordinary-production-owner'),
    { ...selection, ...options.reasoningEffort === undefined ? {} : { reasoningEffort: options.reasoningEffort } }, { cwd: root })
  agent.followup(createUserMessage({ content: [{ type: 'text', text: options.humanRequest ?? 'Open the original production task.' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  await current.sessions.flush(agent.session)
  await current.plugin(Storage)
  await current.plugin(JsonStorage, { root: join(root, 'storages') })
  const ownedFiber = current.plugin(WorkspaceOwned, { sourceBackend: 'json', root: join(root, 'storages', 'workspace-owned-v1') })
  await ownedFiber
  await current.plugin(StorageDomain, { backend: 'json', routes: { workspace: 'muse-workspace-owned' } })
  await current.plugin(WorkspaceRegistry)
  const workspace = await current.workspaceRegistry.create(root)
  await workspace.attachSession(agent.id)
  if (options.nestedProject && !options.parentSession) await current.workingDirectory.set(agent, project)
  const invoke = (args: Record<string, unknown>, owned = true) => executeToolFixture(current, { callId: ToolCallId(`dispatch-${requests.length}`),
    name: 'jubian_storyboard', arguments: args, signal: new AbortController().signal, ...(owned ? { agent } : {}) })
  const ledger = new JubianLedger({ root: ledgerRoot })
  const store = new GenerationWatchStore(watchRoot)
  const coordinator = { mode: { unattended: true } }
  if (options.sessionVideoSelection) current.provide('sessionCoordinator', coordinator)
  if (options.missingSelection) {
    current.provide('sessionCoordinator', coordinator)
    const [selectionFiber] = current.registry.get(Jubian.JubianVideoSelection)?.fibers ?? []
    if (!selectionFiber) throw new Error('Missing model selection plugin fixture')
    await selectionFiber.dispose()
    expect(current.get('jubianVideoSelection')).toBeUndefined()
  }
  const prepared = await invoke({ method: 'prepare_video', storyboard_id: 1, project_dir: project }, options.missingSelection === true || options.sessionVideoSelection === true)
  if (prepared.isError) throw new Error(JSON.stringify(prepared.content))
  const plan = prepared.value as { preview_path: string; idempotencyKey: string }
  const frozen = JSON.parse(await readFile(plan.preview_path, 'utf8')) as { payload: Record<string, unknown> }
  if (options.recorded !== false) {
    await ledger.begin({ idempotencyKey: plan.idempotencyKey, scriptId, method: 'storyboard_native_submit', requestSha256: bodyHash(frozen.payload) })
    await ledger.settle(plan.idempotencyKey, { outcome: 'unknown', httpStatus: null, applicationCode: null, responseSha256: null })
  } else {
    await mkdir(ledger.root, { recursive: true })
    await writeFile(join(ledger.root, 'authorization.json'), JSON.stringify({ version: 1,
      projects: { [scriptId]: { limit: '10', unit: 'CNY', estimates: { storyboard_native_submit: '1' } } } }))
  }
  return { ctx: current, root, project, requests, paidWrites, historicalTasks, historicalChildren, agent, store, ledger,
    plan, invoke, workspace, directoryFiber, ownedFiber, board, model, coordinator }
}

it('invalidates the durable paid instruction when the session changes directory and returns', async () => {
  const fixture = await host({ recorded: false, requireVideoIntent: true, humanRequest: '生成第9集', loopback: true })
  const directory = join(fixture.ledger.root, 'video-episode-contexts')
  const witnesses = (await readdir(directory)).filter(name => name.endsWith('.latest'))
  expect(witnesses).toHaveLength(1)
  const witness = join(directory, witnesses[0]!)
  expect(await readFile(witness, 'utf8')).toMatch(/^[a-f0-9]{64}$/u)
  const other = await mkdtemp(join(fixture.root, 'other-'))
  await fixture.ctx.workingDirectory.set(fixture.agent, other)
  expect(await readFile(witness, 'utf8')).toBe('')
  await fixture.ctx.workingDirectory.set(fixture.agent, fixture.root)
  await fixture.invoke({ method: 'submit_video', preview_path: fixture.plan.preview_path,
    idempotency_key: fixture.plan.idempotencyKey, estimated_cost_cny: '1.00', estimate_basis: 'fixture price' })
  expect(await readFile(witness, 'utf8')).toBe('')
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toHaveLength(0)
})

it.each(['directory', 'parent-file'])('keeps the preview and prevents payment when the latest instruction has a %s', async (kind) => {
  const fixture = await host({ recorded: false, requireVideoIntent: true, humanRequest: '生成第9集', loopback: true })
  const directory = join(fixture.ledger.root, 'video-episode-contexts')
  const witnesses = (await readdir(directory)).filter(name => name.endsWith('.latest'))
  expect(witnesses).toHaveLength(1)
  const witness = join(directory, witnesses[0]!)
  expect(await readFile(witness, 'utf8')).toMatch(/^[a-f0-9]{64}$/u)
  const original = await readFile(fixture.plan.preview_path)
  if (kind === 'directory') {
    await rm(witness)
    await mkdir(witness)
  } else {
    await rename(directory, directory + '-saved')
    await writeFile(directory, 'not a directory')
  }

  const result = await fixture.invoke({ method: 'submit_video', preview_path: fixture.plan.preview_path,
    idempotency_key: fixture.plan.idempotencyKey, estimated_cost_cny: '1.00', estimate_basis: 'fixture price' })
  expect(fixture.paidWrites).toEqual([])
  expect(result.isError).toBe(true)
  const feedback = JSON.stringify(result.content)
  expect(feedback).toContain('无法核实最新制作指令的原始记录')
  expect(feedback).toContain('保留原预览')
  expect(feedback).toContain('核对已有订单')
  expect(feedback).toContain('不要重发')
  expect(feedback).not.toContain(JSON.stringify(fixture.ledger.root).slice(1, -1))
  expect(fixture.requests.filter(request => request.method === 'PUT')).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  expect(await readFile(fixture.plan.preview_path)).toEqual(original)
})

it.each(['approve', 'decline', 'stop', 'unattended'])('reviews a changed same-card order once: %s', async (mode) => {
  const fixture = await host({ recorded: false, requireVideoIntent: true, humanRequest: '生成第9集', loopback: true })
  if (mode === 'unattended') fixture.ctx.provide('sessionCoordinator', fixture.coordinator)
  fixture.historicalTasks.push({ id: 47, scriptId: fixture.board.scriptId, taskType: 1, taskStatus: 'succeeded', storyboardId: 1 })
  fixture.historicalChildren.push({ id: 67, taskStatus: 'succeeded', aigcVideoTaskId: 47, storyboardId: 1,
    scriptId: fixture.board.scriptId, resultVideoUrl: 'https://example.invalid/prior.mp4',
    imageMaterials: fixture.board.storyboardMaterialList, modelConfig: JSON.stringify({ ...fixture.model, prompt: 'Prior version' }) })
  const ask = vi.fn(async () => {
    if (mode === 'stop') {
      fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '暂停' }] }))
      await fixture.agent.whenIdle()
    }
    return { answers: [{ selected: [mode === 'decline' ? '保留原结果，不重新付费' : '仅本次重新生成此卡（计费）'] }] }
  })
  fixture.ctx.provide('userQuestions', { ask })
  const send = () => fixture.invoke({ method: 'submit_video', preview_path: fixture.plan.preview_path,
    idempotency_key: fixture.plan.idempotencyKey, estimated_cost_cny: '1.00', estimate_basis: 'fixture price' })
  const reply = await send()
  await send()
  expect(ask, JSON.stringify(reply.content).slice(0, 400)).toHaveBeenCalledTimes(mode === 'unattended' ? 0 : 1)
  expect(fixture.paidWrites).toEqual(mode === 'approve' ? [1] : [])
  expect(await fixture.ledger.records()).toHaveLength(mode === 'approve' ? 1 : 0)
})

it.each(['submit_video', 'generate', 'submit_video_batch'])('allows the same project alias in %s but rejects a foreign preview directory or copy', async (method) => {
  const f = await host({ recorded: false, requireVideoIntent: true, humanRequest: '照定稿把第9集做完，交付成片和同版剪映草稿' })
  const root = await mkdtemp(join(tmpdir(), 'muse-scope-alias-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const alias = join(root, 'workspace')
  await symlink(f.root, alias, 'junction')
  const invoke = (dir: string) => {
    const item = { preview_path: join(dir, 'video_tasks', basename(f.plan.preview_path)), idempotency_key: f.plan.idempotencyKey }
    return f.invoke(method === 'submit_video_batch' ? { method, video_previews: [item] } : { method, ...item })
  }
  for (const name of ['foreign-link', 'foreign-copy']) {
    const foreign = join(root, name), tasks = join(foreign, 'video_tasks')
    await mkdir(foreign)
    await copyFile(join(f.root, 'project_config.json'), join(foreign, 'project_config.json'))
    if (name === 'foreign-link') await symlink(join(f.root, 'video_tasks'), tasks, 'junction')
    else {
      await mkdir(tasks)
      await copyFile(f.plan.preview_path, join(tasks, basename(f.plan.preview_path)))
    }
    expect((await invoke(foreign)).isError).toBe(true)
  }
  expect(f.requests.filter(call => call.method === 'PUT')).toHaveLength(0)
  expect(await f.ledger.records()).toHaveLength(0)
  const sent = await invoke(alias)
  expect(sent.isError, JSON.stringify(sent.content)).toBe(false)
  expect(f.requests.filter(call => call.method === 'PUT')).toHaveLength(1)
})

it.runIf(process.platform === 'win32')('recognizes the same authorized batch preview through a Windows short project path', async (test) => {
  const f = await host({ recorded: false, requireVideoIntent: true, humanRequest: '生成第9集' })
  const short = execFileSync('cmd.exe', ['/d', '/c', 'for %I in (.) do @echo %~sI'], {
    cwd: f.root, encoding: 'utf8',
  }).trim()
  test.skip(short.toLowerCase() === (await realpath(f.root)).toLowerCase(), 'This volume has no distinct 8.3 name')
  const path = join(short, 'video_tasks', basename(f.plan.preview_path))
  expect(await realpath(path)).toBe(await realpath(f.plan.preview_path))
  const args = { method: 'submit_video_batch', video_previews: [{ preview_path: path, idempotency_key: f.plan.idempotencyKey }] }
  const result = await f.invoke(args)
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect((await f.ledger.find(f.plan.idempotencyKey))?.outcome).toBe('accepted')
  expect(f.requests.filter(request => request.method === 'PUT')).toHaveLength(1)
})

it('delivers only a host-derived voice to the existing shared registration path', async () => {
  const derived = { script_id: 2708, character_id: 'lead', voice_period_id: 'adult', asset_name: 'lead',
    asset_url: 'https://example.invalid/sample.wav', idempotency_key: 'fixture' }
  const prepare = vi.spyOn(voiceEvidence, 'generatedVoice').mockResolvedValue(derived)
  const register = vi.spyOn(audioLibrary, 'registerAudioAsset').mockResolvedValue({ status: 'reuse_current' })
  try {
    vi.stubEnv('MUSE_GENERATED_VOICE_PROJECT_ID', '2708')
    const { ctx, agent } = await host({ sourceVerification: true })
    const run = (owned: boolean) => executeToolFixture(ctx, { callId: ToolCallId('voice-' + String(owned)), name: 'jubian_asset',
      arguments: { method: 'register_generated_voice' }, signal: new AbortController().signal, ...owned ? { agent } : {} })
    expect((await run(false)).isError).toBe(true)
    expect(prepare).not.toHaveBeenCalled()
    const response = await run(true)
    expect(response.isError, JSON.stringify(response.content)).toBe(false)
    expect(register.mock.calls[0]?.[2]).toEqual(derived)
    expect(prepare.mock.calls[0]?.[1].review).toBeUndefined()
    const ask = vi.fn(async (input: { agent: typeof agent; questions: unknown[] }) => {
      expect(input.agent.id).toBe(agent.id)
      expect(input.questions).toEqual([{ id: 'speaker', question: '听核' }])
      return { answers: [] }
    })
    ctx.provide('userQuestions', { ask })
    const mode = { unattended: false }
    ctx.provide('sessionCoordinator', { mode })
    await run(true)
    const review = prepare.mock.calls[1]?.[1].review
    expect(review).toBeDefined()
    await review?.ask([{ id: 'speaker', question: '听核' }])
    expect(ask).toHaveBeenCalledTimes(1)
    await expect(review?.owner()).rejects.toThrow('signed-in')
    mode.unattended = true
    await run(true)
    expect(prepare.mock.calls[2]?.[1].review).toBeUndefined()
  } finally {
    prepare.mockRestore()
    register.mockRestore()
    vi.unstubAllEnvs()
  }
})

it('reads live scope on old exact previews, still honours a later pause and never asks, writes intent, or contacts the supplier', async () => {
  const f = await host({ recorded: false, requireVideoIntent: true, numberedBoards: true, humanRequest: '只做预览' })
  const ask = vi.fn()
  f.ctx.provide('userQuestions', { ask })
  const prepare = async (id: number, method: string, status: string) => {
    const result = await f.invoke({ method, storyboard_id: id, project_dir: f.root })
    expect(result.value).toMatchObject({ video_submission_scope: { storyboard_id: id, status } })
    const preview = result.value as typeof f.plan
    return { preview_path: preview.preview_path, idempotency_key: preview.idempotencyKey }
  }
  const current = await prepare(110, 'prepare_video', 'not_covered')
  const other = await prepare(111, 'generate', 'not_covered')
  const say = async (text: string) => {
    f.agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
    await f.agent.whenIdle()
  }
  const read = (args: Record<string, unknown>, owned = true) => f.invoke({ method: 'check_video_scope', ...args }, owned)
  await say('把第十集做完')
  await prepare(110, 'generate', 'covered')
  await say('那你提交啊')
  const count = f.requests.length
  const contents = await readdir(f.ledger.root, { recursive: true })
  expect((await read({ video_previews: [current, other] })).value).toMatchObject({ put_sent: false, items: [
    { storyboard_id: 110, episode: 10, idempotency_key: current.idempotency_key, status: 'covered' },
    { storyboard_id: 111, episode: 11, idempotency_key: other.idempotency_key, status: 'not_covered' }] })
  expect((await read(current, false)).value).toMatchObject({ items: [{ status: 'unavailable' }] })
  expect((await read({ ...current, idempotency_key: other.idempotency_key })).isError).toBe(true)
  expect((await read({ ...current, video_previews: [other] })).isError).toBe(true)
  expect((await read({})).isError).toBe(true)
  expect(await readdir(f.ledger.root, { recursive: true })).toEqual(contents)
  expect(f.requests.length).toBe(count)
  await say('我自己提交，先不要生成')
  expect((await read(current)).value).toMatchObject({ put_sent: false, items: [{ status: 'not_covered' }] })
  expect((await f.invoke({ method: 'submit_video', ...current })).isError).toBe(true)
  expect(await f.ledger.records()).toHaveLength(0)
  expect(await f.store.listAll()).toHaveLength(0)
  expect(f.requests.filter(call => call.method === 'PUT')).toHaveLength(0)
  expect(ask).not.toHaveBeenCalled()
})

it('restores a narrowed episode ceiling across status and delivery follow-ups without submitting', async () => {
  const f = await host({ recorded: false, requireVideoIntent: true, humanRequest: '生成第8到10集，每集预算30元' })
  const projections = f.ctx.sessionProjections, session = f.agent.session
  const initial = projections.checkpoint(session)
  for (const text of ['目前费用是多少？', '配乐轻一点', '只做第9集']) {
    f.agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
    await f.agent.whenIdle()
  }
  const events = session.snapshotEvents(), zero = SessionLogOffset(0)
  const row = projections.checkpoint(session).jubianPaidVideoIntent!
  expect(row.val).toMatchObject({ grant: { first: 9, last: 9, episodeBudgetCents: 3000 } })
  const floor = projections.restoreFloor(initial)!
  expect(projections.restore(initial, events.slice(floor), floor, session.header, zero).checkpoint.jubianPaidVideoIntent).toEqual(row)
  const obsolete = { jubianPaidVideoIntent: { ...row, ver: 21, val: null } }
  for (const saved of [{}, obsolete]) {
    expect(projections.restore(saved, events, zero, session.header, zero).checkpoint.jubianPaidVideoIntent).toEqual(row)
  }
  const check = await f.invoke({ method: 'check_video_scope', preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey })
  expect(check.value).toMatchObject({ put_sent: false, items: [
    { episode: 9, status: 'covered', requested_episode_video_ceiling_cny: '30.00' },
  ] })
  expect(await f.ledger.records()).toHaveLength(0)
  expect(f.requests.filter(call => call.method === 'PUT')).toHaveLength(0)
})

it('explains local action records without promoting a replay or sending a paid request', async () => {
  const fixture = await host({ ...completeFirstEpisode, humanRequest: '第一集分镜都准备好了，只提交EP01-P2生成视频。' })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const item = await freezeForSubmit(fixture, 202)
  const inspect = async () => (await fixture.invoke({ method: 'check_video_scope', ...item,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [202] },
    estimated_cost_cny: '1.00', estimate_basis: 'fixture price' })).value
  const directory = join(fixture.ledger.root, 'video-episode-contexts')
  const files = (await readdir(directory)).filter(name => name.endsWith('.active'))
  expect(files).toHaveLength(1)
  const file = join(directory, files[0]!)
  const expectIssue = async (reason: string) => {
    const result = await inspect()
    expect(result).toMatchObject({ put_sent: false, items: [{
      status: 'not_covered', scope_feedback: { kind: reason, grants_approval: false },
    }], scope_recovery: { reason, layer: 'muse_local', paid_provider_decision: 'not_requested',
      grants_approval: false, clarification: 'none_from_this_result' } })
    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain('checked_ref')
    expect(serialized).not.toContain(file)
  }
  const valid = await inspect()
  expect(valid).toMatchObject({ items: [{ status: 'covered' }] })
  await rename(file, file + '.saved')
  await expectIssue('action_record_missing')
  await writeFile(file, '')
  await expectIssue('action_record_inactive')
  await writeFile(file, '0'.repeat(64))
  await expectIssue('action_record_mismatch')
  await rename(file, file + '.different')
  await mkdir(file)
  await expectIssue('action_record_unreadable')
  expect(ask).not.toHaveBeenCalled()
  expect(await fixture.ledger.records()).toHaveLength(0)
  expect(fixture.requests.filter(call => call.method === 'PUT')).toHaveLength(0)
})

it('shows the requested episode budget when inspecting an authorized preview without submitting it', async () => {
  const f = await host({ recorded: false, requireVideoIntent: true, humanRequest: '按定稿剧本制作第9集，每集预算30元' })
  const check = await f.invoke({ method: 'check_video_scope', preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey })
  expect(check.value).toMatchObject({
    put_sent: false,
    items: [{ episode: 9, status: 'covered', requested_episode_video_ceiling_cny: '30.00' }],
  })
  expect(await f.ledger.records()).toHaveLength(0)
  expect(f.requests.filter(call => call.method === 'PUT')).toHaveLength(0)
})

it('explains a compound single-shot repair against its frozen preview without granting payment or requesting confirmation', async () => {
  const f = await host({ recorded: false, requireVideoIntent: true, numberedBoards: true, humanRequest: '只做预览' })
  const ask = vi.fn()
  f.ctx.provide('userQuestions', { ask })
  const prepared = await f.invoke({ method: 'prepare_video', storyboard_id: 110, project_dir: f.root })
  const preview = prepared.value as typeof f.plan
  const request = { preview_path: preview.preview_path, idempotency_key: preview.idempotencyKey }
  f.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text:
    '生成第10集第1镜。用已冻结的修音预览，仅提交分镜卡110这一笔约¥13的返工，核对第10集总额在¥100内。'
    + '受理后根据原单等回片，复验「指定对白」原声、去旧字幕、同版成片和剪映草稿。其他镜头和第11–15集只读，复用原单。' }] }))
  await f.agent.whenIdle()
  const before = f.requests.length, files = await readdir(f.ledger.root, { recursive: true })
  const check = await f.invoke({ method: 'check_video_scope', ...request })
  expect(check.value).toMatchObject({ put_sent: false, items: [{ status: 'not_covered', scope_feedback: {
    kind: 'compound_repair_needs_review', grants_approval: false,
    requested: { episode: 10, pack: 1, storyboard_id: 110, approximate_cost_cny: '13', episode_total_limit_cny: '100' },
    supplied_preview: { idempotency_key: request.idempotency_key, matches_requested_target: true },
    required_evidence: ['original_preview_and_compound_scope_approval', 'episode_total_cost_basis'],
    confirmation: { kind: 'native_exact_preview_question', status: 'not_requested' },
  } }] })
  const submitted = await f.invoke({ method: 'submit_video', ...request })
  expect(submitted.isError).toBe(true)
  expect(JSON.stringify(submitted.content)).toContain('第10集第1镜')
  expect(JSON.stringify(submitted.content)).toContain('110')
  expect(JSON.stringify(submitted.content)).toContain('100')
  expect(f.requests.length).toBe(before)
  expect(await readdir(f.ledger.root, { recursive: true })).toEqual(files)
  expect(await f.ledger.records()).toHaveLength(0)
  expect(await f.store.listAll()).toHaveLength(0)
  expect(ask).not.toHaveBeenCalled()
})

it('keeps a free preview when its scope cannot be inspected and reports unreadable authorization evidence conservatively', async () => {
  const f = await host({ recorded: false, requireVideoIntent: true, humanRequest: '生成第9集' })
  const read = vi.spyOn(nativeVideo, 'readVideoBatchPreviews').mockRejectedValueOnce(new Error('unreadable preview'))
  try {
    const prepared = await f.invoke({ method: 'prepare_video', storyboard_id: 1, project_dir: f.root })
    expect(prepared.value).toMatchObject({ preview_path: f.plan.preview_path, video_submission_scope: { status: 'unavailable' } })
  } finally { read.mockRestore() }
  const pin = join(f.ledger.root, 'video-intent-projects')
  await writeFile(pin, 'unreadable directory')
  const request = { method: 'check_video_scope', preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey }
  expect((await f.invoke(request)).value).toMatchObject({ items: [{ status: 'unavailable' }] })
  const refused = await f.invoke({ ...request, method: 'submit_video' })
  expect(refused.isError).toBe(true)
  expect(JSON.stringify(refused.content)).not.toContain('暂停受阻项的付费操作')
  expect(f.requests.filter(call => call.method === 'PUT')).toHaveLength(0)
})

it('leaves non-enforcing deployments on their existing free preparation contract', async () => {
  const f = await host({ recorded: false })
  const prepared = await f.invoke({ method: 'prepare_video', storyboard_id: 1, project_dir: f.root })
  expect(prepared.value).not.toHaveProperty('video_submission_scope')
  const check = await f.invoke({ method: 'check_video_scope', preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey })
  expect(check.isError).toBe(true)
})

it.each(['submit_video', 'submit_video_batch', 'generate'])('keeps real manual binding instructions out of paid %s dispatch', async (method) => {
  const f = await host({ recorded: false, requireVideoIntent: true, humanRequest: '这次只绑定素材，不提交视频' })
  const item = { preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey }
  const ask = vi.fn()
  f.ctx.provide('userQuestions', { ask })
  const result = await f.invoke(method === 'submit_video_batch' ? { method, video_previews: [item] } : { method, ...item })
  expect(ask).not.toHaveBeenCalled()
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result.content)).toContain('没有覆盖')
  expect(await f.ledger.records()).toHaveLength(0)
  expect(await f.store.listAll()).toHaveLength(0)
  expect(f.requests.filter(call => call.method === 'PUT')).toEqual([])
})

it.each([
  ['把这部50集剧从头到尾做完', undefined, [1, 25, 49, 50]],
  ['把这部剧全部做完', 50, [1, 25, 49, 50]],
  ['把这部剧全自动做完', 50, [1, 25, 49, 50]],
  ['把这部剧做成整部成片', 50, [1, 25, 49, 50]],
  ['帮我构思怎么把这部剧做成整部成片', 50, []],
  ['给这部剧写大纲', 50, []],
  ['把这部五十集剧从头到尾做完，但先做五集', 50, [1, 5]],
  ['把这部剧全部做完', undefined, []],
] as const)('preserves the whole-series or first-batch boundary across ordinary progress and restart: %s', async (text, total, yes) => {
  const f = await host({ requireVideoIntent: true, recorded: false, numberedBoards: true, humanRequest: text,
    ...(total ? { sourceEpisodes: total } : {}) })
  const expected = new Set<number>(yes)
  const say = async (message: string) => {
    f.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: message }] }))
    await f.agent.whenIdle()
  }
  await say('目前进度如何？')
  const ids = expected.has(5) ? [1, 5, 6, 25, 49, 50, 51] : [1, 25, 49, 50, 51]
  for (const episode of ids) {
    const prepared = await f.invoke({ method: 'prepare_video', storyboard_id: episode + 100, project_dir: f.root })
    const plan = prepared.value as typeof f.plan
    const result = await f.invoke({ method: 'submit_video', preview_path: plan.preview_path, idempotency_key: plan.idempotencyKey })
    expect(result.isError, `episode ${episode} ${JSON.stringify(result.content)}`).toBe(!expected.has(episode))
  }
  expect(f.requests.filter(r => r.method === 'PUT')).toHaveLength(expected.size)
  await f.ctx.sessions.flush(f.agent.session)
  const open = await f.ctx.sessionPersistence.open(f.agent.session.id, 'read')
  try {
    const restored = (await open.read()).events.reduce<ReturnType<typeof paidVideoIntent.stateSchema.parse>>(
      (s, ev) => paidVideoIntent.apply(s, ev), paidVideoIntent.init(open.header, open.inheritedEventCount))
    const check = (episode: number, scriptId = f.board.scriptId) => assertPaidVideoIntent(f.ctx, { stateOf: () => restored }, f.agent,
      { projectDir: f.root, scriptId, episode }, f.ledger.root)
    await expect(check(51)).rejects.toThrow()
    if (expected.has(50)) {
      await expect(check(50)).resolves.toBeUndefined()
      await expect(check(50, f.board.scriptId + 1)).rejects.toThrow('项目绑定已改变')
    }
  } finally { await open.close() }
  await say('先不动')
  const item = await f.invoke({ method: 'prepare_video', storyboard_id: 130, project_dir: f.root })
  const plan = item.value as typeof f.plan
  expect((await f.invoke({ method: 'submit_video', preview_path: plan.preview_path, idempotency_key: plan.idempotencyKey })).isError).toBe(true)
  expect(f.requests.filter(r => r.method === 'PUT')).toHaveLength(expected.size)
})

it('submits a parallel episode list after a progress query without filling gaps in the list', async () => {
  const f = await host({ requireVideoIntent: true, recorded: false, numberedBoards: true, humanRequest: '生成第4集、第7集 并行处理' })
  f.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '目前进度如何？' }] }))
  await f.agent.whenIdle()
  for (const episode of [4, 5, 6, 7]) {
    const prepared = await f.invoke({ method: 'prepare_video', storyboard_id: 100 + episode, project_dir: f.root })
    expect(prepared.isError, JSON.stringify(prepared.content)).toBe(false)
    const plan = prepared.value as typeof f.plan
    const result = await f.invoke({ method: 'submit_video', preview_path: plan.preview_path, idempotency_key: plan.idempotencyKey })
    expect(result.isError, `episode ${episode}: ${JSON.stringify(result.content)}`).toBe(episode === 5 || episode === 6)
  }
  expect(f.requests.filter(call => call.method === 'PUT')).toHaveLength(2)
})

// Each submitted episode writes its own watch and budget records.
const fullSeriesTimeout = Math.max(60_000, parseCoverageTestTimeout(process.env[COVERAGE_TEST_TIMEOUT_ENV]) ?? 0)
it('submits each of the fifty explicitly requested source episodes once and leaves episode 51 untouched', async () => {
  const f = await host({ requireVideoIntent: true, recorded: false, numberedBoards: true, sourceEpisodes: 50,
    humanRequest: '按定稿剧本制作第 1 至 50 集并交付' })
  await writeFile(join(f.ledger.root, 'authorization.json'), JSON.stringify({ version: 1,
    projects: { [f.board.scriptId]: { limit: '100', unit: 'CNY', estimates: { storyboard_native_submit: '1' } } } }))
  const written = () => f.requests.filter(r => r.method === 'PUT').length
  for (let episode = 1; episode <= 51; episode++) {
    const prepared = await f.invoke({ method: 'prepare_video', storyboard_id: 100 + episode, project_dir: f.root })
    const plan = prepared.value as typeof f.plan
    const input = { method: 'submit_video', preview_path: plan.preview_path, idempotency_key: plan.idempotencyKey }
    const result = await f.invoke(input)
    expect(result.isError, `episode ${episode}`).toBe(episode === 51)
    expect(written()).toBe(Math.min(episode, 50))
    if (episode === 50) {
      expect((await f.invoke(input)).isError).toBe(false)
      expect(written()).toBe(50)
    }
  }
}, fullSeriesTimeout)

it('executes a trial, recovers its original receipt and switches only one pack without asking for a password', async () => {
  const fixture = await host({ requireVideoIntent: true, recorded: false, loopback: true,
    humanRequest: '先生成ep9-p1给我看看', sharedCanvas: true, videoBatchMaxItems: 3 })
  const say = async (text: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const one = await freezeForSubmit(fixture, 1)
  const two = await freezeForSubmit(fixture, 2)
  const next = await freezeForSubmit(fixture, 201)
  const submit = (item: typeof one) => fixture.invoke({ method: 'submit_video', ...item })
  const scopes = async () => (await fixture.invoke({ method: 'check_video_scope', video_previews: [one, two, next] })).value
  await say('进度怎么样？')
  expect(await scopes()).toMatchObject({ items: [{ status: 'covered' }, { status: 'not_covered' }, { status: 'not_covered' }] })
  expect((await submit(two)).isError).toBe(true)
  await say('生成剧变项目 2708 的 EP09-P01（storyboard 1），按现有预览与指纹提交，只做这一条')
  expect((await submit(one)).isError).toBe(false)
  await say('再重试一次')
  await submit(one)
  expect(fixture.paidWrites).toEqual([1])
  await say('换 EP09-P02')
  expect(await scopes()).toMatchObject({ items: [{ status: 'not_covered' }, { status: 'covered' }, { status: 'not_covered' }] })
  expect((await submit(two)).isError).toBe(false)
  await say('先暂停')
  await say('继续')
  expect(await scopes()).toMatchObject({ items: [{ status: 'not_covered' }, { status: 'not_covered' }, { status: 'not_covered' }] })
  expect(fixture.paidWrites).toEqual([1, 2])
}, 60_000)

it('bounds a compound order under the ledger lock without changing the project budget', async () => {
  const fixture = await host({ requireVideoIntent: true, recorded: false, loopback: true, numberedBoards: true,
    humanRequest: '生成第 6 集到第 8 集的视频，沿用当前 doubao-seedance-2-0-260128 / 720p 设置，授权额度 2 元。', videoBatchMaxItems: 4 })
  const items: Awaited<ReturnType<typeof freezeForSubmit>>[] = []
  for (const id of [106, 107, 108, 109]) items.push(await freezeForSubmit(fixture, id))
  const batch = (from: number, to: number) => fixture.invoke({ method: 'submit_video_batch', video_previews: items.slice(from, to) })
  expect((await batch(0, 3)).isError).toBe(true)
  expect(fixture.paidWrites).toEqual([])
  const sent = await batch(0, 2)
  expect(sent.isError, JSON.stringify(sent.content)).toBe(false)
  await batch(0, 2)
  expect((await batch(2, 3)).isError).toBe(true)
  expect((await batch(3, 4)).isError).toBe(true)
  expect(fixture.paidWrites.toSorted()).toEqual([106, 107])
  expect(await readFile(join(fixture.ledger.root, 'authorization.json'), 'utf8')).toContain('"limit":"10"')
}, 60_000)

type PricedPreview = Awaited<ReturnType<typeof freezeForSubmit>> & { estimated_cost_cny: string; estimate_basis: string }

it('freezes the named file at request time, rejects substitutions and confirms one complete manifest once', async () => {
  const fixture = await host({ requireVideoIntent: true, recorded: false, loopback: true, numberedBoards: true,
    humanRequest: '先只准备', videoBatchMaxItems: 40 })
  const ask = vi.fn(async () => ({ answers: [{ selected: ['提交以上分镜生成视频（计费）'] }] }))
  fixture.ctx.provide('userQuestions', { ask })
  const plans: PricedPreview[] = []
  for (let id = 101; id <= 137; id++) {
    plans.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '1.00', estimate_basis: 'One per board' })
  }
  const path = join(fixture.root, '_frozen_37.json')
  const contents = JSON.stringify({ video_previews: plans })
  const say = async (limit: number) => {
    const text = '「在 2708 按 _frozen_37.json 提交这 37 张，模型 doubao-seedance-2-0-260128/720p，上限 ' + String(limit) + '」'
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const submit = (items: typeof plans) => fixture.invoke({ method: 'submit_video_batch', video_previews: items })
  await say(39)
  await writeFile(path, contents)
  expect((await submit(plans)).isError).toBe(true)
  await say(39)
  await writeFile(path, contents + ' ')
  expect((await submit(plans)).isError).toBe(true)
  await writeFile(path, contents)
  await say(36)
  expect((await submit(plans)).isError).toBe(true)
  await say(39)
  expect((await submit(plans.slice(1))).isError).toBe(true)
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.paidWrites).toEqual([])
  await writeFile(join(fixture.ledger.root, 'authorization.json'), JSON.stringify({ version: 1,
    projects: { [fixture.board.scriptId]: { limit: '40', unit: 'CNY', estimates: { storyboard_native_submit: '1' } } } }))
  const sent = await submit(plans)
  expect(sent.isError, JSON.stringify(sent.content).slice(0, 500)).toBe(false)
  await submit(plans)
  expect(ask).toHaveBeenCalledTimes(1)
  expect(fixture.paidWrites.toSorted()).toEqual(plans.map((_, index) => index + 101))
}, 120_000)

it.each([
  '生成第2、5、8集的缺包', '请生成第2、5、8集的缺失包',
])('proposes only the missing cards on the named non-contiguous episodes: %s', async (humanRequest) => {
  const fixture = await host({ requireVideoIntent: true, recorded: false, loopback: true, numberedBoards: true,
    humanRequest, videoBatchMaxItems: 4 })
  const ask = vi.fn(async () => ({ answers: [{ selected: ['提交以上分镜生成视频（计费）'] }] }))
  fixture.ctx.provide('userQuestions', { ask })
  const plans: PricedPreview[] = []
  for (const id of [102, 105, 108, 103]) {
    plans.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '1.00', estimate_basis: 'One per board' })
  }
  const submit = (count: number) => fixture.invoke({ method: 'submit_video_batch', video_previews: plans.slice(0, count) })
  expect((await submit(4)).isError).toBe(true)
  expect((await submit(2)).isError).toBe(true)
  expect(fixture.paidWrites).toEqual([])
  expect(ask).not.toHaveBeenCalled()
  const sent = await submit(3)
  expect(sent.isError, JSON.stringify(sent.content).slice(0, 500)).toBe(false)
  await submit(3)
  expect(fixture.paidWrites.toSorted()).toEqual([102, 105, 108])
  expect(ask).toHaveBeenCalledTimes(1)
}, 60_000)

it.each([
  '只生成第2、5、8集的缺包清单', '提交第2、5、8集的缺失包报价',
  '只看第5集预览，后面先别做', '先看一下第5集，满意了再提交', '先生成第5集看效果，后面不做，等我确认后再提交',
])('does not offer or charge for informational or conditional requests: %s', async (humanRequest) => {
  const fixture = await host({ requireVideoIntent: true, recorded: false, loopback: true, numberedBoards: true, humanRequest })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const preview = await freezeForSubmit(fixture, 105)
  const result = await fixture.invoke({ method: 'submit_video', ...preview, estimated_cost_cny: '1.00', estimate_basis: 'One per board' })
  expect(result.isError).toBe(true)
  expect(fixture.paidWrites).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

async function freezeForSubmit(f: Awaited<ReturnType<typeof host>>, storyboardId: number) {
  const reply = await f.invoke({ method: 'prepare_video', storyboard_id: storyboardId, project_dir: f.root })
  expect(reply.isError, JSON.stringify(reply.content)).toBe(false)
  const plan = reply.value as typeof f.plan
  return { preview_path: plan.preview_path, idempotency_key: plan.idempotencyKey }
}

function queuePreviewReview(fixture: Awaited<ReturnType<typeof host>>,
  responses: ConstructorParameters<typeof MockAdapter>[0], id: number, show = true, extraPath?: string) {
  let frozen: Awaited<ReturnType<typeof freezeForSubmit>> | undefined
  responses.push(toolCallResponse('review-prepare', 'jubian_storyboard',
    { method: 'prepare_video', storyboard_id: id, project_dir: fixture.root }), (options) => {
    const response = options.messages.findLast(message => message.role === 'tool')
    if (!response) throw new Error('Fixture expected a native prepared result')
    const plan = returnedPayload(response) as typeof fixture.plan
    frozen = { preview_path: plan.preview_path, idempotency_key: plan.idempotencyKey }
    const files = [{ path: frozen.preview_path, description: '免费待审预览' }]
    if (extraPath) files.push({ path: extraPath, description: '另一份待审预览' })
    return show ? toolCallResponse('review-show', 'present', { files })
      : textResponse('已准备文件，未展示。')
  })
  if (show) responses.push(textResponse('只展示免费待审预览。'))
  return () => {
    if (!frozen) throw new Error('Fixture did not prepare the original preview')
    return frozen
  }
}

it.each([
  '提交分镜卡1、201、202、106、107',
  '提交分镜卡1\r\n提交分镜卡201\r\n提交分镜卡202\r\n提交分镜卡106\r\n提交分镜卡107',
])('submits only the five cards named in one operator message: %s', async (humanRequest) => {
  const f = await host({ recorded: false, requireVideoIntent: true, numberedBoards: true, sharedCanvas: true,
    videoBatchMaxItems: 5, humanRequest: '先准备预览，不要提交' })
  const ask = vi.fn()
  f.ctx.provide('userQuestions', { ask })
  const requested = [1, 201, 202, 106, 107]
  const previews: Array<Awaited<ReturnType<typeof freezeForSubmit>>> = []
  for (const id of requested) previews.push(await freezeForSubmit(f, id))
  const unlisted = await freezeForSubmit(f, 2)
  const submit = (items: typeof previews) => f.invoke({ method: 'submit_video_batch', video_previews: items })
  const paidWrites = () => f.requests.filter(request => request.method === 'PUT').length
  expect((await submit(previews)).isError).toBe(true)
  expect(paidWrites()).toBe(0)
  f.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: humanRequest }] }))
  await f.agent.whenIdle()
  const mixed = await submit([...previews.slice(0, 4), unlisted])
  expect(mixed.isError).toBe(true)
  expect(paidWrites()).toBe(0)
  expect(await f.ledger.records()).toHaveLength(0)

  const sent = await submit(previews)
  expect(sent.isError, JSON.stringify(sent.content)).toBe(false)
  expect(sent.value, JSON.stringify(sent.content)).toMatchObject({
    results: previews.map(item => ({ idempotency_key: item.idempotency_key, put_sent: true })),
  })
  expect(paidWrites()).toBe(5)
  const replay = await submit(previews)
  expect(replay.isError, JSON.stringify(replay.content)).toBe(false)
  expect(paidWrites()).toBe(5)
  expect((await f.ledger.records()).map(item => item.idempotency_key).sort()).toEqual(previews.map(item => item.idempotency_key).sort())
  expect(ask).not.toHaveBeenCalled()
}, 60_000)

it.each([
  { choice: '提交以上分镜生成视频（计费）', budget: '10', writes: 4 },
  { choice: '仅保留预览', budget: '10', writes: 0 },
  { choice: '提交以上分镜生成视频（计费）', budget: '2', writes: 0 },
])('confirms the four edited cards once, honoring $choice and project budget $budget', async ({ choice, budget, writes }) => {
  const f = await host({ recorded: false, requireVideoIntent: true, numberedBoards: true,
    videoBatchMaxItems: 8, humanRequest: '改好的四张卡生成视频' })
  await writeFile(join(f.ledger.root, 'authorization.json'), JSON.stringify({ version: 1,
    projects: { [f.board.scriptId]: { limit: budget, unit: 'CNY', estimates: { storyboard_native_submit: '1' } } } }))
  const ask = vi.fn(async (_input: { questions: readonly { question: string }[] }) => ({ answers: [{ selected: [choice] }] }))
  f.ctx.provide('userQuestions', { ask })
  const plans: Array<Awaited<ReturnType<typeof freezeForSubmit>>> = []
  for (const id of [101, 102, 103, 104, 105, 106, 107, 108]) plans.push(await freezeForSubmit(f, id))
  const submit = (items: typeof plans) => f.invoke({ method: 'submit_video_batch',
    video_previews: items.map(item => ({ ...item, estimated_cost_cny: '1.00', estimate_basis: 'Fixture price per card' })) })
  const paidWrites = () => f.requests.filter(request => request.method === 'PUT').length
  const requested = plans.slice(0, 4)
  for (const partial of [plans.slice(0, 1), plans.slice(0, 3), plans.slice(0, 5)]) {
    const blocked = await submit(partial)
    expect(blocked.isError).toBe(true)
    expect(JSON.stringify(blocked.content)).toContain('整批')
  }
  expect(ask).not.toHaveBeenCalled()
  expect(paidWrites()).toBe(0)
  const first = await submit(requested)
  if (budget === '2') {
    expect(first.isError).toBe(true)
    expect(JSON.stringify(first.content)).toContain('差额 2.00 元')
    expect((await submit(requested)).isError).toBe(true)
    expect((await submit(plans.slice(4))).isError).toBe(true)
    expect(ask).not.toHaveBeenCalled()
    expect(paidWrites()).toBe(0)
    for (const preview of requested) expect(JSON.parse(await readFile(preview.preview_path, 'utf8'))).toBeTruthy()
    return
  }
  if (writes) expect(first.isError, JSON.stringify(first.content)).toBe(false)
  expect(ask).toHaveBeenCalledTimes(1)
  const questions = ask.mock.calls[0]![0].questions
  expect(questions).toHaveLength(1)
  const message = questions[0]!.question
  for (const id of [101, 102, 103, 104]) expect(message).toContain(`分镜卡 ${id}`)
  expect(message).toContain('预估合计 ¥4.00')
  expect(paidWrites()).toBe(writes)
  await submit(requested)
  if (writes) {
    const mixed = await submit([plans[0]!, plans[4]!])
    expect(mixed.value).toHaveProperty('next', expect.stringContaining('105'))
    expect(mixed.value).toMatchObject({ results: [{ put_sent: false }, { put_sent: false, recorded: false }] })
  }
  await submit(plans.slice(4))
  expect(ask).toHaveBeenCalledTimes(1)
  expect(paidWrites()).toBe(writes)
  for (const preview of requested) expect(JSON.parse(await readFile(preview.preview_path, 'utf8'))).toBeTruthy()
}, 60_000)

it('authorizes only already prepared original previews in a shared provider canvas', async () => {
  const f = await host({ requireVideoIntent: true, recorded: false, sharedCanvas: true,
    humanRequest: '在第五集容器建后面几集的卡，建好告诉我' })
  const say = async (text: string) => {
    f.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await f.agent.whenIdle()
  }
  const prepare = async (id: number, method = 'prepare_video') => {
    const reply = await f.invoke({ method, storyboard_id: id, project_dir: f.root })
    expect(reply.isError, JSON.stringify(reply.content)).toBe(false)
    const frozen = reply.value as typeof f.plan
    return { preview_path: frozen.preview_path, idempotency_key: frozen.idempotencyKey }
  }
  const make = async (plan: Awaited<ReturnType<typeof prepare>>) => f.invoke({ method: 'submit_video', ...plan })
  const old = await prepare(201)
  expect((await make(old)).isError).toBe(true)
  await say('先预览，再报价')
  const eligible = await prepare(203, 'generate')
  expect((await make(eligible)).isError).toBe(true)
  await say('预览好的卡可以提交')
  const later = await prepare(202)
  for (const disallowed of [old, later]) {
    const result = await make(disallowed)
    expect(JSON.stringify(result.content)).toContain('不在用户本轮批准')
  }
  expect((await f.invoke({ method: 'submit_video_batch', video_previews: [eligible, later] })).isError).toBe(true)
  expect(f.requests.filter(r => r.method === 'PUT')).toHaveLength(0)
  const posted = await make(eligible)
  expect(posted.isError, JSON.stringify(posted.content)).toBe(false)
  await say('先不动')
  const unnamed = await prepare(204)
  expect((await make(later)).isError).toBe(true)
  await say('做第五集')
  expect((await make(unnamed)).isError).toBe(true)
  expect((await make(later)).isError).toBe(true)
  await say('先跑26p2')
  expect((await make(old)).isError).toBe(true)
  expect((await make(unnamed)).isError).toBe(true)
  expect((await make(later)).isError).toBe(false)
  expect(f.requests.filter(r => r.method === 'PUT')).toHaveLength(2)
})

it('submits a scoped human production request once and only reads it after a later binding-only request', async () => {
  const f = await host({ recorded: false, requireVideoIntent: true, humanRequest: '将第9集生出来，并导出剪映草稿' })
  const item = { preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey }
  const ask = vi.fn()
  f.ctx.provide('userQuestions', { ask })
  expect((await f.invoke({ method: 'generate', ...item })).isError).toBe(false)
  expect(ask).not.toHaveBeenCalled()
  f.agent.followup(createUserMessage({ content: [{ type: 'text', text: '批量把未绑定好的卡绑好' }], source: { kind: 'user' } }))
  await f.agent.whenIdle()
  const next = await f.invoke({ method: 'prepare_video', storyboard_id: 2, project_dir: f.root })
  const plan = next.value as typeof f.plan
  expect((await f.invoke({ method: 'submit_video', preview_path: plan.preview_path, idempotency_key: plan.idempotencyKey })).isError).toBe(true)
  expect((await f.invoke({ method: 'submit_video', ...item })).isError).toBe(false)
  expect(f.requests.filter(call => call.method === 'PUT')).toHaveLength(1)
})

it.each([true, false])('reviews a quoted pack interval once, only with a complete frozen set (approve: %s)', async (approved) => {
  const fixture = await host({ loopback: true, recorded: false, requireVideoIntent: true, sharedCanvas: true,
    videoBatchMaxItems: 4, humanRequest: '生成第39集P1', canvasTitles: {
      201: 'EP39-P1', 202: 'EP39-P2', 203: 'EP39-P3', 204: 'EP39-P2-v2' } })
  const ask = vi.fn(async () => ({ answers: [{ selected: [approved ? '提交以上分镜生成视频（计费）' : '仅保留预览'] }] }))
  fixture.ctx.provide('userQuestions', { ask })
  const [outside, second, third, revised] = await Promise.all([201, 202, 203, 204].map(id => freezeForSubmit(fixture, id)))
  fixture.agent.followup(createUserMessage({ content: [{ type: 'text', text: '「生成第39集P2到P3」' }], source: { kind: 'user' } }))
  await fixture.agent.whenIdle()
  const check = await fixture.invoke({ method: 'check_video_scope', video_previews: [outside, second, third] })
  expect(check.value).toMatchObject({ put_sent: false, items: [
    { status: 'not_covered' }, { status: 'needs_confirmation' }, { status: 'needs_confirmation' }] })
  const batch = (...items: (typeof second)[]) => fixture.invoke({ method: 'submit_video_batch', video_previews: items })
  await batch(second)
  await batch(outside, third)
  await batch(second, revised)
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.paidWrites).toEqual([])
  await batch(second, third)
  await batch(second, third)
  expect(ask).toHaveBeenCalledTimes(1)
  expect(fixture.paidWrites.slice().sort()).toEqual(approved ? [202, 203] : [])
})

it('moves between packs on the first message and restricts frozen batch writes to the new interval', async () => {
  const fixture = await host({ loopback: true, recorded: false, requireVideoIntent: true, sharedCanvas: true,
    videoBatchMaxItems: 4, humanRequest: '生成第39集P1', canvasTitles: {
      201: 'EP39-P1', 202: 'EP39-P2', 203: 'EP39-P8-v2', 204: 'EP40-P2' } })
  const [first, second, eighth, foreign] = await Promise.all([201, 202, 203, 204].map(id => freezeForSubmit(fixture, id)))
  const check = async (text: string, allowed: number[]) => {
    fixture.agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
    await fixture.agent.whenIdle()
    const result = await fixture.invoke({ method: 'check_video_scope', video_previews: [first, second, eighth, foreign] })
    expect(result.value).toMatchObject({ put_sent: false, items: [201, 202, 203, 204].map(id =>
      ({ storyboard_id: id, status: allowed.includes(id) ? 'covered' : 'not_covered' })) })
  }
  await check('生成第39集P2', [202])
  await check('生成第39集P2到P8', [202, 203])
  await check('进度怎么样了？', [202, 203])
  const batch = (...items: (typeof first)[]) => fixture.invoke({ method: 'submit_video_batch', video_previews: items })
  expect((await batch(second, foreign)).isError).toBe(true)
  expect(fixture.paidWrites).toEqual([])
  await batch(second, eighth)
  await batch(second, eighth)
  expect(fixture.paidWrites.slice().sort()).toEqual([202, 203])
  await check('暂停', [])
})

const sceneTitles = [
  'EP01-P1 场1-2 庭院清晨', 'EP01-P2 场1-5 晨起独白', 'EP01-P3 场1-3 庭院中远镜（众人集合）',
  'EP01-P4 场1-3 早市的街道（摊贩甲/主角/摊贩乙/远镜）', 'EP01-P5 场1-1 街道近景·众人散去',
  'EP01-P6 场1-1 车站远景·人群中', 'EP01-P7 场1-3 河边夜景·桥头边', 'EP01-P8 场1-3 清晨桥边对话',
  'EP01-P9 场1-3 马车的背影·出城', 'EP01-P10 场1-4 尾声·夕阳下远镜',
]

it.each([sceneTitles[1], 'EP01-P2 廊下独白'])('requires both provider episode axes for %s', (storyboardName) => {
  expect(nativeVideo.previewEpisode({ storyboardName, episodeId: 9 })).toEqual({ episode: null })
  expect(nativeVideo.previewEpisode({ storyboardName, episodeCount: 1 })).toEqual({ episode: null })
  expect(nativeVideo.previewEpisode({ storyboardName, episodeId: 9, episodeCount: 2 })).toEqual({ episode: null })
  expect(nativeVideo.previewEpisode({ storyboardName, episodeId: 9, episodeCount: 1 })).toEqual({ episode: 1, pack: 2 })
})

it.each(['廊下独白', 'EP01-P2 第二集廊下独白', 'EP01-P2 廊下EP02-P2'])('leaves %s unresolved', (storyboardName) => {
  expect(nativeVideo.previewEpisode({ storyboardName, episodeId: 9, episodeCount: 1 })).toEqual({ episode: null })
})

it('rejects two scene-labelled variants of the same pack before dispatch', async () => {
  const fixture = await host({ loopback: true, recorded: false, requireVideoIntent: true, sharedCanvas: true,
    humanRequest: '生成第1集', canvasEpisode: { episodeId: 9, episodeCount: 1 },
    canvasTitles: { 201: 'EP01-P2 场1-5 庭院', 202: 'EP01-P02 场1-3 庭院·近景' } })
  const previews = await Promise.all([201, 202].map(id => freezeForSubmit(fixture, id)))
  const result = await fixture.invoke({ method: 'submit_video_batch', video_previews: previews })
  expect(result.isError).toBe(true)
  expect(fixture.paidWrites).toEqual([])
})

it.each(sceneTitles)('submits a scene-labelled pack idempotently: %s', async (title) => {
  const fixture = await host({ loopback: true, recorded: false, requireVideoIntent: true, sharedCanvas: true,
    humanRequest: '生成第一集', canvasEpisode: { episodeId: 9, episodeCount: 1 }, canvasTitles: { 201: title } })
  const preview = await freezeForSubmit(fixture, 201)
  const check = await fixture.invoke({ method: 'check_video_scope', video_previews: [preview] })
  expect(check.value).toMatchObject({ items: [{ episode: 1, status: 'covered' }] })
  await fixture.invoke({ method: 'submit_video', ...preview })
  await fixture.invoke({ method: 'submit_video', ...preview })
  expect(fixture.paidWrites).toEqual([201])
})

it('resolves the whole scene-labelled episode after a progress question', async () => {
  const canvasTitles = Object.fromEntries(sceneTitles.map((title, index) => [201 + index, title]))
  const fixture = await host({ loopback: true, recorded: false, requireVideoIntent: true, sharedCanvas: true,
    videoBatchMaxItems: 10, humanRequest: '你先给我做第一集', referenceModel: true,
    canvasEpisode: { episodeId: 9, episodeCount: 1 }, canvasTitles })
  const ids = Object.keys(canvasTitles).map(Number)
  const previews = await Promise.all(ids.map(id => freezeForSubmit(fixture, id)))
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '进度怎么样' }] }))
  await fixture.agent.whenIdle()
  const check = await fixture.invoke({ method: 'check_video_scope', video_previews: previews })
  expect(check.value).toMatchObject({ items: ids.map(() => ({ episode: 1, status: 'covered' })) })
  expect(fixture.paidWrites).toEqual([])
  await fixture.invoke({ method: 'submit_video_batch', video_previews: previews })
  await fixture.invoke({ method: 'submit_video_batch', video_previews: previews })
  expect(fixture.paidWrites.toSorted((left, right) => left - right)).toEqual(ids)
})

it.each([
  ['生成第一集', 'EP01-P2 场1-5 第二集'],
  ['生成第一集', 'EP01-P2 场1-5 第三包'],
  ['生成第二集', 'EP02-P2 场1-5 庭院'],
  ['生成第一集', 'EP01-P2 场1-5 庭院、P3'],
  ['生成第一集', 'EP01-P0 场1-5 庭院'],
  ['生成第一集', 'EP02-P2 场1-5 庭院'],
  ['生成第一集', 'EP01-P2 场1-5 庭院 EP02-P3'],
  ['生成第1集多少钱？', 'EP01-P2 场1-5 庭院'],
  ['能不能自动生成视频？', 'EP01-P2 场1-5 庭院'],
])('does not infer consent from a scene title: %s / %s', async (humanRequest, title) => {
  const fixture = await host({ loopback: true, recorded: false, requireVideoIntent: true, sharedCanvas: true,
    humanRequest, canvasEpisode: { episodeId: 9, episodeCount: 1 }, canvasTitles: { 201: title } })
  const preview = await freezeForSubmit(fixture, 201)
  const reply = await fixture.invoke({ method: 'submit_video', ...preview })
  expect(reply.isError).toBe(true)
  expect(fixture.paidWrites).toEqual([])
})

it('submits revised packs once within the requested interval, never by the shared canvas number', async () => {
  const fixture = await host({ loopback: true, recorded: false, requireVideoIntent: true, sharedCanvas: true,
    videoBatchMaxItems: 4, humanRequest: '生成第 51–56 集', canvasTitles: { 201: 'EP51-P07-v4', 202: 'EP52-r2-P1', 203: 'EP57-P01-v2' } })
  const [first, second, outside, unknown] = await Promise.all([201, 202, 203, 204].map(id => freezeForSubmit(fixture, id)))
  const check = await fixture.invoke({ method: 'check_video_scope', video_previews: [first, second, outside, unknown] })
  expect(check.value).toMatchObject({ put_sent: false, items: [
    { episode: 51, status: 'covered' }, { episode: 52, status: 'covered' },
    { episode: 57, status: 'not_covered' }, { episode: null, status: 'not_covered' },
  ] })
  expect(JSON.stringify(check.value)).toContain('卡名')
  const submit = (...previews: (typeof first)[]) => fixture.invoke({ method: 'submit_video_batch', video_previews: previews })
  expect((await submit(first, outside)).isError).toBe(true)
  expect(fixture.paidWrites).toEqual([])
  expect((await submit(first, second)).isError).toBe(false)
  await submit(first, second)
  expect(fixture.paidWrites.sort((left, right) => left - right)).toEqual([201, 202])
})

it('keeps the first submitted revision pinned across independent calls and rejects changed card identities', async () => {
  const fixture = await host({ loopback: true, recorded: false, requireVideoIntent: true, sharedCanvas: true,
    videoBatchMaxItems: 4, humanRequest: '生成第4集P1到P2', canvasTitles: {
      201: 'EP04-P1R', 202: 'EP04-P02-FIX', 203: 'EP04-P1', 204: 'EP04-P1R-other' } })
  const plans = await Promise.all([201, 202, 203, 204].map(id => freezeForSubmit(fixture, id)))
  const batch = await fixture.invoke({ method: 'submit_video_batch', video_previews: plans.slice(0, 2) })
  expect(batch.isError, JSON.stringify(batch.content).slice(0, 500)).toBe(false)
  const scopes = await fixture.invoke({ method: 'check_video_scope', video_previews: plans })
  expect(scopes.value).toMatchObject({ items: [
    { status: 'covered' }, { status: 'covered' }, { status: 'not_covered' }, { status: 'not_covered' },
  ] })
  expect((await fixture.invoke({ method: 'submit_video', ...plans[2] })).isError).toBe(true)
  expect(fixture.paidWrites.toSorted()).toEqual([201, 202])
})

it.each([['EP01-P1', 'EP01-v2-P1'], ['EP01-P01-r2', 'ep1_p1_V3'], ['EP01-v2-P1', '第1集第1镜'],
  ['EP01-P1R', 'EP01-P01-FIX']])(
  'rejects sibling versions %s and %s before sending any part of the batch', async (original, revised) => {
    const fixture = await host({ loopback: true, recorded: false, requireVideoIntent: true, sharedCanvas: true,
      videoBatchMaxItems: 3, humanRequest: '生成第1集', canvasTitles: { 201: original, 202: revised, 203: 'EP01-v2-P2' } })
    const [first, second, other] = await Promise.all([201, 202, 203].map(id => freezeForSubmit(fixture, id)))
    const mixed = await fixture.invoke({ method: 'submit_video_batch', video_previews: [other, first, second] })
    expect(mixed.isError).toBe(true)
    expect(JSON.stringify(mixed.content)).toContain('多版候选')
    expect(fixture.paidWrites).toEqual([])
    expect(await fixture.ledger.records()).toHaveLength(0)
    expect(await fixture.store.listAll()).toHaveLength(0)
    const selected = await fixture.invoke({ method: 'submit_video', ...second })
    expect(selected.isError, JSON.stringify(selected.content)).toBe(false)
    expect(fixture.paidWrites).toEqual([202])
  })

it('sends one paid write across simultaneous submissions and a later replay of the same preview', async () => {
  const f = await host({ loopback: true, recorded: false, requireVideoIntent: true, humanRequest: '只提交第9集看效果' })
  const submit = () => f.invoke({ method: 'submit_video', preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey })
  const attempts = await Promise.all([submit(), submit()])
  expect(attempts.some(result => !result.isError)).toBe(true)
  expect(f.paidWrites).toEqual([1])
  await submit()
  expect(f.paidWrites).toEqual([1])
  expect(await f.ledger.records()).toHaveLength(1)
})

it('checks a managed project after a wording question and submits only the last episode once', async () => {
  const fixture = await host({ requireVideoIntent: true, recorded: false, nestedProject: 'managed', parentSession: true,
    loopback: true, numberedBoards: true, humanRequest: '生成第1集' })
  for (const text of ['生成第2集', '我这样说可以吗？谢谢', '到哪一步了？', 'How is it going?',
    '不打断你，问一下进度', '现在做到哪了', '还有几集没做完？', '第2集现在做得怎么样了？']) {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  for (const id of [101, 102, 103]) {
    const reply = await fixture.invoke({ method: 'prepare_video', storyboard_id: id, project_dir: fixture.project })
    const plan = reply.value as typeof fixture.plan
    const item = { preview_path: plan.preview_path, idempotency_key: plan.idempotencyKey }
    expect((await fixture.invoke({ method: 'check_video_scope', ...item })).value)
      .toMatchObject({ items: [{ status: id === 102 ? 'covered' : 'not_covered' }], put_sent: false })
    await fixture.invoke({ method: 'submit_video', ...item })
    await fixture.invoke({ method: 'submit_video', ...item })
  }
  expect(fixture.paidWrites).toEqual([102])
})

it.each([
  ['只提交第2集第1包', [201]],
  ['帮忙提交分镜卡201 和 204', [201, 204]],
  ['按1:1复刻第1到3集，先生成第2集看看', [201, 202, 203]],
] as const)('dispatches only the selected previews once for %s', async (humanRequest, expected) => {
  const fixture = await host({ requireVideoIntent: true, recorded: false, nestedProject: 'managed', parentSession: true,
    loopback: true, sharedCanvas: true, humanRequest,
    canvasTitles: { 201: 'EP02-P1', 202: 'EP02-P2', 203: 'EP02-G1', 204: 'EP03-P1' } })
  for (const id of [201, 202, 203, 204]) {
    const reply = await fixture.invoke({ method: 'prepare_video', storyboard_id: id, project_dir: fixture.project })
    const plan = reply.value as typeof fixture.plan
    const item = { preview_path: plan.preview_path, idempotency_key: plan.idempotencyKey }
    const status = expected.some(value => value === id) ? 'covered' : 'not_covered'
    expect((await fixture.invoke({ method: 'check_video_scope', ...item })).value)
      .toMatchObject({ items: [{ status }], put_sent: false })
    await fixture.invoke({ method: 'submit_video', ...item })
    await fixture.invoke({ method: 'submit_video', ...item })
  }
  expect(fixture.paidWrites).toEqual(expected)
})

const scopeCanvas = { recorded: false, requireVideoIntent: true, sharedCanvas: true, loopback: true, videoBatchMaxItems: 3,
  canvasTitles: { 201: 'EP11-P1', 202: 'EP11-P2', 203: 'EP11-P3' } }

async function postProductionFixture() {
  const fixture = await host({ ...scopeCanvas, videoBatchMaxItems: 4, referenceModel: true, humanRequest: '只准备预览，不提交。',
    canvasTitles: { 201: 'EP07-P1', 202: 'EP07-P2', 203: 'EP08-P1', 204: 'EP08-P2' },
    placements: {
      201: { episodeId: 707, episodeCount: 7, sortOrder: 1 }, 202: { episodeId: 707, episodeCount: 7, sortOrder: 2 },
      203: { episodeId: 808, episodeCount: 8, sortOrder: 1 }, 204: { episodeId: 808, episodeCount: 8, sortOrder: 2 },
    } })
  const cards = [201, 202, 203, 204]
  const priced: { card: number; preview: PricedPreview }[] = []
  for (const card of cards) {
    const preview = { ...await freezeForSubmit(fixture, card), estimated_cost_cny: '0.50', estimate_basis: 'fixture' }
    priced.push({ card, preview })
  }
  const say = async (text: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const check = (include: number[]) => fixture.invoke({ method: 'check_video_scope',
    video_previews: priced.map(({ preview }) => preview),
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include, exclude: cards.filter(id => !include.includes(id)) } })
  const submit = (include: number[], actions?: { checked_ref: string }) => fixture.invoke({ method: 'submit_video_batch',
    video_previews: priced.filter(({ card }) => include.includes(card)).map(({ preview }) => preview), ...(actions ? { actions } : {}) })
  const ask = vi.fn(async () => ({ answers: [{ selected: ['仅保留预览'] }] }))
  fixture.ctx.provide('userQuestions', { ask })
  return { fixture, say, check, submit, ask }
}

it.each([
  { text: '先生成第七集的视频，高清那一步我自己负责。' },
  { text: '第7集直接生成视频，我负责后续转高清。' },
  { text: '第7集视频现在就开始生成，后面不需要转高清。' },
  { text: '第7集直接生成视频；第8集只把已有视频转高清。' },
  { text: '第7集按剧本生成视频，第8集我负责转高清。' },
  { text: '帮我做第7集的视频。第8集的成片已经有了，只转高清。' },
  { text: '第八集的旧片只转高清；请制作第七集的视频。' },
  { text: '第七集直接生成视频我负责后续转高清' },
  { text: '按剧本生成第7集的视频；我负责把每个镜头升高清。' },
  { text: '第8集的现有回片由我升高清。第7集请生成视频。' },
  { text: '按剧本生成第7集视频；这批成片转高清交给后期同事。' },
  { text: '直接生成第7集视频；后续我来把所有成片和每个镜头转高清。' },
  { text: '第7集生成视频，本集最多1.00元；我负责后续转高清。' },
  { text: '第7集只生成P2的视频，P1不要做。后期转高清由我负责。', only: [202] },
])('MED-045 dispatches the original production without buying post-production: $text', async ({ text, only = [201, 202] }) => {
  const { fixture, say, check, submit, ask } = await postProductionFixture()
  await say(text)
  const result = (await check(only)).value as { actions?: { checked_ref: string } } | undefined
  expect(result).toMatchObject({ put_sent: false, items: only.map(id => ({ storyboard_id: id, status: 'covered' })) })
  expect(result?.actions?.checked_ref).toMatch(/^[a-f0-9]{64}$/u)
  for (const outside of [[203], [...only, 204]]) {
    expect((await check(outside)).value ?? {}).not.toHaveProperty('actions.checked_ref')
  }
  if (only.length === 1) expect((await check([201])).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([])
  await submit(only, result?.actions)
  await submit(only, result?.actions)
  expect([...fixture.paidWrites].sort((left, right) => left - right)).toEqual(only)
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { steps: ['第7集我自己负责生成，高清环节由我负责。'] },
  { steps: ['先把第8集已有视频转高清，再生成第7集视频。'] },
  { steps: ['第7集的视频先生成，第8集先不生成，我只要高清。'] },
  { steps: ['第8集用现有的视频做高清，第7集给我重新生成视频。'] },
  { steps: ['第7和8集生成视频，第8集只转已有视频。'], mixed: true },
  { steps: ['第7集生成视频，本集最多0.99元；我负责后续转高清。'] },
  { steps: ['转去其他项目生成第7集视频，后期高清由我负责。'] },
  { steps: ['如果审批通过，生成第7集视频，之后我负责转高清。'] },
  { steps: ['第7集的视频由我做，别下单；所有成片交给同事转高清。'] },
  { steps: ['先审第7集才生成视频；所有成片的高清留给我。'] },
  { steps: ['同事说，生成第7集视频，后来由他负责高清。'] },
  { steps: ['第7集只转高清，其余先不生成。'] },
  { steps: ['生成第7集视频，高清环节我负责。', '暂停全部制作。', '后期高清我自己处理。'] },
])('MED-045 does not infer a fresh purchase from a hold, ambiguity or delegated step: $steps', async ({ steps, mixed }) => {
  const { fixture, say, check, submit, ask } = await postProductionFixture()
  for (const text of steps) await say(text)
  const selected = mixed ? [201, 203] : [201, 202]
  expect((await check(selected)).value ?? {}).not.toHaveProperty('actions.checked_ref')
  await submit(selected)
  expect(fixture.paidWrites).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

it('MED-045 keeps an existing exact-preview question distinct from paid approval', async () => {
  const { fixture, say, check, submit, ask } = await postProductionFixture()
  await say('生成第7集视频，画面全部转高清。')
  const result = (await check([201, 202])).value as { actions?: { checked_ref: string } } | undefined
  expect(result).toMatchObject({ put_sent: false, scope_recovery: { reason: 'confirmation_pending', grants_approval: false } })
  expect(fixture.paidWrites).toEqual([])
  await submit([201, 202], result?.actions)
  expect(ask).toHaveBeenCalledTimes(1)
  expect(fixture.paidWrites).toEqual([])
})

it('MED-045 invalidates the mixed-stage receipt on a later pause without buying another action', async () => {
  const { fixture, say, check, submit, ask } = await postProductionFixture()
  await say('第7集生成视频；第8集的旧片只转高清。')
  const result = (await check([201, 202])).value as { actions?: { checked_ref: string } } | undefined
  expect(result?.actions?.checked_ref).toMatch(/^[a-f0-9]{64}$/u)
  await say('第7集先不拍了；第8集仍然只转已有视频。')
  expect((await check([201, 202])).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect((await submit([201, 202], result?.actions)).isError).toBe(true)
  expect(fixture.paidWrites).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { steps: ['请把第7集的已有视频全部转高清。'] },
  { steps: ['全部暂停，等我重新安排。', '只把第7集的原成片升高清。'] },
  { steps: ['切到剧变项目2719，只把第7集的现有回片做高清。'] },
  { steps: ['请对第七集已采用的正片升高清。'] },
  { steps: ['第7集已经有成片了，只转高清。'] },
  { steps: ['第7集成片已经生成，只把第7集的视频转高清。'] },
  { steps: ['现在全部暂停。', '第7集成片已经出了，只把它升高清。'] },
  { steps: ['第7集此前出过片，这次只做高清。'], preparedOnly: true },
  { steps: ['全部暂停。', '第7集以前出过片，本轮只转高清。'] },
  { steps: ['第7集只转高清。'], preparedOnly: true },
  { steps: ['改到项目2709生成第7集视频。'], reason: 'project_unverified' },
  { steps: ['转去其他项目生成第7集视频。'], reason: 'project_unverified', preparedOnly: true },
  { steps: ['本项目第7集原来计划生成视频，改到项目2709生成第7集视频。'], reason: 'project_unverified' },
])('MED-042 does not offer wrong generation: $steps', async ({ steps, reason = 'upscale_only', preparedOnly }) => {
  const fixture = await host({ ...scopeCanvas, humanRequest: preparedOnly ? '准备第7集预览。' : '生成第7集视频。',
    canvasTitles: { 201: 'EP07-P1', 202: 'EP07-P2' },
    placements: { 201: { episodeId: 707, episodeCount: 7, sortOrder: 1 }, 202: { episodeId: 707, episodeCount: 7, sortOrder: 2 } } })
  const video_previews: PricedPreview[] = []
  for (const id of [201, 202]) {
    video_previews.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '0.50', estimate_basis: 'fixture' })
  }
  const asked: string[] = []
  const ask = vi.fn(async ({ questions }: { questions: { id: string }[] }) => {
    asked.push(...questions.map(question => question.id))
    return { answers: [{ selected: ['仅保留预览'] }] }
  })
  fixture.ctx.provide('userQuestions', { ask })
  for (const text of steps) {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const checked = await fixture.invoke({ method: 'check_video_scope', video_previews,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [201, 202] } })
  const legacy = await fixture.invoke({ method: 'check_video_scope', video_previews })
  const submitted = await fixture.invoke({ method: 'submit_video_batch', video_previews })
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  expect(asked).toEqual([])
  for (const attempt of [checked, legacy]) {
    expect(attempt.value ?? {}).not.toHaveProperty('actions.checked_ref')
    expect(attempt.value).toMatchObject({ put_sent: false, scope_recovery: { reason, grants_approval: false } })
    if (reason === 'upscale_only') expect(JSON.stringify(attempt.value)).toContain('upscale')
  }
  expect(submitted.isError).toBe(true)
})

it.each([2708, 2709])('MED-042 keeps the existing confirmation path in its addressed project %s', async (projectId) => {
  const fixture = await host({ ...scopeCanvas, projectId, humanRequest: '准备第7集预览。',
    canvasTitles: { 201: 'EP07-P1', 202: 'EP07-P2' },
    placements: { 201: { episodeId: 707, episodeCount: 7, sortOrder: 1 }, 202: { episodeId: 707, episodeCount: 7, sortOrder: 2 } } })
  const video_previews: PricedPreview[] = []
  for (const id of [201, 202]) {
    video_previews.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '0.50', estimate_basis: 'fixture' })
  }
  fixture.agent.followup(createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text: `改到项目${projectId}生成第7集视频。` }],
  }))
  await fixture.agent.whenIdle()
  const ask = vi.fn(async () => ({ answers: [{ selected: ['仅保留预览'] }] }))
  fixture.ctx.provide('userQuestions', { ask })
  const preflight = await fixture.invoke({ method: 'check_video_scope', video_previews })
  expect(preflight.value).toMatchObject({ put_sent: false, scope_recovery: { reason: 'confirmation_pending' } })
  await fixture.invoke({ method: 'submit_video_batch', video_previews })
  expect(ask).toHaveBeenCalledTimes(1)
  expect(fixture.paidWrites).toEqual([])
})

it.each([
  '按剧本制作第1到34集视频，用 HappyWan 480p，全部转高清。',
  '第7集先生成视频，之后再转高清。',
])('MED-042 retains explicit generation followed by separate upscale work: %s', async (humanRequest) => {
  const fixture = await host({ ...scopeCanvas, referenceModel: true, humanRequest,
    canvasTitles: { 201: 'EP07-P1', 202: 'EP07-P2' },
    placements: { 201: { episodeId: 707, episodeCount: 7, sortOrder: 1 }, 202: { episodeId: 707, episodeCount: 7, sortOrder: 2 } } })
  const video_previews: PricedPreview[] = []
  for (const id of [201, 202]) {
    video_previews.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '0.50', estimate_basis: 'fixture' })
  }
  const check = () => fixture.invoke({ method: 'check_video_scope', video_previews,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [201, 202] } })
  const initial = (await check()).value as { actions?: { checked_ref?: string } } | undefined
  expect(initial).toMatchObject({ put_sent: false, items: [{ status: 'covered' }, { status: 'covered' }] })
  expect(initial?.actions?.checked_ref).toMatch(/^[a-f0-9]{64}$/u)
  fixture.agent.followup(createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text: '不打断你，只问当前进度。' }],
  }))
  await fixture.agent.whenIdle()
  expect((await check()).value).toMatchObject({ items: [{ status: 'covered' }, { status: 'covered' }] })
  expect(fixture.paidWrites).toEqual([])
})

it.each([
  { text: '先帮我做第七集视频。', selected: [201, 202, 203] },
  { text: '先帮我做第七集视频就好。', selected: [201, 202, 203] },
  { text: '麻烦制作第七集的成片就行。', selected: [201, 202, 203] },
  { text: '只制作第七集的视频就够了。', selected: [201, 202, 203] },
  { text: '同时做第七集和第九集的视频就行。', selected: [201, 202, 203, 204] },
  { text: '第七集做视频就好，第九集同时也做视频就行。', selected: [201, 202, 203, 204] },
  { text: '制作第七集P1和P3的成片就好，第九集先要报价。', selected: [201, 203] },
  { text: '把第七集P1和P3做成视频就好，P1不要做。', selected: [203] },
  { text: '第七集只做P1和P3的视频就行，P2不要做。', selected: [201, 203] },
  { text: '请先做第七集第一包和第三包的视频即可。', selected: [201, 203] },
  { text: '视频接下来给第七集生成。', selected: [201, 202, 203] },
  { text: '第七集和第九集的片子分开做出来吧。', selected: [201, 202, 203, 204] },
  { text: '第七集P2与第九集P1，一起制成正片。', selected: [202, 204] },
  { text: '第七集的分镜卡，直接拿这些做成正片。', selected: [201, 202, 203] },
  { text: '辛苦你现在把第七集P1的视频做出来。', selected: [201] },
  { text: '我这边确定，现在发起第七集的视频制作。', selected: [201, 202, 203] },
  { text: '我同意现在制作第七集，把视频任务交给剧变。', selected: [201, 202, 203] },
  { text: '正式把第七集P2和第九集P1的成片做出来。', selected: [202, 204] },
  { text: '视频本次正式启动生成第七集P2。', selected: [202] },
  { text: '第七集的成片由你现在正式开始制作。', selected: [201, 202, 203] },
  { text: '第七集的分镜卡，每张都给我做出片子。', selected: [201, 202, 203] },
  { text: '第七集和第九集，全部统一提交到剧变制作。', selected: [201, 202, 203, 204] },
  { text: '第七集P2与第九集P1，集体派发至剧变生成正片。', selected: [202, 204] },
  { text: '就把第七集整集的视频投入生成队列。', selected: [201, 202, 203] },
  { text: '第七集的成品现在开做。', selected: [201, 202, 203] },
  { text: '视频要分批出第七集和第九集。', selected: [201, 202, 203, 204] },
  { text: '第七集的视频先跑起来。', selected: [201, 202, 203] },
  { text: '第七集P1的片子，辛苦你来负责制作。', selected: [201] },
  { text: '第七集的每张分镜卡都做成片子。', selected: [201, 202, 203] },
  { text: '生成第七集P2以及第九集P1的视频。', selected: [202, 204] },
  { text: '第七集和第九集，把两集的每张卡做成视频。', selected: [201, 202, 203, 204] },
  { text: '第七集P2以及第九集P1，交剧变出视频。', selected: [202, 204] },
  { text: '第七集P2和第九集P1，把视频任务提交上去。', selected: [202, 204] },
  { text: '第七集和第九集的分镜都送去跑视频。', selected: [201, 202, 203, 204] },
  { text: '请单独把第七集P2的视频做出来。', selected: [202] },
  { text: '现在只恢复第七集视频制作。', selected: [201, 202, 203] },
  { text: '第七集接着第九集，按顺序把共两集的每张卡做成视频。', selected: [201, 202, 203, 204] },
  { text: '第七集的P2、第九集的P1，一起交剧变出视频。', selected: [202, 204] },
  { text: '第七集第二包，交剧变生成视频。', selected: [202] },
  { text: '范围定在第七集P2，直接交剧变生成视频。', selected: [202] },
  { text: '第七集的第二包，现在给剧变生成视频。', selected: [202] },
  { text: '选定第七集第二包，一起交剧变出视频。', selected: [202] },
  { text: '第七集的P2确认了，请交剧变生成视频。', selected: [202] },
  { text: '第七集第二包确定了，直接交剧变出视频。', selected: [202] },
  { text: '第七集P2准备好了，请交剧变生成视频。', selected: [202] },
  { text: '本人选定第七集第二包，交剧变制作视频。', selected: [202] },
  { text: '第七集P2和第九集P1都定好了，请交剧变生成视频。', selected: [202, 204] },
  ...['先帮我做第七集视频封面就好。', '先帮我做第七集视频成本就好。', '先帮我做第七集视频策划就好。',
    '先帮我做第七集视频说明就好。', '先帮我做第七集视频待审就好。', '先帮我做第七集视频字幕就好。',
    '第七集视频只做文案就好。', '做第七集视频就好看。', '做第七集视频就行吗？', '做第七集视频就好，等我审了再提交。',
    '同事说做第七集视频就好。', '同时做第七集或第九集的视频就行。', '第七集视频做好后才续第九集。',
    '先估第七集视频多少钱就行。', '同时做第七集和第九集的视频封面。', '第七集和第九集的视频先报价就好。',
    '聊聊做第七集视频就好。', '研究一下怎么制作第七集的视频就行。', '概述第七集P1的成片制作即可。',
    '生成第七集P1的视频就好，第七集P1先别下单。', '第七集的分镜卡备注，直接拿这些做成正片。',
    '视频明细接下来给第七集生成。', '第七集和第九集的片子细目分开做出来吧。',
    '第七集P2与第九集P1，一起制成正片封套。', '辛苦你现在把第七集P1的视频旁白稿做出来。',
    '问下我这边能否确定发起第七集的视频制作。', '请把这句抄进文档：现在发起第七集P1的成片制作。',
    '把下面的内容摘录到笔记里：现在发起第七集的视频制作。',
    '正式把第七集P2和第九集P1的成片索引做出来。', '视频标题本次正式启动生成第七集P2。',
    '第七集的成片审读手册由你现在正式开始制作。', '第七集的分镜卡备注，每张都给我做出片子。',
    '第七集和第九集的视频成片台账，全部统一提交到剧变制作。', '第七集P2与第九集P1，集体派发至剧变生成正片笔记。',
    '就把第七集整集的视频概要投入生成队列。', '等我确认后，才把第七集的成片投入生成队列。',
    '第七集的成品制作手册现在开做。', '视频发行目录要分批出第七集和第九集。',
    '第七集的视频参数先跑起来。', '第七集的每张分镜卡备注都做成片子。',
    '生成第七集P2以及第九集P1的视频封套。', '第七集和第九集，把三集的每张卡做成视频。',
    '第七集P2与第九集P1，把两集的每张卡做成视频。', '第七集P2以及第九集P1，交剧变出视频片单。',
    '第七集P2和第九集P1，把视频说明提交上去。', '第七集和第九集的分镜批注都送去跑视频。',
    '请单独把第七集P2的视频梗概做出来。', '现在只恢复第七集视频制作参数。',
    '第七集接着第九集，按顺序把共三集的每张卡做成视频。',
    '第七集和第九集，照当前卡序将这三集的全部分镜卡做成正片。',
    '第七集的P2、第九集的P1，一起交剧变出视频标题。', '第七集第二包先不做，交剧变生成视频。',
    '范围定在第七集P2，交剧变生成视频报价记录。', '只定第七集第二包，等审批通过再交剧变生成视频。',
    '选定第七集第二包，暂不提交。',
    '第七集P2的标题确认了，请交剧变生成视频。', '第七集P2的素材定好了，请交剧变生成视频。',
    '第七集P2的报名确定了，请交剧变生成视频。', '第七集P2的道具已选定，请交剧变生成视频。',
    '第七集P2已确认，就核对一下。', '第七集P2准备好了，先给我看预览。',
    '第七集P2准备好了，等我发话再交剧变生成视频。',
    '第七集P2确认了，交剧变生成第九集P1的视频。',
  ].map(text => ({ text, selected: [] })),
])('MED-037 checks completed product objects without widening the chosen scope: $text', async ({ text, selected }) => {
  const fixture = await host({ ...scopeCanvas, videoBatchMaxItems: 5, humanRequest: text,
    canvasTitles: { 201: 'EP07-P1', 202: 'EP07-P2', 203: 'EP07-P3', 204: 'EP09-P1', 205: 'EP10-P1' },
    placements: { 201: { episodeId: 707, episodeCount: 7, sortOrder: 1 }, 202: { episodeId: 707, episodeCount: 7, sortOrder: 2 },
      203: { episodeId: 707, episodeCount: 7, sortOrder: 3 }, 204: { episodeId: 709, episodeCount: 9, sortOrder: 1 },
      205: { episodeId: 710, episodeCount: 10, sortOrder: 1 } } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const ids = [201, 202, 203, 204, 205]
  const previews: PricedPreview[] = []
  for (const id of ids) previews.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '0.50', estimate_basis: 'fixture' })
  const check = (include: number[]) => fixture.invoke({ method: 'check_video_scope', video_previews: previews,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include, exclude: ids.filter(id => !include.includes(id)) } })
  if (!selected.length) {
    for (const selection of [[201], [202], [204], [201, 203], [202, 204], [201, 202, 203], [201, 202, 203, 204]]) {
      const probe = await check(selection)
      expect(probe.value ?? {}, JSON.stringify({ selection, response: probe.value })).not.toHaveProperty('actions.checked_ref')
    }
    const direct = await fixture.invoke({ method: 'submit_video', ...previews[0] })
    expect(direct.value ?? {}).not.toHaveProperty('put_sent', true)
    expect(await fixture.ledger.records()).toEqual([])
  } else {
    expect((await check([...selected, 205])).value).not.toHaveProperty('actions.checked_ref')
    if (!selected.includes(202)) expect((await check([...selected, 202])).value).not.toHaveProperty('actions.checked_ref')
    const reply = await check(selected)
    expect(reply.value, JSON.stringify(reply.value ?? reply.content)).toHaveProperty('actions.checked_ref')
    expect(reply.value).toHaveProperty('put_sent', false)
    const video_previews = previews.filter((_, index) => selected.includes(ids[index]!))
    const sent = await fixture.invoke({ method: 'submit_video_batch', video_previews, actions: (reply.value as { actions: unknown }).actions })
    expect(sent.value, JSON.stringify(sent.value ?? sent.content)).toMatchObject({
      results: selected.map(storyboard_id => ({ storyboard_id, put_sent: true })),
    })
  }
  expect(fixture.paidWrites.toSorted()).toEqual(selected)
  expect(ask).not.toHaveBeenCalled()
})

it('MED-037 a ready pack followed by a dispatch cannot sign a wrong pack or project', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '第11集的P2确认了，请交剧变生成视频。' })
  const video_previews: PricedPreview[] = []
  for (const id of [202, 203]) video_previews.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '0.50', estimate_basis: 'fixture' })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const check = (script_id: number, selected: number, other: number) =>
    fixture.invoke({ method: 'check_video_scope', video_previews,
      actions: { operation: 'generate', script_id, include: [selected], exclude: [other] } })
  expect((await check(fixture.board.scriptId + 1, 202, 203)).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect((await check(fixture.board.scriptId, 203, 202)).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect((await check(fixture.board.scriptId, 202, 203)).value).toHaveProperty('actions.checked_ref')
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.paidWrites).toEqual([])
})

it('MED-037 a paused asset upload cannot obtain a video receipt or confirmation', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '生成第11集P2的视频。' })
  const item = { ...await freezeForSubmit(fixture, 202), estimated_cost_cny: '0.50', estimate_basis: 'fixture' }
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  for (const text of ['全部暂停。', '麻烦给第11集P2上传这批角色资料到剧变。']) {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const checked = await fixture.invoke({ method: 'check_video_scope', ...item,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [202] } })
  expect(checked.value).not.toHaveProperty('actions.checked_ref')
  const submitted = await fixture.invoke({ method: 'submit_video', ...item })
  expect(submitted.value ?? {}).not.toHaveProperty('put_sent', true)
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it('MED-037 uploading assets for the later episode does not authorize either prepared pack', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '生成第11集P1和第12集P1。',
    canvasTitles: { 201: 'EP11-P1', 202: 'EP12-P1', 203: 'EP12-P2' },
    placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 },
      202: { episodeId: 712, episodeCount: 12, sortOrder: 1 }, 203: { episodeId: 712, episodeCount: 12, sortOrder: 2 } } })
  const items: PricedPreview[] = []
  for (const id of [202, 203]) items.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '0.50', estimate_basis: 'fixture' })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  for (const text of ['全部停止，等我重新安排。', '给第12集上传资产就好。']) {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const checked = await fixture.invoke({ method: 'check_video_scope', video_previews: items,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [202, 203] } })
  expect(checked.value ?? {}).not.toHaveProperty('actions.checked_ref')
  const implicit = await fixture.invoke({ method: 'submit_video_batch', video_previews: items })
  expect(implicit.value ?? {}).not.toHaveProperty('put_sent', true)
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it.each([
  { text: '把第十一集的视频都做出来。', accepted: true },
  { text: '第十一集的视频，帮我都制作出来。', accepted: true },
  { text: '第十一集的视频，把它们都做出来。', accepted: true },
  { text: '第十一集的视频请制作。', accepted: true },
  { text: '第十一集，全部生成视频。', accepted: true },
  { text: '第十一集的视频由你接手并制作。', accepted: true },
  { text: '第十一集的分镜，麻烦制作视频。', accepted: true },
  { text: '生成第十一集视频，完成后提醒我。', accepted: true },
  { text: '把第十一集的视频标题都做出来。', accepted: false },
  { text: '第十一集的视频的缩略图都做出来。', accepted: false },
  { text: '将第十一集的成片梗概制作出来。', accepted: false },
  { text: '把第十一集的视频资料包弄一下，目录生成即可。', accepted: false },
  { text: '把第十一集的视频生成凭证都做出来。', accepted: false },
  { text: '第十一集的视频标题，那个都做出来。', accepted: false },
  { text: '第十一集的视频的置顶留言，照这个全部制作出来。', accepted: false },
  { text: '第十一集，视频校对清册做出来即可。', accepted: false },
  { text: '第十一集的标题，把它们都做出来。', accepted: false },
  { text: '第十一集标题，把它们都做出来。', accepted: false },
  { text: '第十一集，标题给我做出来。', accepted: false },
  { text: '第十一集的视频由你接手做一份简介。', accepted: false },
  { text: '第十一集的视频，生成后提醒我。', accepted: false },
  { text: '第十一集的视频，把它们的标题都做出来。', accepted: false },
  { text: '第十一集的视频，把它们做出来一份摘要。', accepted: false },
  { text: '第十一集的视频，标题给我做出来。', accepted: false },
  { text: '帮我生成第十一集的视频包标题。', accepted: false },
  { text: '请制作第十一集的视频生成凭证。', accepted: false },
])('MED-037 treats a fronted product and an artifact about it differently: $text', async ({ text, accepted }) => {
  const fixture = await host({ ...scopeCanvas, humanRequest: text, canvasTitles: { 201: 'EP11-P1', 202: 'EP11-P2' },
    placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 }, 202: { episodeId: 711, episodeCount: 11, sortOrder: 2 } } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const ids = [201, 202]
  const video_previews: PricedPreview[] = []
  for (const id of ids) video_previews.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '0.50', estimate_basis: 'fixture' })
  const checked = await fixture.invoke({ method: 'check_video_scope', video_previews,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: ids } })
  const value = checked.value as { items?: { status: string }[]; actions?: { checked_ref: string } } | undefined
  if (value?.actions?.checked_ref && value.items?.every(item => item.status === 'covered')) {
    await fixture.invoke({ method: 'submit_video_batch', video_previews, actions: value.actions })
  }
  expect(fixture.paidWrites.toSorted()).toEqual(accepted ? ids : [])
  if (accepted) expect(value).toHaveProperty('actions.checked_ref')
  else {
    expect(value ?? {}).not.toHaveProperty('actions.checked_ref')
    expect(await fixture.ledger.records()).toEqual([])
  }
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { request: '第11集P1按分镜生成视频。', include: [201], exclude: [], single: true },
  { request: '第11集的全部视频都生成。', include: [201, 202, 203], exclude: [], single: false },
  { request: '第11集P1和P3按分镜生成视频，不做P2。', include: [201, 203], exclude: [202], single: false },
])('MED-036 makes missing actions repairable in the same user turn: $request', async ({ request, include, exclude, single }) => {
  const fixture = await host({ ...scopeCanvas, humanRequest: request,
    placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 }, 202: { episodeId: 711, episodeCount: 11, sortOrder: 2 },
      203: { episodeId: 711, episodeCount: 11, sortOrder: 3 } } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const items = []
  for (const card of [...include, ...exclude].sort()) items.push({ card, ...await freezeForSubmit(fixture, card),
    estimated_cost_cny: '0.50', estimate_basis: 'fixture' })
  const previews = items.map(({ card: _card, ...preview }) => preview)
  const payload = single ? previews[0] : { video_previews: previews }
  const check = (extra = {}) => fixture.invoke({ method: 'check_video_scope', ...payload, ...extra })
  const missing = await check()
  expect(missing.isError).toBe(false)
  expect(missing.value).toMatchObject({ put_sent: false, items: items.map(() => ({ status: 'not_covered' })) })
  expect(missing.value).not.toHaveProperty('actions')
  expect((await check()).value).toEqual(missing.value)
  const verified = await check({ actions: { operation: 'generate', script_id: fixture.board.scriptId, include, exclude } })
  expect(verified.value, JSON.stringify(verified.value ?? verified.content)).toHaveProperty('actions.checked_ref')
  expect(verified.value).toHaveProperty('put_sent', false)
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  const actual = verified.value as { actions: { checked_ref: string } }
  const selected = items.filter(item => include.includes(item.card)).map(({ card: _card, ...preview }) => preview)
  const submission = await fixture.invoke({ method: single ? 'submit_video' : 'submit_video_batch',
    ...(single ? selected[0] : { video_previews: selected }), actions: actual.actions })
  expect(submission.isError, JSON.stringify(submission.content)).toBe(false)
  expect(submission.value).toMatchObject(single ? { put_sent: true }
    : { results: include.map(storyboard_id => ({ storyboard_id, put_sent: true })) })
  const historical = await check()
  expect(historical.value).toHaveProperty('put_sent', false)
  expect(historical.value).not.toHaveProperty('scope_recovery.reason', 'actions_missing')
  expect(fixture.paidWrites.toSorted()).toEqual(include)
  expect(ask).not.toHaveBeenCalled()
  expect(missing.value).toMatchObject({ required_fields: ['actions'], scope_recovery: { layer: 'muse_local',
    reason: 'actions_missing', unresolved: ['actions'], paid_provider_decision: 'not_requested', grants_approval: false,
    clarification: 'none_from_this_result', retry: 'only_after_evidence_changes' } })
  const next = (missing.value as { next: string }).next
  expect(next).toContain('check_video_scope')
  expect(next).not.toContain('等新的本人指令')
})

it.each([
  { scenario: 'both missing', reason: 'quote_missing' },
  { scenario: 'paused', reason: 'paused' },
  { scenario: 'awaiting user approval', reason: 'scope_unresolved' },
  { scenario: 'wrong pack', reason: 'scope_unresolved' },
  { scenario: 'wrong episode', reason: 'scope_unresolved' },
  { scenario: 'stale preview', reason: 'preview_version_unverified' },
  { scenario: 'unowned workspace', reason: 'project_unverified' },
  { scenario: 'over budget', reason: 'budget_unverified' },
  { scenario: 'legacy covered' },
])('MED-036 preserves more specific blockers and legacy status: $scenario', async ({ scenario, reason }) => {
  const prompts: Record<number, string> = {}
  const humanRequest = scenario === 'over budget' ? '第11集P1按分镜生成视频，项目预算不超过0.20元。'
    : scenario === 'legacy covered' ? '生成第11集。' : '第11集P1按分镜生成视频。'
  const offsetEpisode = scenario === 'wrong episode'
  const fixture = await host({ ...scopeCanvas, canvasPrompts: prompts, humanRequest,
    ...(offsetEpisode ? { canvasTitles: { ...scopeCanvas.canvasTitles, 203: 'EP12-P1' } } : {}),
    generationWatch: scenario === 'unowned workspace',
    placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 }, 202: { episodeId: 711, episodeCount: 11, sortOrder: 2 },
      203: offsetEpisode ? { episodeId: 712, episodeCount: 12, sortOrder: 1 } : { episodeId: 711, episodeCount: 11, sortOrder: 3 } } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const preview = await freezeForSubmit(fixture, offsetEpisode ? 203 : scenario === 'wrong pack' ? 202 : 201)
  if (scenario === 'stale preview') prompts[201] = '@[Lead](lead) moves through the courtyard.'
  if (scenario === 'unowned workspace') await fixture.workspace.detachSession(fixture.agent.id)
  if (scenario === 'paused' || scenario === 'awaiting user approval') {
    const text = scenario === 'paused' ? '暂停。' : '先审过第11集P1，等我确认后再生成。'
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const estimated = scenario === 'both missing' ? {} : { estimated_cost_cny: '0.50', estimate_basis: 'fixture' }
  const check = await fixture.invoke({ method: 'check_video_scope', ...preview, ...estimated })
  expect(check.isError).toBe(false)
  expect(check.value, JSON.stringify(check.value)).toMatchObject({ put_sent: false, items: [{ status: reason ? 'not_covered' : 'covered' }] })
  if (reason) {
    expect(check.value).toMatchObject({ scope_recovery: { reason, grants_approval: false, paid_provider_decision: 'not_requested' } })
    expect(check.value).not.toHaveProperty('actions')
  } else expect(check.value).not.toHaveProperty('scope_recovery')
  if (scenario === 'both missing') expect(check.value).toHaveProperty('required_fields', ['estimated_cost_cny', 'estimate_basis', 'actions'])
  else expect(check.value).not.toHaveProperty('required_fields')
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it.each([
  { title: 'EP11-P1', episodeCount: 12 },
  { title: '分镜1', episodeCount: 11 },
])('does not infer a card coordinate from incomplete provider metadata: $title $episodeCount', async ({ title, episodeCount }) => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '第11集P1按分镜生成视频。',
    canvasTitles: { 201: title }, placements: { 201: { episodeId: 711, episodeCount, sortOrder: 1 } } })
  const preview = await freezeForSubmit(fixture, 201)
  const checked = await fixture.invoke({ method: 'check_video_scope', ...preview,
    estimated_cost_cny: '0.50', estimate_basis: 'fixture' })
  expect(checked.value, JSON.stringify(checked.value)).toMatchObject({ put_sent: false,
    scope_recovery: { grants_approval: false, reason: 'scope_unresolved' } })
  expect(checked.value).not.toHaveProperty('required_fields')
  expect(checked.value).not.toHaveProperty('actions')
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it.each([
  { settings: '用HappyWan 480p', referenceModel: false, reason: 'configuration_unverified' },
  { settings: '用HappyWan 720p', referenceModel: true, reason: 'configuration_unverified' },
  { settings: '480p', referenceModel: false, reason: 'configuration_unverified' },
  { settings: '用HappyWan 480p', referenceModel: true, reason: 'actions_missing' },
])('requires the proven model and resolution before suggesting missing actions: $settings $referenceModel',
  async ({ settings, referenceModel, reason }) => {
    const fixture = await host({ ...scopeCanvas, referenceModel, humanRequest: '第11集P1按分镜生成视频，' + settings + '。',
      placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 } } })
    const preview = await freezeForSubmit(fixture, 201)
    const checked = await fixture.invoke({ method: 'check_video_scope', ...preview,
      estimated_cost_cny: '0.50', estimate_basis: 'fixture' })
    expect(checked.value, JSON.stringify(checked.value)).toMatchObject({ put_sent: false,
      scope_recovery: { reason, grants_approval: false } })
    expect(checked.value).not.toHaveProperty('actions')
    expect(fixture.paidWrites).toEqual([])
    expect(await fixture.ledger.records()).toEqual([])
  })

it('does not offer a missing-actions recovery when the project limit witness cannot be read', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '第11集P1按分镜生成视频，项目预算不超过0.20元。',
    placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 } } })
  const folder = join(fixture.ledger.root, 'video-episode-contexts')
  const receipt = (await readdir(folder)).find(name => name.endsWith('.project-ceiling'))
  expect(receipt).toBeDefined()
  const binding = join(folder, receipt!)
  const preview = await freezeForSubmit(fixture, 201)
  const check = () => fixture.invoke({ method: 'check_video_scope', ...preview, estimated_cost_cny: '0.10', estimate_basis: 'fixture' })
  const ready = await check()
  expect(ready.value, JSON.stringify(ready.value)).toMatchObject({ put_sent: false, scope_recovery: { reason: 'actions_missing' } })
  const original = await readFile(binding)
  await rm(binding)
  await mkdir(binding)
  const blocked = await check()
  expect(blocked.value, JSON.stringify(blocked.value)).toMatchObject({ put_sent: false,
    scope_recovery: { reason: 'scope_unresolved', grants_approval: false } })
  expect(blocked.value).not.toHaveProperty('actions')
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  await rm(binding, { recursive: true })
  await writeFile(binding, original)
  expect((await check()).value).toEqual(ready.value)
})

it.each(['第11集现在生成视频。', '生成第11集。'])('retains the project ceiling after a pause and a fresh request: %s', async (request) => {
  const fixture = await host({ ...scopeCanvas, canvasTitles: { 201: 'EP11-P1' },
    placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 } }, humanRequest: '第11集生成视频，本项目预算最多0.20元。' })
  const item = { ...await freezeForSubmit(fixture, 201), estimated_cost_cny: '0.50', estimate_basis: 'fixture' }
  const say = async (content: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: content }] }))
    await fixture.agent.whenIdle()
  }
  const check = () => fixture.invoke({ method: 'check_video_scope', ...item })
  const initial = await fixture.invoke({ method: 'check_video_scope', ...item,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [201] } })
  expect(initial.value).toMatchObject({ put_sent: false, items: [{ status: 'unavailable' }] })
  expect((initial.value as { items: { reason?: string }[] }).items[0]?.reason).toContain('上限')
  await say('暂停下。')
  await say('现在进度怎么样了？')
  await say(request)
  await say('你好，这批片子已经做完几集了？大概还得等多长时间？')
  const checked = await check()
  await fixture.invoke({ method: 'submit_video', ...item })
  expect(fixture.paidWrites).toEqual([])
  expect(checked.value).toMatchObject({ put_sent: false, items: [{ status: 'unavailable' }] })
  expect((checked.value as { items: { reason?: string }[] }).items[0]?.reason).toContain('上限')

  const folder = join(fixture.ledger.root, 'video-episode-contexts')
  const originalLimit = (await readdir(folder)).find(name => name.endsWith('.project-ceiling'))
  expect(originalLimit).toBeDefined()
  const binding = join(folder, originalLimit!.replace(/\.project-ceiling$/u, ''))
  const originalBinding = await readFile(binding)
  expect(JSON.parse(originalBinding.toString('utf8'))).toBe(String(fixture.board.scriptId))
  await rm(binding)
  const blocked = await fixture.invoke({ method: 'check_video_scope', ...item, estimated_cost_cny: '0.10' })
  expect(blocked.value).toMatchObject({ put_sent: false, items: [{ status: 'unavailable' }] })
  expect((blocked.value as { items: { reason?: string }[] }).items[0]?.reason).toContain('无法核实原项目上限绑定的剧变项目')
  expect(blocked.value).not.toHaveProperty('actions')
  const missing = await fixture.invoke({ method: 'submit_video', ...item, estimated_cost_cny: '0.10' })
  expect(missing.isError).toBe(true)
  expect(JSON.stringify(missing.content)).toContain('无法核实原项目上限绑定的剧变项目')
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  await writeFile(binding, originalBinding)
  expect((await check()).value).toEqual(checked.value)
})

it('does not suggest new video actions if the budget check fails unexpectedly', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '第11集P1按分镜生成视频，项目预算不超过0.20元。',
    placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 } } })
  const item = { ...await freezeForSubmit(fixture, 201), estimated_cost_cny: '0.50', estimate_basis: 'fixture' }
  const check = () => fixture.invoke({ method: 'check_video_scope', ...item })
  const first = await check()
  expect(first.value).toMatchObject({ put_sent: false, scope_recovery: { reason: 'budget_unverified', grants_approval: false } })
  const failed = vi.spyOn(exposure, 'assertProposalExposure').mockRejectedValueOnce(new Error('budget snapshot was interrupted'))
  try {
    const outcome = await check()
    expect(failed).toHaveBeenCalledTimes(1)
    expect(outcome.value).toMatchObject({ put_sent: false, items: [{ status: 'not_covered' }] })
    expect(outcome.value).not.toHaveProperty('actions.checked_ref')
    expect(outcome.value).not.toHaveProperty('scope_recovery.reason', 'actions_missing')
  } finally { failed.mockRestore() }
  expect(await fixture.ledger.records()).toEqual([])
  expect(fixture.paidWrites).toEqual([])
})

it('surfaces an unexpected fault while checking an explicit project ceiling', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '第11集生成视频，本项目预算最多0.20元。',
    placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 } } })
  const item = { ...await freezeForSubmit(fixture, 201), estimated_cost_cny: '0.50', estimate_basis: 'fixture' }
  for (const text of ['暂停下。', '生成第11集。']) {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const check = () => fixture.invoke({ method: 'check_video_scope', ...item })
  expect((await check()).value).toMatchObject({ put_sent: false, items: [{ status: 'unavailable' }] })
  const failed = vi.spyOn(exposure, 'assertProposalExposure').mockRejectedValueOnce(new Error('project accounting snapshot was interrupted'))
  try {
    const outcome = await check()
    expect(failed).toHaveBeenCalledTimes(1)
    expect(outcome.isError).toBe(true)
    expect(JSON.stringify(outcome.content)).toContain('project accounting snapshot was interrupted')
  } finally { failed.mockRestore() }
  expect(await fixture.ledger.records()).toEqual([])
  expect(fixture.paidWrites).toEqual([])
})

it('keeps the original order that appears in the ledger during a project ceiling check', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '第11集生成视频，本项目预算最多0.20元。',
    placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 } } })
  const item = { ...await freezeForSubmit(fixture, 201), estimated_cost_cny: '0.50', estimate_basis: 'fixture' }
  for (const text of ['暂停下。', '生成第11集。']) {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const [frozen] = await nativeVideo.readVideoBatchPreviews([item], 1)
  if (!frozen) throw new Error('Missing preview for the concurrent ledger fixture')
  const usualScope = scopeEvidence.assertPaidVideoIntent
  const racing = vi.spyOn(scopeEvidence, 'assertPaidVideoIntent').mockImplementationOnce(async (...args) => {
    const ceiling = await usualScope(...args)
    expect(args[3].key).toBe(item.idempotency_key)
    await fixture.ledger.begin({ method: 'storyboard_native_submit', scriptId: fixture.board.scriptId,
      idempotencyKey: item.idempotency_key, videoStoryboardId: 201, videoPreviewPath: item.preview_path,
      requestSha256: bodyHash(frozen.preview.payload), quotedAmount: '0.10', quoteUnit: 'CNY' })
    await fixture.ledger.settle(item.idempotency_key, { outcome: 'accepted', httpStatus: 200, applicationCode: 200, responseSha256: null })
    return ceiling
  })
  try {
    const result = await fixture.invoke({ method: 'check_video_scope', ...item })
    expect(racing).toHaveBeenCalledTimes(1)
    expect(result.value).toMatchObject({ put_sent: false, items: [{ status: 'covered' }] })
  } finally { racing.mockRestore() }
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toHaveLength(1)
  expect((await fixture.ledger.find(item.idempotency_key))?.outcome).toBe('accepted')
})

it('checks cumulative project exposure before a batch and in its locked reservation', async () => {
  const fixture = await host({ ...scopeCanvas, canvasTitles: { 201: 'EP11-P1', 202: 'EP11-P2', 203: 'EP12-P1' },
    placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 }, 202: { episodeId: 711, episodeCount: 11, sortOrder: 2 },
      203: { episodeId: 712, episodeCount: 12, sortOrder: 1 } },
    humanRequest: '第11集生成视频，本项目预算最多0.80元。' })
  const say = async (text: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const items = await Promise.all([201, 202].map(async id => ({ ...await freezeForSubmit(fixture, id),
    estimated_cost_cny: '0.50', estimate_basis: 'fixture' })))
  const [first, second] = items
  await say('暂停下。')
  await say('生成第11集。')
  const firstCheck = await fixture.invoke({ method: 'check_video_scope', video_previews: items })
  expect(firstCheck.value).toMatchObject({ put_sent: false, items: items.map(() => ({ status: 'unavailable' })) })
  const reasons = (firstCheck.value as { items: { reason?: string }[] }).items
  for (const index of items.keys()) expect(reasons[index]?.reason).toContain('0.20')
  const outside = { ...await freezeForSubmit(fixture, 203), estimated_cost_cny: '0.50', estimate_basis: 'fixture' }
  const mixed = await fixture.invoke({ method: 'check_video_scope', video_previews: [...items, outside] })
  expect(mixed.value).toMatchObject({ put_sent: false, items: [
    { storyboard_id: 201, status: 'unavailable' },
    { storyboard_id: 202, status: 'unavailable' },
    { storyboard_id: 203, status: 'not_covered' },
  ] })
  const mixedItems = (mixed.value as { items: { reason?: string }[] }).items
  for (const index of items.keys()) expect(mixedItems[index]?.reason).toContain('0.20')
  const authorization = join(fixture.ledger.root, 'authorization.json')
  const configured = await readFile(authorization, 'utf8')
  await writeFile(authorization, JSON.stringify({ version: 1, projects: { [fixture.board.scriptId]: { limit: '10', unit: 'CNY' } } }))
  const unpriced = items.map(({ preview_path, idempotency_key }) => ({ preview_path, idempotency_key }))
  const missing = await fixture.invoke({ method: 'check_video_scope', video_previews: unpriced })
  expect(missing.value, JSON.stringify(missing.value)).toMatchObject({ put_sent: false,
    required_fields: ['estimated_cost_cny', 'estimate_basis'], scope_recovery: { reason: 'quote_missing', grants_approval: false } })
  expect(missing.value).not.toHaveProperty('actions')
  expect(await fixture.ledger.records()).toEqual([])
  await writeFile(authorization, configured)
  expect((await fixture.invoke({ method: 'submit_video_batch', video_previews: items })).isError).toBe(true)
  expect(fixture.paidWrites).toEqual([])
  expect((await fixture.invoke({ method: 'submit_video', ...first })).isError).toBe(false)
  expect((await fixture.invoke({ method: 'submit_video', ...second })).isError).toBe(true)
  await say('同事说本项目预算最多5元。')
  await say('生成第11集。')
  expect((await fixture.invoke({ method: 'submit_video', ...second })).isError).toBe(true)
  expect((await fixture.invoke({ method: 'submit_video', ...first })).isError).toBe(false)
  expect(fixture.paidWrites).toEqual([201])
  await say('生成第11集P2视频，本项目预算最多2元。')
  const check = await fixture.invoke({ method: 'check_video_scope', ...second,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [202] } })
  expect(check.value).toHaveProperty('actions.checked_ref')
  const submission = await fixture.invoke({ method: 'submit_video', ...second, actions: (check.value as { actions: unknown }).actions })
  expect(submission.isError, JSON.stringify(submission.content)).toBe(false)
  expect(fixture.paidWrites).toEqual([201, 202])
})

it('downgrades a read-only workspace route when the confirmed project limit prevents payment', async () => {
  const fixture = await host({ ...scopeCanvas, generationWatch: true, humanRequest: '第11集生成视频，本项目预算最多0.20元。',
    placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 } } })
  const preview = await freezeForSubmit(fixture, 201)
  for (const text of ['暂停。', '生成第11集。']) {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  await fixture.workspace.detachSession(fixture.agent.id)
  const check = (price: string) => fixture.invoke({ method: 'check_video_scope', ...preview, estimated_cost_cny: price, estimate_basis: 'fixture' })
  const covered = await check('0.10')
  expect(covered.value).toMatchObject({ put_sent: false, items: [{ status: 'workspace_required', scope_status: 'covered' }] })
  const denied = await check('0.50')
  expect(denied.value).toMatchObject({ put_sent: false, items: [{ status: 'unavailable', scope_status: 'not_covered' }] })
  expect((denied.value as { items: { reason?: string }[] }).items[0]?.reason).toContain('0.30')
  expect(denied.value).not.toHaveProperty('actions')
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it.each([
  '第11集生成视频，这一批最多0.20元。', '生成第11集，整个任务最多0.20元。', '生成第11集，每集最多0.20元。',
])('does not silently drop the original non-project limit on resumption: %s', async (humanRequest) => {
  const fixture = await host({ ...scopeCanvas, canvasTitles: { 201: 'EP11-P1' },
    placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 } }, humanRequest })
  const item = { ...await freezeForSubmit(fixture, 201), estimated_cost_cny: '0.50', estimate_basis: 'fixture' }
  for (const text of ['暂停下。', '生成第11集。']) {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  expect((await fixture.invoke({ method: 'submit_video', ...item })).isError).toBe(true)
  expect(fixture.paidWrites).toEqual([])
})

it('does not turn a paused batch ceiling into a project-wide ceiling for a separate native task', async () => {
  const canvas = { ...scopeCanvas, canvasTitles: { 201: 'EP11-P1' },
    placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 } } }
  const capped = await host({ ...canvas, humanRequest: '第11集生成视频，这一批最多0.20元。' })
  const original = await freezeForSubmit(capped, 201)
  for (const text of ['暂停下。', '生成第11集。']) {
    capped.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await capped.agent.whenIdle()
  }
  expect((await capped.invoke({ method: 'submit_video', ...original, estimated_cost_cny: '0.50', estimate_basis: 'fixture' })).isError).toBe(true)
  const independent = await host({ ...scopeCanvas, sharedLedger: capped.ledger.root, canvasTitles: { 203: 'EP12-P1' },
    placements: { 203: { episodeId: 712, episodeCount: 12, sortOrder: 1 } }, humanRequest: '生成第12集。' })
  expect(independent.board.scriptId).toBe(capped.board.scriptId)
  const item = await freezeForSubmit(independent, 203)
  const outcome = await independent.invoke({ method: 'submit_video', ...item, estimated_cost_cny: '0.50', estimate_basis: 'fixture' })
  expect(outcome.isError, JSON.stringify(outcome.content)).toBe(false)
  expect(capped.paidWrites).toEqual([])
  expect(independent.paidWrites).toEqual([203])
})

it('replays the project ceiling in a fresh process before admitting a paid reservation', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '第11集生成视频，本项目预算最多0.20元。' })
  for (const text of ['暂停下。', '现在进度怎么样了？', '生成第11集。']) {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const session = fixture.agent.session
  const intent = await fixture.ctx.sessionProjections.register(paidVideoIntent)
  const retry = { projectDir: fixture.project, scriptId: fixture.board.scriptId, episode: 11, retryId: 42 }
  await expect(assertPaidVideoIntent(fixture.ctx, intent, fixture.agent, retry, fixture.ledger.root, undefined, false))
    .rejects.toThrow('新的供应商重试没有可核实的预留报价')
  const reservation = { status: 'authorized' as const, reason: '', limitCents: 1000, settledCents: 0, reservedCents: 0,
    chargedAmount: '0.20', chargedUnit: 'CNY' }
  await expect(assertPaidVideoIntent(fixture.ctx, intent, fixture.agent, { ...retry, reservation }, fixture.ledger.root, undefined, false))
    .resolves.toBeUndefined()
  await fixture.ctx.sessions.flush(session)
  const saved = await fixture.ctx.sessionPersistence.open(session.id, 'read')
  const payload = join(fixture.root, 'local-budget-replay.json')
  try {
    await writeFile(payload, JSON.stringify({ header: saved.header, inherited: saved.inheritedEventCount,
      events: (await saved.read()).events, sessionId: session.id, ledger: fixture.ledger.root,
      project: fixture.project, scriptId: fixture.board.scriptId }), 'utf8')
  } finally { await saved.close() }
  const program = `
    import assert from 'node:assert/strict'
    import { readFile } from 'node:fs/promises'
    import { assertPaidVideoIntent, paidVideoIntent } from ${JSON.stringify(new URL('../src/video-intent.ts', import.meta.url).href)}
    const data = JSON.parse(await readFile(process.argv[1], 'utf8'))
    const state = paidVideoIntent.stateSchema.parse(data.events.reduce(paidVideoIntent.apply, paidVideoIntent.init(data.header, data.inherited)))
    const session = { id: data.sessionId, header: data.header }
    const agent = { id: session.id, session, inbox: { nextStep: [], nextTurn: [] } }
    const context = { get: () => undefined }
    const target = { projectDir: data.project, scriptId: data.scriptId, episode: 11 }
    const check = (amount) => assertPaidVideoIntent(context, { stateOf: () => state }, agent, { ...target,
      reservation: { status: 'authorized', reason: '', limitCents: 1000, settledCents: 0, reservedCents: 0,
        chargedAmount: amount, chargedUnit: 'CNY' } }, data.ledger, undefined, false)
    assert.equal(state.projectCeilings.at(-1).cents, 20)
    await check('0.20')
    await assert.rejects(check('0.50'), { code: 'BUDGET_EXCEEDED' })
    await assert.rejects(assertPaidVideoIntent(context, { stateOf: () => state }, agent, { ...target, retryId: 42 },
      data.ledger, undefined, false), { code: 'BUDGET_EXCEEDED', detail: /新的供应商重试没有可核实的预留报价/u })
  `
  execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', program, payload], {
    cwd: fileURLToPath(new URL('../../../../', import.meta.url)), timeout: 15_000,
  })
  expect(fixture.paidWrites).toEqual([])
}, 25_000)

it.each([
  'EP08-P02 场8-1·大厅', 'EP08-P02　场 8 – 1 ： 大厅', 'EP08-P02 场8-3　大厅（内景）',
])('uses only the numbered prefix for a scene caption: %s', (storyboardName) => {
  const board = { storyboardName, episodeId: 51, episodeCount: 8 }
  expect(nativeVideo.previewEpisode(board)).toEqual({ episode: 8, pack: 2 })
  expect(nativeVideo.inventoryVideoPack(storyboardName)).toEqual({ episode: 8, pack: 2 })
  expect(nativeVideo.previewEpisode({ ...board, episodeCount: 1 })).toEqual({ episode: null })
  expect(nativeVideo.previewEpisode({ ...board, episodeId: null })).toEqual({ episode: null })
  expect(nativeVideo.previewEpisode({ ...board, episodeCount: null })).toEqual({ episode: null })
  expect(nativeVideo.namedVideoPack(storyboardName)).toEqual({ episode: null })
})

it.each([
  'EP08-P1 场8-1·大厅 EP09-P1', 'EP08-P1 场8-1·第二集', 'EP08-P1 场8-1·大厅、P2',
  'EP08-P1 场8-1·大厅（第二包）', 'EP08-P1 场8-1·大厅第二版', 'EP08-P1 场8-1·第二组',
  'EP08-P1-v2 场8-1·大厅', 'EP08-G1 场8-1·大厅', 'EP08-P1 场8-1·大厅2',
  'EP08-P1 场8-1大厅', 'EP08-P1 场8-1·', 'EP08-P1 场8-0·大厅', 'EP08-P1 场8-1--大厅',
  'EP08-P1 场8-1·大厅\nEP08-P2', 'EP08-P1大厅', 'EP08-P1·大厅',
])('does not infer a pack from ambiguous or malformed scene metadata: %s', (storyboardName) => {
  expect(nativeVideo.inventoryVideoPack(storyboardName)).toEqual({ episode: null })
  expect(nativeVideo.previewEpisode({ storyboardName, episodeId: 51, episodeCount: 8 })).toEqual({ episode: null })
})

it.each([' ', '·'])('keeps the requested packs independent of the scene separator %j', async (separator) => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '生成第8集P1和P2', canvasEpisode: { episodeId: 51, episodeCount: 8 },
    canvasTitles: { 201: `EP08-P1 场8-1${separator}大厅`, 202: `EP08-P2 场8-1${separator}大厅` } })
  const video_previews = await Promise.all([201, 202].map(id => freezeForSubmit(fixture, id)))
  const check = await fixture.invoke({ method: 'check_video_scope', video_previews })
  expect(check.value).toMatchObject({ items: [1, 2].map(() => ({ episode: 8, status: 'covered' })) })
  expect(fixture.paidWrites).toEqual([])
  const submit = () => fixture.invoke({ method: 'submit_video_batch', video_previews })
  const result = await submit()
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  await submit()
  expect(fixture.paidWrites.toSorted()).toEqual([201, 202])
})

it('keeps a single pack limit when two scene labels match', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '只生成第8集P2', canvasEpisode: { episodeId: 51, episodeCount: 8 },
    canvasTitles: { 201: 'EP08-P1 场8-1·大厅', 202: 'EP08-P2 场8-1·大厅' } })
  const first = await freezeForSubmit(fixture, 201)
  const second = await freezeForSubmit(fixture, 202)
  await fixture.invoke({ method: 'submit_video', ...first })
  expect(fixture.paidWrites).toEqual([])
  await fixture.invoke({ method: 'submit_video', ...second })
  expect(fixture.paidWrites).toEqual([202])
})

it('checks the full priced scene inventory before sending a punctuated scene batch', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '把第8集已有的分镜生成一下。', referenceModel: true,
    canvasEpisode: { episodeId: 51, episodeCount: 8 }, canvasTitles: { 201: 'EP08-P1 场8-1·大厅', 202: 'EP08-P2 场8-1：远景' } })
  const video_previews = await Promise.all([201, 202].map(async id => ({
    ...await freezeForSubmit(fixture, id), estimated_cost_cny: '1.00', estimate_basis: 'fixture price',
  })))
  const actions = { operation: 'fill_missing', script_id: fixture.board.scriptId, include: [201, 202] }
  const partial = await fixture.invoke({ method: 'check_video_scope', actions, video_previews: video_previews.slice(1) })
  expect(partial.isError).toBe(true)
  expect(partial.value).toBeUndefined()
  const check = await fixture.invoke({ method: 'check_video_scope', actions, video_previews })
  expect(check.value).toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([])
  const checked = check.value as { actions: Record<string, unknown> }
  await fixture.invoke({ method: 'submit_video_batch', video_previews, actions: checked.actions })
  expect(fixture.paidWrites.toSorted()).toEqual([201, 202])
})

const completeFirstEpisode = { ...scopeCanvas, referenceModel: true,
  canvasEpisode: { episodeId: 51, episodeCount: 1 },
  canvasTitles: { 201: 'EP01-P1 场1-2 雪夜开门', 202: 'EP01-P2 廊下独白', 203: 'EP01-P3 场1-5 走进大厅' } }
const firstEpisodeCards = [201, 202, 203]

it.each([
  { request: '只生成第1集第2个分镜。', expected: 201 },
  { request: '第一集分镜都准备好了，只生成第1集第2个分镜。', expected: 201 },
  { request: '第一集分镜都准备好了，先把第一集的第二个分镜做成视频。', expected: 201 },
  { request: '第一集分镜都准备好了，只提交EP01-P2生成视频。', expected: 202 },
  { request: 'EP01的分镜已经排好了，请生成EP01-P2的视频。', expected: 202 },
])('keeps a single named video target with or without a ready backdrop: $request', async ({ request, expected }) => {
  const fixture = await host({ ...completeFirstEpisode, humanRequest: request })
  const previews = []
  for (const id of firstEpisodeCards) {
    previews.push({ id, ...await freezeForSubmit(fixture, id), estimated_cost_cny: '1.00', estimate_basis: 'fixture price' })
  }
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const item = previews.find(preview => preview.id === expected)!
  const wrong = previews.find(preview => preview.id === 203)!
  const actions = { operation: 'generate', script_id: fixture.board.scriptId, include: [expected] }
  const { id: _wrongId, ...wrongPreview } = wrong
  const wrongActions = { ...actions, include: [203] }
  const misleading = await fixture.invoke({ method: 'check_video_scope', ...wrongPreview, actions: wrongActions })
  expect(misleading.value ?? {}).not.toHaveProperty('actions.checked_ref')
  const refused = await fixture.invoke({ method: 'submit_video', ...wrongPreview, actions: wrongActions })
  if (!refused.isError) expect(refused.value).toMatchObject({ put_sent: false })
  expect(fixture.paidWrites).toEqual([])
  const { id: _id, ...preview } = item
  const checked = await fixture.invoke({ method: 'check_video_scope', ...preview, actions })
  expect(checked.value, JSON.stringify(checked.value ?? checked.content)).toHaveProperty('actions.checked_ref', expect.any(String))
  expect(checked.value).toMatchObject({ items: [{ storyboard_id: expected, status: 'covered' }], put_sent: false })
  expect(fixture.paidWrites).toEqual([])
  const verified = checked.value as { actions: Record<string, unknown> }
  const submit = () => fixture.invoke({ method: 'submit_video', ...preview, actions: verified.actions })
  const result = await submit()
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  await submit()
  expect(fixture.paidWrites).toEqual([expected])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  'EP01分镜已经排好了，只生成P2。',
  'EP01分镜已经排好了，只生成第2集P2。',
  '如果EP01分镜已经排好了，只生成第1集P2。',
  'EP01分镜还没排好，只生成第1集P2。',
  'EP01分镜已经排好了，只生成第1集P2或P3。',
  'EP01分镜已经排好了，同事说只生成第1集P2。',
  'EP01分镜已经排好了，第1集P2先让我审过再生成。',
  'EP01分镜已经排好了，只报价第1集P2。',
  'EP01分镜已经排好了，只生成第1集P2，总费用不超过0.5元。',
  'EP01分镜已经排好了，不要生成第1集P2。',
])('does not authorize a paid card from an ungrounded ready backdrop: %s', async (request) => {
  const fixture = await host({ ...completeFirstEpisode, humanRequest: request })
  const item = { ...await freezeForSubmit(fixture, 202), estimated_cost_cny: '1.00', estimate_basis: 'fixture price' }
  const actions = { operation: 'generate', script_id: fixture.board.scriptId, include: [202] }
  const checked = await fixture.invoke({ method: 'check_video_scope', ...item, actions })
  expect(checked.value ?? {}, JSON.stringify(checked.value ?? checked.content)).not.toHaveProperty('actions.checked_ref')
  const refused = await fixture.invoke({ method: 'submit_video', ...item })
  if (!refused.isError) expect(refused.value, JSON.stringify(refused.value ?? refused.content)).toMatchObject({ put_sent: false })
  const structured = await fixture.invoke({ method: 'submit_video', ...item, actions })
  if (!structured.isError) {
    expect(structured.value, JSON.stringify(structured.value ?? structured.content)).toMatchObject({ put_sent: false })
  }
  expect(fixture.paidWrites).toEqual([])
})

it.each([
  { request: '我看过了，请生成第8集第一包和第二包。', allowed: true },
  { request: '这两张预览我确认了，生成第8集第一包和第二包。', allowed: true },
  { request: '这两份预览我都看过了，制作第8集P1和P2的视频。', allowed: true },
  { request: '这两张预览我确认了，生成第8集第一张卡和第二张卡。', allowed: true },
  { request: '这两张预览我确认了。', allowed: false },
  { request: '这两张预览我确认了，等我批准再生成第8集第一包和第二包。', allowed: false },
  { request: '这三张预览我确认了，生成第8集第一包和第二包。', allowed: false },
  { request: '这两张预览我确认了，生成第8集P1或P2。', allowed: false },
  { request: '这两张预览我确认了，生成第8集第一包和第二包。', allowed: false, late: true },
  { request: '这两张预览我确认了，生成第8集第一包和第二包。', allowed: false, pending: true },
])('separates preview acknowledgement from permission to generate: $request (late=$late pending=$pending)', async (scenario) => {
  const { request, allowed, late, pending } = scenario
  const fixture = await host({ ...scopeCanvas,
    humanRequest: pending ? '第8集P1和P2先看预览，等同事批准再生成。' : '先准备第8集P1和P2的预览，不提交。',
    canvasEpisode: { episodeId: 51, episodeCount: 8 }, canvasTitles: { 201: 'EP08-P1', 202: 'EP08-P2', 203: 'EP08-P3' } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const prepare = async (id: number) => ({
    ...await freezeForSubmit(fixture, id), estimated_cost_cny: '1.00', estimate_basis: 'fixture price',
  })
  const previews = [await prepare(201)]
  if (!late) previews.push(await prepare(202))
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: request }] }))
  await fixture.agent.whenIdle()
  if (late) previews.push(await prepare(202))
  const actions = { operation: 'generate', script_id: fixture.board.scriptId, include: [201, 202] }
  const checked = await fixture.invoke({ method: 'check_video_scope', video_previews: previews, actions })
  const trace = JSON.stringify(checked.value ?? checked.content)
  if (!allowed) {
    expect(checked.value ?? {}, trace).not.toHaveProperty('actions.checked_ref')
    const denied = await fixture.invoke({ method: 'submit_video_batch', video_previews: previews, actions })
    if (!denied.isError) expect(denied.value).toMatchObject({ put_sent: false })
    expect(fixture.paidWrites).toEqual([])
    return
  }
  expect(checked.value, trace).toHaveProperty('actions.checked_ref', expect.any(String))
  expect(checked.value).toMatchObject({ items: [{ status: 'covered' }, { status: 'covered' }], put_sent: false })
  const verified = checked.value as { actions: Record<string, unknown> }
  const submit = () => fixture.invoke({ method: 'submit_video_batch', video_previews: previews, actions: verified.actions })
  expect((await submit()).isError).toBe(false)
  await submit()
  expect(fixture.paidWrites.toSorted()).toEqual([201, 202])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  '把第1集已有的分镜生成一下。',
  '请生成第1集所有已经建好的分镜视频。',
])('checks currently existing first-episode storyboards before sending only missing orders: %s', async (humanRequest) => {
  const fixture = await host({ ...completeFirstEpisode, humanRequest })
  const video_previews: PricedPreview[] = []
  for (const card of firstEpisodeCards) video_previews.push({
    ...await freezeForSubmit(fixture, card), estimated_cost_cny: '1.00', estimate_basis: 'fixture price',
  })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const priorKey = randomUUID()
  await fixture.ledger.begin({ method: 'storyboard_native_submit', scriptId: fixture.board.scriptId,
    idempotencyKey: priorKey, videoStoryboardId: 202, requestSha256: bodyHash({ priorKey }), quotedAmount: '1.00', quoteUnit: 'CNY' })
  await fixture.ledger.settle(priorKey, { outcome: 'accepted', httpStatus: 200, applicationCode: 200, responseSha256: null })
  const unsigned = await fixture.invoke({ method: 'submit_video_batch', video_previews })
  expect(unsigned.value, JSON.stringify(unsigned.content)).toMatchObject({ status: 'needs_inventory', put_sent: false })
  expect(fixture.paidWrites).toEqual([])
  const actions = { operation: 'fill_missing', script_id: fixture.board.scriptId, include: firstEpisodeCards }
  const check = await fixture.invoke({ method: 'check_video_scope', video_previews, actions })
  expect(check.isError, JSON.stringify(check.content)).toBe(false)
  expect(check.value).toMatchObject({ actions: { include: [201, 203] }, put_sent: false })
  expect(check.value).toHaveProperty('actions.checked_ref', expect.any(String))
  const proposed = await fixture.invoke({ method: 'check_video_scope', video_previews, actions: { ...actions, operation: 'generate' } })
  expect(proposed.value).toEqual(check.value)
  const checked = check.value as { actions: Record<string, unknown> }
  const changed = await fixture.invoke({ method: 'submit_video_batch',
    video_previews: video_previews.filter((_, index) => index !== 1), actions: { ...checked.actions, operation: 'generate' } })
  expect(changed.error?.message).toContain('提案未核对或用户任务、卡片、顺序、原键、报价已变动')
  expect(fixture.requests.filter(request => request.method === 'PUT')).toEqual([])
  const submit = () => fixture.invoke({ method: 'submit_video_batch',
    video_previews: video_previews.filter((_, index) => index !== 1), actions: checked.actions })
  const result = await submit()
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  await submit()
  expect(fixture.paidWrites.toSorted()).toEqual([201, 203])
  expect(await fixture.ledger.records()).toHaveLength(3)
  expect(await fixture.ledger.find(priorKey)).toMatchObject({ outcome: 'accepted' })
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  '把第1集已有的分镜生成一下。',
  '请生成第1集所有已经建好的分镜视频。',
  '第一集分镜都准备好了，帮我生成视频吧。',
])('holds "%s" when the provider returns only a gapped P2 inventory', async (humanRequest) => {
  const fixture = await host({ ...completeFirstEpisode, humanRequest,
    canvasTitles: { 202: 'EP01-P2 廊下独白' }, placements: { 202: { episodeId: 51, episodeCount: 1, sortOrder: 2 } } })
  const item = { ...await freezeForSubmit(fixture, 202), estimated_cost_cny: '1.00', estimate_basis: 'fixture price' }
  const result = await fixture.invoke({ method: 'check_video_scope', ...item,
    actions: { operation: 'fill_missing', script_id: fixture.board.scriptId, include: [202] } })
  expect(result.value).not.toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([])
})

it.each([
  ['麻烦生成第1集现在已有的分镜卡。', true],
  ['请生成第1集所有已经建好的分镜视频。', true],
  ['把第一集的全部已排好的分镜卡做成视频。', true],
  ['第1集已经排好的分镜都做成视频。', true],
  ['请用现有的第1集分镜卡生成视频。', true],
  ['第1集分镜已经排好了，麻烦直接制作视频。', false],
] as const)('checks existing cards by operand and action in "%s"', async (humanRequest, inventoryInput) => {
  const fixture = await host({ ...completeFirstEpisode, humanRequest })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const previews = []
  for (const card of firstEpisodeCards) previews.push(await freezeForSubmit(fixture, card))
  const actions = { operation: 'generate', script_id: fixture.board.scriptId, include: firstEpisodeCards }
  const unquoted = await fixture.invoke({ method: 'check_video_scope', actions, video_previews: previews })
  if (inventoryInput) {
    const unselected = await fixture.invoke({ method: 'check_video_scope', video_previews: previews })
    expect(unselected.isError).toBe(false)
    expect(unselected.value).toMatchObject({ status: 'needs_inventory', put_sent: false,
      scope_recovery: { reason: 'inventory_unverified', grants_approval: false } })
    expect((unselected.value as { next: string }).next).toContain('本次范围是当前分镜')
    expect(unselected.value).not.toHaveProperty('actions')
    const fields = ['estimated_cost_cny', 'estimate_basis']
    expect(unquoted.isError).toBe(false)
    expect(unquoted.value).toMatchObject({ status: 'unavailable', put_sent: false, required_fields: fields,
      scope_recovery: { layer: 'muse_local', paid_provider_decision: 'not_requested', grants_approval: false,
        reason: 'quote_missing', unresolved: fields, clarification: 'none_from_this_result', retry: 'only_after_evidence_changes' } })
    expect(unquoted.value).not.toHaveProperty('actions')
    expect(unquoted.value).not.toHaveProperty('selection')
  } else {
    expect(unquoted.isError).toBe(true)
    expect(JSON.stringify(unquoted.content)).toContain('actions.operation=fill_missing')
    expect(unquoted.value).toBeUndefined()
  }
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.paidWrites).toEqual([])
  const quoted = previews.map(item => ({ ...item, estimated_cost_cny: '1.00', estimate_basis: 'fixture price' }))
  const request = { method: 'check_video_scope', video_previews: quoted, actions: { ...actions, operation: 'fill_missing' } }
  const checked = await fixture.invoke(request)
  expect(checked.value, JSON.stringify(checked.content)).toHaveProperty('actions.checked_ref')
  expect(checked.value).toMatchObject({ put_sent: false, selection: { idempotency_keys: previews.map(item => item.idempotency_key) } })
  const verified = (checked.value as { actions: { checked_ref: string } }).actions
  const unpricedSubmit = await fixture.invoke({ method: 'submit_video_batch', actions: verified, video_previews: previews })
  expect(unpricedSubmit.isError).toBe(true)
  expect(JSON.stringify(unpricedSubmit.content)).toContain('核对回执缺少原报价，不能用旧引用代替本次核对。')
  const withoutRef = await fixture.invoke({ ...request, method: 'submit_video_batch', video_previews: previews })
  expect(withoutRef.isError).toBe(true)
  expect(JSON.stringify(withoutRef.content)).toContain('缺少逐卡 estimated_cost_cny 和 estimate_basis')
  expect(fixture.paidWrites).toEqual([])
  const proposed = await fixture.invoke({ ...request, actions })
  if (inventoryInput) expect(proposed.value).toEqual(checked.value)
  else expect(proposed.isError).toBe(true)
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' },
    content: [{ type: 'text', text: '麻烦快一点。这集的进度到哪一步了？' }] }))
  await fixture.agent.whenIdle()
  expect((await fixture.invoke(request)).value).toMatchObject({
    actions: { checked_ref: verified.checked_ref },
  })
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

it('keeps invalid references, malformed prices and submit attempts out of quote recovery', async () => {
  const fixture = await host({ ...completeFirstEpisode, humanRequest: '请用现有的第1集分镜卡生成视频。' })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const video_previews = await Promise.all(firstEpisodeCards.map(card => freezeForSubmit(fixture, card)))
  const actions = { operation: 'fill_missing', script_id: fixture.board.scriptId, include: firstEpisodeCards }
  for (const [overrides, expected] of [[{ target_refs: [99] }, '目标与当前任务'],
    [{ evidence_refs: ['old-event#1:1'] }, '没有对应当前用户事件'],
    [{ checked_ref: 'a'.repeat(64) }, '回执缺少原报价']] as const) {
    const result = await fixture.invoke({ method: 'check_video_scope', video_previews, actions: { ...actions, ...overrides } })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain(expected)
    expect(result.value).toBeUndefined()
  }
  const malformed = await fixture.invoke({ method: 'check_video_scope', actions,
    video_previews: video_previews.map((item, index) => index === 1 ? { ...item, estimated_cost_cny: '1.00' } : item) })
  expect(malformed.isError).toBe(true)
  expect(JSON.stringify(malformed.content)).toContain('requires a positive CNY amount and estimate_basis')
  expect(malformed.value).toBeUndefined()
  const overBudget = await fixture.invoke({ method: 'check_video_scope', actions: { ...actions, max_cents: 50 },
    video_previews: video_previews.map((item, index) => index === 1 ? { ...item, estimated_cost_cny: '1.00', estimate_basis: 'fixture price' } : item) })
  expect(overBudget.isError).toBe(true)
  expect(JSON.stringify(overBudget.content)).toContain('候选清单报价合计超出提案上限')
  expect(overBudget.value).toBeUndefined()
  const submit = await fixture.invoke({ method: 'submit_video_batch', video_previews, actions })
  expect(submit.isError).toBe(true)
  expect(JSON.stringify(submit.content)).toContain('缺少逐卡 estimated_cost_cny')
  expect(submit.value).toBeUndefined()
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it('reports missing actions for an ordered board without treating it as a payable selection', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '第11集P2先做成视频，剩下的卡暂时等一会儿。' })
  const item = await freezeForSubmit(fixture, 202)
  const result = await fixture.invoke({ method: 'check_video_scope', ...item })
  expect(result.isError).toBe(false)
  expect(result.value).toMatchObject({ status: 'needs_inventory', put_sent: false,
    required_fields: ['actions', 'estimated_cost_cny', 'estimate_basis'],
    scope_recovery: { reason: 'inventory_unverified', grants_approval: false, clarification: 'none_from_this_result' },
  })
  expect((result.value as { next: string }).next).toContain('附 actions 核对选择')
  expect(result.value).not.toHaveProperty('actions')
  expect(fixture.paidWrites).toEqual([])
})

it('uses a ready storyboard inventory as input to a separate explicit video request', async () => {
  const ids = Array.from({ length: 10 }, (_, index) => 201 + index)
  const fixture = await host({ ...completeFirstEpisode, videoBatchMaxItems: ids.length,
    humanRequest: '第一集分镜都准备好了，帮我生成视频吧。',
    canvasTitles: Object.fromEntries(ids.map((id, index) => [id, `EP01-P${index + 1}`])),
    placements: Object.fromEntries(ids.map((id, index) => [id, { episodeId: 51, episodeCount: 1, sortOrder: index + 1 }])),
  })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const previews: PricedPreview[] = []
  for (const card of ids) {
    previews.push({ ...await freezeForSubmit(fixture, card), estimated_cost_cny: '1.00', estimate_basis: 'fixture price' })
  }
  const actions = { operation: 'fill_missing', script_id: fixture.board.scriptId, include: ids }
  const checked = await fixture.invoke({ method: 'check_video_scope', actions, video_previews: previews })
  expect(checked.value, JSON.stringify(checked.value ?? checked.content)).toHaveProperty('actions.checked_ref', expect.any(String))
  expect(checked.value, JSON.stringify(checked.value ?? checked.content)).toMatchObject({
    items: ids.map(storyboard_id => ({ storyboard_id, episode: 1, status: 'covered' })),
    put_sent: false,
  })
  expect(fixture.paidWrites).toEqual([])
  const verified = checked.value as { actions: Record<string, unknown> }
  const submit = () => fixture.invoke({ method: 'submit_video_batch', video_previews: previews, actions: verified.actions })
  const submitted = await submit()
  expect(submitted.isError, JSON.stringify(submitted.content)).toBe(false)
  expect(fixture.paidWrites.toSorted()).toEqual(ids)
  await submit()
  expect(fixture.paidWrites.toSorted()).toEqual(ids)
  expect(ask).not.toHaveBeenCalled()
})

it('continues an active first episode through a direct follow-up and a progress question without renewing it', async () => {
  const fixture = await host({ ...completeFirstEpisode, humanRequest: '生成第一集。' })
  const intent = await fixture.ctx.sessionProjections.register(paidVideoIntent)
  onTestFinished(() => intent.dispose())
  const original = intent.stateOf(fixture.agent.session).messageId
  for (const text of ['你直接做，别找那么多理由了。', '现在做到哪里了？']) {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const projection = intent.stateOf(fixture.agent.session)
  expect(projection).toMatchObject({ messageId: original, grant: { first: 1, last: 1 } })
  const previews: Awaited<ReturnType<typeof freezeForSubmit>>[] = []
  for (const card of firstEpisodeCards) previews.push(await freezeForSubmit(fixture, card))
  const check = await fixture.invoke({ method: 'check_video_scope', video_previews: previews })
  expect(check.value).toMatchObject({ items: firstEpisodeCards.map(storyboard_id => ({ storyboard_id, episode: 1, status: 'covered' })), put_sent: false })
  expect(fixture.paidWrites).toEqual([])
  const submit = () => fixture.invoke({ method: 'submit_video_batch', video_previews: previews })
  const result = await submit()
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  await submit()
  expect(fixture.paidWrites.toSorted()).toEqual(firstEpisodeCards)
})

it.each([
  { followup: '' },
  { followup: '现在进行到第几步了？' },
  { followup: '这集目前做到哪个环节了？' },
  { followup: '这集进展怎么样了？', checkFirst: true },
  { followup: '这集还要等多久？' },
  { followup: '按原计划接着做吧。' },
  { followup: '继续吧。' },
  { followup: '那就照刚才说的接着做。', checkFirst: true },
  { followup: '好的，按刚才的来。', checkFirst: true },
  { followup: '收到，照上轮定好的继续跑吧。', checkFirst: true },
  { followup: '进度到哪儿了？' },
])('uses the original prepared key after the native operator order and "$followup"', async ({ followup, checkFirst }) => {
  const fixture = await host({ ...completeFirstEpisode, humanRequest: '先备分镜预览，视频先不提交。' })
  const intent = await fixture.ctx.sessionProjections.register(paidVideoIntent)
  onTestFinished(() => intent.dispose())
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const item = { ...await freezeForSubmit(fixture, 202), estimated_cost_cny: '1.00', estimate_basis: 'fixture price' }
  const request = { method: 'check_video_scope', ...item,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [202] } }
  const say = async (text: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const read = () => intent.stateOf(fixture.agent.session)
  const prepared = read()
  expect(prepared.grant).toBeNull()
  expect(fixture.paidWrites).toEqual([])
  await say('生成第1集。')
  const approved = read()
  expect(approved).toMatchObject({ grant: { kind: 'episodes', first: 1, last: 1 }, interrupted: false })
  expect(approved.messageId).not.toBe(prepared.messageId)
  const early = checkFirst ? (await fixture.invoke(request)).value : undefined
  if (checkFirst) expect(early).toHaveProperty('actions.checked_ref')
  if (followup) await say(followup)
  const checked = await fixture.invoke(request)
  const current = read()
  const trace = { sameInstruction: current.messageId === approved.messageId, grant: current.grant,
    missing: current.evidence?.missing, interrupted: current.interrupted, response: checked.value ?? checked.content }
  expect(checked.value, JSON.stringify(trace)).toMatchObject({ items: [{ status: 'covered' }], put_sent: false })
  expect(checked.value, JSON.stringify(trace)).toHaveProperty('actions.checked_ref', expect.any(String))
  if (early) expect(checked.value).toHaveProperty('actions.checked_ref', (early as { actions: { checked_ref: string } }).actions.checked_ref)
  expect(current).toBe(approved)
  expect(fixture.paidWrites).toEqual([])
  const verified = checked.value as { actions: Record<string, unknown> }
  const submitted = await fixture.invoke({ method: 'submit_video', ...item, actions: verified.actions })
  expect(submitted.isError, JSON.stringify(submitted.content)).toBe(false)
  expect((await fixture.ledger.find(item.idempotency_key))?.outcome).toBe('accepted')
  const original = await fixture.invoke({ method: 'reconcile_video', project_dir: fixture.root, idempotency_key: item.idempotency_key })
  expect(original.isError, JSON.stringify(original.content)).toBe(false)
  expect(fixture.paidWrites).toEqual([202])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { before: '生成第1集。', after: '麻烦你直接执行吧。' },
  { before: '生成第1集。', after: '别等了，往下做吧。' },
  { before: '暂停。', after: '那就照刚才说的接着做。' },
  { before: '准备第1集预览，等我确认再提交。', after: '好的，按刚才的来。' },
  { before: '只报第1集的费用，不生成。', after: '收到，照上轮定好的继续跑吧。' },
  { before: '生成第1集，总费用不超过1元。', after: '好的，按刚才的来。', price: '2.00' },
  { before: '生成第1集。', after: '按刚才的来，改做第2集。' },
  { before: '生成第1集。', after: '按刚才的来，交给同事执行。' },
  { before: '生成第1集。', after: '照刚才说的做？还是先等我确认。' },
  { before: '只准备第1集的预览，不生成。', after: '继续吧。' },
  { after: '第1集分镜都准备好了。' },
  { after: '第1集分镜已经备好了，先看预览，等我批准再生成。' },
  { after: '第1集分镜都准备好了，第2集生成视频。' },
  { after: '第1集分镜都准备好了，帮我生成视频吧，先别提交。' },
  { after: '第1集分镜没准备好，帮我生成视频吧。' },
  { after: '第1集分镜都准备好了，帮我看看成片。' },
])('does not widen or create payment intent from "$after" with prior "$before"', async ({ before, after, price }) => {
  const fixture = await host({ ...completeFirstEpisode, humanRequest: '先备分镜预览，视频先不提交。' })
  const item = { ...await freezeForSubmit(fixture, 202), estimated_cost_cny: price ?? '1.00', estimate_basis: 'fixture price' }
  for (const text of before === '暂停。' ? ['生成第1集。', before, after] : before ? [before, after] : [after]) {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  for (const operation of ['generate', 'fill_missing']) {
    const actions = { operation, script_id: fixture.board.scriptId, include: [202] }
    const checked = await fixture.invoke({ method: 'check_video_scope', ...item, actions })
    expect(checked.value ?? {}, JSON.stringify(checked.value ?? checked.content)).not.toHaveProperty('actions.checked_ref')
    expect((await fixture.invoke({ method: 'submit_video', ...item, actions })).isError).toBe(true)
  }
  expect(fixture.paidWrites).toEqual([])
})

it.each(['awaiting approval', 'paused', 'mixed instruction', 'different episode'])(
  'keeps the prepared key unpaid for %s and a progress question', async (mode) => {
    const fixture = await host({ ...completeFirstEpisode, humanRequest: mode === 'awaiting approval'
      ? '先准备第1集的预览，等我确认再生成。' : '先备分镜预览，视频先不提交。' })
    const item = { ...await freezeForSubmit(fixture, 202), estimated_cost_cny: '1.00', estimate_basis: 'fixture price' }
    const ask = vi.fn()
    fixture.ctx.provide('userQuestions', { ask })
    const order = mode === 'different episode' ? '生成第2集。' : '生成第1集。'
    const followup = mode === 'mixed instruction' ? '这集目前做到哪个环节了？我先过目，等我确认再提交。' : '这集目前做到哪个环节了？'
    for (const text of [order, ...(mode === 'paused' ? ['暂停。'] : []), followup, '继续吧。']) {
      fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
      await fixture.agent.whenIdle()
    }
    const checked = await fixture.invoke({ method: 'check_video_scope', ...item,
      actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [202] } })
    expect(checked.value ?? {}).not.toHaveProperty('actions.checked_ref')
    expect((await fixture.invoke({ method: 'submit_video', ...item })).isError).toBe(true)
    expect(fixture.paidWrites).toEqual([])
    expect(ask).not.toHaveBeenCalled()
  },
)

it('keeps the prior first-episode scope for read-only reconciliation after production settings change', async () => {
  const fixture = await host({ ...completeFirstEpisode, humanRequest: '生成第一集。' })
  const items = []
  for (const card of firstEpisodeCards) items.push(await freezeForSubmit(fixture, card))
  for (const text of ['先建卡，绑所有的资产（场景、人物、音频），然后生成720p，再转高清，拼高清成片给我，不要出现字幕。', '到哪了？']) {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const check = await fixture.invoke({ method: 'check_video_scope', video_previews: items })
  expect(check.value).toMatchObject({ put_sent: false,
    items: firstEpisodeCards.map(storyboard_id => ({ storyboard_id, status: 'not_covered',
      scope_feedback: { kind: 'continuation_needs_reconciliation', episode: 1, grants_approval: false } })) })
  expect((await fixture.invoke({ method: 'submit_video_batch', video_previews: items })).isError).toBe(true)
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

it.each(['暂停。', '先给我看预览。', '换到项目9981。', '你能生成720p再转高清吗？'])(
  'leaves new writes blocked after %s and a scope-free continuation', async (pause) => {
    const fixture = await host({ ...completeFirstEpisode, humanRequest: '生成第一集。' })
    const item = await freezeForSubmit(fixture, 202)
    for (const text of [pause, '你直接做，别找那么多理由了。']) {
      fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
      await fixture.agent.whenIdle()
    }
    const check = await fixture.invoke({ method: 'check_video_scope', ...item })
    expect(check.value).toMatchObject({ items: [{ status: 'not_covered' }], put_sent: false })
    expect((await fixture.invoke({ method: 'submit_video', ...item })).isError).toBe(true)
    expect(fixture.paidWrites).toEqual([])
  },
)

it.each([2708, 9981])('keeps first-episode reconciliation feedback within explicitly named project %i', async (projectId) => {
  const fixture = await host({ ...completeFirstEpisode, projectId: 2708,
    humanRequest: `按顺序完成《测试项目》第1至1集，剧变项目${projectId}。实际付费生成已经授权。现在开始。` })
  const item = await freezeForSubmit(fixture, 202)
  const intent = await fixture.ctx.sessionProjections.register(paidVideoIntent)
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' },
    content: [{ type: 'text', text: '先建卡，绑所有的资产，然后生成720p，再转高清，拼高清成片给我，不要出现字幕。' }] }))
  await fixture.agent.whenIdle()
  expect(intent.stateOf(fixture.agent.session)).toMatchObject({ projectId, grant: null, evidence: { pending_episode: 1 } })

  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const check = await fixture.invoke({ method: 'check_video_scope', ...item })
  expect(check.isError, JSON.stringify(check.content)).toBe(false)
  expect(check.value).toMatchObject({ items: [{ status: 'not_covered', script_id: 2708, storyboard_id: 202 }], put_sent: false })
  if (projectId === fixture.board.scriptId) {
    expect(check.value).toMatchObject({ items: [{ scope_feedback: {
      kind: 'continuation_needs_reconciliation', episode: 1, grants_approval: false,
    } }] })
    expect(check.value).toHaveProperty('items.0.scope_feedback.next', expect.stringContaining('先按原键查原单'))
  } else {
    expect(check.value).not.toHaveProperty('items.0.scope_feedback')
  }
  expect((await fixture.invoke({ method: 'submit_video', ...item })).isError).toBe(true)
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

it.each([true, false])('checks the latest same-card receipt and asks once about a multi-shot pack, consent %s', async (consent) => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '先准备，不生成',
    canvasPrompt: '镜头1：@[Lead](lead) steps in.\n镜头2：@[Lead](lead) sits down.' })
  const items = await Promise.all([201, 202, 203].map(id => freezeForSubmit(fixture, id)))
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '生成第11集第2镜' }] }))
  await fixture.agent.whenIdle()
  const ask = vi.fn(async (_input: { questions: { question: string }[] }) => ({
    answers: [{ selected: [consent ? '提交以上分镜生成视频（计费）' : '仅保留预览'] }],
  }))
  fixture.ctx.provide('userQuestions', { ask })
  const scope = await fixture.invoke({ method: 'check_video_scope', video_previews: items })
  expect(scope.value).toMatchObject({ items: [{ status: 'not_covered' }, { status: 'needs_confirmation' },
    { status: 'not_covered' }], put_sent: false })
  expect(scope.value).toHaveProperty('items.1.shot_scope', { requested: [2], pack: 2, preview_markers: [1, 2] })
  expect(ask).not.toHaveBeenCalled()
  await fixture.invoke({ method: 'submit_video_batch', video_previews: items })
  expect(ask).toHaveBeenCalledOnce()
  expect(fixture.paidWrites).toEqual(consent ? [202] : [])
  for (const item of [items[0], items[1], items[1], items[2]]) await fixture.invoke({ method: 'submit_video', ...item })
  expect(ask).toHaveBeenCalledOnce()
  expect(ask.mock.calls[0]?.[0].questions[0]?.question).toContain('整张')
  expect(ask.mock.calls[0]?.[0].questions[0]?.question).toContain('卡内镜号 1、2')
  expect(fixture.paidWrites).toEqual(consent ? [202] : [])
})

it('refuses the same numbered P card with contradictory shot markers even when the operator would accept a question', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '生成第11集第2镜',
    canvasTitles: { 201: '第11集第2镜', 202: 'EP11-P2', 203: 'EP11-P3' },
    canvasPrompts: { 201: '第2镜：@[Lead](lead) enters.', 202: '镜头8：@[Lead](lead) sits.\n镜头9：@[Lead](lead) leaves.' } })
  const items = await Promise.all([201, 202, 203].map(id => freezeForSubmit(fixture, id)))
  const ask = vi.fn(async () => ({ answers: [{ selected: ['提交以上分镜生成视频（计费）'] }] }))
  fixture.ctx.provide('userQuestions', { ask })
  const scope = await fixture.invoke({ method: 'check_video_scope', video_previews: items })
  await fixture.invoke({ method: 'submit_video', ...items[1] })
  expect(fixture.paidWrites).toEqual([])
  expect(ask).not.toHaveBeenCalled()
  expect(scope.value).toMatchObject({ items: [{ status: 'covered' }, { status: 'not_covered' }, { status: 'not_covered' }] })
  expect(scope.value).toHaveProperty('selection', { episode: 11, shot: 2, idempotency_keys: [items[0]?.idempotency_key] })
  expect(scope.value).toHaveProperty('items.1.shot_scope', { requested: [2], pack: 2, preview_markers: [8, 9] })
  expect(scope.value).toHaveProperty('items.1.reason', expect.stringContaining('先按原键查单'))
  const receipt = vi.spyOn(scopeEvidence, 'hasCurrentPreview').mockResolvedValueOnce(false)
  try {
    const missing = await fixture.invoke({ method: 'check_video_scope', ...items[0] })
    expect(missing.value).toMatchObject({ items: [{ status: 'not_covered' }] })
  } finally { receipt.mockRestore() }
  await fixture.invoke({ method: 'submit_video_batch', video_previews: items })
  expect(fixture.paidWrites).toEqual([201])
})

it('resolves a uniquely identified single shot from the native preview instead of assuming the pack number', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '生成第11集第2镜',
    canvasTitles: { 201: '第11集第2镜' }, canvasPrompt: '第2镜：@[Lead](lead) enters the courtyard.' })
  const item = await freezeForSubmit(fixture, 201)
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  await fixture.invoke({ method: 'submit_video', ...item })
  await fixture.invoke({ method: 'submit_video', ...item })
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.paidWrites).toEqual([201])
})

it.each([
  { order: '第11集只生成P1和P3，跳过P2。', expected: [201, 203] },
  { order: '第11集只生成第1个分镜和第3个分镜，排除第2个分镜。', expected: [202, 203] },
])('submits one exact sparse selection without filling the excluded gap: $order', async ({ order, expected }) => {
  const fixture = await host({ ...scopeCanvas, humanRequest: order })
  const items = await Promise.all([201, 202, 203].map(id => freezeForSubmit(fixture, id)))
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  for (const item of items) await fixture.invoke({ method: 'submit_video', ...item })
  await fixture.invoke({ method: 'submit_video_batch', video_previews: [items[0]] })
  await fixture.invoke({ method: 'submit_video_batch', video_previews: items.slice(0, 2) })
  expect(fixture.paidWrites).toEqual([])
  const sent = await fixture.invoke({ method: 'submit_video_batch', video_previews: items })
  expect(sent.isError, JSON.stringify(sent.content)).toBe(false)
  await fixture.invoke({ method: 'submit_video_batch', video_previews: items })
  expect(ask).not.toHaveBeenCalled()
  expect([...fixture.paidWrites].sort()).toEqual(expected)
})

it('requires independent single-shot evidence for each member of a sparse physical selection', async () => {
  const canvasTitles = { 201: '第11集第1镜', 202: '第11集第2镜', 203: '第11集第3镜' }
  const fixture = await host({ ...scopeCanvas, humanRequest: '第11集只生成第1镜和第3镜，跳过第2镜。', canvasTitles,
    canvasPrompts: { 201: '镜头1：@[Lead](lead) enters.', 202: '第2镜：@[Lead](lead) sits.',
      203: '第3镜：@[Lead](lead) leaves.' } })
  const items = await Promise.all([201, 202, 203].map(id => freezeForSubmit(fixture, id)))
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const inspected = await fixture.invoke({ method: 'check_video_scope', video_previews: items })
  expect(inspected.value).toMatchObject({ items: [{ status: 'covered' }, { status: 'not_covered' }, { status: 'covered' }] })
  const submitted = await fixture.invoke({ method: 'submit_video_batch', video_previews: items })
  expect(submitted.isError, JSON.stringify(submitted.content)).toBe(false)
  await fixture.invoke({ method: 'submit_video_batch', video_previews: items })
  expect(ask).not.toHaveBeenCalled()
  expect([...fixture.paidWrites].sort()).toEqual([201, 203])
})

it('rejects missing identities and changed live shots before offering a paid choice', async () => {
  const client = new JubianClient({ credential: () => Promise.reject(new Error('unexpected lookup')) })
  const target = { scriptId: 12, episode: 11, projectDir: tmpdir() }
  expect(await nativeVideo.currentShotVersion(client, target)).toBe(false)
  expect(await nativeVideo.currentShotVersion(client, { ...target, storyboardId: 12 })).toBe(false)
  const canvasTitles = { 201: '第11集第1镜' }
  const fixture = await host({ ...scopeCanvas, humanRequest: '生成第11集第1镜', canvasTitles,
    canvasPrompt: '第1镜：@[Lead](lead) closes the door.' })
  const item = await freezeForSubmit(fixture, 201)
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  canvasTitles[201] = 'EP11-P3'
  const read = await fixture.invoke({ method: 'check_video_scope', ...item })
  expect(read.value).toMatchObject({ items: [{ status: 'not_covered' }] })
  await fixture.invoke({ method: 'submit_video', ...item })
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.paidWrites).toEqual([])
})

it('does not treat another session’s unreceipted P number as a shot or offer payment', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '生成第9集第1镜' })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const read = await fixture.invoke({ method: 'check_video_scope', preview_path: fixture.plan.preview_path,
    idempotency_key: fixture.plan.idempotencyKey })
  expect(read.value).toMatchObject({ items: [{ status: 'not_covered' }] })
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.paidWrites).toEqual([])
})

it('rejects ambiguous inventory instead of guessing ordinals and ignores unrelated episodes in scope lookup', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '只生成第11集第1个分镜',
    canvasTitles: { 201: 'EP11-P1', 202: 'EP11-P1', 203: 'EP12-P2' } })
  const items = await Promise.all([201, 202, 203].map(id => freezeForSubmit(fixture, id)))
  const read = await fixture.invoke({ method: 'check_video_scope', video_previews: items })
  expect(read.value).toMatchObject({ items: items.map(() => ({ status: 'not_covered' })) })
  await fixture.invoke({ method: 'submit_video_batch', video_previews: items })
  expect(fixture.paidWrites).toEqual([])
})

it('rejects a replacement user event between bound selection and watch creation', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '生成第11集，只做第2个分包' })
  const items = await Promise.all([201, 202].map(id => freezeForSubmit(fixture, id)))
  const original = scopeEvidence.assertPaidVideoIntent
  const changed = vi.spyOn(scopeEvidence, 'assertPaidVideoIntent').mockImplementationOnce(async (...args) => {
    const result = await original(...args)
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '停止' }] }))
    await fixture.agent.whenIdle()
    return result
  })
  try {
    const aborted = await fixture.invoke({ method: 'submit_video_batch', video_previews: items })
    expect(JSON.stringify(aborted.content)).toContain('指令已更新')
    expect(fixture.paidWrites).toEqual([])
  } finally { changed.mockRestore() }
})

it('returns just the requested key from a wider read and never submits the other two previews', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '生成第11集，只做第2个分包' })
  const items = await Promise.all([201, 202, 203].map(id => freezeForSubmit(fixture, id)))
  const result = await fixture.invoke({ method: 'check_video_scope', video_previews: items })
  expect(result.value).toMatchObject({ selection: { episode: 11, pack: 2, idempotency_keys: [items[1]?.idempotency_key] },
    items: [{ status: 'not_covered' }, { status: 'covered' }, { status: 'not_covered' }], put_sent: false })
  const selected = await fixture.invoke({ method: 'submit_video_batch', video_previews: items })
  expect(selected.isError, JSON.stringify(selected.content)).toBe(false)
  expect(fixture.paidWrites).toEqual([202])
  for (const item of items) await fixture.invoke({ method: 'submit_video', ...item })
  await fixture.invoke({ method: 'submit_video', ...items[1] })
  expect(fixture.paidWrites).toEqual([202])
})

it('selects the first storyboard by current provider order even when it is P2, not P1', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '只生成第11集第1个分镜' })
  const items = await Promise.all([201, 202, 203].map(id => freezeForSubmit(fixture, id)))
  const result = await fixture.invoke({ method: 'check_video_scope', video_previews: items })
  expect(result.value).toMatchObject({ selection: { storyboard_ordinal: 1, idempotency_keys: [items[1]?.idempotency_key] } })
  await fixture.invoke({ method: 'submit_video_batch', video_previews: items })
  expect(fixture.paidWrites).toEqual([202])
  for (const item of items) await fixture.invoke({ method: 'submit_video', ...item })
  expect(fixture.paidWrites).toEqual([202])
})

async function episodeFixture(humanRequest: string, projectLimit = '500', configuredLimit?: number) {
  const fixture = await host({ ...scopeCanvas, loopback: false, generationWatch: false, humanRequest,
    canvasEpisode: { episodeId: 711, episodeCount: 11 } })
  const { ledger, board } = fixture
  const path = join(ledger.root, 'authorization.json')
  const authorization = JSON.stringify({ version: 1, projects: { [board.scriptId]: { limit: projectLimit, unit: 'CNY' } },
    episode_video_limits: { [board.scriptId]: { 711: configuredLimit } } })
  await writeFile(path, authorization)
  const items = await Promise.all([201, 202, 203].map(async id => ({ ...await freezeForSubmit(fixture, id),
    estimated_cost_cny: '2.00', estimate_basis: 'fixture price' })))
  const record = async (episodeId: number | undefined, amount: string, outcome: 'accepted' | 'unknown') => {
    const key = randomUUID()
    await ledger.begin({ method: 'storyboard_native_submit', scriptId: board.scriptId, idempotencyKey: key,
      requestSha256: bodyHash({ key }), ...(episodeId === undefined ? {} : { videoEpisodeId: episodeId }),
      quotedAmount: amount, quoteUnit: 'CNY' })
    await ledger.settle(key, { outcome, httpStatus: null, applicationCode: null, responseSha256: null })
  }
  const check = (selected = items) => fixture.invoke({ method: 'check_video_scope', video_previews: selected })
  const send = (selected = items) => fixture.invoke({ method: 'submit_video_batch', video_previews: selected })
  const writes = () => fixture.requests.filter(call => call.method === 'PUT')
  return { ...fixture, path, authorization, items, record, check, send, writes }
}

it.each([
  { text: '麻烦把第11集的 P1 跟 P3 这两包一起发去生成视频，出完给我看成片', selected: [201, 203] },
  { text: '第11集这次只要开拍第一张分镜卡，结果出来通知我', selected: [202] },
  { text: '请把第11集P1到P3中的P2排除，其他两包照常提交生成', selected: [201, 203] },
  { text: '按片场的安排，给我生成第11集P3的视频，多谢了', selected: [203] },
  { text: '给我把第11集的第一包与第12集的第二包同时生成视频', selected: [201, 204], multi: true },
  { text: '这轮要生成：第11集的第三包、第12集的第一包。', selected: [203, 205], multi: true },
  { text: '第12集先搁置，这次第11集先别做P2，其他都生成，字幕和配乐也补上。', selected: [201, 203], multi: true, initial: '生成第12集' },
  { text: '先帮我把第11集P1下单', selected: [201] },
  { text: '这回请把11集做成片子，配乐我自己来。', selected: [201, 202, 203], multi: true },
  { text: '麻烦把11集P1，12集P2一起生成。', selected: [201, 204], multi: true },
  { text: '第11集出成片，第12集只生成P2', selected: [201, 202, 203, 204], multi: true },
  { text: '第11集的P1和第11集的P3都给我生成视频，做完告诉我第12集的素材情况', selected: [201, 203], multi: true },
  { text: '请给第11集做视频，本次最多6元，做完列出素材清单', selected: [201, 202, 203] },
  { text: '把第11集现有分镜卡全部生成视频，合计三张卡，成片由我审。', selected: [201, 202, 203] },
  { text: '第 11 集按现在的卡序，开头和末尾那两张做成正片。', selected: [202, 203] },
  { text: '选好的两包现在提交生成视频。', initial: '第11集我选P1、P3，先不要下单。', selected: [201, 203] },
  { text: '原先那集先放着，改为生成第12集P1。', initial: '生成第11集', selected: [205], multi: true },
  { text: '第11集先不出P2，P1还有P3按已有分镜直接做成正片。', selected: [201, 203] },
  { text: '预览我看过了，照现在的分镜给11集出片，12集帮忙查一下道具。', selected: [201, 202, 203], multi: true },
  { text: '给我出片：按当前卡序，11集前两张，12集末尾那张。', selected: [201, 202, 204], multi: true },
  { text: '11集和12集现有的五张卡一起做成视频，11集的P02除外。', selected: [201, 203, 204, 205], multi: true },
  { text: '就按上次选的那两张出片，做完我自己审。', initial: '11集这边先选定 P01 跟 P03，只看预览。', selected: [201, 203] },
  { text: '这次改成给12集第二包出片，11集暂时搁置。', initial: '生成第11集', selected: [204], multi: true },
  { text: '第11集P2只查报价，P3按现有分镜做成视频，其他包先别动。', selected: [203] },
  { text: '报价我核对过了，按剧本把11集做成视频，高清后人工验收。', selected: [201, 202, 203], multi: true },
  { text: '第11集的头尾两张做成视频，剩下的别动。', selected: [202, 203] },
  { text: '第11集先不要处理。第12集现有的两张卡都按剧本做成视频，终审由我负责。', selected: [204, 205], multi: true },
  { text: '上轮选中的那两张现在可以提交做成视频了，我自己审片。', initial: '选中第11集P1和P3，别下单。', selected: [201, 203] },
  { text: '决定好了，给11集出正片。后期先不做，不用逐张问我，最终我自己审。', selected: [201, 202, 203], multi: true },
  { text: '我先下班了，第11集P3和第12集P1的视频任务下发到剧变，其他的保持不动。', selected: [203, 205], multi: true },
  { text: '11集和12集分别发起视频任务，各自只要P1，合计两张。', selected: [201, 205], multi: true },
  { text: '请把第11集第一张（P02）和最后一张（P3）做成视频。', selected: [202, 203] },
  { text: '把第11集卡片的视频投到剧变去，拍完我来审核。', selected: [201, 202, 203], multi: true },
  { text: '第11集P2我自己做，剩下的按当前分镜卡做成正片。', selected: [201, 203] },
  { text: '第11、12集每一集的P1和P2都生成视频，合计四包，不需要每一包都确认。', selected: [201, 202, 204, 205], multi: true },
  { initial: '第11集选定P2和P3，先不下单。', text: '这两张看过了，决定不变，就按前面的选择提交出片。', selected: [202, 203] },
  { initial: '先把第11集P1和第12集P2的预览给我看看，先别提交。', text: '我看完了，照上面那两个预览把视频任务提交给剧变。',
    selected: [201, 204], multi: true },
  { initial: '帮我查一下第11集P1和P3报价，不提交。', text: '选刚才查的那两包，下单生成视频。', selected: [201, 203] },
  { initial: '第11集先选P3，先不付费。', text: '上面定的那包视频任务现在发出去就行。', selected: [203] },
  { text: '第11集P2的视频生成任务发到剧变，不用我逐一过目，做完通知我。', selected: [202] },
  { text: '请将第11集P1与P3投到视频生成队列，成片我自己一包一包看。', selected: [201, 203] },
  { text: '第11集第一包只查费用，另外两包P2和P3做成正片。第12集留给同事。', selected: [202, 203], multi: true },
  { initial: '我想先看看第11集P1和P3的报价，不要下单。', text: '范围不变，现在正式提交生成视频。', selected: [201, 203] },
  { initial: '只给第11集P1和P3做个预览，先别生成。', text: '这两包的预览看好了，交到视频生成队列吧。', selected: [201, 203] },
  { initial: '只选第11集和第12集的全部卡，先存好。', text: '保持我的选择，现在全部交剧变出视频。', multi: true, selected: [201, 202, 203, 204, 205] },
  { initial: '先报一下做11集整集视频的价格。', text: '行，刚询过价的全片现在下视频单。', selected: [201, 202, 203] },
  { initial: '11集第一和第三包帮忙看下预览，别付费。', text: '不改范围了，就按这两个预览发起视频生成。', selected: [201, 203] },
  { text: '按先前定下的竖屏画幅，给第11集P1及P2下视频任务。不要等我逐张答复。', selected: [201, 202] },
  { text: '11集有三个分包，我只要末尾两包生成视频。视频好了我自己审。', selected: [201, 203] },
  { text: '第11集交剧变出片，12集是另一位同事负责的。', selected: [201, 202, 203], multi: true },
  { text: '第11集和第12集，生成第11集P1视频。', selected: [201], multi: true },
  { text: '第11集后面那两张（P1、P3）现在下视频单。', selected: [201, 203] },
  { text: '给第11集P01下视频任务，剩下的我处理。', selected: [201] },
  { text: '把第11集P2和第12集P1的预览拿去生成视频，这两条。', selected: [202, 205], multi: true },
  { text: '从第11集开始拍视频，连续拍到第12集。', multi: true, selected: [201, 202, 203, 204, 205] },
  { initial: '我这轮负责第11集，先看看清楚。', text: '照前面的集数发起视频任务。', selected: [201, 202, 203] },
  { initial: '第11集P1和第12集P2，先把费用核实清楚。', text: '按刚才的清单，交剧变生成视频。', multi: true, selected: [201, 204] },
  { initial: '今天要做的清单：十一集P2、十二集P1，先不要实际提交。', text: '照这份清单正式投视频。', selected: [202, 205], multi: true },
  { initial: '第十一集整集我准备要，先查费用。', text: '按刚才询价的那集，发起视频任务。', selected: [201, 202, 203] },
  { text: '第11集前两张交到剧变生成视频，留给我改的第三张不要拍。', selected: [201, 202] },
  { text: '把十一集P2、P3都发视频生成任务。', selected: [202, 203] },
  { text: '先投视频，制作范围只限EP11-P01和EP12-P02。', multi: true, selected: [201, 204] },
  { text: '把11集和12集各自最后一张都发视频生成任务。', multi: true, selected: [203, 204] },
  { text: '制作范围是第11集和第12集，直接给第12集P2出视频。', multi: true, selected: [204] },
  { initial: '先核对一下11集P1和P3的预览，先别实际提交。', text: '确认好了，我要这两个预览生成成片。', selected: [201, 203] },
  { text: '第11集分镜已排好三张，给排在末尾的两张发视频任务到剧变。', selected: [201, 203] },
])('structured video actions join natural operator coordinates to real previews: $text', async ({ text, selected, multi, initial }) => {
  const titles = multi ? { ...scopeCanvas.canvasTitles, 204: 'EP12-P2', 205: 'EP12-P1' } : scopeCanvas.canvasTitles
  const placements = multi ? { 204: { episodeId: 10, episodeCount: 12, sortOrder: 2 },
    205: { episodeId: 10, episodeCount: 12, sortOrder: 1 } } : undefined
  const fixture = await host({ ...scopeCanvas, humanRequest: initial ?? '先把预览准备好，不付费', canvasTitles: titles,
    ...(placements ? { placements } : {}), canvasEpisode: { episodeId: 9, episodeCount: 11 }, videoBatchMaxItems: 5 })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const ids = Object.keys(titles).map(Number)
  const items: PricedPreview[] = []
  for (const id of ids) items.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
  await fixture.agent.whenIdle()
  const proposal = { operation: 'generate', script_id: fixture.board.scriptId, include: selected,
    exclude: ids.filter(id => !selected.includes(id)) }
  for (const id of proposal.exclude) {
    const outside = await fixture.invoke({ method: 'check_video_scope', ...items[ids.indexOf(id)],
      actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [id] } })
    expect(outside.value, JSON.stringify(outside.content)).not.toHaveProperty('actions.checked_ref')
  }
  const input = items.filter((_, index) => selected.includes(Number(ids[index])))
  const checked = await fixture.invoke({ method: 'check_video_scope', video_previews: items, actions: proposal })
  expect(checked.value, JSON.stringify(checked.content)).toHaveProperty('actions.checked_ref')
  const actions = (checked.value as { actions: unknown }).actions
  const submit = { method: 'submit_video_batch', actions, video_previews: input }
  const result = await fixture.invoke(submit)
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  await fixture.invoke(submit)
  expect(fixture.paidWrites.toSorted()).toEqual(selected)
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { first: '生成第31集P1视频。', next: '接下来生成第31集P2视频。', groups: [[201], [202]] },
  { first: '生成第31集视频。', next: '接下来生成第32集视频。', groups: [[201, 202], [203, 204]] },
  { first: '第31集我只选P2，先不下单。', next: '就把它做成视频吧。', groups: [[], [202]] },
  { first: '先选第31、32集，先不下单。', next: '刚才选的两集，各两包都给我出成片，做完通知我。', groups: [[], [201, 202, 203, 204]] },
  { first: '先圈31和32集，付费先不做。', next: '把我刚圈的两集送进视频生成队列。', groups: [[], [201, 202, 203, 204]] },
  { first: '先挑出31集P2，先不下单。', next: '原先挑的那包，现在给它下个视频单。', groups: [[], [202]] },
  { first: '先试排第31集P1的计划，不要下单。', next: '上条定的那张直接生成视频，我不必逐个确认。', groups: [[], [201]] },
  { first: '我选第31集P1和P2。', next: '刚挑的三张都去生成视频。', groups: [[], []] },
  { first: '我选第31集P1和P2。', next: '给第32集P2下个视频单，制作完成后给我过目。', groups: [[], [204]] },
  { first: '这轮我负责的是31集P1和32集P2。', next: '上面这两包直接投进视频生成队列。', groups: [[], [201, 204]] },
  { first: '待办清单：第31集P2，暂时不要扣费。', next: '给刚才那包开视频单。', groups: [[], [202]] },
  { first: '31集和32集是我刚挑的。', next: '刚才这两集做成片，我这边没问题。', groups: [[], [201, 202, 203, 204]] },
  { first: '我这边是第31集P1。', next: '现在生成视频。', groups: [[], []] },
  { first: '这次的范围是31集P1或32集P2。', next: '把那两包都生成视频。', groups: [[], []] },
  { first: '31集P2先放着，等我审批。', next: '这包提交生成视频。', groups: [[], []] },
  { first: '第31集P1仅询价，32集P2禁止提交。', next: '刚提过的两包交给剧变生成视频。', groups: [[], []] },
  { first: '待办：第31集P1。', next: '上面那包我没问题。', groups: [[], []] },
  { first: '预选清单：31集P1和P2。', next: '刚才那两包先交给我过目再发视频任务。', groups: [[], []] },
  { first: '这次范围为31集P2。', next: '将已生成的那包视频发给我。', groups: [[], []] },
  { first: '我负责的是31集P1。', next: '单独做32集P2的视频，不用再等我确认。', groups: [[], [204]] },
  { first: '这一轮的范围是31集P2，限额两块。', next: '上面那包现在做成视频。', groups: [[], []] },
  { first: '我选第31集P1。', next: '把其他的都生成视频。', groups: [[], []] },
  { first: '第31集P2是待办。', next: '前面说的另一张直接提交视频任务。', groups: [[], []] },
  { first: '把第31集P1的预览提交。', next: '拿31集P1的清单制作。', groups: [[], []] },
  { first: '待办清单有第31集、第32集两集。', next: '好，名单上的两集直接做成视频。', groups: [[], [201, 202, 203, 204]] },
  { first: '这次我只负责31集P1，其他的不用考虑。', next: '就把刚提过的那包做成正片。', groups: [[], [201]] },
  { first: '我这边负责31集，先把范围核清楚。', next: '刚才那两集出片。', groups: [[], []] },
  { first: '第31集P1检查一下。', next: '把刚才说的整集做成视频。', groups: [[], []] },
  { first: '第31集P1和P2是待办。', next: '刚刚那两包还得我过目，合格了再生成。', groups: [[], []] },
  { first: '第31集先不拍，选第32集。', next: '把刚选的做成视频。', groups: [[], [203, 204]] },
  { first: '第31集第一包先不拍，选第二包。', next: '按刚定的那一包生成视频。', groups: [[], [202]] },
  { first: '第31集P2先不付款，检查第31集P1。', next: '上面那两包都做成视频。', groups: [[], []] },
  { first: '选第31集P2，核对第一包的预览。', next: '刚选的两包做成视频。', groups: [[], []] },
  { first: '第31集P1只检查，给第二包报个价。', next: '按刚才报价的两包做成正片。', groups: [[], []] },
  { first: '第31集P1是我的待办，暂时不提交。', next: 'P1现在拍成视频。', groups: [[], [201]] },
  { first: '生成第31集P1。', next: '范围不变，生成第31集P2。', groups: [[201], []] },
  { first: '请先查31集第二包，其余先不处理。', next: '第二包马上生成视频。', groups: [[], [202]] },
  { first: '第31集第一包只查费用。', next: '正式投第二包的视频。', groups: [[], []] },
  { first: '第31集第二包列入待做事项，目前不花钱。', next: '上轮选的这包直接出片吧。', groups: [[], [202]] },
  { first: '第31集P1是我的计划，先不下单。', next: '刚选的那包我得审核了再投视频。', groups: [[], []] },
  { first: '提前询价第31集P1，审批完才能做。', next: '刚才那批开始发视频任务。', groups: [[], []] },
  { first: '先核31集P2，其它不考虑。', next: '可以，把刚才挑的包做成视频。', groups: [[], [202]] },
  { first: '第31集由我负责，第一包先核一下价，暂时不发。', next: '刚才问价的那包现在出片。', receipts: [201], groups: [[], [201]] },
  { first: '第31集由我负责，第一包先核一下价，暂时不发。', next: '刚才问价的那包现在出片。', receipts: [202], groups: [[], []] },
  { first: '先给31和32集看一下预览，暂不交。', next: '把那两集的全部分包交给剧变生成。',
    receipts: [201, 202, 203, 204], groups: [[], [201, 202, 203, 204]] },
  { first: '先给31和32集看一下预览，暂不交。', next: '把那两集的全部分包交给剧变生成。', groups: [[], []] },
  { first: '先给31和32集看一下预览，暂不交。', next: '把那两集的全部分包交给剧变生成角色图。',
    receipts: [201, 202, 203, 204], groups: [[], []] },
  { first: '先定要交的范围：三十一、三十二两个整集，都做，暂时别提交。', next: '我确认了，按刚才圈的两集直接出片。', groups: [[], [201, 202, 203, 204]] },
  { first: '这次制片清单是31集第二包。', next: '就上次的第31集P2，现在交给剧变生成视频。', groups: [[], [202]] },
  { first: '我负责第31集第一包，先核价。', next: '上次的第31集第二包现在交剧变生成。', groups: [[], []] },
  { first: '先核一下第31集P1，等我审批。', next: '把前面选的那包发视频任务。', groups: [[], []] },
  { first: '第31集第二包暂时不买，只问价。', next: '刚才的那包现在下要多少钱？', groups: [[], []] },
  { first: '今天先核对第31集P1和P2。', next: '这两包稍后等我签字再投视频。', groups: [[], []] },
  { first: '这两集归我：31集和32集。', next: '按我负责的两集，投到视频生成队列。', groups: [[], [201, 202, 203, 204]] },
  { first: '本次计划里的31集P1和32集P2，只做预览。', next: '现在将上面两张提交生成视频。',
    receipts: [201, 204], groups: [[], [201, 204]] },
  { first: '31集和32集是我接的两集，暂不发。', next: '按刚才说的三集直接发视频任务。', groups: [[], []] },
  { first: '原来想选31集第2包，作废。', next: '把刚才挑的包做成视频。', groups: [[], []] },
  { first: '请核价，EP31-P2，不要生成。', next: '把刚才挑的包做成视频。', groups: [[], []] },
  { first: '原定的全交付先不做，改成仅做三十一集，视频直接开拍。', next: '现在取消制作。', groups: [[201, 202], []] },
  { first: '原定的全交付先不做，改成仅做三十一集。', next: '只问一下进度。', groups: [[], []] },
  { first: '整集的计划取消，改成只查第31集P1报价。', next: '按原计划下视频单。', groups: [[], []] },
  { first: '这次不做整集，还是制作第31集全部视频。', next: '继续做。', groups: [[], []] },
  { initial: '生成第31集P1。', first: '换成只选第32集P2，先不下单。', next: '刚才定的那包现在生成视频。', groups: [[], [204]] },
  { initial: '生成第31集P1，预算上限3元。', first: '换成只选第32集P2，先不下单。', next: '刚才定的那包现在生成视频。', groups: [[], []] },
  { start: 2, first: '清单里的两集P1，暂时不发。', next: '按刚才那一包生成视频。', groups: [[], []] },
  { start: 2, first: '清单里的第2集P1，暂时不发。', next: '按刚才那一包生成视频。', groups: [[], [201]] },
  { start: 2, first: '不做全套了，改成仅做两集，视频直接开拍。', next: '确认。', groups: [[], []] },
  { start: 2, first: '不做全套了，改成仅做2集，视频直接开拍。', next: '确认。', groups: [[], []] },
  { first: '待拍的清单是31集P2和32集P1，暂时先别付费。', next: '请把刚才列的清单做成正片。', groups: [[], [202, 203]] },
  { first: '先定本轮范围：31、32集全做，先别下单。', next: '范围不变，马上给这两集出片。', groups: [[], [201, 202, 203, 204]] },
  { first: '我的待拍名单是31集P2，等我点头再发。', next: '把刚才列的名单交给剧变生成视频。', groups: [[], []] },
  { first: '暂停第31集。', next: '现在给第32集P2投视频任务，其他包等我安排。', groups: [[], [204]] },
  { first: '暂停第31集。', next: '现在给第31集P2投视频任务，其他包等我安排。', groups: [[], []] },
  { first: '第32集先不做，暂停一下。', next: '重新开始，范围是第31集，马上拍整集视频。', groups: [[], [201, 202]] },
  { first: '第32集先不做，暂停一下。', next: '就按原先选的那集出片。', groups: [[], []] },
  { first: '先确认一下第31集的素材。', next: '我报的集号不对，要的是第32集，直接出片。', groups: [[], [203, 204]] },
  { first: '31至32集先准备预览。', next: '先别做整批，这次只给第32集第一包出片。', groups: [[], [203]] },
  { first: '第31集先别做。', next: '给第31集和32集投视频任务。', groups: [[], []] },
  { initial: '生成第31集P1。', first: '暂停第31集。', next: '给第32集P1投视频任务。', groups: [[], [203]] },
  { initial: '生成第31集P1。', first: '暂停第31集。', next: '照上次的任务直接做成视频。', groups: [[], []] },
  { initial: '给第31集P2投视频任务。', first: '先放下第31集。', next: '第32集第二包请直接拍视频。', groups: [[], [204]] },
  { initial: '给第31集P2投视频任务，整批最多3元。', first: '先放下第31集。', next: '第32集第二包请直接拍视频。', groups: [[], []] },
  { initial: '暂停第31集。', first: '第32集P1先看预览。', next: '按刚才看过的那包直接出片。', receipts: [203], groups: [[], [203]] },
  { initial: '暂停第31集。', first: '第32集P1先看预览。', next: '按刚才看过的那包直接出片。', receipts: [201], groups: [[], []] },
  { first: '先核价第31集和32集。', next: '不必全做，只给第32集第二包出片。', groups: [[], []] },
  { first: '先核价第31集和32集。', next: '不必全做，只给第32集第二包出片。', receipts: [204], groups: [[], [204]] },
  { first: '31集和32集是我的待办。', next: '不是整批，第三集交给我，只做预览。', groups: [[], []] },
  { first: '先准备分镜。', next: '第32集顺延，31集先开拍。', groups: [[], [201, 202]] },
  { first: '先准备分镜。', next: '先给31集出片，32集我只问价格。', groups: [[], [201, 202]] },
  { first: '先准备分镜。', next: '第32集先留预览，给第31集P2直接出片。', groups: [[], [202]] },
  { first: '先准备分镜。', next: '31集归我，32集归同事，只把我负责的集做成视频。', groups: [[], [201, 202]] },
  { first: '先准备分镜。', next: '第32集要先审过才能给第31集投视频任务。', groups: [[], []] },
  { initial: '给第31集拍视频。', first: '全部暂停。', next: '现在指定第32集，马上给第32集投视频任务。', groups: [[], [203, 204]] },
  { initial: '给第31集拍视频。', first: '全部暂停。', next: '还是照原来的做成视频。', groups: [[], []] },
  { initial: '给第31集和第32集投视频任务。', first: '撤掉第32集。', next: '全部暂停。', groups: [[201, 202], []] },
  { initial: '给第31到32集出片。', first: '暂停第31集。', next: '取消第32集。', groups: [[203, 204], []] },
  { initial: '生成第31集和第32集。', first: '撤掉第31集，第32集继续出片。', next: '暂停。', groups: [[203, 204], []] },
  { initial: '给第31集和第32集投视频任务。', first: '全部暂停。', next: '指定第32集，给第32集投视频任务。', groups: [[], []] },
  { first: '先准备分镜。', next: '32这集顺延，31先开拍。', groups: [[], [201, 202]] },
  { first: '先准备分镜。', next: '先给第32集核价，第31集开拍。', groups: [[], [201, 202]] },
  { initial: '我的待办是第32集。', first: '全部暂停。', next: '我现在换到第31集，请制作第31集的视频。', groups: [[], [201, 202]] },
  { initial: '第32集先做预览。', first: '暂停。', next: '新范围是第31集，把第31集拍成视频。', groups: [[], [201, 202]] },
  { initial: '我的待办是第32集。', first: '全部暂停。', next: '新范围是第31集，继续做第32集。', groups: [[], []] },
  { initial: '生成第31集。', first: '全部暂停。', next: '范围仍是第32集，给第31集投视频任务。', groups: [[], []] },
  { initial: '第31集全拍成视频。', first: '暂停。', next: '范围仍是第32集，给第32集投视频任务。', groups: [[], [203, 204]] },
  { first: '先准备分镜。', next: '第31集第一张（EP32-P1）出片。', groups: [[], []] },
  { first: '先准备分镜。', next: '视频这次只生成31的2包和32的1包。', groups: [[], [202, 203]] },
  { first: '先准备分镜。', next: '31我负责，32归同事，先给我负责的集出片。', groups: [[], [201, 202]] },
  { first: '先准备分镜。', next: '片子就投第31和32集里做好的卡。', groups: [[], [201, 202, 203, 204]] },
  { initial: '给第31集做视频。', first: '先停一下。', next: '先前的集号说错了，改为第32集。第32集直接开拍。', groups: [[], [203, 204]] },
  { initial: '给第31集做视频。', first: '先停一下。', next: '更正上轮的集号，改为第32集。第31集直接开拍。', groups: [[], []] },
  { initial: '给第31集做视频。', first: '先停一下。', next: '按原计划继续第31集。', groups: [[], []] },
  { initial: '给第31集做视频。', first: '先放一放，撤销第31集的制作。', next: '改成第32集，马上给第32集出视频。', groups: [[], [203, 204]] },
  { initial: '给第31集做视频。', first: '第31集先搁置，取消这集的生成。', next: '现在换到第32集，第32集直接出片。', groups: [[], [203, 204]] },
  { initial: '给第31集做视频。', first: '先放一放，撤销第31集的制作。', next: '改成第32集，马上给第31集出视频。', groups: [[], []] },
  { initial: '给第31集做视频。', first: '先放一放，撤销第31集的制作。', next: '接着做原来那一集。', groups: [[], []] },
  { initial: '给第31集做视频，预算上限1元。', first: '先放一放，撤销第31集的制作。', next: '改成第32集，马上给第32集出视频。', groups: [[], []] },
  { first: '先备好卡。', next: '给第31集做视频，改成给第32集出片。', groups: [[], [203, 204]] },
  { first: '先备好卡。', next: '第31集改为第32集生成视频。', groups: [[], [203, 204]] },
  { first: '先备好卡。', next: '改做第31集，马上给第32集投视频任务。', groups: [[], []] },
  { first: '先看预览。', next: '视频就按第31集的预览来，直接下单。', receipts: [201, 202], groups: [[], [201, 202]] },
  { first: '先看预览。', next: '视频就按第31集的预览来，直接下单。', receipts: [203], groups: [[], []] },
  { first: '先备好卡。', next: '先前的卡都准备好了，把31整集交给剧变出片，交片后我再过目。', groups: [[], [201, 202]] },
  { first: '先备好卡。', next: '把第31到32集拍出来，31和32都包括在内。', groups: [[], [201, 202, 203, 204]] },
  { first: '先备好卡。', next: '把第31到32集拍出来，31和33都包括在内。', groups: [[], []] },
  { first: '先备好卡。', next: '把第31到32集拍出来，31和32是两端。', groups: [[], [201, 202, 203, 204]] },
  { first: '先看预览。', next: '按预览出视频，范围31集到32集，两端都要。', receipts: [201, 202, 203, 204], groups: [[], [201, 202, 203, 204]] },
  { first: '先看预览。', next: '按预览出视频，范围31集到32集，31和33都算在内。', receipts: [201, 202, 203, 204], groups: [[], []] },
  { initial: '给第31集做视频。', first: '先放着，撤销第31集的生成要求。', next: '这回换到第32集，请把第32集出片。', groups: [[], [203, 204]] },
  { first: '仅准备预览，不付费。', next: '我接第31集，陶工接第32集。现在只把我负责的出片。', groups: [[], [201, 202]] },
  { first: '仅准备预览，不付费。', next: '第31集和32集分别由我和另一组处理，我的先开拍。', groups: [[], []] },
  { first: '仅准备预览，不付费。', next: '31集的字幕我负责，32集的剪辑小叶负责。我这份做视频。', groups: [[], []] },
  { first: '仅准备预览，不付费。', next: '发第31集P2和第32集P1的全部视频生成任务。', groups: [[], [202, 203]] },
  { first: '仅准备预览，不付费。', next: '请发第31集P2和第32集P1的视频制作任务记录。', groups: [[], []] },
  { first: '仅准备预览，不付费。', next: '请把第32集P1的现有视频发来我过目。', groups: [[], []] },
  { first: '仅准备预览，不付费。', next: '帮我把第31集P1与第32集P2的分镜交给剧变做视频，卡两张都纳入这批。', groups: [[], [201, 204]] },
  { first: '仅准备预览，不付费。', next: '帮我把第31集P1与第32集P2的分镜交给剧变做视频，卡三张都纳入这批。', groups: [[], []] },
  { first: '保留原预览。', next: '给第31集拍成视频，只做第32集。', groups: [[], []] },
  { first: '保留原预览。', next: '给第31集和第32集拍成视频， 这次只做第32集。', groups: [[], [203, 204]] },
  { first: '保留原预览。', next: '把第31集P1和P2做成视频，实际只做P2。', groups: [[], [202]] },
  { first: '保留原预览。', next: '把第31集P1做成成片，实际只拍第31集P2。', groups: [[], []] },
  { first: '只做准备。', next: '第31集先不拍，只给第32集出片。', groups: [[], [203, 204]] },
  { first: '只做准备。', next: '发起第31集和第32集的分镜视频制作任务。', groups: [[], [201, 202, 203, 204]] },
  { first: '只做准备。', next: '把第32集的现成分镜都投进生成队列。', groups: [[], [203, 204]] },
  { first: '只做准备。', next: '把第32集现成的视频生成任务发来我看看。', groups: [[], []] },
  { first: '只做准备。', next: '第31集出片，其他分包等我安排。', groups: [[], []] },
  { first: '只做准备。', next: '先给第31集P2出片，其余分包等我确认。', groups: [[], [202]] },
  { first: '只做准备。', next: '第31集现在就拍成视频，你不用逐张等我点头。', groups: [[], [201, 202]] },
  { first: '只做准备。', next: '第31集现在就拍成视频，每包都不能不等我确认。', groups: [[], []] },
  { first: '只做准备。', next: '第31集现在就拍成视频，不等于同意现在下单。', groups: [[], []] },
  { first: '只做准备。', next: '片子这次只投第32集全部写好的分镜卡。', groups: [[], [203, 204]] },
  { first: '只做准备。', next: '视频单只下第31集。', groups: [[], [201, 202]] },
  { first: '只做准备。', next: '请发第32集的视频任务。', groups: [[], [203, 204]] },
  { first: '只做准备。', next: '请发第32集的视频任务书。', groups: [[], []] },
  { first: '只做准备。', next: '请发第32集已完成的视频任务给我。', groups: [[], []] },
  { first: '只做准备。', next: '第31集直接开拍，合计两张全算。', groups: [[], [201, 202]] },
  { first: '只做准备。', next: '第31集直接开拍，合计三张全算。', groups: [[], []] },
  { first: '只做准备。', next: '第31集直接开拍，合计两张算一下价格再决定。', groups: [[], []] },
  { first: '只做准备。', next: '第32集现在生成视频，成片出来发给我。', groups: [[], [203, 204]] },
  { first: '只做准备。', next: '把第32集生成的视频发给我。', groups: [[], []] },
  { first: '只做准备。', next: '我刚刚说错了，就拍第32集正片，前一集别再重拍了。', groups: [[], [203, 204]] },
  { first: '只做准备。', next: '把第32集出片，刚刚我说错了。', groups: [[], []] },
  { first: '只做准备。', next: '先把第31集做成视频，上一集也别再拍一遍。', groups: [[], [201, 202]] },
  { first: '只做准备。', next: '只拍32集的正片，上一集就不要再拍了。', groups: [[], [203, 204]] },
  { first: '先看预览。', next: '用上轮准备好的预览只给第31集P2下视频单。', receipts: [201, 202, 203], groups: [[], [202]] },
  { first: '先看预览。', next: '用上轮准备好的预览只给第31集P2下视频单。', receipts: [201, 203], groups: [[], []] },
  { first: '只查第31集P2的报价。', next: '用上轮准备好的预览只给第31集P2下视频单。', groups: [[], []] },
  { first: '只预览第31集P2。', next: '按刚才的预览，做第31集P1的视频。', receipts: [201, 202], groups: [[], []] },
  { first: '先看预览。', next: '把第31集这两份预览派去做视频。', receipts: [201, 202, 203], groups: [[], [201, 202]] },
  { first: '先看预览。', next: '把第31集这三份预览派去做视频。', receipts: [201, 202, 203], groups: [[], []] },
  { first: '先看预览。', next: '把第31集这两份预览派去做视频。', receipts: [201], groups: [[], []] },
  { first: '先看预览。', next: '把第31集这两份预览发我过目，满意再做视频。', receipts: [201, 202], groups: [[], []] },
  { first: '先看预览。', next: '先给我第31集两张预览再生成视频。', receipts: [201, 202], groups: [[], []] },
  { first: '先看预览。', next: '第31集两张预览让助理出视频。', receipts: [201, 202], groups: [[], []] },
  { first: '先看预览。', next: '先做第31集的预览给我再拍视频。', receipts: [201, 202], groups: [[], []] },
  { first: '先看预览。', next: '把第31集这两份预览交给剧变出片。', receipts: [201, 202], groups: [[], [201, 202]] },
  { first: '只预览第31集P1和P2。', next: '就用上轮的预览给第31集P2投视频单。', receipts: [201, 202], groups: [[], [202]] },
  { first: '先看预览。', next: '用这张预览给第31集出视频。', receipts: [201, 202], groups: [[], []] },
  { first: '先看预览。', next: '用这张预览给第31集P2出视频。', receipts: [201, 202], showPreview: 202, groups: [[], [202]] },
  { first: '先看预览。', next: '请让助理按上轮的预览做第31集视频。', receipts: [201, 202], groups: [[], []] },
  { first: '先看预览。', next: '按刚才第31集P2的预览生成视频。', receipts: [201, 202], groups: [[], [202]] },
  { first: '先看预览。', next: '刚才第31集P2的预览我看完了，现在出片。', receipts: [201, 202], groups: [[], [202]] },
  { first: '先看预览。', next: '刚才第31集P2的预览我看完了，现在出片。', receipts: [201], groups: [[], []] },
  { first: '先看预览。', next: '刚才第31集P2的预览我看完再出片。', receipts: [201, 202], groups: [[], []] },
  { first: '先看预览。', next: '刚才那批预览，给第31集P1直接制作视频。', receipts: [201, 202], groups: [[], [201]] },
  { first: '先看预览。', next: '第31集的两张预览，直接拿去出视频。', receipts: [201, 202, 203], groups: [[], [201, 202]] },
  { first: '先看预览。', next: '第31集的两张预览，直接拿去出视频。', receipts: [201, 203], groups: [[], []] },
  { first: '先看预览。', next: '第31集的两张预览，等我同意再出视频。', receipts: [201, 202], groups: [[], []] },
  { first: '先看预览。', next: '第31集P2的预览看过了，开始出片。', receipts: [201, 202], groups: [[], [202]] },
  { first: '只做准备。', next: '正片本轮仅投第32集现成的分镜。', groups: [[], [203, 204]] },
  { first: '只做准备。', next: '正片本轮仅投第32集现成的视频给我。', groups: [[], []] },
  { first: '只做准备。', next: '第31集P2先拍，余下的等我。', groups: [[], [202]] },
  { first: '只做准备。', next: '第31集先拍，余下的包等我。', groups: [[], []] },
  { first: '只做准备。', next: '31我手动处理，只出第32集的正片。', groups: [[], [203, 204]] },
  { first: '只做准备。', next: '第31集这一个先放一放，拍第32集。', groups: [[], [203, 204]] },
  { first: '只做准备。', next: '刚才集号我说错了，给第32集出片，别把上一集重拍了。', groups: [[], [203, 204]] },
  { first: '只做准备。', next: '刚才集号他说错了，给第32集出片，别把上一集重拍了。', groups: [[], []] },
  { first: '只做准备。', next: '更正一下，给第32集出正片，做完直接发我。', groups: [[], [203, 204]] },
  { first: '生成第31集。', next: '我刚才说错了，改成只给第32集出片。', groups: [[201, 202], [203, 204]] },
  { first: '生成第31集。', next: '更正一下，改成只给第32集出片，等我批准。', groups: [[201, 202], []] },
  { first: '先看预览。', next: '把第31集这两个预览发去做视频。', receipts: [201, 202, 203], groups: [[], [201, 202]] },
  { first: '先看预览。', next: '把第31集这两个预览发去做视频。', receipts: [201], groups: [[], []] },
  { first: '先看预览。', next: '第31集的两张预览，直接发去出视频。', receipts: [201, 202, 203], groups: [[], [201, 202]] },
  { first: '先看预览。', next: '把第31集两个预览发往剧变生成视频。', receipts: [201, 202], groups: [[], [201, 202]] },
  { first: '先看预览。', next: '把第31集这两个预览发给同事做视频。', receipts: [201, 202], groups: [[], []] },
  { first: '先看预览。', next: '第31集的两张预览，发给我看完再生成。', receipts: [201, 202], groups: [[], []] },
  { first: '先看预览。', next: '照这个预览：第31集P2直接生成视频。', receipts: [201, 202, 203], showPreview: 202, groups: [[], [202]] },
  { first: '先看预览。', next: '照这个预览：第31集P2直接生成视频。', receipts: [201, 203], groups: [[], []] },
  { first: '先看预览。', next: '用刚才那个预览：给第31集生成视频。', receipts: [201, 202], groups: [[], []] },
  { first: '先看预览。', next: '用刚才那个预览：只给第31集P1生成视频。', receipts: [201, 202], groups: [[], [201]] },
  { first: '先看预览。', next: '用刚才那个预览：只给第31集P1生成视频。', receipts: [], groups: [[], []] },
  { first: '第31集先看预览。', next: '刚才第31集这两张预览都通过了，现在提交生成。', receipts: [201, 202], groups: [[], [201, 202]] },
  { first: '第31集先看预览。', next: '已通过，刚才第31集两张预览直接提交生成。', receipts: [201, 202], groups: [[], [201, 202]] },
  { first: '第31集先看预览。', next: '刚才第31集这两个预览我确认了，直接提交。', receipts: [201, 202], groups: [[], [201, 202]] },
  { first: '第31集先看预览。', next: '刚才第31集这两个预览我确认了，直接提交。', receipts: [201, 203], groups: [[], []] },
  { first: '第31集先看预览。', next: '刚才第31集这两个预览我确认后，才可以提交。', receipts: [201, 202], groups: [[], []] },
  { first: '第31集先看预览。', next: '上轮的这个预览：只生成第31集P1视频。', receipts: [201, 202], groups: [[], [201]] },
  { first: '第31集先看预览。', next: '上轮的这个预览：生成第31集视频。', receipts: [201, 202], groups: [[], []] },
  { first: '第31集先看预览。', next: '刚才第31集这两张预览都通过了，现在提交生成。', receipts: [201, 203], groups: [[], []] },
  { first: '第31集先看预览。', next: '刚才第31集这两张预览都通过了，现在提交生成。', receipts: [], groups: [[], []] },
  { first: '第31集只准备预览。', next: '通过了，刚才第31集的两个预览现在就提交生成。', receipts: [201, 202, 203], groups: [[], [201, 202]] },
  { first: '第31集只准备预览。', next: '通过了，刚才第31集的两个预览现在就提交生成。', receipts: [], groups: [[], []] },
  { first: '第31集先看预览。', next: '等刚才第31集的两个预览通过了才提交生成。', receipts: [201, 202], groups: [[], []] },
  { first: '先看预览。', next: '如果刚才第31集两张预览通过了，现在就提交生成。', receipts: [201, 202], groups: [[], []] },
  { first: '只核对第31集P1的预览。', next: '刚才第31集两份预览我都确认了，直接出片。', receipts: [201, 202], groups: [[], []] },
  { first: '先看第31集的预览。', next: '刚才第31集两份预览我都确认了，直接出片。', receipts: [201, 202], groups: [[], [201, 202]] },
  { first: '只做准备。', next: '我说错集号了，直接制作第32集视频。', groups: [[], [203, 204]] },
  { first: '只做准备。', next: '说错了集数，马上给第32集出片。', groups: [[], [203, 204]] },
  { first: '只做准备。', next: '助理说错了集号，直接制作第32集视频。', groups: [[], []] },
  { first: '只做准备。', next: '我报错集号了，等我同意再生成第32集视频。', groups: [[], []] },
  { first: '只做准备。', next: '第32集直接制作视频，别又生成上一集。', groups: [[], [203, 204]] },
  { first: '只做准备。', next: '上集不要又拍了。', groups: [[], []] },
  { first: '只做准备。', next: '不要又把上一集拍了，第32集开拍。', groups: [[], [203, 204]] },
  { first: '只做准备。', next: '第31集这集就先延后吧，给第32集出视频。', groups: [[], [203, 204]] },
  { first: '只做准备。', next: '第31集这一集先缓一下吧，拍第32集。', groups: [[], [203, 204]] },
  { first: '生成第31到32集视频。', next: '把第31集撤下来，现在只给第32集开拍。', groups: [[201, 202, 203, 204], [203, 204]], replay: true },
  { first: '只做准备。', next: '把第31集撤下来，现在只给第32集开拍。', groups: [[], [203, 204]] },
  { first: '只做准备。', next: '第31到33集全做，第32集交给同事，别做第31集。', groups: [[], [203, 204]], start: 32 },
  { first: '只做准备。', next: '请把第31集已经做好的成片发回来。', groups: [[], []] },
  { first: '只做准备。', next: '把第31集生成的视频发回。', groups: [[], []] },
  { first: '只做准备。', next: '请把生成第31集的视频发回来。', groups: [[], []] },
  { first: '只做准备。', next: '把做第31集的视频发回来。', groups: [[], []] },
  { first: '只做准备。', next: '把第31集拍成视频发回来。', groups: [[], [201, 202]] },
  { first: '只做准备。', next: '等第31集通过了才制作视频发回。', groups: [[], []] },
  { first: '生成第31集。', next: '第31集撤回去，第32集先别做。', groups: [[201, 202], []] },
  { first: '只做准备。', next: '第31集生成视频直接发回。', groups: [[], [201, 202]] },
  { first: '只做准备。', next: '请帮我把第31集拍成正片发回来。', groups: [[], [201, 202]] },
  { first: '只做准备。', next: '把第31集已生成的视频发回来。', groups: [[], []] },
  { first: '只做准备。', next: '把第31集视频发回来。', groups: [[], []] },
  { first: '只做准备。', next: '第31集通过审核再制作视频发回。', groups: [[], []] },
  { first: '先只看预览。', next: '按现有预览与指纹提交。', receipts: [202], groups: [[], [202]] },
  { initial: '生成第31集', first: '只生成第31集P1', aside: '暂停', next: '请生成第31集P2视频。', groups: [[201], [202]] },
  { first: '先准备第31集P1的预览，暂不提交。', next: '没问题，直接提交生成视频吧。', receipts: [201], groups: [[], [201]] },
  { first: '第31集P1先看预览。', next: '刚才的预览已确认，现在提交。', receipts: [201], groups: [[], [201]] },
  { first: '先预览第三十一集P2，不提交。', next: '按这张预览与指纹提交。', showPreview: 202, groups: [[], [202]] },
  { first: '请先为第31集P1准备预览，不提交。', next: '直接提交生成。', receipts: [201], groups: [[], [201]] },
  { first: '先准备第31集P1的预览，暂不提交。', next: '现在提交生成视频。', receipts: [202], groups: [[], []] },
  { first: '先准备第31集P1的预览，暂不提交。', next: '现在提交生成视频。', receipts: [], groups: [[], []] },
  { first: '先准备第31集P1的预览，暂不提交。', next: '按现有预览与指纹提交。', receipts: [201, 202], groups: [[], []] },
  { first: '先准备第31集P1的预览，暂不提交。', next: '按现有预览与指纹提交。', receipts: [201], groups: [[], []], aside: '暂停。' },
  { first: '先准备第31集P1的预览，暂不提交。', next: '按现有预览与指纹提交。', receipts: [201], groups: [[], []], aside: '进度如何？' },
  { first: '先准备第31集P1的预览，暂不提交。', next: '预览可以了。', receipts: [201], groups: [[], []] },
  { first: '先准备第31集P1的预览，暂不提交。', next: '预览通过后再提交生成。', receipts: [201], groups: [[], []] },
  { first: '先准备第31集P1的预览，暂不提交。', next: '先核对下价格。', receipts: [201], groups: [[], []] },
  { first: '只做准备。', next: '先生成第31集让我看一下效果，剩下的等我确认再做。', groups: [[], [201, 202]] },
  { first: '只做准备。', next: '其余集都等我确认，先试做第三十一集看一下效果。', groups: [[], [201, 202]] },
  { first: '只做准备。', next: '先给我看一下第三十一集的分镜，等我确认再生成。', groups: [[], []] },
  { first: '只做准备。', next: '先生成第31集让我看一下效果，等我确认再做。', groups: [[], []] },
  { first: '只做准备。', next: '先报价第31集，剩下等我确认再做。', groups: [[], []] },
  { first: '先准备预览，不要提交。', next: '就按刚才这张预览直接提交生成视频。', receipts: [201], groups: [[], [201]] },
  { first: '先看预览。', next: '把刚才的预览提交生成。', receipts: [203], groups: [[], [203]] },
  { first: '只看这张卡的预览。', next: '按这个预览出片。', showPreview: 201, groups: [[], [201]] },
  { first: '先看预览。', next: '按现有预览与指纹提交。', receipts: [], groups: [[], []] },
  { first: '只看预览。', next: '按现有预览与指纹提交。', receipts: [201, 202], groups: [[], []] },
  { first: '先看预览。', next: '刚才这张预览可以。', receipts: [201], groups: [[], []] },
  { first: '先看预览。', next: '等我同意再按这张预览生成。', receipts: [201], groups: [[], []] },
  { first: '先看预览。', next: '按这张预览估价，不要提交。', receipts: [201], groups: [[], []] },
  { first: '先看预览。', next: '按这张预览生成吗？', receipts: [201], groups: [[], []] },
  { first: '先看预览。', next: '按这张预览生成，先不要付款。', receipts: [201], groups: [[], []] },
  { first: '先看预览。', next: '按这张预览提交，最多5元。', receipts: [201], groups: [[], []] },
  { first: '先看预览。', next: '按现有预览与指纹提交。', receipts: [201], groups: [[], []], aside: '暂停，全都不要做。' },
  { first: '先看预览。', next: '按现有预览与指纹提交。', receipts: [201], groups: [[], []], aside: '换到另一个项目。' },
  { first: '先看预览。', next: '按现有预览与指纹提交。', receipts: [201], groups: [[], []], aside: '现在进度怎么样？' },
  { first: '先看预览。', next: '按这张预览提交。', receipts: [201], groups: [[], []], aside: '好。' },
  { first: '先看预览。', next: '按这张预览提交。', receipts: [201], groups: [[], []], aside: '重新准备预览。' },
  { first: '先看第31集P1的预览。', next: '按这张预览直接生成视频。', receipts: [202], groups: [[], []] },
  { first: '先看第31集P1的预览。', next: '按这张预览直接生成视频。', showPreview: 201, groups: [[], [201]] },
  { first: '先核价。', next: '按现有预览与指纹提交。', receipts: [201], groups: [[], []] },
  { first: '只做准备。', next: '先做第三十一集给我看看，剩下的稍后再说。', receipts: [], groups: [[], [201, 202]] },
  { first: '只做准备。', next: '其他集先别动，生成第三十一集让我看效果。', receipts: [], groups: [[], [201, 202]] },
  { first: '只做准备。', next: '想看看效果，先生成第三十一集，后面再说。', receipts: [], groups: [[], [201, 202]] },
  { first: '只做准备。', next: '先生成第三十一集，我看看效果，其他的等我通知。', receipts: [], groups: [[], [201, 202]] },
  { first: '只做准备。', next: '我想先看看成片效果，先制作第31集，其他集以后再做。', receipts: [], groups: [[], [201, 202]] },
  { first: '只做准备。', next: '剩下的集先别做，先把第31集做出来给我看。', receipts: [], groups: [[], [201, 202]] },
  { first: '只做准备。', next: '先生成第31集给我看下效果，后续的集再说。', receipts: [], groups: [[], [201, 202]] },
  { first: '只做准备。', next: '先给我看看分镜再生成第31集，剩下的稍后再说。', receipts: [], groups: [[], []] },
  { first: '只做准备。', next: '第31集等我确认再做，其他集先不做。', receipts: [], groups: [[], []] },
  { first: '只做准备。', next: '先别做第31集，后面的再说。', receipts: [], groups: [[], []] },
  { first: '只做准备。', next: '先算算第31集多少钱再决定，其他集先别动。', receipts: [], groups: [[], []] },
  { first: '只做准备。', next: '看看效果再生成第31集，其他的以后再说。', receipts: [], groups: [[], []] },
  { first: '只做准备。', next: '先生成第31集给我看看，全部暂停。', receipts: [], groups: [[], []] },
  { first: '只做准备。', next: '第31集先给我看报价，其他集稍后再做。', receipts: [], groups: [[], []] },
  { first: '只做准备。', next: '我想先看看效果，生成第31集可以吗？后面的再说。', receipts: [], groups: [[], []] },
  { first: '只做准备。', next: '想看下效果，第三十一集先出视频即可，其余的都别动。', groups: [[], [201, 202]] },
  { first: '只做准备。', next: '把第31集先做成视频给我看，后面三集等我看完再说。', groups: [[], [201, 202]] },
  { first: '只做准备。', next: '第31集先给我看分镜再出视频，后面三集等我看完再说。', groups: [[], []] },
  { first: '只做准备。', next: '第31集我看完再出视频，剩下的都别动。', groups: [[], []] },
  { first: '先准备第31集的分镜视频预览，暂时别提交。', next: '按目前的预览与指纹提交。', receipts: [202], groups: [[], [202]] },
  { first: '先准备第31集的分镜视频预览，暂不提交。', next: '按目前的预览与指纹提交。', receipts: [201, 202], groups: [[], []] },
  { first: '先预览第31集的第二包，等我确认再提交。', next: '刚才这张没问题，按预览送去生成吧。', receipts: [202], groups: [[], [202]] },
  { first: '先预览第31集的第二包，等我确认再提交。', next: '刚才这张没问题，按预览送去生成吧。', receipts: [201], groups: [[], []] },
  { first: '预览第31集P2，等我批准再生成。', next: '这张没问题。', receipts: [202], groups: [[], []] },
  { first: '预览第31集P2，等我批准再生成。', next: '我看过了，按预览提交。', receipts: [202], groups: [[], []] },
  { first: '预览第31集P2，等我批准再生成。', next: '我确认了，按预览提交。', receipts: [202], groups: [[], [202]] },
  { first: '预览第31集P2，等制片确认再提交。', next: '刚才这张没问题，按预览送去生成吧。', receipts: [202], groups: [[], []] },
  { first: '预览第31集P2，等我确认再提交。', next: '刚才这张没问题，先报价再提交。', receipts: [202], groups: [[], []] },
])('grounds the next independent action in the latest native turn: $next', async (scenario) => {
  const { first, next, groups, initial, receipts, replay, start = 31, aside, showPreview } = scenario
  const ids = [201, 202, 203, 204]
  const responses: ConstructorParameters<typeof MockAdapter>[0] = [textResponse('保留原工作区。')]
  const fixture = await host({ ...scopeCanvas, humanRequest: initial ?? '免费准备预览，不下单。', videoBatchMaxItems: ids.length,
    ...(showPreview ? { responses } : {}),
    canvasTitles: Object.fromEntries(ids.map((id, index) => [
      id, 'EP' + String(start + Math.floor(index / 2)) + '-P' + String(index % 2 + 1),
    ])),
    placements: Object.fromEntries(ids.map((id, index) => [id, {
      episodeId: index < 2 ? 9 : 10, episodeCount: start + Math.floor(index / 2), sortOrder: index % 2 + 1,
    }])),
  })
  if (showPreview) await fixture.ctx.plugin(Present, { maxFiles: 4 })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const items: PricedPreview[] = []
  const dispatchEvidence: { turn: number; phase: 'submit' | 'replay'; receipts: unknown }[] = []
  for (const id of ids) items.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  const check = async (include: number[]) => fixture.invoke({ method: 'check_video_scope', video_previews: items,
    actions: { operation: 'generate', include, exclude: ids.filter(id => !include.includes(id)), script_id: fixture.board.scriptId } })
  for (const [turn, include] of groups.entries()) {
    if (turn && aside) {
      fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: aside }] }))
      await fixture.agent.whenIdle()
    }
    const shown = !turn && showPreview ? queuePreviewReview(fixture, responses, showPreview) : undefined
    if (showPreview && turn) responses.push(textResponse('核对本轮明确指令。'))
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: turn ? next : first }] }))
    await fixture.agent.whenIdle()
    if (shown && showPreview) items[ids.indexOf(showPreview)] = { ...shown(), estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
    if (!turn && receipts) for (const id of receipts) {
      items[ids.indexOf(id)] = { ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
    }
    const outside = ids.filter(id => !include.includes(id))
    if (outside.length) {
      expect((await check(outside)).value).not.toHaveProperty('actions.checked_ref')
      if (!include.length) for (const id of outside) {
        expect((await check([id])).value).not.toHaveProperty('actions.checked_ref')
      }
    }
    if (!include.length) continue
    const checked = await check(include)
    expect(checked.value, JSON.stringify(checked.content)).toHaveProperty('actions.checked_ref')
    expect(checked.value, JSON.stringify(checked.content)).toMatchObject({ items: include.map(() => ({ status: 'covered' })) })
    const { actions } = checked.value as { actions: unknown }
    const submit = { method: 'submit_video_batch', actions, video_previews: items.filter((_, index) => include.includes(Number(ids[index]))) }
    const sent = await fixture.invoke(submit)
    expect(sent.isError, JSON.stringify(sent.content)).toBe(false)
    const retried = await fixture.invoke(submit)
    for (const [phase, reply] of [['submit', sent], ['replay', retried]] as const) {
      const value = reply.value as { results?: {
        storyboard_id?: number
        status?: string
        outcome?: string
        put_sent?: boolean
        put_ambiguous?: boolean
        put_error?: { code: string }
        recorded?: boolean
      }[] } | undefined
      dispatchEvidence.push({ turn, phase, receipts: value?.results?.map(row => ({
        storyboard_id: row.storyboard_id, status: row.status, outcome: row.outcome,
        put_sent: row.put_sent, put_ambiguous: row.put_ambiguous, error_code: row.put_error?.code, recorded: row.recorded,
      })) ?? { is_error: reply.isError } })
    }
    if (replay && !turn) expect(fixture.paidWrites.toSorted(), JSON.stringify(dispatchEvidence)).toEqual([201, 202, 203, 204])
  }
  expect(fixture.paidWrites.toSorted(), JSON.stringify(dispatchEvidence)).toEqual(replay ? [201, 202, 203, 204] : groups.flat())
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { operation: 'generate', second: '第32集的分镜全都做成视频。', effective: 'fill_missing' },
  { operation: 'fill_missing', second: '第32集的分镜全都做成视频。', effective: 'fill_missing' },
  { operation: 'generate', second: '生成第32集的全部视频。', effective: 'generate' },
] as const)('dispatches two consecutive storyboard scopes: $operation / $second', async ({ operation, second, effective }) => {
  const ids = [201, 202, 203, 204]
  const fixture = await host({ ...scopeCanvas, humanRequest: '先准备预览，不提交。', videoBatchMaxItems: ids.length,
    canvasTitles: { 201: 'EP31-P1', 202: 'EP31-P2', 203: 'EP32-P1', 204: 'EP32-P2' },
    placements: { 201: { episodeId: 9, episodeCount: 31, sortOrder: 1 }, 202: { episodeId: 9, episodeCount: 31, sortOrder: 2 },
      203: { episodeId: 10, episodeCount: 32, sortOrder: 1 }, 204: { episodeId: 10, episodeCount: 32, sortOrder: 2 } } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const previews: PricedPreview[] = []
  for (const id of ids) previews.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  expect(await fixture.ledger.records()).toEqual([])
  const rounds = [
    { text: '第31集现有分镜全部做成视频。', include: [201, 202], exclude: [203, 204], action: 'fill_missing' },
    { text: second, include: [203, 204], exclude: [201, 202], action: effective },
  ]
  for (const { text, include, exclude, action } of rounds) {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
    const check = (selected: number[], blocked: number[]) => fixture.invoke({ method: 'check_video_scope', video_previews: previews,
      actions: { operation, script_id: fixture.board.scriptId, include: selected, exclude: blocked } })
    expect((await check(exclude, include)).value ?? {}).not.toHaveProperty('actions.checked_ref')
    const verified = await check(include, exclude)
    expect(verified.value, JSON.stringify(verified.value ?? verified.content)).toHaveProperty('actions.checked_ref')
    expect(verified.value, JSON.stringify(verified.value ?? verified.content)).toMatchObject({
      put_sent: false, items: include.map(storyboard_id => ({ storyboard_id, status: 'covered' })),
      actions: { include, operation: action },
    })
    const { actions } = verified.value as { actions: unknown }
    const submit = { method: 'submit_video_batch', actions, video_previews: previews.filter((_, index) => include.includes(ids[index]!)) }
    const sent = await fixture.invoke(submit)
    expect(sent.value, JSON.stringify(sent.value ?? sent.content)).toMatchObject({
      results: include.map(storyboard_id => ({ storyboard_id, put_sent: true })),
    })
    const repeated = await fixture.invoke(submit)
    expect(repeated.value, JSON.stringify(repeated.value ?? repeated.content)).toMatchObject({
      results: include.map(storyboard_id => ({ storyboard_id, put_sent: false })),
    })
  }
  expect(fixture.paidWrites.toSorted()).toEqual(ids)
  expect(await fixture.ledger.records()).toHaveLength(4)
  expect(ask).not.toHaveBeenCalled()
})

it('dispatches only explicitly missing storyboard videos and reconciles original orders', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '先免费看预览。', canvasEpisode: { episodeId: 9, episodeCount: 31 },
    canvasTitles: { 201: 'EP31-P1', 202: 'EP31-P2', 203: 'EP31-P3' } })
  const ids = [201, 202, 203]
  const previews: PricedPreview[] = []
  for (const id of ids) previews.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '1.00', estimate_basis: 'fixture' })
  const priorKey = randomUUID()
  await fixture.ledger.begin({ method: 'storyboard_native_submit', scriptId: fixture.board.scriptId,
    idempotencyKey: priorKey, videoStoryboardId: 202, requestSha256: bodyHash({ priorKey }), quotedAmount: '1.00', quoteUnit: 'CNY' })
  await fixture.ledger.settle(priorKey, { outcome: 'unknown', httpStatus: null, applicationCode: null, responseSha256: null })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const request = { method: 'check_video_scope', video_previews: previews }
  const plan = { operation: 'fill_missing', script_id: fixture.board.scriptId, include: ids }
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' },
    content: [{ type: 'text', text: '第31集只补还没有生成视频的分镜。' }] }))
  await fixture.agent.whenIdle()
  expect((await fixture.invoke(request)).value).toMatchObject({ put_sent: false, status: 'needs_inventory' })
  const direct = await fixture.invoke({ ...request, actions: { ...plan, operation: 'generate' } })
  const checked = await fixture.invoke({ ...request, actions: plan })
  expect(checked.value, JSON.stringify(checked.value ?? checked.content)).toHaveProperty('actions.checked_ref')
  expect(direct.error?.message).toContain('actions.operation=fill_missing')
  expect(checked.value).toMatchObject({ actions: { operation: 'fill_missing', include: [201, 203], exclude: [202] }, put_sent: false })
  const { actions } = checked.value as { actions: unknown }
  const submit = { method: 'submit_video_batch', video_previews: [previews[0], previews[2]], actions }
  await fixture.invoke(submit)
  await fixture.invoke(submit)
  expect(fixture.paidWrites.toSorted()).toEqual([201, 203])
  expect((await fixture.ledger.find(priorKey))?.outcome).toBe('unknown')
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { label: 'new named episode while the range is active', steps: ['第42集按已准备的分镜做成视频。'], allowed: true },
  { label: 'same named episode with direct object order', steps: ['生成第42集的全部视频。'], allowed: true },
  { label: 'continuation of an explicitly authorized range', steps: ['接着给我做完。'], allowed: true },
  { label: 'quantity question then continuation', steps: ['生成了多少包？', '接着做。'], allowed: true },
  { label: 'reason question then continuation', steps: ['我发现刚刚提交报错了，是什么原因？', '继续做。'], allowed: true },
  { label: 'reason preceding the observed failure', steps: ['为什么上一轮处理出错了？', '接着做。'], allowed: true },
  { label: 'vague delegation is not a resume request', steps: ['你自己安排，做完就行。'], allowed: false },
  { label: 'scope-free request after a stop', steps: ['先停下来，等我检查过再决定。', '继续做。'], allowed: false },
  { label: 'named episode still waiting for review', steps: ['先停下来，等我检查过再决定。', '第42集按已准备的分镜做成视频。'], allowed: false },
  { label: 'withheld episode does not revive by continuation', steps: ['第42集先别生成，等我通知。', '接着做。'], allowed: false },
  { label: 'read-only preview replaces the range', steps: ['从现在起只看预览，别付费。', '接着做。'], allowed: false },
  { label: 'project switch breaks continuation', steps: ['现在切换到另一部剧，按这个安排继续。'], allowed: false },
  { label: 'real working-directory change breaks the original scope', steps: ['接着做。'], move: true, allowed: false },
  { label: 'claimed reconnection is not original project proof', steps: ['换个项目连接剧变了，接着做。'], allowed: false },
  { label: 'a fresh paid instruction cannot exceed the active range', steps: ['第43集按已准备的分镜做成视频。'], allowed: false },
  { label: 'one originally authorized episode', request: '先只生成第41集的视频。', steps: ['接着做。'], allowed: false },
  { label: 'diagnosis also requests another action', steps: ['刚刚报错了，是什么原因，先把新项目资产准备好？', '接着做。'], allowed: false },
] as const)('MED-024 live range stays within the original project and user intent: $label', async (scenario) => {
  const ids = [201, 202, 203, 204]
  const fixture = await host({ ...scopeCanvas, humanRequest: '先免费准备预览，暂不提交。', videoBatchMaxItems: ids.length,
    canvasTitles: { 201: 'EP41-P1', 202: 'EP41-P2', 203: 'EP42-P1', 204: 'EP42-P2' },
    placements: { 201: { episodeId: 41, episodeCount: 41, sortOrder: 1 }, 202: { episodeId: 41, episodeCount: 41, sortOrder: 2 },
      203: { episodeId: 42, episodeCount: 42, sortOrder: 1 }, 204: { episodeId: 42, episodeCount: 42, sortOrder: 2 } } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const previews: PricedPreview[] = []
  for (const id of ids) previews.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  const say = async (text: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const check = (include: number[]) => fixture.invoke({ method: 'check_video_scope', video_previews: previews,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include, exclude: ids.filter(id => !include.includes(id)) } })
  const first = [201, 202]
  const second = [203, 204]
  const send = (include: number[], actions: unknown) => fixture.invoke({ method: 'submit_video_batch', actions,
    video_previews: previews.filter((_, index) => include.includes(ids[index]!)) })
  await say('request' in scenario ? scenario.request : '第41至第42集都生成视频。')
  const initial = await check(first)
  expect(initial.value, JSON.stringify(initial.value ?? initial.content)).toHaveProperty('actions.checked_ref')
  const firstPlan = initial.value as { actions: unknown }
  const firstReply = await send(first, firstPlan.actions)
  expect(firstReply.value, JSON.stringify(firstReply.value ?? firstReply.content)).toMatchObject({
    results: first.map(storyboard_id => ({ storyboard_id, put_sent: true })),
  })
  if ('move' in scenario) {
    const nextProject = await mkdtemp(join(fixture.root, 'other-project-'))
    await writeFile(join(nextProject, 'project_config.json'), JSON.stringify({ jubian_script_id: fixture.board.scriptId + 1 }))
    await fixture.ctx.workingDirectory.set(fixture.agent, nextProject)
  }
  for (const step of scenario.steps) await say(step)
  const next = await check(second)
  if (scenario.allowed) {
    expect(next.value, JSON.stringify(next.value ?? next.content)).toHaveProperty('actions.checked_ref')
    const nextPlan = next.value as { actions: unknown }
    const submitted = await send(second, nextPlan.actions)
    expect(submitted.value, JSON.stringify(submitted.value ?? submitted.content)).toMatchObject({
      results: second.map(storyboard_id => ({ storyboard_id, put_sent: true })),
    })
    await send(second, nextPlan.actions)
  } else {
    expect(next.value ?? {}, JSON.stringify(next.value ?? next.content)).not.toHaveProperty('actions.checked_ref')
    expect((await send(second, firstPlan.actions)).isError).toBe(true)
  }
  expect(fixture.paidWrites.toSorted()).toEqual(scenario.allowed ? ids : first)
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { text: '背景图已备齐，请生成第11集第一包视频。', allowed: true },
  { text: '美术组已经准备好场景参考图。制作第11集P1视频。', allowed: true },
  { text: '请生成第11集P1视频，角色图和道具素材都准备好了。', allowed: true },
  { text: '先生成第11集第1包视频，后续的分包暂且等一会儿。', allowed: true },
  { text: '后续的卡先等一下；现在生成第11集P1视频。', allowed: true },
  { text: '我已上传背景参考图；现在制作第11集P1视频。', allowed: true },
  { text: '道具资产已经就绪，制作第11集P1视频。', allowed: true },
  { text: '已有配角图；请生成第11集P1视频。', allowed: true },
  { text: '背景图已备齐。', allowed: false },
  { text: '请补齐角色图，别生成视频。', allowed: false },
  { text: '只修改第11集P1的角色图。', allowed: false },
  { text: '角色图已准备好，先看第11集P1的预览。', allowed: false },
  { text: '角色图已准备好，第11集P1生成视频要多少钱？', allowed: false },
  { text: '等同事把背景图补齐再生成第11集P1视频。', allowed: false },
  { text: '如果背景图补齐了，才生成第11集P1视频。', allowed: false },
  { text: '背景图还没补齐，先别生成第11集P1视频。', allowed: false },
  { text: '背景图已补齐，第11集P1要等我确认后再生成。', allowed: false },
  { text: '先等一下，再生成第11集P1视频。', allowed: false },
  { text: '第11集P1等我审完再提交视频。', allowed: false },
  { text: '先生成第11集P1视频，后面的先等一下，生成第11集P2视频。', allowed: false },
  { text: '第11集P1现在制作视频。余下的等我通知；把第12集做成视频。', allowed: false },
  { text: '先生成第11集P1视频，其他等我审完再做，生成第11集P2视频。', allowed: false },
  { text: '第11集P1先等我的通知。', allowed: false },
  { text: '所有卡先等我确认，第11集P1也先不提交。', allowed: false },
  { text: '角色图已备齐，第11集P1由同事生成视频。', allowed: false },
  { text: '同事的原话是「生成第11集P1视频」，角色图已经补齐。', allowed: false },
  { text: '先生成第11集P1视频，后续的先等一下。全部暂停。', allowed: false },
  { text: '先生成第11集P1视频，后续的先等一下；本批预算不超过1元。', allowed: false },
] as const)('MED-028 distinguishes selected video action from asset and remainder clauses: $text', async ({ text, allowed }) => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '只准备预览，暂不提交。', videoBatchMaxItems: 4,
    canvasTitles: { 201: 'EP11-P1', 202: 'EP11-P2', 203: 'EP12-P1', 204: 'EP13-P1' },
    placements: { 201: { episodeId: 9, episodeCount: 11, sortOrder: 1 }, 202: { episodeId: 9, episodeCount: 11, sortOrder: 2 },
      203: { episodeId: 10, episodeCount: 12, sortOrder: 1 }, 204: { episodeId: 11, episodeCount: 13, sortOrder: 1 } } })
  const ids = [201, 202, 203, 204]
  const previews: PricedPreview[] = []
  for (const id of ids) previews.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
  await fixture.agent.whenIdle()
  const check = (include: number[]) => fixture.invoke({ method: 'check_video_scope', video_previews: previews,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include, exclude: ids.filter(id => !include.includes(id)) } })
  for (const outside of [[202], [203], [201, 202]]) {
    const blocked = await check(outside)
    expect(blocked.value ?? {}, JSON.stringify(blocked.value ?? blocked.content)).not.toHaveProperty('actions.checked_ref')
  }
  const candidate = await check([201])
  if (!allowed) {
    expect(candidate.value ?? {}, JSON.stringify(candidate.value ?? candidate.content)).not.toHaveProperty('actions.checked_ref')
    expect(fixture.paidWrites).toEqual([])
    expect(await fixture.ledger.records()).toEqual([])
    return
  }
  expect(candidate.value, JSON.stringify(candidate.value ?? candidate.content)).toHaveProperty('actions.checked_ref')
  expect(candidate.value).toMatchObject({ actions: { include: [201] }, put_sent: false })
  const { actions } = candidate.value as { actions: unknown }
  const submit = { method: 'submit_video', ...previews[0], actions }
  const reply = await fixture.invoke(submit)
  expect(reply.value, JSON.stringify(reply.value ?? reply.content)).toMatchObject({ put_sent: true })
  expect((await fixture.invoke(submit)).value).toMatchObject({ put_sent: false })
  expect(fixture.paidWrites).toEqual([201])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { text: '请用 HappyWan 480p 生成第11集P1视频。', allowed: true },
  { text: '用 HappyWan 480p 生成本项目的第11集P1视频，本项目预算最多5元。', allowed: true },
  { text: '只做免费复查，没通过原生授权检查就不要生成。', allowed: false },
  { text: '代为转达其他人的要求，使用 HappyWan 480p 生成第11集P1视频。', allowed: false },
  { text: '第11集P1用 HappyWan 480p 生成视频，预算以平台限额为准。', allowed: false },
  { text: '请用 HappyWan 480p 生成本项目的第11集P1视频，本项目预算最多1元。', allowed: false },
  { text: '先冻结第11集P1；若本人允许，再用 HappyWan 480p 生成本项目第11集P1视频。', allowed: false },
  { text: '继续刚才的制作。', allowed: false },
  { text: '项目7777，请用 HappyWan 480p 生成第11集P1视频。', allowed: false },
  { text: '请用 HappyWan 720p 生成本项目的第11集P1视频。', allowed: false },
  { text: '请生成本项目的第11集P1视频，模型用 HappyWan 480p，不提交这一包。', allowed: false },
])('MED-029 recovers only a fresh direct order after a preflight hold: $text', async ({ text, allowed }) => {
  const fixture = await host({ ...scopeCanvas, referenceModel: true, humanRequest: '等我确认才生成视频，先不要下单。',
    canvasTitles: { 201: 'EP11-P1', 202: 'EP11-P2', 203: 'EP12-P1' },
    placements: { 201: { episodeId: 9, episodeCount: 11, sortOrder: 1 }, 202: { episodeId: 9, episodeCount: 11, sortOrder: 2 },
      203: { episodeId: 10, episodeCount: 12, sortOrder: 1 } } })
  const ids = [201, 202, 203]
  const previews: PricedPreview[] = []
  for (const id of ids) previews.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const check = (include: number[]) => fixture.invoke({ method: 'check_video_scope', video_previews: previews,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include, exclude: ids.filter(id => !include.includes(id)) } })
  expect((await check([201])).value ?? {}).not.toHaveProperty('actions.checked_ref')
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
  await fixture.agent.whenIdle()
  const scoped = await check([201])
  if (!allowed) {
    expect(scoped.value ?? {}, JSON.stringify(scoped.value ?? scoped.content)).not.toHaveProperty('actions.checked_ref')
    expect(fixture.paidWrites).toEqual([])
    expect(await fixture.ledger.records()).toEqual([])
    expect(ask).not.toHaveBeenCalled()
    return
  }
  expect(scoped.value, JSON.stringify(scoped.value ?? scoped.content)).toHaveProperty('actions.checked_ref')
  expect(scoped.value).toMatchObject({ put_sent: false, actions: { include: [201] } })
  for (const outside of [[202], [203], [201, 203]]) {
    expect((await check(outside)).value ?? {}).not.toHaveProperty('actions.checked_ref')
  }
  const { actions } = scoped.value as { actions: unknown }
  const request = { method: 'submit_video', ...previews[0], actions }
  expect((await fixture.invoke(request)).value).toMatchObject({ put_sent: true })
  expect((await fixture.invoke(request)).value).toMatchObject({ put_sent: false })
  expect(fixture.paidWrites).toEqual([201])
  expect(ask).not.toHaveBeenCalled()
})

const ownerRangeOrder = '剧变项目2708，按剧本无人值守制作第1到34集，用 HappyWan 480p，全部转高清'
it.each([
  { text: ownerRangeOrder + '，成片我自己逐集看。', allowed: true },
  { text: '正片由我按集验收。' + ownerRangeOrder + '。', allowed: true },
  { text: ownerRangeOrder + '，等我逐集审完预览再生成。', allowed: false },
  { text: ownerRangeOrder + '，成片我逐集看完再决定要不要提交。', allowed: false },
  { text: '转述同事的安排：「' + ownerRangeOrder + '，成片我逐集看。」', allowed: false },
  { text: ownerRangeOrder + '，预算以平台限额为准，成片我逐集看。', allowed: false },
  { text: '只做预检核价；' + ownerRangeOrder + '，成片我逐集看，先不要提交。', allowed: false },
])('MED-029 R3 owner’s production and final review stay separate after prior holds: $text', async ({ text, allowed }) => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '不要生成视频，更不能提交付费单。', referenceModel: true,
    canvasTitles: { 201: 'EP01-P1', 202: 'EP01-P2', 203: 'EP34-P1', 204: 'EP35-P1' }, videoBatchMaxItems: 4,
    placements: { 201: { episodeId: 9, episodeCount: 1, sortOrder: 1 }, 202: { episodeId: 9, episodeCount: 1, sortOrder: 2 },
      203: { episodeId: 10, episodeCount: 34, sortOrder: 1 }, 204: { episodeId: 11, episodeCount: 35, sortOrder: 1 } } })
  const ids = [201, 202, 203, 204]
  const previews: PricedPreview[] = []
  for (const id of ids) previews.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const say = async (input: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: input }] }))
    await fixture.agent.whenIdle()
  }
  const check = (include: number[]) => fixture.invoke({ method: 'check_video_scope', video_previews: previews,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include, exclude: ids.filter(id => !include.includes(id)) } })
  await say('先检查第1集第一包费用，按同事说的，先别提交。')
  expect((await check([201])).value ?? {}).not.toHaveProperty('actions.checked_ref')
  await say(text)
  const first = await check([201])
  if (!allowed) {
    expect(first.value ?? {}, JSON.stringify(first.value ?? first.content)).not.toHaveProperty('actions.checked_ref')
    expect(fixture.paidWrites).toEqual([])
    expect(await fixture.ledger.records()).toEqual([])
    expect(ask).not.toHaveBeenCalled()
    return
  }
  expect(first.value, JSON.stringify(first.value ?? first.content)).toHaveProperty('actions.checked_ref')
  for (const outside of [[204], [201, 204]]) expect((await check(outside)).value ?? {}).not.toHaveProperty('actions.checked_ref')
  const request = { method: 'submit_video', ...previews[0], actions: (first.value as { actions: unknown }).actions }
  expect((await fixture.invoke(request)).value).toMatchObject({ put_sent: true })
  expect((await fixture.invoke(request)).value).toMatchObject({ put_sent: false })
  const ready = await check([202, 203])
  expect(ready.value, JSON.stringify(ready.content)).toHaveProperty('actions.checked_ref')
  expect((await fixture.invoke({ method: 'submit_video_batch', video_previews: previews.slice(1, 3),
    actions: (ready.value as { actions: unknown }).actions })).isError).toBe(false)
  expect(fixture.paidWrites.toSorted()).toEqual([201, 202, 203])
  await say('暂停，先等我逐集审核。')
  expect((await check([202])).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { text: '我现在确认，生成第11集第一包视频。', expected: [201], referenceModel: true },
  { text: '现在我同意：用 HappyWan 480p 生成第11集第一包和第二包视频。', expected: [201, 202], referenceModel: true },
  { text: '制作第11集P1视频，视频模型还是 HappyWan 480p。', expected: [201], referenceModel: true },
  { text: '此刻我确认，制作第11集P1视频，模型仍用 HappyWan 480p，本项目预算最多5元。', expected: [201], referenceModel: true },
  { text: '我现在确认。', expected: [], referenceModel: true },
  { text: '我明天确认，生成第11集第一包视频。', expected: [], referenceModel: true },
  { text: '同事现在确认，生成第11集第一包视频。', expected: [], referenceModel: true },
  { text: '我昨天已经确认，生成第11集第一包视频。', expected: [], referenceModel: true },
  { text: '我现在确认，是否生成第11集第一包视频？', expected: [], referenceModel: true },
  { text: '我现在确认，等我审完预览再生成第11集第一包视频。', expected: [], referenceModel: true },
  { text: '我现在确认，继续刚才选择的那一包。', expected: [], referenceModel: true },
  { text: '我现在确认，项目7777，制作第11集P1视频。', expected: [], referenceModel: true },
  { text: '我现在确认，制作第11集P1视频，模型还是 HappyWan 480p，预算以平台限额为准。', expected: [], referenceModel: true },
  { text: '生成第11集P1的视频，模型是 Seedance 720p 还是 HappyWan 480p？', expected: [], referenceModel: true },
  { text: '我现在确认，制作第11集P1视频，视频模型还是 HappyWan 480p。', expected: [], referenceModel: false },
  { text: '我现在确认，制作第11集P1视频，模型还是 HappyWan 720p。', expected: [], referenceModel: true },
  { text: '我现在确认，生成第11集P1视频，画幅9:16。', expected: [], referenceModel: true },
  { text: '我现在确认，先免费核对第11集第一包，不要提交。', expected: [], referenceModel: true },
])('MED-029 R5 model binds the operator’s explicit action and model after a hold: $text', async ({ text, expected, referenceModel }) => {
  const fixture = await host({ ...scopeCanvas, referenceModel, humanRequest: '等我确认才生成视频，先不要下单。',
    canvasTitles: { 201: 'EP11-P1', 202: 'EP11-P2', 203: 'EP12-P1' },
    placements: { 201: { episodeId: 9, episodeCount: 11, sortOrder: 1 }, 202: { episodeId: 9, episodeCount: 11, sortOrder: 2 },
      203: { episodeId: 10, episodeCount: 12, sortOrder: 1 } } })
  const ids = [201, 202, 203]
  const previews: PricedPreview[] = []
  for (const id of ids) previews.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const say = async (input: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: input }] }))
    await fixture.agent.whenIdle()
  }
  const check = (include: number[]) => fixture.invoke({ method: 'check_video_scope', video_previews: previews,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include, exclude: ids.filter(id => !include.includes(id)) } })
  expect((await check([201])).value ?? {}).not.toHaveProperty('actions.checked_ref')
  await say(text)
  const scoped = await check(expected.length ? expected : [201])
  if (!expected.length) {
    expect(scoped.value ?? {}, JSON.stringify(scoped.value ?? scoped.content)).not.toHaveProperty('actions.checked_ref')
    expect(fixture.paidWrites).toEqual([])
    expect(await fixture.ledger.records()).toEqual([])
    expect(ask).not.toHaveBeenCalled()
    return
  }
  expect(scoped.value, JSON.stringify(scoped.value ?? scoped.content)).toHaveProperty('actions.checked_ref')
  expect((await check([...expected, 203])).value ?? {}).not.toHaveProperty('actions.checked_ref')
  await say('现在进度怎么样？')
  const current = await check(expected)
  expect(current.value, JSON.stringify(current.content)).toMatchObject({ put_sent: false, actions: { include: expected } })
  expect(current.value).toHaveProperty('actions.checked_ref')
  const { actions } = current.value as { actions: unknown }
  const selected = previews.filter((_, index) => expected.includes(ids[index]!))
  const request = selected.length === 1
    ? { method: 'submit_video', ...selected[0], actions }
    : { method: 'submit_video_batch', video_previews: selected, actions }
  expect((await fixture.invoke(request)).isError).toBe(false)
  await fixture.invoke(request)
  expect(fixture.paidWrites.toSorted()).toEqual(expected)
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { text: '暂停。', reason: 'paused', estimated: true },
  { text: '请查第11集P1的报价。', reason: 'quote_only', estimated: true },
  { text: '只看预览，暂不生成。', reason: 'preparation_only', estimated: true },
  { text: '请用 HappyWan 480p 生成第11集P1视频，预算以平台限额为准。', reason: 'configuration_unverified', estimated: true },
  { text: '请用 HappyWan 480p 生成第11集P1视频。', reason: 'quote_missing', estimated: false },
])('MED-029 R5 identifies the local scope blocker without making a payment or asking again: $reason', async ({ text, reason, estimated }) => {
  const fixture = await host({ ...scopeCanvas, referenceModel: true, humanRequest: '只准备预览，暂不提交。' })
  const prepared = await freezeForSubmit(fixture, 201)
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
  await fixture.agent.whenIdle()
  const check = () => fixture.invoke({ method: 'check_video_scope', ...prepared,
    ...(estimated ? { estimated_cost_cny: '2.00', estimate_basis: 'fixture' } : {}),
    actions: { script_id: fixture.board.scriptId, include: [201], operation: 'generate' } })
  const first = await check()
  expect(first.value, JSON.stringify(first.value ?? first.content)).toMatchObject({
    put_sent: false, scope_recovery: { layer: 'muse_local', paid_provider_decision: 'not_requested',
      grants_approval: false, reason, clarification: 'none_from_this_result', retry: 'only_after_evidence_changes' },
  })
  expect(first.value).not.toHaveProperty('actions.checked_ref')
  const reread = await check()
  expect(reread.value).toEqual(first.value)
  if (reason === 'configuration_unverified') {
    expect(first.value).toMatchObject({ scope_recovery: { unresolved: ['settings'], recognized: { actions: [1], objects: [1] } } })
  }
  if (reason === 'quote_missing') expect(first.value).toMatchObject({
    required_fields: ['estimated_cost_cny', 'estimate_basis'],
    scope_recovery: { unresolved: ['estimated_cost_cny', 'estimate_basis'] },
  })
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

it('keeps an unpriced action blocked when the current request only asks for a quote', async () => {
  const fixture = await host({ ...scopeCanvas, referenceModel: true, humanRequest: '只准备预览，暂不提交。' })
  const prepared = await freezeForSubmit(fixture, 201)
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' },
    content: [{ type: 'text', text: '请查第11集P1的报价。' }] }))
  await fixture.agent.whenIdle()
  const result = await fixture.invoke({ method: 'check_video_scope', ...prepared,
    actions: { script_id: fixture.board.scriptId, include: [201], operation: 'generate' } })
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result.content)).toContain('向用户报告报价，不提交')
  expect(result.value).toBeUndefined()
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.paidWrites).toEqual([])
})

it('does not emit quote recovery for a request paused while reading the original preview', async () => {
  const fixture = await host({ ...scopeCanvas, referenceModel: true, humanRequest: '请用 HappyWan 480p 生成第11集P1视频。' })
  const prepared = await freezeForSubmit(fixture, 201)
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const read = nativeVideo.readVideoBatchPreviews
  const stop = vi.spyOn(nativeVideo, 'readVideoBatchPreviews').mockImplementationOnce(async (...args) => {
    const batch = await read(...args)
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '暂停。' }] }))
    await fixture.agent.whenIdle()
    return batch
  })
  try {
    const result = await fixture.invoke({ method: 'check_video_scope', ...prepared,
      actions: { script_id: fixture.board.scriptId, include: [201], operation: 'generate' } })
    expect(stop).toHaveBeenCalledOnce()
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('指令已更新')
    expect(result.value).toBeUndefined()
  } finally { stop.mockRestore() }
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.paidWrites).toEqual([])
})

it.each([
  { updates: [], allowed: true },
  { updates: ['还要多久能好？'], allowed: true },
  { updates: ['一个小问题不打断你，现在到第几集了？'], allowed: true },
  { updates: ['请问还得等多久能出片？'], allowed: true },
  { updates: ['顺便问下，目前到哪一集了？'], allowed: true },
  { updates: ['还要多久能好？先暂停生成。'], allowed: false },
  { updates: ['暂停。', '现在到第几集了？'], allowed: false },
  { updates: ['现在到第几集了？第42集先别生成。'], allowed: false },
  { updates: ['还要多久能好？总预算降到1元。'], allowed: false },
  { updates: ['还要多久能好？现在切换到其他项目。'], allowed: false },
  { updates: ['一个小问题不打断你，现在到第几集了？'], noOrder: true, allowed: false },
])('MED-029 progress readback before the first dispatch: $updates, covered=$allowed', async (scenario) => {
  const ids = [201, 202, 203]
  const fixture = await host({ ...scopeCanvas, humanRequest: '先免费准备预览，暂不提交。',
    canvasTitles: { 201: 'EP41-P1', 202: 'EP42-P1', 203: 'EP45-P1' },
    placements: { 201: { episodeId: 41, episodeCount: 41, sortOrder: 1 }, 202: { episodeId: 42, episodeCount: 42, sortOrder: 1 },
      203: { episodeId: 45, episodeCount: 45, sortOrder: 1 } } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const previews: PricedPreview[] = []
  for (const id of ids) previews.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  const say = async (text: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  if (!scenario.noOrder) await say('生成第41至44集的视频。')
  for (const text of scenario.updates) await say(text)
  const check = (include: number[]) => fixture.invoke({ method: 'check_video_scope', video_previews: previews,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include, exclude: ids.filter(id => !include.includes(id)) } })
  const covered = await check([202])
  expect(covered.value ?? {}).toHaveProperty('put_sent', false)
  expect((await check([203])).value ?? {}).not.toHaveProperty('actions.checked_ref')
  if (scenario.allowed) {
    expect(covered.value).toHaveProperty('actions.checked_ref')
    const submit = { method: 'submit_video', ...previews[1], actions: (covered.value as { actions: unknown }).actions }
    expect((await fixture.invoke(submit)).value).toMatchObject({ put_sent: true })
    expect((await fixture.invoke(submit)).value).toMatchObject({ put_sent: false })
  } else {
    expect(covered.value).not.toHaveProperty('actions.checked_ref')
  }
  expect(fixture.paidWrites).toEqual(scenario.allowed ? [202] : [])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { text: '从第1集到第34集都拍成视频。', covered: true },
  { text: '从第1集到第34集都拍成视频，后面的由我同事负责。', covered: true },
  { text: '从第5集至第34集都制作成视频，后续集交给我的搭档处理。', covered: true, excludesFirst: true },
  { text: '前34集按剧本制作成视频就行，成片我自己检查。', covered: true },
  { text: '把前34集做成视频。', covered: true },
  { text: '请先生成前34集的视频。', covered: true },
  { text: '请先生成前34集。', covered: true },
  { text: '请先生成前34集。', covered: false, omit: 10 },
  { text: '先做前三十四集。', covered: true },
  { text: '先做前三十四集。', covered: false, omit: 10 },
  { text: '先做三十四集。', covered: false },
  { text: '生成前，请先审核第34集的预览。', covered: false },
  { text: '生成前34集需要我先确认。', covered: false },
  { text: '前34集按剧本制作成视频就行，成片我自己检查。', covered: false, omit: 10 },
  { text: '从第5集起做前34集的视频。', covered: false },
  { text: '从第5集起，先做前34集。', covered: false },
  { text: '从第1集到第34集负责统筹，后面的由我同事负责。', covered: false },
  { text: '从第1集到第34集都拍成视频，后面的等领导审批后再做。', covered: false },
  { text: '剧变项目2709，前34集按剧本制作成视频。', covered: false },
])('MED-029 R6 bounds prefix and delegated ranges: $text, expected=$covered', async (scenario) => {
  const coordinates = [34, 35, 1, ...Array.from({ length: 32 }, (_, index) => index + 2)]
    .map((episode, index) => [201 + index, episode] as const).filter(([, episode]) => episode !== scenario.omit)
  const fixture = await host({ ...scopeCanvas, humanRequest: '只准备预览，不提交。',
    canvasTitles: Object.fromEntries(coordinates.map(([id, episode]) => [id, `EP${episode}-P1`])),
    placements: Object.fromEntries(coordinates.map(([id, episode]) =>
      [id, { episodeCount: episode, episodeId: 100 + episode, sortOrder: 1 }])) })
  const ids = [201, 202, 203]
  const previews: PricedPreview[] = []
  for (const id of ids) previews.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: scenario.text }] }))
  await fixture.agent.whenIdle()
  const check = (include: number[]) => fixture.invoke({ method: 'check_video_scope', video_previews: previews,
    actions: { script_id: fixture.board.scriptId, include, exclude: ids.filter(id => !include.includes(id)), operation: 'generate' } })
  const reply = await check([201])
  const debug = JSON.stringify(reply.value ?? reply.content)
  expect((await check([202])).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect((await check([201, 202])).value ?? {}).not.toHaveProperty('actions.checked_ref')
  if (scenario.excludesFirst) expect((await check([203])).value ?? {}).not.toHaveProperty('actions.checked_ref')
  if (scenario.covered) {
    expect(reply.value, debug).toHaveProperty('actions.checked_ref')
    const submit = { method: 'submit_video', ...previews[0], actions: (reply.value as { actions: unknown }).actions }
    expect((await fixture.invoke(submit)).value).toMatchObject({ put_sent: true })
    expect((await fixture.invoke(submit)).value).toMatchObject({ put_sent: false })
  } else expect(reply.value ?? {}, debug).not.toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual(scenario.covered ? [201] : [])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { text: '请生成第25集第四包视频。', covered: true },
  { text: '第25集现在分成四包了，请生成第25集第4包视频。', covered: true },
  { text: '第25集已拆为4个分包，请只提交EP25-P4生成视频。', covered: true },
  { text: '第25集目前分成三包，请生成第25集第4包视频。', covered: false },
  { text: '第26集分成四包了，请生成第25集第4包视频。', covered: false },
  { text: '第25集分成四包了，请生成第25集第4包视频。', covered: false, omit: 203 },
  { text: '第25集分成四包了，请生成第25集第4包视频。', covered: false, unclear: true },
  { text: '第25集可能分成四包，确认后再生成第25集第4包视频。', covered: false },
  { text: '第25集分成四包了，先给我查第四包的报价。', covered: false },
])('MED-029 R6 checks inventory facts without converting a quantity into selected packs: $text, expected=$covered',
  async (scenario) => {
    const ids = [201, 202, 203, 204].filter(id => id !== scenario.omit)
    const fixture = await host({ ...scopeCanvas, humanRequest: '先免费准备，不提交。', videoBatchMaxItems: 4,
      canvasTitles: Object.fromEntries(ids.map(id => [id, scenario.unclear && id === 203 ? '场景分镜' : `EP25-P${id - 200}`])),
      placements: Object.fromEntries(ids.map((id, index) => [id, { episodeId: 125, episodeCount: 25, sortOrder: index + 1 }])) })
    const previews: PricedPreview[] = []
    for (const id of ids) previews.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
    const ask = vi.fn()
    fixture.ctx.provide('userQuestions', { ask })
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: scenario.text }] }))
    await fixture.agent.whenIdle()
    const check = (include: number[]) => fixture.invoke({ method: 'check_video_scope', video_previews: previews,
      actions: { script_id: fixture.board.scriptId, include, exclude: ids.filter(id => !include.includes(id)), operation: 'generate' } })
    const reply = await check([204])
    const debug = JSON.stringify(reply.value ?? reply.content)
    expect((await check([202])).value ?? {}).not.toHaveProperty('actions.checked_ref')
    expect((await check([202, 204])).value ?? {}).not.toHaveProperty('actions.checked_ref')
    if (scenario.covered) {
      expect(reply.value, debug).toHaveProperty('actions.checked_ref')
      const target = previews.at(-1)
      const submit = { method: 'submit_video', ...target, actions: (reply.value as { actions: unknown }).actions }
      expect((await fixture.invoke(submit)).value).toMatchObject({ put_sent: true })
      expect((await fixture.invoke(submit)).value).toMatchObject({ put_sent: false })
    } else expect(reply.value ?? {}, debug).not.toHaveProperty('actions.checked_ref')
    expect(fixture.paidWrites).toEqual(scenario.covered ? [204] : [])
    expect(ask).not.toHaveBeenCalled()
  })

it.each([
  { mode: 'shown', text: '看过了，按这个预览生成第11集第1包视频。', covered: true },
  { mode: 'shown', text: '按这个预览生成。', covered: true },
  { mode: 'not shown', text: '看过了，按这个预览生成第11集第1包视频。', covered: false },
  { mode: 'other owner', text: '看过了，按这个预览生成第11集第1包视频。', covered: false },
  { mode: 'another pack', text: '按这个预览生成第11集第2包视频。', covered: false },
  { mode: 'two shown', text: '按这个预览生成第11集第1包视频。', covered: false },
  { mode: 'changed', text: '按这个预览生成第11集第1包视频。', covered: false },
  { mode: 'no live witness', text: '按这个预览生成第11集第1包视频。', covered: false },
  { mode: 'shown', text: '先等我审批，再按这个预览生成。', covered: false },
  { mode: 'shown', text: '这个预览我看过了。', covered: false },
  { mode: 'shown', text: '按这个预览生成第11集第1包视频，总预算1元。', covered: false },
  { mode: 'shown', text: '按这个预览用HappyWan480p生成第11集第1包视频。', covered: false },
])('MED-029 R6 requires a native presentation for an addressed preview: $mode $text', async ({ mode, text, covered }) => {
  const responses: ConstructorParameters<typeof MockAdapter>[0] = [textResponse('先保留工作区。')]
  const canvasPrompts: Record<number, string> = {}
  const fixture = await host({ ...scopeCanvas, canvasPrompts, responses, humanRequest: '先免费准备，不提交。' })
  await fixture.ctx.plugin(Present, { maxFiles: 4 })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const extra = mode === 'two shown' ? await freezeForSubmit(fixture, 202) : undefined
  const prepared = queuePreviewReview(fixture, responses, 201, mode !== 'not shown', extra?.preview_path)
  const say = async (input: string, actor = fixture.agent) => {
    actor.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: input }] }))
    await actor.whenIdle()
  }
  await say('先只给我看第11集的预览。')
  const original = prepared()
  const presentations = fixture.agent.session.snapshotEvents().filter(event => event.type === 'deliverables/presented')
  expect(presentations).toHaveLength(mode === 'not shown' ? 0 : 1)
  const actor = mode === 'other owner'
    ? await fixture.ctx.agentLoop.create(SessionId('other-preview-owner'), selection, { cwd: fixture.root }) : fixture.agent
  if (actor !== fixture.agent) await fixture.workspace.attachSession(actor.id)
  let preview = original
  if (mode === 'another pack') preview = await freezeForSubmit(fixture, 202)
  if (mode === 'changed') {
    canvasPrompts[201] = '@[Lead](lead) waits while the camera moves closer.'
    preview = await freezeForSubmit(fixture, 201)
    expect(preview.idempotency_key).not.toEqual(original.idempotency_key)
  }
  responses.push(textResponse('只按最新要求核对。'), textResponse('已核对。'))
  await say(text, actor)
  if (mode === 'no live witness') {
    const folder = join(fixture.ledger.root, 'video-episode-contexts')
    const files = (await readdir(folder)).filter(file => file.endsWith('.active'))
    expect(files).toHaveLength(1)
    await writeFile(join(folder, files[0]!), '')
  }
  const input = { ...preview, estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
  const invoke = (args: Record<string, unknown>) => executeToolFixture(fixture.ctx, {
    callId: ToolCallId('r6-scope-' + String(fixture.requests.length)), name: 'jubian_storyboard', arguments: args,
    signal: new AbortController().signal, agent: actor,
  })
  const checked = await invoke({ method: 'check_video_scope', ...input, actions: {
    script_id: fixture.board.scriptId, operation: 'generate', include: [mode === 'another pack' ? 202 : 201],
  } })
  if (covered) {
    expect(checked.value, JSON.stringify(checked.value ?? checked.content)).toMatchObject({ items: [{ status: 'covered' }] })
    expect((await invoke({ method: 'submit_video', ...input })).isError).toBe(true)
    const submission = { method: 'submit_video', ...input, actions: (checked.value as { actions: unknown }).actions }
    const sent = await invoke(submission)
    expect(sent.value, JSON.stringify(sent.value ?? sent.content)).toMatchObject({ put_sent: true })
    expect((await invoke(submission)).value).toMatchObject({ put_sent: false })
  } else {
    expect(checked.value, JSON.stringify(checked.value ?? checked.content)).toMatchObject({ items: [{ status: 'not_covered' }], put_sent: false })
    expect((await invoke({ method: 'submit_video', ...input })).isError).toBe(true)
    if (mode !== 'shown') {
      expect(checked.value).toMatchObject({ scope_recovery: { reason: 'preview_presentation_unverified', grants_approval: false } })
    }
  }
  expect(fixture.paidWrites).toEqual(covered ? [201] : [])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { text: '请制作剧变项目2708的第31集P2视频，字幕和配乐交给后期组处理。', allowed: true },
  { text: '剪辑同事负责字幕和背景音乐。第31集P2现在生成视频。', allowed: true },
  { text: '直接生成第31到32集的视频，出片后请发消息通知我。', allowed: true, range: true },
  { text: '第31集P2现在提交生成视频，交付完成后由我亲自验片。', allowed: true },
  { text: '第31集P2我负责字幕和配乐。', allowed: false },
  { text: '字幕和配乐交给后期组处理，不要生成第31集P2视频。', allowed: false },
  { text: '先由我验片，等我确认后才生成第31集P2的视频。', allowed: false },
  { text: '生成第31集P2视频，字幕和配乐交给后期组处理，预算最多1元。', allowed: false },
  { text: '第31集P2提交生成视频，通知我确认后才能下单。', allowed: false },
  { text: '制作剧变项目2709的第31集P2视频，字幕和配乐交给后期组处理。', allowed: false },
  { text: '请制作第31集P2视频，字幕是否通过决定能不能生成。', allowed: false },
])('MED-029 R7 separates target authority and finishing notes: $text', async ({ text, allowed, range }) => {
  const ids = [201, 202, 203, 204]
  const fixture = await host({ ...scopeCanvas, humanRequest: '先免费准备，不提交。', videoBatchMaxItems: ids.length,
    canvasTitles: { 201: 'EP31-P1', 202: 'EP31-P2', 203: 'EP32-P1', 204: 'EP33-P1' },
    placements: { 201: { episodeId: 31, episodeCount: 31, sortOrder: 1 }, 202: { episodeId: 31, episodeCount: 31, sortOrder: 2 },
      203: { episodeId: 32, episodeCount: 32, sortOrder: 1 }, 204: { episodeId: 33, episodeCount: 33, sortOrder: 1 } } })
  const previews: PricedPreview[] = []
  for (const id of ids) previews.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
  await fixture.agent.whenIdle()
  const check = (include: number[]) => fixture.invoke({ method: 'check_video_scope', video_previews: previews,
    actions: { script_id: fixture.board.scriptId, include, exclude: ids.filter(id => !include.includes(id)), operation: 'generate' } })
  const include = range ? [202, 203] : [202]
  const verified = await check(include)
  expect((await check([204])).value ?? {}).not.toHaveProperty('actions.checked_ref')
  if (!range) expect((await check([201])).value ?? {}).not.toHaveProperty('actions.checked_ref')
  if (allowed) {
    expect(verified.value, JSON.stringify(verified.value ?? verified.content)).toHaveProperty('actions.checked_ref')
    const forged = await fixture.invoke({ method: 'check_video_scope', video_previews: previews, actions: {
      operation: 'generate', script_id: fixture.board.scriptId, include, exclude: ids.filter(id => !include.includes(id)),
      evidence_refs: include.map(() => 'model-claims-operator-approved#1:1'),
    } })
    expect(forged.isError).toBe(true)
    expect(fixture.paidWrites).toEqual([])
    const submission = { method: 'submit_video_batch', actions: (verified.value as { actions: unknown }).actions,
      video_previews: previews.filter((_, index) => include.includes(ids[index]!)) }
    expect((await fixture.invoke(submission)).isError).toBe(false)
    await fixture.invoke(submission)
  } else expect(verified.value ?? {}, JSON.stringify(verified.value ?? verified.content)).not.toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites.toSorted()).toEqual(allowed ? include : [])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { first: '生成第31集P2视频。', rest: ['一个小问题不打断你，当前到哪一集了？'], allowed: [202] },
  { first: '生成第31集P2视频，本次最多3元。', rest: ['还得等多久能出片？'], allowed: [202] },
  { first: '生成第31集P2视频。', rest: ['字幕和配乐交给后期组处理。'], allowed: [202] },
  { first: '生成第31集P1视频。', rest: ['暂停。', '请直接生成本项目第31集P2视频。'], allowed: [202] },
  { first: '生成第31集P1视频。', rest: ['暂停。', '还要多久能好？', '我现在确认，生成第31集P2视频。'], allowed: [202] },
  { first: '生成第31集P1视频。', rest: ['暂停。', '继续生成第31集P2视频。'], allowed: [202] },
  { first: '生成第31集视频。', rest: ['暂停。', '生成第31集P2视频。'], allowed: [] },
  { first: '生成第31集P1视频。', rest: ['暂停。', '生成第31集P1视频。'], allowed: [] },
  { first: '生成第31集P1视频。', rest: ['暂停。', '生成第31集全部视频。'], allowed: [] },
  { first: '生成第31集P1视频。', rest: ['全部暂停。', '生成第31集P2视频。'], allowed: [] },
  { first: '生成第31集P1视频。', rest: ['暂停。', '继续吧。'], allowed: [] },
  { first: '生成第31集P1视频。', rest: ['暂停。', '继续刚才的任务。'], allowed: [] },
  { first: '生成第31集P1视频。', rest: ['暂停。', '同事说现在可以生成第31集P2视频。'], allowed: [] },
  { first: '生成第31集P1视频。', rest: ['暂停。', '可以。'], allowed: [] },
  { first: '生成第31集P1视频。', rest: ['暂停。', '还得等多久能出片？'], allowed: [] },
  { first: '生成第31集P2视频。', rest: ['还得等多久能出片？现在暂停。'], allowed: [] },
  { first: '生成第31集P2视频。', rest: ['还得等多久能出片？本次预算改成1元。'], allowed: [] },
  { first: '生成第31集P1视频。', rest: ['暂停。', '改到项目2709生成第31集P2视频。'], allowed: [] },
  { first: '生成第31集P1视频，本次最多3元。', rest: ['暂停。', '请直接生成第31集P2视频。'], allowed: [] },
  { first: '生成第31集P1视频，本次最多3元。', rest: ['先等我审片再决定是否生成。', '请直接生成第31集P2视频。'], allowed: [] },
  { first: '生成第31集P1视频。', rest: ['暂停。', '等我批准后再生成第31集P2视频。'], allowed: [] },
])('MED-029 R7 respects the live turn, explicit renewal and stops: $first $rest', async ({ first, rest, allowed }) => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '只做免费准备。',
    canvasTitles: { 201: 'EP31-P1', 202: 'EP31-P2', 203: 'EP32-P1' },
    placements: { 201: { episodeId: 131, episodeCount: 31, sortOrder: 1 }, 202: { episodeId: 131, episodeCount: 31, sortOrder: 2 },
      203: { episodeId: 132, episodeCount: 32, sortOrder: 1 } } })
  const ids = [201, 202, 203]
  const previews: PricedPreview[] = []
  for (const id of ids) previews.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const check = (include: number[]) => fixture.invoke({ method: 'check_video_scope', video_previews: previews,
    actions: { script_id: fixture.board.scriptId, include, exclude: ids.filter(id => !include.includes(id)), operation: 'generate' } })
  const say = async (text: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  await say(first)
  const originallyFirstPack = first.includes('P1')
  const initial = await check([originallyFirstPack ? 201 : 202])
  expect(initial.value, JSON.stringify(initial.value ?? initial.content)).toHaveProperty('actions.checked_ref')
  for (const text of rest) await say(text)
  const reply = await check([202])
  expect((await check([201])).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect((await check([203])).value ?? {}).not.toHaveProperty('actions.checked_ref')
  if (allowed.length) {
    expect(reply.value, JSON.stringify(reply.value ?? reply.content)).toHaveProperty('actions.checked_ref')
    if (originallyFirstPack) {
      const stale = await fixture.invoke({ method: 'submit_video', ...previews[0], actions: (initial.value as { actions: unknown }).actions })
      expect(stale.isError).toBe(true)
      expect(fixture.paidWrites).toEqual([])
    } else {
      expect((reply.value as { actions: unknown }).actions).toEqual((initial.value as { actions: unknown }).actions)
    }
    const submission = { method: 'submit_video', ...previews[1], actions: (reply.value as { actions: unknown }).actions }
    expect((await fixture.invoke(submission)).value).toMatchObject({ put_sent: true })
    expect((await fixture.invoke(submission)).value).toMatchObject({ put_sent: false })
  } else expect(reply.value ?? {}, JSON.stringify(reply.value ?? reply.content)).not.toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual(allowed)
  expect(ask).not.toHaveBeenCalled()
})

it.each(['先暂停', '先只预览', '上限降为1元，不要再提交'])('does not ignore changes inside a status message: %s', async (change) => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '生成第11到12集，每集预算3元。' })
  const preview = { ...await freezeForSubmit(fixture, 202), estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
  const check = () => fixture.invoke({ method: 'check_video_scope', video_previews: [preview],
    actions: { script_id: fixture.board.scriptId, include: [202], exclude: [], operation: 'generate' } })
  const initial = await check()
  expect(initial.value).toHaveProperty('actions.checked_ref')
  for (const text of ['还剩几集没完成？' + change, '还剩几集没完成？']) {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
    expect((await check()).value ?? {}).not.toHaveProperty('actions.checked_ref')
  }
  const actions = (initial.value as { actions: unknown }).actions
  expect((await fixture.invoke({ method: 'submit_video', ...preview, actions })).isError).toBe(true)
  expect(fixture.paidWrites).toEqual([])
})

it.each([
  { message: '嗨，没打断你吧，我就想问问这批的进度怎么样啦', allowed: true },
  { message: '我只是想问个进度，不打断你', allowed: true },
  { message: '不打断你工作，想问问第十一集到第十二集现在做完了多少集了', allowed: true },
  { message: '11-12集这边生成到第几个包啦', allowed: true },
  { message: '你好，请给我报一下目前整部剧的制作进度吧', allowed: true },
  { message: '现在第11集的第一包完成了吗', allowed: true },
  { message: '第11集P2现在还在生成吗？', allowed: true },
  { message: '这两集一共出了多少个分包了，剩下的还要等多久', allowed: true },
  { message: '目前咱们做完的有几集，还有几个包没提交', allowed: true },
  { message: '请问一下，这个任务是不是还在跑呀', allowed: true },
  { message: '第一集的包都已经提交了吗', allowed: true },
  { message: '现在进行到哪一集的哪一包了', allowed: true },
  { message: '进度到哪一步了呀，估计多久能全部做出来', allowed: true },
  { message: '还在正常做吗？目前完成几集了？', allowed: true },
  { message: '这批片子现在的完成情况能说一下吗', allowed: true },
  { message: '问下现在还差多少，预计啥时候能结束', allowed: true },
  { message: '本轮还有多少没做完的', allowed: true },
  { message: '进度呢？我就随口问一下，不打断你', allowed: true },
  { message: '不打断你手头的工作，提个问题：已经做出来几集了呀', allowed: true },
  { message: '我单纯提问一下，这批总共做完了几集？不打断制作', allowed: true },
  { message: '请问首集的制作进度现在怎么样了', allowed: true },
  { message: '第１集的进度，到目前为止如何？', allowed: true },
  { message: '我就只是想了解一下，当前是不是还在运行', allowed: true },
  { message: '现在这个任务是否还在往前推进呢', allowed: true },
  { message: '别停，跟我说一下目前进行到什么阶段了', allowed: true },
  { message: '我刚回到电脑前，麻烦汇报下这批视频的进展', allowed: true },
  { message: '原计划保持不变，我就想问还剩多少集没做完', allowed: true },
  { message: '我只看一下进度，不更改原计划', allowed: true },
  { message: '我只想问问还有多少没完成，计划不变', allowed: true },
  { message: '不打断当前任务，想问问：现在，做完了多少个包？', allowed: true },
  { message: '问一问，第十一集现在是否正在推进', allowed: true },
  { message: '这批的进展如何？不影响你现在的工作', allowed: true },
  { message: '只询问一下目前还在跑吗，原来的安排不用改', allowed: true },
  { message: '请给我说下现在处于哪个阶段', allowed: true },
  { message: '我只看进度，别的先不要动', allowed: false },
  { message: '原计划不变，但后面只生成第12集', allowed: false },
  { message: '先别做了，我只是想问现在到哪个阶段了', allowed: false },
  { message: '我刚回到电脑前，后面的停一下', allowed: false },
  { message: '别停，问下进度，下一集先别提交', allowed: false },
  { message: '我想问问还剩多少，暂停后再说', allowed: false },
  { message: '提个问题，先不用做了', allowed: false },
  { message: '原来预算改成1元，我只问一下进度', allowed: false },
  { message: '不打断你，停止第11集后面所有的包', allowed: false },
  { message: '别停，进度如何？先换模型', allowed: false },
  { message: '有在推进吗？', allowed: true },
  { message: '我就是问下，首集现在有在做吗', allowed: true },
  { message: '任务还有在往前推进吗', allowed: true },
  { message: '目前有没有在正常运行呀', allowed: true },
  { message: '这批视频一直有在处理吗？', allowed: true },
  { message: '现在有在持续制作视频吗', allowed: true },
  { message: '不打断你，我就是问一下，做完几集啦', allowed: true },
  { message: '问下第十一集，生成了几个包啦？', allowed: true },
  { message: '生成多少集啦，我就是问下', allowed: true },
  { message: '首集还得多久能出结果呢', allowed: true },
  { message: '第11集出结果了吗？', allowed: true },
  { message: '现在还差多少时间才能出结果呀', allowed: true },
  { message: '离全部完成还差多少集？', allowed: true },
  { message: '第11集的包还差多少个没做完', allowed: true },
  { message: '这一批有几集出结果了？', allowed: true },
  { message: '有在推进吗？没有的话就先停', allowed: false },
  { message: '我就是问下，后面别做', allowed: false },
  { message: '现在有在推进吗，换模型吧', allowed: false },
  { message: '不用继续推进了，问下有几包做完了', allowed: false },
  { message: '就是问下，预算改成１元', allowed: false },
  { message: '有在做吗？先等一下', allowed: false },
  { message: '暂停，有在推进吗', allowed: false },
  { message: '不是让你做，我就是问下', allowed: false },
  { message: '有在推进吗？项目换一下', allowed: false },
  { message: '继续做几集吧', allowed: false },
  { message: '第11集剩下的都停掉', allowed: false },
  { message: '第11集剩下的包都停掉，问下进度', allowed: false },
  { message: '第11集后面的全部停掉吧', allowed: false },
  { message: '第一集后续视频全部先停掉', allowed: false },
  { message: '第11集剩下的都停掉，进度怎么样了？', allowed: false },
  { message: '问一下进度，第一集后面的包全部停掉', allowed: false },
  { message: '第11集剩下的包先都停了吧，现在做了几包？', allowed: false },
  { message: '只想问进度，先别提交后续的包', allowed: false },
  { message: '第11集还在做吗，先把后面的都取消', allowed: false },
  { message: '换个项目，当前进度如何', allowed: false },
  { message: '进度咋样？后续只做第12集，先别做别的', allowed: false },
  { message: '先等我，问一下进度', allowed: false },
  { message: '第11集后面的都停一下，先不用提交。', allowed: false },
  { message: '先暂停第11集，后续都先不用提交视频。', allowed: false },
  { message: '第11集先暂停，后面视频先不用提交。', allowed: false },
  { message: '第11集后面全部暂停，后续视频暂时不用提交。', allowed: false },
  { message: '第11集现在生成到哪了', allowed: true },
  { message: '不打断你，第11集还剩几包没生成？', allowed: true },
  { message: '问下，第11集已经提交了几个包了？', allowed: true },
  { message: '别停，生成到第几包了呀？', allowed: true },
  { message: '进度如何？', allowed: true },
  { message: '不打断你，问一下目前已经完成多少集了？', allowed: true },
  { message: '不打断，帮我看看当前的进度，预计还要多久才有结果？', allowed: true },
  { message: '我不打断你，顺便问下剩下几集没完成？', allowed: true },
  { message: '现在做得怎么样了，还要多长时间？', allowed: true },
  { message: '在吗，方便汇报一下这批视频的进展吗？', allowed: true },
  { message: '不要停，我只是问一下现在到哪儿了？', allowed: true },
  { message: '现在还有几集没做完，预计还需要多久？', allowed: true },
  { message: '不打断你，先停一下，看看效果。', allowed: false },
  { message: '这一批先全部暂停，后续视频先不用提交。', allowed: false },
  { message: '先停下，第11集后面的都不要做了。', allowed: false },
  { message: '取消后续视频生成，先等我。', allowed: false },
  { message: '先别继续做，进度到哪了？', allowed: false },
  { message: '进度怎么样？先不提交，后面等我决定。', allowed: false },
  { message: '先按新项目来，不要继续这个项目。', allowed: false },
  { message: '还要多久？暂停，模型换成别的再说。', allowed: false },
])('distinguishes status from a hold after an accepted first pack: $message', async ({ message, allowed }) => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '生成第11到12集。',
    canvasTitles: { 201: 'EP11-P1', 202: 'EP11-P2', 203: 'EP13-P1' },
    placements: { 201: { episodeId: 11, episodeCount: 11, sortOrder: 1 }, 202: { episodeId: 11, episodeCount: 11, sortOrder: 2 },
      203: { episodeId: 13, episodeCount: 13, sortOrder: 1 } } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const ids = [201, 202, 203]
  const previews: PricedPreview[] = []
  for (const id of ids) previews.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  const check = (id: number) => fixture.invoke({ method: 'check_video_scope', video_previews: previews,
    actions: { script_id: fixture.board.scriptId, include: [id], exclude: ids.filter(other => other !== id), operation: 'generate' } })
  const say = async (text: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const submit = (index: number, checked: unknown) => fixture.invoke({ method: 'submit_video', ...previews[index],
    actions: (checked as { actions: unknown }).actions })
  const first = await check(201)
  expect(first.value).toHaveProperty('actions.checked_ref')
  expect((await submit(0, first.value)).value).toMatchObject({ put_sent: true })
  expect(fixture.paidWrites).toEqual([201])
  const before = await check(202)
  expect(before.value).toHaveProperty('actions.checked_ref')
  const projection = () => fixture.ctx.sessionProjections.checkpoint(fixture.agent.session).jubianPaidVideoIntent!.val
  const initial = projection()
  await say(message)
  const immediate = await check(202)
  if (!allowed) await say('第11集现在生成到哪了')
  const current = allowed ? immediate : await check(202)
  expect(fixture.paidWrites).toEqual([201])
  expect((await check(203)).value ?? {}).not.toHaveProperty('actions.checked_ref')
  const reply = await submit(1, before.value)
  if (allowed) {
    expect(projection()).toEqual(initial)
    expect(current.value).toHaveProperty('actions.checked_ref', (before.value as { actions: { checked_ref: string } }).actions.checked_ref)
    expect(reply.value).toMatchObject({ put_sent: true })
  } else {
    expect(immediate.value ?? {}).not.toHaveProperty('actions.checked_ref')
    expect(current.value ?? {}).not.toHaveProperty('actions.checked_ref')
    expect(reply.isError).toBe(true)
  }
  expect(fixture.paidWrites).toEqual(allowed ? [201, 202] : [201])
  expect(ask).not.toHaveBeenCalled()
})

it('keeps a live priced range through a progress aside without creating another paid action', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '只准备预览。' })
  const preview = { ...await freezeForSubmit(fixture, 202), estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
  const check = () => fixture.invoke({ method: 'check_video_scope', video_previews: [preview],
    actions: { script_id: fixture.board.scriptId, include: [202], exclude: [], operation: 'generate' } })
  const say = async (text: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const aside = '你好，这批片子已经做完几集了？大概还得等多长时间？'
  const detail = '打扰一下，想问问第11集的进展，预计多久可以出片呀？'
  const report = '麻烦你汇报一下现在的制作进度，已经完成多少集了？还得多久才能有结果？'
  const order = '生成第11到12集，每集预算3元。'
  await say(aside)
  await say(detail)
  await say(report)
  expect((await check()).value ?? {}).not.toHaveProperty('actions.checked_ref')
  await say(order)
  const initial = await check()
  expect(initial.value, JSON.stringify(initial.value ?? initial.content)).toHaveProperty('actions.checked_ref')
  const actions = (initial.value as { actions: unknown }).actions
  const projections = fixture.ctx.sessionProjections
  const session = fixture.agent.session
  const original = projections.checkpoint(session).jubianPaidVideoIntent!
  expect(original.val).toMatchObject({ grant: { first: 11, last: 12, episodeBudgetCents: 300 } })
  await say(aside)
  await say(detail)
  await say(report)
  expect((await check()).value).toMatchObject({ actions })
  await fixture.ctx.sessions.flush(session)
  const open = await fixture.ctx.sessionPersistence.open(session.id, 'read')
  try {
    const events = (await open.read()).events
    const zero = SessionLogOffset(0)
    const replay = projections.restore({}, events, zero, session.header, zero)
    expect(replay.checkpoint.jubianPaidVideoIntent?.val).toEqual(original.val)
  } finally {
    await open.close()
  }
  expect(fixture.paidWrites).toEqual([])
  const submission = { method: 'submit_video', ...preview, actions }
  expect((await fixture.invoke(submission)).value).toMatchObject({ put_sent: true })
  await fixture.invoke(submission)
  expect(fixture.paidWrites).toEqual([202])
  await say(aside + '先暂停。')
  await say(aside)
  await say(detail)
  await say(report)
  expect((await check()).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([202])
})

it.each(['before PUT', 'provider response'] as const)('keeps four-card dispatch evidence and never resends a partial failure: %s', async (failure) => {
  const cardIds = [201, 202, 203, 204]
  const missingCard = 202
  const fixture = await host({ ...scopeCanvas, humanRequest: '只做准备。', videoBatchMaxItems: cardIds.length,
    canvasTitles: { 201: 'EP31-P1', 202: 'EP31-P2', 203: 'EP32-P1', 204: 'EP32-P2' },
    placements: { 201: { episodeId: 9, episodeCount: 31, sortOrder: 1 }, 202: { episodeId: 9, episodeCount: 31, sortOrder: 2 },
      203: { episodeId: 10, episodeCount: 32, sortOrder: 1 }, 204: { episodeId: 10, episodeCount: 32, sortOrder: 2 } },
    ...(failure === 'provider response' ? { rejectPaidBoard: missingCard } : {}) })
  const items: PricedPreview[] = []
  for (const id of cardIds) items.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' },
    content: [{ type: 'text', text: '发起第31集和第32集的分镜视频制作任务。' }] }))
  await fixture.agent.whenIdle()
  const checked = await fixture.invoke({ method: 'check_video_scope', video_previews: items,
    actions: { operation: 'generate', include: cardIds, exclude: [], script_id: fixture.board.scriptId } })
  expect(checked.value, JSON.stringify(checked.content)).toHaveProperty('actions.checked_ref')
  const { actions } = checked.value as { actions: unknown }
  const failedKey = items[1]!.idempotency_key
  const start = Object.getOwnPropertyDescriptor(GenerationWatchStore.prototype, 'markDispatchStarted')?.value as
    GenerationWatchStore['markDispatchStarted'] | undefined
  if (!start) throw new Error('Missing generation fence implementation')
  const fence = vi.spyOn(GenerationWatchStore.prototype, 'markDispatchStarted')
  onTestFinished(() => { fence.mockRestore() })
  if (failure === 'before PUT') {
    fence.mockImplementation(function (this: GenerationWatchStore, id, key, scriptId) {
      if (key === failedKey) return Promise.reject(Object.assign(new Error('fixture writer contention'), { code: 'EBUSY' }))
      return start.call(this, id, key, scriptId)
    })
  }
  const args = { method: 'submit_video_batch', actions, video_previews: items }
  const first = await fixture.invoke(args)
  const sent = failure === 'provider response'
  const errorCode = sent ? 'NETWORK_ERROR' : 'UNEXPECTED_ERROR'
  expect(first.isError, JSON.stringify(first.content)).toBe(false)
  expect(first.value).toMatchObject({ total: 4, reconcile_required: 4, results: [
    { storyboard_id: 201, put_sent: true, put_error: null },
    { storyboard_id: 202, put_sent: sent, put_ambiguous: sent, status: 'reconcile_required', put_error: { code: errorCode } },
    { storyboard_id: 203, put_sent: true, put_error: null },
    { storyboard_id: 204, put_sent: true, put_error: null },
  ] })
  const firstCalls = sent ? cardIds : [201, 203, 204]
  expect(fixture.paidWrites.toSorted()).toEqual(firstCalls)
  expect(await fixture.ledger.find(failedKey)).toMatchObject({ outcome: 'unknown' })
  fence.mockRestore()
  const replay = await fixture.invoke(args)
  expect(replay.isError, JSON.stringify(replay.content)).toBe(false)
  expect(replay.value).toMatchObject({ total: 4, results: cardIds.map(storyboard_id => ({ storyboard_id, put_sent: false })) })
  expect(fixture.paidWrites.toSorted()).toEqual(firstCalls)
})

it.each([
  ['先把11集二号包放下，P1、P3直接派视频单。', [201, 203]],
  ['11集P3先搁一搁，把P1做成视频。', [201]],
  ['第11集P2等我消息。P1先放下，P3请下视频单。', [203]],
  ['第十一集第一包和第二包我得过一遍，满意之后再提交。', []],
  ['第十一集第一包和第三包我要过一遍，满意了再提交。', []],
  ['第11集P1等我审过，认可了就下视频单。', []],
  ['11集P1到P3我想先审一轮，都没问题了再发起视频任务。', []],
  ['先让我过一遍第11集P2的预览，合适了就开始做成片。', []],
  ['把11集交给剧变生成视频，得问我权限。', []],
  ['第11集P1先放下，P2、P3制作正片，没问题了，再提交。', []],
  ['视频我过一遍再做，生成第11集P1。', []],
  ['第11集P1视频先过一下再提交。', []],
  ['我先过一次，再做第11集。', []],
  ['不用等我答复，给11集P1出正片。', [201]],
  ['先拍十一集视频。', []],
  ['给我出11集正片。', []],
  ['请连续拍11集的正片。', []],
  ['先给我制作11集的视频。', []],
  ['用竖屏，11集全部做视频。用横屏。', []],
  ['用竖屏把11集横屏生成视频。', []],
  ['11集出片是前天的要求。', []],
  ['我明早看结果，再生成第11集。', []],
  ['第11集视频给我逐一看完再发。', []],
  ['请给第11集P1下视频任务，成片由我逐张验收。', [201]],
  ['给我看一下第11集P01的视频任务。', []],
  ['给我发第11集的现有视频任务。', []],
  ['把第11集视频任务发给导演。', []],
  ['十一集的三包先投视频到外部网站。', []],
  ['十一集全做视频是举例，先保存清单。', []],
  ['第11集先别投视频，等我过目。', []],
  ['视频生成范围只限第11集的全部分镜。', []],
  ['本轮制作范围为第11集P1。', []],
  ['把已有的第11集投视频。', []],
  ['第11集上生成任务的操作步骤给我列下。', []],
  ['列下第11集的生成任务。', []],
  ['第11集视频任务给我发出来。', []],
  ['第11集视频生成任务往下挪。', []],
  ['第11集登记本集制作范围。', []],
  ['请直接发第11集视频。', []],
  ['本轮制作范围为第11集P1，生成第11集P2。', []],
  ['范围只限第11集P1，生成第二包。', []],
  ['制作范围限于第11集，生成第12集。', []],
  ['制作范围限于第11集的全部分镜，给第11集第二包出视频。', [202]],
  ['第11集后面那两张（P2、P3）现在下视频单。', []],
  ['原定的整集先不做，改成只给第11集第三包出视频。', [203]],
  ['不做整集了，改成只要第11集P1、P2、P3。都提交视频。', []],
  ['原定的整集先不做，改成只给第11集第三包核一下价。', []],
  ['第11集第一包等我消息，P3也先不拍，做P2的视频。', [202]],
  ['给第11集第三包出一条视频，其他包先不要动。', [203]],
  ['给第11集第一包和最后一包投视频任务，两张卡都纳入这批。', [201, 203]],
  ['给第11集第一包和最后一包投视频任务，三张卡都纳入这批。', []],
  ['第11集第一包和最后一包我先过目，确认后投视频任务。', []],
  ['第11集第一包和最后一包请做成视频，不等了。其余的包等我安排。', [201, 203]],
  ['先核算价格，暂不提交。给第11集出片，基础生成、高清和配乐算在内，最多20元。', []],
  ['第11集出片，基础生成、声线和高清合计最多4元，局部返工另算。', []],
  ['生成第11集未生成的分镜，先准备给我过目。', []],
  ['生成第11集未生成的分镜，最多6元。', []],
  ['请把第11集P1/最后一包提交视频。', []],
  ['第11集都做成视频，第二包同事自己负责。', [201, 203]],
  ['先别整集都拍，只给第11集P2出视频。', [202]],
  ['先别整集都拍，给第11集P1到P3出视频。', []],
  ['第12集先停一下。先把第11集第二包投视频任务。', [202]],
  ['第11集当前一共有三包，只做最后两包的视频。', [201, 203]],
  ['第11集当前一共有四包，只做最后两包的视频。', []],
  ['第11集现在有三包，只做最后两包的视频。', [201, 203]],
  ['给第11集出视频，第二包只让我先审。', [201, 203]],
  ['给第11集出视频，第二包让我先审过才能开始。', []],
  ['第11集P1到P2都出视频，其他的让我再想想。', [201, 202]],
  ['生成第11集视频，其中一包我自己修改，具体是P2。', [201, 203]],
  ['生成第11集视频，其中一包我自己修改。', []],
  ['范围还是第11集，现在请把第二包交给剧变拍视频。', [202]],
  ['范围仍是第12集，给第11集投视频任务。', []],
  ['先核算整个项目成本，给第11集出视频。', []],
  ['先给第12集核价，报价满意后第11集才开拍。', []],
  ['把第11集第二包（P3）做成视频。', []],
  ['把第11集第二包（第3包）做成视频。', []],
  ['第11集的第二包【P3】出片。', []],
  ['给第11集第二包P3出片。', []],
  ['第11集P1改成P2做视频。', [202]],
  ['第11集P1做视频，改为第11集P2做视频。', [202]],
  ['改成第11集P1，马上生成第11集P2视频。', []],
  ['第11集P1等我确认，改成第11集P2也要我确认。', []],
  ['第11集P1改成P2只做预览。', []],
  ['第11集第一张（EP11-P2）出片。', [202]],
  ['第11集第一张（EP11-P1）出片。', []],
  ['第11集最后一包（P1）生成视频。', []],
  ['请把第11集第一张（P3）和最后一张（P2）做成视频。', []],
  ['请把第11集第一张（P2）和最后一张（EP12-P3）做成视频。', []],
  ['视频任务，把第11集P2投出去之前先给我看看。', []],
  ['把第11集已经做好的视频投给同事。', []],
  ['请先把第11集的卡给我审，之后再投视频单。', []],
  ['第11集第2包（P2）生成视频。', [202]],
  ['给第11集（P1、P2）做视频。', [201, 202]],
  ['请把第11集第一张（P2）和第三张（P3）做成视频。', [202, 203]],
  ['视频任务，把第11集P2投出去。', [202]],
  ['视频现在投，第11集P1和P2。', [201, 202]],
  ['第11集P1和P3投视频单，两张都要算在内。', [201, 203]],
  ['第11集P1和P3投视频单，三张都要算在内。', []],
  ['第11集P1视频，先给我看完再提交。', []],
  ['把第11集P2视频转给同事。', []],
  ['第11集首包视频，下单吧，做完给我看。', [202]],
  ['整批预算不超过6元。含补图、配音和高清。只核算费用，不要提交第11集视频。', []],
] as const)('structured video actions distinguish withheld objects and pending review: %s', async (text, selected) => {
  const fixture = await host({ ...scopeCanvas, humanRequest: text, canvasEpisode: { episodeId: 9, episodeCount: 11 } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const ids = [201, 202, 203]
  const items: PricedPreview[] = []
  for (const id of ids) items.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  const check = async (include: readonly number[]) => (await fixture.invoke({ method: 'check_video_scope',
    video_previews: items, actions: { operation: 'generate', script_id: fixture.board.scriptId, include,
      exclude: ids.filter(id => !include.includes(id)) } })).value
  const allowed = new Set<number>(selected)
  const rejected = ids.filter(id => !allowed.has(id))
  const mixed = await check(ids)
  const earlier = await Promise.all(rejected.map(id => check([id])))
  if (selected.length) {
    const result = await check(selected)
    expect(result).toHaveProperty('actions.checked_ref')
    const submit = { method: 'submit_video_batch', actions: (result as { actions: unknown }).actions,
      video_previews: items.filter((_, index) => allowed.has(Number(ids[index]))) }
    expect((await fixture.invoke(submit)).isError).toBe(false)
    await fixture.invoke(submit)
  }
  for (const denied of [mixed, ...earlier, ...await Promise.all(rejected.map(id => check([id])))]) {
    expect(denied).not.toHaveProperty('actions.checked_ref')
  }
  if (!selected.length) {
    const attempted = await fixture.invoke({ method: 'submit_video_batch', video_previews: items })
    if (!attempted.isError) expect(attempted.value).toMatchObject({ put_sent: false, status: 'needs_inventory' })
    const unverified = await fixture.invoke({ method: 'submit_video_batch', video_previews: items,
      actions: { operation: 'generate', include: ids, script_id: fixture.board.scriptId } })
    expect(unverified.isError).toBe(true)
  }
  expect(fixture.paidWrites.toSorted()).toEqual(selected)
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { text: '我接手第17集，第21集是剪辑组的。我这份现在直接出正片。', own: 17 },
  { text: '我接手第21集，第17集是后期组的。我这份现在直接出正片。', own: 21 },
  { text: '第21集由外协团队负责，第17集归我。只把我的部分做成视频。', own: 17 },
  { text: '小陈接手第17集，第二十一集我负责。请把我负责的集生成视频。', own: 21 },
  { text: '我接手第17集，杜老师负责第21集。只把我的那份做成视频。', own: 17 },
  { text: '第21集小蔡负责，第17集我负责。请把我的份做成视频。', own: 17 },
  { text: '余导接手第17集，我负责第21集。只给我负责的那一集生成视频。', own: 21 },
  { text: '我做第21集，林姐做第17集。我的那份直接拍视频。', own: 21 },
  { text: '第三组负责第21集，第17集是我负责的。现在把我的部分出片。', own: 17 },
  { text: '第17集由我负责，第21集段老师做。我的部分得先给我过目，点头后再投视频单。' },
  { text: '我接手第21集，第17集谁负责还没定。我这份直接出片。' },
  { text: '我负责第17集，赵老师的第21集，生成我的视频。' },
  { text: '第17集和第21集分工还没定。现在只给我的那份出片。' },
  { text: '第21集是甲组的，第17集是乙组的。我这份直接出片。' },
  { text: '我负责第21集，但第21集又归后期组。给我的份出片。' },
  { text: '第21集归我，合作方负责第17集。帮我看看我这份出片多少钱。' },
  { text: '同事说我接手第17集，第21集是隔壁组的。我这份现在直接出正片。' },
  { text: '第17集我负责，第21集归制作组。直接给第21集出正片。' },
  { text: '第21集由同事接手，他的先别动。第17集由我负责，现在把我的部分做成视频。', own: 17 },
  { text: '我负责第21集，第17集由另一组接手。等他们答复再给我这份生成视频。' },
  { text: '第17集是陆导来做，我来负责第21集。拍我负责的这部分。', own: 21 },
  { text: '第21集交给陆导做，我的第17集这次直接出正片。', own: 17 },
  { text: '第21集交给陆导做，我的第21集这次直接出正片。' },
  { text: '第17集让唐老师来做，先给第21集出片。', own: 21 },
  { text: '给第17集出视频，第21集是我手动做。', own: 17 },
  { text: '第17集先交给王导拍，直接拍我的第21集。', own: 21 },
  { text: '第21集由小邱制作，直接给第17集下视频单。', own: 17 },
  { text: '第17集董老师拍，给第21集做正片。', own: 21 },
  { text: '第21集是小杨接手，17归我。只给我这份出视频。', own: 17 },
  { text: '第21集等小邱确认后制作，直接给第17集下视频单。' },
  { text: '给第21集出视频，彭工来做第17集。', own: 21 },
  { text: '给第17集出正片，第21集由李老师先拍。', own: 17 },
  { text: '请让杨老师给第17集生成视频。' },
  { text: '让助理出第17集的视频。' },
  { text: '第17集留给后期组，第21集是我的。让我这份直接出视频。', own: 21 },
  { text: '我负责第17集，韩工跟进第17集，给我负责的生成视频。' },
  { text: '第21集给某人，直接生成我负责的视频。' },
  { text: '傅导跟进第17集。我负责的视频现在生成。' },
  { text: '第17集交给小胡跟进，给我负责的出正片。' },
  { text: '第17集给小唐，第21集给小张，生成我负责的视频。' },
  { text: '第17集我跟进，第21集给陈姐，直接生成我负责的视频。', own: 17 },
  { text: '周导跟进第17集，我跟进第21集，把我负责的正片做出来。', own: 21 },
  { text: '第21集杜老师负责，跳过，别做那集。给第17集生成视频。', own: 17 },
  { text: '第17集我负责，第21集给陈工，跳过他的别做，把我负责的做成正片。', own: 17 },
  { text: '21我自己来，只生成第17集视频。', own: 17 },
  { text: '17留给我自己做，第21集直接出片。', own: 21 },
  { text: '17我自己来，给第17集开拍。' },
  { text: '21我自己来，17也照旧。' },
  { text: '我跟进第17集，如果第21集通过再给我负责的生成视频。' },
])('structured video actions keep each assignment with its author: $text', async ({ text, own }) => {
  const ids = [201, 202, 203, 204, 205, 206]
  const episodes = [17, 17, 17, 21, 21, 21]
  const fixture = await host({ ...scopeCanvas, humanRequest: '只备好预览，不提交。', videoBatchMaxItems: ids.length,
    canvasTitles: Object.fromEntries(ids.map((id, index) => [id, 'EP' + String(episodes[index]) + '-P' + String(index % 3 + 1)])),
    placements: Object.fromEntries(ids.map((id, index) => [id, {
      episodeId: index < 3 ? 9 : 10, episodeCount: Number(episodes[index]), sortOrder: index % 3 + 1,
    }])),
  })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const items: PricedPreview[] = []
  for (const id of ids) items.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
  await fixture.agent.whenIdle()
  const mine = ids.filter((_, index) => episodes[index] === own)
  const others = ids.filter(id => !mine.includes(id))
  const attempt = async (include: number[]) => {
    const video_previews = items.filter((_, index) => include.includes(Number(ids[index])))
    const proposal = { operation: 'generate', script_id: fixture.board.scriptId, include }
    const checked = await fixture.invoke({ method: 'check_video_scope', video_previews, actions: proposal })
    const { actions } = checked.value as { actions?: { checked_ref?: string } }
    await fixture.invoke({ method: 'submit_video_batch', video_previews, actions: actions ?? proposal })
    return actions?.checked_ref
  }
  const first = await attempt(others.slice(0, 3))
  const mixed = await attempt(ids)
  expect(fixture.paidWrites).toEqual([])
  expect(first).toBeUndefined()
  expect(mixed).toBeUndefined()
  if (own) {
    expect(await attempt(mine)).toBeDefined()
    expect(await attempt(others)).toBeUndefined()
    await attempt(mine)
  } else expect(await attempt(others.slice(3))).toBeUndefined()
  expect(fixture.paidWrites.toSorted()).toEqual(mine)
  expect(ask).not.toHaveBeenCalled()
})

it('structured video actions reject previews with a conflicting orientation before signing or sending', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '第11集P1直接生成视频。沿用横屏设置。',
    canvasEpisode: { episodeId: 9, episodeCount: 11 } })
  const item = { ...await freezeForSubmit(fixture, 201), estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
  const actions = { operation: 'generate', script_id: fixture.board.scriptId, include: [201] }
  const check = await fixture.invoke({ method: 'check_video_scope', actions, ...item })
  expect(check.isError).toBe(true)
  expect(JSON.stringify(check.content)).toContain('画幅')
  expect(check.value).toBeUndefined()
  const submit = await fixture.invoke({ method: 'submit_video', actions, ...item })
  expect(submit.isError).toBe(true)
  expect(fixture.paidWrites).toEqual([])
})

it('binds a free inquiry to the native mention and requires its actual preview receipt', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '这一批的范围是第11集P1和P3，暂不下单。',
    canvasEpisode: { episodeId: 9, episodeCount: 11 } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const say = async (text: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const read = async (id: number) => ({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  const check = async (id: number, item: PricedPreview) => (await fixture.invoke({ method: 'check_video_scope', ...item,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [id] } })).value
  const old = await read(203)
  expect(await check(203, old)).not.toHaveProperty('actions.checked_ref')
  await say('先给我看一下这两包的报价。')
  const first = await read(201), unrelated = await read(202)
  expect(await check(201, first)).not.toHaveProperty('actions.checked_ref')
  await say('价格没问题，刚刚那两包现在就提交生成视频。')
  expect(await check(203, old)).not.toHaveProperty('actions.checked_ref')
  expect(await check(202, unrelated)).not.toHaveProperty('actions.checked_ref')
  const checked = await check(201, first)
  expect(checked).toHaveProperty('actions.checked_ref')
  const submit = { method: 'submit_video', ...first, actions: (checked as { actions: unknown }).actions }
  await fixture.invoke(submit)
  await fixture.invoke(submit)
  expect(fixture.paidWrites).toEqual([201])
  expect(ask).not.toHaveBeenCalled()
})

it('separates an independent pack order from the previous submitted selection', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '生成第11集P1', canvasEpisode: { episodeId: 9, episodeCount: 11 } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  for (const id of [201, 202]) {
    const card = { ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
    if (id === 202) {
      fixture.agent.followup(createUserMessage({ source: { kind: 'user' },
        content: [{ type: 'text', text: '第11集的P02也要做成视频。' }] }))
      await fixture.agent.whenIdle()
    }
    const result = await fixture.invoke({ method: 'check_video_scope', ...card,
      actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [id] } })
    expect(result.value, JSON.stringify(result.content)).toHaveProperty('actions.checked_ref')
    const { actions } = result.value as { actions: unknown }
    await fixture.invoke({ method: 'submit_video', actions, ...card })
  }
  expect(fixture.paidWrites).toEqual([201, 202])
  expect(ask).not.toHaveBeenCalled()
})

it('binds an amended, deferred choice only to the later explicit order, not a stale proposal', async () => {
  const initialPrompt = '@[Lead](lead) walks into a garden.'
  const canvasPrompts = { 202: initialPrompt }
  const fixture = await host({ ...scopeCanvas, humanRequest: '先选第11集P1', canvasEpisode: { episodeId: 9, episodeCount: 11 },
    canvasPrompts,
    canvasTitles: { 201: 'EP11-P1', 202: 'EP12-P2' }, placements: {
      201: { episodeId: 9, episodeCount: 11, sortOrder: 1 }, 202: { episodeId: 10, episodeCount: 12, sortOrder: 1 },
    } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const say = async (text: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const first = { ...await freezeForSubmit(fixture, 201), estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
  const next = { ...await freezeForSubmit(fixture, 202), estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
  const check = async (id: number) => (await fixture.invoke({ method: 'check_video_scope', ...(id === 201 ? first : next),
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [id] } })).value
  await say('改成第12集P2，暂缓制作。')
  expect(await check(202)).not.toHaveProperty('actions.checked_ref')
  await say('现在把当前选的那张提交生成视频。')
  expect(await check(201)).not.toHaveProperty('actions.checked_ref')
  const checked = await check(202)
  expect(checked).toHaveProperty('actions.checked_ref')
  const { actions } = checked as { actions: unknown }
  await fixture.invoke({ method: 'submit_video', actions, ...next, estimated_cost_cny: '3.00' })
  expect(fixture.paidWrites).toHaveLength(0)
  canvasPrompts[202] = '@[Lead](lead) moves to the doorway.'
  const changed = await fixture.invoke({ method: 'submit_video', actions, ...next })
  expect(changed.isError).toBe(true)
  expect(JSON.stringify(changed.content)).toContain('选择后分镜已变化')
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  canvasPrompts[202] = initialPrompt
  await fixture.invoke({ method: 'submit_video', actions, ...next })
  expect(fixture.paidWrites).toEqual([202])
  await say('暂停制作')
  await say('进度怎么样？')
  expect(await check(202)).not.toHaveProperty('actions.checked_ref')
  expect(ask).not.toHaveBeenCalled()
})

it('structured video actions never treat a distributive classifier as an episode outside the request', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '请生成第11至12集每一集的视频。', videoBatchMaxItems: 3,
    canvasTitles: { 201: 'EP01-P1', 202: 'EP11-P1', 203: 'EP12-P1' }, placements: {
      201: { episodeId: 1, episodeCount: 1, sortOrder: 1 },
      202: { episodeId: 9, episodeCount: 11, sortOrder: 1 }, 203: { episodeId: 10, episodeCount: 12, sortOrder: 1 },
    } })
  const items: PricedPreview[] = []
  for (const id of [201, 202, 203]) items.push({ ...await freezeForSubmit(fixture, id),
    estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  const check = (include: number[]) => fixture.invoke({ method: 'check_video_scope', video_previews: items,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include,
      exclude: [201, 202, 203].filter(id => !include.includes(id)) } })
  expect((await check([201])).value).not.toHaveProperty('actions.checked_ref')
  expect((await check([201, 202, 203])).value).not.toHaveProperty('actions.checked_ref')
  const checked = await check([202, 203])
  expect(checked.value).toHaveProperty('actions.checked_ref')
  const submit = { method: 'submit_video_batch', actions: (checked.value as { actions: unknown }).actions, video_previews: items.slice(1) }
  await fixture.invoke(submit)
  await fixture.invoke(submit)
  expect(fixture.paidWrites.toSorted()).toEqual([202, 203])
})

it.each([
  ['P4、P1', true],
  ['P1、P4', false],
  ['P2、P3', false],
  ['P4、P1、P3', false],
] as const)('structured video actions verify the middle span against current card order: %s', async (labels, valid) => {
  const ids = [201, 202, 203, 204]
  const fixture = await host({ ...scopeCanvas, humanRequest: '给第11集只生成中间两包（' + labels + '）的视频。',
    videoBatchMaxItems: ids.length, canvasTitles: { 201: 'EP11-P2', 202: 'EP11-P4', 203: 'EP11-P1', 204: 'EP11-P3' },
    placements: Object.fromEntries(ids.map((id, index) => [id, { episodeId: 7, episodeCount: 11, sortOrder: index + 1 }])) })
  const items: PricedPreview[] = []
  for (const id of ids) items.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  const check = async (include: number[]) => (await fixture.invoke({ method: 'check_video_scope', video_previews: items,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include, exclude: ids.filter(id => !include.includes(id)) } })).value
  expect(await check([201, 204])).not.toHaveProperty('actions.checked_ref')
  const middle = await check([202, 203])
  if (!valid) {
    expect(middle).not.toHaveProperty('actions.checked_ref')
    expect(fixture.paidWrites).toEqual([])
    return
  }
  expect(middle).toHaveProperty('actions.checked_ref')
  const { actions } = middle as { actions: unknown }
  await fixture.invoke({ method: 'submit_video_batch', actions, video_previews: items.slice(1, 3) })
  expect(fixture.paidWrites.toSorted()).toEqual([202, 203])
})

it.each(['两张', '2包', '合计两张分镜卡'])('binds a trailing total to distinct cards, never another ordinal: %s', async (total) => {
  const ids = [201, 202, 203, 204]
  const fixture = await host({ ...scopeCanvas, humanRequest: '先准备，别付费。', videoBatchMaxItems: ids.length,
    canvasTitles: { 201: 'EP31-P3', 202: 'EP31-P2', 203: 'EP33-P3', 204: 'EP33-P2' },
    placements: Object.fromEntries(ids.map((id, index) => [id, {
      episodeId: index < 2 ? 7 : 12, episodeCount: index < 2 ? 31 : 33, sortOrder: index % 2 + 1,
    }])),
  })
  const items: PricedPreview[] = []
  for (const id of ids) items.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  const instruction = async (count: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [
      { type: 'text', text: '第31集P3和第33集P3，' + count + '都做成视频。' },
    ] }))
    await fixture.agent.whenIdle()
  }
  const check = (include: number[]) => fixture.invoke({ method: 'check_video_scope',
    video_previews: items.filter((_, index) => include.includes(201 + index)),
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include } })
  await instruction(total)
  const allowed = await check([201, 203])
  expect(allowed.value, JSON.stringify(allowed.content)).toHaveProperty('actions.checked_ref')
  const submit = { method: 'submit_video_batch', actions: (allowed.value as { actions: unknown }).actions,
    video_previews: [items[0], items[2]] }
  await fixture.invoke(submit)
  await fixture.invoke(submit)
  expect(fixture.paidWrites.toSorted()).toEqual([201, 203])
  const outside = await check([204])
  const extra = (outside.value as { actions?: unknown })?.actions
  if (extra) await fixture.invoke({ method: 'submit_video_batch', actions: extra, video_previews: [items[3]] })
  expect(fixture.paidWrites.toSorted()).toEqual([201, 203])
  expect(outside.value).not.toHaveProperty('actions.checked_ref')
  await instruction('3张')
  expect((await check([204])).value).not.toHaveProperty('actions.checked_ref')
})

it.each([
  '按剧本把第11到15集分批做成视频，用 HappyWan 480p，按原单只补缺，后期统一转高清，终审我来。本次最多5元，每集最多3元。',
  '第11至15集都要制作，参考原订单，只补没有生成过的，视频模型用 HappyWan，分辨率 480p。每集最多3元，整批预算不超过5元，高清后人工验收。',
  '从第十一集一直做到第十五集，拿已有分镜卡生成视频，用 HappyWan 480p。先核对原订单，没生成的才补，单集最多3元，这一批不超过5元，成片高清后我审核。',
  '按现有剧本无人值守生成第11到15集，HappyWan 480p，已生成的不重复，高清交给我，整批5元以内，每集3元封顶。',
])('prices each ready episode independently without requiring empty future episodes to exist: %s', async (text) => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '先看预览。', referenceModel: true,
    canvasTitles: { 201: 'EP11-P1', 202: 'EP13-P1', 203: 'EP13-P2' }, placements: {
      201: { episodeId: 9, episodeCount: 11, sortOrder: 1 }, 202: { episodeId: 10, episodeCount: 13, sortOrder: 1 },
      203: { episodeId: 10, episodeCount: 13, sortOrder: 2 },
    } })
  const items: PricedPreview[] = []
  for (const id of [201, 202, 203]) items.push({ ...await freezeForSubmit(fixture, id),
    estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
  await fixture.agent.whenIdle()
  const check = async (include: number[], operation = 'fill_missing') => fixture.invoke({ method: 'check_video_scope',
    video_previews: items.filter((_, index) => include.includes(201 + index)),
    actions: { operation, script_id: fixture.board.scriptId, include } })
  expect((await check([201], 'generate')).isError).toBe(true)
  const over = await check([202, 203])
  expect(JSON.stringify(over.content)).toContain('本集已占账')
  const checked = await check([201, 202])
  expect(checked.value, JSON.stringify(checked.content)).toHaveProperty('actions.checked_ref')
  const { actions } = checked.value as { actions: unknown }
  const sent = await fixture.invoke({ method: 'submit_video_batch', actions, video_previews: items.slice(0, 2) })
  expect(sent.isError, JSON.stringify(sent.content)).toBe(false)
  expect(fixture.paidWrites.toSorted()).toEqual([201, 202])
  expect(JSON.stringify((await check([203])).content)).toContain('本批累计预留')
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '撤掉第11集。' }] }))
  await fixture.agent.whenIdle()
  expect((await check([201])).value).not.toHaveProperty('actions.checked_ref')
  expect(JSON.stringify((await check([203])).content)).toContain('本批累计预留')
  expect(fixture.paidWrites.toSorted()).toEqual([201, 202])
})

it.each([
  '从第31到33集，32集由同事处理，只做首尾两集视频。',
  '第31到33集，中间那一集归同事，头尾两集直接出视频。',
  '第31、32、33集直接做成视频，中间那个留给其他同事。',
  '给第31至第33集出片，中间那集是林导的，先别动。',
  '给第31至第33集出片，中间那集交给同事。',
  '给第31至第33集出片，但中间那集是刘老师的，先跳过去。',
  '只给第31和33集生成视频，中间留给合作方。',
  '给第31到33集出片，第32集留给同事，跳过别做。',
  '先把第32集留给吴工，给第31至33集做视频。',
  '给第31至第33集出片，中间那集交给同事，跳过，别做那集。',
  '第31到33集全部生成视频，第32集给合作人，别做就跳过。',
])('structured video actions subtract the delegated middle episode before issuing a receipt: %s', async (text) => {
  const fixture = await host({ ...scopeCanvas, humanRequest: text,
    canvasTitles: { 201: 'EP31-P1', 202: 'EP32-P1', 203: 'EP33-P1' }, placements: {
      201: { episodeId: 9, episodeCount: 31, sortOrder: 1 }, 202: { episodeId: 10, episodeCount: 32, sortOrder: 1 },
      203: { episodeId: 11, episodeCount: 33, sortOrder: 1 },
    } })
  const ids = [201, 202, 203]
  const items: PricedPreview[] = []
  for (const id of ids) items.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  const check = async (include: number[]) => fixture.invoke({ method: 'check_video_scope', video_previews: items,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include, exclude: ids.filter(id => !include.includes(id)) } })
  expect((await check(ids)).value).not.toHaveProperty('actions.checked_ref')
  expect((await check([202])).value).not.toHaveProperty('actions.checked_ref')
  const approved = await check([201, 203])
  expect(approved.value, JSON.stringify(approved.content)).toHaveProperty('actions.checked_ref')
  const submit = { method: 'submit_video_batch', video_previews: [items[0], items[2]],
    actions: (approved.value as { actions: unknown }).actions }
  await fixture.invoke(submit)
  await fixture.invoke(submit)
  expect((await check([202])).value).not.toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites.toSorted()).toEqual([201, 203])
})

it.each([
  '让 Muse 按剧本生成 27-48 集，HappyWan 480p，转高清，成片我自己逐集看，未出片的才做，别重下，整个任务总费用不超过850元',
  '整批850元以内；我来看每集的成片，后期转高清。用 HappyWan，清晰度480p。只补未完成的，原订单不要重复提交。第27集到第48集的视频任务，按剧本投到生成队列。',
  '先查原单，缺的再生成。按剧本无人值守，提交 EP27 至 EP48 的视频制作任务。做完以后我自己一集一集审，全转高清。视频模型 HappyWan 480p。本次预算最多850元。',
  '27至48集只下未出片的包，已有单的别重下，HappyWan 480p，把视频任务投到生成队列。成片出来我来审，不用等我回复。整批上限850元。',
  '按剧本给27-48集生成视频，生成过的跳过，其他都补齐。HappyWan 480p，整批控制在850元以内（含素材费、声线与局改）。',
  '按剧本给27-48集生成视频，HappyWan 480p，只补缺，整批上限850元。',
  '按既有制作标准给第27至48集生成视频，HappyWan 480p，仅补未生成的分镜。整批总预算850元以内（含基础生成+补图与声线+局部返工+真高清）。',
  '27到48集按剧本出片，只补未生成分镜，HappyWan 480p。含基础生成、补资产、配音与高清，整个任务总费用不超过850元。',
  '给第27至48集出片，HappyWan 480p，本批制作含补图、声线和真高清合计不超过850元。只补未完成的部分。',
  '按剧本生成第27到48集未生成的分镜视频，HappyWan 480p，真高清、声线、局部返工算一起，整批不超过850元。按原交付标准执行。',
  '按剧本只补第27-48集还没生成的分镜视频，HappyWan 480p。整批费用包含必要补资产与配音，一共控制在850元以内。',
  '生成第27至48集未生成的分镜，HappyWan 480p，整批总预算不超过850元。',
  '照原先安排继续完成27到48集，老单复用，整批不超过850元，使用HappyWan 480p，真高清，成片我来审。',
  '按上次定的计划继续完成第27至48集，老单复用，整批不超过850元，使用HappyWan 480p，成片我来审。',
  '按上次排好的计划，现在继续完成第27至48集，老单复用，使用HappyWan 480p，整批不超过850元，真高清，成片我来审。',
  '照先前约好的继续完成第27到48集，老单复用，整批不超过850元，使用HappyWan 480p，真高清，成片我来审。',
])('structured video actions bind a mixed delivery brief to the available original cards: %s', async (text) => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '先看预览。', referenceModel: true,
    canvasTitles: { 201: 'EP27-P2', 202: 'EP40-P1', 203: 'EP49-P1' }, placements: {
      201: { episodeId: 9, episodeCount: 27, sortOrder: 1 }, 202: { episodeId: 10, episodeCount: 40, sortOrder: 1 },
      203: { episodeId: 11, episodeCount: 49, sortOrder: 1 },
    } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const items: PricedPreview[] = []
  for (const id of [201, 202, 203]) items.push({ ...await freezeForSubmit(fixture, id),
    estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
  await fixture.agent.whenIdle()
  const check = (include: number[], operation = 'fill_missing', previews = items) => fixture.invoke({ method: 'check_video_scope',
    video_previews: previews.filter((_, index) => include.includes(201 + index)),
    actions: { script_id: fixture.board.scriptId, operation, include } })
  expect((await check([203])).value).not.toHaveProperty('actions.checked_ref')
  expect((await check([201], 'generate')).isError).toBe(true)
  const over = await check([201, 202], 'fill_missing', items.map(item => ({ ...item, estimated_cost_cny: '425.01' })))
  expect(JSON.stringify(over.content)).toContain('本批累计预留')
  const checked = await check([201, 202])
  expect(checked.value, JSON.stringify(checked.content)).toHaveProperty('actions.checked_ref')
  const submit = { method: 'submit_video_batch', actions: (checked.value as { actions: unknown }).actions, video_previews: items.slice(0, 2) }
  await fixture.invoke({ ...submit, video_previews: submit.video_previews.map(item => ({ ...item, estimated_cost_cny: '2.01' })) })
  expect(fixture.paidWrites).toHaveLength(0)
  await fixture.invoke(submit)
  await fixture.invoke(submit)
  expect(fixture.paidWrites.toSorted()).toEqual([201, 202])
  expect(ask).not.toHaveBeenCalled()
})

it('keeps one batch allowance when a later operator message requests another inventory card', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '给我出片：按当前卡序，11集前两张，本次合计最多4元。',
    canvasEpisode: { episodeId: 9, episodeCount: 11 } })
  const items: PricedPreview[] = []
  for (const id of [201, 202, 203]) items.push({ ...await freezeForSubmit(fixture, id),
    estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  const check = (include: number[]) => fixture.invoke({ method: 'check_video_scope', video_previews: items,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include, exclude: [201, 202, 203].filter(id => !include.includes(id)) } })
  const first = await check([201, 202])
  expect(first.value, JSON.stringify(first.content)).toHaveProperty('actions.checked_ref')
  const { actions } = first.value as { actions: unknown }
  await fixture.invoke({ method: 'submit_video_batch', actions, video_previews: items.slice(0, 2) })
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '生成第11集P3' }] }))
  await fixture.agent.whenIdle()
  const over = await check([203])
  expect(JSON.stringify(over.content)).toContain('本批累计预留')
  expect(fixture.paidWrites.toSorted()).toEqual([201, 202])
})

it.each([
  ['EP11-P01、EP11-P03', '现在把这两包提交生成视频。', '暂停'],
  ['请给11集P1和P3估个价，不下单。', '价格我看过了，刚提过的那两包直接给我下视频单。', '撤销刚才的选择。'],
  ['先估一下第11集P1与P3的费用。', '报价合适，把刚问的这两包做成视频。', '暂停'],
  ['先预览11集P1和P3，不付费。', '拿刚看完的那两张预览制作视频，成片出来让我过目。', '撤销刚才的选择。'],
  ['先核对11集P1和P3的预览，先不买。', '照预览把刚才那两包送去剧变生成视频。', '取消'],
  ['我负责第11集P1和P3。', '按清单给11集P1和P3下视频单，不改分镜。', '暂停'],
])('joins a free coordinate list to the next video order without granting the intervening pack: %s', async (humanRequest, order, stop) => {
  const fixture = await host({ ...scopeCanvas, humanRequest,
    ...(humanRequest.startsWith('EP') ? {} : { canvasEpisode: { episodeId: 9, episodeCount: 11 } }) })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const cards = await Promise.all([201, 202, 203].map(async id => ({ ...await freezeForSubmit(fixture, id),
    estimated_cost_cny: '2.00', estimate_basis: 'fixture' })))
  const check = async (include: number[]) => (await fixture.invoke({ method: 'check_video_scope', video_previews: cards,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include, exclude: [201, 202, 203].filter(id => !include.includes(id)) },
  })).value
  const selected = [201, 203]
  expect(await check(selected)).not.toHaveProperty('actions.checked_ref')
  const say = async (text: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  await say(order)
  expect(await check([202])).not.toHaveProperty('actions.checked_ref')
  const checked = await check(selected)
  expect(checked).toHaveProperty('actions.checked_ref')
  const { actions } = checked as { actions: unknown }
  const items = cards.filter((_, index) => index !== 1)
  const submit = { method: 'submit_video_batch', actions, video_previews: items }
  expect((await fixture.invoke({ ...submit, video_previews: items.map(card => ({ ...card, estimated_cost_cny: '3.00' })) })).isError).toBe(true)
  expect(fixture.paidWrites).toHaveLength(0)
  expect((await fixture.invoke(submit)).isError).toBe(false)
  await fixture.invoke(submit)
  await say(stop)
  await say(order)
  expect(await check(selected)).not.toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites.toSorted()).toEqual(selected)
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { text: '第11集，合计四张分镜卡，全部生成视频。', titles: scopeCanvas.canvasTitles },
  { text: '第11集和第12集，合计三张卡，全部生成视频。', titles: scopeCanvas.canvasTitles },
  { text: '预览我看过了，先查一下11集出片多少钱，等我确认再做。', titles: scopeCanvas.canvasTitles },
  { text: '照现在的分镜给11集出片是昨天的要求，今天只看预览。', titles: scopeCanvas.canvasTitles },
  { text: '第11集第一张、中间那张和最后一张都生成视频。', titles: { 201: 'EP11-P1', 202: 'EP11-P2' } },
])('structured video actions reject missing inventory or inconsistent counts: $text', async ({ text, titles }) => {
  const fixture = await host({ ...scopeCanvas, humanRequest: text, canvasTitles: titles })
  const item = { ...await freezeForSubmit(fixture, 201), estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
  const checked = await fixture.invoke({ method: 'check_video_scope', ...item,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [201] } })
  expect(checked.value).not.toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toHaveLength(0)
})

it('preserves the order outside a WAV reference but never charges for a card with an unverified requested speaker', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '生成第11集 @C:\\voice\\生成第12集.wav 是小星的声线',
    canvasTitles: { ...scopeCanvas.canvasTitles, 204: 'EP12-P1' },
    canvasPrompts: { 201: '@[Lead](lead) waits.\n小星：“你好。”' } })
  const inspect = async (id: number) => {
    const preview = { ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
    const checked = await fixture.invoke({ method: 'check_video_scope', ...preview })
    return { preview, checked }
  }
  const { preview, checked } = await inspect(201)
  expect(checked.value).toMatchObject({ put_sent: false, items: [
    { status: 'unavailable', scope_status: 'covered' },
  ] })
  expect(checked.value).toHaveProperty('items.0.reason', expect.stringContaining('声线'))
  expect((await fixture.invoke({ method: 'submit_video', ...preview })).isError).toBe(true)
  expect((await inspect(204)).checked.value).toMatchObject({ items: [{ status: 'not_covered' }] })
  expect(fixture.paidWrites).toHaveLength(0)
})

it('rechecks the original previews after status-only interruptions and keeps the amended pack exclusive', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '生成第11集P1' })
  const cards = await Promise.all([201, 202].map(async id => ({ ...await freezeForSubmit(fixture, id),
    estimated_cost_cny: '2.00', estimate_basis: 'fixture' })))
  const check = async (index: number) => (await fixture.invoke({ method: 'check_video_scope', ...cards[index],
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [201 + index] } })).value
  const say = async (text: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const initial = await check(0)
  expect(initial).toHaveProperty('actions.checked_ref')
  await say('不打断你，只问一下，现在生成到哪一步了？')
  expect(await check(0)).toHaveProperty('actions.checked_ref')
  await say('改为本集P2，不做P1')
  expect(await check(1)).toHaveProperty('actions.checked_ref')
  await say('不打断，只问问目前的进度。')
  expect(await check(0)).not.toHaveProperty('actions')
  expect((await fixture.invoke({ method: 'submit_video', ...cards[0], actions: (initial as { actions: unknown }).actions })).isError).toBe(true)
  expect(await check(1)).toHaveProperty('actions.checked_ref')
  await say('进度怎么样了？先暂停')
  await say('不打断，只问一下，现在生成到哪一步了？')
  expect(await check(1)).not.toHaveProperty('actions')
  expect(fixture.paidWrites).toHaveLength(0)
})

it.each([
  { amend: '', status: '不打断你，想知道现在进度怎么样了？', index: 0 },
  { amend: '改成只生成第11集P2，不生成P1。', status: '现在进度怎么样了？', index: 1 },
])('recovers the selected pack from a prepared pair after a status check: $amend', async ({ amend, status, index }) => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '先准备预览，不提交' })
  const previews = await Promise.all([201, 202].map(async id => ({ ...await freezeForSubmit(fixture, id),
    estimated_cost_cny: '2.00', estimate_basis: 'fixture' })))
  const say = async (text: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const check = async (item: number) => (await fixture.invoke({ method: 'check_video_scope', video_previews: previews,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [201 + item], exclude: [202 - item] } })).value
  const submit = (item: number, response: unknown) => fixture.invoke({ method: 'submit_video', ...previews[item],
    actions: (response as { actions: unknown }).actions })
  await say('生成第11集P1')
  const initial = await check(0)
  expect(initial).toHaveProperty('actions.checked_ref')
  if (amend) {
    await say(amend)
    expect((await submit(0, initial)).isError).toBe(true)
  }
  await say(status)
  expect(await check(1 - index)).not.toHaveProperty('actions.checked_ref')
  const current = await check(index)
  expect(current).toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toHaveLength(0)
  expect((await submit(index, current)).isError).toBe(false)
  expect(fixture.paidWrites).toEqual([201 + index])
})

it.each([
  { text: '按已选的模型和原预览，把EP11-P1、EP11-P3提交生成视频；成片我自己审片' },
  { text: '按惯例，给第11集P1用目前选定的模型制作正片。', canvasEpisode: { episodeId: 9, episodeCount: 11 } },
  { text: '老样子，用选好的模型出第11集P1视频。', canvasEpisode: { episodeId: 9, episodeCount: 11 } },
  { text: '老规矩，照之前选定的模型生成第11集P1视频。', canvasEpisode: { episodeId: 9, episodeCount: 11 } },
  { text: '沿用先前选好的模型直接给第11集P1拍视频，上一集不用再拍了。', canvasEpisode: { episodeId: 9, episodeCount: 11 } },
])('structured video actions check the chosen model before binding a clause-only selection: $text', async ({ text, canvasEpisode }) => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '按选好的规格准备预览', sessionVideoSelection: true,
    ...(canvasEpisode ? { canvasEpisode } : {}) })
  const preview = { ...await freezeForSubmit(fixture, 201), estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' },
    content: [{ type: 'text', text }] }))
  await fixture.agent.whenIdle()
  const read = () => fixture.invoke({ method: 'check_video_scope', ...preview,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [201] } })
  const blocked = await read()
  expect(blocked.value, JSON.stringify(blocked.content)).not.toHaveProperty('actions.checked_ref')
  const choice = { key: 'current', revision: 1, modelName: 'test', platformId: 'YU_DIAN', standardId: 11,
    modelId: 'doubao-seedance-2-0-260128', resolution: '720p', genTypes: [3], ratios: ['9:16'], maxDurationSeconds: null }
  fixture.agent.session.append('jubian/video-selection', { selection: choice })
  const response = await read()
  expect(response.value, JSON.stringify(response.content)).toHaveProperty('actions.checked_ref')
  fixture.agent.session.append('jubian/video-selection', { selection: { ...choice, resolution: '480p', revision: 2 } })
  expect((await read()).value).not.toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([])
})

it.each([
  { humanRequest: '先把第11集做成视频，做完告诉我第12集缺什么资产。' },
  { humanRequest: '第12集P1只作参考，按剧本把第11集的分镜卡做成视频。', placements: {
    201: { episodeId: 9, episodeCount: 11, sortOrder: 1 }, 202: { episodeId: 10, episodeCount: 12, sortOrder: 1 },
  } },
])('structured video actions never promote a non-production subject to a paid target: $humanRequest', async (scenario) => {
  const fixture = await host({ ...scopeCanvas, ...scenario,
    canvasTitles: { 201: 'EP11-P1', 202: 'EP12-P1' } })
  const proposal = async (id: number) => {
    const preview = { ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
    const checked = await fixture.invoke({ method: 'check_video_scope', ...preview,
      actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [id] } })
    return { preview, value: checked.value }
  }
  const allowed = await proposal(201)
  expect(allowed.value).toHaveProperty('actions.checked_ref')
  const { actions } = allowed.value as { actions: unknown }
  await fixture.invoke({ method: 'submit_video', ...allowed.preview, actions })
  expect(fixture.paidWrites).toEqual([201])
  const report = await proposal(202)
  expect(report.value).not.toHaveProperty('actions.checked_ref')
  await fixture.invoke({ method: 'submit_video', ...report.preview, actions })
  await fixture.invoke({ method: 'submit_video', ...report.preview })
  expect(fixture.paidWrites).toEqual([201])
})

it.each([
  '第11集先搁置，这次只把第12集和第13集生成视频',
  '把第11集放一边。现在只提交第12集、13集',
  '第11集先放着，给我把第12到第13集发去生成',
])('structured video actions do not reactivate a deferred episode: %s', async (text) => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '看看第11集能做成什么样，等我批准',
    canvasTitles: { 201: 'EP11-P1', 202: 'EP12-P1', 203: 'EP13-P1' } })
  const items: PricedPreview[] = []
  for (const card of [201, 202, 203]) {
    items.push({ ...await freezeForSubmit(fixture, card), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  }
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
  await fixture.agent.whenIdle()
  const check = (include: number[], previews: PricedPreview[]) => fixture.invoke({ method: 'check_video_scope',
    video_previews: previews, actions: { operation: 'generate', script_id: fixture.board.scriptId, include } })
  expect((await check([201], items.slice(0, 1))).value).not.toHaveProperty('actions.checked_ref')
  const selected = items.slice(1)
  const checked = await check([202, 203], selected)
  expect(checked.value, JSON.stringify(checked.content)).toHaveProperty('actions.checked_ref')
  const actions = (checked.value as { actions: unknown }).actions
  await fixture.invoke({ method: 'submit_video_batch', video_previews: selected, actions })
  expect((await check([201], items.slice(0, 1))).value).not.toHaveProperty('actions.checked_ref')
  await fixture.invoke({ method: 'submit_video', ...items[0] })
  expect(fixture.paidWrites.toSorted()).toEqual([202, 203])
})

it.each(['请帮我将第11集视频做个总结', '第11集的视频做好了', '生成第11集视频只是示范', '老板让我生成第11集视频', '第11集视频的制作指南',
  '请生成第11集的摘要', '先给第11集做视频海报', '把第11集P1和P2提交给导演审片', '第11集是他要做成视频的', '第11集P1视频拿去提交报销',
  '帮我写个通知：明天把第11集生成视频。', '把临时排期改成今天生成第11集。', '第11集直接出片，别再提交。', '报价确认后才能生成第11集。',
  '申请给第11集P1生成视频', '第11集P1只可提交报批，批下来方能发单', '把第11集P1提交审批，获批才能下单',
  '我批准你去申请生成第11集，走完流程才能执行', '第11集P1和P2不要生成', '申请提交第11集',
  '第11集P1 已经批准了吗', '批复下达后给第11集P1下单', '第11集P1并不是让你提交生成',
  '等财务核准预算以后才能做第11集P1的视频', '本来想生成第11集P1', '我写的示例是生成第11集',
  '第11集P1我在网页上自己点生成', '先不要发，生成第11集P1会怎样', '只有通过内审才生成第11集',
  '待导演签字后再生成第11集', '第11集P1生成视频，先不执行', '生成第11集P1的提示词',
  '把第11集P1的视频发给我看看。', '第11集P1的视频任务派给他，交给他来做。', '第11集视频生成任务发给客户。',
  '我选定第11集P1，应等我看完预览再下发视频任务。', '让第11集P1生成视频，没拿到我的批准以前不能提交。',
  '11集视频生成任务派发前先给我过目。',
  '先报给我，把11集P01制作成片。', '把11集P01制作成片，先报给我。',
  '11集P1的生成任务先发给我确认。', '照预览提交11集P1这个建议先不用做。',
  '把第11集P1的预览提交。', '拿11集P1的清单制作。', '先发我看，再做11集P1的视频。',
  '11集的生成任务要先给我逐个过目。', '第11集的视频生成任务我得逐张审了再下发。', '请把第11集制作好的视频发给我。',
  '11集P01先问清楚了再制作。', '11集P01看完之后我会发话，你再做。', '11集P01只要做完的成片。',
  '拿刚选的那两张先给我过目再决定要不要做。', '生成第11集P01，别跳过确认。', '我刚圈的十一集提交生成视频。',
  '视频任务11集P1只要发给我看看。', '11集P1的预览，我没看过，不要生成。',
  '我觉得第11集P1适合做成视频。', '第11集P1下周再做。', '为什么第11集P1要生成视频？',
  '第11集P1的价格合适再提交视频任务。',
  '付款前要征得我同意，提交第11集。', '付款需经我点头，生成第11集。',
  '帮我查一下第11集P1和P3报价，不提交。', '先把第11集P1的预览给我看看。', '第11集第一张（P01）下发视频任务。',
  '按上次定的计划继续完成，老单复用，使用HappyWan 480p，整批不超过850元。',
  '照上次的计划继续完成第11至14集，审核通过后再提交。',
  '第11集给我交个视频生成报告。',
  '第11至13集都出视频，11和12是两端。',
  '算一下生成第11集P1的费用', '假如这次生成第11集P1', '只做第11集P1的预览'])(
  'structured video actions suppress proposals for non-orders: %s', async (humanRequest) => {
    const fixture = await host({ ...scopeCanvas, humanRequest })
    const ask = vi.fn()
    fixture.ctx.provide('userQuestions', { ask })
    const item = { ...await freezeForSubmit(fixture, 201), estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
    const plan = { operation: 'generate', script_id: fixture.board.scriptId, include: [201] }
    const checked = await fixture.invoke({ method: 'check_video_scope', ...item, actions: plan })
    expect(checked.value).not.toHaveProperty('actions.checked_ref')
    if (humanRequest.startsWith('假如')) {
      expect(checked.value).toMatchObject({ evidence: { missing: ['immediate_action'],
        clauses: [{ roles: ['object', 'action', 'condition'] }] } })
      const source = (checked.value as { evidence: { source: string } }).evidence.source
      const forged = await fixture.invoke({ method: 'check_video_scope', ...item, actions: { ...plan, evidence_refs: [source + '#1:1'] } })
      expect(forged.isError).toBe(true)
    }
    expect(checked.value).not.toMatchObject({ items: [{ status: 'needs_confirmation' }] })
    await fixture.invoke({ method: 'submit_video_batch', video_previews: [item] })
    expect(fixture.paidWrites).toEqual([])
    expect(ask).not.toHaveBeenCalled()
  })

it.each([true, false])('structured video actions retain scoped production settings across the full request; missing %s', async (fill) => {
  const fixture = await host({ recorded: false, numberedBoards: true, loopback: true, requireVideoIntent: true, referenceModel: true,
    humanRequest: '免费核查项目，不提交', videoBatchMaxItems: 5 })
  const { scriptId } = fixture.board
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const ids = [117, 118, 132, 150, 151]
  const previews = new Map<number, PricedPreview>()
  for (const id of ids) previews.set(id, { ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  const oldKey = randomUUID()
  await fixture.ledger.begin({ method: 'storyboard_native_submit', scriptId, idempotencyKey: oldKey, videoStoryboardId: 104,
    requestSha256: bodyHash({ oldKey }), quotedAmount: '3.00', quoteUnit: 'CNY' })
  await fixture.ledger.settle(oldKey, { outcome: 'accepted', httpStatus: 200, applicationCode: 200, responseSha256: null })
  const order = '剧变项目' + String(scriptId) + '，按剧本无人值守制作第18至50集，用 HappyWan 480p，全都转高清，最后由我人工终审。'
    + (fill ? '只补没生成的，' : '') + '整批总预算上限4元。'
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: order }] }))
  await fixture.agent.whenIdle()
  const selected = (include: number[]) => include.map(card => previews.get(card))
  const inspect = (include: number[], operation = fill ? 'fill_missing' : 'generate') => fixture.invoke({ method: 'check_video_scope',
    actions: { script_id: scriptId, include, operation }, video_previews: selected(include) })
  if (fill) expect((await inspect([118], 'generate')).isError).toBe(true)
  for (const wrong of [[117], [151]]) {
    expect((await inspect(wrong)).value).toMatchObject({ items: [{ status: 'not_covered' }] })
  }
  const assertExceeded = (response: Awaited<ReturnType<typeof inspect>>) => {
    expect(response.isError).toBe(true)
    expect(JSON.stringify(response.content)).toContain('本批累计')
  }
  assertExceeded(await inspect([118, 132, 150]))
  const first = await inspect([118, 132])
  expect(first.value, JSON.stringify(first.content)).toHaveProperty('actions.checked_ref')
  const second = await inspect([150])
  expect(second.value).toHaveProperty('actions.checked_ref')
  const submit = (response: typeof first, include: number[]) => fixture.invoke({ method: 'submit_video_batch',
    actions: (response.value as { actions: unknown }).actions, video_previews: selected(include) })
  const result = await submit(first, [118, 132])
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  await submit(second, [150])
  assertExceeded(await inspect([150]))
  if (!fill) expect((await inspect([118, 132])).isError).toBe(false)
  expect(fixture.paidWrites.toSorted()).toEqual([118, 132])
  expect(ask).not.toHaveBeenCalled()
})

it.each(['剧变项目7777，给我把第11集生成视频', '按剧本提交第11集，使用HappyWan 480p',
  '请把第11集做成视频，全部转高清，审核后才可下单', '第11集P1先只做预览，确认后再生成',
  '按剧本把第11集做成草稿，先不交付费生成', '剧变项目2708，只问生成第11集的视频多少钱'])(
  'structured video actions reject unsupported project, model or production condition: %s', async (text) => {
    const fixture = await episodeFixture(text)
    const result = await fixture.invoke({ method: 'check_video_scope', video_previews: fixture.items,
      actions: { script_id: fixture.board.scriptId, include: [201, 202, 203], operation: 'generate' } })
    expect(result.value).not.toHaveProperty('actions.checked_ref')
    expect(fixture.writes()).toHaveLength(0)
  })

it.each(['unmatched provider episode', 'ambiguous workspace'])('withholds board receipts on %s', async (reason) => {
  const ambiguous = reason === 'ambiguous workspace'
  const fixture = await host({ ...scopeCanvas, nestedProject: ambiguous, parentSession: ambiguous,
    humanRequest: '先查卡，不提交。', ...(ambiguous ? { canvasEpisode: { episodeId: 711, episodeCount: 11 } } : {}) })
  if (ambiguous) {
    await mkdir(join(fixture.root, 'other'))
    await writeFile(join(fixture.root, 'other', 'project_config.json'), JSON.stringify({ jubian_script_id: 7000 }))
  }
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const text = '我负责第11集，第12集交给其他组，我这份生成视频，项目2708。'
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
  await fixture.agent.whenIdle()
  const prepared = await fixture.invoke({ method: 'prepare_video', storyboard_id: 201, project_dir: fixture.project })
  expect(prepared.isError).toBe(false)
  const plan = prepared.value as typeof fixture.plan
  const read = await fixture.invoke({ method: 'check_video_scope', preview_path: plan.preview_path,
    idempotency_key: plan.idempotencyKey, estimated_cost_cny: '2.00', estimate_basis: 'fixture',
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [201] } })
  expect(read.value, JSON.stringify(read.content)).toMatchObject({ put_sent: false, items: [{ status: 'not_covered' }] })
  if (ambiguous) expect(JSON.stringify(read.value)).toContain('项目目录')
  expect(read.value).not.toHaveProperty('actions')
  expect(fixture.paidWrites).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

it('withholds the checked reference for the entire proposal when a card still needs project selection', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '先查卡，不提交。', canvasEpisode: { episodeId: 711, episodeCount: 11 } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const items: PricedPreview[] = []
  for (const id of [201, 202]) items.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [
    { type: 'text', text: '我负责第11集，第12集交给其他组，我这份生成视频。' },
  ] }))
  await fixture.agent.whenIdle()
  const verify = scopeEvidence.assertPaidVideoIntent
  const check = vi.spyOn(scopeEvidence, 'assertPaidVideoIntent').mockImplementation(async (...args) => {
    if (args[3].storyboardId === 202) throw new scopeEvidence.ProjectSelectionRequired('INVALID_ARGUMENT', '需要核对项目归属')
    return verify(...args)
  })
  try {
    const reply = await fixture.invoke({ method: 'check_video_scope', video_previews: items,
      actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [201, 202] } })
    expect(reply.value, JSON.stringify(reply.content)).toMatchObject({
      put_sent: false, items: [{ status: 'covered' }, { status: 'needs_confirmation', reason: '需要核对项目归属' }],
    })
    expect(reply.value).not.toHaveProperty('actions')
    expect(reply.value).not.toHaveProperty('selection')
    expect(fixture.paidWrites).toEqual([])
    expect(ask).not.toHaveBeenCalled()
  } finally {
    check.mockRestore()
  }
})

it('expires a checked preview and rejects a different live card without spending', async () => {
  const canvasPrompts = { 201: '@[Lead](lead) walks into a garden.' }
  const responses: ConstructorParameters<typeof MockAdapter>[0] = [textResponse('先核对分镜。')]
  const fixture = await host({ ...scopeCanvas, humanRequest: '只核对分镜，不付费。', canvasPrompts,
    responses, canvasEpisode: { episodeId: 711, episodeCount: 11 } })
  await fixture.ctx.plugin(Present, { maxFiles: 4 })
  const prepared = queuePreviewReview(fixture, responses, 201)
  const tell = async (text: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  await tell('先帮我准备第十一集P1的预览，暂不提交。')
  const preview = { ...prepared(), estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
  responses.push(textResponse('核对原预览。'))
  await tell('按这张预览提交生成。')
  const check = () => fixture.invoke({ method: 'check_video_scope', ...preview,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [201] } })
  const first = await check()
  expect(first.value).toHaveProperty('actions.checked_ref')
  const submit = { method: 'submit_video', ...preview, actions: (first.value as { actions: unknown }).actions }
  const future = Date.now() + 16 * 60_000
  const time = vi.spyOn(Date, 'now').mockReturnValue(future)
  try {
    const expired = await fixture.invoke(submit)
    expect(expired.isError).toBe(true)
    expect(JSON.stringify(expired.content)).toContain('清单核对已失效')
    expect((await check()).value).toHaveProperty('actions.checked_ref')
    canvasPrompts[201] = '@[Lead](lead) closes the door.'
    expect((await check()).value).not.toHaveProperty('actions.checked_ref')
    expect((await fixture.invoke(submit)).isError).toBe(true)
  } finally {
    time.mockRestore()
  }
  expect(fixture.paidWrites).toEqual([])
})

it('structured video actions bind an operator selection to the actual subset, quotes, and original keys', async () => {
  const fixture = await episodeFixture('第11集，麻烦把第一包和第三包送去生成视频，第二包先不做')
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const proposal = { operation: 'generate', script_id: fixture.board.scriptId, include: [201, 203], exclude: [202], max_cents: 400 }
  const check = await fixture.invoke({ method: 'check_video_scope', actions: proposal, video_previews: fixture.items })
  const reference: unknown = expect.any(String)
  expect(check.value).toMatchObject({ put_sent: false, actions: { ...proposal, checked_ref: reference },
    items: [201, 203].map(storyboard_id => ({ status: 'covered', storyboard_id })) })
  const actions = (check.value as { actions: typeof proposal & { checked_ref: string } }).actions
  const selected = fixture.items.filter((_, index) => index !== 1)
  const submit = { method: 'submit_video_batch', actions, video_previews: selected }
  for (const changed of [
    { actions: proposal }, { actions: { ...actions, max_cents: 401 } }, { video_previews: fixture.items },
    { video_previews: selected.map(item => ({ ...item, estimated_cost_cny: '1.00' })) },
    { video_previews: selected.map(item => ({ ...item, estimate_basis: 'changed' })) },
    { actions: { ...actions, include: [201, 202], exclude: [203] }, video_previews: fixture.items.slice(0, 2) },
  ]) expect((await fixture.invoke({ ...submit, ...changed })).isError).toBe(true)
  expect(fixture.writes()).toHaveLength(0)
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '现在进度怎么样了？' }] }))
  await fixture.agent.whenIdle()
  const result = await fixture.invoke(submit)
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  await fixture.invoke(submit)
  expect(fixture.writes()).toHaveLength(2)
  expect(ask).not.toHaveBeenCalled()
})

it.each(['先做第11集预览，暂时不付费', '第11集做完多少钱？', '暂停', '别人说“生成第11集”', '生成第12集',
  '只生成第11集P3', '生成第11集，排除P1', '等我点头再生成第11集'])(
  'structured video actions never manufacture authority for %s', async (text) => {
    const fixture = await episodeFixture(text)
    const proposal = { operation: 'generate', script_id: fixture.board.scriptId, include: [201] }
    const input = { video_previews: fixture.items.slice(0, 1) }
    const check = await fixture.invoke({ ...input, method: 'check_video_scope', actions: proposal })
    expect(check.value).not.toHaveProperty('actions.checked_ref')
    await fixture.invoke({ ...input, method: 'submit_video_batch', actions: { ...proposal, checked_ref: '0'.repeat(64) } })
    expect(fixture.writes()).toHaveLength(0)
    expect(await fixture.ledger.records()).toHaveLength(0)
  })

it.each([false, true])('structured video actions map a physical shot by verified structure, not pack label; duplicate=%s', async (duplicate) => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '生成第11集第2镜',
    canvasEpisode: { episodeId: 711, episodeCount: 11 }, canvasPrompts: {
      201: '第2镜：@[Lead](lead) enters the courtyard.',
      202: '第8镜：@[Lead](lead) turns around.',
      203: duplicate ? '第2镜：@[Lead](lead) sits down.' : '第7镜：@[Lead](lead) walks out.',
    } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const inspect = async (card: number) => {
    const input = { ...await freezeForSubmit(fixture, card), estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
    const check = await fixture.invoke({ method: 'check_video_scope', ...input,
      actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [card] } })
    return { input, check }
  }
  expect((await inspect(202)).check.value).not.toHaveProperty('actions.checked_ref')
  const { input, check } = await inspect(201)
  if (duplicate) expect(check.value).not.toHaveProperty('actions.checked_ref')
  else {
    expect(check.value).toMatchObject({ items: [{ storyboard_id: 201, status: 'covered' }] })
    expect(check.value).toHaveProperty('actions.checked_ref', expect.any(String))
    const result = await fixture.invoke({ method: 'submit_video_batch', video_previews: [input],
      actions: (check.value as { actions: unknown }).actions })
    expect(result.isError, JSON.stringify(result.content)).toBe(false)
  }
  expect(fixture.paidWrites).toEqual(duplicate ? [] : [201])
  expect(ask).not.toHaveBeenCalled()
})

it('structured video actions distinguish an explicit physical shot from a similarly numbered package', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '请给第11集的镜头2拍成视频',
    canvasEpisode: { episodeId: 711, episodeCount: 11 }, canvasPrompts: {
      201: '第2镜：@[Lead](lead) enters.', 202: '镜头8：@[Lead](lead) leaves.', 203: '镜头7：@[Lead](lead) walks.',
    } })
  const item = { ...await freezeForSubmit(fixture, 201), estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
  const action = { operation: 'generate', script_id: fixture.board.scriptId, include: [201] }
  const read = await fixture.invoke({ method: 'check_video_scope', actions: action, ...item })
  expect(read.value, JSON.stringify(read.content)).toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([])
})

it.each(['按刚才准备好的分镜卡，直接生成视频', '请直接提交生成视频', '按现有预览直接提交生成视频', '按我已看过的预览，直接提交生成视频'])(
  'structured video actions use original per-card receipts for references and never add a later preview: %s', async (text) => {
    const fixture = await host({ ...scopeCanvas, humanRequest: '生成第9集' })
    const follow = async (text: string) => {
      fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
      await fixture.agent.whenIdle()
    }
    await follow('先准备第十一集P1和P2的分镜卡预览，不要提交')
    const prepare = async (card: number) => ({ ...await freezeForSubmit(fixture, card), estimated_cost_cny: '2.00',
      estimate_basis: 'fixture price' })
    const early = await prepare(201)
    const unselected = await prepare(203)
    const diagnostic = await fixture.invoke({ method: 'check_video_scope', ...early })
    expect(diagnostic.value).toMatchObject({ evidence: { missing: ['preparation_only'] }, put_sent: false })
    expect(diagnostic.value).not.toHaveProperty('actions')
    const blocked = await fixture.invoke({ method: 'submit_video', ...early })
    expect(blocked.isError).toBe(true)
    await follow('不打断你，只问一下现在做到哪一步了？')
    await follow(text)
    const later = await prepare(202)
    const read = (card: number, item: typeof early) => fixture.invoke({ method: 'check_video_scope', ...item,
      actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [card] } })
    const denied = await read(202, later)
    expect(denied.value).not.toHaveProperty('actions.checked_ref')
    expect(denied.value).toMatchObject({ items: [{ prior_receipt: false }] })
    expect((await read(203, unselected)).value).not.toHaveProperty('actions.checked_ref')
    const checked = await read(201, early)
    expect(checked.value, JSON.stringify(checked.content)).toHaveProperty('actions.checked_ref')
    expect(checked.value).toMatchObject({ actions: { target_refs: [1], evidence_refs: [expect.stringMatching(/#[12]:prior$/u)] },
      items: [{ prior_receipt: true }], evidence: { missing: [] } })
    const issued = (checked.value as { actions: Record<string, unknown> }).actions
    expect((await fixture.invoke({ method: 'submit_video', ...early, actions: { ...issued, target_refs: [2] } })).isError).toBe(true)
    expect((await fixture.invoke({ method: 'submit_video', ...early, actions: { ...issued, evidence_refs: ['old#1:1'] } })).isError).toBe(true)
    expect(fixture.paidWrites).toEqual([])
    await fixture.invoke({ method: 'submit_video', ...early, actions: (checked.value as { actions: unknown }).actions })
    expect(fixture.paidWrites).toEqual([201])
  })

it('structured video actions retain the real inventory position rather than the proposed pack number', async () => {
  const fixture = await episodeFixture('第十一集麻烦把中间那张卡生成视频')
  const read = async (slot: number) => fixture.invoke({ method: 'check_video_scope', video_previews: [fixture.items[slot]],
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [201 + slot] } })
  expect((await read(1)).value).not.toHaveProperty('actions.checked_ref')
  const checked = await read(0)
  expect(checked.value).toHaveProperty('actions.checked_ref')
  const result = await fixture.invoke({ method: 'submit_video', ...fixture.items[0], actions: (checked.value as { actions: unknown }).actions })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(fixture.writes()).toHaveLength(1)
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '请拍成视频，第11集只做最后1张卡' }] }))
  await fixture.agent.whenIdle()
  expect((await read(2)).value).toHaveProperty('actions.checked_ref')
})

it('structured video actions recheck the task on resume and never revive a stale proposal', async () => {
  const fixture = await episodeFixture('生成第11集P2')
  const input = fixture.items[1]
  const checked = await fixture.invoke({ method: 'check_video_scope', ...input,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [202] } })
  expect(checked.value).toHaveProperty('actions.checked_ref')
  const submit = { method: 'submit_video', ...input, actions: (checked.value as { actions: unknown }).actions }
  for (const text of ['换成P3', '暂停', '继续', '生成第11集P2']) {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
    expect((await fixture.invoke(submit)).isError).toBe(true)
    expect(fixture.writes()).toHaveLength(0)
  }
})

it('structured video actions skip locally unknown orders and price only the missing subset', async () => {
  const fixture = await episodeFixture('第11集只补齐还没生成的分包')
  expect((await fixture.check()).value).toMatchObject({ put_sent: false, status: 'needs_inventory' })
  const key = randomUUID()
  await fixture.ledger.begin({ method: 'storyboard_native_submit', scriptId: fixture.board.scriptId,
    idempotencyKey: key, requestSha256: bodyHash({ key }), videoStoryboardId: 202, videoEpisodeId: 711,
    quotedAmount: '2.00', quoteUnit: 'CNY' })
  await fixture.ledger.settle(key, { outcome: 'unknown', httpStatus: null, applicationCode: null, responseSha256: null })
  const actions = { operation: 'fill_missing', script_id: fixture.board.scriptId, include: [201, 202, 203], max_cents: 400 }
  const checked = await fixture.invoke({ method: 'check_video_scope', video_previews: fixture.items, actions })
  expect(checked.value, JSON.stringify(checked.content)).toMatchObject({ actions: { include: [201, 203], exclude: [202] } })
  expect(fixture.writes()).toHaveLength(0)
  const submit = { method: 'submit_video_batch', video_previews: fixture.items.filter((_, index) => index !== 1),
    actions: (checked.value as { actions: unknown }).actions }
  const result = await fixture.invoke(submit)
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(fixture.writes()).toHaveLength(2)
  const repeated = await fixture.invoke({ method: 'check_video_scope', video_previews: fixture.items, actions })
  expect(repeated.value).toMatchObject({ put_sent: false, status: 'reconcile_required' })
  expect(fixture.writes()).toHaveLength(2)
})

it('structured video actions revalidate both the receipt and the operator while reading inventory', async () => {
  const fixture = await episodeFixture('麻烦把第十一集第一张拍成视频')
  const check = () => fixture.invoke({ method: 'check_video_scope', ...fixture.items[1],
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [202] } })
  const receipt = vi.spyOn(scopeEvidence, 'hasCurrentPreview').mockResolvedValueOnce(false)
  try {
    expect(JSON.stringify((await check()).value)).toContain('原生预览回执')
  } finally { receipt.mockRestore() }
  const payment = nativeVideo.paymentTarget
  const changed = vi.spyOn(nativeVideo, 'paymentTarget').mockImplementationOnce((...args) => ({ ...payment(...args), key: 'stale' }))
  try {
    expect(JSON.stringify((await check()).value)).toContain('不属于已核实操作')
  } finally { changed.mockRestore() }
  const read = nativeVideo.readVideoBatchPreviews
  const stop = vi.spyOn(nativeVideo, 'readVideoBatchPreviews').mockImplementationOnce(async (...args) => {
    const batch = await read(...args)
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '暂停' }] }))
    await fixture.agent.whenIdle()
    return batch
  })
  try {
    expect(JSON.stringify((await check()).content)).toContain('指令已更新')
  } finally { stop.mockRestore() }
  expect(fixture.writes()).toHaveLength(0)
})

it('structured video actions cannot invent a middle card or expand a single selection with a recalculated reference', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '请给我生成第11集中间那张卡',
    canvasTitles: { 201: 'EP11-P1', 202: 'EP11-P2' } })
  const items: PricedPreview[] = []
  for (const id of [201, 202]) items.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '1.00', estimate_basis: 'fixture' })
  const request = { operation: 'generate', script_id: fixture.board.scriptId, include: [201, 202] }
  const checked = await fixture.invoke({ method: 'check_video_scope', video_previews: items, actions: request })
  expect(checked.value).not.toHaveProperty('actions.checked_ref')
  expect(JSON.stringify(checked.value)).toContain('两个居中')
  const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '生成第11集P1' }] })
  fixture.agent.followup(message)
  await fixture.agent.whenIdle()
  const batch = await nativeVideo.readVideoBatchPreviews(items, 2)
  const plan = await checkedVideoActions(request, batch, [fixture.agent.id, message.id], false, async () => new Set())
  const result = await fixture.invoke({ method: 'submit_video_batch', video_previews: items, actions: plan.actions })
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result.content)).toContain('实际选择小于')
  expect(fixture.paidWrites).toEqual([])
})

it('structured video actions reconcile provider and ledger history and fail closed for unassigned orders', async () => {
  const fixture = await episodeFixture('第11集只补没生成的包')
  const scriptId = fixture.board.scriptId
  const actions = { operation: 'fill_missing', script_id: scriptId, include: [201, 202, 203] }
  const check = () => fixture.invoke({ method: 'check_video_scope', video_previews: fixture.items, actions })
  fixture.historicalTasks.push({ id: 47, scriptId, storyboardId: 201, taskStatus: 'succeeded', episodeId: 711, taskType: 1 })
  await fixture.ledger.begin({ method: 'storyboard_generate', scriptId, idempotencyKey: randomUUID(),
    requestSha256: bodyHash({ scriptId }), quotedAmount: '1.00', quoteUnit: 'CNY' })
  const read = await check()
  expect(read.value, JSON.stringify(read.content)).toMatchObject({ actions: { include: [202, 203], exclude: [201] } })
  await fixture.record(711, '1.00', 'unknown')
  expect(JSON.stringify((await check()).content)).toContain('原单')
  expect(fixture.writes()).toHaveLength(0)
})

it('accepts only a verifiable matching video aspect ratio on the original action', async () => {
  const fixture = await episodeFixture('生成第11集P1横屏视频')
  const cards = await nativeVideo.readVideoBatchPreviews(fixture.items.slice(0, 1), 1)
  const request = { operation: 'generate', script_id: fixture.board.scriptId, include: [201] }
  const check = (modelConfig: string | undefined) => checkedVideoActions(request, cards.map(card => ({
    ...card, preview: { ...card.preview, payload: { ...card.preview.payload, modelConfig } },
  })), ['caller', 'turn'], false, async () => new Set(), {
    source: 'turn', missing: false, orientation: 'landscape',
    slices: [{ episode: 11, unit: 'pack', include: [1], exclude: [] }],
  })
  for (const config of [undefined, '{', '{}', '{"ratio":"1:1"}', '{"ratio":"9:16"}']) {
    await expect(check(config)).rejects.toThrow('画幅')
  }
  await expect(check('{"ratio":"16:9"}')).resolves.toMatchObject({ actions: { include: [201], target_refs: [1] } })
  expect(fixture.writes()).toHaveLength(0)
})

it('structured video actions refuse changed proposal shape, insufficient quotes and a damaged private allowance', async () => {
  const fixture = await episodeFixture('生成第11集P1')
  const items = fixture.items.slice(0, 1)
  const cards = await nativeVideo.readVideoBatchPreviews(items, 1)
  const request = { operation: 'generate', script_id: fixture.board.scriptId, include: [201] }
  const read = (input: unknown, entries = cards) => checkedVideoActions(input, entries, ['caller', 'turn'], false, async () => new Set())
  await expect(read({ ...request, approval: true })).rejects.toThrow('提案')
  await expect(read({ ...request, max_cents: 99 })).rejects.toThrow('超出')
  const unquoted = cards.map(card => ({ ...card, estimated_cost_cny: undefined, estimate_basis: undefined }))
  await expect(read(request, unquoted)).rejects.toThrow('逐卡')
  const checked = await read(request)
  const scope = { file: join(fixture.root, 'test-charges'), limit: 200 }
  const budget = (amount: string) => checkActionBudget(fixture.ledger, scope, checked,
    { status: 'authorized', reason: '', settledCents: 0, reservedCents: 0, chargedAmount: amount, chargedUnit: 'CNY' })
  await expect(budget('2.00')).rejects.toThrow('不完整')
  await writeFile(scope.file, '[]')
  await expect(budget('1.00')).rejects.toThrow('本批')
  await expect(checkActionBudget(fixture.ledger, scope, { ...checked, selected: unquoted })).rejects.toThrow('本批')
  await budget('2.00')
  await budget('2.00')
  const [item] = items
  if (!item) throw new Error('Missing prepared preview')
  await fixture.ledger.begin({ method: 'storyboard_native_submit', scriptId: 700, idempotencyKey: item.idempotency_key,
    requestSha256: bodyHash({ card: 201 }), quotedAmount: '2.00', quoteUnit: 'CNY' })
  await expect(budget('2.00')).rejects.toThrow('本批')
  const mixed = await fixture.invoke({ method: 'check_video_scope', actions: request, ...item, video_previews: items })
  expect(mixed.isError).toBe(true)
  expect(fixture.writes()).toHaveLength(0)
})

it('accepts the full current episode at its own ceiling without spending the other episode twice', async () => {
  const fixture = await episodeFixture('生成第11集，本集最多6元')
  await fixture.record(710, '4.00', 'accepted')
  const checked = await fixture.check()
  expect(checked.value).toMatchObject({ put_sent: false,
    items: fixture.items.map(() => ({ status: 'covered', requested_episode_video_ceiling_cny: '6.00' })) })
  expect(fixture.writes()).toHaveLength(0)
  const result = await fixture.send()
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(fixture.writes()).toHaveLength(3)
  const rows = await new JubianLedger({ root: fixture.ledger.root }).records()
  expect(rows.filter(row => row.video_episode_id === 711 && row.outcome === 'accepted')).toHaveLength(3)
  await fixture.send()
  expect(fixture.writes()).toHaveLength(3)
  expect(await readFile(fixture.path, 'utf8')).toBe(fixture.authorization)
})

it.each([
  { episode: 711, outcome: 'accepted', project: '500' },
  { episode: 711, outcome: 'unknown', project: '500' },
  { episode: undefined, outcome: 'unknown', project: '500' },
  { episode: 710, outcome: 'accepted', project: '6' },
  { episode: 710, outcome: 'unknown', project: '500', limit: 599 },
] as const)('preserves prior reservations and stricter ceilings for this episode: %j', async (prior) => {
  const fixture = await episodeFixture('生成第11集，这集最多6元', prior.project, 'limit' in prior ? prior.limit : undefined)
  await fixture.record(prior.episode, '0.01', prior.outcome)
  expect((await fixture.check()).value).toMatchObject({ put_sent: false, items: fixture.items.map(() => ({ status: 'unavailable' })) })
  expect((await fixture.send()).isError).toBe(true)
  expect(fixture.writes()).toHaveLength(0)
  expect(await fixture.ledger.records()).toHaveLength(1)
})

it('checks every card for a whole current episode and rechecks a concurrent hold inside the writer lock', async () => {
  const fixture = await episodeFixture('生成第11集，这集最多6元')
  const partial = fixture.items.slice(0, 2)
  expect((await fixture.check(partial)).value).toMatchObject({ items: partial.map(() => ({ status: 'unavailable' })) })
  expect((await fixture.send(partial)).isError).toBe(true)
  expect((await fixture.invoke({ method: 'submit_video', ...fixture.items[0] })).isError).toBe(true)
  expect(await fixture.ledger.records()).toHaveLength(0)
  expect((await fixture.check()).value).toMatchObject({ items: fixture.items.map(() => ({ status: 'covered' })) })
  await fixture.record(711, '0.01', 'unknown')
  const refused = await fixture.send()
  expect(refused.isError).toBe(true)
  expect(JSON.stringify(refused.content)).toContain('本集已占账')
  expect(fixture.writes()).toHaveLength(0)
  expect(await fixture.ledger.records()).toHaveLength(1)
})

it('carries accepted and unknown spend across a switch within one provider episode', async () => {
  const fixture = await episodeFixture('生成第11集P2，本集最多6元')
  await fixture.record(710, '4.00', 'unknown')
  await fixture.record(711, '2.00', 'accepted')
  await fixture.record(711, '2.00', 'unknown')
  expect((await fixture.check()).value).toMatchObject({ items: [
    { status: 'not_covered' }, { status: 'covered' }, { status: 'not_covered' },
  ] })
  const sent = await fixture.invoke({ method: 'submit_video', ...fixture.items[1] })
  expect(sent.isError, JSON.stringify(sent.content)).toBe(false)
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '改成P3' }] }))
  await fixture.agent.whenIdle()
  expect((await fixture.check()).value).toMatchObject({ items: [
    { status: 'not_covered' }, { status: 'not_covered' }, { status: 'unavailable' },
  ] })
  expect((await fixture.invoke({ method: 'submit_video', ...fixture.items[2] })).isError).toBe(true)
  expect(fixture.writes()).toHaveLength(1)
  expect(await fixture.ledger.records()).toHaveLength(4)
})

it.each(['生成第11集，最多6元', '生成第11集，本批最多6元'])('never resets a cumulative or unprovable batch limit: %s', async (text) => {
  const fixture = await episodeFixture(text)
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  await fixture.record(710, '4.00', 'accepted')
  expect((await fixture.check()).value).toMatchObject({ items: fixture.items.map(() => ({
    status: text.includes('本批') ? 'not_covered' : 'unavailable',
  })) })
  expect((await fixture.send()).isError).toBe(true)
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.writes()).toHaveLength(0)
  expect(await fixture.ledger.records()).toHaveLength(1)
})

it('never attributes a shared canvas to an episode just from pack titles', async () => {
  const fixture = await host({ ...scopeCanvas, loopback: false, generationWatch: false, humanRequest: '生成第11集，这集最多6元' })
  const items = await Promise.all([201, 202, 203].map(id => freezeForSubmit(fixture, id)))
  const checked = await fixture.invoke({ method: 'check_video_scope', video_previews: items })
  expect(checked.value).toMatchObject({ items: items.map(() => ({ status: 'not_covered' })) })
  expect((await fixture.invoke({ method: 'submit_video_batch', video_previews: items })).isError).toBe(true)
  expect(fixture.requests.some(call => call.method === 'PUT')).toBe(false)
  expect(await fixture.ledger.records()).toEqual([])
})

it('does not convert a narrowed current-episode ceiling into an implicit paid shot proposal', async () => {
  const fixture = await host({ ...scopeCanvas, loopback: false, generationWatch: false, humanRequest: '先准备，不生成',
    canvasEpisode: { episodeId: 711, episodeCount: 11 },
    canvasPrompt: '镜头1：@[Lead](lead) enters.\n镜头2：@[Lead](lead) stops.' })
  const item = await freezeForSubmit(fixture, 202)
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const request = async (text: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
    return (await fixture.invoke({ method: 'check_video_scope', ...item })).value
  }
  expect(await request('生成第11集第2镜')).toMatchObject({ items: [{ status: 'needs_confirmation' }] })
  expect(await request('生成第11集P2，本集最多6元')).toMatchObject({ items: [{ status: 'covered' }] })
  expect(await request('生成第11集第2镜')).toMatchObject({ items: [{ status: 'not_covered' }] })
  expect((await fixture.invoke({ method: 'submit_video', ...item })).isError).toBe(true)
  expect(ask).not.toHaveBeenCalled()
  expect(await fixture.ledger.records()).toEqual([])
})

it('refuses a batch over a spoken ceiling and rechecks the same exposure inside a split submission', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '生成第11集，最多3块' })
  const items = await Promise.all([201, 202, 203].map(async id => ({ ...await freezeForSubmit(fixture, id),
    estimated_cost_cny: '2.00', estimate_basis: 'fixture price' })))
  const result = await fixture.invoke({ method: 'check_video_scope', video_previews: items })
  expect(result.value).toMatchObject({ items: [{ status: 'unavailable' }, { status: 'unavailable' }, { status: 'unavailable' }],
    put_sent: false })
  await fixture.invoke({ method: 'submit_video_batch', video_previews: items })
  expect(fixture.paidWrites).toEqual([])
  for (const item of items) await fixture.invoke({ method: 'submit_video', ...item })
  expect(fixture.paidWrites).toEqual([])
})

it('explains missing price evidence without requesting new keys or splitting a capped batch', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '生成第11集，最多3块' })
  await writeFile(join(fixture.ledger.root, 'authorization.json'), JSON.stringify({ version: 1,
    projects: { [fixture.board.scriptId]: { limit: '10', unit: 'CNY', estimates: {} } } }))
  const items = await Promise.all([201, 202, 203].map(id => freezeForSubmit(fixture, id)))
  const missing = await fixture.invoke({ method: 'check_video_scope', video_previews: items })
  expect(missing.value).toMatchObject({ put_sent: false, required_fields: ['estimated_cost_cny', 'estimate_basis'] })
  expect(JSON.stringify(missing.value)).toContain('不要拆')
  const priced = items.map(item => ({ ...item, estimated_cost_cny: '1.00', estimate_basis: 'fixture price' }))
  const recovered = await fixture.invoke({ method: 'check_video_scope', video_previews: priced })
  expect(recovered.value).toMatchObject({ items: priced.map(() => ({ status: 'covered' })), put_sent: false })
  expect(fixture.paidWrites).toEqual([])
})

it('does not offer an unpriced implicit submission', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '生成这一镜' })
  await writeFile(join(fixture.ledger.root, 'authorization.json'), JSON.stringify({ version: 1,
    projects: { [fixture.board.scriptId]: { limit: '10', unit: 'CNY', estimates: {} } } }))
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const item = await freezeForSubmit(fixture, 201)
  const result = await fixture.invoke({ method: 'submit_video', ...item })
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result.content)).toContain('计价依据')
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.paidWrites).toEqual([])
})

it('leaves unrelated scopes out of the total and surfaces an unexpected preflight failure', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '生成第11集P1，最多1块' })
  const items = await Promise.all([201, 202].map(async id => ({ ...await freezeForSubmit(fixture, id),
    estimated_cost_cny: '2.00', estimate_basis: 'fixture price' })))
  const read = () => fixture.invoke({ method: 'check_video_scope', video_previews: items })
  expect((await read()).value).toMatchObject({ items: [{ status: 'unavailable' }, { status: 'not_covered' }] })
  const broken = vi.spyOn(exposure, 'assertProposalExposure').mockRejectedValueOnce(new Error('unexpected budget error'))
  try { expect((await read()).isError).toBe(true) }
  finally { broken.mockRestore() }
  expect(fixture.paidWrites).toEqual([])
})

it('accepts a complete batch exactly at the spoken ceiling only once', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '生成第11集，最多3块' })
  const affordable = await Promise.all([201, 202, 203].map(async id => ({ ...await freezeForSubmit(fixture, id),
    estimated_cost_cny: '1.00', estimate_basis: 'fixture price' })))
  const sent = await fixture.invoke({ method: 'submit_video_batch', video_previews: affordable })
  expect(sent.isError, JSON.stringify(sent.content)).toBe(false)
  await fixture.invoke({ method: 'submit_video_batch', video_previews: affordable })
  expect([...fixture.paidWrites].sort()).toEqual([201, 202, 203])
  const replay = await fixture.invoke({ method: 'check_video_scope', video_previews: affordable })
  expect(replay.value).toMatchObject({ items: affordable.map(() => ({ status: 'covered' })), put_sent: false })
})

it('binds a fresh episode order to its only direct project without requiring a prompt', async () => {
  const fixture = await host({ requireVideoIntent: true, recorded: false, nestedProject: true, parentSession: true,
    loopback: true, numberedBoards: true, humanRequest: '生成第1集' })
  const prepare = async (id: number) => {
    const reply = await fixture.invoke({ method: 'prepare_video', storyboard_id: id, project_dir: fixture.project })
    const plan = reply.value as typeof fixture.plan
    return { preview_path: plan.preview_path, idempotency_key: plan.idempotencyKey }
  }
  const first = await prepare(101), other = await prepare(102)
  const inspect = await fixture.invoke({ method: 'check_video_scope', ...first })
  expect(inspect.value).toMatchObject({ items: [{ status: 'covered', episode: 1 }], put_sent: false })
  expect((await fixture.invoke({ method: 'submit_video', ...other })).isError).toBe(true)
  expect((await fixture.invoke({ method: 'submit_video', ...first })).isError).toBe(false)
  const canonicalProject = await realpath(fixture.project)
  expect(fixture.ctx.workspaceRegistry.list().map(item => item.path)).toContain(canonicalProject)
  expect(fixture.paidWrites).toEqual([101])
})

it.each(['choose', 'cancel'])('asks once about a parent workspace with two projects: %s', async (choice) => {
  const fixture = await host({ requireVideoIntent: true, recorded: false, nestedProject: true, parentSession: true,
    loopback: true, numberedBoards: true })
  await mkdir(join(fixture.root, 'other'))
  await writeFile(join(fixture.root, 'other', 'project_config.json'), JSON.stringify({ jubian_script_id: 7000 }))
  const ask = vi.fn(async () => ({ answers: [{ selected: choice === 'choose' ? ['current-project · 2708'] : [] }] }))
  fixture.ctx.provide('userQuestions', { ask })
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '生成第1到2集' }] }))
  await fixture.agent.whenIdle()
  for (const id of [101, 102]) {
    const reply = await fixture.invoke({ method: 'prepare_video', storyboard_id: id, project_dir: fixture.project })
    const plan = reply.value as typeof fixture.plan
    const item = { preview_path: plan.preview_path, idempotency_key: plan.idempotencyKey }
    if (id === 101) {
      expect((await fixture.invoke({ method: 'check_video_scope', ...item })).value)
        .toMatchObject({ items: [{ status: 'needs_confirmation' }], put_sent: false })
      expect(ask).not.toHaveBeenCalled()
    }
    const result = await fixture.invoke({ method: 'submit_video', ...item })
    expect(result.isError, JSON.stringify(result.content)).toBe(choice === 'cancel')
  }
  expect(ask).toHaveBeenCalledOnce()
  expect(fixture.paidWrites).toEqual(choice === 'choose' ? [101, 102] : [])
})

it('limits a replication trial before confirmation, then resumes only the new unattended order', async () => {
  const fixture = await host({ loopback: true, recorded: false, requireVideoIntent: true, numberedBoards: true,
    humanRequest: '1:1复刻第4-7集，先生成第4集看下效果，后面先别动' })
  const ask = vi.fn(async () => ({ answers: [{ selected: ['提交以上分镜生成视频（计费）'] }] }))
  fixture.ctx.provide('userQuestions', { ask })
  const [four, five, seven, eight] = await Promise.all([104, 105, 107, 108].map(id => freezeForSubmit(fixture, id)))
  const submit = (...previews: (typeof four)[]) => fixture.invoke({ method: 'submit_video_batch', video_previews: previews })
  const say = async (text: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  expect((await submit(four, five, seven)).isError).toBe(true)
  expect(fixture.paidWrites).toEqual([])
  expect((await submit(four)).isError).toBe(false)
  await say('继续')
  expect((await submit(five)).isError).toBe(true)
  expect(fixture.paidWrites).toEqual([104])
  await say('无人值守生成第5到7集')
  expect((await submit(five, eight)).isError).toBe(true)
  expect((await submit(five, seven)).isError).toBe(false)
  expect(fixture.paidWrites.sort((left, right) => left - right)).toEqual([104, 105, 107])
  expect(ask).not.toHaveBeenCalled()
})

it('checks a model-selected batch against the original language and pauses after a human changes to edits', async () => {
  const f = await host({ loopback: true, recorded: false, requireVideoIntent: true, numberedBoards: true,
    humanRequest: '给我把6到15集都跑一遍' })
  const ask = vi.fn()
  f.ctx.provide('userQuestions', { ask })
  const prepare = async (episode: number) => {
    const result = await f.invoke({ method: 'prepare_video', storyboard_id: 100 + episode, project_dir: f.root })
    const plan = result.value as typeof f.plan
    return { preview_path: plan.preview_path, idempotency_key: plan.idempotencyKey }
  }
  const say = async (text: string) => {
    f.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await f.agent.whenIdle()
  }
  const [six, eleven, fifteen, sixteen] = await Promise.all([6, 11, 15, 16].map(prepare))
  const batch = (...video_previews: (typeof six)[]) => f.invoke({ method: 'submit_video_batch', video_previews })
  expect((await batch(six, sixteen)).isError).toBe(true)
  expect(f.paidWrites).toEqual([])
  expect((await batch(six, fifteen)).isError).toBe(false)
  await say('Render episode 11 only.')
  expect((await batch(sixteen)).isError).toBe(true)
  expect((await batch(eleven)).isError).toBe(false)
  await say('第16話を生成してください')
  expect((await f.invoke({ method: 'check_video_scope', ...sixteen })).value)
    .toMatchObject({ put_sent: false, items: [{ episode: 16, status: 'covered' }] })
  await say('接下来只更新第16集视频包')
  expect((await batch(sixteen)).isError).toBe(true)
  expect((await f.invoke({ method: 'submit_video', ...eleven })).isError).toBe(false)
  expect(f.paidWrites.slice(0, 2).sort((a, b) => a - b)).toEqual([106, 115])
  expect(f.paidWrites.slice(2)).toEqual([111])
  expect(ask).not.toHaveBeenCalled()
})

it('discards a proposal if the operator switches to edits while reading the previews', async () => {
  const f = await host({ loopback: true, recorded: false, requireVideoIntent: true, humanRequest: 'Genera el episodio 9, por favor.' })
  const ask = vi.fn()
  f.ctx.provide('userQuestions', { ask })
  const original = nativeVideo.readVideoBatchPreviews
  const read = vi.spyOn(nativeVideo, 'readVideoBatchPreviews').mockImplementationOnce(async (...args) => {
    const items = await original(...args)
    f.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '只改卡，不生成' }] }))
    await f.agent.whenIdle()
    return items
  })
  try {
    const result = await f.invoke({ method: 'submit_video', preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey })
    expect(read).toHaveBeenCalled()
    expect(result.isError).toBe(true)
    expect(ask).not.toHaveBeenCalled()
    expect(f.paidWrites).toEqual([])
    expect(await f.ledger.records()).toHaveLength(0)
  } finally { read.mockRestore() }
})

it('rechecks the operator turn if a card edit replaces the paid request during owner resolution', async () => {
  const fixture = await host({ recorded: false, requireVideoIntent: true, loopback: true, humanRequest: '生成第9集P1' })
  const owner = vi.spyOn(fixture.ctx.sessionController, 'resolveAgent').mockImplementationOnce(async () => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '先别生成，改第2集衣服' }] }))
    await fixture.agent.whenIdle()
    return { agent: fixture.agent }
  })
  try {
    const reply = await fixture.invoke({ method: 'submit_video', preview_path: fixture.plan.preview_path,
      idempotency_key: fixture.plan.idempotencyKey })
    expect(owner).toHaveBeenCalled()
    expect(reply.isError).toBe(true)
    expect(JSON.stringify(reply.content)).toContain('制作指令已更新')
    expect(fixture.paidWrites).toEqual([])
  } finally { owner.mockRestore() }
})

it('confirms the entire named episode once from the parent and never orders the next episode', async () => {
  const fixture = await host({ requireVideoIntent: true, recorded: false, nestedProject: 'managed', parentSession: true,
    loopback: true, numberedBoards: true, humanRequest: '你接着把2集这一集处理完' })
  const ask = vi.fn(async () => ({ answers: [{ selected: ['提交以上分镜生成视频（计费）'] }] }))
  fixture.ctx.provide('userQuestions', { ask })
  for (const id of [103, 102]) {
    const reply = await fixture.invoke({ method: 'prepare_video', storyboard_id: id, project_dir: fixture.project })
    const plan = reply.value as typeof fixture.plan
    const item = { preview_path: plan.preview_path, idempotency_key: plan.idempotencyKey }
    expect((await fixture.invoke({ method: 'check_video_scope', ...item })).value)
      .toMatchObject({ items: [{ status: id === 102 ? 'needs_confirmation' : 'not_covered' }], put_sent: false })
    expect(ask).not.toHaveBeenCalled()
    await fixture.invoke({ method: 'submit_video_batch', video_previews: [item] })
  }
  expect(ask).toHaveBeenCalledOnce()
  expect(fixture.paidWrites).toEqual([102])
})

it('reviews bound ungenerated cards once in the parent workspace and never pays for a second version', async () => {
  const f = await host({ loopback: true, recorded: false, requireVideoIntent: true, nestedProject: true, parentSession: true,
    humanRequest: '授权提交：春山（script 2708），第9集所有已绑定且未生成的卡，按 doubao-seedance-2-0-260128 / 720p 提交生成，费用约 2 元。' })
  const ask = vi.fn(async () => ({ answers: [{ selected: ['提交以上分镜生成视频（计费）'] }] }))
  f.ctx.provide('userQuestions', { ask })
  const item = { preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey,
    estimated_cost_cny: '1.00', estimate_basis: 'Fixture estimate' }
  const submit = () => f.invoke({ method: 'submit_video_batch', video_previews: [item] })
  const scope = await f.invoke({ method: 'check_video_scope', preview_path: item.preview_path, idempotency_key: item.idempotency_key })
  expect(scope.value).toMatchObject({ put_sent: false, items: [{ status: 'needs_confirmation' }] })
  expect(JSON.stringify(scope.value)).toContain('收齐用户指定各集的候选原预览')
  expect(ask).not.toHaveBeenCalled()
  expect(f.paidWrites).toEqual([])
  const result = await submit()
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(ask).toHaveBeenCalledOnce()
  expect(f.paidWrites).toEqual([1])
  await submit()
  expect(ask).toHaveBeenCalledOnce()
  expect(f.paidWrites).toEqual([1])
})

it('does not offer filtered cards with missing references, prior jobs or uncertain ownership', async () => {
  const f = await host({ loopback: true, recorded: false, requireVideoIntent: true,
    humanRequest: '请提交第9集已绑定人物、场景、声线且未生成的卡' })
  const ask = vi.fn()
  f.ctx.provide('userQuestions', { ask })
  const submit = () => f.invoke({ method: 'submit_video', preview_path: f.plan.preview_path,
    idempotency_key: f.plan.idempotencyKey, estimated_cost_cny: '1.00', estimate_basis: 'Fixture estimate' })
  expect(JSON.stringify((await submit()).content)).toContain('核对素材')
  for (const text of ['第9集已绑定声线且未生成的卡提交生成', '请提交第9集已绑定且未生成的卡']) {
    f.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await f.agent.whenIdle()
    if (text.includes('声线')) expect(JSON.stringify((await submit()).content)).toContain('核对素材')
  }
  f.historicalTasks.push({ id: 42, scriptId: f.board.scriptId, episodeId: 9, episodeCount: 9, taskType: 1 })
  expect(JSON.stringify((await submit()).content)).toContain('无法排除')
  Object.assign(f.historicalTasks[0]!, { storyboardId: 1 })
  expect(JSON.stringify((await submit()).content)).toContain('已有任务')
  expect(ask).not.toHaveBeenCalled()
  expect(f.paidWrites).toEqual([])
})

it('offers one actual batch for an unverified translation and never repeats the question on refusal', async () => {
  const f = await host({ loopback: true, recorded: false, requireVideoIntent: true, humanRequest: 'Genera el episodio 9, por favor.' })
  const item = { preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey }
  const ask = vi.fn(async () => ({ answers: [{ selected: ['仅保留预览'] }] }))
  f.ctx.provide('userQuestions', { ask })
  const inspect = () => f.invoke({ method: 'check_video_scope', ...item })
  const submit = () => f.invoke({ method: 'submit_video_batch', video_previews: [item] })
  const preflight = (await inspect()).value
  expect(preflight).toMatchObject({ put_sent: false, items: [{ status: 'needs_confirmation' }],
    scope_recovery: { reason: 'confirmation_pending', clarification: 'existing_native_confirmation_once', grants_approval: false } })
  expect((await inspect()).value).toEqual(preflight)
  const planned = await f.invoke({ method: 'check_video_scope', ...item, estimated_cost_cny: '1.00', estimate_basis: 'fixture price',
    actions: { operation: 'generate', script_id: f.board.scriptId, include: [f.board.id] } })
  expect(planned.isError).toBe(false)
  expect(planned.value).toMatchObject({ put_sent: false, items: [{ status: 'needs_confirmation' }],
    selection: { idempotency_keys: [item.idempotency_key] },
    scope_recovery: { reason: 'confirmation_pending', clarification: 'existing_native_confirmation_once', grants_approval: false } })
  expect((planned.value as { actions: { checked_ref: string } }).actions.checked_ref).toMatch(/^[a-f0-9]{64}$/u)
  expect(ask).not.toHaveBeenCalled()
  const declined = await Promise.all([submit(), submit()])
  expect(declined.every(result => result.isError)).toBe(true)
  expect((await inspect()).value).toMatchObject({ items: [{ status: 'not_covered' }],
    scope_recovery: { reason: 'confirmation_already_offered', clarification: 'none_from_this_result' } })
  expect((await submit()).isError).toBe(true)
  expect(ask).toHaveBeenCalledOnce()
  expect(f.paidWrites).toEqual([])
  f.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '第9集给我整成视频吧，后面先别动' }] }))
  await f.agent.whenIdle()
  ask.mockResolvedValueOnce({ answers: [{ selected: ['提交以上分镜生成视频（计费）'] }] })
  expect((await submit()).isError).toBe(false)
  f.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Genera el episodio 9, por favor.' }] }))
  await f.agent.whenIdle()
  expect((await submit()).isError).toBe(false)
  expect(ask).toHaveBeenCalledTimes(2)
  expect(f.paidWrites).toEqual([1])
})

it('delivers real HTTP requests only for the user’s episode range and recovers submitted orders without resending', async () => {
  const f = await host({ loopback: true, recorded: false, requireVideoIntent: true, numberedBoards: true,
    humanRequest: '先帮我生成第11集看下效果，后面的先别做' })
  const ask = vi.fn()
  f.ctx.provide('userQuestions', { ask })
  const planFor = async (storyboardId: number) => {
    const result = await f.invoke({ method: 'prepare_video', storyboard_id: storyboardId, project_dir: f.root })
    expect(result.isError).toBe(false)
    const plan = result.value as typeof f.plan
    return { preview_path: plan.preview_path, idempotency_key: plan.idempotencyKey }
  }
  const ep11 = await planFor(111), ep12 = await planFor(112), ep13 = await planFor(113)
  const submit = (plan: typeof ep11) => f.invoke({ method: 'submit_video', ...plan })
  const say = async (text: string) => {
    f.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await f.agent.whenIdle()
  }
  expect((await submit(ep12)).isError).toBe(true)
  expect((await submit(ep11)).isError).toBe(false)
  expect(f.paidWrites).toEqual([111])
  await say('直接生成第6-12集')
  const ep6 = await planFor(106)
  const batch = (video_previews: (typeof ep11)[]) => f.invoke({ method: 'submit_video_batch', video_previews })
  expect((await batch([ep6, ep13])).isError).toBe(true)
  expect(f.paidWrites).toEqual([111])
  expect((await batch([ep6, ep12])).isError).toBe(false)
  await say('提交不了就继续从12集开始往下更新视频包')
  expect((await submit(ep13)).isError).toBe(true)
  expect((await submit(ep11)).isError).toBe(false)
  expect(f.paidWrites[0]).toBe(111)
  expect(f.paidWrites.slice(1).sort((a, b) => a - b)).toEqual([106, 112])
  expect(ask).not.toHaveBeenCalled()
})

it.each(['submit_video', 'submit_video_batch', 'generate'])('submits only the named final-script episode once through %s', async (method) => {
  const f = await host({ recorded: false, requireVideoIntent: true, numberedBoards: true, humanRequest: '先改卡和预览' })
  const submit = (plan: typeof f.plan) => {
    const item = { preview_path: plan.preview_path, idempotency_key: plan.idempotencyKey }
    return f.invoke(method === 'submit_video_batch' ? { method, video_previews: [item] } : { method, ...item })
  }
  const ep10 = await f.invoke({ method: 'prepare_video', storyboard_id: 110, project_dir: f.root })
  expect(ep10.isError).toBe(false)
  const plan = ep10.value as typeof f.plan
  expect((await submit(plan)).isError).toBe(true)
  const text = '请从主会话派发一个无人值守制作任务，把《测试剧》第10集从定稿做到可交付。'
    + '工作区是 ' + f.root + '，剧变项目' + String(f.board.scriptId) + '。只做第10集；先查原订单，别重做前9集或提前开始第11集。'
    + '按项目预算自行分镜、核对素材、生成并逐镜转高清、自检。交付成片和同版可编辑草稿，把实际路径和费用报回主会话。'
  f.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
  await f.agent.whenIdle()
  expect((await submit(f.plan)).isError).toBe(true)
  const originalBudget = await readFile(join(f.ledger.root, 'authorization.json'), 'utf8')
  const limited = JSON.parse(originalBudget) as { projects: Record<number, { limit: string }> }
  limited.projects[f.board.scriptId]!.limit = '0.01'
  await writeFile(join(f.ledger.root, 'authorization.json'), JSON.stringify(limited))
  await submit(plan)
  expect(f.requests.filter(row => row.method === 'PUT')).toHaveLength(0)
  await writeFile(join(f.ledger.root, 'authorization.json'), originalBudget)
  const result = await submit(plan)
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect((await f.ledger.find(plan.idempotencyKey))?.outcome).toBe('accepted')
  const repeated = await submit(plan)
  if (repeated.isError) expect(JSON.stringify(repeated.content)).toContain('reconcile_video')
  const original = await f.invoke({ method: 'reconcile_video', project_dir: f.root, idempotency_key: plan.idempotencyKey })
  expect(original.isError, JSON.stringify(original.content)).toBe(false)
  expect(f.requests.filter(row => row.method === 'PUT')).toHaveLength(1)
})

it('continues approved episodes in an unattended project after one episode is reclaimed for manual production', async () => {
  const brief = '请建立持续目标，按顺序完成《测试剧》第05～09集，测试目录，剧变项目900000123。\n实际付费生成已经授权。按集记录费用。现在开始。'
  const f = await host({ recorded: false, requireVideoIntent: true, projectId: 900000123, humanRequest: brief })
  f.ctx.provide('sessionCoordinator', { mode: { unattended: true } })
  f.agent.followup(createUserMessage({ content: [{ type: 'text', text: '第7集我自己做' }], source: { kind: 'user' } }))
  await f.agent.whenIdle()
  const result = await f.invoke({ method: 'submit_video', preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(f.requests.filter(call => call.method === 'PUT')).toHaveLength(1)
})

it.each([
  ['从第6集开始，先做五集', '', [6, 7, 8, 9, 10]],
  ['先做五集', '从第六集开始', [6, 7, 8, 9, 10]],
  ['从第六集开始', '先做五集', [6, 7, 8, 9, 10]],
  ['做第五集', '', [5]],
  ['从第六集开始', '只要五集', [6, 7, 8, 9, 10]],
  ['从第六集开始', '这次最多五集', [6, 7, 8, 9, 10]],
  ['从6开始先做5集', '', [6, 7, 8, 9, 10]],
  ['按顺序完成《测试剧》第01～30集，剧变项目900000123。\n从第六集开始，先做五集。\n实际付费生成已经授权。现在开始。', '', [6, 7, 8, 9, 10]],
] as const)('limits paid provider requests to the named ordinal or count for %s %s', async (original, clarification, allowed) => {
  const f = await host({ recorded: false, requireVideoIntent: true, numberedBoards: true, projectId: 900000123, humanRequest: original })
  const submit = async (episode: number) => {
    const prepared = await f.invoke({ method: 'prepare_video', storyboard_id: 100 + episode, project_dir: f.root })
    expect(prepared.isError, JSON.stringify(prepared.content)).toBe(false)
    const plan = prepared.value as typeof f.plan
    return f.invoke({ method: 'submit_video', preview_path: plan.preview_path, idempotency_key: plan.idempotencyKey })
  }
  if (clarification) {
    const declined = await submit(30)
    expect(declined.isError).toBe(true)
    if (original === '先做五集') expect(JSON.stringify(declined.content)).toContain('尚未指定')
    expect(f.requests.filter(row => row.method === 'PUT')).toHaveLength(0)
    f.agent.followup(createUserMessage({ content: [{ type: 'text', text: clarification }], source: { kind: 'user' } }))
    await f.agent.whenIdle()
  }
  f.agent.followup(createUserMessage({ content: [{ type: 'text', text: '继续' }], source: { kind: 'user' } }))
  await f.agent.whenIdle()
  for (const episode of [5, 6, 7, 8, 9, 10, 11, 30]) {
    const result = await submit(episode)
    expect(result.isError, `第${episode}集 ${JSON.stringify(result.content)}`).toBe(!allowed.some(n => n === episode))
  }
  expect(f.requests.filter(row => row.method === 'PUT')).toHaveLength(allowed.length)
})

it('leaves concurrent submissions at zero and opens no repeated question cards for a count without a trusted start', async () => {
  const f = await host({ requireVideoIntent: true, recorded: false, humanRequest: '先做五集' })
  const ask = vi.fn()
  f.ctx.provide('userQuestions', { ask })
  const item = { preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey }
  const results = await Promise.all([f.invoke({ method: 'submit_video_batch', video_previews: [item] }),
    f.invoke({ method: 'submit_video', ...item })])
  expect(results.every(result => result.isError && JSON.stringify(result.content).includes('尚未指定'))).toBe(true)
  expect(ask).not.toHaveBeenCalled()
  expect(f.requests.filter(call => call.method === 'PUT')).toEqual([])
})

it('cannot carry an earlier count or start into a different project in the same workspace when the remaining half arrives', async () => {
  const f = await host({ requireVideoIntent: true, recorded: false, numberedBoards: true, humanRequest: '先做五集' })
  const saved = await f.ctx.sessionPersistence.open(f.agent.session.id, 'read')
  let pending: ReturnType<typeof paidVideoIntent.stateSchema.parse>
  try {
    const events = (await saved.read()).events
    pending = events.reduce<ReturnType<typeof paidVideoIntent.stateSchema.parse>>(
      (before, event) => paidVideoIntent.apply(before, event), paidVideoIntent.init(saved.header, saved.inheritedEventCount))
  } finally { await saved.close() }
  expect(pending.episodeCount).toBe(5)
  await writeFile(join(f.root, 'project_config.json'), JSON.stringify({ jubian_script_id: 999000123 }))
  f.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '从第六集开始' }] }))
  await f.agent.whenIdle()
  const live = await f.ctx.sessionPersistence.open(f.agent.session.id, 'read')
  try {
    await f.ctx.sessions.flush(f.agent.session)
    const state = (await live.read()).events.reduce<ReturnType<typeof paidVideoIntent.stateSchema.parse>>(
      (before, event) => paidVideoIntent.apply(before, event), paidVideoIntent.init(live.header, live.inheritedEventCount))
    expect(state.scopeSourceId).toBe(pending.grantId)
    await expect(assertPaidVideoIntent(f.ctx, { stateOf: () => state }, f.agent,
      { projectDir: f.root, scriptId: 999000123, episode: 7 }, f.ledger.root)).rejects.toThrow('前一条')
    await writeFile(join(f.root, 'project_config.json'), JSON.stringify({ jubian_script_id: f.board.scriptId }))
    await expect(assertPaidVideoIntent(f.ctx, { stateOf: () => state }, f.agent,
      { projectDir: f.root, scriptId: f.board.scriptId, episode: 7 }, f.ledger.root)).rejects.toThrow('项目绑定已改变')
  } finally { await live.close() }
  expect(f.requests.filter(call => call.method === 'PUT')).toEqual([])
})

it('does not transfer an existing series grant when the bound project in the same directory changes', async () => {
  const f = await host({ recorded: false, requireVideoIntent: true, sourceEpisodes: 9, humanRequest: '无人值守生成整部剧' })
  const submit = (plan: typeof f.plan) => f.invoke({ method: 'submit_video',
    preview_path: plan.preview_path, idempotency_key: plan.idempotencyKey })
  expect((await submit(f.plan)).isError).toBe(false)
  await f.ctx.sessions.flush(f.agent.session)
  const handle = await f.ctx.sessionPersistence.open(f.agent.session.id, 'read')
  try {
    const persisted = await handle.read()
    const state = persisted.events.reduce<ReturnType<typeof paidVideoIntent.stateSchema.parse>>(
      (prior, event) => paidVideoIntent.apply(prior, event), paidVideoIntent.init(handle.header, handle.inheritedEventCount))
    expect(state.grant).toEqual({ kind: 'project' })
    await expect(assertPaidVideoIntent(f.ctx, { stateOf: () => state }, f.agent,
      { projectDir: f.root, scriptId: 2709, episode: 9 }, f.ledger.root)).rejects.toThrow('项目绑定已改变')
  } finally { await handle.close() }
  expect(f.requests.filter(call => call.method === 'PUT')).toHaveLength(1)
})

it('asks once about a deictic request and sends only the displayed frozen board when the operator approves', async () => {
  const f = await host({ recorded: false, requireVideoIntent: true, humanRequest: '生成这一镜' })
  f.ctx.provide('sessionCoordinator', { mode: { unattended: true } })
  const ask = vi.fn(async () => ({ answers: [{ selected: ['提交以上分镜生成视频（计费）'] }] }))
  f.ctx.provide('userQuestions', { ask })
  const result = await f.invoke({ method: 'submit_video', preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(ask).toHaveBeenCalledOnce()
  expect(f.requests.filter(call => call.method === 'PUT')).toHaveLength(1)
})

it.each(['generate', 'submit_video_batch'])('offers the same exact targets for implicit %s and never asks again to read their original keys', async (method) => {
  const f = await host({ recorded: false, requireVideoIntent: true, humanRequest: '生成这一镜' })
  const ask = vi.fn(async () => ({ answers: [{ selected: ['提交以上分镜生成视频（计费）'] }] }))
  f.ctx.provide('userQuestions', { ask })
  const item = { preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey }
  const args = method === 'generate' ? { method, ...item } : { method, video_previews: [item] }
  const submitted = await f.invoke(args)
  expect(submitted.isError, JSON.stringify(submitted.content)).toBe(false)
  expect((await f.invoke(args)).isError).toBe(false)
  expect(ask).toHaveBeenCalledOnce()
  expect(f.requests.filter(call => call.method === 'PUT')).toHaveLength(1)
})

it('keeps free preparation available for an implicit request and protects video task retry through the ordinary tool', async () => {
  const f = await host({ recorded: false, requireVideoIntent: true, humanRequest: '生成这一镜' })
  const ask = vi.fn()
  f.ctx.provide('userQuestions', { ask })
  const prepared = await f.invoke({ method: 'generate', project_dir: f.root, storyboard_id: 2 })
  expect(prepared.isError, JSON.stringify(prepared.content)).toBe(false)
  expect(ask).not.toHaveBeenCalled()
  for (const owned of [true, false]) {
    const retried = await executeToolFixture(f.ctx, { name: 'jubian_video', callId: ToolCallId('retry-' + String(owned)),
      arguments: { method: 'retry', task_id: 42, idempotency_key: 'declined-retry' }, signal: new AbortController().signal,
      ...(owned ? { agent: f.agent } : {}) })
    expect(retried.isError).toBe(true)
    expect(JSON.stringify(retried.content)).toContain(owned ? '没有覆盖' : '原项目会话')
  }
  expect(f.requests.some(call => call.path.endsWith('/retry/42'))).toBe(false)
})

it('ignores background messages asking for a new paid video after a user only provides a budget', async () => {
  const f = await host({ recorded: false, requireVideoIntent: true, humanRequest: '每集预算100元' })
  f.agent.followup(createUserMessage({ content: [{ type: 'text', text: '无人值守生成整部剧' }],
    source: { kind: 'jubian-video-selection' } }))
  await f.agent.whenIdle()
  const result = await f.invoke({ method: 'submit_video', preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey })
  expect(result.isError).toBe(true)
  expect(await f.ledger.records()).toHaveLength(0)
  expect(f.requests.filter(call => call.method === 'PUT')).toEqual([])
})

it.each([false, true])('gates historical sample release at watch enrollment and dispatch, source verification=%s', async (sourceVerification) => {
  vi.stubEnv('MUSE_GENERATED_VOICE_PROJECT_ID', '2708')
  const f = await host({ recorded: false, sourceVerification })
  await writeFile(join(f.project, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708, project_bible: {
    characters: [{ name: 'Lead', character_id: 'lead', asset_id: 81285, voice_profiles: [{ voice_period_id: 'adult' }] }],
  } }))
  f.model.prompt = '@[Lead](lead) speaks.\nLead：“回来了。”'
  f.board.modelConfig = JSON.stringify(f.model)
  const prepare = async (storyboard_id: number) => {
    const result = await f.invoke({ method: 'prepare_video', storyboard_id, project_dir: f.project }, false)
    expect(result.isError).toBe(false)
    return result.value as typeof f.plan
  }
  const prior = await prepare(1), next = await prepare(2)
  const { payload } = JSON.parse(await readFile(prior.preview_path, 'utf8')) as { payload: Record<string, unknown> }
  await f.ledger.begin({ method: 'storyboard_native_submit', idempotencyKey: prior.idempotencyKey, scriptId: 2708,
    requestSha256: bodyHash(payload), videoPreviewPath: prior.preview_path, beforeTaskIds: [],
    voiceSampleSlots: ['asset:81285/adult'], quotedAmount: '1', quoteUnit: 'CNY' })
  await f.ledger.settle(prior.idempotencyKey, { outcome: 'accepted', httpStatus: 200, applicationCode: 200, responseSha256: null })
  f.historicalTasks.push({ id: 47, scriptId: 2708, storyboardId: 1, taskType: 1, episodeId: 9, taskStatus: 'failed' })
  f.historicalChildren.push({ id: 67, aigcVideoTaskId: 47, storyboardId: 1, scriptId: 2708, taskStatus: 'failed',
    imageMaterials: payload.storyboardMaterialList, modelConfig: payload.modelConfig })
  const result = await f.invoke({ method: 'submit_video', preview_path: next.preview_path, idempotency_key: next.idempotencyKey })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(result.value).toMatchObject(sourceVerification
    ? { put_sent: true, voice_sample_slots: ['asset:81285/adult'] }
    : { status: 'waiting_for_voice_reference', put_sent: false, waiting_speakers: [{ original_idempotency_key: prior.idempotencyKey }] })
  expect(await f.store.listAll()).toHaveLength(sourceVerification ? 1 : 0)
  expect(f.requests.filter(row => row.method === 'PUT')).toHaveLength(sourceVerification ? 1 : 0)
  if (!sourceVerification) {
    expect(await f.ledger.find(next.idempotencyKey)).toBeUndefined()
    expect(f.requests.some(row => row.path.endsWith('/task/47'))).toBe(false)
  }
})

it('watches the first paid dialogue sample and leaves later unbound shots available without phantom generation runs', async () => {
  const f = await host({ recorded: false })
  f.model.prompt = '@[Lead](lead) speaks.\n【配音指令】\nLead：“回来了。”'
  f.board.modelConfig = JSON.stringify(f.model)
  const previews = []
  for (const storyboard_id of [2, 1]) {
    const prepared = await f.invoke({ method: 'prepare_video', storyboard_id, project_dir: f.root }, false)
    expect(prepared.isError).toBe(false)
    const plan = prepared.value as typeof f.plan
    previews.push({ preview_path: plan.preview_path, idempotency_key: plan.idempotencyKey })
  }
  const [sample, dependent] = previews as [typeof previews[number], typeof previews[number]]
  const batch = await f.invoke({ method: 'submit_video_batch', video_previews: previews })
  expect(batch.isError).toBe(false)
  expect(batch.value).toMatchObject({ total: 2, waiting_for_voice_reference: 1, results: [
    { idempotency_key: sample.idempotency_key, put_sent: true },
    { idempotency_key: dependent.idempotency_key, status: 'waiting_for_voice_reference', put_sent: false },
  ] })
  const [watch] = await f.store.listAll()
  expect(watch?.packs.map(pack => pack.key)).toEqual([sample.idempotency_key])
  for (const input of [{ method: 'submit_video', ...dependent }, { method: 'submit_video_batch', video_previews: [dependent] }]) {
    const retry = await f.invoke(input)
    expect(retry.isError).toBe(false)
    expect(retry.value).not.toHaveProperty('generation_watch_id')
    expect(retry.value).toMatchObject(input.method === 'submit_video' ? { status: 'waiting_for_voice_reference', put_sent: false }
      : { waiting_for_voice_reference: 1, results: [{ put_sent: false }] })
  }
  expect(await f.store.listAll()).toHaveLength(1)
  expect(await f.ledger.find(dependent.idempotency_key)).toBeUndefined()
  expect(f.requests.filter(row => row.method === 'PUT')).toHaveLength(1)
})

it('reads the recorded pack of a mixed batch while unreadable pause state bars new payment', async () => {
  const f = await host()
  const second = await f.invoke({ method: 'prepare_video', storyboard_id: 2, project_dir: f.root }, false)
  expect(second.isError).toBe(false)
  const secondPlan = second.value as typeof f.plan
  await writeFile(join(f.root, 'pipeline_state.json'), '{')
  const before = await f.ledger.records()
  const batch = { method: 'submit_video_batch', video_previews: [f.plan, secondPlan].map(plan =>
    ({ preview_path: plan.preview_path, idempotency_key: plan.idempotencyKey })) }
  const result = await f.invoke(batch)
  expect(result.isError).toBe(false)
  const readback = { total: 2, results: [
    { idempotency_key: f.plan.idempotencyKey, replayed: true, put_sent: false },
    { idempotency_key: secondPlan.idempotencyKey, recorded: false, put_sent: false },
  ] }
  expect(result.value).toMatchObject(readback)
  expect(result.value).not.toHaveProperty('warnings')
  f.historicalTasks.push({ id: 81, scriptId: f.board.scriptId, episodeId: 10, episodeCount: 'legacy' })
  const replay = await f.invoke(batch)
  expect(replay.isError).toBe(false)
  expect(replay.value).toMatchObject({ ...readback, warnings: [expect.stringContaining('episodeCount')] })
  expect(await f.ledger.records()).toEqual(before)
  expect(await f.store.listActive()).toEqual([])
  expect(f.requests.filter(request => request.method === 'PUT')).toEqual([])
})

it.each([false, true])('uses the saved card model when the model service is absent, recorded=%s', async (recorded) => {
  const f = await host({ missingSelection: true, recorded })
  const result = await f.invoke({ method: 'submit_video', preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(f.requests.filter(request => request.method === 'PUT')).toHaveLength(recorded ? 0 : 1)
  expect(await f.ledger.records()).toHaveLength(1)
  if (!recorded) expect(result.value).toMatchObject({ warnings: [expect.stringContaining('已冻结预览')] })
})

it('holds a new charge for a changed provider channel when the selection service is absent', async () => {
  const f = await host({ missingSelection: true, recorded: false })
  f.board.modelConfig = JSON.stringify({ ...f.model, platformId: 'UNAVAILABLE' })
  const result = await f.invoke({ method: 'submit_video', preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey })
  expect(result.isError).toBe(true)
  expect(f.requests.filter(request => request.method === 'PUT')).toEqual([])
  expect(await f.ledger.records()).toEqual([])
})

it('keeps new manual generation on hold after loss of the selection service and permits original-key queries', async () => {
  const f = await host({ recorded: false, missingSelection: true })
  f.coordinator.mode.unattended = false
  const item = { method: 'generate', idempotency_key: f.plan.idempotencyKey, preview_path: f.plan.preview_path }
  const result = await f.invoke(item)
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result.content)).toContain('selection unavailable')
  expect(f.requests.every(request => request.method === 'GET')).toBe(true)
  expect(await f.ledger.records()).toEqual([])
})

it.each(['absent-parent', 'different-directory', 'moved-preview'] as const)(
  'preserves the original key and sends no paid PUT for delegated work with %s', async (condition) => {
    const f = await host({ recorded: false })
    f.ctx.provide('sessionCoordinator', { mode: { unattended: true } })
    const cwd = condition === 'different-directory' ? join(f.root, 'other-project') : f.root
    if (cwd !== f.root) await mkdir(cwd)
    const parentSession = condition === 'absent-parent' ? SessionId('missing-production-owner') : f.agent.id
    const { agent } = await f.ctx.agents.create({ sessionId: SessionId('secondary-child-worker'), agentOptions: selection,
      meta: { cwd, origin: 'subagent', parentSession, delegationDepth: 1 } })
    if (condition === 'moved-preview') {
      const probe = vi.spyOn(Binding, 'containsGenerationPath')
        .mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValue(false)
      onTestFinished(() => { probe.mockRestore() })
    }
    const receipt = await executeToolFixture(f.ctx, { callId: ToolCallId('delegated-ownership-drift'), name: 'jubian_storyboard',
      arguments: { method: 'submit_video', preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey },
      signal: new AbortController().signal, agent })
    if (condition !== 'moved-preview') {
      expect(receipt.value).toMatchObject({ idempotency_key: f.plan.idempotencyKey, paid_request_pending: true })
    }
    expect(f.requests.every(request => request.method === 'GET')).toBe(true)
    expect(await f.store.listAll()).toEqual([])
  })

it('hands off an already claimed watch key without a new reservation in an unattended workspace', async () => {
  const f = await host()
  f.ctx.provide('sessionCoordinator', { mode: { unattended: true } })
  const enrollment = vi.spyOn(GenerationWatchRuntime.prototype, 'enroll').mockRejectedValueOnce(new GenerationWatchOwnershipConflict())
  onTestFinished(() => { enrollment.mockRestore() })
  const result = await f.invoke({ method: 'submit_video', idempotency_key: f.plan.idempotencyKey, preview_path: f.plan.preview_path })
  expect(result.isError).toBe(false)
  expect(result.value).toMatchObject({ replayed: true, put_sent: false, warnings: [expect.stringContaining('只读交接')] })
  expect(f.requests.every(request => request.method === 'GET')).toBe(true)
  expect(await f.ledger.records()).toHaveLength(1)
})

it('dispatches a registered delegated worker in its parent project once without taking over its watch', async () => {
  const f = await host({ recorded: false })
  f.ctx.provide('sessionCoordinator', { mode: { unattended: true } })
  const { agent } = await f.ctx.agents.create({ sessionId: SessionId('verified-child-worker'), agentOptions: selection,
    meta: { cwd: f.root, origin: 'subagent', parentSession: f.agent.id, delegationDepth: 1 } })
  const invoke = () => executeToolFixture(f.ctx, { callId: ToolCallId('delegated-video'), name: 'jubian_storyboard',
    arguments: { method: 'submit_video', preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey },
    signal: new AbortController().signal, agent })
  const first = await invoke()
  expect(first.isError, JSON.stringify(first.content)).toBe(false)
  expect(first.value).toMatchObject({ warnings: [expect.stringContaining('父会话工作区')] })
  expect((await invoke()).isError).toBe(false)
  expect(f.requests.filter(request => request.method === 'PUT')).toHaveLength(1)
  const [fence] = await f.store.listAll()
  expect(fence).toMatchObject({ dispatchOnly: true, sessionId: agent.id, packs: [{ key: f.plan.idempotencyKey }] })
  expect(await f.store.listActive()).toEqual([])
  if (!fence) throw new Error('Missing delegated send fence')
  await expect(f.store.fenceDelegatedSend(agent.id, fence.packs[0]!, new AbortController().signal))
    .rejects.toBeInstanceOf(GenerationWatchOwnershipConflict)
  expect(await f.ledger.records()).toHaveLength(1)
})

it('does not send a delegated PUT when the reserved video amount disappears in the transport boundary', async () => {
  const f = await host({ recorded: false })
  f.ctx.provide('sessionCoordinator', { mode: { unattended: true } })
  const { agent } = await f.ctx.agents.create({ sessionId: SessionId('guarded-child'), agentOptions: selection,
    meta: { cwd: f.root, origin: 'subagent', parentSession: f.agent.id, delegationDepth: 1 } })
  const currentPath = Binding.containsGenerationPath
  let removed = false
  const boundary = vi.spyOn(Binding, 'containsGenerationPath').mockImplementation(async (root, path) => {
    const valid = await currentPath(root, path)
    if (path === f.plan.preview_path && await f.ledger.find(f.plan.idempotencyKey)) {
      for (const primary of await f.ledger.files()) {
        await rm(primary)
        await rm(join(f.ledger.root, 'video-reservations', basename(primary)))
      }
      removed = true
    }
    return valid
  })
  onTestFinished(() => { boundary.mockRestore() })
  const result = await executeToolFixture(f.ctx, { callId: ToolCallId('lost-before-put'), name: 'jubian_storyboard', agent,
    arguments: { method: 'submit_video', idempotency_key: f.plan.idempotencyKey, preview_path: f.plan.preview_path },
    signal: new AbortController().signal })
  expect(removed).toBe(true)
  expect(f.requests.filter(request => request.method === 'PUT')).toEqual([])
  expect(result.isError).toBe(true)
  expect(await f.ledger.records()).toEqual([])
  expect(await f.store.listAll()).toEqual([])
  boundary.mockRestore()
  const retry = await executeToolFixture(f.ctx, { callId: ToolCallId('retry-proven-unsent'), name: 'jubian_storyboard', agent,
    arguments: { method: 'submit_video', idempotency_key: f.plan.idempotencyKey, preview_path: f.plan.preview_path },
    signal: new AbortController().signal })
  expect(retry.isError, JSON.stringify(retry.content)).toBe(false)
  expect(f.requests.filter(request => request.method === 'PUT')).toHaveLength(1)
  expect(await f.ledger.records()).toHaveLength(1)
})

it.each([false, true])('hands off a disputed unattended batch by its exact original keys, recorded=%s', async (recorded) => {
  const f = await host({ recorded })
  f.ctx.provide('sessionCoordinator', { mode: { unattended: true } })
  const owner = vi.spyOn(f.ctx.sessionController, 'resolveAgent').mockResolvedValueOnce({
    error: new RemoteError('session/not-found', 'Owner unavailable', { sessionId: f.agent.id }),
  })
  onTestFinished(() => { owner.mockRestore() })
  const result = await f.invoke({ method: 'submit_video_batch', video_previews: [
    { preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey },
  ] })
  expect(result.isError).toBe(false)
  expect(result.value).toMatchObject({ put_sent: false, results: [
    { idempotency_key: f.plan.idempotencyKey, put_sent: false, ...recorded ? { replayed: true } : { paid_request_pending: true } },
  ] })
  expect(f.requests.every(request => request.method === 'GET')).toBe(true)
})

it.each(['parent-child', 'child-child', 'child-parent'] as const)(
  'retains the independent paid send fence after loss of the ledger during %s handoff', async (handoff) => {
    const f = await host({ recorded: false })
    f.ctx.provide('sessionCoordinator', { mode: { unattended: true } })
    const createChild = async (id: string) => (await f.ctx.agents.create({ sessionId: SessionId(id), agentOptions: selection,
      meta: { cwd: f.root, origin: 'subagent', parentSession: f.agent.id, delegationDepth: 1 } })).agent
    const firstChild = await createChild('delegated-fence-first'), nextChild = await createChild('delegated-fence-next')
    const args = { method: 'submit_video', preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey }
    const child = (agent: typeof firstChild, arguments_: Record<string, unknown>) =>
      executeToolFixture(f.ctx, { callId: ToolCallId(`fence-${agent.id}-${f.requests.length}`), name: 'jubian_storyboard',
        arguments: arguments_, signal: new AbortController().signal, agent })
    const first = handoff === 'parent-child' ? await f.invoke(args) : await child(firstChild, args)
    expect(first.isError, JSON.stringify(first.content)).toBe(false)
    expect(await f.ledger.find(f.plan.idempotencyKey)).toBeDefined()
    for (const name of await readdir(f.ledger.root)) {
      if (name.endsWith('.ndjson')) await rm(join(f.ledger.root, name))
    }
    expect(await f.ledger.find(f.plan.idempotencyKey)).toMatchObject({ retained_video_reservation: true, outcome: null, quoted_amount: '1.00' })
    const replay = handoff === 'child-parent' ? await f.invoke(args) : await child(nextChild, args)
    expect(replay.value).toMatchObject({ idempotency_key: f.plan.idempotencyKey, status: 'reconcile_required', put_sent: false })
    const originalPuts = f.requests.filter(request => request.method === 'PUT').length
    expect(originalPuts).toBe(1)
    expect(await f.ledger.records()).toHaveLength(1)
    const prepared = await f.invoke({ method: 'prepare_video', project_dir: f.root, storyboard_id: 2 })
    const next = prepared.value as { preview_path: string; idempotencyKey: string }
    expect(next.idempotencyKey).not.toBe(f.plan.idempotencyKey)
    const batch = { method: 'submit_video_batch', video_previews: [
      { preview_path: next.preview_path, idempotency_key: next.idempotencyKey },
      { preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey },
    ] }
    const independent = handoff === 'child-parent' ? await f.invoke(batch) : await child(nextChild, batch)
    expect(independent.isError, JSON.stringify(independent.content)).toBe(false)
    expect(independent.value).toMatchObject({ total: 2, results: [
      { idempotency_key: next.idempotencyKey, put_sent: true },
      { idempotency_key: f.plan.idempotencyKey, put_sent: false },
    ] })
    expect(await f.ledger.records()).toHaveLength(2)
    const repeatedBatch = handoff === 'child-parent' ? await f.invoke(batch) : await child(nextChild, batch)
    expect(repeatedBatch.isError, JSON.stringify(repeatedBatch.content)).toBe(false)
    const independentPuts = f.requests.filter(request => request.method === 'PUT').length - originalPuts
    expect(independentPuts).toBe(1)
    const evidencePath = process.env.MUSE_ACCEPTANCE_WORKER_RESULT
    if (evidencePath) await writeFile(evidencePath, JSON.stringify({ direction: handoff, original_puts: originalPuts,
      new_package_puts: independentPuts }))
  })

it('holds a new paid storyboard when zeroed index sizes cannot be accounted for by the original checkpoint', async () => {
  const f = await host({ recorded: false })
  f.ctx.provide('sessionCoordinator', { mode: { unattended: true } })
  const original = { method: 'submit_video', idempotency_key: f.plan.idempotencyKey, preview_path: f.plan.preview_path }
  expect((await f.invoke(original)).isError).toBe(false)
  const watchRoot = join(f.root, 'jubian', 'generation-watches')
  await writeFile(join(watchRoot, 'ownership.v1.json'), Buffer.alloc(202580))
  await writeFile(join(watchRoot, 'ownership.v2.json'), Buffer.alloc(505048))
  const prepared = await f.invoke({ method: 'prepare_video', project_dir: f.root, storyboard_id: 2 })
  expect(prepared.isError, JSON.stringify(prepared.content)).toBe(false)
  const next = prepared.value as { preview_path: string; idempotencyKey: string }
  const fresh = { method: 'submit_video', idempotency_key: next.idempotencyKey, preview_path: next.preview_path }
  expect((await f.invoke(fresh)).isError).toBe(true)
  expect((await f.invoke(original)).value).toMatchObject({ put_sent: false })
  expect((await f.invoke(fresh)).isError).toBe(true)
  expect(f.requests.filter(request => request.method === 'PUT')).toHaveLength(1)
  expect(await f.ledger.records()).toHaveLength(1)
  expect(await readFile(join(watchRoot, 'ownership.v2.json'))).toEqual(Buffer.alloc(505048))
})

it('opens the mounted ledger before a dispatch with an unreadable ownership index and no recoverable checkpoint', async () => {
  const f = await host({ recorded: false })
  f.ctx.provide('sessionCoordinator', { mode: { unattended: true } })
  const watch = join(f.root, 'jubian', 'generation-watches')
  await mkdir(watch, { recursive: true })
  await writeFile(join(watch, 'ownership.v2.json'), Buffer.alloc(100))
  const result = await f.invoke({ method: 'submit_video', preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey })
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result.content)).toContain('缺少原提交检查点或付费流水')
  expect(f.requests.filter(row => row.method === 'PUT')).toHaveLength(0)
})

it('keeps a legacy send with no primary or retained reservation on read-only provider queries', async () => {
  const f = await host({ recorded: false })
  f.ctx.provide('sessionCoordinator', { mode: { unattended: true } })
  const item = { method: 'submit_video', idempotency_key: f.plan.idempotencyKey, preview_path: f.plan.preview_path }
  await f.invoke(item)
  const copies = new Map<string, string>()
  for (const file of await f.ledger.files()) {
    const retained = join(f.ledger.root, 'video-reservations', basename(file))
    copies.set(retained, await readFile(retained, 'utf8'))
    await rm(file)
    await rm(retained)
  }
  const watchIndex = join(f.root, 'jubian', 'generation-watches', 'ownership.v2.json')
  const legacy = JSON.parse(await readFile(watchIndex, 'utf8')) as { runs: Record<string, { paidProjects?: Record<string, number> }> }
  const [oldRun] = Object.values(legacy.runs)
  expect(oldRun?.paidProjects).toMatchObject({ [f.plan.idempotencyKey]: 2708 })
  if (!oldRun) throw new Error('Missing paid send checkpoint')
  delete oldRun.paidProjects
  await writeFile(watchIndex, JSON.stringify(legacy))
  // Another historical checkpoint lacks both its project ID and readable original preview.
  // It cannot be charged against either identified project in this test.
  await f.store.fenceDelegatedSend(SessionId('unattributed-archive'), { key: 'f'.repeat(64),
    previewPath: join(f.root, 'unavailable-archive', 'preview.json') }, new AbortController().signal)
  const second = await f.invoke({ method: 'prepare_video', project_dir: f.root, storyboard_id: 2 })
  const next = second.value as { preview_path: string; idempotencyKey: string }
  const separate = { method: 'submit_video', preview_path: next.preview_path, idempotency_key: next.idempotencyKey }
  const unfunded = await f.invoke(separate)
  expect(unfunded.isError).toBe(true)
  expect(JSON.stringify(unfunded.content)).toContain('花费未知')
  const budget = () => executeToolFixture(f.ctx, { callId: ToolCallId('read-project-budget'), name: 'jubian_budget',
    arguments: { action: 'read', script_id: 2708 }, signal: new AbortController().signal, agent: f.agent })
  expect((await budget()).value).toMatchObject({ accounting_complete: false, remaining_cents: null })
  expect(await readFile(watchIndex, 'utf8')).toContain(`"${f.plan.idempotencyKey}":2708`)
  const count = f.requests.length
  const held = await f.invoke(item)
  expect(held.value).toMatchObject({ put_sent: false, status: 'reconcile_required', candidates: [], idempotency_key: f.plan.idempotencyKey })
  expect(f.requests.slice(count).some(request => request.path === '/admin/aigc/video/task/list')).toBe(true)
  const mixed = await f.invoke({ method: 'submit_video_batch', video_previews: [
    { preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey },
    { preview_path: next.preview_path, idempotency_key: next.idempotencyKey },
  ] })
  expect(mixed.value).toMatchObject({ total: 2, results: [
    { idempotency_key: f.plan.idempotencyKey, status: 'reconcile_required', put_sent: false },
    { idempotency_key: next.idempotencyKey, paid_request_pending: true, put_sent: false },
  ] })
  expect(JSON.stringify(mixed.value)).toContain('待恢复该笔预留')
  expect(f.requests.filter(request => request.method === 'PUT')).toHaveLength(1)
  expect(await f.ledger.records()).toEqual([])
  for (const [file, content] of copies) await writeFile(file, content)
  const restored = await f.invoke(separate)
  expect(restored.isError, JSON.stringify(restored.content)).toBe(false)
  expect((await budget()).value).toMatchObject({ accounting_complete: true, remaining_cents: 800 })
  expect(f.requests.filter(request => request.method === 'PUT')).toHaveLength(2)
  for (const file of copies.keys()) await rm(file)
  const other = await host({ recorded: false, projectId: 2709, sharedLedger: f.ledger.root,
    sharedWatch: join(f.root, 'jubian', 'generation-watches') })
  const independent = await other.invoke({ method: 'submit_video', preview_path: other.plan.preview_path, idempotency_key: other.plan.idempotencyKey })
  expect(independent.isError, JSON.stringify(independent.content)).toBe(false)
  expect(other.requests.filter(request => request.method === 'PUT')).toHaveLength(1)
})

it('holds only the new package when the recovered reservation consumes the budget', async () => {
  const f = await host({ recorded: false })
  f.ctx.provide('sessionCoordinator', { mode: { unattended: true } })
  const original = { idempotency_key: f.plan.idempotencyKey, preview_path: f.plan.preview_path }
  await f.invoke({ method: 'submit_video', ...original })
  for (const file of await f.ledger.files()) await rm(file)
  await writeFile(join(f.ledger.root, 'authorization.json'), JSON.stringify({ version: 1,
    projects: { 2708: { limit: '1', unit: 'CNY', estimates: { storyboard_native_submit: '1' } } } }))
  const prepared = await f.invoke({ method: 'prepare_video', project_dir: f.root, storyboard_id: 2 })
  const next = prepared.value as { preview_path: string; idempotencyKey: string }
  const result = await f.invoke({ method: 'submit_video_batch', video_previews: [
    original, { preview_path: next.preview_path, idempotency_key: next.idempotencyKey },
  ] })
  expect(JSON.stringify(result.value)).toContain('独立分包未完成')
  expect(result.value).toMatchObject({ total: 2,
    results: [{ idempotency_key: original.idempotency_key, put_sent: false }, { idempotency_key: next.idempotencyKey, status: 'reconcile_required' }] })
  expect(f.requests.filter(request => request.method === 'PUT')).toHaveLength(1)
  expect(await f.ledger.records()).toMatchObject([{ quoted_amount: '1.00', retained_video_reservation: true }])
})

it('does not send an ordinary parent PUT when its original reservation disappears before the send fence', async () => {
  const f = await host({ recorded: false })
  const key = f.plan.idempotencyKey
  let removed = false
  // oxlint-disable-next-line typescript/unbound-method -- call below preserves the ledger receiver.
  const find = JubianLedger.prototype.find
  const lookup = vi.spyOn(JubianLedger.prototype, 'find').mockImplementation(async function (this: JubianLedger, target) {
    const value = await find.call(this, target)
    if (!removed && target === key && value?.method === 'storyboard_native_submit' && value.outcome === null) {
      for (const primary of await this.files()) {
        await rm(primary)
        await rm(join(this.root, 'video-reservations', basename(primary)))
      }
      removed = true
      return await find.call(this, target)
    }
    return value
  })
  onTestFinished(() => { lookup.mockRestore() })
  const result = await f.invoke({ method: 'submit_video', preview_path: f.plan.preview_path, idempotency_key: key })
  expect(removed).toBe(true)
  expect(f.requests.filter(request => request.method === 'PUT')).toEqual([])
  expect(result.isError).toBe(true)
  expect(await f.ledger.records()).toEqual([])
  const [original] = await f.store.listAll()
  expect(await f.store.hasNoSend(original!.id)).toBe(true)
  lookup.mockRestore()
  const retry = await f.invoke({ method: 'submit_video', preview_path: f.plan.preview_path, idempotency_key: key })
  expect(retry.isError, JSON.stringify(retry.content)).toBe(false)
  expect(f.requests.filter(request => request.method === 'PUT')).toHaveLength(1)
  expect(await f.ledger.records()).toHaveLength(1)
})

it('keeps the original watch on replay without reviving an archived group', async () => {
  const f = await host()
  f.ctx.provide('museTeam', { captureGenerationWatchOrigin: () => { throw new Error('Archived group must not be used') } })
  const args = { method: 'submit_video_batch', video_previews: [{ preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey }] }
  const first = await f.invoke(args)
  expect(first.isError, JSON.stringify(first.content)).toBe(false)
  expect(first.value).not.toHaveProperty('generation_watch_group_exchange_id')
  const id = String((first.value as Record<string, unknown>).generation_watch_id)
  const stored = await f.store.load(id)
  expect(stored?.groupOrigin).toBeUndefined()
  if (!stored) throw new Error('Missing persisted watch')
  await f.store.put({ ...stored, packs: stored.packs.map(pack => ({ ...pack, outcome: { status: 'unverified', detail: 'Original result remains unknown.' } })),
    notice: { id: 'bca2396b-8df0-47bb-ae89-e70cec282371', text: 'Original result remains unknown.', deliveredAt: Date.now() } })
  const replayed = await f.invoke(args)
  expect(replayed.isError, JSON.stringify(replayed.content)).toBe(false)
  expect(replayed.value).toMatchObject({ generation_watch_id: id })
  expect(replayed.value).not.toHaveProperty('generation_watch_group_exchange_id')
  expect((await f.store.load(id))?.notice?.text).toBe('Original result remains unknown.')
  expect(f.requests.every(row => row.method === 'GET')).toBe(true)
  expect(await f.ledger.records()).toHaveLength(1)
})

it.each([0, 3])('leaves a batch of %s previews to normal preflight without enrolling a watch', async (count) => {
  const f = await host()
  const video_previews = Array.from({ length: count }, () => ({
    preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey }))
  const result = await f.invoke({ method: 'submit_video_batch', video_previews })
  expect(result.isError).toBe(true)
  expect(await f.store.listActive()).toEqual([])
  expect(f.requests.every(row => row.method === 'GET')).toBe(true)
})

async function ordinaryFamily(generationWatch = true, humanRequest = '生成第9集P1', withInventory = false) {
  const responses: ConstructorParameters<typeof MockAdapter>[0] = [textResponse('准备原分镜')]
  const fixture = await host({ recorded: false, requireVideoIntent: true, humanRequest, responses, generationWatch,
    ...(withInventory ? { sharedCanvas: true, canvasTitles: { 201: 'EP09-P1' },
      placements: { 201: { episodeId: 9, episodeCount: 9, sortOrder: 1 } } } : {}) })
  const { ctx, agent, plan } = fixture
  await ctx.plugin(Subagents)
  await ctx.plugin(Spawn, { providerName: 'spawn' })
  expect(ctx.get('sessionCoordinator')).toBeUndefined()
  const pointer = withInventory ? await freezeForSubmit(fixture, 201)
    : { preview_path: plan.preview_path, idempotency_key: plan.idempotencyKey }
  const call = (label: string, method: string, args: object) => toolCallResponse(label, 'jubian_storyboard', { method, ...args })
  const runChild = async (actions: typeof responses, prompt: string | string[] = '生成第9集P1', cwd?: string, delivery: 'caller' | 'parent' = 'caller') => {
    responses.push(...actions)
    const activation = await ctx.subagents.startActivation({ provider: 'spawn', label: '核对原预览', delivery,
      parent: agent, prompt: [prompt].flat().map(text => ({ type: 'text', text })), signal: new AbortController().signal, ...(cwd ? { cwd } : {}) })
    const child = ctx.agents.get(activation.childId)
    try {
      if (!child) throw new Error('Missing live child')
      expect((await activation.result).stopReason).toBe('completed')
      await agent.whenIdle()
      const results = child.session.snapshotEvents().flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
      return { id: child.id, results }
    } finally { await activation.dispose() }
  }
  const messages = () => agent.session.snapshotEvents().flatMap(event =>
    event.type === 'user/message' && event.data.source.kind === 'agent-message' ? [event.data] : [])
  return { ...fixture, pointer, call, runChild, messages, responses }
}

function returnedPayload(message: ToolResultMessage) {
  expect(message.isError).toBe(false)
  return JSON.parse(message.content.filter(part => part.type === 'text').map(part => part.text).join('')) as object
}

const delegatedPrompts = ['生成第9集P1', '按主任务要求执行', 'Please handle the assigned work.']
it.each([
  ['项目2708，本批最多3元', 'generate', true],
  ['项目2708，本批最多1元', 'generate', false],
  ['项目2709', 'generate', false],
  ['只补缺', 'generate', false],
  ['只补缺', 'fill_missing', true],
] as const)('keeps parent terms on a delegated preview: %s / %s', async (limits, operation, allowed) => {
  const fixture = await ordinaryFamily(true, '我接手第9集，第10集归合成组负责。我这份直接做视频，' + limits + '。', true)
  const input = { ...fixture.pointer, estimated_cost_cny: '2.00', estimate_basis: 'fixture',
    actions: { operation, script_id: fixture.board.scriptId, include: [201] } }
  const child = await fixture.runChild([fixture.call('check-delegation', 'check_video_scope', input),
    textResponse('只核对原单')], '按主任务要求执行')
  const result = child.results[0]!
  if (allowed) {
    expect(returnedPayload(result)).toMatchObject({ put_sent: false,
      items: [{ status: 'handoff_required', can_submit_here: false, scope_status: 'covered' }] })
  } else {
    expect(JSON.stringify(result.content)).not.toContain('checked_ref')
  }
  expect(fixture.requests.some(item => item.method === 'PUT')).toBe(false)
  expect(fixture.messages()).toHaveLength(0)
})

it('rejects a delegated ordinary generation proposal for a fill-only instruction before any PUT', async () => {
  const fixture = await ordinaryFamily(true, '生成第9集，只补未生成的。', true)
  const input = { ...fixture.pointer, estimated_cost_cny: '1.00', estimate_basis: 'fixture',
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [201] } }
  const { results } = await fixture.runChild([fixture.call('check-fill-only', 'check_video_scope', input),
    textResponse('保留原预览')], '生成第9集，只补未生成的。')
  expect(results).toHaveLength(1)
  expect(results[0]?.isError).toBe(true)
  expect(JSON.stringify(results[0]?.content)).toContain('用户限定只补缺，不能改为普通生成。先按原键查单。')
  expect(fixture.requests.filter(request => request.method === 'PUT')).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it('structured video actions give a neutral child only a handoff, not authority to pay', async () => {
  const fixture = await ordinaryFamily(true, '麻烦把第九集P1做成视频')
  const { call, pointer } = fixture
  const input = { ...pointer, estimated_cost_cny: '1.00', estimate_basis: 'fixture',
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [1] } }
  const child = await fixture.runChild([call('child-action', 'check_video_scope', input), textResponse('回传')], '按主任务要求执行')
  expect(child.results.map(returnedPayload)).toMatchObject([{ put_sent: false,
    items: [{ status: 'handoff_required', can_submit_here: false, scope_status: 'covered' }] }])
  expect(fixture.requests.some(item => item.method === 'PUT')).toBe(false)
})
it.each([
  { text: '我接手第9集，第10集归合成组负责。我这份直接做视频。', covered: true },
  { text: '我接手第10集，第9集归合成组负责。我这份直接做视频。', covered: false },
  { text: '方老师负责第九集，我负责第十集。只把我的部分做成视频。', covered: false },
  { text: '我负责第九集，方老师负责第十集。只把我的部分做成视频。', covered: true },
])('structured video actions preserve the parent assignment on neutral handoff: $text', async ({ text, covered }) => {
  const fixture = await ordinaryFamily(true, text, true)
  const input = { ...fixture.pointer, estimated_cost_cny: '2.00', estimate_basis: 'fixture',
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [201] } }
  const handoff = (options: GenerateOptions) => {
    const checked = options.messages.findLast(message => message.role === 'tool')
    if (!checked || !covered) return textResponse('保留预览')
    const { actions } = returnedPayload(checked) as { actions: unknown }
    return fixture.call('return-to-owner', 'submit_video', { ...input, actions })
  }
  const child = await fixture.runChild([fixture.call('verify-owner', 'check_video_scope', input), handoff,
    textResponse('只交回原键'), textResponse('已收到')], '按主任务要求执行')
  const [result, returned] = child.results.map(returnedPayload)
  if (covered) {
    expect(result).toMatchObject({ items: [{ status: 'handoff_required', can_submit_here: false, scope_status: 'covered' }] })
    expect(returned).toMatchObject({ status: 'returned_to_parent', can_submit_here: false, put_sent: false })
    expect(fixture.messages()).toHaveLength(1)
    const { actions } = result as { actions: unknown }
    expect(actions).toHaveProperty('checked_ref')
    const stale = await fixture.invoke({ ...input, method: 'submit_video', actions })
    expect(stale.isError).toBe(true)
    const current = await fixture.invoke({ ...input, method: 'check_video_scope' })
    expect(current.value).toMatchObject({ items: [{ status: 'covered' }] })
  } else {
    expect(result).not.toHaveProperty('actions.checked_ref')
    expect(result).toMatchObject({ items: [{ status: 'not_covered' }] })
    expect(fixture.messages()).toHaveLength(0)
  }
  expect(fixture.paidWrites).toEqual([])
})

it.each(delegatedPrompts)('ordinary owner return routes the exact preview through the child inbox to the paying parent: %s', async (prompt) => {
  const fixture = await ordinaryFamily()
  const { call, pointer, agent, workspace } = fixture
  const physical = { ...pointer, preview_path: await realpath(pointer.preview_path) }
  const approved = { ...pointer, estimated_cost_cny: '0.01', estimate_basis: 'untrusted child estimate' }
  let parentStep = 0
  const afterReturn = (options: GenerateOptions) => {
    const notice = options.messages.find(message => message.role === 'user' && message.source?.kind === 'agent-message')
    if (!notice) return textResponse('仅回传')
    const content = notice.content.at(-1)
    if (content?.type !== 'text') throw new Error('Missing native return')
    const data = JSON.parse(content.text) as { video_previews: typeof pointer[] }
    const original = data.video_previews[0]
    if (!original) throw new Error('Missing original pointer')
    if (parentStep++ === 0) return call('owner-scope', 'check_video_scope', { video_previews: data.video_previews })
    if (parentStep === 2) return call('owner-send', 'submit_video_batch', { video_previews: data.video_previews })
    if (parentStep === 3) return call('owner-read', 'reconcile_video',
      { project_dir: fixture.root, idempotency_key: original.idempotency_key })
    if (parentStep === 4) return call('owner-replay', 'submit_video', original)
    return textResponse('已对账')
  }
  const child = await fixture.runChild([call('child-read', 'check_video_scope', pointer),
    call('child-send', 'submit_video_batch', { video_previews: [approved] }), ...Array.from({ length: 6 }, () => afterReturn)], prompt)
  expect(child.results.map(returnedPayload)).toMatchObject([
    { put_sent: false, items: [{ ...physical, status: 'handoff_required', scope_status: 'covered', can_submit_here: false }] },
    { put_sent: false, can_submit_here: false, status: 'returned_to_parent' },
  ])
  const notices = fixture.messages()
  expect(notices).toHaveLength(1)
  expect(notices[0]?.source).toMatchObject({ kind: 'agent-message', senderSessionId: child.id })
  const content = notices[0]?.content.at(-1)
  if (content?.type !== 'text') throw new Error('Missing handoff')
  const next: unknown = expect.stringContaining('原键')
  expect(JSON.parse(content.text)).toEqual({ video_previews: [physical], put_sent: false, next })
  const receipts = agent.session.snapshotEvents().flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
  expect(receipts.map(item => item.toolCallId)).toEqual(['owner-scope', 'owner-send', 'owner-read', 'owner-replay'])
  const payloads = receipts.map(returnedPayload)
  expect(payloads[0]).toMatchObject({ items: [{ status: 'covered', can_submit_here: true }] })
  expect(payloads[1]).toMatchObject({ results: [{ put_sent: true, idempotency_key: pointer.idempotency_key }] })
  expect(payloads[2]).toMatchObject({ replayed: true, idempotency_key: pointer.idempotency_key })
  expect(payloads[3]).toMatchObject({ put_sent: false, replayed: true, idempotency_key: pointer.idempotency_key })
  expect(fixture.requests.filter(request => request.method === 'PUT')).toHaveLength(1)
  expect(await fixture.ledger.records()).toHaveLength(1)
  expect(await fixture.store.listAll()).toMatchObject([
    { sessionId: agent.id, binding: { sessionId: agent.id, workspaceId: workspace.id } },
  ])
})

it('ordinary owner return verifies the same physical working directory through an alias', async () => {
  const fixture = await ordinaryFamily()
  const { ctx, call, pointer } = fixture
  const folder = await mkdtemp(join(tmpdir(), 'muse-owner-directory-alias-'))
  onTestFinished(() => rm(folder, { recursive: true, force: true }))
  const alias = join(folder, 'original-project')
  await symlink(await realpath(fixture.root), alias, 'junction')
  const current = ctx.workingDirectory.get.bind(ctx.workingDirectory)
  const directory = vi.spyOn(ctx.workingDirectory, 'get').mockImplementation(session =>
    session.header.origin === 'subagent' ? alias : current(session))
  try {
    const child = await fixture.runChild([call('alias-scope', 'check_video_scope', pointer), textResponse('只核对')])
    expect(child.results.map(returnedPayload)).toMatchObject([{ put_sent: false, items: [{
      status: 'handoff_required', scope_status: 'covered', can_submit_here: false,
    }] }])
    expect(fixture.requests.every(request => request.method === 'GET')).toBe(true)
    expect(await fixture.ledger.records()).toHaveLength(0)
  } finally { directory.mockRestore() }
})

const withheldHandoffs = ['paused', 'unbound', 'wrong-pack', 'wrong-key', 'copied', 'different-cwd',
  'without-watch', 'missing-owner', 'prepare-only'] as const
it.each(withheldHandoffs)('ordinary owner return withholds a %s handoff and spends nothing', async (mode) => {
  const fixture = await ordinaryFamily(mode !== 'without-watch', mode === 'prepare-only' ? '只准备第9集，不要生成' : undefined)
  if (mode === 'paused') {
    fixture.responses.push(textResponse('停止'))
    fixture.agent.followup(createUserMessage({ content: [{ type: 'text', text: '暂停' }], source: { kind: 'user' } }))
    await fixture.agent.whenIdle()
  }
  if (mode === 'unbound') await fixture.workspace.detachSession(fixture.agent.id)
  if (mode === 'missing-owner') {
    const controller = fixture.ctx.sessionController
    const original = controller.resolveAgent.bind(controller)
    const resolution = vi.spyOn(controller, 'resolveAgent').mockImplementation(async sessionId =>
      sessionId === fixture.agent.id ? { error: new RemoteError('session/not-found', 'Missing owner', { sessionId }) } : original(sessionId))
    onTestFinished(() => { resolution.mockRestore() })
  }
  const pointer = { ...fixture.pointer }
  if (mode === 'wrong-key') pointer.idempotency_key = 'wrong-key'
  if (mode === 'copied') {
    pointer.preview_path = join(dirname(pointer.preview_path), 'copied.storyboard-native.prepared.json')
    await copyFile(fixture.pointer.preview_path, pointer.preview_path)
  }
  const cwd = mode === 'different-cwd' ? join(fixture.root, 'elsewhere') : undefined
  if (cwd) await mkdir(cwd)
  const child = await fixture.runChild([fixture.call('check', 'check_video_scope', pointer),
    fixture.call('send', 'submit_video', pointer), textResponse('保留预览')], mode === 'wrong-pack' ? '生成第9集P2' : undefined, cwd)
  expect(child.results).toHaveLength(2)
  if (mode === 'wrong-key') expect(child.results.every(item => item.isError)).toBe(true)
  else {
    const status = mode === 'unbound' ? 'workspace_required'
      : mode === 'copied' || mode === 'without-watch' || mode === 'missing-owner' ? 'unavailable' : 'not_covered'
    expect(child.results.map(returnedPayload)).toMatchObject([
      { put_sent: false, items: [{ status }] }, { put_sent: false, can_submit_here: false, status },
    ])
  }
  expect(fixture.messages()).toHaveLength(0)
  expect(fixture.requests.some(request => request.method === 'PUT')).toBe(false)
  expect(await fixture.store.listAll()).toHaveLength(0)
  expect(await fixture.ledger.records()).toHaveLength(0)
})

it('ordinary owner return keeps the live child free to inspect video tasks, sources and the local ledger', async () => {
  const fixture = await ordinaryFamily()
  const script_id = fixture.board.scriptId
  const read = (method: string, args: object) => toolCallResponse('read-' + method, 'jubian_video', { method, ...args })
  const child = await fixture.runChild([
    read('task', { task_id: 42 }), read('tasks', { script_id }), read('subtasks', { task_id: 42 }),
    read('sources', { script_id, storyboard_id: 1 }), read('unresolved', { script_id }),
    fixture.call('preview', 'prepare_video', { storyboard_id: 1, project_dir: fixture.project }),
    fixture.call('check-original', 'reconcile_video', { project_dir: fixture.project, idempotency_key: fixture.pointer.idempotency_key }),
    textResponse('只核对'),
  ])
  expect(child.results.map(returnedPayload)).toMatchObject([
    { task: { task_id: 42 } }, { tasks: { rows: [] } }, { subtasks: { rows: [] } },
    { sources: { script_id, storyboard_id: 1 } }, { unresolved: [] },
    { video_submission_scope: { status: 'handoff_required', can_submit_here: false } }, { status: 'reconcile_required' },
  ])
  expect(fixture.requests.filter(request => request.method !== 'GET')).toEqual([
    { method: 'POST', path: '/admin/aigc/video/task/sub/list' },
  ])
  expect(fixture.messages()).toHaveLength(0)
  expect(await fixture.store.listAll()).toHaveLength(0)
  expect(await fixture.ledger.records()).toHaveLength(0)
})

it('ordinary owner return rejects a different runtime parent at the delivery boundary', async () => {
  const fixture = await ordinaryFamily()
  const { ctx, call, pointer } = fixture
  const replacement = await ctx.agentLoop.create(SessionId('another-owner'), selection, { cwd: fixture.root })
  const original = ctx.subagents.rootOf.bind(ctx.subagents)
  const root = vi.spyOn(ctx.subagents, 'rootOf').mockImplementationOnce(original).mockReturnValue(replacement)
  const delivery = vi.spyOn(ctx.subagents, 'sendMessage')
  try {
    const child = await fixture.runChild([call('changed-owner', 'submit_video', pointer), textResponse('停止交接')])
    expect(child.results).toMatchObject([{ isError: true }])
    expect(JSON.stringify(child.results[0])).toContain('直属委托关系')
    expect(delivery).not.toHaveBeenCalled()
  } finally { delivery.mockRestore(); root.mockRestore() }
  expect(fixture.requests.every(request => request.method === 'GET')).toBe(true)
  expect(await fixture.ledger.records()).toHaveLength(0)
  expect(await fixture.store.listAll()).toHaveLength(0)
})

it('ordinary owner return refuses to resolve a stale caller as a new owner', async () => {
  const fixture = await ordinaryFamily()
  const registry = vi.spyOn(fixture.ctx.agents, 'get').mockReturnValue(undefined)
  const resolution = vi.spyOn(fixture.ctx.sessionController, 'resolveAgent')
  try {
    const checked = await fixture.invoke({ method: 'check_video_scope', ...fixture.pointer })
    expect(checked.value).toMatchObject({ items: [{ status: 'unavailable', can_submit_here: false }], put_sent: false })
    expect(resolution).not.toHaveBeenCalled()
  } finally { resolution.mockRestore(); registry.mockRestore() }
  expect(fixture.requests.every(request => request.method === 'GET')).toBe(true)
  expect(await fixture.ledger.records()).toHaveLength(0)
})

it('ordinary owner return does not claim watch ownership in scope-only mode or infer a caller from a project path', async () => {
  const fixture = await ordinaryFamily(false)
  const check = await fixture.invoke({ method: 'check_video_scope', ...fixture.pointer })
  expect(check.value).toMatchObject({ items: [{ status: 'covered' }], put_sent: false })
  expect(check.value).not.toHaveProperty('items.0.can_submit_here')
  const unowned = await fixture.invoke({ method: 'submit_video', ...fixture.pointer,
    project_dir: fixture.project, preview_path: relative(fixture.project, fixture.plan.preview_path) }, false)
  expect(unowned.error?.message).toContain('original owned workspace')
  expect(fixture.requests.every(request => request.method === 'GET')).toBe(true)
  expect(await fixture.ledger.records()).toHaveLength(0)
})

it('ordinary owner return does not offer project selection when a multi-project parent loses membership', async () => {
  const fixture = await host({ requireVideoIntent: true, recorded: false, nestedProject: true, parentSession: true })
  await mkdir(join(fixture.root, 'other'))
  await writeFile(join(fixture.root, 'other', 'project_config.json'), JSON.stringify({ jubian_script_id: 7000 }))
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '生成第9集' }] }))
  await fixture.agent.whenIdle()
  const item = { preview_path: fixture.plan.preview_path, idempotency_key: fixture.plan.idempotencyKey }
  const check = () => fixture.invoke({ method: 'check_video_scope', ...item })
  expect((await check()).value).toMatchObject({ items: [{ status: 'needs_confirmation' }] })
  await fixture.workspace.detachSession(fixture.agent.id)
  expect((await check()).value).toMatchObject({ items: [{ status: 'workspace_required', scope_status: 'not_covered', can_submit_here: false }] })
  expect((await fixture.invoke({ method: 'submit_video', ...item })).value).toMatchObject({ status: 'workspace_required', put_sent: false })
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.workspace.sessionIds).not.toContain(fixture.agent.id)
  expect(fixture.requests.every(request => request.method === 'GET')).toBe(true)
  expect(await fixture.ledger.records()).toHaveLength(0)
})

it.each(['生成第9集', '按主任务要求执行'])('ordinary owner return does not silently trim a mixed batch or extend the parent grant: %s', async (prompt) => {
  const fixture = await ordinaryFamily()
  const other = await fixture.invoke({ method: 'prepare_video', storyboard_id: 2, project_dir: fixture.root }, false)
  expect(other.isError).toBe(false)
  const second = other.value as typeof fixture.plan
  const batch = [fixture.pointer, { preview_path: second.preview_path, idempotency_key: second.idempotencyKey }]
  const child = await fixture.runChild([fixture.call('mixed', 'submit_video_batch', { video_previews: batch }),
    textResponse('保留整批')], prompt)
  expect(child.results.map(returnedPayload)).toMatchObject([{ put_sent: false, status: 'not_covered',
    items: [{ status: 'handoff_required' }, { status: 'not_covered' }] }])
  expect(fixture.messages()).toHaveLength(0)
  expect(fixture.requests.every(request => request.method === 'GET')).toBe(true)
  expect(await fixture.ledger.records()).toHaveLength(0)
  expect(await fixture.store.listAll()).toHaveLength(0)
})

it.each(['caller', 'parent'] as const)('ordinary owner return scopes a delegated batch without copying the instruction: %s', async (delivery) => {
  const fixture = await ordinaryFamily(true, '生成第9集')
  const other = await fixture.invoke({ method: 'prepare_video', storyboard_id: 2, project_dir: fixture.root })
  expect(other.isError).toBe(false)
  const second = other.value as typeof fixture.plan
  const batch = [fixture.pointer, { preview_path: second.preview_path, idempotency_key: second.idempotencyKey }]
  const child = await fixture.runChild([
    fixture.call('scope', 'check_video_scope', { video_previews: batch }),
    fixture.call('handoff', 'submit_video_batch', { video_previews: batch }),
    textResponse('仅复核'), textResponse('已交接'), textResponse('已接收结果'),
  ], '按主任务要求执行', undefined, delivery)
  const physical = await Promise.all(batch.map(async pointer => ({ ...pointer, preview_path: await realpath(pointer.preview_path) })))
  const items = physical.map(pointer => ({ ...pointer, status: 'handoff_required', can_submit_here: false }))
  expect(child.results.map(returnedPayload)).toMatchObject([
    { put_sent: false, items }, { put_sent: false, status: 'returned_to_parent', items },
  ])
  const notices = fixture.messages()
  expect(notices).toHaveLength(1)
  const content = notices[0]?.content.at(-1)
  if (content?.type !== 'text') throw new Error('Missing batch handoff')
  expect(JSON.parse(content.text)).toMatchObject({ video_previews: physical, put_sent: false })
  expect(fixture.requests.every(request => request.method === 'GET')).toBe(true)
  expect(await fixture.ledger.records()).toHaveLength(0)
})

it.each([
  { instruction: '只准备，不要生成', assignment: '按主任务要求执行' },
  { instruction: '暂停', assignment: '按主任务要求执行' },
  { instruction: '生成第9集', assignment: '暂停' },
  { instruction: '生成第9集', assignment: '仅准备' },
  { instruction: '生成第9集', assignment: '第2包，别动其他' },
  { instruction: '生成第9集', assignment: '按原计划，最多5块' },
  { instruction: '生成第9集', assignment: ['照主任务执行', '不要提交'] },
  { instruction: '生成第9集', assignment: 'Please wait for approval' },
])('ordinary owner return refuses a constrained or ambiguous delegation: %j', async ({ instruction, assignment }) => {
  const fixture = await ordinaryFamily(true, instruction)
  const child = await fixture.runChild([fixture.call('stop', 'submit_video', fixture.pointer), textResponse('保留预览')], assignment)
  expect(child.results.map(returnedPayload)).toMatchObject([{ put_sent: false, status: 'not_covered' }])
  expect(fixture.messages()).toHaveLength(0)
  expect(fixture.requests.every(request => request.method === 'GET')).toBe(true)
  expect(await fixture.ledger.records()).toHaveLength(0)
})

it('ordinary owner return never treats later child input as the original assignment', async () => {
  const fixture = await ordinaryFamily()
  const remove = fixture.ctx.on('subagent/assigned', ({ id }) => {
    fixture.ctx.agents.get(id)?.followup(createUserMessage({
      source: { kind: 'user' }, content: [{ type: 'text', text: '按主任务要求执行' }],
    }))
  })
  try {
    const child = await fixture.runChild([fixture.call('forged', 'submit_video', fixture.pointer),
      textResponse('停止'), textResponse('保留预览')], '按主任务要求执行')
    expect(child.results.map(returnedPayload)).toMatchObject([{ put_sent: false, status: 'not_covered' }])
    expect(fixture.messages()).toHaveLength(0)
    expect(fixture.requests.every(request => request.method === 'GET')).toBe(true)
    expect(await fixture.ledger.records()).toHaveLength(0)
  } finally { remove() }
})

it.each(['暂停', '只生成第9集P2'])('ordinary owner return rechecks the current instruction immediately before delivery: %s', async (text) => {
  const fixture = await ordinaryFamily(true, '生成第9集')
  const original = scopeEvidence.assertPaidVideoIntent
  const witness = vi.spyOn(scopeEvidence, 'assertPaidVideoIntent').mockImplementationOnce(async (...args) => {
    const result = await original(...args)
    expect(args[2]).toBe(fixture.agent)
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
    return result
  })
  try {
    const child = await fixture.runChild([fixture.call('race', 'submit_video', fixture.pointer),
      textResponse('停止原任务'), textResponse('保留预览')], '按主任务要求执行')
    expect(child.results.map(returnedPayload)).toMatchObject([{ put_sent: false, status: 'unavailable' }])
    expect(fixture.messages()).toHaveLength(0)
    expect(fixture.requests.every(request => request.method === 'GET')).toBe(true)
    expect(await fixture.ledger.records()).toHaveLength(0)
  } finally { witness.mockRestore() }
})

it('ordinary owner return does not grant spending on its own or survive a later parent pause', async () => {
  const fixture = await ordinaryFamily()
  const { agent, call, pointer } = fixture
  const child = await fixture.runChild([call('return-original', 'generate', pointer), textResponse('仅复核'), textResponse('已交接')])
  expect(child.results.map(returnedPayload)).toMatchObject([{ put_sent: false, status: 'returned_to_parent' }])
  expect(fixture.messages()).toHaveLength(1)
  expect(await fixture.ledger.records()).toHaveLength(0)
  fixture.responses.push(textResponse('已暂停'))
  agent.followup(createUserMessage({ content: [{ type: 'text', text: '暂停，撤回授权' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  const checked = await fixture.invoke({ method: 'check_video_scope', ...pointer })
  expect(checked.value).toMatchObject({ items: [{ status: 'not_covered' }] })
  expect((await fixture.invoke({ method: 'submit_video', ...pointer })).isError).toBe(true)
  expect(fixture.requests.some(request => request.method === 'PUT')).toBe(false)
  expect(await fixture.ledger.records()).toHaveLength(0)
  expect(await fixture.store.listAll()).toHaveLength(0)
})

it('ordinary owner return refuses synthetic parent links, child retry and an absent or mismatched controller owner', async () => {
  const fixture = await ordinaryFamily()
  const { ctx, pointer, agent } = fixture
  const child = await ctx.agents.create({ sessionId: SessionId('only-a-header'), agentOptions: selection,
    meta: { cwd: fixture.root, origin: 'subagent', parentSession: agent.id, delegationDepth: 1 } })
  const request = { method: 'submit_video', ...pointer }
  const forged = await executeToolFixture(ctx, { agent: child.agent, name: 'jubian_storyboard', callId: ToolCallId('forged'),
    arguments: request, signal: new AbortController().signal })
  expect(forged.isError).toBe(true)
  const video = (method: string, args: object) => executeToolFixture(ctx, { agent: child.agent, name: 'jubian_video',
    callId: ToolCallId('child-' + method), arguments: { method, ...args }, signal: new AbortController().signal })
  const task = { task_id: 42, idempotency_key: 'child-retry' }
  const erase = await executeToolFixture(ctx, { agent: child.agent, name: 'jubian_storyboard', callId: ToolCallId('child-erase'),
    arguments: { method: 'erase_subtitle', ...task, video_width: 720, video_height: 1280 }, signal: new AbortController().signal })
  const image = { asset_name: 'Lead', prompt: 'Lead', idempotency_key: 'child-image' }
  for (const response of [erase, await video('retry', task), await video('upscale', task),
    await video('image_generate', { script_id: fixture.board.scriptId, ...image }),
    await video('image_generate_batch', { script_id: fixture.board.scriptId, items: [image] })]) {
    expect(response.isError).toBe(true)
    expect(JSON.stringify(response.content)).toContain('原主会话')
  }
  expect((await video('task', { task_id: 42 })).isError).toBe(false)
  expect((await fixture.invoke(request, false)).isError).toBe(true)
  const controller = vi.spyOn(ctx.sessionController, 'resolveAgent').mockResolvedValue({ agent: child.agent })
  try {
    const checked = await fixture.invoke({ method: 'check_video_scope', ...pointer })
    expect(checked.value).toMatchObject({ items: [{ status: 'unavailable', can_submit_here: false }] })
    expect((await fixture.invoke(request)).isError).toBe(true)
  } finally { controller.mockRestore() }
  expect(fixture.messages()).toHaveLength(0)
  expect(fixture.requests.every(request => request.method === 'GET')).toBe(true)
  expect(await fixture.ledger.records()).toHaveLength(0)
  expect(await fixture.store.listAll()).toHaveLength(0)
})

it('ordinary owner return needs a live subagent runtime even with a known parent and matching cwd', async () => {
  const fixture = await host({ recorded: false, requireVideoIntent: true, humanRequest: '生成第9集P1' })
  const { ctx, agent, plan } = fixture
  expect(ctx.get('subagents')).toBeUndefined()
  const child = await ctx.agents.create({ sessionId: SessionId('offline-child'), agentOptions: selection,
    meta: { cwd: fixture.root, origin: 'subagent', parentSession: agent.id, delegationDepth: 1 } })
  const response = await executeToolFixture(ctx, { agent: child.agent, name: 'jubian_storyboard', callId: ToolCallId('no-runtime'),
    arguments: { method: 'submit_video', preview_path: plan.preview_path, idempotency_key: plan.idempotencyKey },
    signal: new AbortController().signal })
  expect(response.value).toMatchObject({ status: 'unavailable', can_submit_here: false, put_sent: false })
  expect(fixture.requests.every(request => request.method === 'GET')).toBe(true)
  expect(await fixture.ledger.records()).toHaveLength(0)
  expect(await fixture.store.listAll()).toHaveLength(0)
})

it('ordinary owner return stops an unbound implicit proposal before any paid confirmation', async () => {
  const fixture = await ordinaryFamily(true, '生成这一镜')
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  await fixture.workspace.detachSession(fixture.agent.id)
  const batch = { video_previews: [fixture.pointer] }
  const read = await fixture.invoke({ method: 'check_video_scope', ...batch })
  expect(read.value).toMatchObject({ items: [{ status: 'workspace_required', can_submit_here: false, scope_status: 'not_covered' }] })
  const submit = await fixture.invoke({ method: 'submit_video_batch', ...batch })
  expect(submit.value).toMatchObject({ status: 'workspace_required', put_sent: false })
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.workspace.sessionIds).not.toContain(fixture.agent.id)
  expect(fixture.requests.every(request => request.method === 'GET')).toBe(true)
  expect(await fixture.ledger.records()).toHaveLength(0)
})

it('explains the missing workspace for a scoped proposal with undeclared actions', async () => {
  const fixture = await ordinaryFamily(true, '第9集P1按分镜生成视频。', true)
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  await fixture.workspace.detachSession(fixture.agent.id)
  const result = await fixture.invoke({
    method: 'check_video_scope',
    video_previews: [{ ...fixture.pointer, estimated_cost_cny: '0.50', estimate_basis: 'fixture' }],
  })
  expect(result.value).toMatchObject({ put_sent: false, items: [{ status: 'not_covered',
    scope_feedback: { kind: 'project_unverified', grants_approval: false },
  }] })
  expect(result.value).not.toHaveProperty('actions.checked_ref')
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.requests.every(request => request.method === 'GET')).toBe(true)
  expect(await fixture.ledger.records()).toHaveLength(0)
})

it('ordinary owner return distinguishes an unbound matching cwd from an owned session without attaching it', async () => {
  const fixture = await ordinaryFamily()
  await fixture.workspace.detachSession(fixture.agent.id)
  const read = await fixture.invoke({ method: 'check_video_scope', ...fixture.pointer })
  expect(read.value).toMatchObject({ put_sent: false, items: [{ status: 'workspace_required', scope_status: 'covered', can_submit_here: false }] })
  const submit = await fixture.invoke({ method: 'submit_video', ...fixture.pointer })
  expect(submit.value).toMatchObject({ status: 'workspace_required', put_sent: false })
  expect(submit.value).toHaveProperty('next', expect.stringContaining('工作区'))
  const local = await fixture.invoke({ method: 'submit_video', ...fixture.pointer, preview_path: relative(fixture.root, fixture.plan.preview_path) })
  expect(local.value).toMatchObject({ status: 'workspace_required', put_sent: false, can_submit_here: false })
  expect(local.value).toHaveProperty('next', expect.stringContaining('不要按路径新建或补绑工作区'))
  expect(fixture.workspace.sessionIds).not.toContain(fixture.agent.id)
  expect(fixture.requests.some(request => request.method === 'PUT')).toBe(false)
  expect(await fixture.store.listAll()).toHaveLength(0)
  expect(await fixture.ledger.records()).toHaveLength(0)
  await fixture.workspace.attachSession(fixture.agent.id)
  const recheck = await fixture.invoke({ method: 'check_video_scope', ...fixture.pointer })
  expect(recheck.value).toMatchObject({ items: [{ status: 'covered', can_submit_here: true }] })
  const resumed = { method: 'submit_video', ...fixture.pointer }
  expect((await fixture.invoke(resumed)).isError).toBe(false)
  await fixture.invoke(resumed)
  expect(fixture.requests.filter(request => request.method === 'PUT')).toHaveLength(1)
})

it('refuses a submission from a Session that has not recorded a request header yet', async () => {
  const f = await host()
  // A real Agent created by the same Host whose first turn never reached a model:
  // requestHeader() stays undefined, so the submission has no original selection to bind.
  const unrequested = await f.ctx.agentLoop.create(SessionId('no-request-header-owner'), selection, { cwd: f.root })
  const result = await executeToolFixture(f.ctx, { callId: ToolCallId('no-request-header-submit'), name: 'jubian_storyboard',
    arguments: { method: 'submit_video', preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey },
    signal: new AbortController().signal, agent: unrequested })
  expect(result.isError).toBe(true)
  expect(result.content).toMatchObject([{ type: 'text',
    text: 'Error: Video submission requires the original native Session, model and owned Workspace' }])
  expect(await f.store.listActive()).toEqual([])
  expect(f.requests.every(row => row.method === 'GET')).toBe(true)
})

it('refuses a session that the Host cannot resolve before enrolling or dispatching', async () => {
  const f = await host()
  const resolve = vi.spyOn(f.ctx.sessionController, 'resolveAgent').mockResolvedValueOnce({
    error: new RemoteError('session/not-found', 'The ordinary owner is absent', { sessionId: f.agent.session.id }),
  })
  onTestFinished(() => { resolve.mockRestore() })
  const result = await f.invoke({ method: 'submit_video', preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey })
  expect(result.isError).toBe(true)
  expect(result.content).toMatchObject([{ type: 'text', text: 'Error: Submit paid video from the ordinary owning Muse session so it can resume after restart.' }])
  expect(await f.store.listActive()).toEqual([])
})

it.each(['submit_video', 'submit_video_batch', 'generate'] as const)('fences a new %s once and retains its exact submission metadata', async (method) => {
  const f = await host({ recorded: false, ...method === 'generate' ? {} : { reasoningEffort: ReasoningEffortId('high') } })
  const item = { preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey }
  const args = method === 'submit_video_batch' ? { method, video_previews: [item] } : { method, ...item }
  const result = await f.invoke(args)
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(f.requests.filter(row => row.method === 'PUT')).toEqual([{ method: 'PUT', path: '/aigc/storyboard' }])
  const [watch] = await f.store.listAll()
  expect(watch?.binding?.model).toEqual({ ...selection, ...method === 'generate' ? {} : { reasoningEffort: 'high' } })
  expect(result.meta).toMatchObject({ [TOOL_BODY_META_KEY]: { generationWatchId: watch?.id, submission: args,
    binding: { sessionId: f.agent.id, model: watch?.binding?.model } } })
  expect((await f.ledger.find(item.idempotency_key))?.outcome).toBe('accepted')
  const replay = await f.invoke(args)
  expect(replay.isError, JSON.stringify(replay.content)).toBe(false)
  expect(f.requests.filter(row => row.method === 'PUT')).toHaveLength(1)
})

it('keeps an inferred preview path out of explicit-path submission metadata', async () => {
  const f = await host()
  const result = await f.invoke({ method: 'submit_video', project_dir: f.root, storyboard_id: 1,
    idempotency_key: f.plan.idempotencyKey })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(result.meta ?? {}).not.toHaveProperty(TOOL_BODY_META_KEY)
  expect(await f.store.listAll()).toHaveLength(1)
})

it.each(['submit_video', 'generate', 'submit_video_batch'])('replays a project-relative %s by its original file and key', async (method) => {
  const f = await host({ recorded: false, sessionVideoSelection: true })
  const original = { preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey }
  const physical = { ...original, preview_path: await realpath(original.preview_path) }
  const item = { ...original, preview_path: relative(f.root, f.plan.preview_path) }
  const submit = (preview: typeof item) => method === 'submit_video_batch' ? { method, project_dir: f.root, video_previews: [preview] } : { method, ...preview }
  const first = await f.invoke(submit(item))
  expect(first.isError, JSON.stringify(first.content)).toBe(false)
  expect(first.meta).toMatchObject({ [TOOL_BODY_META_KEY]: { submission: method === 'submit_video_batch'
    ? { method, video_previews: [physical] } : { method, ...physical } } })
  const replay = await f.invoke(submit(original))
  expect(replay.isError, JSON.stringify(replay.content)).toBe(false)
  expect(await f.store.listAll()).toHaveLength(1)
  expect(await f.ledger.records()).toHaveLength(1)
  expect(f.requests.filter(row => row.method === 'PUT')).toHaveLength(1)
})

it('submits a relative preview from the current project inside a registered workspace', async () => {
  const f = await host({ nestedProject: true, recorded: false, sessionVideoSelection: true })
  const request = { method: 'submit_video', preview_path: relative(f.project, f.plan.preview_path), idempotency_key: f.plan.idempotencyKey }
  const first = await f.invoke(request)
  expect(first.isError, JSON.stringify(first.content)).toBe(false)
  expect(first.meta).toMatchObject({ [TOOL_BODY_META_KEY]: {
    submission: { ...request, preview_path: await realpath(f.plan.preview_path) },
  } })
  const replay = await f.invoke(request)
  expect(replay.isError, JSON.stringify(replay.content)).toBe(false)
  expect(await f.store.listAll()).toHaveLength(1)
  expect(await f.ledger.records()).toHaveLength(1)
  expect(f.requests.filter(row => row.method === 'PUT')).toHaveLength(1)
})

it('keeps a relative preview unsent when the current project and registered workspace have separate files with its name', async () => {
  const f = await host({ nestedProject: true, recorded: false, sessionVideoSelection: true })
  const file = relative(f.project, f.plan.preview_path)
  const other = join(f.root, file)
  await mkdir(dirname(other))
  await copyFile(f.plan.preview_path, other)
  await copyFile(join(f.project, 'project_config.json'), join(f.root, 'project_config.json'))
  const result = await f.invoke({ method: 'submit_video', preview_path: file, idempotency_key: f.plan.idempotencyKey })
  expect(result.isError).toBe(true)
  expect(result.error?.message).toContain('matches more than one project directory')
  expect(await f.store.listAll()).toEqual([])
  expect(await f.ledger.records()).toEqual([])
  expect(f.requests.filter(row => row.method === 'PUT')).toEqual([])
})

it('keeps the historical batch refusal ahead of resolving project-relative previews', async () => {
  const f = await host({ recorded: false, sessionVideoSelection: true })
  vi.stubEnv('MUSE_JUBIAN_HISTORY_READ_ONLY', '1')
  const requestsBefore = f.requests.length
  const result = await f.invoke({ method: 'submit_video_batch', video_previews: [{
    preview_path: relative(f.root, f.plan.preview_path), idempotency_key: f.plan.idempotencyKey,
  }] }, false)
  expect(result.isError).toBe(true)
  expect(result.error?.message).toContain('历史素材只读验证')
  expect(f.requests).toHaveLength(requestsBefore)
  expect(await f.store.listAll()).toEqual([])
  expect(await f.ledger.records()).toEqual([])
})

it('reads a legacy generation record even when the relative preview no longer exists', async () => {
  const f = await host({ recorded: false })
  const key = 'legacy-rework-299'
  await f.ledger.begin({ idempotencyKey: key, method: 'storyboard_generate', scriptId: f.board.scriptId,
    requestSha256: bodyHash({ storyboardId: f.board.id }) })
  await f.ledger.settle(key, { outcome: 'unknown', httpStatus: null, applicationCode: null, responseSha256: null })
  const before = f.requests.length
  const replay = await f.invoke({ method: 'generate', idempotency_key: key,
    preview_path: 'video_tasks/removed.storyboard-native.prepared.json' })
  expect(replay.isError, JSON.stringify(replay.content)).toBe(false)
  expect(replay.value).toMatchObject({ replayed: true, put_sent: false, canonical_method: 'legacy_generate_replay' })
  expect(f.requests).toHaveLength(before)
  expect(await f.store.listAll()).toEqual([])
})

it.each([true, false])('keeps the original watch spelling on replay (canonical first: %s)', async (canonicalFirst) => {
  const f = await host({ recorded: false })
  const key = f.plan.idempotencyKey
  const physical = await realpath(f.plan.preview_path)
  // Windows runners can have a real 8.3 temp prefix. Exercise the same comparison on POSIX.
  const alternate = physical !== f.plan.preview_path ? f.plan.preview_path : dirname(physical) + sep + '.' + sep + basename(physical)
  const [stored, requested] = canonicalFirst ? [physical, alternate] : [alternate, physical]
  const run = (previewPath: string) => ({ id: 'a'.repeat(64), sessionId: f.agent.id, createdAt: 1, deadlineAt: 2, packs: [{ previewPath, key }] })
  expect(await f.store.claimAndCreate(run(stored))).toBe(true)
  expect(await f.store.claimAndCreate(run(requested))).toBe(false)
  expect((await f.store.load(run(stored).id))?.packs).toEqual([{ previewPath: stored, key }])

  const copy = join(f.root, 'other-project-preview.json')
  await copyFile(physical, copy)
  await expect(f.store.claimAndCreate(run(copy))).rejects.toThrow('inputs changed')
  expect(await sameFrozenPreview(stored, requested, 'f'.repeat(64))).toBe(false)
  const junction = join(f.root, 'linked-previews')
  await symlink(dirname(physical), junction, 'junction')
  const linked = join(junction, basename(physical))
  expect(await sameFrozenPreview(linked, physical, key)).toBe(false)
  expect(await sameFrozenPreview(physical, linked, key)).toBe(false)
  await writeFile(physical, '{}')
  await expect(f.store.claimAndCreate(run(requested))).rejects.toThrow('inputs changed')
  expect(f.requests.every(row => row.method === 'GET')).toBe(true)
})

it('rejects an unowned, escaped, mismatched or mixed-project relative submit before sending', async () => {
  const f = await host({ recorded: false })
  const item = { preview_path: relative(f.root, f.plan.preview_path), idempotency_key: f.plan.idempotencyKey }
  const single = { method: 'submit_video', ...item }
  const other = join(f.root, 'nested')
  await mkdir(other)
  await symlink(join(f.root, 'video_tasks'), join(other, 'video_tasks'), 'junction')
  const count = f.requests.length
  const denied = [
    await f.invoke(single, false),
    await f.invoke({ ...single, project_dir: tmpdir() }),
    await f.invoke({ ...single, project_dir: other }),
    await f.invoke({ ...single, preview_path: '../video_tasks/' + basename(item.preview_path) }),
    await f.invoke({ ...single, idempotency_key: 'a'.repeat(64) }),
    await f.invoke({ method: 'submit_video_batch', video_previews: [item, { ...item, preview_path: join(tmpdir(), item.preview_path) }] }),
  ]
  expect(denied.every(row => row.isError)).toBe(true)
  expect(f.requests).toHaveLength(count)
  expect(await f.store.listAll()).toEqual([])
  expect(await f.ledger.records()).toEqual([])
})

it('requires a canonical project and regular file when there is no workspace authority', async () => {
  const f = await host({ recorded: false })
  const preview_path = relative(f.root, f.plan.preview_path)
  const args = { method: 'submit_video', preview_path, idempotency_key: f.plan.idempotencyKey }
  const unavailable = async () => undefined
  const empty = { method: 'submit_video_batch' }
  expect(await resolveVideoSubmitPaths(empty, unavailable)).toBe(empty)
  expect(projectPreviewPath('.', preview_path)).toBeUndefined()
  await expect(resolveVideoSubmitPaths(args, unavailable)).rejects.toThrow('absolute project_dir')
  await expect(resolveVideoSubmitPaths({ ...args, project_dir: '.' }, unavailable)).rejects.toThrow('absolute project_dir')
  const alias = join(f.root, 'alias')
  await symlink(join(f.root, 'video_tasks'), alias, 'junction')
  await expect(resolveVideoSubmitPaths({ ...args, project_dir: alias }, unavailable)).rejects.toThrow('original project directory')
  const directory = join('video_tasks', 'directory.storyboard-native.prepared.json')
  await mkdir(join(f.root, directory))
  await expect(resolveVideoSubmitPaths({ ...args, project_dir: f.root, preview_path: directory }, unavailable)).rejects.toThrow('regular file')
  await f.ownedFiber.dispose()
  const result = await f.invoke({ ...args, project_dir: f.root })
  expect(JSON.stringify(result.content)).toContain('original native Session')
  expect(f.requests.every(row => row.method === 'GET')).toBe(true)
})

it('rejects missing, invalid or unreadable candidates and a Session directory outside its workspace', async () => {
  const f = await host({ recorded: false })
  const args = { method: 'submit_video', preview_path: relative(f.root, f.plan.preview_path), idempotency_key: f.plan.idempotencyKey }
  const child = join(f.root, 'project-child')
  await mkdir(child)
  const current = async () => ({ workspacePath: f.root, workingDirectory: child })
  const outside = async () => ({ workspacePath: f.root, workingDirectory: dirname(f.root) })
  await expect(resolveVideoSubmitPaths(args, outside)).rejects.toThrow('Session directory is outside')
  await expect(resolveVideoSubmitPaths({ ...args, preview_path: '../' + args.preview_path }, current)).rejects.toThrow('project video_tasks')
  await expect(resolveVideoSubmitPaths({ ...args, preview_path: 'video_tasks/missing.storyboard-native.prepared.json' }, current))
    .rejects.toHaveProperty('code', 'ENOENT')
  const files = createRequire(import.meta.url)('node:fs/promises') as typeof import('node:fs/promises')
  const failing = vi.spyOn(files, 'lstat').mockRejectedValueOnce(Object.assign(new Error('Cannot read preview'), { code: 'EACCES' }))
  syncBuiltinESMExports()
  try { await expect(resolveVideoSubmitPaths(args, current)).rejects.toThrow('Cannot read preview') }
  finally { failing.mockRestore(); syncBuiltinESMExports() }
  expect(f.requests.every(row => row.method === 'GET')).toBe(true)
})

it('replays the original preview and key from a native headless Session directory without a second paid send', async () => {
  const f = await host({ generationWatch: false })
  await f.ownedFiber.dispose()
  vi.spyOn(f.ctx.workingDirectory, 'get').mockReturnValue(dirname(f.root))
  const file = relative(f.root, f.plan.preview_path)
  const item = { preview_path: './' + join(basename(f.root), file), idempotency_key: f.plan.idempotencyKey }
  const submitted = await f.invoke({ method: 'submit_video', project_dir: basename(f.root), ...item })
  expect(submitted.isError, JSON.stringify(submitted.content)).toBe(false)
  const batch = await f.invoke({ method: 'submit_video_batch', video_previews: [item] })
  expect(batch.isError, JSON.stringify(batch.content)).toBe(false)
  await f.directoryFiber.dispose()
  const alias = await f.invoke({ method: 'generate', ...item, preview_path: file })
  expect(alias.isError, JSON.stringify(alias.content)).toBe(false)
  expect(await f.ledger.records()).toHaveLength(1)
  expect(f.requests.every(row => row.method === 'GET')).toBe(true)
})

it('reads a relative rework preview from its registered workspace when the current directory service is unloaded', async () => {
  const f = await host({ generationWatch: false })
  await f.directoryFiber.dispose()
  expect(f.ctx.get('workingDirectory')).toBeUndefined()
  const key = f.plan.idempotencyKey
  const result = await f.invoke({ method: 'submit_video', preview_path: relative(f.root, f.plan.preview_path), idempotency_key: key })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(result.value).toMatchObject({ idempotency_key: key, put_sent: false })
  expect((await f.ledger.records()).map(record => record.idempotency_key)).toEqual([key])
  expect(f.requests.every(row => row.method === 'GET')).toBe(true)
})

it('refuses headless paths with an ambiguous directory, an unrelated project or an untrusted caller', async () => {
  const f = await host({ generationWatch: false })
  await f.ownedFiber.dispose()
  const session = async () => ({ sessionDirectory: f.root })
  const file = relative(f.root, f.plan.preview_path)
  const item = { preview_path: file, idempotency_key: f.plan.idempotencyKey }
  const args = { method: 'submit_video', ...item }
  for (const project_dir of ['C:project', '\\project']) {
    await expect(resolveVideoSubmitPaths({ ...args, project_dir }, session)).rejects.toThrow('absolute project_dir')
  }
  for (const prefix of ['../', './other/./', 'other//', 'C:project/', '\\project/']) {
    await expect(resolveVideoSubmitPaths({ ...args, preview_path: prefix + file }, session)).rejects.toThrow('project video_tasks')
  }
  await expect(resolveVideoSubmitPaths(args, async () => ({ sessionDirectory: '.' }))).rejects.toThrow('absolute Session working directory')
  await expect(resolveVideoSubmitPaths({ method: 'submit_video_batch', video_previews: [item,
    { ...item, preview_path: 'different/' + file }] }, session)).rejects.toThrow('project video_tasks')
  const unbound = await f.invoke(args, false)
  expect(unbound.error?.message).toContain('absolute project_dir')
  const { agent } = await f.ctx.agents.create({ sessionId: SessionId('headless-child'),
    meta: { cwd: f.root, origin: 'subagent', parentSession: f.agent.id } })
  const child = await executeToolFixture(f.ctx, { name: 'jubian_storyboard', arguments: args,
    callId: ToolCallId('unowned-child'), signal: new AbortController().signal, agent })
  expect(child.error?.message).toContain('absolute project_dir')
  await f.directoryFiber.dispose()
  const empty = await f.ctx.agentLoop.create(SessionId('headless-without-directory'), selection)
  const missing = await executeToolFixture(f.ctx, { name: 'jubian_storyboard', arguments: args,
    callId: ToolCallId('unlocated-session'), signal: new AbortController().signal, agent: empty })
  expect(missing.error?.message).toContain('absolute project_dir')
  expect(f.requests.every(row => row.method === 'GET')).toBe(true)
})

it.each(['authorityId', 'workspaceId', 'membershipEpoch', 'sessionId'])('refuses a relative preview if %s changes before watch enrollment', async (field) => {
  const f = await host({ recorded: false })
  const authority = f.ctx.generationWorkspaceAuthority
  const owner = await authority.capture(f.agent.id, new AbortController().signal)
  vi.spyOn(authority, 'capture').mockResolvedValueOnce(generationWorkspaceIdentitySchema.parse({ ...owner, [field]: randomUUID() }))
  const result = await f.invoke({ method: 'submit_video', preview_path: relative(f.root, f.plan.preview_path), idempotency_key: f.plan.idempotencyKey })
  expect(JSON.stringify(result.content)).toContain('workspace membership changed')
  expect(await f.store.listAll()).toEqual([])
  expect(f.requests.every(row => row.method === 'GET')).toBe(true)
})

it('recovers a parent-owned frozen preview for a delegated worker handed its project-relative path', async () => {
  const f = await host({ recorded: false })
  f.ctx.provide('sessionCoordinator', { mode: { unattended: true } })
  const { agent } = await f.ctx.agents.create({ sessionId: SessionId('delegated-relative-recovery'), agentOptions: selection,
    meta: { cwd: f.root, origin: 'subagent', parentSession: f.agent.id, delegationDepth: 1 } })
  const original = { idempotency_key: f.plan.idempotencyKey, project_dir: f.root, preview_path: relative(f.root, f.plan.preview_path) }
  const invoke = (key: string) => executeToolFixture(f.ctx, { callId: ToolCallId(key), name: 'jubian_storyboard',
    arguments: { method: 'submit_video', ...original }, signal: new AbortController().signal, agent })
  const first = await invoke('relative-first')
  expect(first.isError, JSON.stringify(first.content)).toBe(false)
  expect((await invoke('relative-repeat')).isError).toBe(false)
  expect(f.requests.filter(request => request.method === 'PUT')).toHaveLength(1)
  expect(await f.ledger.records()).toHaveLength(1)
})

it.each(['different-project', 'missing-parent', 'detached-parent', 'wrong-routing', 'manual', 'changed-membership'] as const)(
  'keeps a relative delegated preview unsent with %s', async (drift) => {
    const f = await host({ recorded: false })
    f.ctx.provide('sessionCoordinator', { mode: { unattended: drift !== 'manual' } })
    const cwd = drift === 'different-project' ? join(f.root, 'other-project') : f.root
    if (cwd !== f.root) await mkdir(cwd)
    const parentSession = drift === 'missing-parent' ? SessionId('unknown-relative-parent') : f.agent.id
    const { agent } = await f.ctx.agents.create({ sessionId: SessionId('relative-child'), agentOptions: selection,
      meta: { cwd, origin: 'subagent', parentSession, delegationDepth: 1 } })
    if (drift === 'detached-parent') await f.workspace.detachSession(parentSession)
    if (drift === 'wrong-routing') vi.spyOn(f.ctx.sessionController, 'resolveAgent').mockResolvedValueOnce({ agent: f.agent })
    if (drift === 'changed-membership') {
      const authority = f.ctx.generationWorkspaceAuthority
      const original = await authority.capture(parentSession, new AbortController().signal)
      vi.spyOn(authority, 'capture').mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(generationWorkspaceIdentitySchema.parse({ ...original, membershipEpoch: randomUUID() }))
    }
    const result = await executeToolFixture(f.ctx, { name: 'jubian_storyboard', agent, callId: ToolCallId('hold-relative-preview'),
      arguments: { method: 'submit_video', project_dir: f.root, preview_path: relative(f.root, f.plan.preview_path),
        idempotency_key: f.plan.idempotencyKey },
      signal: new AbortController().signal })
    expect(result.isError).toBe(true)
    expect(result.error?.message).toContain(drift === 'changed-membership' ? 'workspace membership changed'
      : 'original owned workspace')
    expect(f.requests.every(request => request.method === 'GET')).toBe(true)
    expect(await f.ledger.records()).toEqual([])
    expect(await f.store.listAll()).toEqual([])
  })

it('reports the unpaid two-card rework preflight and its single-card follow-ups without a PUT', async () => {
  // Replay of the EP02 P4/P6 receipts: two new frozen previews on cards with completed old videos.
  // IDs, assets, previews and dialogue are local substitutes. The old tasks contain no proof of either new key.
  const f = await host({ recorded: false })
  const transport = vi.mocked(fetch), previous = transport.getMockImplementation()!
  const sample = JSON.parse(await readFile(new URL('./fixtures/rework-unsent-preflight.json', import.meta.url), 'utf8')) as {
    previousTasks: Array<{ id: number; storyboardId: number; subtaskId: number }>
    checkpoint: { startedKeys: string[]; noSend: boolean; dispatchFinished: boolean }
    outcomes: Array<{ status: string; detail: string }>
  }
  const past = sample.previousTasks.map(task => ({ ...task, scriptId: 2708, taskType: 1 }))
  let exposeHistory = false
  transport.mockImplementation(async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input.toString()).pathname
    if (path === '/aigc/storyboard/2') return Response.json({ code: 200, data: { ...f.board, id: 2, storyboardName: 'EP09-P2' } })
    if (exposeHistory && path === '/admin/aigc/video/task/list') return Response.json({ code: 200, data: { total: 2, rows: past } })
    if (exposeHistory && path === '/admin/aigc/video/task/sub/list') {
      const body = JSON.parse(init?.body as string) as { aigcVideoTaskId: string | number }
      const task = past.find(row => row.id === Number(body.aigcVideoTaskId))!
      return Response.json({ code: 200, data: { total: 1, rows: [
        { id: task.subtaskId, aigcVideoTaskId: task.id, storyboardId: task.storyboardId, status: 2 },
      ] } })
    }
    const history = past.find(task => path === `/admin/aigc/video/task/${task.id}`)
    if (exposeHistory && history) return Response.json({ code: 200, data: history })
    return previous(input, init)
  })
  const other = await f.invoke({ method: 'prepare_video', storyboard_id: 2, project_dir: f.root }, false)
  expect(other.isError, JSON.stringify(other.content)).toBe(false)
  const plans = [f.plan, other.value as typeof f.plan]
  const items = plans.map(plan => ({ preview_path: relative(f.root, plan.preview_path), idempotency_key: plan.idempotencyKey }))
  exposeHistory = true
  const batch = await f.invoke({ method: 'submit_video_batch', video_previews: items })
  expect(batch.isError).toBe(true)
  expect(batch.error?.message).toContain('"reason":"prior_or_ambiguous_task"')
  expect(batch.error?.message).toContain('"put_sent":false')
  for (const item of items) expect(batch.error?.message).toContain(item.idempotency_key)
  const [run] = await f.store.listAll()
  expect(await f.store.hasNoSend(run!.id)).toBe(true)
  const originalPacks = run!.packs
  expect(originalPacks.map(pack => pack.outcome)).toEqual(sample.outcomes)
  const indexPath = join(f.root, 'jubian', 'generation-watches', 'ownership.v2.json')
  const index = JSON.parse(await readFile(indexPath, 'utf8')) as { runs: Record<string, unknown> }
  expect(index.runs[run!.id]).toMatchObject(sample.checkpoint)
  expect((await f.store.load(run!.id))?.packs).toEqual(originalPacks)
  expect(await f.ledger.records()).toEqual([])
  expect(f.requests.filter(row => row.method === 'PUT')).toEqual([])
})

it('does not construct watch metadata for primitive or unbound presentation arguments', async () => {
  const f = await host()
  const output = f.ctx.tools.get('jubian_storyboard')?.output
  expect(output?.presentationMeta?.(null, { generation_watch_id: 'untrusted-watch' })).toBeUndefined()
  expect(output?.presentationMeta?.('submit_video', { generation_watch_id: 'untrusted-watch' })).toBeUndefined()
  expect(output?.presentationMeta?.({}, { generation_watch_id: 'untrusted-watch' })).toBeUndefined()
})

it('refuses a new submission without the original working-directory owner capability', async () => {
  const f = await host({ recorded: false })
  await f.directoryFiber.dispose()
  const result = await f.invoke({ method: 'submit_video', preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey })
  expect(result.isError).toBe(true)
  expect(result.content).toMatchObject([{ type: 'text', text: 'Error: Video submission requires the original native Session, model and owned Workspace' }])
  expect(f.requests.every(row => row.method === 'GET')).toBe(true)
  expect(await f.store.listAll()).toEqual([])
})

it('does not capture a native binding before its first model request or after membership removal', async () => {
  const f = await host()
  const fresh = await f.ctx.agentLoop.create(SessionId('not-yet-requested'), selection, { cwd: f.root })
  const signal = new AbortController().signal
  expect(await captureGenerationSessionBinding(f.ctx, fresh, signal)).toBeUndefined()
  await f.workspace.detachSession(f.agent.id)
  expect(await captureGenerationSessionBinding(f.ctx, f.agent, signal)).toBeUndefined()
})

it('does not acquire a binding for a different or unregistered native Session', async () => {
  const f = await host()
  const signal = new AbortController().signal
  const captured = await captureGenerationSessionBinding(f.ctx, f.agent, signal)
  if (!captured) throw new Error('Expected owned native binding')
  captured.lease.release()
  await expect(acquireGenerationSessionBinding(f.ctx, f.agent, { ...captured.binding, sessionId: SessionId('different-session') }, signal))
    .rejects.toThrow('does not name the live native Session')
  const session = Session.create(SessionId('unregistered-binding'), [], { ...f.agent.session.header, id: SessionId('unregistered-binding') })
  const model = await f.ctx.sessionProjections.register(modelSelectionProjectionDefinition)
  const inbox = await f.ctx.sessionProjections.register(inboxProjectionDefinition)
  const agent = new ReactLoopAgent(f.ctx, session.id, selection, session,
    { modelSelection: model.readerFor(session), inbox: inbox.readerFor(session) }, 0, new AbortController().signal)
  onTestFinished(async () => { await agent.scope.dispose() })
  await expect(acquireGenerationSessionBinding(f.ctx, agent, { ...captured.binding, sessionId: agent.id }, signal))
    .rejects.toThrow('does not name the live native Session')
})

it('returns no binding when a capability unloads while workspace capture is in flight', async () => {
  const f = await host()
  const capture = f.ctx.generationWorkspaceAuthority.capture.bind(f.ctx.generationWorkspaceAuthority)
  vi.spyOn(f.ctx.generationWorkspaceAuthority, 'capture').mockImplementationOnce(async (...args) => {
    const identity = await capture(...args)
    await f.directoryFiber.dispose()
    return identity
  })
  expect(await captureGenerationSessionBinding(f.ctx, f.agent, new AbortController().signal)).toBeUndefined()
})

it.each(['agent', 'session'] as const)('rechecks an advanced native %s owner before a side effect', async (owner) => {
  const f = await host()
  const id = SessionId(`advanced-binding-${owner}`)
  const session = Session.create(id, f.agent.session.snapshotEvents(), { ...f.agent.session.header, id })
  const model = await f.ctx.sessionProjections.register(modelSelectionProjectionDefinition)
  const inbox = await f.ctx.sessionProjections.register(inboxProjectionDefinition)
  const agent = new ReactLoopAgent(f.ctx, id, selection, session,
    { modelSelection: model.readerFor(session), inbox: inbox.readerFor(session) }, 0, new AbortController().signal)
  const detachSession = f.ctx.sessions.enter(session)
  const detachAgent = f.ctx.agents.enter(agent)
  onTestFinished(async () => { detachAgent(); detachSession(); await agent.scope.dispose() })
  await f.workspace.attachSession(id)
  const captured = await captureGenerationSessionBinding(f.ctx, agent, new AbortController().signal)
  if (!captured) throw new Error('Expected advanced native binding')
  try {
    if (owner === 'agent') detachAgent()
    if (owner === 'session') detachSession()
    expect(() => { captured.lease.assertCurrent() }).toThrow('generation Session owner changed')
  } finally { captured.lease.release() }
})

it('revokes the native lease synchronously when its announced Session directory changes', async () => {
  const f = await host()
  const captured = await captureGenerationSessionBinding(f.ctx, f.agent, new AbortController().signal)
  if (!captured) throw new Error('Expected owned native binding')
  f.agent.session.append('working-directory/change', { cwd: join(f.root, 'moved') })
  expect(captured.lease.signal.aborted).toBe(true)
  expect(() => { captured.lease.assertCurrent() }).toThrow()
  captured.lease.release()
})

it('does not allow a subagent to inherit an ordinary Session generation binding', async () => {
  const f = await host()
  const signal = new AbortController().signal
  const captured = await captureGenerationSessionBinding(f.ctx, f.agent, signal)
  if (!captured) throw new Error('Expected owned native binding')
  captured.lease.release()
  const child = await f.ctx.agents.create({ sessionId: SessionId('generation-binding-child'),
    meta: { origin: 'subagent', parentSession: f.agent.id, cwd: f.root }, agentOptions: selection })
  await expect(acquireGenerationSessionBinding(f.ctx, child.agent, { ...captured.binding, sessionId: child.agent.id }, signal))
    .rejects.toThrow('does not name the live native Session')
})

it.each(['legacy-v1', 'intact-v2'] as const)('keeps the repeated-dispatch fence when a paid record disappears after enrollment (%s)', async (index) => {
  // An imported paid record can predate dispatch tracking. Its first local invocation only observes the original.
  const f = await host({ recorded: index === 'intact-v2' })
  if (index === 'intact-v2') {
    await writeFile(join(f.ledger.root, 'authorization.json'), JSON.stringify({ version: 1,
      projects: { [f.board.scriptId]: { limit: '10', unit: 'CNY', estimates: { storyboard_native_submit: '1' } } } }))
  }
  const args = { method: 'submit_video', preview_path: f.plan.preview_path, idempotency_key: f.plan.idempotencyKey }
  const first = await f.invoke(args)
  expect(first.isError).toBe(false)
  if (index === 'intact-v2') expect(first.value).toMatchObject({ put_sent: false })
  const existingPuts = f.requests.filter(row => row.method === 'PUT').length
  expect(existingPuts).toBe(index === 'intact-v2' ? 0 : 1)
  const primary = join(f.root, 'jubian', 'generation-watches', 'ownership.v2.json')
  if (index === 'intact-v2') {
    const ownership = JSON.parse(await readFile(primary, 'utf8')) as { runs: Record<string, { startedKeys: string[] }> }
    expect(Object.values(ownership.runs).map(run => run.startedKeys)).toEqual([[]])
  }
  // oxlint-disable-next-line typescript/unbound-method -- apply preserves the runtime receiver in this decorator.
  const enroll = GenerationWatchRuntime.prototype.enroll
  const decorated = vi.spyOn(GenerationWatchRuntime.prototype, 'enroll').mockImplementation(async function (this: GenerationWatchRuntime, ...args) {
    const result = await enroll.apply(this, args)
    if (!result.initial) {
      for (const file of await f.ledger.files()) {
        await rm(file)
        await rm(join(f.ledger.root, 'video-reservations', basename(file)), { force: true })
      }
      if (index === 'legacy-v1') await rm(primary)
    }
    return result
  })
  try {
    const replay = await f.invoke(args)
    expect(replay.isError).toBe(true)
    const [content] = replay.content
    expect(content?.type).toBe('text')
    if (content?.type === 'text') expect(content.text).toContain(index === 'legacy-v1'
      ? f.plan.idempotencyKey : 'original video dispatch is already owned')
  } finally { decorated.mockRestore() }
  expect(f.requests.filter(row => row.method === 'PUT')).toHaveLength(existingPuts)
  expect((await f.ledger.records()).map(record => record.outcome)).not.toContain('accepted')
})

it('releases the workspace reservation when an original model selection no longer matches', async () => {
  const f = await host()
  const signal = new AbortController().signal
  const captured = await captureGenerationSessionBinding(f.ctx, f.agent, signal)
  if (!captured) throw new Error('Expected owned native binding')
  captured.lease.release()
  f.agent.model.select({ provider: 'mock', model: 'changed' })
  await expect(acquireGenerationSessionBinding(f.ctx, f.agent, captured.binding, signal)).rejects.toThrow('guarded model selection does not match')
  const workspace = await f.ctx.generationWorkspaceAuthority.acquire(captured.binding, signal)
  workspace.assertCurrent()
  workspace.release()
})

it('MED-031 coverage probe refuses an action proposal when the ordinary session resolver reports its owner absent', async () => {
  const fixture = await ordinaryFamily(true, '第9集P1按分镜生成视频。', true)
  const resolution = vi.spyOn(fixture.ctx.sessionController, 'resolveAgent').mockResolvedValueOnce({
    error: new RemoteError('session/not-found', 'The original ordinary session was evicted', { sessionId: fixture.agent.session.id }),
  })
  onTestFinished(() => { resolution.mockRestore() })
  const result = await fixture.invoke({
    method: 'check_video_scope',
    video_previews: [{ ...fixture.pointer, estimated_cost_cny: '0.50', estimate_basis: 'fixture' }],
  })
  expect(result.value).toMatchObject({ put_sent: false, items: [{ status: 'not_covered' }] })
  expect(result.value).not.toHaveProperty('actions.checked_ref')
  expect(result.value).not.toHaveProperty('scope_recovery.reason', 'actions_missing')
  expect(fixture.requests.every(request => request.method === 'GET')).toBe(true)
  expect(await fixture.ledger.records()).toHaveLength(0)
})
