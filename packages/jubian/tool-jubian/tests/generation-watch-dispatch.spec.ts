/** Ordinary Host routing preserves the original watch and never repeats an unknown paid submission. */
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, sep } from 'node:path'
import { createHash, randomInt, randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { modelSelectionProjectionDefinition } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import Subagents from '@deepseek-ai/dsh-subagent'
import * as Spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import Llm, { ReasoningEffortId, ToolCallId, createToolResultMessage, createUserMessage, type GenerateOptions, type ToolResultMessage } from '@deepseek-ai/dsh-llm'
import GoalService, { GoalId } from '@deepseek-ai/dsh-goal'
import * as GoalTools from '@deepseek-ai/dsh-tool-goal'
import * as GoalRoundDriver from '@deepseek-ai/dsh-goal-round-driver'
import SessionStore, { Session, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools, { type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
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
import { boardContext } from '../src/board-context.ts'
import { progressAside } from '../src/progress-aside.ts'
import { checkActionBudget, checkedVideoActions } from '../src/video-actions.ts'
import { boardMention } from '../src/board-intent.ts'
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
import Coordinator, { type Config as CoordinatorConfig } from '../../../session/session-coordinator/src/index.ts'
import * as CoordinatorMain from '../../../session/session-coordinator/src/main.ts'
import * as CoordinatorWorker from '../../../session/session-coordinator/src/worker.ts'
import AgentPresetRegistry from '@deepseek-ai/dsh-agent-preset-registry'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import JobsLocal from '@deepseek-ai/dsh-jobs-local'
import { WorkspaceController } from '@deepseek-ai/dsh-api-workspace-controller'
import { parse as parseYaml } from 'yaml'
import { latest as latestAssignment } from '../../../session/session-coordinator/src/ledger.ts'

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
  preserveTempAlias?: boolean
  nestedProject?: boolean | 'managed'
  parentSession?: boolean
  sharedWatch?: string
  requireVideoIntent?: boolean
  videoBatchMaxItems?: number
  minuteRate?: () => number
  tokenCatalogue?: boolean
  humanRequest?: string
  responses?: ConstructorParameters<typeof MockAdapter>[0]
  sharedLedger?: string
  numberedBoards?: boolean
  inventoryFixture?: ReadonlyMap<string, { id: number; storyboardName: string; episodeCount: number; episodeId: number; sortOrder: number }>
  referenceModel?: boolean
  loopback?: boolean
  rejectPaidBoard?: number
  sharedCanvas?: boolean
  canvasTitles?: Record<number, string>
  canvasEpisode?: { episodeId: number; episodeCount: number }
  placements?: Record<number, { episodeId: number; episodeCount: number; sortOrder: number }>
  canvasPrompt?: string
  canvasPrompts?: Record<number, string>
  canvasRows?: Record<number, Record<string, unknown>>
  canvasRemainder?: Record<string, unknown>[]
  episodeInventory?: { id: number; episodeCount: number }[]
  providerTaskRows?: ReadonlyMap<number, Record<string, unknown>>
  incompleteTaskInventory?: boolean
  sourceEpisodes?: number
  scriptReadback?: { id: number; scriptName: string }
  projectTitle?: string
  upscaleAllowanceReview?: boolean
  restorable?: boolean
  coordinated?: boolean
  persistAttachments?: boolean
} = {}) {
  const root = await mkdtemp(join(options.preserveTempAlias ? tmpdir() : await realpath(tmpdir()), 'muse-watch-dispatch-'))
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
  const dispatch = (method: string, path: string, params?: URLSearchParams) => {
    requests.push({ method, path })
    if (method === 'PUT' && path === '/aigc/storyboard' && options.recorded === false) return Response.json({ code: 200, data: 1 })
    if (method === 'POST' && path === '/admin/aigc/video/task/sub/list') {
      return Response.json({ code: 200, data: { rows: historicalChildren, total: historicalChildren.length } })
    }
    if (method !== 'GET') throw new Error('Offline dispatch fixture rejects unexpected writes')
    let data: unknown
    if (path === '/admin/aigc/video/task/42') data = { id: 42, scriptId, episodeCount: 9, taskType: 1, taskStatus: 'failed', realCost: '0.0' }
    else if (path === '/admin/aigc/video/task/47') data = historicalTasks[0]
    else if (path.startsWith('/admin/aigc/video/task/') && options.providerTaskRows?.has(Number(path.split('/').at(-1)))) {
      data = options.providerTaskRows.get(Number(path.split('/').at(-1)))
    }
    else if (path === `/aigc/script/${scriptId}` && options.scriptReadback) data = options.scriptReadback
    else if (path === '/aigc/episode/list' && options.episodeInventory) {
      data = { total: options.episodeInventory.length, rows: options.episodeInventory }
    }
    else if (path === '/aigc/storyboard/1') data = board
    else if (path === '/aigc/storyboard/2') data = { ...board, id: 2, storyboardName: 'EP09-P2' }
    else if (path === '/aigc/storyboard/list' && options.canvasTitles) {
      const rows = Object.entries(options.canvasTitles).map(([key, name], index) =>
        ({ ...board, id: Number(key), storyboardName: name, episodeCount: 11, ...options.canvasEpisode, sortOrder: [2, 1, 3][index],
          ...options.placements?.[Number(key)],
          ...(options.canvasPrompts?.[Number(key)]
            ? { modelConfig: JSON.stringify({ ...model, prompt: options.canvasPrompts[Number(key)] }) } : {}),
          ...options.canvasRows?.[Number(key)] }))
      if (options.canvasRemainder) {
        const all = [...rows, ...options.canvasRemainder.map(row => ({ scriptId, ...row }))]
        const page = Number(params?.get('pageNum'))
        const size = Number(params?.get('pageSize'))
        if (!page || !size) throw new Error('Expected full inventory pagination')
        data = { total: all.length, rows: all.slice((page - 1) * size, page * size) }
      } else data = { total: rows.length, rows }
    }
    else if (options.inventoryFixture?.has(path)) data = { ...board, ...options.inventoryFixture.get(path) }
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
    else if (path === '/model/charge/getSelectList' && options.upscaleAllowanceReview && params?.get('taskType') === '20') {
      data = [{ id: 27, modelId: 'AI MediaKit', platformId: 'AI_MEDIA_KIT', unit: '元/条', unitPrice: 1,
        videoStandards: [{ id: 165, modelId: 'AI MediaKit', resolution: '1080p', height: 4, width: 0, frames: 31 }] }]
    }
    else if (path === '/model/charge/getSelectList' && options.tokenCatalogue) data = [{ id: 11, standardId: 11,
      modelId: model.modelId, platformId: model.platformId, genTypes: [{ id: 7, type: 3 }], unit: '元/百万tokens', unitPrice: 4,
      videoStandards: [{ id: 91, modelId: model.modelId, ratio: model.ratio, resolution, price: 7.5 }] }]
    else if (path === '/model/charge/getSelectList' && options.minuteRate) data = [{ id: 11, standardId: 11,
      modelId: model.modelId, platformId: model.platformId, genTypes: [{ id: 7, type: 3 }], unit: '元/分钟',
      videoStandards: [{ id: 91, modelId: model.modelId, ratio: model.ratio, resolution, price: options.minuteRate() }] }]
    else if (path === '/model/charge/getSelectList') data = [{ id: 11, standardId: 11,
      modelId: model.modelId, platformId: model.platformId, genTypes: [{ id: 7, type: 3 }],
      videoStandards: [{ id: 91, ratio: '9:16', resolution, genNum: 1 }] }]
    else if (path === '/aigc/asset/81285') data = { id: 81285, scriptId, assetUrl: imageUrl, name: 'Lead' }
    else if (path === '/aigc/material/list') data = { total: 1, rows: [{ id: 1, scriptId,
      assetId: 81285, hsAssetId: 'asset-lead', assetUrl: imageUrl, assetName: 'Lead', hsAssetStatus: 'Active', isUsed: 1 }] }
    else if (path === '/admin/aigc/video/task/list') {
      const rows = options.upscaleAllowanceReview && params?.get('taskType') === '20'
        ? historicalTasks.filter(task => task['taskType'] === 20) : historicalTasks
      data = options.incompleteTaskInventory ? { rows } : { total: rows.length, rows }
    }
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
        const url = new URL(request.url ?? '/', baseUrl)
        const result = dispatch(request.method ?? '', url.pathname, url.searchParams)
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
      if (options.coordinated && init?.method === 'PUT' && url.pathname === '/aigc/storyboard') {
        if (typeof init.body !== 'string') throw new Error('Expected a JSON fake PUT')
        const payload = JSON.parse(init.body) as { isGenerate?: number; id?: number }
        if (payload.isGenerate === 1 && payload.id !== undefined) paidWrites.push(payload.id)
      }
      return dispatch(String(init?.method), url.pathname, url.searchParams)
    })
    resources.restoreTransport = () => { transport.mockRestore() }
  }
  if (options.nestedProject) await mkdir(project, { recursive: true })
  await writeFile(join(project, 'project_config.json'), JSON.stringify({ jubian_script_id: scriptId,
    ...(options.projectTitle ? { project_bible: { title: options.projectTitle } } : {}) }))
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
    ...(options.coordinated ? [
      { id: 'typert', name: 'cordis:typert-registry' },
      { id: 'presets', name: 'cordis:presets', config: { default: 'short-drama' } },
    ] : []),
    ...(options.coordinated ? [] : [{ id: 'controller', name: 'cordis:controller' }]),
    { id: 'jubian', name: 'cordis:jubian', config: { baseUrl, workspaceSecrets: false,
      historicalVideoSourceVerification: options.sourceVerification ?? false,
      ledgerRoot, generationWatchRoot: watchRoot, generationWatch: options.generationWatch !== false,
      watchPollIntervalMs: 60_000, watchTimeoutMs: 60_000,
      requireVideoIntent: options.requireVideoIntent ?? false, videoBatchMaxItems: options.videoBatchMaxItems ?? 2,
      sessionVideoSelection: options.missingSelection === true || options.sessionVideoSelection === true
        || options.coordinated === true } },
  ], builtins: { prompt: SystemPrompt, tools: Tools, 'native-executor': NativeExecutor, credentials: MemoryCredentials, llm: Llm, sessions: SessionStore,
    projections: SessionProjections, agents: AgentRegistry, loop: AgentLoop, persistence: JsonlSessionPersistence,
    'typert-registry': TypertRegistry, presets: AgentPresetRegistry, 'coord-main': CoordinatorMain,
    controller: { inject: ['llm', 'sessions', 'sessionProjections', 'agents', ...(options.coordinated ? ['typert'] : [])], apply: async (scope: Context) => {
      await createSessionTestController(scope, { cwd: root, defaultModelSelection: () => selection })
    } }, jubian: Jubian } })
  resources.ctx = configured.ctx
  const current = configured.ctx
  for (const entry of current.loader.entries()) await entry.fiber?.await()
  if (options.persistAttachments) {
    const { default: LocalAttachmentStore } = await import('../../../attachment/attachment-local/src/index.ts')
    await current.plugin(LocalAttachmentStore, { dshHome: root })
  }
  current.llm.registerAdapter(['mock'], new MockAdapter(options.responses ?? Array.from({ length: 4 }, () => textResponse('Keep the original operation.')),
    options.reasoningEffort === undefined ? undefined : { efforts: [{ id: options.reasoningEffort, name: 'High' }] }))
  await current.plugin(LocalFileSystem, { cwd: root })
  const directoryFiber = current.plugin(WorkingDirectory); await directoryFiber
  const sessionId = SessionId('ordinary-production-owner')
  const agentOptions = { ...selection, ...options.reasoningEffort === undefined ? {} : { reasoningEffort: options.reasoningEffort } }
  const handle = options.restorable ? await current.agents.create({ sessionId, agentOptions, meta: { cwd: root } }) : undefined
  const agent = handle?.agent ?? await current.agentLoop.create(sessionId, agentOptions, { cwd: root })
  if (!options.coordinated) {
    agent.followup(createUserMessage({ content: [{ type: 'text', text: options.humanRequest ?? 'Open the original production task.' }], source: { kind: 'user' } }))
    await agent.whenIdle()
  }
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
  const prepared = options.coordinated ? undefined : await invoke({ method: 'prepare_video', storyboard_id: 1, project_dir: project }, options.missingSelection === true || options.sessionVideoSelection === true)
  if (prepared?.isError) throw new Error(JSON.stringify(prepared.content))
  const plan = prepared?.value as { preview_path: string; idempotencyKey: string }
  if (options.recorded !== false) {
    const frozen = JSON.parse(await readFile(plan.preview_path, 'utf8')) as { payload: Record<string, unknown> }
    await ledger.begin({ idempotencyKey: plan.idempotencyKey, scriptId, method: 'storyboard_native_submit', requestSha256: bodyHash(frozen.payload) })
    await ledger.settle(plan.idempotencyKey, { outcome: 'unknown', httpStatus: null, applicationCode: null, responseSha256: null })
  } else {
    await mkdir(ledger.root, { recursive: true })
    await writeFile(join(ledger.root, 'authorization.json'), JSON.stringify({ version: 1,
      projects: { [scriptId]: { limit: '10', unit: 'CNY', estimates: { storyboard_native_submit: '1' } } } }))
  }
  if (options.coordinated) {
    const profileRoot = process.env.MED_ROOT
    const profilePath = profileRoot
      ? join(profileRoot, 'profile', 'defaults.cordis.patch.yml')
      : fileURLToPath(new URL('../../../../apps/desktop-host/config/defaults.cordis.patch.yml', import.meta.url))
    const rows = parseYaml(await readFile(profilePath, 'utf8')) as {
      insert?: { id: string; name: string; config?: CoordinatorConfig }[]
    }[]
    const row = rows.flatMap(entry => entry.insert ?? []).find(entry => entry.id === 'muse-session-coordinator')
    if (!row?.config) throw new Error('Missing ordinary coordinator configuration')
    expect(row.config).not.toHaveProperty('unattended')
    expect(process.env.MUSE_UNATTENDED_QUEUE).toBeUndefined()
    await createSessionTestController(current, { cwd: root, defaultModelSelection: () => selection })
    await current.plugin(Subagents)
    await current.plugin(WorkspaceController, { documentsDirectory: root })
    await current.plugin(JobsLocal, {})
    current.jobs.attachController('med329-fake-only')
    await current.plugin(Coordinator, row.config)
    await current.plugin(CoordinatorWorker)
    await current.agentPresets.register({ id: 'short-drama', plugins: [] })
    await current.agentPresets.register({ id: 'main-session', plugins: [{ id: 'role', name: 'cordis:coord-main' }] })
    expect(current.sessionCoordinator.mode.unattended).toBe(false)
  }
  return { ctx: current, root, project, requests, paidWrites, historicalTasks, historicalChildren, agent, store, ledger,
    plan, invoke, workspace, directoryFiber, ownedFiber, board, model, coordinator, handle }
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

it.each([true, false])('MED-159 refuses a conflicting project even when the task stays active (actions: %s)', async (withActions) => {
  const fixture = await host({ recorded: false, requireVideoIntent: true, humanRequest: '生成第9集视频。' })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const original = { preview_path: fixture.plan.preview_path, idempotency_key: fixture.plan.idempotencyKey,
    estimated_cost_cny: '1.00', estimate_basis: 'fixture', script_id: fixture.board.scriptId,
    ...(withActions ? { actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [1] } } : {}) }
  const before = await fixture.invoke({ method: 'check_video_scope', ...original })
  expect(before.value).toMatchObject({ items: [{ status: 'covered' }] })
  const scope = before.value as { actions?: { checked_ref: string } }
  if (withActions) expect(scope.actions?.checked_ref).toBeTruthy()
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '进度怎么样？' }] }))
  await fixture.agent.whenIdle()
  const conflict = { ...original, script_id: fixture.board.scriptId + 1 }
  const check = await fixture.invoke({ method: 'check_video_scope', ...conflict })
  const submit = await fixture.invoke({ method: 'submit_video', ...conflict, ...(withActions ? { actions: scope.actions } : {}) })
  expect(check.isError).toBe(true)
  expect(submit.isError).toBe(true)
  expect(fixture.requests.filter(call => call.method === 'PUT')).toHaveLength(0)
  expect(await fixture.ledger.records()).toHaveLength(0)
  expect(ask).not.toHaveBeenCalled()
  const { script_id: _redundant, ...corrected } = original
  const refresh = await fixture.invoke({ method: 'check_video_scope', ...corrected })
  expect(refresh.value).toMatchObject({ items: [{ status: 'covered' }] })
  const updated = refresh.value as { actions?: { checked_ref: string } }
  if (withActions) expect(updated.actions?.checked_ref).toBe(scope.actions?.checked_ref)
  const send = () => fixture.invoke({ method: 'submit_video', ...corrected, ...(withActions ? { actions: updated.actions } : {}) })
  expect((await send()).isError).toBe(false)
  await send()
  expect(fixture.requests.filter(call => call.method === 'PUT')).toHaveLength(1)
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
    expect(serialized).not.toMatch(/复制原话|复述|指定写法/u)
    if (reason !== 'action_record_unreadable') expect((result as { next?: string } | undefined)?.next).toContain('不追问已核实的信息')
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

it('keeps a trial without inventory, actions or estimates read-only after a progress question', async () => {
  const fixture = await host({ requireVideoIntent: true, recorded: false, loopback: true,
    humanRequest: '先生成ep9-p1给我看看', sharedCanvas: true, videoBatchMaxItems: 3 })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const previews = []
  for (const id of [1, 2, 201]) previews.push(await freezeForSubmit(fixture, id))
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '进度怎么样？' }] }))
  await fixture.agent.whenIdle()
  const result = await fixture.invoke({ method: 'check_video_scope', video_previews: previews })
  expect(result.value).toMatchObject({ status: 'needs_inventory', put_sent: false,
    required_fields: ['actions', 'estimated_cost_cny', 'estimate_basis'],
    scope_recovery: { reason: 'actions_missing', grants_approval: false, clarification: 'none_from_this_result' } })
  expect(result.value).not.toHaveProperty('actions')
  expect(fixture.paidWrites).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

it('executes a trial, recovers its original receipt and switches only one pack without asking for a password', async () => {
  const minuteRate = () => 7.5
  const fixture = await host({ requireVideoIntent: true, recorded: false, loopback: true,
    humanRequest: '先生成ep9-p1给我看看', sharedCanvas: true, videoBatchMaxItems: 3, minuteRate,
    canvasTitles: { 1: 'EP09-P1', 2: 'EP09-P2', 201: 'EP26-P1' },
    placements: { 1: { episodeId: 9, episodeCount: 9, sortOrder: 1 }, 2: { episodeId: 9, episodeCount: 9, sortOrder: 2 },
      201: { episodeId: 26, episodeCount: 26, sortOrder: 1 } } })
  Object.assign(fixture.board, { episodeCount: 9 })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const say = async (text: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const one = await freezeForSubmit(fixture, 1)
  const two = await freezeForSubmit(fixture, 2)
  const next = await freezeForSubmit(fixture, 201)
  const cards = await nativeVideo.readVideoBatchPreviews([one, two, next], 3)
  expect(cards.map(card => card.preview.storyboardId)).toEqual([1, 2, 201])
  for (const card of cards) {
    expect(JSON.parse(String(card.preview.payload.modelConfig))).toMatchObject({
      standardId: 11, videoStandardId: 91, duration: 8, genNum: 1, resolution: '720p', ratio: '9:16' })
  }
  const quote = { estimated_cost_cny: (minuteRate() * 8 / 60).toFixed(2), estimate_basis: `目录标准 11/91，${minuteRate()}元/分钟，8秒` }
  const check = async (item: typeof one, id: number) => {
    const result = await fixture.invoke({ method: 'check_video_scope', video_previews: [{ ...item, ...quote }],
      actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [id] } })
    return result.value as { actions?: { checked_ref?: string }; items: { status: string }[] }
  }
  const scopes = async () => {
    const results = [await check(one, 1), await check(two, 2), await check(next, 201)]
    for (const result of results) {
      if (result.items[0]?.status === 'covered') expect(result.actions?.checked_ref).toBeDefined()
      else expect(result.actions).toBeUndefined()
    }
    return { items: results.flatMap(result => result.items), actions: results.map(result => result.actions) }
  }
  const submit = (item: typeof one, actions: unknown, amount = quote.estimated_cost_cny) =>
    fixture.invoke({ method: 'submit_video', ...item, ...quote, estimated_cost_cny: amount, actions })
  await say('进度怎么样？')
  const initial = await scopes()
  expect(initial).toMatchObject({ items: [{ status: 'covered' }, { status: 'not_covered' }, { status: 'not_covered' }] })
  expect((await submit(two, initial.actions[0])).isError).toBe(true)
  expect((await submit(next, initial.actions[0])).isError).toBe(true)
  expect(fixture.paidWrites).toEqual([])
  await say('生成剧变项目 2708 的 EP09-P01（storyboard 1），按现有预览与指纹提交，只做这一条')
  const first = await check(one, 1)
  expect(first.actions?.checked_ref).toBeDefined()
  const accepted = await submit(one, first.actions)
  expect(accepted.isError).toBe(false)
  expect(accepted.value).toMatchObject({ put_sent: true, idempotency_key: one.idempotency_key })
  await say('再重试一次')
  const retry = await check(one, 1)
  expect(retry.actions?.checked_ref).toBeDefined()
  expect((await submit(one, retry.actions)).value).toMatchObject({ replayed: true, put_sent: false, idempotency_key: one.idempotency_key })
  expect(fixture.paidWrites).toEqual([1])
  await say('换 EP09-P02')
  const switched = await scopes()
  expect(switched).toMatchObject({ items: [{ status: 'not_covered' }, { status: 'covered' }, { status: 'not_covered' }] })
  expect(switched.actions[1]?.checked_ref).not.toEqual(first.actions?.checked_ref)
  await submit(two, first.actions)
  await submit(two, switched.actions[1], '1.01')
  expect(fixture.paidWrites).toEqual([1])
  const second = await submit(two, switched.actions[1])
  expect(second.isError).toBe(false)
  expect(second.value).toMatchObject({ put_sent: true, idempotency_key: two.idempotency_key })
  await say('先暂停')
  await say('继续')
  expect(await scopes()).toMatchObject({ items: [{ status: 'not_covered' }, { status: 'not_covered' }, { status: 'not_covered' }] })
  await submit(next, switched.actions[1])
  expect(fixture.paidWrites).toEqual([1, 2])
  expect(ask).not.toHaveBeenCalled()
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

const firstPlanCanvas = { ...scopeCanvas, loopback: false, canvasTitles: { 201: 'EP11-P1', 202: 'EP12-P1', 203: 'EP13-P1' },
  placements: { 201: { episodeCount: 11, episodeId: 311, sortOrder: 1 }, 202: { episodeCount: 12, episodeId: 312, sortOrder: 1 },
    203: { episodeCount: 13, episodeId: 313, sortOrder: 1 } } }

const selectedPackCanvas = { ...scopeCanvas, loopback: false, videoBatchMaxItems: 4,
  canvasTitles: { 201: 'EP27-P1', 202: 'EP27-P2', 203: 'EP27-P3', 204: 'EP28-P1' },
  placements: { 201: { episodeCount: 27, episodeId: 327, sortOrder: 1 }, 202: { episodeCount: 27, episodeId: 327, sortOrder: 2 },
    203: { episodeCount: 27, episodeId: 327, sortOrder: 3 }, 204: { episodeCount: 28, episodeId: 328, sortOrder: 1 } } }

const deliveryFolder = '@Q:\\离线样例\\QA\\项目\\晨光，晚霞\\草稿/ '
const outputNote = deliveryFolder + '把做好的视频放在这个文件夹里，我已登录好了，你看一下。'

it.each([
  { label: 'unchanged', notes: [], allow: true },
  { label: 'destination', notes: [outputNote], allow: true },
  { label: 'folder', notes: [deliveryFolder + '把做好的视频放到这个文件夹里面。'], allow: true },
  { label: 'login', notes: ['我已经登录好了，请检查一下。'], allow: true },
  { label: 'separate', notes: ['我已经登录了你看一下。', deliveryFolder + '做好的视频放在这个文件夹里。'], allow: true },
  { label: 'fresh', notes: [outputNote], allow: true },
  { label: 'single order', notes: [outputNote], allow: true },
  { label: 'readback', notes: [outputNote, '现在进度怎么样了？'], allow: true },
  { label: 'only status', notes: ['已登录，请检查。'], allow: true },
  { label: 'without commission', notes: ['我已登录，你看一下。'], allow: false },
  { label: 'path only', notes: [deliveryFolder], allow: false },
  { label: 'new terms', notes: [deliveryFolder + '把做好的视频放在这个文件夹里面，第6集只做首包。'], allow: false },
  { label: 'unrelated check', notes: [deliveryFolder + '我登录好了你看一下。'], allow: false },
  { label: 'delegation', notes: [outputNote + '视频交给同事来做。'], allow: false },
  { label: 'unreviewed', notes: ['先让我看预览，不要提交。', outputNote], allow: false },
  { label: 'budget hold', notes: ['原预算先停用，暂不生成。', outputNote], allow: false },
  { label: 'switch account', notes: ['我已经登录好了，你换个账户。'], allow: false },
  { label: 'moved', notes: [outputNote], allow: false },
  { label: 'no task', notes: [outputNote], allow: false },
  { label: 'paused', notes: ['暂停制作，不再下单。', outputNote], allow: false },
  { label: 'withdrawn', notes: [outputNote, '停止第6集制作。'], allow: false },
  { label: 'check only', notes: [outputNote + '只检查，先不提交。'], allow: false },
  { label: 'switch', notes: [outputNote + '切换到另一个项目。'], allow: false },
  { label: 'account', notes: [deliveryFolder + '我已换账号登录了，检查一下。'], allow: false },
  { label: 'price', notes: [outputNote + '总预算改成1元。'], allow: false },
  { label: 'change', notes: [outputNote, '不做第6集，只生成第7集。'], allow: false },
  { label: 'reported', notes: ['同事说：' + outputNote], allow: false },
  { label: 'voice', notes: [outputNote + '声线等我确认再提交。'], allow: false },
  { label: 'late binding', notes: [outputNote], allow: false },
  { label: 'changed binding', notes: [outputNote], allow: false },
  { label: 'missing witness', notes: [outputNote], allow: false },
])('MED-248 restored production after $label', async ({ label, notes, allow }) => {
  const requested = label !== 'no task' && label !== 'without commission'
  const ids = [201, 202, 203, 204]
  const selected = ids.slice(0, 3)
  const fixture = await host({ ...scopeCanvas, videoBatchMaxItems: ids.length, restorable: true,
    humanRequest: requested ? '给我生成第6集' : '先了解一下项目。',
    responses: Array.from({ length: 8 }, () => textResponse('已记录。')),
    canvasTitles: { 201: 'EP06-P1', 202: 'EP06-P2', 203: 'EP06-P3', 204: 'EP07-P1' },
    placements: Object.fromEntries(ids.map((id, index) => [id, {
      episodeId: index < 3 ? 306 : 307, episodeCount: index < 3 ? 6 : 7, sortOrder: index % 3 + 1,
    }])) })
  if (!fixture.handle) throw new Error('Expected a restorable session')
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const say = async (text: string) => {
    fixture.agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
    await fixture.agent.whenIdle()
  }
  const config = join(fixture.root, 'project_config.json')
  const parked = join(fixture.root, 'parked.json')
  if (label === 'late binding') await rename(config, parked)
  if (requested && label !== 'single order') await say('我现在要你生成第六集的视频')
  if (label === 'late binding') await rename(parked, config)
  const session = fixture.agent.session
  const stateOf = () => fixture.ctx.sessionProjections.checkpoint(session).jubianPaidVideoIntent?.val
  const initial = paidVideoIntent.stateSchema.parse(stateOf())
  if (label === 'fresh') for (const note of notes) await say(note)
  const previews: PricedPreview[] = []
  for (const id of ids) previews.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '1.00', estimate_basis: 'fixture' })
  const proposal = (include: number[]) => ({ script_id: fixture.board.scriptId, include, operation: 'generate' })
  const check = (include: number[]) => ({ method: 'check_video_scope', actions: proposal(include),
    video_previews: previews.filter((_, index) => include.includes(ids[index]!)) })
  const prechecked = requested && label !== 'late binding' && label !== 'fresh'
  const prior = prechecked ? (await fixture.invoke(check(selected))).value as { actions?: { checked_ref?: string } } : undefined
  if (prechecked) expect(prior?.actions?.checked_ref).toBeDefined()
  if (label === 'changed binding') await writeFile(config, JSON.stringify({ jubian_script_id: 9012 }))
  if (label === 'missing witness') await rename(scopeEvidence.actionPointer(fixture.ledger.root, fixture.agent.id), parked)
  if (label === 'moved') {
    const other = join(fixture.root, 'other')
    await mkdir(other)
    await copyFile(config, join(other, 'project_config.json'))
    await fixture.ctx.workingDirectory.set(fixture.agent, other)
  }
  if (label !== 'fresh') for (const note of notes) await say(note)
  const before = stateOf()
  await fixture.ctx.sessions.flush(session)
  await fixture.handle.dispose()
  const { agent } = await fixture.ctx.agents.resume({ resumeSessionId: fixture.agent.id, agentOptions: selection })
  expect(agent.session).not.toBe(session)
  expect(fixture.ctx.sessionProjections.checkpoint(agent.session).jubianPaidVideoIntent?.val).toEqual(before)
  const invoke = (call: string, args: Record<string, unknown>) => executeToolFixture(fixture.ctx, {
    callId: ToolCallId('continuity-' + call), name: 'jubian_storyboard', arguments: args, signal: new AbortController().signal, agent,
  })
  const checked = await invoke('check', check(selected))
  const actions = (checked.value as { actions?: { checked_ref?: string } } | undefined)?.actions
  const submit = { method: 'submit_video_batch', video_previews: previews.slice(0, 3) }
  if (allow) {
    expect(actions?.checked_ref).toBeDefined()
    expect(initial.grantId).toBeTruthy()
    expect(before).toMatchObject({ grantId: initial.grantId, messageId: initial.messageId })
    expect(checked.value).toMatchObject({ actions: { include: selected }, items: selected.map(() => ({ status: 'covered' })) })
    expect((await invoke('outside', check([204]))).value ?? {}).not.toHaveProperty('actions.checked_ref')
    const result = await invoke('submit', { ...submit, actions })
    expect(result.value).toMatchObject({ results: selected.map(storyboard_id => ({ storyboard_id, put_sent: true })) })
    await invoke('replay', { ...submit, actions })
    expect(fixture.paidWrites.toSorted()).toEqual(selected)
  } else {
    expect(actions?.checked_ref).toBeUndefined()
    if (prior?.actions) await invoke('stale', { ...submit, actions: prior.actions })
    await invoke('unchecked', { ...submit, actions: proposal(selected) })
    expect(fixture.paidWrites).toEqual([])
  }
  expect(await fixture.ledger.records()).toHaveLength(fixture.paidWrites.length)
  for (const [index, preview] of previews.entries()) {
    const record = await fixture.ledger.find(preview.idempotency_key)
    if (allow && selected.includes(ids[index]!)) expect(record).toMatchObject({ outcome: 'accepted' })
    else expect(record).toBeUndefined()
  }
  expect(ask).not.toHaveBeenCalled()
})

const selectedPackDispatch = '第27集第二包确认好了，给剧变提交生成视频。'

it.each(['submit_video', 'submit_video_batch'] as const)('MED-232 requires free recheck after settlement change: %s', async (method) => {
  const fixture = await host({ ...selectedPackCanvas, humanRequest: selectedPackDispatch })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const video_previews = [{ ...await freezeForSubmit(fixture, 202), estimated_cost_cny: '0.50', estimate_basis: 'fixture' }]
  const actions = { operation: 'generate', script_id: fixture.board.scriptId, include: [202] }
  const check = async () => {
    const result = await fixture.invoke({ method: 'check_video_scope', video_previews, actions })
    expect(result.isError).toBe(false)
    return (result.value as { actions: typeof actions & { checked_ref: string } }).actions
  }
  const first = await check()
  const { credentialRef } = await import('@deepseek-ai/dsh-credentials')
  const { JUBIAN_TOKEN_REF } = await import('@deepseek-ai/dsh-jubian')
  fixture.ctx.emit('credentials/reference-updated', credentialRef('UNRELATED_FIXTURE'))
  expect(await check()).toEqual(first)
  fixture.ctx.emit('credentials/reference-updated', credentialRef(JUBIAN_TOKEN_REF))
  const submit = (checked: typeof first) => fixture.invoke({ method, actions: checked,
    ...(method === 'submit_video' ? video_previews[0] : { video_previews }) })
  expect((await submit(first)).isError).toBe(true)
  expect(fixture.requests.filter(request => request.method === 'PUT')).toHaveLength(0)
  expect(await fixture.ledger.records()).toHaveLength(0)
  const latest = await check()
  expect(latest.checked_ref).not.toBe(first.checked_ref)
  expect((await submit(latest)).isError).toBe(false)
  expect(fixture.requests.filter(request => request.method === 'PUT')).toHaveLength(1)
  expect(ask).not.toHaveBeenCalled()
})

it('MED-434 refuses a checked preview when a credential change cannot be persisted', async () => {
  const fixture = await host({ ...selectedPackCanvas, humanRequest: selectedPackDispatch })
  const preview = { ...await freezeForSubmit(fixture, 202), estimated_cost_cny: '0.50', estimate_basis: 'fixture' }
  const proposal = { operation: 'generate', script_id: fixture.board.scriptId, include: [202] }
  const checked = await fixture.invoke({ method: 'check_video_scope', ...preview, actions: proposal })
  expect(checked.value).toHaveProperty('actions.checked_ref')
  await mkdir(join(fixture.ledger.root, 'video-order-context'))
  const { credentialRef } = await import('@deepseek-ai/dsh-credentials')
  const { JUBIAN_TOKEN_REF } = await import('@deepseek-ai/dsh-jubian')
  fixture.ctx.emit('credentials/reference-updated', credentialRef(JUBIAN_TOKEN_REF))
  const submit = await fixture.invoke({ method: 'submit_video', ...preview, actions: (checked.value as { actions: unknown }).actions })
  expect(submit.isError).toBe(true)
  expect(JSON.stringify(submit.content)).toContain('结算配置变更记录无法核实')
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it.each([
  [selectedPackDispatch, 202, true],
  ['第27集第二包我确认了，请给我做成视频。', 202, true],
  [selectedPackDispatch, 203, false],
  [selectedPackDispatch, 204, false],
  ['第27集第二包确认好了，等我看完再给剧变提交生成视频。', 202, false],
  ['第27集第二包尚未确认好，给剧变提交生成视频。', 202, false],
  ['第27集第二包的封面确认好了，给剧变提交生成视频。', 202, false],
  ['第27集第二包确认好了，请同事给剧变提交生成视频。', 202, false],
  ['请把“第27集第二包确认好了，给剧变提交生成视频”写到台词里。', 202, false],
  ['第27集第二包确认好了，先把预览发我，别给剧变提交生成视频。', 202, false],
  ['第27集第二包确认好了，给剧变提交生成视频。先暂停。', 202, false],
  [`${selectedPackDispatch}项目预算不超过0.20元。`, 202, false],
] as const)('MED-141 verifies the selected pack and an independent dispatch: %s', async (humanRequest, id, allowed) => {
  const fixture = await host({ ...selectedPackCanvas, humanRequest })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const video_previews = [{ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '0.50', estimate_basis: 'fixture' }]
  const actions = { operation: 'generate', script_id: fixture.board.scriptId, include: [id] }
  const result = await fixture.invoke({ method: 'check_video_scope', video_previews, actions })
  const checked = (result.value as { actions?: typeof actions & { checked_ref?: string } } | undefined)?.actions
  expect(Boolean(checked?.checked_ref)).toBe(allowed)
  const submission = { method: 'submit_video_batch', video_previews, actions: checked ?? actions }
  await fixture.invoke(submission)
  await fixture.invoke(submission)
  expect(fixture.requests.filter(request => request.method === 'PUT')).toHaveLength(allowed ? 1 : 0)
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  ['我为第12集做配乐，你只生成视频。', true],
  ['第12集帮忙生成视频，配乐最后由同事负责。', true],
  ['生成第12集视频，镜头全部升高清。', true],
  ['把第11集现有的视频转高清，帮我生成第12集的视频。', true],
  ['我做第12集视频，字幕是你的事。', false],
  ['我给第12集生成视频，你只做字幕。', false],
  ['同事生成第12集视频，封面让你做。', false],
  ['第12集先等我审完分镜，才能出视频。', false],
  ['只管第12集的音乐，视频我会自己做。', false],
  ['只把第11集的现有视频转高清。', false],
  ['把第12集现有的视频转高清，再生成第12集视频。', false],
  ['把第11集现有的视频转高清，等我确认后再生成第12集的视频。', false],
  ['第12集先只核对试镜预算，别付费，镜头全部升高清。', false],
  ['第12集出完只通知我，不新增制作订单。', false],
] as const)('MED-135 keeps paid generation within the operator’s production role: %s', async (humanRequest, allowed) => {
  const fixture = await host({ ...firstPlanCanvas, humanRequest })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const price = async (id: number) => ({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '0.50', estimate_basis: 'fixture' })
  const target = await price(202)
  const other = await price(201)
  const proposal = { operation: 'generate', script_id: fixture.board.scriptId, include: [202] }
  const check = await fixture.invoke({ method: 'check_video_scope', video_previews: [target], actions: proposal })
  const checked = (check.value as { actions?: typeof proposal & { checked_ref?: string } } | undefined)?.actions
  expect(Boolean(checked?.checked_ref)).toBe(allowed)
  const wrong = await fixture.invoke({ method: 'check_video_scope', video_previews: [other], actions: { ...proposal, include: [201] } })
  expect(wrong.value ?? {}).not.toHaveProperty('actions.checked_ref')
  await fixture.invoke({ method: 'submit_video_batch', video_previews: [other], actions: { ...(checked ?? proposal), include: [201] } })
  expect(fixture.requests.filter(request => request.method === 'PUT')).toHaveLength(0)
  const submit = { method: 'submit_video_batch', video_previews: [target], actions: checked ?? proposal }
  const receipt = await fixture.invoke(submit)
  if (allowed) {
    expect(receipt.isError).toBe(false)
    await fixture.invoke(submit)
  }
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.requests.filter(request => request.method === 'PUT')).toHaveLength(allowed ? 1 : 0)
})

it.each([
  ['第8集的视频用现有的做高清，第7集给我重新生成视频。', 7, 8, true],
  ['第七集先生成视频，第八集先不生成，我只要高清。', 7, 8, true],
  ['把第24集原来的视频转高清，再帮我生成第23集的视频。', 23, 24, true],
  ['第8集的视频用现有的做高清，第7集给我重新生成视频，等我确认后再提交。', 7, 8, false],
  ['第七集先生成视频，第七集先不生成，我只要高清。', 7, 8, false],
  ['把第24集原来的视频转高清，再帮我生成第24集的视频。', 24, 23, false],
  ['把第24集原来的视频转高清，再由同事生成第23集的视频。', 23, 24, false],
  ['第8集的视频用现有的做高清，第7集给我重新生成视频，只报价。', 7, 8, false],
  ['第8集的视频用现有的做高清，第7集给我重新生成视频最多0.49元。', 7, 8, false],
  ['第8集的视频用现有的做高清，第7集交给同事生成视频。', 7, 8, false],
  ['先把第24集原来的视频转高清，再帮我生成第23集的视频。', 23, 24, false],
  ['第七集先生成视频，第八集先不生成，我只要高清，先别付费。', 7, 8, false],
] as const)('MED-240 keeps a separate finishing operand out of generation: %s', async (humanRequest, target, existing, allowed) => {
  const fixture = await host({ ...scopeCanvas, humanRequest, referenceModel: true,
    canvasTitles: { 201: `EP${target}-P1`, 202: `EP${existing}-P1` },
    placements: { 201: { episodeCount: target, episodeId: 300 + target, sortOrder: 1 },
      202: { episodeCount: existing, episodeId: 300 + existing, sortOrder: 1 } } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const price = async (card: number) => ({ ...await freezeForSubmit(fixture, card), estimated_cost_cny: '0.50', estimate_basis: 'fixture' })
  const active = await price(201)
  const old = await price(202)
  const check = (include: number[]) => fixture.invoke({ method: 'check_video_scope',
    video_previews: [active, old], actions: { operation: 'generate', script_id: fixture.board.scriptId,
      include, exclude: [201, 202].filter(card => !include.includes(card)) } })
  for (const wrong of [[202], [201, 202]]) expect((await check(wrong)).value ?? {}).not.toHaveProperty('actions.checked_ref')
  const result = await check([201])
  const checked = (result.value as { actions?: { checked_ref: string } } | undefined)?.actions
  expect(Boolean(checked?.checked_ref)).toBe(allowed)
  const submit = (item: PricedPreview) => fixture.invoke({ method: 'submit_video_batch', video_previews: [item],
    ...(checked ? { actions: checked } : {}) })
  await submit(old)
  expect(fixture.paidWrites).toEqual([])
  await submit(active)
  await submit(active)
  expect(fixture.paidWrites).toEqual(allowed ? [201] : [])
  expect(fixture.requests.some(request => request.path.includes('hdConversion'))).toBe(false)
  expect(ask).not.toHaveBeenCalled()
})

it('MED-240 does not buy a redo when an original order appears after checking', async () => {
  const fixture = await host({ ...firstPlanCanvas, loopback: true, referenceModel: true,
    humanRequest: '第11集的视频用现有的做高清，第12集给我重新生成视频。' })
  const preview = { ...await freezeForSubmit(fixture, 202), estimated_cost_cny: '0.50', estimate_basis: 'fixture' }
  const result = await fixture.invoke({ method: 'check_video_scope', video_previews: [preview],
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [202] } })
  expect(result.value).toHaveProperty('actions.checked_ref')
  fixture.historicalTasks.push({ id: 47, scriptId: fixture.board.scriptId, taskType: 1, taskStatus: 'submit',
    episodeId: 312, episodeCount: 12, storyboardId: 202 })
  await fixture.invoke({ method: 'submit_video_batch', video_previews: [preview], actions: (result.value as { actions: unknown }).actions })
  expect(fixture.paidWrites).toEqual([])
})

it.each([true, false])('MED-135 restores only the authorized generation range: %s', async (hasWitness) => {
  const fixture = await host({ ...firstPlanCanvas, restorable: true,
    humanRequest: '请生成第12集视频，画面全部转高清。' })
  const owner = fixture.handle
  if (!owner) throw new Error('Missing restorable test session')
  const session = fixture.agent.session
  const price = async (id: number) => ({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '0.50', estimate_basis: 'fixture' })
  const target = await price(202)
  const other = await price(201)
  const directory = join(fixture.ledger.root, 'video-episode-contexts')
  const witnesses = (await readdir(directory).catch(() => [])).filter(name => name.endsWith('.active'))
  expect(witnesses).toHaveLength(1)
  if (!hasWitness) await rm(join(directory, witnesses[0]!))
  await fixture.ctx.sessions.flush(session)
  await owner.dispose()
  const { agent } = await fixture.ctx.agents.resume({ resumeSessionId: fixture.agent.id, agentOptions: selection })
  expect(agent.session).not.toBe(session)
  const proposal = { operation: 'generate', script_id: fixture.board.scriptId, include: [202] }
  const invoke = (method: string, callId: string, previews: PricedPreview[], actions: typeof proposal = proposal) =>
    executeToolFixture(fixture.ctx, {
      callId: ToolCallId(callId), name: 'jubian_storyboard', arguments: { method, video_previews: previews, actions },
      signal: new AbortController().signal, agent,
    })
  const read = await invoke('check_video_scope', 'recovered-video-role', [target])
  const checked = (read.value as { actions?: typeof proposal & { checked_ref?: string } } | undefined)?.actions
  expect(Boolean(checked?.checked_ref)).toBe(hasWitness)
  const wrong = await invoke('check_video_scope', 'reopened-wrong-episode', [other], { ...proposal, include: [201] })
  expect(wrong.value ?? {}).not.toHaveProperty('actions.checked_ref')
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '暂停制作，别再下单。' }] }))
  await agent.whenIdle()
  const paused = await invoke('check_video_scope', 'paused-video-role', [target])
  expect(paused.value ?? {}).not.toHaveProperty('actions.checked_ref')
  await invoke('submit_video_batch', 'old-video-role', [target], checked)
  expect(fixture.requests.filter(request => request.method === 'PUT')).toHaveLength(0)
})

it.each([
  ['劳驾，用现成的分镜把第12到第13集做成视频，剪辑我负责。', true],
  ['请把第12和第13集做成视频，仅在正片中加配乐。', true],
  ['请生成第12和第13集的视频，字幕仅加在成片中。', true],
  ['第12和第13集已有成片，只在成片里加片尾。', false],
  ['请生成第12和第13集的视频，等后期确认片尾后再提交。', false],
  ['第12和第13集的视频由同事生成，只在成片里加片尾。', false],
  ['第12和第13集只看预览，只在成片里加片尾。', false],
  ['请把第12和第13集做成视频，只在成片里加片尾。先不要提交。', false],
  ['请把第12和第13集做成视频，只有成片里带片尾的原卡才生成。', false],
] as const)('MED-125 uses independent first-turn input and finishing evidence: %s', async (humanRequest, allowed) => {
  const fixture = await host({ ...firstPlanCanvas, humanRequest })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const price = async (id: number) => ({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '0.50', estimate_basis: 'fixture' })
  const video_previews = [await price(202), await price(203)]
  const actions = { operation: 'generate', script_id: fixture.board.scriptId, include: [202, 203] }
  const result = await fixture.invoke({ method: 'check_video_scope', video_previews, actions })
  const checked = (result.value as { actions?: typeof actions & { checked_ref?: string } } | undefined)?.actions
  expect(Boolean(checked?.checked_ref)).toBe(allowed)
  const outside = await fixture.invoke({ method: 'check_video_scope', video_previews: [await price(201)],
    actions: { ...actions, include: [201] } })
  expect(outside.value ?? {}).not.toHaveProperty('actions.checked_ref')
  const submit = { method: 'submit_video_batch', video_previews, actions: checked ?? actions }
  const reply = await fixture.invoke(submit)
  if (allowed) {
    expect(reply.isError).toBe(false)
    await fixture.invoke(submit)
  }
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.requests.filter(request => request.method === 'PUT')).toHaveLength(allowed ? 2 : 0)
})

it.each([
  ['MED-125', true, firstPlanCanvas, '请将第12和第13集做成视频，只在成片里加片尾。'],
  ['MED-125', false, firstPlanCanvas, '请将第12和第13集做成视频，只在成片里加片尾。'],
  ['MED-141', true, selectedPackCanvas, selectedPackDispatch],
  ['MED-141', false, selectedPackCanvas, selectedPackDispatch],
] as const)('%s recovers the first-turn evidence only with its live record: %s', async (_tag, witnessPresent, canvas, humanRequest) => {
  const fixture = await host({ ...canvas, restorable: true, humanRequest })
  const original = fixture.handle
  if (!original) throw new Error('Missing restorable test session')
  const session = fixture.agent.session
  const preview = { ...await freezeForSubmit(fixture, 202), estimated_cost_cny: '0.50', estimate_basis: 'fixture' }
  const proposal = { operation: 'generate', script_id: fixture.board.scriptId, include: [202] }
  const directory = join(fixture.ledger.root, 'video-episode-contexts')
  const witnesses = (await readdir(directory).catch(() => [])).filter(name => name.endsWith('.active'))
  expect(witnesses).toHaveLength(1)
  if (!witnessPresent) await rm(join(directory, witnesses[0]!))
  await fixture.ctx.sessions.flush(session)
  await original.dispose()
  const { agent } = await fixture.ctx.agents.resume({ resumeSessionId: fixture.agent.id, agentOptions: selection })
  expect(agent.session).not.toBe(session)
  const invoke = (method: string, callId: string, actions: typeof proposal = proposal) => executeToolFixture(fixture.ctx, {
    callId: ToolCallId(callId), name: 'jubian_storyboard', arguments: { method, video_previews: [preview], actions },
    signal: new AbortController().signal, agent,
  })
  const check = await invoke('check_video_scope', 'reopened-placement')
  const checked = (check.value as { actions?: typeof proposal & { checked_ref?: string } } | undefined)?.actions
  expect(Boolean(checked?.checked_ref)).toBe(witnessPresent)
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '先暂停生成。' }] }))
  await agent.whenIdle()
  const paused = await invoke('check_video_scope', 'paused-placement')
  expect(paused.value ?? {}).not.toHaveProperty('actions.checked_ref')
  await invoke('submit_video_batch', 'stale-placement', checked)
  expect(fixture.requests.filter(request => request.method === 'PUT')).toHaveLength(0)
})

it.each([
  ['从第12集起连续制作2集视频，字幕由我处理。', 'both'],
  ['把第12集和第13集做成视频，配乐由后期同事完成。', 'both'],
  ['我只留着第11集自己做。第12和第13集你生成视频。', 'both'],
  ['我只留着第11集自己做。第11和第12集你生成视频。', 'neither'],
  ['从第12集开始只要2集视频，字幕由我处理。', 'neither'],
  ['从第12集开始连续制作2集视频，配乐审核以后再下单。', 'neither'],
  ['同事说从第12集开始连续制作2集视频，字幕由我处理。', 'neither'],
  ['从第12集开始连续制作2集视频，字幕由我处理。先不提交。', 'neither'],
  ['从第12集开始连续制作2集视频，字幕由我处理。只查报价。', 'neither'],
  ['把第12集和第13集做成视频，配乐由后期同事完成后再开始。', 'neither'],
  ['第12和第13集的视频由同事负责生成，字幕由我完成。', 'neither'],
] as const)('MED-115 binds the first production scope and keeps blockers: %s', async (humanRequest, intended) => {
  const fixture = await host({ ...firstPlanCanvas, humanRequest })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const preview = async (id: number) => ({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '0.50', estimate_basis: 'fixture' })
  const entries = [await preview(202), await preview(203)]
  const held = await preview(201)
  const proposal = { operation: 'generate', script_id: fixture.board.scriptId, include: [202, 203] }
  const scope = await fixture.invoke({ method: 'check_video_scope', video_previews: entries, actions: proposal })
  const outside = await fixture.invoke({ method: 'check_video_scope', video_previews: [held], actions: { ...proposal, include: [201] } })
  expect(outside.value ?? {}).not.toHaveProperty('actions.checked_ref')
  const actions = (scope.value as { actions?: { checked_ref?: string } } | undefined)?.actions
  const submission = { method: 'submit_video_batch', video_previews: entries, actions: actions?.checked_ref ? actions : proposal }
  if (intended === 'both') {
    expect(typeof actions?.checked_ref).toBe('string')
    expect((await fixture.invoke(submission)).isError).toBe(false)
    await fixture.invoke(submission)
  } else {
    expect(scope.value ?? {}).not.toHaveProperty('actions.checked_ref')
    await fixture.invoke(submission)
  }
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.requests.filter(request => request.method === 'PUT')).toHaveLength(intended === 'both' ? 2 : 0)
})

it.each([true, false])('MED-115 requires the live count instruction after reopening and respects a later pause: %s', async (witnessPresent) => {
  const fixture = await host({ ...firstPlanCanvas, restorable: true,
    humanRequest: '从第12集开始连续生成2集视频，字幕由我处理。' })
  const original = fixture.handle
  if (!original) throw new Error('Missing restorable test session')
  const preview = { ...await freezeForSubmit(fixture, 202), estimated_cost_cny: '0.50', estimate_basis: 'fixture' }
  const proposal = { operation: 'generate', script_id: fixture.board.scriptId, include: [202] }
  const argumentsBase = { actions: proposal, video_previews: [preview] }
  const before = fixture.ctx.sessionProjections.checkpoint(fixture.agent.session).jubianPaidVideoIntent?.val
  expect(before).toHaveProperty('board.mode', 'execute')
  const directory = join(fixture.ledger.root, 'video-episode-contexts')
  const witnesses = (await readdir(directory)).filter(name => name.endsWith('.active'))
  expect(witnesses).toHaveLength(1)
  if (!witnessPresent) await rm(join(directory, witnesses[0]!))
  await fixture.ctx.sessions.flush(fixture.agent.session)
  await original.dispose()
  const { agent } = await fixture.ctx.agents.resume({ resumeSessionId: fixture.agent.id, agentOptions: selection })
  expect(agent.session).not.toBe(fixture.agent.session)
  const invoke = (method: string, callId: string, actions: typeof proposal = proposal) => executeToolFixture(fixture.ctx, {
    callId: ToolCallId(callId), name: 'jubian_storyboard', arguments: { ...argumentsBase, method, actions },
    signal: new AbortController().signal, agent,
  })
  const check = await invoke('check_video_scope', 'recovered-count')
  const actions = (check.value as { actions?: typeof proposal & { checked_ref?: string } } | undefined)?.actions
  expect(Boolean(actions?.checked_ref)).toBe(witnessPresent)
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '先暂停制作。' }] }))
  await agent.whenIdle()
  const stopped = await invoke('check_video_scope', 'stopped-count')
  expect(stopped.value ?? {}).not.toHaveProperty('actions.checked_ref')
  await invoke('submit_video_batch', 'no-old-purchase', actions)
  expect(fixture.requests.filter(request => request.method === 'PUT')).toHaveLength(0)
})

it.each([
  ['第11集早已出片，留着。请生成第12集和第13集的视频。', true],
  ['第12到13集的视频交给你生成，配乐交给小周。', true],
  ['第11集我自己做，其余第12、13集的视频你来生成。', true],
  ['第12到13集的视频交给你生成，等剪辑审核通过后再下单。', false],
  ['第11集我自己做，其余集的视频你来生成。', false],
  ['第12到13集的视频交给你生成，剪辑交给小周。先不要提交。', false],
  ['第12到13集的视频让小周制作，配乐由我负责。', false],
  ['第12到13集的视频交给你生成，配乐交给小周确认后再开始。', false],
] as const)('binds only the first operator’s scoped production after separating duties: %s', async (humanRequest, permitted) => {
  const fixture = await host({ ...firstPlanCanvas, humanRequest })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const price = async (id: number) => ({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '0.50', estimate_basis: 'fixture' })
  const held = await price(201)
  const previews = [await price(202), await price(203)]
  const action = { operation: 'generate', script_id: fixture.board.scriptId, include: [202, 203] }
  const scope = await fixture.invoke({ method: 'check_video_scope', video_previews: previews, actions: action })
  const heldScope = await fixture.invoke({ method: 'check_video_scope', video_previews: [held], actions: { ...action, include: [201] } })
  expect(heldScope.value ?? {}).not.toHaveProperty('actions.checked_ref')
  if (permitted) {
    const actions = (scope.value as { actions?: { checked_ref?: string } } | undefined)?.actions
    expect(actions?.checked_ref).toEqual(expect.any(String))
    expect((await fixture.invoke({ method: 'submit_video_batch', video_previews: previews, actions })).isError).toBe(false)
  } else {
    expect(scope.value ?? {}).not.toHaveProperty('actions.checked_ref')
    expect((await fixture.invoke({ method: 'submit_video_batch', video_previews: previews, actions: action })).isError).toBe(true)
  }
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.requests.filter(request => request.method === 'PUT')).toHaveLength(permitted ? 2 : 0)
})

it.each([true, false])('requires the live first-production witness across a JSONL re-open: %s', async (witnessPresent) => {
  const fixture = await host({ ...firstPlanCanvas, restorable: true,
    humanRequest: '第11集已经出片，保留原样。请生成第12集和第13集的视频。' })
  const handle = fixture.handle
  if (!handle) throw new Error('Missing restorable test session')
  const preview = { ...await freezeForSubmit(fixture, 202), estimated_cost_cny: '0.50', estimate_basis: 'fixture' }
  const constraints = { video_previews: [preview], actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [202] } }
  const session = fixture.agent.session
  const before = fixture.ctx.sessionProjections.checkpoint(session).jubianPaidVideoIntent?.val
  expect(before).toHaveProperty('board.mode', 'execute')
  const directory = join(fixture.ledger.root, 'video-episode-contexts')
  const witnesses = (await readdir(directory)).filter(file => file.endsWith('.active'))
  expect(witnesses).toHaveLength(1)
  if (!witnessPresent) await rm(join(directory, witnesses[0]!))
  await fixture.ctx.sessions.flush(session)
  await handle.dispose()
  const { agent } = await fixture.ctx.agents.resume({ resumeSessionId: fixture.agent.id, agentOptions: selection })
  expect(agent.session).not.toBe(session)
  const after = fixture.ctx.sessionProjections.checkpoint(agent.session).jubianPaidVideoIntent?.val
  expect(after).toEqual(before)
  const scope = await executeToolFixture(fixture.ctx, { callId: ToolCallId('restored-first-production'), name: 'jubian_storyboard',
    arguments: { method: 'check_video_scope', ...constraints }, signal: new AbortController().signal, agent })
  if (witnessPresent) expect(scope.value).toHaveProperty('actions.checked_ref', expect.any(String))
  else expect(scope.value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect(fixture.requests.filter(request => request.method === 'PUT')).toHaveLength(0)
})

it('carries the original pair into a free quoted check without copying keys or asking the owner', async () => {
  const fixture = await host({ ...scopeCanvas, loopback: false, humanRequest: '生成第11集P1视频，生成第12集P1视频。',
    canvasTitles: { 201: 'EP11-P1', 203: 'EP12-P1' },
    placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 }, 203: { episodeId: 712, episodeCount: 12, sortOrder: 1 } } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const prepare = async (card: number) => {
    const reply = await fixture.invoke({ method: 'prepare_video', storyboard_id: card, project_dir: fixture.root })
    expect(reply.isError).toBe(false)
    const plan = reply.value as typeof fixture.plan & {
      submission_ref: { preview_path: string; idempotency_key: string }
      video_submission_scope: unknown
      scope_check: { input: { method: string; video_previews: [{ preview_path: string; idempotency_key: string }] } }
    }
    expect(plan.scope_check, JSON.stringify(plan.video_submission_scope)).toEqual({
      input: { method: 'check_video_scope', video_previews: [plan.submission_ref] },
      per_preview_fields: ['estimated_cost_cny', 'estimate_basis'], actions_location: 'top_level',
      required_top_level: ['actions'],
      grants_approval: false,
    })
    expect(plan.submission_ref).toEqual({ preview_path: plan.preview_path, idempotency_key: plan.idempotencyKey })
    expect(JSON.stringify(reply.content)).toContain('per_preview_fields')
    return plan.scope_check.input
  }
  const model = fixture.model
  const rate = 0.125
  const quote = { estimated_cost_cny: (rate * model.duration * model.genNum).toFixed(2),
    estimate_basis: `Offline catalogue ${model.modelId} ${model.resolution} CNY ${rate}/s × ${model.duration}s` }
  const request = async (card: number) => {
    const input = await prepare(card)
    const actions = { operation: 'generate', script_id: fixture.board.scriptId, include: [card] }
    return { ...input, video_previews: input.video_previews.map(item => ({ ...item, ...quote })), actions }
  }
  const first = await request(201)
  expect((await fixture.invoke(first)).value).toMatchObject({ put_sent: false, actions: { include: [201] } })
  const second = await request(203)
  const result = await fixture.invoke(second)
  expect(result.value, JSON.stringify(result.content)).toMatchObject({ put_sent: false,
    items: [{ storyboard_id: 203, status: 'covered' }], actions: { include: [203], target_refs: [2] } })
  const original = second.video_previews[0]!
  const prior = first.video_previews[0]!
  const batch = { ...second, video_previews: [prior, original], actions: { ...second.actions, include: [201, 203] } }
  const together = await fixture.invoke(batch)
  expect(together.value, JSON.stringify(together.content)).toMatchObject({ put_sent: false,
    items: [{ storyboard_id: 201, status: 'covered' }, { storyboard_id: 203, status: 'covered' }] })
  const checked = (result.value as { actions: unknown }).actions
  for (const invalid of [
    { ...second, video_previews: [{ preview_path: original.preview_path, ...quote }] },
    { ...second, video_previews: [{ ...original, idempotency_key: prior.idempotency_key }] },
    { ...second, video_previews: [{ ...original, estimated_cost_cny: '0' }] },
    { ...second, actions: checked, video_previews: [{ ...original, estimated_cost_cny: '1.01' }] },
    { ...batch, actions: { ...batch.actions, max_cents: 150 } },
    { ...batch, video_previews: [prior, prior] },
    { ...second, actions: { ...second.actions, ...quote }, video_previews: [{ preview_path: original.preview_path,
      idempotency_key: original.idempotency_key }] },
  ]) {
    const refused = await fixture.invoke(invalid)
    expect(refused.isError, JSON.stringify(refused.content)).toBe(true)
    expect(refused.value).toBeUndefined()
  }
  const missing = await fixture.invoke({ ...second, video_previews: [{ preview_path: original.preview_path,
    idempotency_key: original.idempotency_key }] })
  expect(missing.value).toMatchObject({ put_sent: false, required_fields: ['estimated_cost_cny', 'estimate_basis'] })
  for (const text of ['全部暂停', '只预览第12集P1，不生成视频']) {
    fixture.agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
    await fixture.agent.whenIdle()
    const preview = await fixture.invoke({ method: 'prepare_video', storyboard_id: 203, project_dir: fixture.root })
    expect(preview.isError).toBe(false)
    expect(preview.value).not.toHaveProperty('scope_check')
    const held = await fixture.invoke(second)
    expect(JSON.stringify(held.value ?? {})).not.toContain('checked_ref')
  }
  expect(ask).not.toHaveBeenCalled()
  expect(await fixture.ledger.records()).toEqual([])
  expect(fixture.requests.every(call => call.method === 'GET')).toBe(true)
})

it.each(['unchanged', 'cold', 'resumed', 'resumed-cold', 'stopped', 'peer',
  'changed', 'wrong-project', 'blocked', 'missing-wait', 'no-task'] as const)(
  'MED-247 reads existing work after a later voice workflow without modifying the goal: %s', async (mode) => {
    const resuming = mode === 'resumed' || mode === 'resumed-cold'
    const responses: ConstructorParameters<typeof MockAdapter>[0] = [textResponse('准备原任务。')]
    const fixture = await host({ ...scopeCanvas, loopback: false, restorable: true,
      sessionVideoSelection: resuming,
      ...(resuming ? { episodeInventory: [{ id: 504, episodeCount: 4 }, { id: 505, episodeCount: 5 }] } : {}),
      humanRequest: mode === 'no-task' || resuming ? '打开项目，先查看资料。' : '第1到34集按剧本做成视频，全部转高清。',
      responses, canvasTitles: { 201: 'EP04-P1', 202: 'EP05-P1' },
      placements: { 201: { episodeId: 504, episodeCount: 4, sortOrder: 1 }, 202: { episodeId: 505, episodeCount: 5, sortOrder: 1 } },
      canvasPrompts: { 201: '@[Lead](lead) speaks.\n【配音指令】\nLead：“回来了。”' } })
    const { ctx, ledger } = fixture
    const handle = fixture.handle
    if (!handle) throw new Error('Missing restorable session')
    let agent = fixture.agent
    const ask = vi.fn()
    ctx.provide('userQuestions', { ask })
    if (resuming) {
      fixture.coordinator.mode.unattended = false
      agent.session.append('jubian/video-selection', { selection: { key: 'observation-model', revision: 1,
        modelName: 'Fixture model', platformId: fixture.model.platformId, standardId: fixture.model.standardId,
        modelId: fixture.model.modelId, resolution: fixture.model.resolution, genTypes: [fixture.model.genType],
        ratios: [fixture.model.ratio], maxDurationSeconds: null } })
      responses.push(textResponse('保留既定范围。'))
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '第1到34集按剧本做成视频，全部转高清。' }] }))
      await agent.whenIdle()
    }
    await ctx.plugin(GoalService)
    await ctx.plugin(GoalTools)
    const created = ctx.goals.create(agent, { objective: '完成原来明确的生产范围' })
    await writeFile(join(fixture.project, 'project_config.json'), JSON.stringify({ jubian_script_id: fixture.board.scriptId,
      project_bible: { characters: [{ name: 'Lead', character_id: 'lead', asset_id: 81285, voice_profiles: [{ voice_period_id: 'adult' }] }] } }))
    const previous = 'f'.repeat(64)
    await ledger.begin({ method: 'storyboard_native_submit', idempotencyKey: previous, scriptId: fixture.board.scriptId,
      requestSha256: 'a'.repeat(64), videoStoryboardId: 199, beforeTaskIds: [],
      voiceSampleSlots: ['asset:81285/adult'], quotedAmount: '1.00', quoteUnit: 'CNY' })
    await ledger.settle(previous, { outcome: 'accepted', httpStatus: 200, applicationCode: 200, responseSha256: null })
    const preview = { ...await freezeForSubmit(fixture, 201), estimated_cost_cny: '1.00', estimate_basis: 'fixture' }
    const action = { script_id: fixture.board.scriptId, include: [201], operation: 'generate' }
    const payload = (options: GenerateOptions) => {
      const reply = options.messages.findLast(message => message.role === 'tool')
      if (!reply) throw new Error('Missing tool result')
      return returnedPayload(reply)
    }
    const say = async (text: string, steps: ConstructorParameters<typeof MockAdapter>[0] = [], peer = false) => {
      responses.push(...steps, textResponse('保留现有结果。'))
      agent.followup(createUserMessage({ source: peer ? { kind: 'user', principal: { kind: 'fixture-peer' } } : { kind: 'user' },
        content: [{ type: 'text', text }] }))
      await agent.whenIdle()
    }
    if (mode !== 'missing-wait' && mode !== 'no-task') {
      responses.push(toolCallResponse('247-check', 'jubian_storyboard', { method: 'check_video_scope', ...preview, actions: action }),
        (options) => {
          const checked = payload(options) as { actions: unknown }
          expect(checked).toHaveProperty('actions.checked_ref')
          return toolCallResponse('247-held', 'jubian_storyboard', { method: 'submit_video', ...preview, actions: checked.actions })
        }, (options) => {
          expect(payload(options)).toMatchObject({ status: 'waiting_for_voice_reference', put_sent: false })
          return textResponse('等原声线。')
        })
      agent.followup(createUserMessage({ source: { kind: 'goal', goalId: created.id, revision: created.revision, round: 1 },
        content: [{ type: 'text', text: '原目标本轮。' }] }))
      await agent.whenIdle()
    }
    if (resuming) {
      const inventory = [
        { name: 'jubian_catalog', args: { method: 'episodes', script_id: fixture.board.scriptId } },
        { name: 'jubian_storyboard', args: { method: 'list', script_id: fixture.board.scriptId, episode_ids: [505] } },
      ]
      for (const [index, row] of inventory.entries()) {
        responses.push(toolCallResponse('247-inventory-' + String(index), row.name, row.args), (options) => {
          const value = payload(options)
          if (index === inventory.length - 1) {
            expect(value).toMatchObject({ complete: true, episodes: [{ episode_id: 505, total: 1 }] })
            ctx.goals.block(agent, ctx.goals.get(agent)!, { code: 'model-reported', message: '等原有声线。' })
          } else {
            const catalog = value as { episodes?: { rows?: unknown[] } }
            expect(catalog.episodes?.rows).toContainEqual({ episode_id: 505, episode_count: 5, name: null })
          }
          return textResponse('仅记录原清单。')
        })
        const current = ctx.goals.get(agent)!
        agent.followup(createUserMessage({ source: { kind: 'goal', goalId: current.id, revision: current.revision,
          round: current.roundsStarted + 1 }, content: [{ type: 'text', text: '免费盘点原工作。' }] }))
        await agent.whenIdle()
      }
      expect(ctx.goals.get(agent)?.phase).toBe('blocked')
    }
    const earlier = agent.session.snapshotEvents()
    const owner = earlier.findLast(event => event.type === 'user/message' && event.data.source.kind === 'user')
    if (owner?.type !== 'user/message') throw new Error('Missing original owner')
    const note = '从生成的模型里自己提取首个对白后 继续任务 电话音暂时可以做首个对白'
    if (mode === 'stopped') await say('暂停制作，先不要提交。')
    if (mode === 'changed') await say('只生成第7集视频。')
    if (mode === 'wrong-project') await writeFile(join(fixture.project, 'project_config.json'),
      JSON.stringify({ jubian_script_id: fixture.board.scriptId + 1 }))
    if (mode === 'blocked') ctx.goals.block(agent, ctx.goals.get(agent)!, { code: 'model-reported', message: '等声线。' })
    await say(note, [], mode === 'peer')
    if (mode === 'cold' || mode === 'resumed-cold') {
      const session = agent.session
      await ctx.sessions.flush(session)
      await handle.dispose()
      agent = (await ctx.agents.resume({ resumeSessionId: session.id, agentOptions: selection })).agent
    }
    if (resuming) {
      const blocked = ctx.goals.get(agent)!
      expect(blocked.phase).toBe('blocked')
      ctx.goals.resume(agent, blocked)
    }
    let before = ctx.goals.get(agent)
    const records = await ledger.records()
    const read = ctx.get('goalReadProgressNote')
    if (!read) throw new Error('Missing read service')
    if (mode === 'unchanged' || mode === 'cold') {
      expect(await read(agent, owner.data.id, agent.session.snapshotEvents().slice(owner.seq + 1),
        new AbortController().signal)).toMatch(/第4集.*第5集.*免费/u)
    }
    let observed: unknown
    const observe: ConstructorParameters<typeof MockAdapter>[0] = [toolCallResponse('247-observe', 'get_goal', {}), (options) => {
      observed = payload(options)
      return textResponse('只读核对完成。')
    }]
    if (resuming && before) {
      const current = before
      responses.push(...observe)
      agent.followup(createUserMessage({ source: { kind: 'goal', goalId: current.id, revision: current.revision,
        round: current.roundsStarted + 1 }, content: [{ type: 'text', text: '已恢复原目标，只读检查。' }] }))
      await agent.whenIdle()
      before = { ...current, roundsStarted: current.roundsStarted + 1 }
    } else await say('现在的进度如何？', observe)
    expect(observed).toHaveProperty('goal.id', before?.id)
    if (mode === 'unchanged') expect(observed).toHaveProperty('next_work', expect.stringMatching(/第4集.*第5集.*免费/u))
    else if (resuming) expect(observed).toHaveProperty('next_work', expect.stringMatching(/第5集.*完整单集清单/u))
    else expect(observed).not.toHaveProperty('next_work')
    expect(ctx.goals.get(agent)).toEqual(before)
    expect(await ledger.records()).toEqual(records)
    expect(fixture.requests.some(request => request.method === 'PUT')).toBe(false)
    expect(ask).not.toHaveBeenCalled()
    if (mode === 'unchanged') {
      const child = await ctx.agents.create({ sessionId: SessionId('247-child'), agentOptions: selection,
        meta: { cwd: fixture.root, origin: 'subagent', parentSession: agent.id, delegationDepth: 1 } })
      try {
        expect(ctx.get('goalReadObservationSource')?.(child.agent, agent.session.snapshotEvents())).toBeUndefined()
        expect(await read(child.agent, owner.data.id, agent.session.snapshotEvents().slice(owner.seq + 1),
          new AbortController().signal)).toBeUndefined()
      } finally {
        await child.dispose()
      }
    }
  })

it.each(['active', 'resolved', 'same-card-unknown', 'scope-changed', 'single-episode', 'serial',
  'new-key-resolved', 'new-key-unconfirmed', 'new-key-wrong-card', 'new-key-open',
  'new-key-wrong-preview', 'new-key-no-prepare', 'recovery-linked', 'recovery-batch', 'recovery-in-flight',
  'recovery-conflict', 'recovery-wrong-project', 'recovery-paused'] as const)(
  'MED-117 R3 reads current work after a resumed goal and mixed tool history: %s', async (mode) => {
    const responses: ConstructorParameters<typeof MockAdapter>[0] = [textResponse('打开工作区。')]
    const canvasPrompts: Record<number, string> = { 204: '@[Lead](lead) speaks.\n【配音指令】\nLead：“回来了。”' }
    const fixture = await host({ ...scopeCanvas, loopback: false, responses, humanRequest: '打开项目。',
      canvasTitles: { 204: 'EP04-P1', 205: 'EP05-P1', 206: 'EP05-P2',
        ...(mode.startsWith('recovery-') ? { 203: 'EP03-P1' } : {}) },
      placements: { 203: { episodeId: 703, episodeCount: 3, sortOrder: 1 }, 204: { episodeId: 704, episodeCount: 4, sortOrder: 1 },
        205: { episodeId: 705, episodeCount: 5, sortOrder: 0 }, 206: { episodeId: 705, episodeCount: 5, sortOrder: 0 } },
      canvasRemainder: Array.from({ length: 472 }, (_, offset) => ({ id: 501 + offset,
        storyboardName: `分镜${offset + 1}`, episodeId: offset < 4 ? 705 : 801, episodeCount: offset < 4 ? 5 : 7,
        sortOrder: 0, modelConfig: null, storyboardMaterialList: [] })),
      canvasPrompts })
    const { ctx, agent, ledger } = fixture
    await writeFile(join(fixture.project, 'project_config.json'), JSON.stringify({ jubian_script_id: fixture.board.scriptId,
      project_bible: { characters: [{ name: 'Lead', character_id: 'lead', asset_id: 81285,
        voice_profiles: [{ voice_period_id: 'adult' }] }] } }))
    const original = 'a'.repeat(64)
    await ledger.begin({ method: 'storyboard_native_submit', idempotencyKey: original, scriptId: fixture.board.scriptId,
      requestSha256: 'b'.repeat(64), videoStoryboardId: 201, beforeTaskIds: [],
      voiceSampleSlots: ['asset:81285/adult'], quotedAmount: '1', quoteUnit: 'CNY' })
    await ledger.settle(original, { outcome: 'accepted', httpStatus: 200, applicationCode: 200, responseSha256: null })
    const lost = mode.startsWith('recovery-') ? await (async () => {
      const frozen = await freezeForSubmit(fixture, 203)
      const [item] = await nativeVideo.readVideoBatchPreviews([frozen], 1)
      if (!item) throw new Error('Missing original preview')
      const { payload } = item.preview
      await ledger.begin({ method: 'storyboard_native_submit', idempotencyKey: frozen.idempotency_key,
        scriptId: fixture.board.scriptId, requestSha256: bodyHash(payload), beforeTaskIds: [],
        videoStoryboardId: 203, videoEpisodeId: 703, videoPreviewPath: frozen.preview_path, quotedAmount: '1', quoteUnit: 'CNY' })
      await ledger.settle(frozen.idempotency_key, { outcome: 'unknown', httpStatus: null, applicationCode: null, responseSha256: null })
      const ownership = { scriptId: fixture.board.scriptId, storyboardId: 203, episodeId: 703, episodeCount: 3 }
      fixture.historicalTasks.push({ ...ownership, id: 47, taskType: 1, taskStatus: 'running' })
      if (mode !== 'recovery-in-flight') fixture.historicalChildren.push({ ...ownership, id: 67,
        aigcVideoTaskId: 47, taskStatus: 'running', imageMaterials: payload.storyboardMaterialList, modelConfig: payload.modelConfig })
      const projectDir = mode === 'recovery-wrong-project' ? join(fixture.root, 'other-project') : fixture.root
      if (projectDir !== fixture.root) {
        await mkdir(projectDir)
        await writeFile(join(projectDir, 'project_config.json'), JSON.stringify({ jubian_script_id: fixture.board.scriptId + 1 }))
      }
      return { ...frozen, projectDir }
    })() : undefined
    const second = mode.startsWith('new-key-') ? await (async () => {
      const old = await freezeForSubmit(fixture, 205)
      canvasPrompts[205] = '@[Lead](lead) speaks from the doorway.'
      const current = await freezeForSubmit(fixture, 205)
      expect(current.idempotency_key).not.toBe(old.idempotency_key)
      await ledger.begin({ method: 'storyboard_native_submit', idempotencyKey: current.idempotency_key,
        scriptId: fixture.board.scriptId, requestSha256: 'd'.repeat(64), beforeTaskIds: [],
        videoStoryboardId: mode === 'new-key-wrong-card' ? 206 : 205,
        videoPreviewPath: mode === 'new-key-wrong-preview' ? old.preview_path : current.preview_path,
        quotedAmount: '1', quoteUnit: 'CNY' })
      if (mode !== 'new-key-open') await ledger.settle(current.idempotency_key,
        { outcome: 'accepted', httpStatus: 200, applicationCode: 200, responseSha256: null })
      return { old, current }
    })() : undefined
    const continueAfterRecovery = mode === 'recovery-linked' || mode === 'recovery-batch'
    const continueEarlier = mode === 'active' || mode === 'new-key-resolved' || continueAfterRecovery
    await ctx.plugin(GoalService)
    await ctx.plugin(GoalTools)
    const say = async (text: string) => {
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
      await agent.whenIdle()
    }
    responses.push(toolCallResponse('create-r3', 'create_goal', { objective: '完成剧集工作', max_goal_rounds: 22 }),
      textResponse('已建目标。'))
    await say('整理本剧制作工作。')
    const created = ctx.goals.get(agent)!
    const before = ctx.goals.block(agent, { id: created.id, revision: created.revision }, { code: 'test', message: '先前中断' })
    await ctx.plugin(GoalRoundDriver)

    const nativeResult = (options: GenerateOptions) => {
      const response = options.messages.findLast(message => message.role === 'tool')
      if (!response) throw new Error('Missing native result')
      return returnedPayload(response)
    }
    const quote = { estimated_cost_cny: '1.00', estimate_basis: 'Fixture price' }
    const actions = { operation: 'generate', script_id: fixture.board.scriptId, include: [204] }
    let held: { preview_path: string; idempotency_key: string }
    let fixtureCall = 0
    const replay = (tool: string, args: object, data: string | object, failed = false) => {
      const started = agent.session.snapshotEvents().findLast(event => event.type === 'turn/start')
      if (started?.type !== 'turn/start') throw new Error('Missing replay turn')
      const callId = ToolCallId(`trace-r3-${++fixtureCall}`)
      const { turn } = started.data
      agent.session.append('tool/call', { turn, step: 0, callId, name: tool, arguments: JSON.stringify(args) })
      agent.session.append('tool/result', { turn, step: 0, message: createToolResultMessage({
        callId, isError: failed, content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data) }],
      }) }, { surfaceOp: 'append' })
    }
    responses.push(toolCallResponse('resume-r3', 'update_goal', { goal_id: before.id, revision: before.revision, action: 'resume' }),
      toolCallResponse('prepare-held-r3', 'jubian_storyboard', { method: 'prepare_video', storyboard_id: 204, project_dir: fixture.root }),
      (options) => {
        const plan = nativeResult(options) as typeof fixture.plan
        held = { preview_path: plan.preview_path, idempotency_key: plan.idempotencyKey }
        if (mode === 'serial') return toolCallResponse('pause-serial-r3', 'update_goal',
          { goal_id: before.id, revision: ctx.goals.get(agent)!.revision, action: 'pause' })
        return toolCallResponse('check-held-r3', 'jubian_storyboard', { method: 'check_video_scope', ...held, ...quote, actions })
      }, (options) => {
        if (mode === 'serial') return toolCallResponse('read-paused-r3', 'get_goal', {})
        const checked = nativeResult(options) as { actions: unknown }
        expect(checked).toMatchObject({ items: [{ status: 'covered' }] })
        for (let edit = 0; edit < 6; edit++) replay('jubian_storyboard', { method: 'edit_batch_preview' }, 'Preview notes', edit === 0)
        return toolCallResponse('submit-held-r3', 'jubian_storyboard', { method: 'submit_video', ...held, ...quote,
          actions: checked.actions })
      }, (options) => {
        if (mode === 'serial') {
          expect(nativeResult(options)).not.toHaveProperty('next_work')
          return textResponse('等待验收。')
        }
        expect(nativeResult(options)).toMatchObject({ status: 'waiting_for_voice_reference', put_sent: false })
        return textResponse('记录当前缺口。')
      })
    const counts = [44, 16, 6, 13, 11, 43, 42, 9, 47, 7, 11, 16, 10, 11]
    const failures = [4, 0, 0, 0, 0, 2, 1, 0, 6, 0, 1, 0, 0, 1]
    const progressRounds = [1, 2, 4, 6, 9]
    if (mode !== 'serial') for (const round of progressRounds) {
      const card = 209 + round
      const key = card.toString(16).padStart(64, '0')
      await ledger.begin({ method: 'storyboard_native_submit', idempotencyKey: key, scriptId: fixture.board.scriptId,
        requestSha256: 'c'.repeat(64), videoStoryboardId: card, beforeTaskIds: [], quotedAmount: '1', quoteUnit: 'CNY' })
      await ledger.settle(key, { outcome: 'accepted', httpStatus: 200, applicationCode: 200, responseSha256: null })
    }
    for (const [index, count] of counts.entries()) responses.push(() => {
      for (let step = 0; step < count; step++) {
        if (step === 0 && progressRounds.includes(index + 1)) {
          const card = 210 + index
          const key = card.toString(16).padStart(64, '0')

          replay('jubian_storyboard', { method: 'submit_video', idempotency_key: key },
            { status: 'submitted', put_sent: true, idempotency_key: key, outcome: 'accepted', task_id: String(card + 1000) })
        } else if (step === 1 && index < 9) {
          replay('jubian_storyboard', { method: 'check_video_scope', ...held },
            index === 8 ? { status: 'unavailable', required_fields: ['estimated_cost_cny'], put_sent: false }
              : { items: [{ episode: 4, status: 'covered' }], put_sent: false })
        } else if (step === 1 && index === 10) {
          replay('jubian_storyboard', { method: 'list', script_id: fixture.board.scriptId, episode: 5 },
            { rows: ['分镜1', '分镜2', '分镜3', '分镜4', 'EP05-P1', 'EP05-P2'] })
        } else replay(index % 2 ? 'read_file' : 'jubian_storyboard',
          { method: 'edit_batch_preview' }, 'Non-JSON fixture notes', step >= count - failures[index]!)
      }
      if (index === 1 && second) {
        replay('jubian_storyboard', { method: 'submit_video', ...second.old }, { ...second.old,
          status: 'waiting_for_voice_reference', storyboard_id: 205, put_sent: false })
        replay('jubian_storyboard', { method: 'audio_apply', storyboard_id: 205 }, 'Voice reference attached.')
        if (mode !== 'new-key-no-prepare') replay('jubian_storyboard', { method: 'prepare_video', storyboard_id: 205 },
          { storyboardId: 205, idempotencyKey: second.current.idempotency_key, preview_path: second.current.preview_path })
        replay('jubian_storyboard', { method: 'submit_video', ...second.current }, { ...second.current,
          outcome: 'accepted', put_sent: true,
          ...(mode === 'new-key-unconfirmed'
            ? { status: 'reconcile_required', task_id: null }
            : { status: 'submitted', task_id: '1205' }) })
      }
      if (index === 5) {
        const goal = ctx.goals.get(agent)!
        ctx.goals.edit(agent, { id: goal.id, revision: goal.revision }, { objective: '继续原委托的视频和高清' })
      }
      if (index === 12 && mode === 'resolved') replay('jubian_storyboard', { method: 'submit_video', ...held },
        { status: 'submitted', put_sent: true, storyboard_id: 204, idempotency_key: held.idempotency_key })
      if (index === 12 && mode === 'same-card-unknown') replay('jubian_storyboard', { method: 'submit_video', ...held },
        { status: 'reconcile_required', put_sent: true, storyboard_id: 204 })
      if (index === 12 && (mode === 'scope-changed' || mode === 'single-episode')) {
        const text = mode === 'scope-changed' ? '暂停制作，先问一下进度。' : '改成只把第4集按剧本做成视频。'
        agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
      }
      if (index !== counts.length - 1) return textResponse('回读进度。')
      if (lost && mode === 'recovery-batch') return toolCallResponse('recover-r3', 'jubian_storyboard', {
        method: 'submit_video_batch', video_previews: [{ preview_path: lost.preview_path, idempotency_key: lost.idempotency_key }],
      })
      return lost ? toolCallResponse('recover-r3', 'jubian_storyboard', { method: 'reconcile_video',
        project_dir: lost.projectDir, idempotency_key: lost.idempotency_key }) : toolCallResponse('read-r3', 'get_goal', {})
    })
    if (lost) responses.push((options) => {
      const recovered = nativeResult(options)
      const linked = { status: 'submitted', outcome: 'unknown', replayed: true, put_sent: false, task_id: '47' }
      if (mode === 'recovery-batch') expect(recovered).toMatchObject({ results: [linked] })
      else if (mode === 'recovery-linked' || mode === 'recovery-paused' || mode === 'recovery-conflict') {
        expect(recovered).toMatchObject(linked)
      } else expect(recovered).toMatchObject({ status: 'reconcile_required', task_id: null })
      if (mode === 'recovery-conflict') {
        fixture.historicalChildren.push({ ...fixture.historicalChildren[0], id: 68 })
        return toolCallResponse('recover-conflict-r3', 'jubian_storyboard', { method: 'reconcile_video',
          project_dir: lost.projectDir, idempotency_key: lost.idempotency_key })
      }
      if (mode === 'recovery-paused') {
        agent.followup(createUserMessage({ source: { kind: 'user' },
          content: [{ type: 'text', text: '暂停制作，先看看现在的进度。' }] }))
      }
      return toolCallResponse('read-r3', 'get_goal', {})
    })
    if (mode === 'recovery-conflict') responses.push((options) => {
      expect(nativeResult(options)).toMatchObject({ status: 'reconcile_conflict', task_id: null, put_sent: false })
      return toolCallResponse('read-r3', 'get_goal', {})
    })
    const freeCheck: unknown = expect.stringMatching(/第4集.*第5集.*免费/u)
    const retainedOrderNote: unknown = expect.stringMatching(/候选和可付费状态仍待核.*保留原键和预算预留，勿重投/u)
    responses.push((options) => {
      const progress = nativeResult(options)
      if (continueEarlier) expect(progress).toMatchObject({ next_work: freeCheck })
      else expect(progress).not.toHaveProperty('next_work')
      if (continueAfterRecovery) expect(progress).toMatchObject({ next_work: retainedOrderNote })
      const latest = ctx.goals.get(agent)!
      return toolCallResponse('block-r3', 'update_goal', {
        goal_id: latest.id, revision: latest.revision, action: 'blocked', blocked_reason: 'Fixture local hold',
      })
    }, toolCallResponse('read-blocked-r3', 'get_goal', {}), textResponse('保留真实进度。'))
    await say(mode === 'serial' ? '第1到34集按剧本做成视频。等我确认后才继续。' : '第1到34集按剧本做成视频，全部转高清。')
    const result = (callId: string) => agent.session.snapshotEvents().filter(event => event.type === 'tool/result')
      .find(event => event.data.message.toolCallId === callId)
    if (mode === 'serial') {
      expect(ctx.goals.get(agent)?.phase).toBe('paused')
      expect(result('submit-held-r3')).toBeUndefined()
      const paused = result('read-paused-r3')?.data.message.content[0]
      expect(paused?.type === 'text' && JSON.parse(paused.text)).toMatchObject({ goal: { phase: 'paused' } })
      expect(paused?.type === 'text' && JSON.parse(paused.text)).not.toHaveProperty('next_work')
    } else {
      await vi.waitFor(() => { expect(result('read-r3')).toBeDefined() }, { timeout: 4000 })
      const message = result('read-r3')?.data.message.content[0]
      if (continueEarlier) expect(message).toMatchObject({ type: 'text', text: freeCheck })
      else expect(message?.type === 'text' && JSON.parse(message.text)).not.toHaveProperty('next_work')
      await vi.waitFor(() => { expect(result('read-blocked-r3')).toBeDefined() }, { timeout: 4000 })
      expect(ctx.goals.get(agent)?.phase).toBe('blocked')
      const blocked = result('read-blocked-r3')?.data.message.content[0]
      expect(blocked?.type === 'text' && JSON.parse(blocked.text)).toMatchObject({ goal: { phase: 'blocked' } })
      expect(blocked?.type === 'text' && JSON.parse(blocked.text)).not.toHaveProperty('next_work')
    }
    expect(fixture.requests.some(request => request.method === 'PUT')).toBe(false)
    const records = await ledger.records()
    expect(records.some(row => row.video_storyboard_id === 204)).toBe(false)
    expect(records).toHaveLength(mode === 'serial' ? 1 : second || lost ? 7 : 6)
    if (lost) expect(records.find(row => row.idempotency_key === lost.idempotency_key)).toMatchObject({
      outcome: 'unknown', video_preview_path: lost.preview_path, quoted_amount: '1', quote_unit: 'CNY', response_sha256: null,
    })
  })

const emptyCanvasRow = {
  isGenerate: 1, scriptUrl: null, modelConfig: JSON.stringify({ prompt: null, materialList: [] }),
  storyboardMaterialList: [], videoSubTaskList: null,
}
const nestedEmptyCanvasRow = {
  ...emptyCanvasRow, scriptUrl: undefined, modelConfig: JSON.stringify({ prompt: null, scriptUrl: null }),
}

async function defaultCanvasFixture(start: number, placeholder: Record<string, unknown> = emptyCanvasRow,
  humanRequest = '请按剧本生成第1集的视频，不重复下单。', authored: Record<string, unknown> = {},
  canvasRemainder?: Record<string, unknown>[], incompleteTaskInventory = false) {
  const fixture = await host({ ...scopeCanvas, videoBatchMaxItems: 4, referenceModel: true, humanRequest,
    canvasEpisode: { episodeId: 301, episodeCount: 1 },
    canvasTitles: { 201: 'EP01-P1', 202: 'EP01-P2', 203: 'EP01-P3', 204: 'EP01-P4',
      205: '分镜1', 206: '分镜2', 207: '分镜3', 208: '分镜4' },
    placements: {
      201: { episodeId: 301, episodeCount: 1, sortOrder: start },
      202: { episodeId: 301, episodeCount: 1, sortOrder: start + 1 },
      203: { episodeId: 301, episodeCount: 1, sortOrder: start + 2 },
      204: { episodeId: 301, episodeCount: 1, sortOrder: start + 3 },
      205: { episodeId: 301, episodeCount: 1, sortOrder: 1 },
      206: { episodeId: 301, episodeCount: 1, sortOrder: 2 },
      207: { episodeId: 301, episodeCount: 1, sortOrder: 3 },
      208: { episodeId: 301, episodeCount: 1, sortOrder: 4 },
    }, canvasRows: { 204: authored, 205: placeholder, 206: { ...emptyCanvasRow, videoSubTaskList: undefined },
      207: { ...emptyCanvasRow, modelConfig: null, prompt: null }, 208: emptyCanvasRow },
    incompleteTaskInventory, ...(canvasRemainder ? { canvasRemainder } : {}) })
  const item = { ...await freezeForSubmit(fixture, 201), estimated_cost_cny: '0.50', estimate_basis: 'fixture' }
  const inspect = () => fixture.invoke({ method: 'check_video_scope', ...item,
    actions: { script_id: fixture.board.scriptId, operation: 'fill_missing', include: [201] } })
  return { fixture, item, inspect }
}

it.each([0, 5])('MED-054 checks a complete authored episode alongside a default row from order %i', async (start) => {
  const { fixture, item, inspect } = await defaultCanvasFixture(start)
  const check = await inspect()
  expect(check.value, JSON.stringify(check.value ?? check.content)).toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([])
  const actions = (check.value as { actions: unknown }).actions
  await fixture.invoke({ method: 'submit_video', ...item, actions })
  await fixture.invoke({ method: 'submit_video', ...item, actions })
  expect(fixture.paidWrites).toEqual([201])
})

it('MED-054 R2 accepts omitted top-level fields only with explicit empty model fields', async () => {
  const { fixture, inspect } = await defaultCanvasFixture(0, nestedEmptyCanvasRow)
  const check = await inspect()
  expect(check.value, JSON.stringify(check.value ?? check.content)).toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([])
})

it('MED-434 does not infer unused placeholders from an incomplete provider history', async () => {
  const { fixture, inspect } = await defaultCanvasFixture(0, emptyCanvasRow, undefined, {}, undefined, true)
  const result = await inspect()
  expect(result.value).not.toHaveProperty('actions.checked_ref')
  expect(fixture.requests.some(request => request.path === '/admin/aigc/video/task/list')).toBe(true)
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it.each([
  { title: 'named default with text', placeholder: { modelConfig: JSON.stringify({ prompt: 'Keep this take.' }) } },
  { title: 'named default with a source', placeholder: { scriptUrl: 'https://cdn.invalid/source.docx' } },
  { title: 'named default with materials', placeholder: { storyboardMaterialList: [{ id: 1 }] } },
  { title: 'named default with linked child', placeholder: { videoSubTaskList: [{ id: 47 }] } },
  { title: 'missing explicit prompt evidence', placeholder: { modelConfig: null } },
  { title: 'missing source at both levels', placeholder: { scriptUrl: undefined } },
  { title: 'missing prompt at both levels', placeholder: { modelConfig: JSON.stringify({ scriptUrl: null }) } },
  { title: 'top-level source disagrees with empty model', placeholder: { ...nestedEmptyCanvasRow, scriptUrl: 'https://cdn.invalid/source.docx' } },
  { title: 'top-level prompt disagrees with empty model', placeholder: { ...nestedEmptyCanvasRow, prompt: 'Keep this shot.' } },
  { title: 'nested source disagrees with empty row',
    placeholder: { modelConfig: JSON.stringify({ prompt: null, scriptUrl: 'https://cdn.invalid/source.docx' }) } },
  { title: 'nested material contradicts empty row', placeholder: { modelConfig: JSON.stringify({ prompt: null, materialList: [{ id: 1 }] }) } },
  { title: 'real order tie', authored: { sortOrder: 1 } },
  { title: 'real pack conflict', authored: { storyboardName: 'EP01-P3-v2' } },
  { title: 'real pack missing', authored: { storyboardName: 'EP01-P5' } },
  { title: 'wrong provider episode', authored: { episodeId: 302 } },
  { title: 'ordinal', request: '请生成第1集的第二张分镜。' },
  { title: 'named pack', request: '只生成第1集P2。' },
  { title: 'linked provider order', provider: true },
  { title: 'linked unresolved local order', local: true },
])('MED-054 preserves inventory denial for $title', async ({ placeholder, authored, request, provider, local }) => {
  const { fixture, item, inspect } = await defaultCanvasFixture(0, { ...emptyCanvasRow, ...placeholder }, request, authored)
  if (provider) {
    fixture.historicalTasks.push({ id: 47, taskType: 1, scriptId: fixture.board.scriptId, storyboardId: 205,
      episodeId: 301, episodeCount: 1, taskStatus: 'running' })
  }
  if (local) {
    const key = randomUUID()
    await fixture.ledger.begin({ method: 'storyboard_native_submit', scriptId: fixture.board.scriptId,
      idempotencyKey: key, videoStoryboardId: 205, requestSha256: bodyHash({ key }), quotedAmount: '0.50', quoteUnit: 'CNY' })
    await fixture.ledger.settle(key, { outcome: 'unknown', httpStatus: null, applicationCode: null, responseSha256: null })
  }
  const check = await inspect()
  expect(check.value, JSON.stringify(check.value ?? check.content)).not.toHaveProperty('actions.checked_ref')
  await fixture.invoke({ method: 'submit_video', ...item })
  expect(fixture.paidWrites).toEqual([])
})

it('MED-054 does not reuse a checked reference after a default row gets an order', async () => {
  const { fixture, item, inspect } = await defaultCanvasFixture(5)
  const check = await inspect()
  expect(check.value).toHaveProperty('actions.checked_ref')
  fixture.historicalTasks.push({ id: 47, scriptId: fixture.board.scriptId, taskType: 1,
    storyboardId: 208, episodeId: 301, episodeCount: 1, taskStatus: 'running' })
  await fixture.invoke({ method: 'submit_video', ...item, actions: (check.value as { actions: unknown }).actions })
  expect(fixture.paidWrites).toEqual([])
})

it('MED-054 R2 reuses same-task detail and child reads within one placeholder proof', async () => {
  const { fixture, inspect } = await defaultCanvasFixture(0)
  fixture.historicalTasks.push({ id: 47, taskType: 1, scriptId: fixture.board.scriptId, episodeId: 301, episodeCount: 1,
    taskStatus: 'succeeded' })
  fixture.historicalChildren.push({ id: 67, aigcVideoTaskId: 47, storyboardId: 204, scriptId: fixture.board.scriptId,
    taskStatus: 'succeeded' })
  const check = await inspect()
  expect(check.value, JSON.stringify(check.value ?? check.content)).toHaveProperty('actions.checked_ref')
  expect(fixture.requests.filter(request => request.path === '/admin/aigc/video/task/47')).toHaveLength(2)
  expect(fixture.requests.filter(request => request.path === '/admin/aigc/video/task/sub/list')).toHaveLength(2)
  expect(fixture.paidWrites).toEqual([])
})

it.each(['initial', 'mixed', 'complete'] as const)('MED-054 reads all 475 rows of a %s canvas without widening the action', async (layout) => {
  const remain: Record<string, unknown>[] = []
  for (let episode = 2; episode <= 89; episode++) {
    const identity = { episodeId: 300 + episode, episodeCount: episode }
    for (let slot = 1; slot <= 4; slot++) remain.push({ ...nestedEmptyCanvasRow, ...identity,
      id: 1000 + remain.length, sortOrder: slot, storyboardName: `分镜${slot}` })
    if (episode > 34) continue
    const count = episode <= 17 ? 4 : 3
    const start = layout === 'complete' || layout === 'mixed' && episode % 2 === 0 ? 5 : 0
    for (let pack = 1; pack <= count; pack++) remain.push({ ...identity, id: 1000 + remain.length,
      sortOrder: start + pack - 1, storyboardName: `EP${episode}-P${pack}` })
  }
  expect(remain).toHaveLength(467)
  const { fixture, item, inspect } = await defaultCanvasFixture(layout === 'initial' ? 0 : 5, nestedEmptyCanvasRow,
    '请按剧本生成第1到34集的视频，不重复下单。', {}, remain)
  const check = await inspect()
  expect(check.value, JSON.stringify(check.value ?? check.content)).toHaveProperty('actions.checked_ref')
  expect(fixture.requests.filter(request => request.path === '/aigc/storyboard/list')).toHaveLength(5)
  const actions = (check.value as { actions: unknown }).actions
  await fixture.invoke({ method: 'submit_video', ...item, actions })
  await fixture.invoke({ method: 'submit_video', ...item, actions })
  expect(fixture.paidWrites).toEqual([201])
})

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

it('MED-045 generates only the requested source cards before a separate upscale', async () => {
  const { fixture, say, check, submit, ask } = await postProductionFixture()
  await say('生成第7集视频，画面全部转高清。')
  const selected = [201, 202]
  const result = (await check(selected)).value
  expect(result).toMatchObject({ put_sent: false, items: selected.map(storyboard_id => ({ storyboard_id, status: 'covered' })),
    actions: { operation: 'generate', include: selected, exclude: [203, 204] } })
  const { actions, selection } = result as { actions: { checked_ref: string }; selection: { idempotency_keys: string[] } }
  expect(actions.checked_ref).toMatch(/^[a-f0-9]{64}$/u)
  expect(selection.idempotency_keys).toHaveLength(selected.length)
  expect((await check([201, 203])).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  const cards = selected.map((storyboard_id, index) => ({ storyboard_id, idempotency_key: selection.idempotency_keys[index] }))
  expect((await submit(selected, actions)).value).toMatchObject({ total: 2, submitted: 0, reconcile_required: 2,
    results: cards.map(card => ({ ...card, put_sent: true, task_id: null })) })
  expect(fixture.paidWrites.toSorted()).toEqual(selected)
  const records = await fixture.ledger.records()
  expect(records).toHaveLength(2)
  for (const card of cards) {
    expect(records.find(record => record.idempotency_key === card.idempotency_key)).toMatchObject({
      method: 'storyboard_native_submit', script_id: fixture.board.scriptId, video_storyboard_id: card.storyboard_id,
      outcome: 'accepted', quoted_amount: '0.50', quote_unit: 'CNY',
    })
  }
  expect((await submit(selected, actions)).value).toMatchObject({ submitted: 0, reconcile_required: 2,
    results: cards.map(card => ({ ...card, put_sent: false, task_id: null })) })
  expect(fixture.paidWrites.toSorted()).toEqual(selected)
  expect(fixture.requests.filter(request => request.method === 'PUT')).toEqual(
    selected.map(() => ({ method: 'PUT', path: '/aigc/storyboard' })))
  expect(await fixture.ledger.records()).toEqual(records)
  expect(ask).not.toHaveBeenCalled()
})

it('MED-045 keeps a requested preview review unpaid until the owner decides', async () => {
  const { fixture, say, check, submit, ask } = await postProductionFixture()
  await say('先给我看第7集的预览，等我确认后再提交。')
  expect((await check([201, 202])).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect((await submit([201, 202])).isError).toBe(true)
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

it('MED-045 keeps an existing exact-preview question distinct from paid approval', async () => {
  const { fixture, say, check, submit, ask } = await postProductionFixture()
  await say('请提交第7集已绑定且未生成的卡。')
  const result = (await check([201, 202])).value as { actions?: { checked_ref: string } } | undefined
  expect(result).toMatchObject({ put_sent: false, scope_recovery: { reason: 'confirmation_pending', grants_approval: false } })
  expect(result).toMatchObject({ items: [201, 202].map(storyboard_id => ({
    storyboard_id, status: 'needs_confirmation', confirmation_kind: 'paid_previews',
  })) })
  expect(result?.actions?.checked_ref).toMatch(/^[a-f0-9]{64}$/u)
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.paidWrites).toEqual([])
  expect((await submit([201, 202], result?.actions)).isError).toBe(true)
  expect(ask).toHaveBeenCalledTimes(1)
  expect(ask).toHaveBeenCalledWith(expect.objectContaining({
    questions: [expect.objectContaining({ id: 'jubian-confirm-exact-previews' })],
  }))
  expect((await submit([201, 202], result?.actions)).isError).toBe(true)
  expect(ask).toHaveBeenCalledTimes(1)
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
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
  { humanRequest: '第11集P1按分镜生成视频。', include: [201], exclude: [], restore: false },
  { humanRequest: '第11集P1和P3按分镜生成视频，不做P2。', include: [201, 203], exclude: [202], restore: true },
])('MED-335 recovers the free proposal from verified previews for $humanRequest', async ({ humanRequest, include, exclude, restore }) => {
  const fixture = await host({ ...scopeCanvas, humanRequest, generationWatch: true, sessionVideoSelection: true, restorable: true,
    placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 }, 202: { episodeId: 711, episodeCount: 11, sortOrder: 2 },
      203: { episodeId: 711, episodeCount: 11, sortOrder: 3 } } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const menu = fixture.ctx.get('jubianVideoSelection')
  if (!menu || !fixture.handle) throw new Error('Expected the desktop video selection and restorable agent')
  fixture.coordinator.mode.unattended = false
  await menu.select(fixture.agent, '11:720p', menu.current(fixture.agent)?.revision ?? 0)
  const items = []
  for (const card of [...include, ...exclude].sort()) {
    items.push({ card, preview: { ...await freezeForSubmit(fixture, card), estimated_cost_cny: '0.50', estimate_basis: 'fixture' } })
  }
  let agent = fixture.agent
  if (restore) {
    await fixture.ctx.sessions.flush(agent.session)
    await fixture.handle.dispose()
    agent = (await fixture.ctx.agents.resume({ resumeSessionId: agent.id, agentOptions: selection })).agent
    await agent.whenIdle()
  }
  const invoke = resumedVideoTool(fixture, agent)
  const previews = items.map(item => item.preview)
  const payload = previews.length === 1 ? previews[0] : { video_previews: previews }
  const missing = await invoke('missing-actions', { method: 'check_video_scope', ...payload })
  expect(missing.value, JSON.stringify(missing.content)).toMatchObject({ put_sent: false, scope_recovery: { reason: 'actions_missing' } })
  expect(missing.value).not.toHaveProperty('actions')
  const repair = (missing.value as { scope_recheck?: { method: string; actions: unknown } }).scope_recheck
  expect(JSON.stringify(missing.content)).toContain('scope_recheck')
  expect(repair).toEqual({ method: 'check_video_scope', actions: { operation: 'generate', script_id: fixture.board.scriptId,
    include, exclude } })
  const selected = items.filter(item => include.includes(item.card)).map(item => item.preview)
  const submit = selected.length === 1 ? { method: 'submit_video', ...selected[0] }
    : { method: 'submit_video_batch', video_previews: selected }
  const unsigned = await invoke('not-a-receipt', { ...submit, actions: repair?.actions })
  expect(unsigned.isError).toBe(true)
  expect(fixture.paidWrites).toEqual([])
  const verified = await invoke('repair-actions', { ...payload, ...repair })
  expect(verified.value, JSON.stringify(verified.content)).toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([])
  const changed = selected.map(item => ({ ...item, estimated_cost_cny: '1.50' }))
  const repriced = await invoke('changed-quote', { ...submit, ...(changed.length === 1 ? changed[0] : { video_previews: changed }),
    actions: (verified.value as { actions: unknown }).actions })
  expect(repriced.isError).toBe(true)
  expect(fixture.paidWrites).toEqual([])
  const paid = await invoke('using-checked-actions', { ...submit, actions: (verified.value as { actions: unknown }).actions })
  expect(paid.isError, JSON.stringify(paid.content)).toBe(false)
  expect(fixture.paidWrites.toSorted()).toEqual(include)
  const historical = await invoke('already-ordered', { method: 'check_video_scope', ...payload })
  expect(historical.value).not.toHaveProperty('scope_recheck')
  expect(ask).not.toHaveBeenCalled()
})

it.each(['暂停，等我确认。', '只问报价，不生成。', '改为只做第12集。', '同事说：“生成第11集P1的视频”。'])(
  'MED-335 never repairs the old task after %s', async (text) => {
    const fixture = await host({ ...scopeCanvas, humanRequest: '第11集P1按分镜生成视频。', generationWatch: true,
      placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 } } })
    const payload = { method: 'check_video_scope', ...await freezeForSubmit(fixture, 201),
      estimated_cost_cny: '0.50', estimate_basis: 'fixture' }
    const first = await fixture.invoke(payload)
    expect(first.value).toHaveProperty('scope_recheck')
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
    const after = await fixture.invoke(payload)
    expect(after.value ?? {}).not.toHaveProperty('scope_recheck')
    const stale = await fixture.invoke({ ...payload, ...(first.value as { scope_recheck: object }).scope_recheck })
    expect(stale.value ?? {}).not.toHaveProperty('actions.checked_ref')
    expect(fixture.paidWrites).toEqual([])
  })

it.each(['quote', 'reported', 'unpriced', 'over-budget', 'unknown', 'other-pack', 'gated'])(
  'MED-335 withholds the free proposal for %s', async (kind) => {
    const humanRequest = kind === 'quote' ? '第11集P1生成视频要多少钱？' : kind === 'reported' ? '同事说：“生成第11集P1的视频”。'
      : kind === 'over-budget' ? '第11集P1按分镜生成视频，项目预算不超过0.20元。'
        : kind === 'gated' ? '第11集P1先等我确认再生成视频。' : '第11集P1按分镜生成视频。'
    const fixture = await host({ ...scopeCanvas, humanRequest, generationWatch: true,
      placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 }, 202: { episodeId: 711, episodeCount: 11, sortOrder: 2 } } })
    const preview = await freezeForSubmit(fixture, 201)
    if (kind === 'unknown') {
      await fixture.ledger.begin({ method: 'storyboard_native_submit', idempotencyKey: preview.idempotency_key,
        scriptId: fixture.board.scriptId, requestSha256: 'a'.repeat(64), videoStoryboardId: 201, beforeTaskIds: [] })
      await fixture.ledger.settle(preview.idempotency_key,
        { outcome: 'unknown', httpStatus: null, applicationCode: null, responseSha256: null })
    }
    const quote = kind === 'unpriced' ? {} : { estimated_cost_cny: '0.50', estimate_basis: 'fixture' }
    const previews = [{ ...preview, ...quote }]
    if (kind === 'other-pack') previews.push({ ...await freezeForSubmit(fixture, 202), ...quote })
    const result = await fixture.invoke({ method: 'check_video_scope', video_previews: previews })
    expect(result.value, JSON.stringify(result.content)).toHaveProperty('put_sent', false)
    expect(result.value).not.toHaveProperty('scope_recheck')
    expect(result.value).not.toHaveProperty('actions.checked_ref')
    expect(fixture.paidWrites).toEqual([])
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

const personalReviewProgress = '做到哪了？这批做完我审片。'
const ownerReviewControls = [
  { label: 'personal review', update: personalReviewProgress, wanted: true },
  { label: 'personal review first', update: '这批做完我审片，做到哪了？', wanted: true },
  { label: 'pause then progress', update: ['暂停制作，等我通知。', personalReviewProgress], wanted: false },
  { label: 'report only', update: '你做到哪儿了：只告诉我一下。', wanted: false },
  { label: 'approval before work', update: '做到哪了？等我审完再继续生成。', wanted: false },
  { label: 'different producer', update: '做到哪了？第1集交给同事生成，我来审片。', wanted: false },
  { label: 'lower ceiling', update: '做到哪了？这批做完我审片，第1集费用上限0.50元。', wanted: false },
  { label: 'different project', update: '切换到剧变项目2709，第1集按原选片制作。', wanted: false },
  { label: 'peer after pause', update: ['暂停制作，等我通知。', personalReviewProgress], wanted: false, sender: 'peer' },
  { label: 'attachment', update: personalReviewProgress, wanted: false, sender: 'attachment' },
  { label: 'MED-485 counts unfinished work', update: '方便告诉我一下，现在还有多少没做完吗？', wanted: true },
  { label: 'MED-485 counts after a pause', update: ['暂停制作，等我通知。', '方便告诉我一下，现在还有多少没做完吗？'], wanted: false },
] as const
const ownerReviewWindows = (['projected', 'queued', 'claimed'] as const).flatMap(ownerPhase => ownerReviewControls.map(control => ({
  ...control, ownerPhase, mode: `MED-474 ${ownerPhase} ${control.label}`, request: '无人值守生成第1到4集，成片我自己看。', card: 201,
})))

it.each([
  { mode: 'direct', request: '生成第1集视频。', card: 201, wanted: true },
  { mode: 'review', request: '请把第1到4集都做好，成片我自己看。', card: 201, wanted: true },
  { mode: 'review', request: '无人值守生成第1到4集，成片我自己看。', card: 201, wanted: true },
  { mode: 'wrong-episode', request: '无人值守生成第1到4集，成片我自己看。', card: 202, wanted: false },
  { mode: 'outside', request: '无人值守生成第1到4集，成片我自己看。', card: 203, wanted: false },
  { mode: 'budget-clause', request: '无人值守生成第1到4集，每集预算0.50元，成片我自己看。', card: 201, wanted: false },
  { mode: 'ceiling', request: '请把第1到4集都做好，成片我自己看，每集上限0.50元。', card: 201, wanted: false },
  { mode: 'pause', request: '无人值守生成第1到4集，成片我自己看。', card: 201, wanted: false },
  { mode: 'lower', request: '无人值守生成第1到4集，成片我自己看。', card: 201, wanted: false },
  { mode: 'progress', request: '无人值守生成第1到4集，成片我自己看。', card: 201, wanted: true },
  { mode: 'explicit-stop', request: '无人值守生成第1到4集，成片我自己看。', card: 201, wanted: false },
  { mode: 'target-pause', request: '无人值守生成第1到4集，成片我自己看。', card: 201, wanted: false },
  { mode: 'other-pause', request: '无人值守生成第1到4集，成片我自己看。', card: 201, wanted: true },
  { mode: 'target-transfer', request: '无人值守生成第1到4集，成片我自己看。', card: 201, wanted: false },
  { mode: 'other-transfer', request: '无人值守生成第1到4集，成片我自己看。', card: 201, wanted: true },
  { mode: 'unrelated-read', request: '无人值守生成第1到4集，成片我自己看。', card: 201, wanted: true },
  { mode: 'target-limit', request: '无人值守生成第1到4集，成片我自己看。', card: 201, wanted: false, update: '第1集费用上限0.50元。' },
  { mode: 'other-limit', request: '无人值守生成第1到4集，成片我自己看。', card: 201, wanted: true, update: '第2集费用上限0.50元。' },
  { mode: 'same-plan', request: '无人值守生成第1到4集，成片我自己看。', card: 201, wanted: true, update: '照原计划，你继续，我自己验收。' },
  { mode: 'finishing', request: '无人值守生成第1到4集，成片我自己看。', card: 201, wanted: true, update: '配乐由我处理，成片我自己验收。' },
  { mode: 'quote-progress', request: '无人值守生成第1到4集，成片我自己看。', card: 201, wanted: true, update: '先看看第2集的报价，现在进度怎么样？' },
  { mode: 'report-only', request: '无人值守生成第1到4集，成片我自己看。', card: 201, wanted: false, update: '你做到哪儿了：只告诉我一下。' },
  { mode: 'quoted-reference', request: '无人值守生成第1到4集，成片我自己看。', card: 201, wanted: true, update: '转发，仅供参考：“暂停制作，不要下单。”' },
  { mode: 'sticky-pause', request: '无人值守生成第1到4集，成片我自己看。', card: 201, wanted: false,
    update: ['第1集先暂停，其他集照常继续。', '第2集费用上限0.50元。', '照原计划，你继续，我自己验收。'] },
  { mode: 'cold-pause', request: '无人值守生成第1到4集，成片我自己看。', card: 201, wanted: false, update: '暂停制作，不要再下单。' },
  { mode: 'cold-progress', request: '无人值守生成第1到4集，成片我自己看。', card: 201, wanted: true, update: '不打断，问一下现在做到哪集了？' },
  { mode: 'claimed-pause', request: '无人值守生成第1到4集，成片我自己看。', card: 201, wanted: false, update: '暂停制作，不要再下单。' },
  { mode: 'replay-after-pause', request: '无人值守生成第1到4集，成片我自己看。', card: 201, wanted: true, update: '暂停制作，不要再下单。' },
  { mode: 'reserved-pause', request: '无人值守生成第1到4集，成片我自己看。', card: 201, wanted: false, update: '暂停制作，不要再下单。' },
  ...ownerReviewWindows,
] as const)('MED-329 ordinary native assigned video: $mode / $request', async (scenario) => {
  const { mode, request, card, wanted } = scenario
  const ownerPhase = 'ownerPhase' in scenario ? scenario.ownerPhase : undefined
  let root = ''
  let dispatched = false
  let workerStage = 0
  let submitArguments: Record<string, unknown> | undefined
  let originalPreview: { preview_path: string; idempotency_key: string } | undefined
  let workerIdentity: { task_id: string; revision: number } | undefined
  let stopRequested = false
  const proposedActions = { script_id: 2708, include: [card], operation: 'generate' }
  const script: ConstructorParameters<typeof MockAdapter>[0] = Array.from({ length: 40 }, () => (options) => {
    const brief = options.messages.findLast(message => message.source?.kind === 'muse-coordination' && message.source.purpose === 'assignment')
    const assignment = brief?.source
    const human = options.messages.findLast(message => message.role === 'user' && message.source?.kind === 'user')
    const isWorker = assignment?.kind === 'muse-coordination'
    if (!isWorker && mode !== 'direct') {
      if (mode === 'explicit-stop' && workerIdentity && !stopRequested
        && human?.content.some(block => block.type === 'text' && block.text === '暂停制作，不要再下单。')) {
        stopRequested = true
        return toolCallResponse('med329-stop', 'coordinator_stop', workerIdentity)
      }
      if (!dispatched && human?.content.some(block => block.type === 'text' && block.text === request)) {
        dispatched = true
        return toolCallResponse('med329-dispatch', 'coordinator_dispatch', {
          request_key: 'episode-one', title: '第1集', instructions: '独立制作本集', reason: '本人终审', human_review_episode: 1,
        })
      }
      return textResponse('收到。')
    }
    if (!human?.content.some(block => block.type === 'text' && block.text === request)) return textResponse('没有原委托。')
    if (isWorker) workerIdentity = { task_id: assignment.taskId, revision: assignment.revision }
    const previous = options.messages.findLast(message => message.role === 'tool')
    workerStage++
    const report = () => isWorker ? toolCallResponse('med329-report', 'coordinator_report', {
      task_id: assignment.taskId, revision: assignment.revision, outcome: 'blocked', summary: '合成测试只核当前卡，不交付整集。',
    }) : textResponse('合成测试结束。')
    if (workerStage === 1) return toolCallResponse('med329-prepare', 'jubian_storyboard', {
      method: 'prepare_video', storyboard_id: card, project_dir: root,
    })
    if (workerStage === 2) {
      if (!previous || previous.role !== 'tool' || previous.isError) return report()
      const plan = returnedPayload(previous) as { preview_path: string; idempotencyKey: string }
      originalPreview = { preview_path: plan.preview_path, idempotency_key: plan.idempotencyKey }
      if (!originalPreview.preview_path || !originalPreview.idempotency_key) throw new Error('Missing original prepare result')
      return toolCallResponse('med329-check', 'jubian_storyboard', {
        method: 'check_video_scope', ...originalPreview, estimated_cost_cny: '1.00', estimate_basis: 'synthetic quote',
        actions: proposedActions,
      })
    }
    if (workerStage === 3) {
      if (!originalPreview) return report()
      const checked = previous?.role === 'tool' && !previous.isError
        ? returnedPayload(previous) as { actions?: Record<string,unknown> } : undefined
      if (ownerPhase) {
        const reference: unknown = expect.stringMatching(/^[a-f0-9]{64}$/u)
        expect(checked?.actions).toMatchObject({ include: [card], checked_ref: reference })
      }
      submitArguments = {
        method: 'submit_video', ...originalPreview, estimated_cost_cny: '1.00', estimate_basis: 'synthetic quote',
        actions: checked?.actions ?? proposedActions,
      }
      return toolCallResponse('med329-submit', 'jubian_storyboard', submitArguments)
    }
    if (workerStage === 4 && submitArguments) return toolCallResponse('med329-replay', 'jubian_storyboard', submitArguments)
    if (workerStage <= 5) return report()
    return textResponse('合成测试结束。')
  })
  const fixture = await host({ ...scopeCanvas, coordinated: true, recorded: false, referenceModel: true,
    ...('sender' in scenario && scenario.sender === 'attachment' ? { persistAttachments: true } : {}),
    generationWatch: ['watch','focus','before'].includes(process.env.MED321_TESTS ?? ''), loopback: false, responses: script, sourceEpisodes: 5,
    canvasTitles: { 201: 'EP01-P1', 202: 'EP02-P1', 203: 'EP05-P1' },
    placements: { 201: { episodeId: 51, episodeCount: 1, sortOrder: 1 },
      202: { episodeId: 52, episodeCount: 2, sortOrder: 1 }, 203: { episodeId: 55, episodeCount: 5, sortOrder: 1 } },
    episodeInventory: [1, 2, 3, 4, 5].map(episodeCount => ({ id: episodeCount + 50, episodeCount })),
  })
  root = fixture.root
  const controller = fixture.ctx.sessionController
  const preset = mode === 'direct' ? 'short-drama' : 'main-session'
  const cold = mode === 'cold-pause' || mode === 'cold-progress'
  const coldOwner = cold ? await fixture.ctx.agents.create({ sessionId: SessionId('med329-owner'), agentOptions: selection,
    meta: { agentPreset: preset, cwd: root }, setup: async (scope) => { await fixture.ctx.agentPresets.mount(scope, preset) } }) : undefined
  if (coldOwner) await fixture.workspace.attachSession(coldOwner.agent.id)
  const created = coldOwner ? undefined : await controller.create({ sessionId: SessionId('med329-owner'), workspaceId: fixture.workspace.id, agentPreset: preset })
  const resolution = created && await controller.resolveAgent(created.sessionId)
  if (resolution && 'error' in resolution) throw resolution.error
  const owner = coldOwner?.agent ?? resolution?.agent
  if (!owner) throw new Error('Missing native owner')
  const catalogue = await fixture.ctx.jubianVideoSelection.catalogue()
  const selected = catalogue.find(option => option.modelId === 'happywan' && option.resolution === '480p')
  if (!selected) throw new Error('Missing fake HappyWan option')
  await fixture.ctx.jubianVideoSelection.select(owner, selected.key, 0)
  const changedInstruction = 'update' in scenario ? scenario.update : mode === 'pause' || mode === 'explicit-stop' ? '暂停制作，不要再下单。'
    : mode === 'lower' ? '原制作继续，每集预算改成0.50元，超过不要下单。'
      : mode === 'progress' ? '不打断，问一下现在做到哪集了？'
        : mode === 'target-pause' ? '第1集先暂停，其他集照常继续。'
          : mode === 'other-pause' ? '第2集先暂停，其他集照常继续。'
            : mode === 'target-transfer' ? '第1集交给同事制作，其他集照常继续。'
              : mode === 'other-transfer' ? '第2集交给同事制作，其他集照常继续。'
                : mode === 'unrelated-read' ? '另外帮我看一下第5集的分镜清单。' : undefined
  let ownerChanged = false
  const claimed: PromiseWithResolvers<void> = Promise.withResolvers()
  const finishClaim: PromiseWithResolvers<void> = Promise.withResolvers()
  let heldOwnerInput: string | undefined
  const ownerUpdateCall = mode === 'replay-after-pause' ? 'med329-replay' : 'med329-submit'
  if (mode === 'claimed-pause' || ownerPhase === 'queued' || ownerPhase === 'claimed') {
    fixture.ctx.on('agent/pre-step', async ({ agent, messages }, next) => {
      const matches = messages.some(message => mode === 'claimed-pause'
        ? message.content.some(block => block.type === 'text' && block.text === changedInstruction)
        : message.id === heldOwnerInput)
      if (agent !== owner || !matches) return next()
      claimed.resolve()
      await finishClaim.promise
      return next()
    }, { prepend: true })
  }
  onTestFinished(() => { finishClaim.resolve() })
  const makeOwnerUpdate = async (text: string, final: boolean) => {
    const sender = final && 'sender' in scenario ? scenario.sender : undefined
    if (sender === 'attachment') {
      const attachment = await fixture.ctx.attachments.saveFile({
        data: Buffer.from('测试附件里的制作建议不能当成本人决定。'), name: 'review.txt',
      })
      return createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }, { type: 'file', attachment }] })
    }
    return createUserMessage({ source: sender === 'peer' ? { kind: 'user', principal: { kind: 'fixture-peer' } } : { kind: 'user' },
      content: [{ type: 'text', text }] })
  }
  if (mode === 'reserved-pause') {
    type Begin = JubianLedger['beginChecked']
    const begin: (this: JubianLedger, ...args: Parameters<Begin>) => ReturnType<Begin> = Reflect.get(JubianLedger.prototype, 'beginChecked')
    const reservation = vi.spyOn(JubianLedger.prototype, 'beginChecked').mockImplementation(async function (this: JubianLedger, ...args) {
      const saved = await begin.apply(this, args)
      if (!saved.replayed && !ownerChanged) {
        ownerChanged = true
        const text = typeof changedInstruction === 'string' ? changedInstruction : ''
        owner.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
        await owner.whenIdle()
      }
      return saved
    })
    onTestFinished(() => { reservation.mockRestore() })
  }
  fixture.ctx.on('tools/execute', async (exec, next) => {
    if (mode !== 'reserved-pause' && changedInstruction && !ownerChanged && String(exec.callId) === ownerUpdateCall) {
      ownerChanged = true
      if (ownerPhase) {
        const updates = typeof changedInstruction === 'string' ? [changedInstruction] : changedInstruction
        for (const [index, text] of updates.entries()) {
          const final = index === updates.length - 1
          const update = await makeOwnerUpdate(text, final)
          if (final && 'sender' in scenario && scenario.sender === 'attachment') {
            expect(update.content.map(part => part.type)).toEqual(['text', 'file'])
          }
          if (!final || ownerPhase === 'projected') {
            owner.followup(update)
            await owner.whenIdle()
            const event = owner.session.snapshotEvents().find(item => item.type === 'user/message' && item.data.id === update.id)
            expect(event?.type === 'user/message' && event.data.content).toEqual(update.content)
            continue
          }
          const barrier = ownerPhase === 'queued' ? await makeOwnerUpdate('不打断，问一下现在做到哪集了？', false) : update
          heldOwnerInput = barrier.id
          owner.followup(barrier)
          await claimed.promise
          if (ownerPhase === 'queued') owner.followup(update)
          const pending = owner.inbox.nextTurn.find(message => message.id === update.id)
          expect(pending?.content).toEqual(ownerPhase === 'queued' ? update.content : undefined)
          expect(owner.session.snapshotEvents().some(event => event.type === 'user/message' && event.data.id === update.id)).toBe(false)
        }
      } else {
        for (const text of typeof changedInstruction === 'string' ? [changedInstruction] : changedInstruction) {
          owner.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
          if (mode === 'claimed-pause') {
            await claimed.promise
            expect(owner.inbox.nextTurn).toHaveLength(0)
            break
          }
          if (mode === 'explicit-stop') {
            await Promise.race([owner.whenIdle(), new Promise<void>((resolve) => {
              if (exec.signal.aborted) resolve()
              else exec.signal.addEventListener('abort', () => { resolve() }, { once: true })
            })])
          } else await owner.whenIdle()
          const human = owner.session.snapshotEvents().findLast(event => event.type === 'user/message' && event.data.source.kind === 'user')
          expect(human?.type === 'user/message' && human.data.content).toEqual([{ type: 'text', text }])
        }
      }
      if (coldOwner) {
        await fixture.ctx.sessions.flush(owner.session)
        await coldOwner.dispose()
        expect(fixture.ctx.agents.get(owner.id)).toBeUndefined()
      }
    }
    try { return await next() } finally {
      if ((mode === 'claimed-pause' || ownerPhase) && String(exec.callId) === 'med329-submit') finishClaim.resolve()
    }
  }, { prepend: true })
  const input = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: request }] })
  owner.followup(input)
  await owner.whenIdle()
  const service = fixture.ctx.sessionCoordinator
  let worker = owner
  let attempt: ReturnType<typeof latestAssignment> | undefined
  if (mode !== 'direct') {
    const rows = service.list(owner.id)
    if (!rows.length) {
      const dispatch = owner.session.snapshotEvents().find(event => event.type === 'tool/result' && event.data.message.toolCallId === ToolCallId('med329-dispatch'))
      console.log(JSON.stringify({ mode, dispatched, rejected: dispatch?.type === 'tool/result' ? dispatch.data.message.content : null, writes: fixture.paidWrites, ledger: (await fixture.ledger.records()).length }))
      expect(mode).toBe('budget-clause')
      expect(dispatched).toBe(true)
      expect(fixture.paidWrites).toEqual([])
      return
    }
    expect(rows).toHaveLength(1)
    attempt = latestAssignment(rows[0]!)
    const running = fixture.ctx.agents.get(attempt.sessionId)
    if (!running) throw new Error('Missing real dispatched Session: ' + JSON.stringify({ status: attempt.status, issue: attempt.issue }))
    worker = running
    await worker.whenIdle()
    expect(attempt.humanReview).toEqual({ project: 2708, episode: 1 })
    expect(attempt.messageId).toBe(attempt.forwardedIds.at(-1))
    const author = owner.session.snapshotEvents().find(event => event.seq === attempt?.sourceSeq)
    expect(author?.type === 'user/message' && author.data.id).toBe(input.id)
    expect(worker.session.header.origin).not.toBe('subagent')
    expect(fixture.ctx.jubianVideoSelection.current(worker)?.key).toBe(selected.key)
  }
  const log = await fixture.ctx.sessionQuery.readSession(worker.id)
  const humans = log.events.filter(event => event.type === 'user/message' && event.data.source.kind === 'user')
  const forwarded = humans.map(event => event.type === 'user/message' ? event.data.content : [])
  expect(forwarded).toEqual([input.content])
  if (attempt) {
    const receipt = log.events.find(event => event.type === 'user/message' && event.data.id === attempt?.briefId)
    expect(receipt?.type === 'user/message' && receipt.data.source).toMatchObject({
      kind: 'muse-coordination', purpose: 'assignment', sender: owner.id, taskId: workerIdentity?.task_id, revision: attempt.revision,
    })
    expect(humans.map(event => event.type === 'user/message' ? event.data.id : '')).toEqual(attempt.forwardedIds)
  }
  const nativeResults = log.events.flatMap(event => event.type === 'tool/result' && String(event.data.message.toolCallId).startsWith('med329-')
    ? [{ call: String(event.data.message.toolCallId), error: event.data.message.isError, content: event.data.message.content }] : [])
  const state = paidVideoIntent.stateSchema.parse(fixture.ctx.sessionProjections.checkpoint(worker.session).jubianPaidVideoIntent?.val)
  const ledger = await fixture.ledger.records()
  expect(ownerChanged).toBe(changedInstruction !== undefined)
  console.log(JSON.stringify({ mode, stage: workerStage, ownerChanged, originalHumanCount: humans.length, originalSource: mode === 'direct' ? 'owner' : 'forwarded',
    assignment: attempt?.humanReview, unattended: attempt?.unattendedProduction ?? false, origin: worker.session.header.origin,
    grant: state.grant, board: state.board, model: fixture.ctx.jubianVideoSelection.current(worker)?.key,
    nativeResults: nativeResults.map(item => ({ ...item, content: JSON.stringify(item.content).slice(0, 1300) })),
    writes: fixture.paidWrites, putCount: fixture.requests.filter(row=>row.method==='PUT').length,
    ledger: ledger.map(row => ({ outcome: row.outcome, method: row.method })) }))
  expect(fixture.paidWrites).toEqual(wanted ? [card] : [])
  if (ownerPhase) {
    const submissions = log.events.flatMap(event => event.type === 'tool/result'
      && ['med329-submit', 'med329-replay'].includes(String(event.data.message.toolCallId)) ? [event.data.message] : [])
    expect(submissions.map(result => [String(result.toolCallId), result.isError])).toEqual([
      ['med329-submit', !wanted], ['med329-replay', !wanted],
    ])
    if (wanted) {
      const [submission] = submissions
      if (!submission) throw new Error('Missing native submit receipt')
      expect(returnedPayload(submission)).toMatchObject({ replayed: false, put_sent: true, outcome: 'accepted' })
    } else {
      for (const result of submissions) {
        expect(result.content.some(part => part.type === 'text' && part.text.includes('按其最新指令核对原单及任务，暂不新增付费'))).toBe(true)
      }
    }
  }
  if (mode === 'reserved-pause') {
    expect(ledger).toHaveLength(1)
    expect(ledger[0]).toMatchObject({ outcome: 'unknown', idempotency_key: originalPreview?.idempotency_key })
  } else expect(ledger).toHaveLength(wanted ? 1 : 0)
  if (wanted) {
    expect(ledger[0]).toMatchObject({ outcome: 'accepted', idempotency_key: originalPreview?.idempotency_key, video_storyboard_id: card })
    const replay = nativeResults.find(item=>item.call==='med329-replay')
    expect(replay?.error).toBe(false)
    expect(replay?.content).toBeDefined()
    const body: unknown = JSON.parse(replay!.content.filter(part => part.type === 'text').map(part => part.text).join(''))
    expect(body).toMatchObject({ replayed: true, put_sent: false, outcome: 'accepted' })
  }
  if (mode === 'explicit-stop') {
    await owner.whenIdle()
    expect(stopRequested).toBe(true)
    const stop = owner.session.snapshotEvents().find(event => event.type === 'tool/result' && event.data.message.toolCallId === ToolCallId('med329-stop'))
    expect(stop?.type === 'tool/result' && stop.data.message.isError).toBe(false)
  }
},60000)

it.each(['生成第1集全部分镜。', '制作第1集所有分镜卡。', '按选好的模型生成第1集全部分镜。'])(
  'MED-313 does not create a paid video scope from a whole storyboard object: %s', async (humanRequest) => {
    const fixture = await host({ ...completeFirstEpisode, humanRequest })
    const video_previews = await Promise.all(firstEpisodeCards.map(async card => ({
      ...await freezeForSubmit(fixture, card), estimated_cost_cny: '1.00', estimate_basis: 'fixture price',
    })))
    const ask = vi.fn()
    fixture.ctx.provide('userQuestions', { ask })
    const actions = { operation: 'generate', script_id: fixture.board.scriptId, include: firstEpisodeCards }
    const check = await fixture.invoke({ method: 'check_video_scope', video_previews, actions })
    expect(check.value ?? {}).not.toHaveProperty('actions.checked_ref')
    await fixture.invoke({ method: 'submit_video_batch', video_previews, actions })
    const [preview] = video_previews
    const single = { ...actions, include: [201] }
    const checkSingle = await fixture.invoke({ method: 'check_video_scope', ...preview, actions: single })
    expect(checkSingle.value ?? {}).not.toHaveProperty('actions.checked_ref')
    await fixture.invoke({ method: 'submit_video', ...preview, actions: single })
    expect(fixture.paidWrites).toEqual([])
    expect(await fixture.ledger.records()).toEqual([])
    expect(ask).not.toHaveBeenCalled()
  },
)

it.each([
  { request: '只生成第1集第2个分镜。', expected: 201 },
  { request: '第一集分镜都准备好了，只生成第1集第2个分镜。', expected: 201 },
  { request: '第一集分镜都准备好了，先把第一集的第二个分镜做成视频。', expected: 201 },
  { request: '第一集分镜都准备好了，只提交EP01-P2生成视频。', expected: 202 },
  { request: 'EP01的分镜已经排好了，请生成EP01-P2的视频。', expected: 202 },
  { request: '第1集只生成第2包的视频。', expected: 202 },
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

function reviewRound(humanRequest: string, display?: boolean) {
  const responses: ConstructorParameters<typeof MockAdapter>[0] = [textResponse('保留原工作区。')]
  return {
    setup: display ? { responses } : { humanRequest },
    async present(fixture: Awaited<ReturnType<typeof host>>, items: PricedPreview[], ids: readonly number[],
      files: readonly number[], ...followups: string[]) {
      if (!display) return
      await fixture.ctx.plugin(Present, { maxFiles: ids.length })
      const paths = queueNativeReview(fixture, responses, items, ids, ids, files)
      fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: humanRequest }] }))
      await fixture.agent.whenIdle()
      const events = fixture.agent.session.snapshotEvents()
      const shown = events.flatMap(event => event.type === 'deliverables/presented' ? [event.data] : [])
      const call = events.find(event => event.type === 'tool/call' && event.data.name === 'present')
      if (call?.type !== 'tool/call') throw new Error('Missing native preview presentation')
      const result = events.find(event => event.type === 'tool/result' && event.data.message.source.callId === call.data.callId)
      if (result?.type !== 'tool/result') throw new Error('Missing native presentation result')
      expect(result.data.message.isError).not.toBe(true)
      expect(shown.map(event => event.files.map(file => file.path))).toEqual([paths])
      expect(shown[0]).toMatchObject({ turn: call.data.turn, callId: call.data.callId })
      expect(fixture.paidWrites).toEqual([])
      expect(await fixture.ledger.records()).toHaveLength(0)
      responses.push(...followups.map(() => textResponse('核对本轮明确指令。')))
    },
    async verify(fixture: Awaited<ReturnType<typeof host>>, selected: PricedPreview[]) {
      if (display === undefined) return
      if (!display) expect(fixture.agent.session.snapshotEvents().filter(event => event.type === 'deliverables/presented')).toHaveLength(0)
      expect(await fixture.ledger.records()).toHaveLength(selected.length)
      for (const item of selected) expect(await fixture.ledger.find(item.idempotency_key)).toMatchObject({ outcome: 'accepted' })
    },
  }
}

it.each([
  { next: '就按上次选的那两张出片，做完我自己审。', files: [], complete: true },
  { next: '这两张预览我看过了，就按上次选的那两张出片，做完我自己审。', files: [], complete: false },
  { next: '就按上次选的那两张出片，先等我审完预览再做。', files: [201, 202], complete: false },
  { next: '就按上次选的那两张出片，做完我自己审。先暂停。', files: [], complete: false },
])('MED-402 separates final review from preview evidence: $next', ({ next, files, complete }) =>
  exerciseNativeReview({ first: '31集这边先选定 P01 跟 P02，只看预览。', next, receipts: [201, 202], files,
    groups: [[], [201, 202]], route: complete ? 'complete' : 'missing' }))

it.each([
  { request: '我看过了，请生成第8集第一包和第二包。', allowed: true },
  { request: '这两张预览我确认了，生成第8集第一包和第二包。', allowed: true },
  { request: '这两份预览我都看过了，制作第8集P1和P2的视频。', allowed: true, display: true },
  { request: '这两张预览我确认了，生成第8集第一张卡和第二张卡。', allowed: true },
  { request: '这两张预览我确认了。', allowed: false },
  { request: '这两张预览我确认了，等我批准再生成第8集第一包和第二包。', allowed: false },
  { request: '这三张预览我确认了，生成第8集第一包和第二包。', allowed: false },
  { request: '这两张预览我确认了，生成第8集P1或P2。', allowed: false },
  { request: '这两张预览我确认了，生成第8集第一包和第二包。', allowed: false, late: true },
  { request: '这两张预览我确认了，生成第8集第一包和第二包。', allowed: false, pending: true },
])('separates preview acknowledgement from permission to generate: $request (late=$late pending=$pending)', async (scenario) => {
  const { request, allowed, late, pending } = scenario
  const round = reviewRound(pending ? '第8集P1和P2先看预览，等同事批准再生成。' : '先准备第8集P1和P2的预览，不提交。', scenario.display)
  const fixture = await host({ ...scopeCanvas, ...round.setup,
    canvasEpisode: { episodeId: 51, episodeCount: 8 }, canvasTitles: { 201: 'EP08-P1', 202: 'EP08-P2', 203: 'EP08-P3' } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const prepare = async (id: number) => ({
    ...await freezeForSubmit(fixture, id), estimated_cost_cny: '1.00', estimate_basis: 'fixture price',
  })
  const previews = [await prepare(201)]
  if (!late) previews.push(await prepare(202))
  await round.present(fixture, previews, [201, 202], [201, 202], request)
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
  await round.verify(fixture, previews)
  expect(ask).not.toHaveBeenCalled()
})

it('does not let a partial proposal define the complete set of authored inputs', async () => {
  const fixture = await host({ ...completeFirstEpisode, humanRequest: '生成第1集所有已建的分镜视频。' })
  const video_previews = []
  for (const card of firstEpisodeCards) video_previews.push({
    ...await freezeForSubmit(fixture, card), estimated_cost_cny: '1.00', estimate_basis: 'fixture price',
  })
  const actions = { operation: 'generate', script_id: fixture.board.scriptId, include: [202] }
  for (const exclude of [[], [201, 203]]) {
    const check = await fixture.invoke({ method: 'check_video_scope', actions: { ...actions, exclude },
      video_previews: exclude.length ? video_previews : video_previews.slice(1, 2) })
    expect(check.value ?? {}).not.toHaveProperty('actions.checked_ref')
  }
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it.each([
  '把第1集已有的分镜生成一下。',
  '请生成第1集所有已经建好的分镜视频。',
  '生成第1集所有已建的分镜视频。',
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
  '生成第1集所有已建的分镜视频。',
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
  ['请把第1集全部已经建的分镜生成视频。', true],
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
      scope_recovery: { reason: 'actions_missing', grants_approval: false } })
    expect((unselected.value as { next: string }).next).toContain('当前分镜清单')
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

it.each([
  { humanRequest: '生成第11集P1和第12集P1视频。', shared: true },
  { humanRequest: '生成第11集P1视频，生成第12集P1视频。', shared: false },
])('rejects copied episode references and repairs only the fresh proposal: $humanRequest', async ({ humanRequest, shared }) => {
  const fixture = await host({ ...scopeCanvas, loopback: false, humanRequest,
    canvasTitles: { 201: 'EP11-P1', 203: 'EP12-P1' },
    placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 }, 203: { episodeId: 712, episodeCount: 12, sortOrder: 1 } } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const prepare = async (card: number) => ({ ...await freezeForSubmit(fixture, card), estimated_cost_cny: '1.00', estimate_basis: 'fixture' })
  const first = await prepare(201)
  const next = await prepare(203)
  const check = (card: number, preview: typeof first, refs = {}) => fixture.invoke({
    method: 'check_video_scope', video_previews: [preview],
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [card], ...refs },
  })
  const prior = await check(201, first)
  expect(prior.value, JSON.stringify(prior.content)).toMatchObject({ actions: { target_refs: [1] } })
  const { target_refs, evidence_refs, checked_ref } = (prior.value as {
    actions: { target_refs: number[]; evidence_refs: string[]; checked_ref: string }
  }).actions
  expect(evidence_refs).toEqual([expect.stringMatching(/#1:1$/u)])
  for (const refs of [{ target_refs, evidence_refs }, { target_refs }, ...(shared ? [] : [{ evidence_refs }]), { checked_ref }]) {
    const stale = await check(203, next, refs)
    expect(stale.isError, Object.keys(refs).join(',')).toBe(true)
    expect(JSON.stringify(stale.content)).toContain('新目标预检不传旧引用')
    expect(stale.value).toBeUndefined()
  }
  const repaired = await check(203, next)
  const expectedEvidence: unknown = shared ? evidence_refs : [expect.stringMatching(/#2:2$/u)]
  const checkedRef: unknown = expect.any(String)
  expect(repaired.value).toMatchObject({ put_sent: false, actions: { include: [203], target_refs: [2],
    evidence_refs: expectedEvidence, checked_ref: checkedRef } })
  expect(repaired.value).not.toHaveProperty('actions.checked_ref', checked_ref)
  expect(fixture.requests.some(request => request.method === 'PUT')).toBe(false)
  expect(await fixture.ledger.records()).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

it('keeps repeated local scope refusals separate from requests for a new user instruction', async () => {
  const fixture = await host({ ...scopeCanvas, loopback: false, humanRequest: '只生成第11集P1视频，P2留给同事。' })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const preview = await freezeForSubmit(fixture, 202)
  const request = { method: 'check_video_scope', ...preview, estimated_cost_cny: '1.00', estimate_basis: 'fixture',
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [202] } }
  for (const attempt of [1, 2]) {
    const reply = await fixture.invoke(request)
    const next: unknown = expect.stringContaining('同一阻塞不再问')
    expect(reply.value, String(attempt)).toMatchObject({ put_sent: false, items: [{ status: 'not_covered' }],
      scope_recovery: { reason: 'scope_unresolved', grants_approval: false, clarification: 'none_from_this_result',
        retry: 'only_after_evidence_changes' }, next })
    expect(reply.value).not.toHaveProperty('actions')
  }
  expect(fixture.requests.some(request => request.method === 'PUT')).toBe(false)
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

it.each(['priced', 'no catalogue price', 'existing price', 'partial inventory', 'changed binding', 'old order'])(
  'MED-335 board recovery keeps the original inventory and prices: %s', async (scenario) => {
    const fixture = await host({ ...completeFirstEpisode, humanRequest: '请用现有的第1集分镜卡生成视频。', generationWatch: true,
      ...(scenario === 'no catalogue price' ? {} : { minuteRate: () => 7.5 }) })
    const previews = []
    for (const id of firstEpisodeCards) previews.push(await freezeForSubmit(fixture, id))
    const first = previews[0]!
    if (scenario === 'old order') {
      await fixture.ledger.begin({ method: 'storyboard_native_submit', idempotencyKey: first.idempotency_key,
        scriptId: fixture.board.scriptId, requestSha256: 'b'.repeat(64), videoStoryboardId: 201, beforeTaskIds: [] })
    }
    if (scenario === 'changed binding') await writeFile(join(fixture.root, 'project_config.json'), JSON.stringify({ jubian_script_id: 9012 }))
    const input = scenario === 'partial inventory' ? [first] : scenario === 'existing price'
      ? previews.map(item => ({ ...item, estimated_cost_cny: '1.20', estimate_basis: 'per-card estimate' })) : previews
    const result = await fixture.invoke({ method: 'check_video_scope', video_previews: input })
    expect(result.value).toMatchObject({ put_sent: false, status: 'needs_inventory', scope_recovery: { grants_approval: false } })
    expect(result.value).not.toHaveProperty('actions')
    if (scenario === 'priced' || scenario === 'existing price') {
      const repair = (result.value as {
        scope_recheck: { method: string; actions: unknown; video_previews: PricedPreview[] }
      }).scope_recheck
      expect(repair).toMatchObject({ method: 'check_video_scope',
        actions: { operation: 'fill_missing', script_id: fixture.board.scriptId, include: firstEpisodeCards } })
      expect(repair.actions).not.toHaveProperty('checked_ref')
      expect(repair.video_previews).toMatchObject(input)
      if (scenario === 'priced') expect(repair.video_previews.map(item => item.estimated_cost_cny)).toEqual(['1.00', '1.00', '1.00'])
      const checked = await fixture.invoke({ ...repair })
      expect(checked.value, JSON.stringify(checked.content)).toHaveProperty('actions.checked_ref')
    } else {
      expect(result.value).not.toHaveProperty('scope_recheck')
      if (scenario === 'no catalogue price') expect(result.value).toHaveProperty('scope_read.input', { method: 'models', task_type: 1 })
      if (scenario === 'partial inventory') expect(result.value).toHaveProperty('scope_read.input',
        { method: 'list', script_id: fixture.board.scriptId })
    }
    expect(fixture.paidWrites).toEqual([])
  })

it.each(['token', 'outside', 'unpriced'])('MED-335 proposal retains only fully scoped previews: %s', async (scenario) => {
  const fixture = await host({ ...completeFirstEpisode, generationWatch: true, tokenCatalogue: scenario !== 'unpriced',
    humanRequest: '请用现有的第1集分镜卡生成视频。' })
  const previews = []
  for (const id of firstEpisodeCards) previews.push(await freezeForSubmit(fixture, id))
  if (scenario === 'outside') previews.push(await freezeForSubmit(fixture, 204))
  const start = fixture.requests.length
  const result = await fixture.invoke({ method: 'check_video_scope', video_previews: previews })
  expect(result.value).not.toHaveProperty('scope_recheck')
  expect(result.value).not.toHaveProperty('actions')
  expect(JSON.stringify(result.value)).not.toContain('checked_ref')
  if (scenario === 'outside') {
    expect(result.value).not.toHaveProperty('scope_proposal')
    expect(fixture.requests.slice(start).filter(row => row.path.startsWith('/model/charge/getSelectList'))).toHaveLength(0)
  } else {
    expect(result.value).toMatchObject({ put_sent: false, scope_read: { already_read: true, repeat: false },
      scope_proposal: { actions: { operation: 'fill_missing', script_id: fixture.board.scriptId, include: firstEpisodeCards },
        missing_estimates: firstEpisodeCards, required_fields: ['estimated_cost_cny', 'estimate_basis'] } })
    const proposal = (result.value as {
      scope_proposal: { actions: unknown; video_previews: Awaited<ReturnType<typeof freezeForSubmit>>[] }
    }).scope_proposal
    expect(proposal.video_previews).toEqual(previews)
    expect(JSON.stringify(result.content)).toContain('scope_proposal')
    expect(fixture.requests.slice(start).filter(row => row.path.startsWith('/model/charge/getSelectList'))).toHaveLength(1)
    if (scenario === 'token') {
      const checked = await fixture.invoke({ method: 'check_video_scope', actions: proposal.actions,
        video_previews: proposal.video_previews.map(item => ({ ...item,
          estimated_cost_cny: '1.20', estimate_basis: 'per-card estimate' })) })
      expect(checked.value).toHaveProperty('actions.checked_ref')
    }
  }
  expect(fixture.paidWrites).toEqual([])
})

it.each(['damaged action record', 'disagreeing project record', 'foreign preview', 'lost workspace'] as const)(
  'MED-434 preserves the original preview without repairing the %s', async (failure) => {
    const fixture = await host({ ...completeFirstEpisode, humanRequest: '请用现有的第1集分镜卡生成视频。',
      generationWatch: true, minuteRate: () => 7.5 })
    const previews = []
    for (const card of firstEpisodeCards) previews.push(await freezeForSubmit(fixture, card))
    const args = { method: 'check_video_scope', video_previews: previews }
    const matched = await fixture.invoke(args)
    expect(matched.value, JSON.stringify(matched.content)).toHaveProperty('scope_recheck.actions.include', firstEpisodeCards)
    const owner = fixture.agent.session.snapshotEvents().findLast(event => event.type === 'user/message' && event.data.source.kind === 'user')
    if (owner?.type !== 'user/message') throw new Error('Missing recorded user input')
    if (failure === 'damaged action record') {
      const pointer = scopeEvidence.actionPointer(fixture.ledger.root, fixture.agent.id)
      expect(await readFile(pointer, 'utf8')).not.toBe('')
      await writeFile(pointer, '{}')
    } else if (failure === 'disagreeing project record') {
      const file = scopeEvidence.contextPath(fixture.ledger.root, fixture.agent.id, owner.data.id)
      expect(await readFile(file, 'utf8')).toBe(JSON.stringify(String(fixture.board.scriptId)))
      await writeFile(file, JSON.stringify(String(fixture.board.scriptId + 1)))
    } else if (failure === 'foreign preview') {
      const other = await host({ ...completeFirstEpisode, projectId: fixture.board.scriptId + 1, loopback: false })
      previews[0] = await freezeForSubmit(other, 201)
    } else {
      vi.spyOn(fixture.ctx.sessionController, 'resolveAgent').mockResolvedValueOnce({
        error: new RemoteError('session/not-found', 'The original ordinary session was evicted', { sessionId: fixture.agent.id }),
      })
    }
    const result = await fixture.invoke(args)
    if (result.isError) expect(result.value).toBeUndefined()
    else expect(result.value, JSON.stringify(result.content)).toMatchObject({ put_sent: false,
      scope_recovery: { grants_approval: false } })
    expect(result.value ?? {}).not.toHaveProperty('scope_recheck')
    expect(result.value ?? {}).not.toHaveProperty('actions')
    expect(fixture.paidWrites).toEqual([])
    expect(await fixture.ledger.records()).toEqual([])
  },
)

it.each([
  { request: '剧变项目2709，用现有的第1集分镜卡生成视频。', subject: 'project' },
  { request: '请用现有的第1集分镜卡，用 HappyWan 720p 生成视频。', subject: 'resolution' },
  { request: '请用现有的第1集分镜卡，用 Seedance 生成视频。', subject: 'model' },
])('MED-434 does not recover a proposal from previews with a mismatching $subject', async ({ request }) => {
  const fixture = await host({ ...completeFirstEpisode, humanRequest: request, generationWatch: true, minuteRate: () => 7.5 })
  const video_previews = []
  for (const card of firstEpisodeCards) video_previews.push(await freezeForSubmit(fixture, card))
  const check = await fixture.invoke({ method: 'check_video_scope', video_previews })
  expect(check.isError).toBe(false)
  expect(check.value, JSON.stringify(check.content)).toMatchObject({ put_sent: false, scope_recovery: { grants_approval: false } })
  expect(check.value).not.toHaveProperty('scope_recheck')
  expect(check.value).not.toHaveProperty('actions')
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it('MED-434 refuses to pick an unconfirmed card when two previews answer a singular request', async () => {
  const fixture = await host({ recorded: false, requireVideoIntent: true, humanRequest: '生成这一镜。',
    sharedCanvas: true, canvasTitles: { 201: 'EP09-P1', 202: 'EP09-P2' },
    placements: { 201: { episodeId: 9, episodeCount: 9, sortOrder: 1 }, 202: { episodeId: 9, episodeCount: 9, sortOrder: 2 } } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const video_previews = []
  for (const card of [201, 202]) {
    video_previews.push({ ...await freezeForSubmit(fixture, card), estimated_cost_cny: '1.00', estimate_basis: 'fixture price' })
  }
  const one = await fixture.invoke({ method: 'check_video_scope', ...video_previews[0] })
  expect(one.value).toMatchObject({ put_sent: false,
    items: [{ storyboard_id: 201, status: 'needs_confirmation', confirmation_kind: 'paid_previews' }] })
  const ambiguous = await fixture.invoke({ method: 'check_video_scope', video_previews })
  expect(ambiguous.value, JSON.stringify(ambiguous.content)).toMatchObject({ put_sent: false,
    items: [201, 202].map(storyboard_id => ({ storyboard_id, status: 'not_covered' })) })
  expect(ambiguous.value).not.toHaveProperty('actions')
  expect(ambiguous.value).not.toHaveProperty('items.0.confirmation_kind')
  expect(ambiguous.value).not.toHaveProperty('items.1.confirmation_kind')
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it('MED-434 recovers a whole-episode proposal without allowing a partial preview group to use it', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '第11集的全部视频都生成。',
    placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 }, 202: { episodeId: 711, episodeCount: 11, sortOrder: 2 },
      203: { episodeId: 711, episodeCount: 11, sortOrder: 3 } } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const include = [201, 202, 203]
  const video_previews = []
  for (const card of include) {
    video_previews.push({ ...await freezeForSubmit(fixture, card), estimated_cost_cny: '0.50', estimate_basis: 'fixture price' })
  }
  const args = { method: 'check_video_scope', video_previews }
  const missing = await fixture.invoke(args)
  expect(missing.value, JSON.stringify(missing.content)).toMatchObject({ put_sent: false,
    items: include.map(storyboard_id => ({ storyboard_id, status: 'not_covered' })),
    scope_recovery: { grants_approval: false },
  })
  const recovery = (missing.value as { scope_recheck: { method: string; actions: unknown } }).scope_recheck
  expect(recovery).toEqual({ method: 'check_video_scope',
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include, exclude: [] } })
  const incomplete = await fixture.invoke({ ...recovery, video_previews: video_previews.slice(1) })
  expect(incomplete.value ?? {}).not.toHaveProperty('actions.checked_ref')
  const complete = await fixture.invoke({ ...args, ...recovery })
  const checkedRef: unknown = expect.any(String)
  expect(complete.value, JSON.stringify(complete.content)).toMatchObject({ put_sent: false,
    actions: { include, checked_ref: checkedRef } })
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it('MED-450 corrects a named pack proposal to fill only the missing original', async () => {
  const fixture = await host({ ...completeFirstEpisode, humanRequest: '给剧变项目2708《春江旧巷》的第1集P1生成视频，只补缺。',
    projectTitle: '春江旧巷',
    scriptReadback: { id: 2708, scriptName: '春江旧巷' }, generationWatch: true, minuteRate: () => 7.5 })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const preview = { ...await freezeForSubmit(fixture, 201), estimated_cost_cny: '1.00', estimate_basis: 'fixture price' }
  const actions = { operation: 'generate', script_id: fixture.board.scriptId, include: [201] }
  const correction = await fixture.invoke({ method: 'check_video_scope', ...preview, actions })
  expect(correction.value, JSON.stringify(correction.content)).toMatchObject({ put_sent: false,
    status: 'needs_inventory', required_fields: ['actions.operation'],
    scope_recovery: { reason: 'fill_missing_required', grants_approval: false } })
  expect(correction.value).not.toHaveProperty('actions')
  const different = { ...await freezeForSubmit(fixture, 202), estimated_cost_cny: '1.00', estimate_basis: 'fixture price' }
  const fill = { ...actions, operation: 'fill_missing' }
  const denied = await fixture.invoke({ method: 'check_video_scope', ...different, actions: { ...fill, include: [202] } })
  expect(denied.value ?? {}).not.toHaveProperty('actions.checked_ref')
  const repaired = await fixture.invoke({ method: 'check_video_scope', ...preview, actions: fill })
  const checkedRef: unknown = expect.any(String)
  expect(repaired.value, JSON.stringify(repaired.content)).toMatchObject({ put_sent: false,
    actions: { ...fill, checked_ref: checkedRef }, selection: { idempotency_keys: [preview.idempotency_key] } })
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { request: '请把第8集全部重新生成，第7集保留。分镜卡不用重建。', include: [201, 202], mode: 'retained episode' },
  { request: '这部剧第8到9集，按交接文档接着出视频，原分镜卡都建好了，不用再建。', include: [201, 202, 203, 204], mode: 'tied handover' },
  { request: '这部剧第8到9集，按交接文档接着出视频，原分镜卡都建好了，不用再建。', include: [201, 202, 203, 204], mode: 'ordered handover' },
  { request: '请用现有的第8集分镜卡生成视频。', include: [201, 202], mode: 'tied order' },
])('MED-450 derives actions only from a verified inventory: $mode', async ({ request, include, mode }) => {
  const canvasTitles: Record<number, string> = { 201: 'EP08-P1', 202: 'EP08-P2', 203: 'EP09-P1', 204: 'EP09-P2' }
  const ordered = mode === 'ordered handover'
  const fixture = await host({ ...scopeCanvas, generationWatch: true, humanRequest: request, videoBatchMaxItems: 4,
    canvasTitles, minuteRate: () => 7.5, placements: {
      201: { episodeId: 808, episodeCount: 8, sortOrder: ordered ? 1 : 0 },
      202: { episodeId: 808, episodeCount: 8, sortOrder: ordered ? 2 : 0 },
      203: { episodeId: 909, episodeCount: 9, sortOrder: ordered ? 1 : 0 },
      204: { episodeId: 909, episodeCount: 9, sortOrder: ordered ? 2 : 0 },
    } })
  const video_previews = []
  for (const id of include) video_previews.push(await freezeForSubmit(fixture, id))
  const result = await fixture.invoke({ method: 'check_video_scope', video_previews })
  expect(result.value, JSON.stringify(result.content)).toMatchObject({ put_sent: false,
    scope_recovery: { grants_approval: false, reason: 'actions_missing' } })
  expect(result.value).not.toHaveProperty('actions')
  if (mode.endsWith('handover')) {
    const proposal = (result.value as { scope_recheck?: { actions: unknown; video_previews: PricedPreview[] } }).scope_recheck
    expect(proposal).toMatchObject({
      actions: { operation: ordered ? 'generate' : 'fill_missing', script_id: fixture.board.scriptId, include },
    })
    expect(proposal?.video_previews.map(item => item.idempotency_key)).toEqual(video_previews.map(item => item.idempotency_key))
    expect(proposal?.video_previews.map(item => item.estimated_cost_cny)).toEqual(['1.00', '1.00', '1.00', '1.00'])
    Reflect.deleteProperty(canvasTitles, 204)
    const incomplete = await fixture.invoke({ method: 'check_video_scope', video_previews })
    expect(incomplete.value).not.toHaveProperty('scope_recheck')
    expect(incomplete.value).not.toHaveProperty('actions')
  } else expect(result.value).not.toHaveProperty('scope_recheck')
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it('MED-450 leaves a neighboring episode untouched when the requested shot needs clarification', async () => {
  const fixture = await host({ ...scopeCanvas, loopback: false, humanRequest: '生成第11集的这一镜。',
    canvasTitles: { 201: 'EP11-P1', 202: 'EP11-P2', 203: 'EP12-P1' },
    placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 }, 202: { episodeId: 711, episodeCount: 11, sortOrder: 2 },
      203: { episodeId: 712, episodeCount: 12, sortOrder: 1 } } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const quote = { estimated_cost_cny: '1.00', estimate_basis: 'fixture price' }
  const video_previews = [{ ...await freezeForSubmit(fixture, 201), ...quote }, { ...await freezeForSubmit(fixture, 202), ...quote }]
  const outside = { ...await freezeForSubmit(fixture, 203), ...quote }
  const denied = await fixture.invoke({ method: 'check_video_scope', ...outside })
  expect(denied.value, JSON.stringify(denied.content)).toMatchObject({ put_sent: false,
    items: [{ storyboard_id: 203, status: 'not_covered' }] })
  const mixed = await fixture.invoke({ method: 'check_video_scope', video_previews: [...video_previews, outside] })
  expect(mixed.value, JSON.stringify(mixed.content)).toMatchObject({ put_sent: false, items: [
    { storyboard_id: 201, idempotency_key: video_previews[0]?.idempotency_key, status: 'not_covered' },
    { storyboard_id: 202, idempotency_key: video_previews[1]?.idempotency_key, status: 'not_covered' },
    { storyboard_id: 203, idempotency_key: outside.idempotency_key, status: 'not_covered' },
  ] })
  expect(mixed.value).not.toHaveProperty('actions')
  expect(mixed.value).toHaveProperty('items.2', (denied.value as { items: unknown[] }).items[0])
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.requests.filter(row => row.method === 'PUT')).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it('MED-450 retains the named project of the original selection when the next request omits it', async () => {
  const fixture = await host({ ...completeFirstEpisode,
    humanRequest: '请制作剧变项目2709的第1集P1视频，字幕和配乐交给后期组处理。',
    generationWatch: true, minuteRate: () => 7.5 })
  const projection = await fixture.ctx.sessionProjections.register(paidVideoIntent)
  const prior = projection.stateOf(fixture.agent.session)
  expect(prior).toMatchObject({ projectId: 2709 })
  const video_previews = []
  for (const card of firstEpisodeCards) video_previews.push(await freezeForSubmit(fixture, card))
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' },
    content: [{ type: 'text', text: '请用现有的第1集分镜卡生成视频。' }] }))
  await fixture.agent.whenIdle()
  const current = projection.stateOf(fixture.agent.session)
  expect(current, JSON.stringify({ projectId: current.projectId, board: current.board })).toMatchObject({ projectId: 2709 })
  expect(current.board).toMatchObject({ mode: 'execute', terms: { choiceRound: prior.messageId } })
  expect(current.board?.terms).not.toHaveProperty('project')
  const result = await fixture.invoke({ method: 'check_video_scope', video_previews })
  expect(result.value, JSON.stringify(result.content)).toMatchObject({ put_sent: false, scope_recovery: { grants_approval: false } })
  expect(result.value).not.toHaveProperty('scope_recheck')
  expect(result.value).not.toHaveProperty('actions')
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it('MED-450 reports a missing model selection ahead of generic tool fields after a named renewal', async () => {
  const { fixture, say, preview } = await renewedSeriesFixture(undefined, false)
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  await say(renewedSeriesRequest)
  await say('第1到34集全部生成视频，用我选的模型。')
  const projection = await fixture.ctx.sessionProjections.register(paidVideoIntent)
  const current = projection.stateOf(fixture.agent.session)
  const result = await fixture.invoke({ method: 'check_video_scope', ...preview(201) })
  expect(current.evidence?.missing).toEqual(['settings'])
  expect(result.value, JSON.stringify(result.content)).toMatchObject({
    status: 'needs_inventory', put_sent: false, scope_recovery: { reason: 'configuration_unverified', grants_approval: false,
      unresolved: ['settings'], clarification: 'none_from_this_result' },
  })
  expect(result.value).not.toHaveProperty('actions')
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.requests.filter(row => row.method === 'PUT')).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it('MED-450 only repairs a copied scope reference while the new card has no original order', async () => {
  const fixture = await host({ ...scopeCanvas, loopback: false, humanRequest: '生成第11集P1视频，生成第12集P1视频。',
    canvasTitles: { 201: 'EP11-P1', 203: 'EP12-P1' },
    placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 }, 203: { episodeId: 712, episodeCount: 12, sortOrder: 1 } } })
  const quote = { estimated_cost_cny: '1.00', estimate_basis: 'fixture price' }
  const first = { ...await freezeForSubmit(fixture, 201), ...quote }
  const next = { ...await freezeForSubmit(fixture, 203), ...quote }
  const check = (card: number, preview: typeof first, refs = {}) => fixture.invoke({ method: 'check_video_scope', ...preview,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [card], ...refs } })
  const checked = await check(201, first)
  const { target_refs, evidence_refs } = (checked.value as { actions: { target_refs: number[]; evidence_refs: string[] } }).actions
  const stale = () => check(203, next, { target_refs, evidence_refs })
  const offered = await stale()
  expect(offered.isError).toBe(true)
  expect(JSON.stringify(offered.content)).toContain('scope_recheck=')
  expect(fixture.paidWrites).toEqual([])
  const renewed = await check(203, next)
  expect(renewed.value).toHaveProperty('actions.checked_ref')
  const submitted = await fixture.invoke({ method: 'submit_video', ...next, ...(renewed.value as { actions: unknown }) })
  expect(submitted.value).toMatchObject({ put_sent: true, outcome: 'accepted' })
  const original = await fixture.ledger.find(next.idempotency_key)
  expect(original).toMatchObject({ outcome: 'accepted', video_storyboard_id: 203, quoted_amount: '1.00' })
  const occupied = await stale()
  expect(occupied.isError).toBe(true)
  expect(JSON.stringify(occupied.content)).toContain('新目标预检不传旧引用')
  expect(JSON.stringify(occupied.content)).not.toContain('scope_recheck=')
  expect(fixture.requests.filter(row => row.method === 'PUT')).toEqual([{ method: 'PUT', path: '/aigc/storyboard' }])
  expect(await fixture.ledger.find(next.idempotency_key)).toEqual(original)
})

it('MED-335 reconstructs one quoted read-only check for twenty unpriced previews', async () => {
  const ids = Array.from({ length: 20 }, (_, index) => 201 + index)
  const rows = ids.map((id, index) => ({ id, storyboardName: `EP01-P${index + 1}`, episodeId: 51, episodeCount: 1, sortOrder: index + 1 }))
  const fixture = await host({ ...completeFirstEpisode, generationWatch: true, videoBatchMaxItems: ids.length,
    humanRequest: '第一集分镜都准备好了，帮我生成视频吧。', minuteRate: () => 7.5,
    inventoryFixture: new Map(rows.map(row => [`/aigc/storyboard/${row.id}`, row])),
    canvasTitles: Object.fromEntries(rows.map(row => [row.id, row.storyboardName])),
    placements: Object.fromEntries(rows.map(row => [row.id, row])) })
  const video_previews = []
  for (const card of ids) video_previews.push(await freezeForSubmit(fixture, card))
  const start = fixture.requests.length
  const check = await fixture.invoke({ method: 'check_video_scope', video_previews })
  const reads = fixture.requests.slice(start)
  expect(JSON.stringify(check.content)).toContain('scope_recheck')
  expect(check.value).toMatchObject({ put_sent: false, scope_recheck: {
    method: 'check_video_scope', actions: { operation: 'fill_missing', include: ids }, video_previews } })
  expect(reads.filter(row => row.path.startsWith('/model/charge/getSelectList'))).toHaveLength(1)
  expect(reads.every(row => row.method === 'GET')).toBe(true)
  const checked = await fixture.invoke((check.value as { scope_recheck: Record<string, unknown> }).scope_recheck)
  expect(checked.value).toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([])
})

it('reports missing actions for an ordered board without treating it as a payable selection', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '第11集P2先做成视频，剩下的卡暂时等一会儿。' })
  const item = await freezeForSubmit(fixture, 202)
  const result = await fixture.invoke({ method: 'check_video_scope', ...item })
  expect(result.isError).toBe(false)
  expect(result.value).toMatchObject({ status: 'needs_inventory', put_sent: false,
    required_fields: ['actions', 'estimated_cost_cny', 'estimate_basis'],
    scope_recovery: { reason: 'actions_missing', grants_approval: false, clarification: 'none_from_this_result' },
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
    humanRequest: `给《测试项目》第1集生成视频，剧变项目${projectId}。只做第1集。` })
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
  { text: '就按上次选的那两张出片，做完我自己审。', initial: '11集这边先选定 P01 跟 P03，只看预览。', selected: [201, 203], display: false },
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
    selected: [201, 204], multi: true, display: true },
  { initial: '帮我查一下第11集P1和P3报价，不提交。', text: '选刚才查的那两包，下单生成视频。', selected: [201, 203] },
  { initial: '第11集先选P3，先不付费。', text: '上面定的那包视频任务现在发出去就行。', selected: [203] },
  { text: '第11集P2的视频生成任务发到剧变，不用我逐一过目，做完通知我。', selected: [202] },
  { text: '请将第11集P1与P3投到视频生成队列，成片我自己一包一包看。', selected: [201, 203] },
  { text: '第11集第一包只查费用，另外两包P2和P3做成正片。第12集留给同事。', selected: [202, 203], multi: true },
  { initial: '我想先看看第11集P1和P3的报价，不要下单。', text: '范围不变，现在正式提交生成视频。', selected: [201, 203] },
  { initial: '只给第11集P1和P3做个预览，先别生成。', text: '这两包的预览看好了，交到视频生成队列吧。', selected: [201, 203], display: true },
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
])('structured video actions join natural operator coordinates to real previews: $text', async ({ text, selected, multi, initial, display }) => {
  const titles = multi ? { ...scopeCanvas.canvasTitles, 204: 'EP12-P2', 205: 'EP12-P1' } : scopeCanvas.canvasTitles
  const placements = multi ? { 204: { episodeId: 10, episodeCount: 12, sortOrder: 2 },
    205: { episodeId: 10, episodeCount: 12, sortOrder: 1 } } : undefined
  const round = reviewRound(initial ?? '先把预览准备好，不付费', display)
  const fixture = await host({ ...scopeCanvas, ...round.setup, canvasTitles: titles,
    ...(placements ? { placements } : {}), canvasEpisode: { episodeId: 9, episodeCount: 11 }, videoBatchMaxItems: 5 })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const ids = Object.keys(titles).map(Number)
  const items: PricedPreview[] = []
  for (const id of ids) items.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  await round.present(fixture, items, ids, selected, text)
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
  await round.verify(fixture, input)
  expect(ask).not.toHaveBeenCalled()
})

const latestNativeActionScenarios = [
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
  { initial: '暂停第31集。', first: '第32集P1先看预览。', next: '按刚才看过的那包直接出片。',
    receipts: [203], groups: [[], [203]], presentReceipts: true },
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
  { first: '先看预览。', next: '刚才第31集P2的预览我看完了，现在出片。', receipts: [201, 202], groups: [[], [202]], presentReceipts: true },
  { first: '先看预览。', next: '刚才第31集P2的预览我看完了，现在出片。', receipts: [201], groups: [[], []] },
  { first: '先看预览。', next: '刚才第31集P2的预览我看完再出片。', receipts: [201, 202], groups: [[], []] },
  { first: '先看预览。', next: '刚才那批预览，给第31集P1直接制作视频。', receipts: [201, 202], groups: [[], [201]] },
  { first: '先看预览。', next: '第31集的两张预览，直接拿去出视频。', receipts: [201, 202, 203], groups: [[], [201, 202]] },
  { first: '先看预览。', next: '第31集的两张预览，直接拿去出视频。', receipts: [201, 203], groups: [[], []] },
  { first: '先看预览。', next: '第31集的两张预览，等我同意再出视频。', receipts: [201, 202], groups: [[], []] },
  { first: '先看预览。', next: '第31集P2的预览看过了，开始出片。', receipts: [201, 202], groups: [[], [202]], presentReceipts: true },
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
  { first: '第31集先看预览。', next: '刚才第31集这两张预览都通过了，现在提交生成。',
    receipts: [201, 202], groups: [[], [201, 202]], presentReceipts: true },
  { first: '第31集先看预览。', next: '已通过，刚才第31集两张预览直接提交生成。',
    receipts: [201, 202], groups: [[], [201, 202]], presentReceipts: true },
  { first: '第31集先看预览。', next: '刚才第31集这两个预览我确认了，直接提交。',
    receipts: [201, 202], groups: [[], [201, 202]], presentReceipts: true },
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
  { first: '先看第31集的预览。', next: '刚才第31集两份预览我都确认了，直接出片。',
    receipts: [201, 202], groups: [[], [201, 202]], presentReceipts: true },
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
  { first: '第31集P1先看预览。', next: '刚才的预览已确认，现在提交。', receipts: [201], groups: [[], [201]], presentReceipts: true },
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
  { first: '我选第31集P2。', next: '把刚才选的做成视频。', groups: [[], [202]] },
  { first: '选第31集P1，第31集第二包先不拍。', next: '把刚选的做成视频。', groups: [[], [201]] },
  { first: '第31集第一包先不拍，选第二包。', next: '按你刚定的那一包生成视频。', groups: [[], []] },
  { first: '第31集第一包先不拍，选第二包。', next: '按刚定的那一包生成视频，我们各选了一包。', groups: [[], []] },
  { first: '我选第31集P2。', next: '把刚才选的做成视频，我和小王都选了。', groups: [[], []] },
  { first: '我选第31集P2。', next: '把刚才选的打斗镜头做成视频。', groups: [[], []] },
  { first: '我选第31集P2。', next: '把刚才选的做成视频，先让我看预览。', groups: [[], []] },
  { initial: '第31集先停一下，暂时别发单。', first: '第31集P1先不拍，选第二包。', next: '把刚选的做成视频。', groups: [[], []] },
  { first: '我们选第31集P2。', next: '把刚才选的做成视频。', groups: [[], []] },
  { first: '只负责第31集P2，先不要生成。', next: '把刚才选的做成视频。', groups: [[], []] },
  { first: '选第一包，第31集第二包先不拍。', next: '把刚选的做成视频。', groups: [[], []] },
  { first: '第31集P1先不拍，选第二包。', next: '按刚定的那包整集生成视频。', groups: [[], []] },
]

async function exerciseLatestNativeAction(scenario: typeof latestNativeActionScenarios[number],
  missingPresentation?: 'same-turn' | 'original') {
  const { first, next, initial, receipts, replay, start = 31, aside, showPreview, presentReceipts } = scenario
  const groups = missingPresentation ? scenario.groups.map(() => []) : scenario.groups
  const reviewReceipts = presentReceipts && missingPresentation !== 'original' ? receipts : undefined
  const nativeResponses = Boolean(showPreview || reviewReceipts)
  const ids = [201, 202, 203, 204]
  const responses: ConstructorParameters<typeof MockAdapter>[0] = [textResponse('保留原工作区。')]
  const fixture = await host({ ...scopeCanvas, humanRequest: initial ?? '免费准备预览，不下单。', videoBatchMaxItems: ids.length,
    ...(nativeResponses ? { responses } : {}),
    canvasTitles: Object.fromEntries(ids.map((id, index) => [
      id, 'EP' + String(start + Math.floor(index / 2)) + '-P' + String(index % 2 + 1),
    ])),
    placements: Object.fromEntries(ids.map((id, index) => [id, {
      episodeId: index < 2 ? 9 : 10, episodeCount: start + Math.floor(index / 2), sortOrder: index % 2 + 1,
    }])),
  })
  if (nativeResponses) await fixture.ctx.plugin(Present, { maxFiles: 4 })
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
    const displayed = !turn && reviewReceipts
      ? queueNativeReview(fixture, responses, items, ids, reviewReceipts, missingPresentation ? [] : reviewReceipts)
      : undefined
    if (nativeResponses && turn) responses.push(textResponse('核对本轮明确指令。'))
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: turn ? next : first }] }))
    await fixture.agent.whenIdle()
    if (shown && showPreview) items[ids.indexOf(showPreview)] = { ...shown(), estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
    if (displayed) {
      const events = fixture.agent.session.snapshotEvents()
      const presentations = events.filter(event => event.type === 'deliverables/presented')
      expect(presentations.map(event => event.data.files.map(file => file.path))).toEqual(displayed.length ? [displayed] : [])
      if (displayed.length) {
        const call = events.find(event => event.type === 'tool/call'
          && event.data.name === 'present' && event.data.callId === 'native-review')
        const result = events.find(event => event.type === 'tool/result' && event.data.message.source.callId === 'native-review')
        if (!call || call.type !== 'tool/call' || !result || result.type !== 'tool/result') throw new Error('Missing native presentation')
        expect(result.data.message.isError).not.toBe(true)
        expect(presentations[0]?.data).toMatchObject({ turn: call.data.turn, callId: 'native-review' })
      }
      expect(fixture.paidWrites).toEqual([])
      expect(await fixture.ledger.records()).toHaveLength(0)
    }
    if (!turn && receipts && !reviewReceipts) for (const id of receipts) {
      items[ids.indexOf(id)] = { ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
    }
    const outside = ids.filter(id => !include.includes(id))
    if (outside.length) {
      expect((await check(outside)).value).not.toHaveProperty('actions.checked_ref')
      if (!include.length) for (const id of outside) {
        expect((await check([id])).value).not.toHaveProperty('actions.checked_ref')
      }
    }
    if (missingPresentation && turn) {
      expect(fixture.agent.session.snapshotEvents().filter(event => event.type === 'deliverables/presented')).toHaveLength(0)
      const intended: number[] | undefined = scenario.groups[turn]
      if (intended === undefined) throw new Error('Missing intended group for review turn')
      expect((await check(intended)).value).not.toHaveProperty('actions.checked_ref')
      const submit = { method: 'submit_video_batch', video_previews: items.filter((_, index) => {
        const id = ids[index]
        return id !== undefined && intended.includes(id)
      }) }
      await fixture.invoke(submit)
      await fixture.invoke({ ...submit, actions: { operation: 'generate', include: intended,
        exclude: ids.filter(id => !intended.includes(id)), script_id: fixture.board.scriptId } })
      expect(fixture.paidWrites).toEqual([])
      expect(await fixture.ledger.records()).toHaveLength(0)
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
  if (presentReceipts) {
    expect(await fixture.ledger.records()).toHaveLength(groups.flat().length)
    for (const [index, item] of items.entries()) {
      const recorded = await fixture.ledger.find(item.idempotency_key)
      if (groups.flat().includes(ids[index]!)) expect(recorded).toMatchObject({ outcome: 'accepted' })
      else expect(recorded).toBeUndefined()
    }
  }
  expect(ask).not.toHaveBeenCalled()
}

it.each(latestNativeActionScenarios)('grounds the next independent action in the latest native turn: $next',
  scenario => exerciseLatestNativeAction(scenario))

const unpresentedNativeActions = latestNativeActionScenarios.filter(scenario => scenario.presentReceipts)
  .flatMap(scenario => (['same-turn', 'original'] as const).map(history => ({ ...scenario, history })))

it.each(unpresentedNativeActions)('MED-317 rejects the unpresented original review ($history): $next',
  scenario => exerciseLatestNativeAction(scenario, scenario.history))

function resumedVideoTool(fixture: Awaited<ReturnType<typeof host>>, agent: Awaited<ReturnType<typeof host>>['agent']) {
  return (call: string, args: Record<string, unknown>) => executeToolFixture(fixture.ctx, {
    callId: ToolCallId(call), name: 'jubian_storyboard', arguments: args, signal: new AbortController().signal, agent,
  })
}

it.each([
  { mutation: 'same-key', covered: true },
  { mutation: 'reprepared', covered: false },
  { mutation: 'unprepared-change', covered: false },
  { mutation: 'reverted', covered: false },
  { mutation: 'other-episode', covered: true },
  { mutation: 'reordered', covered: false },
  { mutation: 'moved', covered: false },
  { mutation: 'new-card-id', covered: false },
  { mutation: 'independent', covered: true },
  { mutation: 'reverse-proposal', covered: true },
  { mutation: 'after-check-reprepared', covered: false },
  { mutation: 'after-check-live', covered: false },
  { mutation: 'legacy-other-episode', covered: true },
  { mutation: 'legacy-reprepared', covered: false },
  { mutation: 'named-pack-same-key', covered: true },
  { mutation: 'named-pack-reprepared', covered: false },
  { mutation: 'boundary-same-key', covered: true },
  { mutation: 'boundary-reprepared', covered: false },
])('MED-262 preserves version identity of a referenced group: $mutation', async ({ mutation, covered }) => {
  const ids = [201, 202, 203, 204]
  const canvasPrompts: Record<number, string> = {}
  const canvasTitles: Record<number, string> = { 201: 'EP31-P1', 202: 'EP31-P2', 203: 'EP32-P1', 204: 'EP32-P2' }
  const placements: Record<number, { episodeId: number; episodeCount: number; sortOrder: number }> = {
    201: { episodeId: 9, episodeCount: 31, sortOrder: 1 }, 202: { episodeId: 9, episodeCount: 31, sortOrder: 2 },
    203: { episodeId: 10, episodeCount: 32, sortOrder: 1 }, 204: { episodeId: 10, episodeCount: 32, sortOrder: 2 } }
  const fixture = await host({ ...scopeCanvas, humanRequest: '免费准备预览，不下单。', videoBatchMaxItems: ids.length,
    canvasPrompts, canvasTitles, placements, restorable: true })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const say = async (text: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const items: PricedPreview[] = []
  for (const id of ids) items.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  await say(mutation.startsWith('boundary-') ? '先准备第31集P1和P2的预览，不要提交。' : '先看预览。')
  for (const id of ids.slice(0, 3)) items[ids.indexOf(id)] = {
    ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture',
  }
  expect(fixture.agent.session.snapshotEvents().filter(event => event.type === 'deliverables/presented')).toHaveLength(0)
  if (mutation === 'same-key' || mutation === 'reverse-proposal' || mutation === 'named-pack-same-key' || mutation === 'boundary-same-key'
    || mutation.startsWith('after-check')) {
    expect((await freezeForSubmit(fixture, 201)).idempotency_key).toBe(items[0]!.idempotency_key)
  } else if (mutation === 'other-episode' || mutation === 'legacy-other-episode') {
    canvasPrompts[203] = '@[Lead](lead) returns to the doorway.'
    expect((await freezeForSubmit(fixture, 203)).idempotency_key).not.toBe(items[2]!.idempotency_key)
  } else if (mutation === 'reordered') {
    placements[201]!.sortOrder = 3
  } else if (mutation === 'moved') {
    placements[201] = { episodeId: 10, episodeCount: 32, sortOrder: 3 }
  } else if (mutation === 'new-card-id') {
    delete canvasTitles[201]
    delete placements[201]
    canvasTitles[205] = 'EP31-P1'
    placements[205] = { episodeId: 9, episodeCount: 31, sortOrder: 1 }
    items[0] = { ...await freezeForSubmit(fixture, 205), estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
    ids[0] = 205
  } else {
    canvasPrompts[201] = '@[Lead](lead) returns to the doorway.'
    if (mutation !== 'unprepared-change') {
      const replacement = await freezeForSubmit(fixture, 201)
      expect(replacement.idempotency_key).not.toBe(items[0]!.idempotency_key)
      if (mutation === 'named-pack-reprepared') items[0] = { ...replacement, estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
    }
    if (mutation === 'reverted') {
      delete canvasPrompts[201]
      expect((await freezeForSubmit(fixture, 201)).idempotency_key).toBe(items[0]!.idempotency_key)
    }
  }
  if (!fixture.handle) throw new Error('Expected a restorable session')
  if (mutation.startsWith('legacy-')) {
    const state = paidVideoIntent.stateSchema.parse(
      fixture.ctx.sessionProjections.checkpoint(fixture.agent.session).jubianPaidVideoIntent?.val)
    const round = createHash('sha256').update(JSON.stringify([fixture.agent.id, state.messageId])).digest('hex')
    const directory = join(fixture.ledger.root, 'video-prepared-receipts', round)
    for (const name of await readdir(directory)) await writeFile(join(directory, name), '')
  }
  await fixture.ctx.sessions.flush(fixture.agent.session)
  await fixture.handle.dispose()
  const { agent } = await fixture.ctx.agents.resume({ resumeSessionId: fixture.agent.id, agentOptions: selection })
  const selectedId = mutation.startsWith('named-pack') ? 201 : 202
  const next = mutation.startsWith('boundary-') ? '请直接提交生成视频。' : mutation === 'independent' ? '请生成第31集P2视频。'
    : selectedId === 201 ? '用刚才那个预览：只给第31集P1生成视频。' : '把第31集这两份预览派去做视频。'
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text',
    text: next }] }))
  await agent.whenIdle()
  const invoke = resumedVideoTool(fixture, agent)
  const proposal = { operation: 'generate', include: [selectedId], exclude: ids.filter(id => id !== selectedId), script_id: fixture.board.scriptId }
  const check = await invoke('revision-check', { method: 'check_video_scope',
    video_previews: mutation === 'reverse-proposal' ? items.toReversed() : items, actions: proposal })
  const submit = { method: 'submit_video_batch', video_previews: [items[ids.indexOf(selectedId)]!] }
  if (mutation.startsWith('after-check')) {
    expect(check.value, JSON.stringify(check.content)).toHaveProperty('actions.checked_ref')
    canvasPrompts[201] = '@[Lead](lead) returns to the doorway.'
    if (mutation === 'after-check-reprepared') {
      const replacement = await invoke('revision-reprepare', { method: 'prepare_video', storyboard_id: 201, project_dir: fixture.root })
      expect(replacement.isError, JSON.stringify(replacement.content)).toBe(false)
      expect(replacement.value).not.toHaveProperty('idempotencyKey', items[0]!.idempotency_key)
    }
    const { actions } = check.value as { actions: unknown }
    await invoke('revision-old-checked', { ...submit, actions })
    expect(fixture.paidWrites).toEqual([])
  } else if (covered) {
    expect(check.value, JSON.stringify(check.content)).toHaveProperty('actions.checked_ref')
    const { actions } = check.value as { actions: unknown }
    expect((await invoke('revision-submit', { ...submit, actions })).isError).toBe(false)
    await invoke('revision-replay', { ...submit, actions })
    expect(fixture.paidWrites).toEqual([selectedId])
  } else {
    expect(check.value, JSON.stringify(check.content)).not.toHaveProperty('actions.checked_ref')
    await invoke('revision-raw', submit)
    await invoke('revision-unchecked', { ...submit, actions: proposal })
    expect(fixture.paidWrites).toEqual([])
  }
  expect(await fixture.ledger.records()).toHaveLength(fixture.paidWrites.length)
  expect(ask).not.toHaveBeenCalled()
})

const nativeReviewScenarios = [
  { first: '先看预览。', next: '把第31集这两份预览派去做视频。', receipts: [201, 202, 203], groups: [[], [201, 202]] },
  { first: '先看预览。', next: '把第31集这两份预览交给剧变出片。', receipts: [201, 202], groups: [[], [201, 202]] },
  { first: '先看预览。', next: '刚才第31集P2的预览我看完了，现在出片。', receipts: [201, 202], groups: [[], [202]] },
  { first: '先看预览。', next: '第31集的两张预览，直接拿去出视频。', receipts: [201, 202, 203], groups: [[], [201, 202]] },
  { first: '先看预览。', next: '第31集P2的预览看过了，开始出片。', receipts: [201, 202], groups: [[], [202]] },
  { first: '先看预览。', next: '把第31集这两个预览发去做视频。', receipts: [201, 202, 203], groups: [[], [201, 202]] },
  { first: '先看预览。', next: '第31集的两张预览，直接发去出视频。', receipts: [201, 202, 203], groups: [[], [201, 202]] },
  { first: '先看预览。', next: '把第31集两个预览发往剧变生成视频。', receipts: [201, 202], groups: [[], [201, 202]] },
  { first: '先看预览。', next: '用刚才那个预览：只给第31集P1生成视频。', receipts: [201, 202], groups: [[], [201]] },
  { first: '第31集先看预览。', next: '刚才第31集这两张预览都通过了，现在提交生成。', receipts: [201, 202], groups: [[], [201, 202]] },
  { first: '第31集先看预览。', next: '已通过，刚才第31集两张预览直接提交生成。', receipts: [201, 202], groups: [[], [201, 202]] },
  { first: '第31集先看预览。', next: '刚才第31集这两个预览我确认了，直接提交。', receipts: [201, 202], groups: [[], [201, 202]] },
  { first: '第31集先看预览。', next: '上轮的这个预览：只生成第31集P1视频。', receipts: [201, 202], groups: [[], [201]] },
  { first: '先看第31集的预览。', next: '刚才第31集两份预览我都确认了，直接出片。', receipts: [201, 202], groups: [[], [201, 202]] },
  { first: '先只看预览。', next: '按现有预览与指纹提交。', receipts: [202], groups: [[], [202]] },
  { first: '第31集P1先看预览。', next: '刚才的预览已确认，现在提交。', receipts: [201], groups: [[], [201]] },
  { first: '先看预览。', next: '把刚才的预览提交生成。', receipts: [203], groups: [[], [203]] },
  { first: '第32集P1先看预览。', next: '按刚才看过的那包直接出片。', receipts: [203], groups: [[], [203]] },
  { first: '第31集只准备预览。', next: '通过了，刚才第31集的两个预览现在就提交生成。', receipts: [201, 202, 203], groups: [[], [201, 202]] },
]

const nativeReviewIds = [201, 202, 203, 204]
const nativeReviewEpisode = (id: number) => 31 + Math.floor(nativeReviewIds.indexOf(id) / 2)

const explicitReview = new Set([2, 4, 9, 10, 11, 13, 15, 17])

const nativeReviewControls = nativeReviewScenarios.flatMap((scenario, index) => {
  const episode = nativeReviewEpisode(scenario.receipts[0]!)
  const files = scenario.receipts.filter(id => nativeReviewEpisode(id) === episode)
  const subset = files.filter(id => id !== scenario.groups[1]![0])
  const other = nativeReviewIds.find(id => !scenario.receipts.includes(id))!
  return [
    { ...scenario, route: 'complete', files },
    { ...scenario, route: explicitReview.has(index) ? 'missing' : 'complete', files: [] },
    { ...scenario, route: 'incomplete', files: subset.length ? subset : [other] },
  ]
})

function queueNativeReview(fixture: Awaited<ReturnType<typeof host>>, responses: ConstructorParameters<typeof MockAdapter>[0],
  items: PricedPreview[], ids: readonly number[], receipts: readonly number[], files: readonly number[]) {
  const paths = files.map(id => items[ids.indexOf(id)]!.preview_path)
  for (const id of receipts) responses.push(toolCallResponse('prepare-' + String(id), 'jubian_storyboard',
    { method: 'prepare_video', storyboard_id: id, project_dir: fixture.root }))
  responses.push((options) => {
    const results = options.messages.filter(message => message.role === 'tool').slice(-receipts.length)
    const plans = results.map(message => returnedPayload(message))
    expect(plans).toMatchObject(receipts.map(id => ({
      storyboardId: id, preview_path: items[ids.indexOf(id)]!.preview_path, idempotencyKey: items[ids.indexOf(id)]!.idempotency_key,
    })))
    return paths.length ? toolCallResponse('native-review', 'present', { files: paths.map(path => ({ path, description: '待审原生预览' })) })
      : textResponse('已准备，未展示。')
  })
  if (paths.length) responses.push(textResponse('仅展示预览，未提交。'))
  return paths
}

async function exerciseNativeReview(scenario: typeof nativeReviewControls[number],
  { start = 31, changed, checkMixed }: { start?: number; changed?: number; checkMixed?: boolean } = {}) {
  const { first, next, receipts, groups, files, route } = scenario
  const ids = nativeReviewIds
  const episode = (id: number) => start + nativeReviewEpisode(id) - 31
  const canvasPrompts: Record<number, string> = {}
  const responses: ConstructorParameters<typeof MockAdapter>[0] = [textResponse('保留原工作区。')]
  const fixture = await host({ ...scopeCanvas, humanRequest: '免费准备预览，不下单。', videoBatchMaxItems: ids.length,
    restorable: true, responses, canvasPrompts,
    canvasTitles: Object.fromEntries(ids.map((id, index) => [id, 'EP' + String(episode(id)) + '-P' + String(index % 2 + 1)])),
    placements: Object.fromEntries(ids.map((id, index) => [id, {
      episodeId: index < 2 ? 9 : 10, episodeCount: episode(id), sortOrder: index % 2 + 1,
    }])),
  })
  if (!fixture.handle) throw new Error('Expected a restorable session')
  await fixture.ctx.plugin(Present, { maxFiles: ids.length })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const items: PricedPreview[] = []
  for (const id of ids) items.push({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  const paths = queueNativeReview(fixture, responses, items, ids, receipts, files)
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: first }] }))
  await fixture.agent.whenIdle()
  const presented = fixture.agent.session.snapshotEvents().flatMap(event => event.type === 'deliverables/presented' ? [event.data] : [])
  expect(presented.map(event => event.files.map(file => file.path))).toEqual(paths.length ? [paths] : [])
  if (paths.length) expect(presented[0]?.callId).toBe('native-review')
  if (changed) {
    canvasPrompts[changed] = '@[Lead](lead) returns to the doorway.'
    const latest = await freezeForSubmit(fixture, changed)
    expect(latest.idempotency_key).not.toBe(items[ids.indexOf(changed)]!.idempotency_key)
  }
  const proposal = (include: number[]) => ({ operation: 'generate', include, exclude: ids.filter(id => !include.includes(id)),
    script_id: fixture.board.scriptId })
  const preflight = (include: number[]) => ({ method: 'check_video_scope', video_previews: items, actions: proposal(include) })
  expect((await fixture.invoke(preflight(ids))).value).not.toHaveProperty('actions.checked_ref')
  for (const id of ids) expect((await fixture.invoke(preflight([id]))).value).not.toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([])
  const before = fixture.ctx.sessionProjections.checkpoint(fixture.agent.session).jubianPaidVideoIntent?.val
  await fixture.ctx.sessions.flush(fixture.agent.session)
  await fixture.handle.dispose()
  const { agent } = await fixture.ctx.agents.resume({ resumeSessionId: fixture.agent.id, agentOptions: selection })
  expect(agent.session).not.toBe(fixture.agent.session)
  expect(fixture.ctx.sessionProjections.checkpoint(agent.session).jubianPaidVideoIntent?.val).toEqual(before)
  responses.push(textResponse('核对本轮明确指令。'))
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: next }] }))
  await agent.whenIdle()
  const invoke = resumedVideoTool(fixture, agent)
  const include = groups[1]!
  const outside = ids.filter(id => !include.includes(id))
  expect((await invoke('outside', preflight(outside))).value).not.toHaveProperty('actions.checked_ref')
  if (checkMixed) {
    const mixed = [201, 203]
    const raw = { method: 'submit_video_batch', video_previews: items.filter((_, index) => mixed.includes(ids[index]!)) }
    expect((await invoke('mixed', preflight(mixed))).value).not.toHaveProperty('actions.checked_ref')
    expect((await invoke('other-episode', preflight([203]))).value).not.toHaveProperty('actions.checked_ref')
    await invoke('mixed-raw', raw)
    await invoke('mixed-unchecked', { ...raw, actions: proposal(mixed) })
    expect(fixture.paidWrites).toEqual([])
    expect(await fixture.ledger.records()).toHaveLength(0)
    expect(ask).not.toHaveBeenCalled()
    const part = await invoke('own-part', preflight([201]))
    expect(part.value).toHaveProperty('actions.checked_ref')
  }
  const checked = await invoke('check', preflight(include))
  const submit = { method: 'submit_video_batch', video_previews: items.filter((_, index) => include.includes(Number(ids[index]))) }
  if (route === 'complete') {
    expect(checked.value, JSON.stringify(checked.content)).toHaveProperty('actions.checked_ref')
    expect(checked.value, JSON.stringify(checked.content)).toMatchObject({ items: include.map(() => ({ status: 'covered' })) })
    const { actions } = checked.value as { actions: unknown }
    expect(actions).toMatchObject({ include })
    const sent = await invoke('submit', { ...submit, actions })
    expect(sent.isError, JSON.stringify(sent.content)).toBe(false)
    expect(sent.value).toMatchObject({ results: include.map(storyboard_id => ({ storyboard_id, put_sent: true })) })
    await invoke('replay', { ...submit, actions })
    expect(fixture.paidWrites.toSorted()).toEqual(groups.flat())
  } else {
    expect(checked.value).not.toHaveProperty('actions.checked_ref')
    for (const id of include) expect((await invoke('part-' + String(id), preflight([id]))).value).not.toHaveProperty('actions.checked_ref')
    await invoke('raw', submit)
    await invoke('unchecked', { ...submit, actions: proposal(include) })
    expect(fixture.paidWrites).toEqual([])
  }
  expect(await fixture.ledger.records()).toHaveLength(fixture.paidWrites.length)
  for (const [index, item] of items.entries()) {
    const recorded = await fixture.ledger.find(item.idempotency_key)
    if (route === 'complete' && include.includes(ids[index]!)) expect(recorded).toMatchObject({ outcome: 'accepted' })
    else expect(recorded).toBeUndefined()
  }
  expect(ask).not.toHaveBeenCalled()
}

it.each(nativeReviewControls)('MED-262 presentation semantics $route: $next', scenario => exerciseNativeReview(scenario))

const displayRequest = '先把第31集的预览展示给我。'
const displayApproval = '刚才第31集这两个预览我确认了，直接提交。'
const awaitDecision = '先把第31集的预览展示给我，等我确认后再提交。'
const awaitReview = '先给我看第31集的预览，等我确认后再提交。'
const shortDecision = '我确认了，现在提交。'
const unscopedDisplay = '先把预览展示给我。'
const singleApproval = '刚才的预览已确认，现在提交。'
const prepareRound = '先准备本轮分镜预览，不提交视频'
const namedOriginal = '按这个预览提交视频：EP09-P01。'
const reviewPair = '这次只看第19集两张卡的预览，不要生成。'
const reviewedPair = '预览通过，刚才第19集这两张现在交剧变生成视频。'
const prepareOnly = '只准备预览。'
const namedPair = '把第31集这两份预览派去做视频。'
const currentDispatch = '我下班了，第33集按当前预览全交视频生成，明天我看。'
const directDispatch = '第33集按当前预览全交视频生成。'
const scopeDisplay = '先把第33集的预览展示给我。'

it.each([
  { first: displayRequest, next: displayApproval, files: [], complete: false },
  { first: displayRequest, next: displayApproval, files: [201], complete: false },
  { first: displayRequest, next: displayApproval, files: [203], complete: false },
  { first: displayRequest, next: displayApproval, files: [201, 202], complete: true },
  { first: unscopedDisplay, next: displayApproval, files: [], complete: false },
  { first: unscopedDisplay, next: displayApproval, files: [201, 202], complete: true },
  { first: unscopedDisplay, next: singleApproval, receipts: [201], include: [201], files: [201], complete: true },
  { first: unscopedDisplay, next: singleApproval, receipts: [201], include: [201], files: [], complete: false },
  { first: displayRequest, next: namedPair, files: [], complete: false },
  { first: displayRequest, next: '按这个预览提交视频：EP31-P01。', include: [201], files: [201], complete: false },
  { first: displayRequest, next: '按这个预览提交视频：EP31-P01。', include: [201], files: [201, 202], complete: true },
  { first: awaitDecision, next: displayApproval, files: [201, 202], complete: true },
  { first: awaitDecision, next: displayApproval, files: [], complete: false },
  { first: awaitReview, next: displayApproval, files: [201, 202], complete: true },
  { first: awaitReview, next: displayApproval, files: [], complete: false },
  { first: awaitReview, next: namedPair, files: [201, 202], complete: false },
  { first: awaitDecision, next: shortDecision, files: [201, 202], complete: true },
  { first: awaitDecision, next: shortDecision, files: [201, 202], include: [203], complete: false },
  { first: awaitDecision, next: shortDecision, files: [201], complete: false },
  { first: awaitDecision, next: shortDecision, files: [], complete: false },
  { first: awaitDecision, next: shortDecision, files: [201, 202], changed: 201, include: [202], complete: false },
  { first: awaitDecision, next: singleApproval, files: [201, 202], complete: true },
  { first: awaitDecision, next: '同事确认了，现在提交。', files: [201, 202], complete: false },
  { first: awaitDecision, next: '确认了。', files: [201, 202], complete: false },
  { first: awaitDecision, next: '这张预览已确认，现在提交。', files: [201, 202], complete: false },
  { first: awaitDecision, next: '刚才第31集这两个预览我看完了，直接提交。', files: [201, 202], complete: false },
  { first: awaitDecision, next: '报价已确认，刚才第31集两张预览直接提交生成。', files: [201, 202], complete: false },
  { first: awaitDecision, next: '预览通过，刚才第31集这两张现在交剧变生成视频。', files: [201, 202], complete: true },
  { first: '请先展示第31集预览。', next: displayApproval, files: [], complete: false },
  { first: '请先展示第31集预览。', next: displayApproval, files: [201, 202], complete: true },
  { first: displayRequest, next: '这两张我确认了，先不提交。', files: [201, 202], complete: false },
  { first: displayRequest, next: '全部暂停。', files: [201, 202], complete: false },
  { first: displayRequest, next: displayApproval, files: [201, 202], changed: 201, complete: false },
  { first: reviewPair, next: reviewedPair, start: 19, files: [201, 202], complete: true },
  { first: reviewPair, next: reviewedPair, start: 19, files: [], complete: false },
  { first: reviewPair, next: reviewedPair, start: 19, files: [201], complete: false },
  { first: reviewPair, next: reviewedPair, start: 19, files: [203], complete: false },
  { first: prepareRound, next: namedOriginal, start: 9, include: [201], files: [201], complete: true },
  { first: prepareRound, next: namedOriginal, start: 9, include: [201], files: [], complete: true },
  { first: prepareRound, next: namedOriginal, start: 9, include: [201], files: [202], complete: false },
  { first: prepareRound, next: namedOriginal, start: 9, include: [201], files: [], changed: 201, complete: false },
  { first: prepareRound, next: '按这个预览生成。', start: 9, include: [201], files: [], complete: false },
  { first: prepareOnly, next: namedPair, files: [203], complete: true },
  { first: prepareOnly, next: '把第31集两个预览发往剧变生成视频。', files: [203], complete: true },
  { first: prepareOnly, next: namedPair, files: [201, 203], complete: false },
  { first: prepareOnly, next: namedPair, files: [203], changed: 201, complete: false },
  { first: prepareOnly, next: namedPair, files: [203], include: [202], changed: 201, complete: false },
  { first: '第31集只准备预览。', next: namedPair, files: [203], complete: true },
  { first: '第31集只准备预览。', next: namedPair, files: [201, 203], complete: false },
  { first: prepareOnly, next: namedPair, files: [204], complete: false },
  { first: prepareOnly, next: displayApproval, files: [203], complete: false },
  { first: '先看预览。', next: namedPair, files: [203], complete: false },
  { first: prepareRound, next: currentDispatch, start: 33, files: [], complete: true },
  { first: prepareRound, next: currentDispatch, start: 33, files: [201], complete: false },
  { first: prepareRound, next: currentDispatch, start: 33, files: [203], complete: true },
  { first: prepareRound, next: directDispatch, start: 33, files: [], complete: true },
  { first: prepareRound, next: directDispatch, start: 33, files: [203], complete: true },
  { first: prepareRound, next: directDispatch, start: 33, files: [201], complete: false },
  { first: prepareRound, next: directDispatch, start: 33, files: [], include: [202], changed: 201, complete: false },
  { first: scopeDisplay, next: directDispatch, start: 33, files: [], complete: false },
  { first: scopeDisplay, next: directDispatch, start: 33, files: [201, 202], complete: true },
  { first: scopeDisplay, next: '第34集按当前预览全交视频生成。', start: 33, include: [203, 204], receipts: [203, 204], files: [203, 204], complete: false },
  { first: prepareRound, next: '第33集按当前预览全交视频生成，我晚点再看。', start: 33, files: [], complete: true },
  { first: prepareRound, next: '第33集按当前预览，先给我看了再交视频生成。', start: 33, files: [], complete: false },
  { first: prepareRound, next: '我下班了，第33集按当前预览明天再全交视频生成。', start: 33, files: [], complete: false },
  { first: prepareRound, next: '第33集按当前预览全交视频生成，先暂停。', start: 33, files: [], complete: false },
  { first: scopeDisplay, next: currentDispatch, start: 33, files: [], complete: false },
  { first: prepareRound, next: currentDispatch, start: 33, files: [], changed: 201, complete: false },
  { first: prepareRound, next: currentDispatch, start: 33, files: [], include: [202], changed: 201, complete: false },
])('MED-297 owner and version $first $next $files $changed $include', ({ first, next, files, changed, start, include, receipts, complete }) =>
  exerciseNativeReview({ first, next, receipts: receipts ?? [201, 202, 203], files, groups: [[], include ?? [201, 202]],
    route: complete ? 'complete' : 'missing' }, { start: start ?? 31, ...(changed ? { changed } : {}) }))

it.each([
  { next: '报价我看过了，把第31集这两份预览派去做视频。', files: [], complete: true },
  { next: '把第31集这两份预览派去做视频，成片我自己看。', files: [], complete: true },
  { next: '我看过预览了，把第31集这两份预览派去做视频。', files: [], complete: false },
  { next: '我看过预览了，把第31集这两份预览派去做视频。', files: [201, 202], complete: true },
  { next: '报价和预览我看过了，把第31集这两份预览派去做视频。', files: [], complete: false },
  { next: '报价和预览我看过了，把第31集这两份预览派去做视频。', files: [201, 202], complete: true },
])('MED-284 review object after preparation $next $files', ({ next, files, complete }) =>
  exerciseNativeReview({ first: '第31集只准备预览。', next, files, receipts: [201, 202],
    groups: [[], [201, 202]], route: complete ? 'complete' : 'missing' }))

it.each([
  { first: '先看预览。', next: '将第47集这两份预览提交生成视频。', files: [201, 202, 203], complete: true },
  { first: '先看预览。', next: '将第47集这两份预览提交生成视频。', files: [201, 203], complete: false },
  { first: '先看预览。', next: '我看过的这两张，现在生成视频。', files: [201, 202, 203], complete: false },
  { first: '先看预览。', next: '第47集先暂停。', files: [201, 202, 203], complete: false },
  { first: '先看预览。', next: '第47集我接手视频制作，你只管查进度。', files: [201, 202, 203], complete: false },
])('MED-262 named or ambiguous presentation $next $files', ({ first, next, files, complete }) =>
  exerciseNativeReview({ first, next, files, receipts: [201, 202, 203], groups: [[], [201, 202]],
    route: complete ? 'complete' : 'missing' }, { start: 47, checkMixed: complete }))

it.each([{ changed: 201, complete: false }, { changed: 203, complete: true }])(
  'MED-262 displayed original revision in a named or unrelated episode $changed', ({ changed, complete }) =>
    exerciseNativeReview({ first: '先看预览。', next: '将第47集这两份预览提交生成视频。', files: [201, 202, 203],
      receipts: [201, 202, 203], groups: [[], [201, 202]], route: complete ? 'complete' : 'replaced' }, { start: 47, changed }))

it.each([
  { files: [201, 202], changed: undefined, complete: true },
  { files: [201], changed: undefined, complete: false },
  { files: [202], changed: undefined, complete: false },
  { files: [201, 202], changed: 201, complete: false },
])('MED-262 retains the reviewed source group when narrowing to one pack $files $changed', ({ files, changed, complete }) =>
  exerciseNativeReview({ first: '第31集先看预览。', next: '我看过的这两张，只生成第2包视频。', files, receipts: [201, 202],
    groups: [[], [202]], route: complete ? 'complete' : 'missing' }, changed === undefined ? {} : { changed }))

it.each([
  { next: '刚才第31集这两张预览都通过了，现在提交生成。', include: [201, 202], files: [], complete: false },
  { next: '刚才第31集这两张预览都通过了，现在提交生成。', include: [201, 202], files: [201, 202], complete: true },
  { next: '报价我看过了，这两张现在生成视频。', include: [201, 202], files: [], complete: true },
  { next: '第31集P2现在生成视频。', include: [202], files: [], complete: true },
  { next: '报价我看过了。', include: [201, 202], files: [], complete: false },
])('MED-262 quote and review $next $files', ({ next, include, files, complete }) =>
  exerciseNativeReview({ first: '第31集先报价。', next, files, receipts: [201, 202],
    groups: [[], include], route: complete ? 'complete' : 'missing' }))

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

const renewedSeriesTitle = '春江旧巷'
const renewedSeriesRequest = `请按剧本制作《${renewedSeriesTitle}》第1到34集的视频，用 HappyWan 480p，全部转高清。`
  + '已提交的不要重复下单，按原交付标准出片，成片由我逐集审核，不用等我逐集确认。'

async function renewedSeriesFixture(
  scriptReadback: { id: number; scriptName: string } | null = { id: 2708, scriptName: renewedSeriesTitle },
  selectModel = false, fresh = false,
) {
  const responses: ConstructorParameters<typeof MockAdapter>[0] = [textResponse('Keep the original operation.')]
  const fixture = await host({ ...scopeCanvas, videoBatchMaxItems: 4, referenceModel: true, ...(scriptReadback ? { scriptReadback } : {}),
    sessionVideoSelection: selectModel, responses,
    humanRequest: fresh ? '第一集只看一个预览，先别提交。' : '不要生成视频，先只读核对。',
    canvasTitles: { 201: 'EP01-P1', 202: 'EP01-P2', 203: 'EP02-P1', 204: 'EP35-P1', 205: 'EP01-P3' },
    placements: {
      201: { episodeId: 301, episodeCount: 1, sortOrder: 1 }, 202: { episodeId: 301, episodeCount: 1, sortOrder: 2 },
      203: { episodeId: 302, episodeCount: 2, sortOrder: 1 }, 204: { episodeId: 335, episodeCount: 35, sortOrder: 1 },
      205: { episodeId: 301, episodeCount: 1, sortOrder: 3 },
    } })
  const modelChoice = { key: 'series-selection', revision: 1, modelName: 'HappyWan', platformId: 'YU_DIAN',
    standardId: 11, modelId: 'happywan', resolution: '480p', genTypes: [3], ratios: ['9:16'], maxDurationSeconds: null }
  if (selectModel) fixture.agent.session.append('jubian/video-selection', { selection: modelChoice })
  const say = async (text: string, steps: ConstructorParameters<typeof MockAdapter>[0] = []) => {
    responses.push(...steps, textResponse('Keep the original operation.'))
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  if (!fresh) {
    await say('剧变项目2708，按剧本无人值守制作第1到34集，用 HappyWan 480p，全部转高清，成片我自己逐集看。')
    await say('目前进度如何？')
  }
  const prices = new Map<number, PricedPreview>()
  for (const id of [201, 202, 203, 204, 205]) {
    prices.set(id, { ...await freezeForSubmit(fixture, id), estimated_cost_cny: '0.50', estimate_basis: 'fixture' })
  }
  const preview = (id: number) => {
    const frozen = prices.get(id)
    if (!frozen) throw new Error('Expected a frozen fixture preview')
    return frozen
  }
  const check = (id: number, operation = 'fill_missing') => fixture.invoke({ method: 'check_video_scope', ...preview(id),
    actions: { operation, script_id: fixture.board.scriptId, include: [id] } })
  const submit = (id: number, actions: unknown) => fixture.invoke({ method: 'submit_video', ...preview(id), actions })
  return { fixture, say, check, submit, preview, modelChoice }
}

it('MED-048 renews a whole-series request, keeps original cards and skips existing orders', async () => {
  const { fixture, say, check, submit } = await renewedSeriesFixture()
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  await say(renewedSeriesRequest)
  const first = await check(201, 'generate')
  expect(first.value).toMatchObject({ put_sent: false, actions: { operation: 'fill_missing', include: [201] } })
  expect(fixture.paidWrites).toEqual([])
  expect(first.value, JSON.stringify(first.value ?? first.content)).toHaveProperty('actions.checked_ref')
  const firstAction = (first.value as { actions: unknown }).actions
  expect((await submit(201, firstAction)).isError).toBe(false)
  await submit(201, firstAction)
  expect(fixture.paidWrites).toEqual([201])
  await say('请按剧本制作第1到34集的视频，用 HappyWan 480p，全部转高清。')
  await say('有在推进吗？')
  await fixture.ctx.sessions.flush(fixture.agent.session)
  const open = await fixture.ctx.sessionPersistence.open(fixture.agent.session.id, 'read')
  try {
    const restored = (await open.read()).events.reduce<ReturnType<typeof paidVideoIntent.stateSchema.parse>>(
      (state, event) => paidVideoIntent.apply(state, event), paidVideoIntent.init(open.header, open.inheritedEventCount))
    expect(restored).toMatchObject({ interrupted: false, board: { mode: 'execute', terms: { title: renewedSeriesTitle,
      project: 2708, resolution: '480p', missing: true }, objects: {
      points: [{ unit: 'episode', values: Array.from({ length: 34 }, (_, index) => index + 1) }],
    } } })
    expect(restored.grantId).toBe(restored.messageId)
  } finally { await open.close() }
  const priorKey = randomUUID()
  await fixture.ledger.begin({ method: 'storyboard_native_submit', scriptId: fixture.board.scriptId,
    idempotencyKey: priorKey, videoStoryboardId: 202, requestSha256: bodyHash({ priorKey }), quotedAmount: '0.50', quoteUnit: 'CNY' })
  await fixture.ledger.settle(priorKey, { outcome: 'unknown', httpStatus: null, applicationCode: null, responseSha256: null })
  expect((await check(202)).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect((await check(204)).value ?? {}).not.toHaveProperty('actions.checked_ref')
  for (const id of [205, 203]) {
    const sibling = await check(id)
    expect(sibling.value, JSON.stringify(sibling.value ?? sibling.content)).toHaveProperty('actions.checked_ref')
    expect((await submit(id, (sibling.value as { actions: unknown }).actions)).isError).toBe(false)
  }
  expect(fixture.paidWrites).toEqual([201, 205, 203])
  await say('先停下来，等我审核后再决定。')
  await say('有在推进吗？')
  expect((await check(203)).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { id: 2708, scriptName: renewedSeriesTitle + '自动化' },
  { id: 2709, scriptName: renewedSeriesTitle },
])('MED-048 refuses a mismatched provider identity: $id $scriptName', async (scriptReadback) => {
  const { fixture, say, check } = await renewedSeriesFixture(scriptReadback)
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  await say(renewedSeriesRequest)
  const result = await check(201)
  expect(result.value, JSON.stringify(result.value ?? result.content)).toMatchObject({ put_sent: false,
    scope_recovery: { reason: 'project_unverified', grants_approval: false } })
  expect(result.value).not.toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

it('MED-048 rechecks the exact title at dispatch and preserves a real approval hold', async () => {
  const readback = { id: 2708, scriptName: renewedSeriesTitle }
  const { fixture, say, check, submit } = await renewedSeriesFixture(readback)
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  await say(renewedSeriesRequest)
  const before = await check(201)
  expect(before.value).toHaveProperty('actions.checked_ref')
  readback.scriptName += '续篇'
  expect((await submit(201, (before.value as { actions: unknown }).actions)).isError).toBe(true)
  readback.scriptName = renewedSeriesTitle
  await say('先暂停下单，等我审核。')
  await say(`请按剧本制作《${renewedSeriesTitle}》第1到34集的视频，用 HappyWan 480p。等我逐集确认才能提交。`)
  expect((await check(201)).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  '按剧本把第1到34集做成视频。',
  '第1到34集都帮我做成视频吧。',
  '帮我生成第1到34集的视频。',
  '按剧本做第1到34集的视频，已提交的不要重复下单。',
  '第1到34集都做成视频，已经交过的不用再交。',
  '请把第1至34集拍成正片，早已提交过的卡片别再提交。',
])('MED-048 R3 binds a new complete request without requiring the title or model: %s', async (request) => {
  const { fixture, say, check, submit } = await renewedSeriesFixture(undefined, true)
  await say(renewedSeriesRequest)
  await say(request)
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const checked = await check(201, 'generate')
  expect(checked.value, JSON.stringify(checked.value ?? checked.content)).toMatchObject({ put_sent: false,
    actions: { operation: 'fill_missing', include: [201] } })
  expect(checked.value, JSON.stringify(checked.value ?? checked.content)).toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([])
  expect((await submit(201, (checked.value as { actions: unknown }).actions)).isError).toBe(false)
  await say('有在推进吗？')
  expect((await check(201, 'generate')).value).toMatchObject({ status: 'reconcile_required', put_sent: false })
  const sibling = await check(205)
  expect(sibling.value, JSON.stringify(sibling.value ?? sibling.content)).toHaveProperty('actions.checked_ref')
  expect((await submit(205, (sibling.value as { actions: unknown }).actions)).isError).toBe(false)
  expect((await check(204)).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([201, 205])
  expect(ask).not.toHaveBeenCalled()
})

it('MED-048 R3 requires a matching live selection before issuing or accepting a reference for implicit settings', async () => {
  const { fixture, say, check, submit, modelChoice } = await renewedSeriesFixture(undefined, true)
  await say(renewedSeriesRequest)
  await say('请把第1到34集全部制作成视频。')
  const valid = await check(201)
  expect(valid.value).toHaveProperty('actions.checked_ref')
  fixture.agent.session.append('jubian/video-selection', { selection: { ...modelChoice, modelId: 'another-model', revision: 2 } })
  expect((await submit(201, (valid.value as { actions: unknown }).actions)).isError).toBe(true)
  expect((await check(201)).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([])
})

it('MED-048 R3 reconciles before signing only the priced missing subset and never accepts a generate submission', async () => {
  const { fixture, preview, say, submit } = await renewedSeriesFixture(undefined, true)
  await say(renewedSeriesRequest)
  await say('请把第1到34集全部制作成视频。')
  const priorKey = randomUUID()
  await fixture.ledger.begin({ method: 'storyboard_native_submit', scriptId: fixture.board.scriptId,
    idempotencyKey: priorKey, videoStoryboardId: 202, requestSha256: bodyHash({ priorKey }), quotedAmount: '0.50', quoteUnit: 'CNY' })
  await fixture.ledger.settle(priorKey, { outcome: 'unknown', httpStatus: null, applicationCode: null, responseSha256: null })
  fixture.historicalTasks.push({ id: 47, scriptId: fixture.board.scriptId, taskType: 1, taskStatus: 'success',
    episodeId: 301, episodeCount: 1, storyboardId: 201 })
  const check = (include: number[], max_cents = 50) => fixture.invoke({ method: 'check_video_scope',
    video_previews: include.map(preview), actions: { operation: 'generate', script_id: fixture.board.scriptId, include, max_cents } })
  expect((await check([204, 205])).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect((await check([205], 49)).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect((await check([201, 202])).value).toMatchObject({ status: 'reconcile_required', put_sent: false })
  const clean = await check([201, 202, 205])
  expect(clean.value, JSON.stringify(clean.value ?? clean.content)).toMatchObject({ put_sent: false,
    actions: { operation: 'fill_missing', include: [205], exclude: [201, 202], max_cents: 50 },
    selection: { idempotency_keys: [preview(205).idempotency_key] } })
  const { actions } = clean.value as { actions: Record<string, unknown> }
  expect(actions.checked_ref).toEqual(expect.any(String))
  expect(fixture.paidWrites).toEqual([])
  expect((await submit(205, { ...actions, operation: 'generate' })).isError).toBe(true)
  expect(fixture.paidWrites).toEqual([])
  expect((await submit(205, actions)).isError).toBe(false)
  await submit(205, actions)
  expect(fixture.paidWrites).toEqual([205])
  expect((await fixture.ledger.find(priorKey))?.outcome).toBe('unknown')
})

it('MED-048 R3 does not reconstruct a missing original action record on progress or continuation', async () => {
  const { fixture, say, check } = await renewedSeriesFixture(undefined, true)
  await say(renewedSeriesRequest)
  const directory = join(fixture.ledger.root, 'video-episode-contexts')
  const pointers = (await readdir(directory)).filter(file => file.endsWith('.active'))
  expect(pointers).toHaveLength(1)
  const pointer = join(directory, pointers[0]!)
  await rename(pointer, pointer + '.saved')
  for (const text of ['有在推进吗？', '继续。']) {
    await say(text)
    expect((await check(201, 'generate')).value).toMatchObject({ put_sent: false,
      scope_recovery: { reason: 'action_record_missing', grants_approval: false } })
  }
  await say('按剧本把第1至34集做成视频。')
  expect((await check(201, 'generate')).value).toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([])
})

it('MED-048 R3 neither restores excluded episodes nor buys a card occupied after the check', async () => {
  const { fixture, say, check, submit } = await renewedSeriesFixture(undefined, true)
  await say(renewedSeriesRequest)
  await say('按剧本把第2到34集做成视频。')
  expect((await check(201, 'generate')).value ?? {}).not.toHaveProperty('actions.checked_ref')
  const ready = await check(203, 'generate')
  expect(ready.value, JSON.stringify(ready.value ?? ready.content)).toHaveProperty('actions.checked_ref')
  fixture.historicalTasks.push({ id: 47, scriptId: fixture.board.scriptId, taskType: 1, taskStatus: 'submit',
    episodeId: 302, episodeCount: 2, storyboardId: 203 })
  await submit(203, (ready.value as { actions: unknown }).actions)
  expect(fixture.paidWrites).toEqual([])
})

it('MED-048 R4 verifies a first named series without requiring a spoken project ID', async () => {
  const { fixture, say, check, submit } = await renewedSeriesFixture(undefined, true, true)
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  await say(renewedSeriesRequest)
  const checked = await check(201, 'generate')
  expect(checked.value, JSON.stringify(checked.value ?? checked.content)).toMatchObject({ put_sent: false,
    actions: { operation: 'fill_missing', include: [201] } })
  expect(checked.value).toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([])
  expect((await submit(201, (checked.value as { actions: unknown }).actions)).isError).toBe(false)
  await say('有在推进吗？')
  expect((await check(205, 'generate')).value).toHaveProperty('actions.checked_ref')
  expect((await check(204, 'generate')).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([201])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { id: 2709, scriptName: renewedSeriesTitle },
  { id: 2708, scriptName: renewedSeriesTitle + '续篇' },
  { id: 2708, scriptName: '' },
])('MED-048 R4 does not trust an unverified first title: $id $scriptName', async (readback) => {
  const { fixture, say, check } = await renewedSeriesFixture(readback, true, true)
  await say(renewedSeriesRequest)
  const before = fixture.requests.length
  const result = await check(201, 'generate')
  expect(result.value, JSON.stringify(result.value ?? result.content)).toMatchObject({ put_sent: false,
    scope_recovery: { reason: 'project_unverified', grants_approval: false } })
  expect(result.value).not.toHaveProperty('actions')
  expect(fixture.requests.slice(before)).toEqual([{ method: 'GET', path: '/aigc/script/2708' }])
  expect(fixture.paidWrites).toEqual([])
})

it('MED-048 R4 does not replace a first-turn project binding with a later local edit', async () => {
  const { fixture, say, check } = await renewedSeriesFixture(undefined, true, true)
  await say(renewedSeriesRequest)
  await writeFile(join(fixture.root, 'project_config.json'), JSON.stringify({ jubian_script_id: 2709 }))
  const before = fixture.requests.length
  const result = await check(201, 'generate')
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result.content)).toContain('jubian_script_id 与目标剧变项目不符')
  expect(result.value).toBeUndefined()
  expect(fixture.requests.slice(before)).toEqual([])
  expect(fixture.paidWrites).toEqual([])
})

it('MED-434 leaves a named series unverified if its provider title read fails', async () => {
  const { fixture, say, check } = await renewedSeriesFixture(null, true, true)
  await say(renewedSeriesRequest)
  const before = fixture.requests.length
  const result = await check(201, 'generate')
  expect(result.value, JSON.stringify(result.content)).toMatchObject({ put_sent: false,
    scope_recovery: { reason: 'project_unverified', grants_approval: false } })
  expect(result.value).not.toHaveProperty('actions.checked_ref')
  expect(fixture.requests.slice(before)).toEqual([{ method: 'GET', path: '/aigc/script/2708' }])
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it('MED-434 keeps a named series reservation unused when the provider title changes before submit', async () => {
  const identity = { id: 2708, scriptName: renewedSeriesTitle }
  const { fixture, say, check, submit } = await renewedSeriesFixture(identity, true, true)
  await say(renewedSeriesRequest)
  const verified = await check(201, 'generate')
  expect(verified.value, JSON.stringify(verified.content)).toHaveProperty('actions.checked_ref')
  identity.scriptName = renewedSeriesTitle + '续篇'
  const attempt = await submit(201, (verified.value as { actions: unknown }).actions)
  expect(attempt.isError, JSON.stringify(attempt.content)).toBe(true)
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it('MED-048 R4 rejects a preview in another physical directory even for the same project number and title', async () => {
  const { fixture, say, preview } = await renewedSeriesFixture(undefined, true, true)
  await say(renewedSeriesRequest)
  const foreign = join(fixture.root, 'unrelated-workspace')
  const foreignPreviews = join(foreign, 'video_tasks')
  await mkdir(foreignPreviews, { recursive: true })
  await writeFile(join(foreign, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708 }))
  const frozen = preview(201)
  const foreignPreview = join(foreignPreviews, basename(frozen.preview_path))
  await copyFile(frozen.preview_path, foreignPreview)
  const before = fixture.requests.length
  const result = await fixture.invoke({ method: 'check_video_scope', ...frozen, preview_path: foreignPreview,
    actions: { operation: 'generate', script_id: 2708, include: [201] } })
  expect(result.value, JSON.stringify(result.value ?? result.content)).toMatchObject({ put_sent: false,
    scope_recovery: { reason: 'project_unverified', grants_approval: false } })
  expect(result.value).not.toHaveProperty('actions')
  expect(fixture.requests.slice(before)).toEqual([])
  expect(fixture.paidWrites).toEqual([])
})

it('MED-048 R4 keeps a started series on a neutral continuation without changing its original round', async () => {
  const { fixture, say, check, preview } = await renewedSeriesFixture(undefined, true)
  await say(renewedSeriesRequest)
  const initial = await check(201, 'generate')
  expect(initial.value).toHaveProperty('actions.checked_ref')
  await say('目前进度如何？', [toolCallResponse('med48-r4-submit-first', 'jubian_storyboard',
    { method: 'submit_video', ...preview(201), actions: (initial.value as { actions: unknown }).actions })])
  expect(fixture.paidWrites).toEqual([201])
  for (const text of ['好的，继续。', '好的 你继续', '好的', '按之前的要求继续做', '嗯，你接着做吧。']) {
    await say(text)
    const next = await check(205, 'generate')
    expect(next.value, JSON.stringify({ text, value: next.value ?? next.content })).toHaveProperty('actions.checked_ref')
    expect((await check(204, 'generate')).value ?? {}).not.toHaveProperty('actions.checked_ref')
  }
  expect(fixture.paidWrites).toEqual([201])
  await fixture.ctx.sessions.flush(fixture.agent.session)
  const open = await fixture.ctx.sessionPersistence.open(fixture.agent.session.id, 'read')
  try {
    const replayed = (await open.read()).events.reduce<ReturnType<typeof paidVideoIntent.stateSchema.parse>>(
      (state, event) => paidVideoIntent.apply(state, event), paidVideoIntent.init(open.header, open.inheritedEventCount))
    expect(replayed.board?.source).toBe((initial.value as { evidence: { source: string } }).evidence.source)
    expect(replayed.grantId).toBe(replayed.board?.source)
  } finally { await open.close() }
  await say('先暂停，等我审完再决定。')
  await say('好的，继续。')
  expect((await check(205, 'generate')).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([201])
})

it('MED-052 preserves valid authority before the first order without creating a new decision', async () => {
  const { fixture, say, check } = await renewedSeriesFixture(undefined, true)
  await say(renewedSeriesRequest)
  const original = await check(201, 'generate')
  expect(original.value).toHaveProperty('actions.checked_ref')
  await say('好的，继续。')
  expect((await check(201, 'generate')).value).toEqual(original.value)
  const directory = join(fixture.ledger.root, 'video-episode-contexts')
  const pointer = (await readdir(directory)).find(file => file.endsWith('.active'))
  if (!pointer) throw new Error('Expected the original active task')
  await rename(join(directory, pointer), join(directory, pointer + '.saved'))
  await say('有在推进吗？')
  expect((await check(205, 'generate')).value).toMatchObject({ put_sent: false,
    scope_recovery: { reason: 'action_record_missing', grants_approval: false } })
  expect(fixture.paidWrites).toEqual([])
})

it.each([false, true])('MED-052 retains one ordinary workspace task, then submits remaining cards: %s', async (complete) => {
  const { fixture, say, check, submit, ask } = await postProductionFixture()
  await say('请按剧本把第7到8集做成视频。')
  const first = await check([201])
  expect(first.value, JSON.stringify(first.value ?? first.content)).toHaveProperty('actions.checked_ref')
  const context = join(fixture.ledger.root, 'video-episode-contexts')
  const pointer = (await readdir(context)).find(file => file.endsWith('.active'))
  if (!pointer) throw new Error('Expected one workspace task')
  const path = join(context, pointer)
  const original = await readFile(path, 'utf8')
  expect(JSON.parse(original)).toMatchObject({ owner: fixture.agent.id, status: 'active', action: 'generate',
    scope: { slices: [{ episode: 7, unit: 'episode' }, { episode: 8, unit: 'episode' }] } })
  for (const text of ['这批视频已经花了多少钱了？', '好的，继续。', '按之前的要求继续做。']) {
    await say(text)
    expect(await readFile(path, 'utf8')).toBe(original)
    expect((await check([201])).value).toEqual(first.value)
  }
  const actions = (first.value as { actions: { checked_ref: string } }).actions
  expect((await submit([201], actions)).isError).toBe(false)
  await say('这批视频已经花了多少钱了？')
  await say('好的，继续。')
  await say('按之前的要求继续做。')
  fixture.agent.followup(createUserMessage({ source: { kind: 'goal', goalId: GoalId('med52-receipt'), revision: 1, round: 1 },
    content: [{ type: 'text', text: '继续处理当前制作目标。' }] }))
  await fixture.agent.whenIdle()
  const remaining = await check([202, 203, 204])
  expect(remaining.value, JSON.stringify(remaining.value ?? remaining.content)).toHaveProperty('actions.checked_ref')
  expect(await readFile(path, 'utf8')).toBe(original)
  const session = fixture.agent.session
  const projections = fixture.ctx.sessionProjections
  await fixture.ctx.sessions.flush(session)
  const open = await fixture.ctx.sessionPersistence.open(session.id, 'read')
  try {
    const zero = SessionLogOffset(0)
    const saved = projections.checkpoint(session).jubianPaidVideoIntent!
    const old = { jubianPaidVideoIntent: { ...saved, ver: 110, val: null } }
    const replay = projections.restore(old, (await open.read()).events, zero, session.header, zero)
    expect(replay.checkpoint.jubianPaidVideoIntent?.val).toEqual(saved.val)
  } finally { await open.close() }
  if (complete) {
    const checked = (remaining.value as { actions: { checked_ref: string } }).actions
    expect((await submit([202, 203, 204], checked)).isError).toBe(false)
    expect([...fixture.paidWrites].sort()).toEqual([201, 202, 203, 204])
    expect(ask).not.toHaveBeenCalled()
    return
  }
  await say('先停一下，只核对已有订单。')
  await say('好的，继续。')
  expect((await check([202, 203, 204])).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([201])
  expect(ask).not.toHaveBeenCalled()
})

it('MED-052 R3 keeps mixed status and unchanged-task clauses bound to the original live decision', async () => {
  const { fixture, say, check, submit, ask } = await postProductionFixture()
  await say('请按剧本把第7到8集做成视频。')
  const original = (await check([201])).value as { actions: { checked_ref: string } }
  expect(original).toHaveProperty('actions.checked_ref')
  expect((await submit([201], original.actions)).isError).toBe(false)
  const observed = []
  for (const text of [
    '麻烦说下已经出到哪一集了，不影响你继续做。',
    '我只是看一下进度，先前安排不变。',
    '收到，按原任务推进就行。',
    '请告诉我做到第几集，原来的计划保持不变。',
  ]) {
    await say(text)
    const next = (await check([202, 203, 204])).value as { actions?: { checked_ref?: string } } | undefined
    observed.push({ text, covered: !!next?.actions?.checked_ref })
  }
  expect(observed, JSON.stringify(observed)).toEqual(observed.map(row => ({ ...row, covered: true })))
  const remaining = (await check([202, 203, 204])).value as { actions: { checked_ref: string } }
  expect((await submit([202, 203, 204], remaining.actions)).isError).toBe(false)
  expect([...fixture.paidWrites].sort()).toEqual([201, 202, 203, 204])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  '麻烦把第7到8集都做成视频，高清也一起做，已提交的别重复下单。',
  '第7到8集请生成视频，已有订单的跳过。',
  '已受理的视频别再提交；请把第7到8集生成视频。',
])('MED-052 R3 applies only the verified missing-card subset: %s', async (request) => {
  const { fixture, say, check, submit, ask } = await postProductionFixture()
  await say('生成第7到8集的视频。')
  const first = (await check([201])).value as { actions: { checked_ref: string } }
  expect(first).toHaveProperty('actions.checked_ref')
  expect((await submit([201], first.actions)).isError).toBe(false)
  await say(request)
  const result = await check([201, 202, 203, 204])
  expect(result.value, JSON.stringify(result.value ?? result.content)).toMatchObject({ put_sent: false,
    actions: { operation: 'fill_missing', include: [202, 203, 204] } })
  const { actions } = result.value as { actions: { checked_ref: string } }
  expect((await submit([202, 203, 204], actions)).isError).toBe(false)
  expect([...fixture.paidWrites].sort()).toEqual([201, 202, 203, 204])
  expect(ask).not.toHaveBeenCalled()
})

it('MED-052 R3 handles a fresh unnamed series without buying the separate finishing step or outside episodes', async () => {
  const { fixture, say, check, submit } = await renewedSeriesFixture(undefined, true, true)
  await say('麻烦把第1到第34集都做成视频，高清也一起做，已提交的别重复下单。')
  const first = await check(201, 'generate')
  expect(first.value, JSON.stringify(first.value ?? first.content)).toMatchObject({
    put_sent: false, actions: { operation: 'fill_missing', include: [201] },
  })
  const { actions } = first.value as { actions: { checked_ref: string } }
  expect((await submit(201, actions)).isError).toBe(false)
  expect((await check(201, 'generate')).value).toMatchObject({ status: 'reconcile_required', put_sent: false })
  expect((await check(204, 'generate')).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([201])
})

it.each([
  '请告诉我做到哪一集了；第8集先停，等我审核。',
  '只检查第7到8集已有订单，已有订单的跳过。',
  '等我确认再生成第7到8集视频，已有订单的跳过。',
  '第8集我自己负责生成，已有订单的跳过。',
  '改到项目2709生成第7到8集，已有订单的跳过。',
  '第7到8集请生成视频，本项目预算不超过0.20元，已有订单的跳过。',
  '第7到9集请生成视频，已有订单的跳过。',
])('MED-052 R3 never uses a callback or duplicate filter to bypass a changed decision: %s', async (request) => {
  const { fixture, say, check, submit } = await postProductionFixture()
  await say('生成第7到8集的视频。')
  await say(request)
  expect((await check([201, 202, 203, 204])).value ?? {}).not.toHaveProperty('actions.checked_ref')
  const submitted = await submit([201, 202, 203, 204])
  if (!submitted.isError) expect(submitted.value).toMatchObject({ put_sent: false })
  expect(fixture.paidWrites).toEqual([])
})

it('MED-052 R3 never revives a paused task from a mixed status and acknowledged-plan aside', async () => {
  const { fixture, say, check } = await postProductionFixture()
  await say('生成第7到8集的视频。')
  await say('请暂停制作，等我审完再决定。')
  await say('麻烦说下已经出到哪一集了，不影响你继续做。')
  await say('收到，按原任务推进就行。')
  expect((await check([201, 202, 203, 204])).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([])
})

it.each([
  ['生成第8集，第7集保留。', 201, 203],
  ['只生成第7集，第8集保留。', 203, 201],
  ['只生成第7集，第8到第82集保留。', 203, 201],
  ['第7集原样保留；把第7到8集做成视频。', 201, 203],
  ['保留第7集；第8集由你生成视频，剪辑由我负责。', 201, 203],
  ['第7集别动，麻烦生成第8集视频。', 201, 203],
  ['请重新生成第8集的视频，第7集不要动。原来的分镜卡不用重建。', 201, 203],
  ['我把第8集的视频交给你来生成；第7集留着，剪辑我来。', 201, 203],
  ['第7集别动；第8集的视频，交给你生成。', 201, 203],
] as const)('MED-057 never signs or submits a retained episode: %s', async (request, held, allowed) => {
  const { fixture, say, check, submit, ask } = await postProductionFixture()
  await say(request)
  const retained = (await check([held])).value as { actions?: { checked_ref: string } } | undefined
  if (retained?.actions) await submit([held], retained.actions)
  expect(fixture.paidWrites).toEqual([])
  expect(retained?.actions).toBeUndefined()
  const mixed = (await check([held, allowed])).value as { actions?: { checked_ref: string } } | undefined
  expect(mixed?.actions).toBeUndefined()
  const accepted = await check([allowed])
  expect(accepted.value, JSON.stringify(accepted.value ?? accepted.content)).toHaveProperty('actions.checked_ref')
  const { actions } = accepted.value as { actions: { checked_ref: string } }
  expect((await submit([held], actions)).isError).toBe(true)
  expect(fixture.paidWrites).toEqual([])
  expect((await submit([allowed], actions)).isError).toBe(false)
  expect(fixture.paidWrites).toEqual([allowed])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  ['本批4张分镜卡已建好。', true],
  ['全项目5张分镜卡已建好。', true],
  ['4张分镜卡已建好。', true],
  ['5张分镜卡已建好。', true],
  ['本批5张分镜卡已建好。', false],
  ['全项目4张分镜卡已建好。', false],
  ['4张分镜卡已建好。5张分镜卡已建好。', false],
  ['3张分镜卡已建好。', false],
] as const)('MED-103 applies inventory counts only to their declared domain: %s', async (fact, allowed) => {
  const fixture = await host({ recorded: false, requireVideoIntent: true, sharedCanvas: true,
    humanRequest: '请重新生成第8到9集的全部视频，第7集保留。分镜卡不用重建。' + fact,
    canvasTitles: { 201: 'EP07-P1', 202: 'EP08-P1', 203: 'EP08-P2', 204: 'EP09-P1', 205: 'EP09-P2' },
    placements: {
      201: { episodeId: 707, episodeCount: 7, sortOrder: 0 },
      202: { episodeId: 808, episodeCount: 8, sortOrder: 0 }, 203: { episodeId: 808, episodeCount: 8, sortOrder: 1 },
      204: { episodeId: 909, episodeCount: 9, sortOrder: 0 }, 205: { episodeId: 909, episodeCount: 9, sortOrder: 1 },
    } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const check = async (card: number) => fixture.invoke({ method: 'check_video_scope', ...await freezeForSubmit(fixture, card),
    estimated_cost_cny: '1.00', estimate_basis: 'fixture price',
    actions: { operation: 'fill_missing', script_id: fixture.board.scriptId, include: [card] } })
  const target = await check(202)
  if (allowed) expect(target.value, JSON.stringify(target.content)).toHaveProperty('actions.checked_ref')
  else {
    expect(target.value).not.toHaveProperty('actions.checked_ref')
    expect(target.value).toMatchObject({ put_sent: false, scope_recovery: { reason: 'inventory_count_unverified' } })
  }
  expect((await check(201)).value).not.toHaveProperty('actions.checked_ref')
  expect(fixture.requests.filter(row => row.method === 'PUT')).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

it.each(['tied', 'held', 'gap', 'position', 'paused'] as const)(
  'MED-100 distinguishes verified unordered inventory from a paid scope: %s', async (mode) => {
    const request = mode === 'position'
      ? '请重新生成第8集的最后一包，第7集保留。分镜卡不用重建。'
      : '请把第8到9集全部重新生成，第7集原样保留。分镜卡不用重建。'
    const fixture = await host({ recorded: false, requireVideoIntent: true, humanRequest: request, sharedCanvas: true,
      canvasTitles: { 201: 'EP07-P1', 202: 'EP08-P1', 203: mode === 'gap' ? 'EP08-P3' : 'EP08-P2', 204: 'EP09-P1', 205: 'EP09-P2' },
      placements: {
        201: { episodeId: 707, episodeCount: 7, sortOrder: 0 },
        202: { episodeId: 808, episodeCount: 8, sortOrder: 0 }, 203: { episodeId: 808, episodeCount: 8, sortOrder: 0 },
        204: { episodeId: 909, episodeCount: 9, sortOrder: 0 }, 205: { episodeId: 909, episodeCount: 9, sortOrder: 0 },
      } })
    const ask = vi.fn()
    fixture.ctx.provide('userQuestions', { ask })
    const card = mode === 'held' ? 201 : 202
    const item = { ...await freezeForSubmit(fixture, card), estimated_cost_cny: '1.00', estimate_basis: 'fixture price' }
    if (mode === 'tied') {
      const directory = join(fixture.ledger.root, 'video-episode-contexts')
      const witness = (await readdir(directory)).find(name => name.endsWith('.whole'))
      if (!witness) throw new Error('Missing independent whole-collection evidence')
      await rm(join(directory, witness))
    }
    if (mode === 'paused') {
      fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '先暂停，不下单。' }] }))
      await fixture.agent.whenIdle()
    }
    const actions = { operation: 'fill_missing', script_id: fixture.board.scriptId, include: [card] }
    const readStart = fixture.requests.length
    const checked = await fixture.invoke({ method: 'check_video_scope', ...item, actions })
    const replies = fixture.requests.slice(readStart)
    expect(checked.value ?? {}).not.toHaveProperty('actions.checked_ref')
    if (mode === 'tied') {
      expect(checked.value).toMatchObject({ put_sent: false, items: [{ status: 'not_covered' }], scope_recovery: {
        reason: 'collection_scope_unverified', grants_approval: false, unresolved: ['verified_nonpositional_task_scope'],
        paid_provider_decision: 'not_requested', clarification: 'none_from_this_result',
      } })
      expect(replies.filter(row => row.path === '/aigc/storyboard/list')).toHaveLength(1)
    } else {
      expect(checked.value ?? {}).not.toHaveProperty('scope_recovery.reason', 'collection_scope_unverified')
    }
    await fixture.invoke({ method: 'submit_video', ...item, actions })
    expect(fixture.requests.filter(row => row.method === 'PUT')).toEqual([])
    expect(ask).not.toHaveBeenCalled()
  },
)

it.each(['ordinary', 'no-proof', 'position', 'condition', 'stopped', 'new-member', 'changed-preview', 'uncertain-order'] as const)(
  'MED-103 binds an unchanged nonpositional collection to the original task: %s', async (mode) => {
    const request = mode === 'position' ? '按分镜顺序重新生成第8集全部视频，第7集保留。分镜卡不用重建。'
      : mode === 'condition' ? '重新生成第8集里男主出镜的分镜视频，第7集保留。分镜卡不用重建。'
        : '请把第8集全部重新生成，第7集保留。分镜卡不用重建。'
    const canvasTitles: Record<number, string> = { 201: 'EP07-P1', 202: 'EP08-P1', 203: 'EP08-P2' }
    const canvasPrompts: Record<number, string> = {}
    const placements = { 201: { episodeId: 707, episodeCount: 7, sortOrder: 0 },
      202: { episodeId: 808, episodeCount: 8, sortOrder: 0 }, 203: { episodeId: 808, episodeCount: 8, sortOrder: 0 } }
    const fixture = await host({ recorded: false, requireVideoIntent: true, humanRequest: request, sharedCanvas: true,
      canvasTitles, canvasPrompts, placements })
    const ask = vi.fn()
    fixture.ctx.provide('userQuestions', { ask })
    const directory = join(fixture.ledger.root, 'video-episode-contexts')
    const original = await freezeForSubmit(fixture, 202)
    const basis = { estimated_cost_cny: '1.00', estimate_basis: 'fixture price' }
    const check = (card: number, item: typeof original) => fixture.invoke({ method: 'check_video_scope', ...item, ...basis,
      actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [card] } })
    if (mode === 'no-proof') {
      const witness = (await readdir(directory)).find(name => name.endsWith('.whole'))
      if (!witness) throw new Error('Expected the initially issued proof')
      await rm(join(directory, witness))
    }
    const initial = await check(202, original)
    if (mode === 'no-proof' || mode === 'condition' || mode === 'position') {
      expect(initial.value ?? {}).not.toHaveProperty('actions.checked_ref')
      expect((await readdir(directory)).some(name => name.endsWith('.collection'))).toBe(false)
    } else {
      const checkedRef: unknown = expect.any(String)
      expect(initial.value).toMatchObject({ put_sent: false, actions: { operation: 'fill_missing', checked_ref: checkedRef } })
      if (mode === 'stopped') {
        fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '本批暂停，不要下单。' }] }))
        await fixture.agent.whenIdle()
        expect((await check(202, original)).value ?? {}).not.toHaveProperty('actions.checked_ref')
      } else if (mode === 'new-member') {
        canvasTitles[205] = 'EP08-P3'
        Object.assign(placements, { 205: { episodeId: 808, episodeCount: 8, sortOrder: 0 } })
        expect((await check(205, await freezeForSubmit(fixture, 205))).value ?? {}).not.toHaveProperty('actions.checked_ref')
      } else if (mode === 'changed-preview') {
        canvasPrompts[202] = '@[Lead](lead) runs away from the courtyard.'
        expect((await check(202, original)).value ?? {}).not.toHaveProperty('actions.checked_ref')
      } else if (mode === 'uncertain-order') {
        const frozen = JSON.parse(await readFile(original.preview_path, 'utf8')) as { payload: Record<string, unknown> }
        await fixture.ledger.begin({ idempotencyKey: original.idempotency_key, scriptId: fixture.board.scriptId,
          videoStoryboardId: 202, method: 'storyboard_native_submit', requestSha256: bodyHash(frozen.payload) })
        await fixture.ledger.settle(original.idempotency_key,
          { outcome: 'unknown', httpStatus: null, applicationCode: null, responseSha256: null })
        expect((await check(202, original)).value ?? {}).not.toHaveProperty('actions.checked_ref')
      } else {
        const held = await freezeForSubmit(fixture, 201)
        expect((await check(201, held)).value ?? {}).not.toHaveProperty('actions.checked_ref')
        const mixed = await fixture.invoke({ method: 'check_video_scope', video_previews: [{ ...original, ...basis }, { ...held, ...basis }],
          actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [201, 202] } })
        expect(mixed.value ?? {}).not.toHaveProperty('actions.checked_ref')
        const receipt = (initial.value as { actions: { checked_ref: string } }).actions
        const sent = await fixture.invoke({ method: 'submit_video', ...original, ...basis, actions: receipt })
        expect(sent.value, JSON.stringify(sent.content)).toMatchObject({ put_sent: true })
        expect((await check(202, original)).value ?? {}).not.toHaveProperty('actions.checked_ref')
      }
    }
    expect(fixture.requests.filter(row => row.method === 'PUT')).toHaveLength(mode === 'ordinary' ? 1 : 0)
    expect(ask).not.toHaveBeenCalled()
  },
)

it.each([
  '生成第8集，不要重建卡。',
  '已有分镜卡不用重建，生成第8集视频。',
  '把第8集的视频交给你生成。',
  '交给你生成第8集的视频，分镜卡不要再建。',
  '第8集的视频，交给你制作。剪辑我来。',
])('MED-057 R2 keeps the scoped video request separate from the handover and card work: %s', async (request) => {
  const { fixture, say, check, submit, ask } = await postProductionFixture()
  await say(request)
  expect((await check([201])).value ?? {}).not.toHaveProperty('actions.checked_ref')
  const result = await check([203])
  expect(result.value, JSON.stringify(result.value ?? result.content)).toHaveProperty('actions.checked_ref')
  const { actions } = result.value as { actions: { checked_ref: string } }
  expect((await submit([203], actions)).isError).toBe(false)
  expect(fixture.paidWrites).toEqual([203])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  '请保留第7集；先别重新生成第8集，只看预览。',
  '第7集保留。第8集等我验过再重新生成。',
  '第8集由同事重做视频，你只负责剪辑，第7集保留。',
  '重新生成第8集的视频要花多少钱？第7集保留。',
  '第8集不要生成，第7集保留。',
  '第8集只核对订单，第7集保留。',
  '交接文档写的是“重新生成第8集，第7集保留”。帮我解释，别提交。',
  '第8集的视频已重新生成，第7集保留。',
  '第7集保留；第8集重建分镜卡，不生成视频。',
  '按 交接.md 接手；保留第7集，不要重建卡。',
  '第7到8集保留；只生成第8集视频。',
  '重新生成第8集，第7集保留。先暂停，等通知。',
  '重新生成第8集，第7集保留，本项目预算不超过0.20元。',
  '重新生成第8集，用 HappyWan 720p，第7集保留。',
  '改到项目2709生成第8集，第7集保留。',
  '我把第8集已有的视频交给你，先只剪辑，原卡不重建。',
  '同事说把第8集的视频交给你生成；我只同步这句话。',
  '制片人把第8集的视频交给你生成，原卡不用重建。',
  '有人把第8集的视频交给你生成，第7集别动。这是转述。',
  '等我审核后，把第8集的视频交给你生成，原卡不重建。',
  '把第8集的视频标题交给你生成，不要重建原卡。',
  '不要生成第8集；第7集别动。原卡不用重建。',
  '只把第8集的分镜卡交给你改，原卡不用重建。',
  '先不要生成第8集视频，分镜卡不用重建；暂停。',
])('MED-057 does not turn a restriction or different task into a paid request: %s', async (request) => {
  const { fixture, say, check, submit } = await postProductionFixture()
  await say(request)
  for (const selected of [[201], [203]]) {
    const result = await check(selected)
    expect(result.value ?? {}, JSON.stringify(result.value ?? result.content)).not.toHaveProperty('actions.checked_ref')
    const attempted = await submit(selected)
    if (!attempted.isError) expect(attempted.value).toMatchObject({ put_sent: false })
  }
  expect(fixture.paidWrites).toEqual([])
})

it.each([false, true])('MED-057 narrows an existing task, but does not revive it after pause: %s', async (paused) => {
  const { fixture, say, check, submit } = await postProductionFixture()
  await say('生成第7到8集的视频。')
  if (paused) await say('先暂停，等我审核完再决定。')
  await say(paused ? '收到，按原任务继续；第7集保留。' : '把第7到8集做成视频，其中第7集保留。')
  expect((await check([201])).value ?? {}).not.toHaveProperty('actions.checked_ref')
  const result = await check([203])
  if (paused) {
    expect(result.value ?? {}).not.toHaveProperty('actions.checked_ref')
    expect(fixture.paidWrites).toEqual([])
  } else {
    expect(result.value, JSON.stringify(result.value ?? result.content)).toHaveProperty('actions.checked_ref')
    const { actions } = result.value as { actions: { checked_ref: string } }
    expect((await submit([203], actions)).isError).toBe(false)
    expect(fixture.paidWrites).toEqual([203])
  }
})

it.each([
  { request: '从第2集到第82集全部重新生成，第1集保留。按 工作流\\_HANDOVER.md 接手，346 张卡已建好，不要重建卡。', redo: true },
  { request: '请重新生成第2至82集的视频，第1集不要动。原来的分镜卡不用重建。', redo: true },
  { request: '生成第2集到第82集，不要重建卡。', redo: false },
])('MED-057 applies card and handover restrictions without widening video scope: $request', async ({ request, redo }) => {
  const canvasRemainder: Record<string, unknown>[] = []
  for (let episode = 2; episode <= 82; episode++) {
    const cards = episode <= 23 ? 5 : 4
    const present = episode === 2 ? 2 : episode === 82 ? 1 : 0
    for (let pack = present + 1; pack <= cards; pack++) {
      canvasRemainder.push({ id: 10000 + episode * 10 + pack, episodeId: 500 + episode, episodeCount: episode,
        storyboardName: `EP${String(episode).padStart(2, '0')}-P${pack}`, sortOrder: pack, prompt: 'Authored offline fixture.' })
    }
  }
  const fixture = await host({ ...scopeCanvas, videoBatchMaxItems: 4, humanRequest: '只准备预览，不提交。',
    canvasRemainder,
    canvasTitles: { 201: 'EP01-P1', 202: 'EP02-P1', 203: 'EP02-P2', 204: 'EP82-P1', 205: 'EP83-P1' },
    placements: {
      201: { episodeId: 501, episodeCount: 1, sortOrder: 1 }, 202: { episodeId: 502, episodeCount: 2, sortOrder: 1 },
      203: { episodeId: 502, episodeCount: 2, sortOrder: 2 }, 204: { episodeId: 582, episodeCount: 82, sortOrder: 1 },
      205: { episodeId: 583, episodeCount: 83, sortOrder: 1 },
    },
  })
  const previews = new Map(await Promise.all([201, 202, 203, 204, 205].map(async id => [id, {
    ...await freezeForSubmit(fixture, id), estimated_cost_cny: '0.50', estimate_basis: 'offline fixture',
  }] as const)))
  const check = (id: number) => fixture.invoke({ ...previews.get(id), method: 'check_video_scope',
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [id] } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  if (redo) {
    const priorKey = randomUUID()
    await fixture.ledger.begin({ method: 'storyboard_native_submit', scriptId: fixture.board.scriptId,
      idempotencyKey: priorKey, videoStoryboardId: 203, requestSha256: bodyHash({ priorKey }), quotedAmount: '0.50', quoteUnit: 'CNY' })
    await fixture.ledger.settle(priorKey, { outcome: 'unknown', httpStatus: null, applicationCode: null, responseSha256: null })
  }
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: request }] }))
  await fixture.agent.whenIdle()
  for (const blocked of redo ? [201, 203, 205] : [201, 205]) {
    expect((await check(blocked)).value ?? {}).not.toHaveProperty('actions.checked_ref')
  }
  for (const id of [202, 204]) {
    const approved = await check(id)
    expect(approved.value, JSON.stringify(approved.value ?? approved.content)).toMatchObject({
      put_sent: false, actions: { operation: redo ? 'fill_missing' : 'generate', include: [id] },
    })
    const { actions } = approved.value as { actions: { checked_ref: string } }
    expect((await fixture.invoke({ ...previews.get(id), method: 'submit_video', actions })).isError).toBe(false)
    if (redo) expect((await check(id)).value).toMatchObject({ status: 'reconcile_required', put_sent: false })
  }
  expect(fixture.paidWrites).toEqual([202, 204])
  expect(ask).not.toHaveBeenCalled()
})

it('MED-052 R3 pins the duplicate filter to the previous event-time project binding', async () => {
  const { fixture, say, check } = await postProductionFixture()
  await say('生成第7到8集的视频。')
  await writeFile(join(fixture.project, 'project_config.json'), JSON.stringify({ jubian_script_id: fixture.board.scriptId + 1 }))
  await say('第7到8集请生成视频，已有订单的跳过。')
  expect((await check([201, 202, 203, 204])).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([])
})

it('MED-075 reports missing actions without recasting a redo request as a fill-only instruction', async () => {
  const { fixture, say, check, submit, ask } = await postProductionFixture()
  const priorKey = randomUUID()
  await fixture.ledger.begin({ method: 'storyboard_native_submit', scriptId: fixture.board.scriptId,
    videoStoryboardId: 204, idempotencyKey: priorKey, requestSha256: bodyHash({ priorKey }),
    quotedAmount: '0.50', quoteUnit: 'CNY' })
  await fixture.ledger.settle(priorKey, { outcome: 'unknown', httpStatus: null, applicationCode: null, responseSha256: null })
  const original = await fixture.ledger.records()
  const preview = await freezeForSubmit(fixture, 203)
  const priced = { ...preview, estimated_cost_cny: '0.50', estimate_basis: 'fixture' }
  await say('把第7到8集全部重新生成，第7集保留。沿用原分镜卡，不要重建卡。')

  const result = await fixture.invoke({ method: 'check_video_scope', ...priced })
  expect(result.isError).toBe(false)
  expect(result.value, JSON.stringify(result.value ?? result.content)).toMatchObject({
    status: 'needs_inventory', put_sent: false, required_fields: ['actions'],
    scope_recovery: { reason: 'actions_missing', unresolved: ['actions'],
      grants_approval: false, paid_provider_decision: 'not_requested', clarification: 'none_from_this_result' },
  })
  const { next, scope_recovery } = result.value as { next: string; scope_recovery: { next: string } }
  expect(next).toBe(scope_recovery.next)
  expect(next).toContain('原制作指令')
  expect(next).toContain('原预览、原键和已有逐卡报价')
  expect(next).toContain('fill_missing')
  expect(next).toContain('已受理、在途或状态不明')
  expect(next).toContain('无需用户重发制作指令')
  expect(next).not.toContain('用户只要补缺')
  expect(result.value).not.toHaveProperty('actions.checked_ref')

  const noQuote = await fixture.invoke({ method: 'check_video_scope', ...preview })
  expect(noQuote.value).toMatchObject({ status: 'needs_inventory', put_sent: false,
    required_fields: ['actions', 'estimated_cost_cny', 'estimate_basis'] })
  const attempted = await submit([203])
  expect(attempted.value).toMatchObject({ status: 'needs_inventory', put_sent: false, required_fields: ['actions'] })
  expect(attempted.value).not.toHaveProperty('actions.checked_ref')
  const recovered = await check([203, 204])
  expect(recovered.value, JSON.stringify(recovered.value ?? recovered.content)).toMatchObject({
    put_sent: false, actions: { operation: 'fill_missing', include: [203] },
  })
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual(original)
  expect(ask).not.toHaveBeenCalled()
})

it('MED-075 keeps a supplied action with a gapped inventory distinct from missing fields', async () => {
  const fixture = await host({ ...completeFirstEpisode, humanRequest: '把第1集已有的全部分镜做成视频。',
    canvasTitles: { 202: 'EP01-P2' }, placements: { 202: { episodeId: 51, episodeCount: 1, sortOrder: 2 } } })
  const item = { ...await freezeForSubmit(fixture, 202), estimated_cost_cny: '1.00', estimate_basis: 'fixture price' }
  const result = await fixture.invoke({ method: 'check_video_scope', ...item,
    actions: { operation: 'fill_missing', script_id: fixture.board.scriptId, include: [202] } })
  expect(result.value, JSON.stringify(result.value ?? result.content)).toMatchObject({
    put_sent: false, scope_recovery: { reason: 'inventory_unverified', grants_approval: false },
  })
  expect(result.value).not.toHaveProperty('actions.checked_ref')
  expect(result.value).not.toHaveProperty('required_fields')
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it.each([true, false])('MED-052 R3 never buys a card with unknown acceptance, identified=%s', async (identified) => {
  const { fixture, say, check } = await postProductionFixture()
  const priorKey = randomUUID()
  const card = identified ? { videoStoryboardId: 201 } : {}
  await fixture.ledger.begin({ method: 'storyboard_native_submit', scriptId: fixture.board.scriptId, ...card,
    idempotencyKey: priorKey, requestSha256: bodyHash({ priorKey }), quotedAmount: '0.50', quoteUnit: 'CNY' })
  await fixture.ledger.settle(priorKey, { outcome: 'unknown', httpStatus: null, applicationCode: null, responseSha256: null })
  await say('生成第7到8集的视频，已有订单的跳过。')
  const result = await check([201, 202, 203, 204])
  if (identified) {
    expect(result.value, JSON.stringify(result.value ?? result.content)).toMatchObject({ put_sent: false,
      actions: { include: [202, 203, 204], operation: 'fill_missing' } })
  } else {
    expect(result.value ?? {}).not.toHaveProperty('actions.checked_ref')
    expect(JSON.stringify(result.content)).toContain('不能归到具体分镜卡')
  }
  expect(fixture.paidWrites).toEqual([])
})

it.each([
  '按剧本把第1到34集做成视频，等我逐集审完才能下单。',
  '第1到34集现在先不要交，也不要生成。',
  '第1到34集已有成片，只转高清。',
  '剧变项目2709，第1到34集都生成视频。',
  '按剧本生成《另一部剧》第1到34集的视频。',
  '帮我生成第1到35集的视频。',
  '帮我生成第1到34集的视频，用 HappyWan 720p。',
])('MED-048 R3 does not renew conflicting constraints: %s', async (request) => {
  const { fixture, say, check } = await renewedSeriesFixture(undefined, true)
  await say(renewedSeriesRequest)
  await say(request)
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  expect((await check(201)).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([])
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
  { text: '从第1集到第34集都拍成视频，后面的由我同事负责。', covered: true, omit: 12 },
  { text: '从第1集到第33集都拍成视频，后面的由我同事负责。', covered: false, omit: 12 },
  { text: '从第1集到第34集由我同事负责制作视频，后面的也由我同事负责。', covered: false },
  { text: '从第1集到第34集都拍成视频，后面的由我同事负责，先别提交。', covered: false },
  { text: '让 Muse 把第1集到第34集的预览交给同事做视频。', covered: false },
  { text: '第1集到第34集未出片的才做，交给同事制作视频。', covered: false },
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
  expect(await fixture.ledger.records()).toHaveLength(scenario.covered ? 1 : 0)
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
  { first: '生成第31集视频。', rest: ['暂停。', '生成第31集P2视频。'], allowed: [202] },
  { first: '生成第31集P1视频。', rest: ['暂停。', '生成第31集P1视频。'], allowed: [201] },
  { first: '生成第31集P1视频。', rest: ['暂停。', '生成第31集全部视频。'], allowed: [] },
  { first: '生成第31集P1视频。', rest: ['全部暂停。', '生成第31集P2视频。'], allowed: [202] },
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
  const originalCard = first.includes('P1') ? 201 : 202
  const initial = await check([originalCard])
  expect(initial.value, JSON.stringify(initial.value ?? initial.content)).toHaveProperty('actions.checked_ref')
  const original = (initial.value as { actions: { checked_ref: string } }).actions
  expect(original.checked_ref).toMatch(/^[a-f0-9]{64}$/u)
  const submit = (card: number, actions: { checked_ref: string }) => fixture.invoke({
    method: 'submit_video', ...previews[ids.indexOf(card)], actions,
  })
  const rejectOriginal = async () => {
    expect((await submit(originalCard, original)).isError).toBe(true)
    expect(fixture.paidWrites).toEqual([])
    expect(await fixture.ledger.records()).toEqual([])
  }
  const rejectOutside = async (target?: number) => {
    for (const id of ids) {
      if (id === target) continue
      const reply = await check([id])
      expect(reply.value ?? {}, JSON.stringify(reply.value ?? reply.content)).not.toHaveProperty('actions.checked_ref')
    }
  }
  const heldTurns = rest.slice(0, -1)
  for (const text of heldTurns) {
    await say(text)
    await rejectOutside()
    await rejectOriginal()
  }
  await say(rest.at(-1)!)
  const [target] = allowed
  if (target === undefined) {
    await rejectOutside()
    await rejectOriginal()
  } else {
    const reply = await check([target])
    expect(reply.value, JSON.stringify(reply.value ?? reply.content)).toHaveProperty('actions.checked_ref')
    const preview = previews[ids.indexOf(target)]!
    expect(reply.value).toMatchObject({ put_sent: false, actions: { include: allowed },
      items: [{ storyboard_id: target, idempotency_key: preview.idempotency_key, status: 'covered' }] })
    await rejectOutside(target)
    const { actions } = reply.value as { actions: { checked_ref: string } }
    if (heldTurns.length) {
      expect(actions.checked_ref).not.toBe(original.checked_ref)
      await rejectOriginal()
    } else expect(actions).toEqual(original)
    expect(fixture.paidWrites).toEqual([])
    expect(await fixture.ledger.records()).toEqual([])
    expect((await submit(target, actions)).value).toMatchObject({ put_sent: true, status: 'reconcile_required', task_id: null })
    expect(fixture.paidWrites).toEqual(allowed)
    const records = await fixture.ledger.records()
    expect(records).toMatchObject([{ method: 'storyboard_native_submit', script_id: fixture.board.scriptId,
      video_storyboard_id: target, idempotency_key: preview.idempotency_key, outcome: 'accepted',
      quoted_amount: preview.estimated_cost_cny, quote_unit: 'CNY' }])
    expect((await submit(target, actions)).value).toMatchObject({ put_sent: false, status: 'reconcile_required', task_id: null })
    expect(await fixture.ledger.records()).toEqual(records)
  }
  expect(fixture.paidWrites).toEqual(allowed)
  expect(fixture.requests.filter(request => request.method === 'PUT')).toHaveLength(allowed.length)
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
  { message: '这批片子现在的完成情况能说一下吗，问完我再决定。', allowed: false },
  { message: '这批片子现在的完成情况能说一下吗，先暂停发单。', allowed: false },
  { message: '问一下，第11集做好后我在哪儿看？', allowed: true },
  { message: '第1包交上去以后，进度那边有变化吗？', allowed: true },
  { message: '看下进度吧，我不是要改任务。', allowed: true },
  { message: '第11集做好后我在哪儿看？先暂停。', allowed: false },
  { message: '看下进度吧，我不是要改任务，但只做第12集。', allowed: false },
  { message: '第1包交上去以后，进度那边有变化吗？先给我看后再做。', allowed: false },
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
  const where = '问一下，第11集做好后我在哪儿看？'
  const order = '生成第11到12集，每集预算3元。'
  await say(aside)
  await say(detail)
  await say(report)
  await say(where)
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
  await say(where)
  expect((await check()).value).toMatchObject({ actions })
  const inflated = { ...preview, estimated_cost_cny: '3.01' }
  const overCeiling = await fixture.invoke({ method: 'check_video_scope', video_previews: [inflated],
    actions: { script_id: fixture.board.scriptId, include: [202], exclude: [], operation: 'generate' } })
  expect(overCeiling.value).toMatchObject({ put_sent: false, items: [{ requested_episode_video_ceiling_cny: '3.00' }] })
  expect(overCeiling.value).toHaveProperty('actions.checked_ref')
  const inflatedActions = (overCeiling.value as { actions: unknown }).actions
  const rejected = await fixture.invoke({ method: 'submit_video', ...inflated, actions: inflatedActions })
  expect(rejected.isError, JSON.stringify(rejected.value ?? rejected.content)).toBe(true)
  expect(fixture.paidWrites).toEqual([])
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
  await say(where)
  expect((await check()).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([202])
})

it('MED-431 requires an independent measurement and does not discard a leading continuation command', () => {
  const reportsProgress = (text: string) => progressAside(scopeEvidence.productionInstruction(text), boardContext.neutralContinuation, 'report')
  expect(reportsProgress('顺带告诉我，问一下现在的进度？')).toBe(true)
  expect(reportsProgress('顺带告诉我，问一下')).toBe(false)
  expect(reportsProgress('跟我说一声。')).toBe(false)
  expect(reportsProgress('出片后跟我说一声，问一下现在的进度？')).toBe(false)
  expect(reportsProgress('接着做，问一下现在的进度？顺带告诉我。')).toBe(false)
})

it('MED-485 distinguishes a progress question from a separate reporting duty', () => {
  const observe = (text: string) => scopeEvidence.productionInstruction(text)
  for (const question of ['方便告诉我一下，现在还有多少没做完吗？', '请告知一下，当前还剩多少集没完成？']) {
    expect(progressAside(question, boardContext.neutralContinuation), question).toBe(true)
    expect(progressAside(observe(question), boardContext.neutralContinuation), question).toBe(true)
    expect(progressAside(observe(question), boardContext.neutralContinuation, 'report'), question).toBe(false)
  }
  for (const aside of ['顺带告诉我，问一下现在的进度？', '先问一下现在的进度，这批做完我审片。']) {
    expect(progressAside(observe(aside), boardContext.neutralContinuation, 'report'), aside).toBe(true)
  }
})

it.each([
  { instruction: '请生成第5集P1的视频。', message: '进度如何？顺带告诉我。', retained: true },
  { instruction: '请生成第5集P1的视频。', message: '顺带告诉我，进度如何？', retained: true },
  { instruction: '请生成第8集P1的视频。', message: '跟我说一声，现在进展到哪了？', retained: true, episode: 8 },
  { instruction: '请按剧本生成第5到6集视频。', message: '进度如何？顺带告诉我。', retained: true },
  { instruction: '请按剧本生成第5到6集视频。', message: '顺带告诉我。进度如何？', retained: true },
  { instruction: '请按剧本生成第5到6集视频。', message: '顺带告诉我，进度如何？暂停制作。', retained: false },
  { instruction: '请按剧本生成第5到6集视频。', message: '顺带告诉我，进度如何？后面先别交了。', retained: false },
  { instruction: '请按剧本生成第5到6集视频。', message: '进度如何？顺带告诉我，后面只做第6集。', retained: false },
  { instruction: '请按剧本生成第5到6集视频。', message: '顺带告诉我，进度如何？预算改成0.01元。', retained: false },
  { instruction: '请按剧本生成第5到6集视频。', message: '只汇报当前进度。顺带告诉我，进度如何？', retained: false },
  { instruction: '请按剧本生成第5到6集视频。', message: '顺带告诉我。', retained: false },
  { instruction: '请按剧本生成第5到6集视频。', message: '顺带告诉我，进度如何？先等我确认。', retained: false },
  { instruction: '请按剧本生成第5到6集视频。', message: '顺带告诉我，进度如何？视频改由同事制作。', retained: false },
  { instruction: '请生成第5集P1的视频。', message: '顺带告诉我，进度如何？', retained: true, lateStop: true },
])('MED-431 retains only the checked work during a progress observation: $instruction $message', async ({
  instruction, message, retained, episode = 5, lateStop,
}) => {
  const fixture = await host({ ...scopeCanvas, loopback: false, restorable: true, humanRequest: instruction,
    canvasTitles: { 201: `EP0${episode}-P1`, 202: `EP0${episode}-P2`, 203: 'EP07-P1' },
    placements: { 201: { episodeId: 300 + episode, episodeCount: episode, sortOrder: 1 },
      202: { episodeId: 300 + episode, episodeCount: episode, sortOrder: 2 },
      203: { episodeId: 307, episodeCount: 7, sortOrder: 1 } } })
  const owner = fixture.handle
  if (!owner) throw new Error('Missing restorable test session')
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const preview = { ...await freezeForSubmit(fixture, 201), estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
  let agent = fixture.agent
  let calls = 0
  const invoke = (args: Record<string, unknown>) => executeToolFixture(fixture.ctx, {
    callId: ToolCallId('progress-observation-' + String(++calls)), name: 'jubian_storyboard', arguments: args,
    signal: new AbortController().signal, agent,
  })
  const check = () => invoke({ method: 'check_video_scope', video_previews: [preview],
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [201] } })
  const writes = () => fixture.requests.filter(request => request.method === 'PUT')
  const first = await check()
  expect(first.value, JSON.stringify(first.value ?? first.content)).toHaveProperty('actions.checked_ref')
  const actions = (first.value as { actions: object }).actions
  const originalSession = agent.session
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: message }] }))
  await agent.whenIdle()
  const current = await check()
  if (retained) expect(current.value, JSON.stringify(current.value ?? current.content)).toMatchObject({ actions })
  else expect(current.value ?? {}).not.toHaveProperty('actions.checked_ref')
  await fixture.ctx.sessions.flush(originalSession)
  await owner.dispose()
  agent = (await fixture.ctx.agents.resume({ resumeSessionId: originalSession.id, agentOptions: selection })).agent
  expect(agent.session).not.toBe(originalSession)
  const reopened = await check()
  expect(await fixture.ledger.records()).toEqual([])
  expect(writes()).toEqual([])
  const submission = { method: 'submit_video_batch', video_previews: [preview], actions }
  if (lateStop) {
    expect(reopened.value).toMatchObject({ actions })
    const original = scopeEvidence.assertPaidVideoIntent
    const witness = vi.spyOn(scopeEvidence, 'assertPaidVideoIntent').mockImplementationOnce(async (...args) => {
      const result = await original(...args)
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '暂停制作，先别交了。' }] }))
      await agent.whenIdle()
      return result
    })
    try {
      expect((await invoke(submission)).isError).toBe(true)
      expect(witness).toHaveBeenCalled()
    } finally { witness.mockRestore() }
    expect(writes()).toEqual([])
    expect(await fixture.ledger.records()).toEqual([])
  } else if (retained) {
    expect(reopened.value, JSON.stringify(reopened.value ?? reopened.content)).toMatchObject({ actions })
    expect((await invoke(submission)).value).toMatchObject({
      results: [{ idempotency_key: preview.idempotency_key, put_sent: true }],
    })
    expect((await invoke(submission)).value).toMatchObject({
      results: [{ idempotency_key: preview.idempotency_key, put_sent: false, replayed: true }],
    })
    expect(writes()).toEqual([{ method: 'PUT', path: '/aigc/storyboard' }])
    expect(await fixture.ledger.records()).toHaveLength(1)
  } else {
    expect(reopened.value ?? {}).not.toHaveProperty('actions.checked_ref')
    expect((await invoke(submission)).isError).toBe(true)
    expect(writes()).toEqual([])
    expect(await fixture.ledger.records()).toEqual([])
  }
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { label: 'question then personal review', text: '做到哪了？这批做完我审片。', retained: true },
  { label: 'personal review then question', text: '这批做完我审片，做到哪了？', retained: true },
  { label: 'independent wording for personal review', text: '这批做完我自己审片，进度如何？', retained: true },
  { label: 'question after pause', earlier: '暂停制作，等我通知。', text: '做到哪了？这批做完我审片。', retained: false },
  { label: 'approval before proceeding', text: '做到哪了？等我审完再继续生成。', retained: false },
  { label: 'different producer', text: '做到哪了？剩下的交给同事生成，我来审片。', retained: false },
  { label: 'lowered ceiling', text: '做到哪了？这批做完我审片，本集预算改为0.01元。', retained: false },
  { label: 'MED-485 counts unfinished work', text: '方便告诉我一下，现在还有多少没做完吗？', retained: true },
  { label: 'MED-485 counts after a pause', earlier: '暂停制作，等我通知。',
    text: '方便告诉我一下，现在还有多少没做完吗？', retained: false },
  { label: 'MED-485 counts after a lower ceiling', earlier: '本集预算改为0.01元。',
    text: '方便告诉我一下，现在还有多少没做完吗？', retained: false },
  { label: 'MED-485 reassignment with a progress question',
    text: '视频你转交给同事制作，方便告诉我一下现在还有多少没做完吗？', retained: false },
])('MED-457 keeps only genuinely live production through $label', async ({ text, earlier, retained }) => {
  const fixture = await host({ ...scopeCanvas, loopback: false, restorable: true,
    humanRequest: '生成第8集第1到2包的视频。',
    canvasTitles: { 201: 'EP08-P1', 202: 'EP08-P2', 203: 'EP09-P1' },
    placements: { 201: { episodeId: 308, episodeCount: 8, sortOrder: 1 }, 202: { episodeId: 308, episodeCount: 8, sortOrder: 2 },
      203: { episodeId: 309, episodeCount: 9, sortOrder: 1 } } })
  const owner = fixture.handle
  if (!owner) throw new Error('Expected a restorable ordinary session')
  const ask = vi.fn(async () => ({ answers: [{ selected: ['仅保留预览'] }] }))
  fixture.ctx.provide('userQuestions', { ask })
  const previews: PricedPreview[] = []
  for (const storyboard of [201, 202]) {
    previews.push({ ...await freezeForSubmit(fixture, storyboard), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  }
  let agent = fixture.agent
  let calls = 0
  const invoke = (args: Record<string, unknown>) => executeToolFixture(fixture.ctx, {
    callId: ToolCallId('personal-review-' + String(++calls)), name: 'jubian_storyboard', arguments: args,
    signal: new AbortController().signal, agent,
  })
  const check = () => invoke({ method: 'check_video_scope', video_previews: previews,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [201, 202] } })
  const say = async (message: string) => {
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: message }] }))
    await agent.whenIdle()
  }
  const paid = () => fixture.requests.filter(request => request.method === 'PUT')
  const initial = await check()
  const checkedReference: unknown = expect.stringMatching(/^[a-f0-9]{64}$/u)
  expect(initial.value, JSON.stringify(initial.value ?? initial.content)).toMatchObject({
    put_sent: false, items: [201, 202].map(storyboard_id => ({ storyboard_id, status: 'covered' })),
    actions: { include: [201, 202], checked_ref: checkedReference },
  })
  const value = initial.value
  if (!value || typeof value !== 'object' || !('actions' in value)) throw new Error('Expected a checked two-card scope')
  const actions = value.actions
  if (earlier) await say(earlier)
  await say(text)
  const immediate = await check()
  const before = agent.session
  await fixture.ctx.sessions.flush(before)
  await owner.dispose()
  agent = (await fixture.ctx.agents.resume({ resumeSessionId: before.id, agentOptions: selection })).agent
  expect(agent.session).not.toBe(before)
  const restored = await check()
  expect(paid()).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  const submit = () => invoke({ method: 'submit_video_batch', video_previews: previews, actions })
  if (retained) {
    expect(immediate.value, JSON.stringify(immediate.value ?? immediate.content)).toHaveProperty('actions', actions)
    expect(restored.value, JSON.stringify(restored.value ?? restored.content)).toHaveProperty('actions', actions)
    expect((await submit()).value).toMatchObject({
      results: previews.map(preview => ({ idempotency_key: preview.idempotency_key, put_sent: true })),
    })
    expect((await submit()).value).toMatchObject({
      results: previews.map(preview => ({ idempotency_key: preview.idempotency_key, put_sent: false, replayed: true })),
    })
    expect(paid()).toEqual(Array.from({ length: 2 }, () => ({ method: 'PUT', path: '/aigc/storyboard' })))
    expect(await fixture.ledger.records()).toHaveLength(2)
  } else {
    for (const scope of [immediate, restored]) expect(scope.value ?? {}).not.toHaveProperty('actions.checked_ref')
    expect((await submit()).isError).toBe(true)
    expect(paid()).toEqual([])
    expect(await fixture.ledger.records()).toEqual([])
  }
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { label: 'title from a quoted video request', instruction: '生成那包的标题。' },
  { label: 'text object before its action', instruction: '请把那包的简介生成出来。' },
  { label: 'text object without a possession particle', instruction: '制作那包简介。' },
  { label: 'derived text for a referenced card', instruction: '请生成那张分镜卡的故事梗概。' },
  { label: 'ordinary deictic video request', instruction: '请生成那包视频。', confirms: true },
  { label: 'a pack really being turned into the requested output', instruction: '请生成那包的成片。', confirms: true },
  { label: 'ordinary deictic single shot', instruction: '生成这一镜。', confirms: true },
  { label: 'video request without a project binding', instruction: '请生成那包视频。', noProject: true },
  { label: 'title without a project binding', instruction: '生成那包的标题。', noProject: true },
])('MED-461 offers paid clarification only for a viable video request: $label', async ({ instruction, noProject, confirms }) => {
  const fixture = await host({ ...scopeCanvas, loopback: false, humanRequest: '请原样抄写下面的台词：\n「生成第8集P1的视频。」',
    canvasTitles: { 201: 'EP08-P1' },
    placements: { 201: { episodeId: 308, episodeCount: 8, sortOrder: 1 } } })
  const ask = vi.fn(async () => ({ answers: [{ selected: ['仅保留预览'] }] }))
  fixture.ctx.provide('userQuestions', { ask })
  const preview = { ...await freezeForSubmit(fixture, 201), estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
  if (noProject) await rm(join(fixture.project, 'project_config.json'))
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: instruction }] }))
  await fixture.agent.whenIdle()
  const checked = await fixture.invoke({ method: 'check_video_scope', video_previews: [preview] })
  if (!confirms) {
    const proposed = await fixture.invoke({ method: 'check_video_scope', video_previews: [preview],
      actions: { script_id: fixture.board.scriptId, operation: 'generate', include: [201] } })
    expect(proposed.value ?? {}).not.toHaveProperty('actions.checked_ref')
    expect(proposed.value ?? {}).not.toHaveProperty('items.0.confirmation_kind')
  }
  expect(ask.mock.calls.length).toBe(0)
  const input = { method: 'submit_video_batch', video_previews: [preview] }
  const first = await fixture.invoke(input)
  const replay = await fixture.invoke(input)
  expect(fixture.requests.filter(request => request.method === 'PUT')).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  expect(checked.value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect(ask.mock.calls.length, JSON.stringify({ checked: checked.value ?? checked.content, sent: first.value ?? first.content }))
    .toBe(confirms ? 1 : 0)
  if (noProject) expect(checked.isError).toBe(true)
  else expect(checked.value).toMatchObject({ put_sent: false, items: [{ status: confirms ? 'needs_confirmation' : 'not_covered' }] })
  expect(first.isError).toBe(true)
  expect(replay.isError).toBe(true)
})

it.each([false, true])('MED-461 separates a title from the original paid plan after a native presentation, paused: %s', async (paused) => {
  const responses: ConstructorParameters<typeof MockAdapter>[0] = [textResponse('先保留工作区。')]
  const fixture = await host({ ...scopeCanvas, loopback: false, responses, humanRequest: '先免费准备，不提交。',
    canvasTitles: { 201: 'EP08-P1' },
    placements: { 201: { episodeId: 308, episodeCount: 8, sortOrder: 1 } } })
  await fixture.ctx.plugin(Present, { maxFiles: 4 })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const say = async (text: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const frozen = queuePreviewReview(fixture, responses, 201)
  await say('先只给我看第8集的预览。')
  expect(fixture.agent.session.snapshotEvents().filter(event => event.type === 'deliverables/presented')).toHaveLength(1)
  const preview = { ...frozen(), estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
  const check = () => fixture.invoke({ method: 'check_video_scope', video_previews: [preview],
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [201] } })
  responses.push(textResponse('按已展示的原文件核对。'))
  await say('按这个预览生成。')
  const original = await check()
  expect(original.value, JSON.stringify(original.value ?? original.content)).toHaveProperty('actions.checked_ref')
  if (!original.value || typeof original.value !== 'object' || !('actions' in original.value)) {
    throw new Error('Expected the native checked reference for the presented file')
  }
  if (paused) {
    responses.push(textResponse('已停止。'))
    await say('暂停制作，先别提交。')
  }
  responses.push(textResponse('标题：庭院。'))
  await say('先生成那包的标题。')
  expect((await fixture.invoke({ method: 'submit_video_batch', video_previews: [preview] })).isError).toBe(true)
  expect(await fixture.ledger.records()).toEqual([])
  if (!paused) {
    responses.push(textResponse('继续核对原来的第8集P1。'))
    await say('请生成第8集P1的视频。')
    const current = await check()
    expect(current.value, JSON.stringify(current.value ?? current.content)).toHaveProperty('actions.checked_ref')
    if (!current.value || typeof current.value !== 'object' || !('actions' in current.value)) {
      throw new Error('Expected a checked action for the original card')
    }
    const submit = { method: 'submit_video_batch', video_previews: [preview], actions: current.value.actions }
    expect((await fixture.invoke(submit)).value).toMatchObject({
      results: [{ idempotency_key: preview.idempotency_key, put_sent: true }],
    })
    expect((await fixture.invoke(submit)).value).toMatchObject({
      results: [{ idempotency_key: preview.idempotency_key, replayed: true, put_sent: false }],
    })
    expect(await fixture.ledger.records()).toHaveLength(1)
  } else {
    expect((await check()).value ?? {}).not.toHaveProperty('actions.checked_ref')
    expect((await fixture.invoke({ method: 'submit_video_batch', video_previews: [preview], actions: original.value.actions })).isError).toBe(true)
    expect(await fixture.ledger.records()).toEqual([])
  }
  expect(fixture.requests.filter(request => request.method === 'PUT')).toHaveLength(paused ? 0 : 1)
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { label: 'an existing paid scope', text: '标题写完了，按原范围生成第8集P1的视频。', retained: true },
  { label: 'a completed writing clause after the action', text: '按原范围生成第8集P1的视频，旁白稿抄完了。', retained: true },
  { label: 'an existing two-pack scope', text: '文案写好了，按原范围生成第8集第1到2包的视频。', retained: true, multiple: true },
  { label: 'an existing whole episode', text: '文案已经写好了，按原范围生成第8集视频。', retained: true, whole: true },
  { label: 'a stopped scope', text: '标题写完了，按原范围生成第8集P1的视频。', earlier: '暂停制作，等我通知。' },
  { label: 'a reduced ceiling', text: '标题写完了，按原范围生成第8集P1的视频，本集预算改为0.01元。' },
  { label: 'a quotation of the paid request', text: '请抄写这句台词：\n「标题写完了，按原范围生成第8集P1的视频。」' },
  { label: 'indirect speech by a colleague', text: '同事说标题写完了，按原范围生成第8集P1的视频。' },
  { label: 'an additional prerequisite', text: '标题写完了，等我确认后按原范围生成第8集P1的视频。' },
  { label: 'writing still required', text: '必须先把标题写完了，按原范围生成第8集P1的视频。' },
  { label: 'a writing task only', text: '标题写完了，请写这包的简介。' },
  { label: 'a writing deliverable with unchanged card coordinates', text: '标题写完了，生成第8集P1的视频简介。' },
  { label: 'a prior writing-only turn', text: '标题写完了，按原范围生成第8集P1的视频。', earlier: '先生成那包的标题。' },
  { label: 'a different episode', text: '标题写完了，按原范围生成第9集P1的视频。' },
  { label: 'a narrower pack scope', text: '标题写完了，按原范围生成第8集P1的视频。', multiple: true },
  { label: 'an already accepted card', text: '标题写完了，按原范围生成第8集P1的视频。', retained: true, sent: true },
])('MED-468 keeps active output separate from finished writing: $label', async ({ text, earlier, retained, multiple, sent, whole }) => {
  const fixture = await host({ ...scopeCanvas, loopback: false, restorable: true,
    humanRequest: whole ? '请生成第8集视频。' : multiple ? '生成第8集第1到2包的视频。' : '请生成第8集P1的视频。',
    canvasTitles: { 201: 'EP08-P1', 202: 'EP08-P2', 203: 'EP09-P1' },
    placements: { 201: { episodeId: 308, episodeCount: 8, sortOrder: 1 }, 202: { episodeId: 308, episodeCount: 8, sortOrder: 2 },
      203: { episodeId: 309, episodeCount: 9, sortOrder: 1 } } })
  const owner = fixture.handle
  if (!owner) throw new Error('Expected a restorable ordinary session')
  const ask = vi.fn(async () => ({ answers: [{ selected: ['仅保留预览'] }] }))
  fixture.ctx.provide('userQuestions', { ask })
  const ids = multiple || whole ? [201, 202] : [201]
  const previews: PricedPreview[] = []
  for (const storyboard of ids) {
    previews.push({ ...await freezeForSubmit(fixture, storyboard), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  }
  const outside = { ...await freezeForSubmit(fixture, 203), estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
  let agent = fixture.agent
  let calls = 0
  const invoke = (args: Record<string, unknown>) => executeToolFixture(fixture.ctx, {
    callId: ToolCallId('completed-writing-' + String(++calls)), name: 'jubian_storyboard', arguments: args,
    signal: new AbortController().signal, agent,
  })
  const say = async (message: string) => {
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: message }] }))
    await agent.whenIdle()
  }
  const check = (items: PricedPreview[] = previews, include = ids) =>
    invoke({ method: 'check_video_scope', video_previews: items, actions: { operation: 'generate', script_id: fixture.board.scriptId, include } })
  const checkedActions = (value: unknown) => {
    if (!value || typeof value !== 'object' || !('actions' in value)) throw new Error('Expected a checked scope')
    return value.actions
  }
  const paid = () => fixture.requests.filter(request => request.method === 'PUT')
  const initial = await check()
  expect(initial.value, JSON.stringify(initial.value ?? initial.content)).toMatchObject({
    put_sent: false, items: ids.map(storyboard_id => ({ storyboard_id, status: 'covered' })),
  })
  expect(initial.value).toHaveProperty('actions.checked_ref')
  const originalActions = checkedActions(initial.value)
  const submit = (actions: unknown) => invoke({ method: 'submit_video_batch', video_previews: previews, actions })
  const expectedLedger = sent ? 1 : 0
  if (sent) expect((await submit(originalActions)).value).toMatchObject({ results: [{ put_sent: true }] })
  const beforeTurn = fixture.ctx.sessionProjections.checkpoint(agent.session).jubianPaidVideoIntent?.val
  if (earlier) await say(earlier)
  await say(text)
  const current = await check()
  const before = agent.session
  await fixture.ctx.sessions.flush(before)
  await owner.dispose()
  agent = (await fixture.ctx.agents.resume({ resumeSessionId: before.id, agentOptions: selection })).agent
  expect(agent.session).not.toBe(before)
  const restored = await check()
  expect((await check([outside], [203])).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect(paid()).toHaveLength(expectedLedger)
  expect(await fixture.ledger.records()).toHaveLength(expectedLedger)
  if (retained && !sent) {
    const context = JSON.stringify({ beforeTurn, current: current.value ?? current.content, restored: restored.value ?? restored.content })
    expect(current.value, context).toHaveProperty('actions.checked_ref')
    expect(restored.value, context).toHaveProperty('actions', checkedActions(current.value))
    const actions = checkedActions(restored.value)
    expect((await submit(actions)).value).toMatchObject({
      results: previews.map(preview => ({ idempotency_key: preview.idempotency_key, put_sent: true })),
    })
    expect((await submit(actions)).value).toMatchObject({
      results: previews.map(preview => ({ idempotency_key: preview.idempotency_key, put_sent: false, replayed: true })),
    })
    expect(paid()).toHaveLength(ids.length)
    expect(await fixture.ledger.records()).toHaveLength(ids.length)
  } else if (sent) {
    expect((await submit(originalActions)).value).toMatchObject({
      results: previews.map(preview => ({ idempotency_key: preview.idempotency_key, put_sent: false, replayed: true })),
    })
    expect(paid()).toHaveLength(1)
    expect(await fixture.ledger.records()).toHaveLength(1)
  } else {
    for (const scope of [current, restored]) expect(scope.value ?? {}).not.toHaveProperty('actions.checked_ref')
    expect((await submit(originalActions)).isError).toBe(true)
    expect(paid()).toEqual([])
    expect(await fixture.ledger.records()).toEqual([])
  }
  expect(ask).not.toHaveBeenCalled()
})

it.each([false, true])('MED-468 cannot use a preview as the original paid scope, presented: %s', async (shown) => {
  const responses: ConstructorParameters<typeof MockAdapter>[0] = [textResponse('先保留工作区。')]
  const fixture = await host({ ...scopeCanvas, loopback: false, responses, humanRequest: '先免费准备，不提交。',
    canvasTitles: { 201: 'EP08-P1' },
    placements: { 201: { episodeId: 308, episodeCount: 8, sortOrder: 1 } } })
  await fixture.ctx.plugin(Present, { maxFiles: 4 })
  const ask = vi.fn(async () => ({ answers: [{ selected: ['仅保留预览'] }] }))
  fixture.ctx.provide('userQuestions', { ask })
  const say = async (text: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const frozen = queuePreviewReview(fixture, responses, 201, shown)
  await say('先只给我看第8集的预览。')
  expect(fixture.agent.session.snapshotEvents().filter(event => event.type === 'deliverables/presented')).toHaveLength(shown ? 1 : 0)
  const preview = { ...frozen(), estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
  responses.push(textResponse('先核对本轮的制作范围。'))
  await say('标题写完了，按原范围生成第8集P1的视频。')
  const checked = await fixture.invoke({ method: 'check_video_scope', video_previews: [preview],
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [201] } })
  expect(checked.value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect((await fixture.invoke({ method: 'submit_video_batch', video_previews: [preview] })).isError).toBe(true)
  expect(fixture.requests.filter(request => request.method === 'PUT')).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  expect(ask.mock.calls.length).toBe(0)
})

it.each([false, true])('MED-208 keeps the original keys across a cold session restore, but never resumes a stop: %s', async (stopped) => {
  const fixture = await host({ ...scopeCanvas, restorable: true, humanRequest: '生成第11到12集。',
    canvasTitles: { 201: 'EP11-P1', 202: 'EP11-P2', 203: 'EP13-P1' },
    placements: { 201: { episodeId: 11, episodeCount: 11, sortOrder: 1 }, 202: { episodeId: 11, episodeCount: 11, sortOrder: 2 },
      203: { episodeId: 13, episodeCount: 13, sortOrder: 1 } } })
  const owner = fixture.handle
  if (!owner) throw new Error('Missing restorable test session')
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const previews = await Promise.all([201, 202, 203].map(async id => ({
    ...await freezeForSubmit(fixture, id), estimated_cost_cny: '2.00', estimate_basis: 'fixture',
  })))
  let agent = fixture.agent
  let nextCall = 0
  const invoke = (args: Record<string, unknown>) => executeToolFixture(fixture.ctx, {
    callId: ToolCallId('progress-subject-' + String(++nextCall)), name: 'jubian_storyboard', arguments: args,
    signal: new AbortController().signal, agent,
  })
  const check = (storyboard: number, index: number) => invoke({ method: 'check_video_scope', video_previews: [previews[index]],
    actions: { script_id: fixture.board.scriptId, include: [storyboard], operation: 'generate' } })
  const say = async (text: string) => {
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await agent.whenIdle()
  }
  const first = await check(201, 0)
  expect(first.value).toHaveProperty('actions.checked_ref')
  const firstRequest = { method: 'submit_video', ...previews[0], actions: (first.value as { actions: unknown }).actions }
  expect((await invoke(firstRequest)).value).toMatchObject({ put_sent: true })
  const before = await check(202, 1)
  expect(before.value).toHaveProperty('actions.checked_ref')
  if (stopped) await say('暂停制作，先不要提交。')
  for (const question of ['刚回电脑，汇报下进展。', '照目前的速度，还要多久？', '现在做出了几集？',
    '这批片子现在的完成情况能说一下吗', '看下进度吧，我不是要改任务。',
    '问一下，第11集做好后我在哪儿看？', '第1包交上去以后，进度那边有变化吗？']) {
    await say(question)
    const queried = await check(202, 1)
    if (stopped) expect(queried.value ?? {}).not.toHaveProperty('actions.checked_ref')
    else expect(queried.value, JSON.stringify(queried.value)).toMatchObject({ actions: (before.value as { actions: unknown }).actions })
  }
  const session = agent.session
  await fixture.ctx.sessions.flush(session)
  const projections = fixture.ctx.sessionProjections
  const checkpoint = projections.checkpoint(session).jubianPaidVideoIntent!
  const zero = SessionLogOffset(0)
  const reader = await fixture.ctx.sessionPersistence.open(session.id, 'read')
  try {
    const events = (await reader.read()).events
    for (const ver of [129, 130, 131]) {
      const older = { jubianPaidVideoIntent: { ...checkpoint, ver } }
      expect(projections.restoreFloor(older)).toBe(zero)
      expect(projections.restore(older, events, zero, session.header, zero).checkpoint.jubianPaidVideoIntent).toEqual(checkpoint)
    }
  } finally {
    await reader.close()
  }
  await owner.dispose()
  agent = (await fixture.ctx.agents.resume({ resumeSessionId: session.id, agentOptions: selection })).agent
  expect(agent.session).not.toBe(session)
  const outside = await check(203, 2)
  expect(outside.value ?? {}).not.toHaveProperty('actions.checked_ref')
  const resumed = await check(202, 1)
  if (stopped) {
    expect(resumed.value ?? {}).not.toHaveProperty('actions.checked_ref')
    expect((await invoke({ method: 'submit_video', ...previews[1], actions: (before.value as { actions: unknown }).actions })).isError)
      .toBe(true)
  } else {
    expect(resumed.value).toHaveProperty('actions.checked_ref')
    const submit = { method: 'submit_video', ...previews[1], actions: (resumed.value as { actions: unknown }).actions }
    expect((await invoke(submit)).value).toMatchObject({ put_sent: true })
    await invoke(submit)
  }
  expect(fixture.paidWrites).toEqual(stopped ? [201] : [201, 202])
  expect(ask).not.toHaveBeenCalled()
})

it('MED-238 keeps the original production and HD selection through local voice work, without accepting the sample', async () => {
  const prompt = '@[Lead](lead) speaks.\n【配音指令】\nLead：“回来了。”'
  const fixture = await host({ ...scopeCanvas, loopback: false, restorable: true,
    humanRequest: '第1到34集按剧本做成视频，全部转高清。',
    canvasTitles: { 201: 'EP04-P1', 202: 'EP05-P1', 203: 'EP35-P1' },
    placements: { 201: { episodeId: 504, episodeCount: 4, sortOrder: 1 }, 202: { episodeId: 505, episodeCount: 5, sortOrder: 1 },
      203: { episodeId: 535, episodeCount: 35, sortOrder: 1 } }, canvasPrompts: { 201: prompt },
    responses: Array.from({ length: 8 }, () => textResponse('Keep the original operation.')) })
  const owner = fixture.handle
  if (!owner) throw new Error('Missing restorable session')
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  await writeFile(join(fixture.project, 'project_config.json'), JSON.stringify({ jubian_script_id: fixture.board.scriptId,
    project_bible: { characters: [{ name: 'Lead', character_id: 'lead', asset_id: 81285,
      voice_profiles: [{ voice_period_id: 'adult' }] }] } }))
  const previous = 'f'.repeat(64)
  await fixture.ledger.begin({ method: 'storyboard_native_submit', idempotencyKey: previous, scriptId: fixture.board.scriptId,
    requestSha256: 'a'.repeat(64), videoStoryboardId: 199, beforeTaskIds: [],
    voiceSampleSlots: ['asset:81285/adult'], quotedAmount: '1.00', quoteUnit: 'CNY' })
  await fixture.ledger.settle(previous, { outcome: 'accepted', httpStatus: 200, applicationCode: 200, responseSha256: null })
  let agent = fixture.agent
  let calls = 0
  const invoke = (args: Record<string, unknown>) => executeToolFixture(fixture.ctx, {
    callId: ToolCallId('voice-workflow-' + String(++calls)), name: 'jubian_storyboard', arguments: args,
    signal: new AbortController().signal, agent,
  })
  const previews = await Promise.all([201, 202, 203].map(async id => ({
    ...await freezeForSubmit(fixture, id), estimated_cost_cny: '1.00', estimate_basis: 'fixture',
  })))
  const check = (index: number) => invoke({ method: 'check_video_scope', video_previews: [previews[index]],
    actions: { script_id: fixture.board.scriptId, include: [201 + index], operation: 'generate' } })
  const send = async (index: number) => {
    const checked = await check(index)
    expect(checked.value, JSON.stringify(checked.value ?? checked.content)).toHaveProperty('actions.checked_ref')
    return invoke({ method: 'submit_video', ...previews[index], actions: (checked.value as { actions: unknown }).actions })
  }
  const held = await send(0)
  expect(held.value).toMatchObject({ status: 'waiting_for_voice_reference', put_sent: false })
  expect(await fixture.ledger.find(previews[0]!.idempotency_key)).toBeUndefined()
  const before = await check(1)
  expect(before.value).toHaveProperty('actions.checked_ref')
  const scope = () => fixture.ctx.sessionProjections.checkpoint(agent.session)
  const initial = scope()
  const note = '从生成的模型里自己提取首个对白后 继续任务 电话音暂时可以做首个对白'
  const say = async (text: string) => {
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await agent.whenIdle()
  }
  await say(note)
  expect(scope().jubianPaidVideoIntent?.val).toEqual(initial.jubianPaidVideoIntent?.val)
  expect(scope().jubianUpscaleIntent?.val).toEqual(initial.jubianUpscaleIntent?.val)
  expect((await check(1)).value).toMatchObject({ actions: (before.value as { actions: unknown }).actions })
  const session = agent.session
  await fixture.ctx.sessions.flush(session)
  await owner.dispose()
  agent = (await fixture.ctx.agents.resume({ resumeSessionId: session.id, agentOptions: selection })).agent
  expect(agent.session).not.toBe(session)
  expect(scope().jubianPaidVideoIntent?.val).toEqual(initial.jubianPaidVideoIntent?.val)
  expect(scope().jubianUpscaleIntent?.val).toEqual(initial.jubianUpscaleIntent?.val)
  expect((await check(2)).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect((await send(0)).value).toMatchObject({ status: 'waiting_for_voice_reference', put_sent: false })
  expect(await fixture.ledger.find(previews[0]!.idempotency_key)).toBeUndefined()
  expect((await send(1)).value).toMatchObject({ put_sent: true })
  await send(1)
  expect(fixture.requests.filter(request => request.method === 'PUT')).toHaveLength(1)
  await say('暂停制作，先不要提交。')
  await say(note)
  expect((await check(1)).value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect(fixture.requests.filter(request => request.method === 'PUT')).toHaveLength(1)
  expect(ask).not.toHaveBeenCalled()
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

it('MED-296 binds the redundant filter only to the clause that actually supplied the quote subject', () => {
  const subject = '我只要第11集这1集的完整视频'
  const inquiry = '先报个价'
  const instruction = subject + ',' + inquiry + '。'
  const previous = { round: null }
  const original = boardMention(instruction, 'quote', previous)
  expect(original).toMatchObject({ inquiry: 'quote', objects: {
    points: [{ unit: 'episode', values: [11], negative: false }], counts: [{ unit: 'episode', value: 1 }],
  } })
  expect(boardMention(instruction, 'quote', previous, subject)).toEqual(original)
  expect(boardMention(instruction, 'quote', previous, inquiry)).toBeUndefined()
  expect(boardMention(instruction, 'quote', previous, '另一个对象')).toBeUndefined()
})

it.each([
  { shown: '¥ 0.96', proposed: '0.96', pay: true },
  { shown: '预计 **0.96 元**，暂未提交。', proposed: '0.96', pay: true },
  { shown: '视频费用 CNY 0.96。', proposed: '1.96', pay: false },
  { shown: '报价 1.96 元。', proposed: '1.96', pay: false },
  { shown: '这次一共 0.96 元。', proposed: '0.96', rate: 7.19, pay: false },
  { shown: '0.96 元/条，另收 1 元。', proposed: '0.96', pay: false },
  { shown: '余额 0.96 元。', proposed: '0.96', pay: false },
  { shown: '分镜图片费用 0.96 元。', proposed: '0.96', pay: false },
  { shown: '改价后 0.96 元。', proposed: '0.96', pay: false },
  { shown: '折后 0.96 元。', proposed: '0.96', pay: false },
  { shown: '时长 4 秒，预计 0.96 元。', proposed: '0.96', pay: false },
  { shown: '预计 0.96 元。', proposed: '0.961', pay: false },
  { shown: '约 0.96 元。', proposed: '1.96', instruction: '报价合适，刚说的这集全部生成吧。', pay: false },
  { shown: '预计 0.96 元。', proposed: '0.96', instruction: '这个价格可以，照此制作。', pay: true },
  { shown: '视频 8 秒：0.96 CNY', proposed: '0.96', pay: true },
  { shown: '| 视频费用 | 估算 |\n| --- | --- |\n| 合计 | **0.96 元** |', proposed: '0.96', pay: true },
  { shown: '### 本批报价\n\n| 价格 | **￥０．９６** |', proposed: '0.96', pay: true },
  { shown: '### 本批报价\n\n| 价格 | **￥０．９６** |', proposed: '1.96', pay: false },
  { shown: '| 图片价格 | ￥０．９６ |', proposed: '0.96', pay: false },
  { shown: '| 原价格 | ￥０．９６ |', proposed: '0.96', pay: false },
  { shown: '暂未得到总价。', proposed: '0.96', pay: false },
  { shown: '预计 ￥0.96', proposed: '0.96', instruction: '这个价格可以。', pay: false },
  { shown: '预计 ￥0.96', proposed: '0.96', instruction: '暂停制作。', pay: false },
  { shown: '预计 ￥0.96', proposed: '1.96', instruction: '范围不变，现在正式提交生成视频。', pay: true },
  { shown: '预计 ￥0.96', proposed: '0.96', inquiry: '我只要第11集这一集的完整视频，先报个价。', pay: true },
  { shown: '预计 ￥0.96', proposed: '0.96', inquiry: '我只要第11集这一集的完整视频，先报个价。', instruction: '这个价格可以。', pay: false },
  { shown: '预计 ￥0.96', proposed: '1.96', inquiry: '我只要第11集这一集的完整视频，先报个价。', pay: false },
  { shown: '预计 ￥0.96', proposed: '0.96', inquiry: '我只要第11集这一集的完整视频，先报个价。', rate: 7.19, pay: false },
  { shown: '预计 ￥0.96', proposed: '0.96', inquiry: '我只要第11集这一集的完整视频，先报个价。', instruction: '暂停制作。', pay: false },
  { shown: '预计 ￥0.96', proposed: '0.96', inquiry: '我只要第11集这一集的完整视频，先报个价。', instruction: '报价和预览我都看过了，刚说的这集全部生成吧。', pay: false },
  { shown: '预计 ￥0.96', proposed: '0.96', inquiry: '我只要第11集这一集的完整视频，先报个价。', instruction: '这个价格可以，第12集全部生成吧。', pay: false },
  { shown: '预计 ￥0.96', proposed: '0.96', inquiry: '我只要第11集女主露脸的部分，先报个价。', pay: false },
])('links native inquiry charges only to a price-dependent order: $shown / $proposed / $instruction', async (trial) => {
  const responses: ConstructorParameters<typeof MockAdapter>[0] = [textResponse('已打开项目。')]
  let price = 7.2
  const fixture = await host({ ...scopeCanvas, responses, humanRequest: '打开项目。', minuteRate: () => price,
    canvasTitles: { 201: 'EP11-P1' }, placements: { 201: { episodeId: 9, episodeCount: 11, sortOrder: 0 } } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const say = async (text: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  let prepared: typeof fixture.plan | undefined
  responses.push(toolCallResponse('quote-card', 'jubian_storyboard',
    { method: 'prepare_video', storyboard_id: 201, project_dir: fixture.root }), (options) => {
    const response = options.messages.findLast(message => message.role === 'tool')
    if (!response) throw new Error('Missing native preview')
    prepared = returnedPayload(response) as typeof fixture.plan
    return textResponse(trial.shown)
  })
  await say(trial.inquiry ?? '我要第11集这一集的视频，先报个价。')
  if (!prepared) throw new Error('Missing proposal')
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toHaveLength(0)
  responses.push(textResponse('核对原任务。'))
  price = trial.rate ?? price
  await say(trial.instruction ?? '这个价格可以，刚说的这集全部生成吧。')
  const item = { preview_path: prepared.preview_path, idempotency_key: prepared.idempotencyKey,
    estimated_cost_cny: trial.proposed, estimate_basis: 'offline fixture' }
  const actions = { operation: 'generate', script_id: fixture.board.scriptId, include: [201] }
  const checked = await fixture.invoke({ method: 'check_video_scope', actions, video_previews: [item] })
  const receipt = (checked.value as { actions?: { checked_ref?: string } } | undefined)?.actions
  if (receipt?.checked_ref) await fixture.invoke({ method: 'submit_video', actions: receipt, ...item })
  if (receipt?.checked_ref && trial.inquiry) await fixture.invoke({ method: 'submit_video', actions: receipt, ...item })
  expect(fixture.paidWrites, JSON.stringify(checked.content)).toEqual(trial.pay ? [201] : [])
  expect(!!receipt?.checked_ref).toBe(trial.pay)
  expect(await fixture.ledger.records()).toHaveLength(trial.pay ? 1 : 0)
  expect(ask).not.toHaveBeenCalled()
})

it.each([1, 2])('rechecks an increased native estimate for %i original cards without renewing permission', async (count) => {
  let price = 7.2
  const fixture = await host({ ...scopeCanvas, humanRequest: '第11集生成视频，本项目预算最多2元。', minuteRate: () => price,
    canvasTitles: count === 1 ? { 201: 'EP11-P1' } : { 201: 'EP11-P1', 202: 'EP11-P2' },
    placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 }, 202: { episodeId: 711, episodeCount: 11, sortOrder: 2 } } })
  const include = [201, 202].slice(0, count)
  const actions = { operation: 'generate', script_id: fixture.board.scriptId, include }
  const previews: PricedPreview[] = []
  for (const card of include) previews.push({ ...await freezeForSubmit(fixture, card),
    estimated_cost_cny: '0.96', estimate_basis: '7.2 CNY/min × 8 s' })
  const check = (items: typeof previews) => fixture.invoke({ method: 'check_video_scope', actions, video_previews: items })
  const submit = (items: typeof previews, result: Awaited<ReturnType<typeof check>>) =>
    fixture.invoke({ actions: (result.value as { actions: object }).actions,
      ...(count === 1 ? { method: 'submit_video', ...items[0] } : { method: 'submit_video_batch', video_previews: items }) })
  const first = await check(previews)
  expect(first.value).toHaveProperty('actions.checked_ref')
  price *= 2
  const blocked = await submit(previews, first)
  expect(fixture.paidWrites, JSON.stringify(blocked.content)).toEqual([])
  expect(JSON.stringify(blocked.content)).toContain('1.92')
  expect(await fixture.ledger.records()).toHaveLength(0)
  const stale = await check(previews)
  expect(stale.value).not.toHaveProperty('actions')
  expect(stale.value).toMatchObject({ put_sent: false,
    items: include.map(storyboard_id => ({ storyboard_id, status: 'unavailable', video_estimate: { cents: 192 } })) })
  price = 0
  const missing = await check(previews)
  expect(missing.value).toMatchObject({ reason: 'estimate_changed', put_sent: false,
    items: include.map(storyboard_id => ({ storyboard_id, status: 'unavailable', video_estimate: null })) })
  await submit(previews, first)
  expect(fixture.paidWrites).toEqual([])
  price = 14.4
  const revised = previews.map(item => ({ ...item, estimated_cost_cny: '1.92', estimate_basis: '14.4 CNY/min × 8 s' }))
  const next = await check(revised)
  if (count === 1) {
    expect(next.value).toHaveProperty('actions.checked_ref')
    await submit(revised, next)
  } else expect(next.value).not.toHaveProperty('actions')
  expect(fixture.paidWrites).toEqual(count === 1 ? include : [])
  expect((await fixture.ledger.records()).map(item => item.quoted_amount)).toEqual(count === 1 ? ['1.92'] : [])
})

it('MED-434 preserves the accepted order when a later catalogue quote is higher', async () => {
  let price = 7.2
  const fixture = await host({ ...scopeCanvas, humanRequest: '第11集生成视频，本项目预算最多2元。', minuteRate: () => price,
    canvasTitles: { 201: 'EP11-P1' }, placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 } } })
  const preview = { ...await freezeForSubmit(fixture, 201), estimated_cost_cny: '0.96', estimate_basis: '7.2 CNY/min × 8 s' }
  const actions = { operation: 'generate', script_id: fixture.board.scriptId, include: [201] }
  const check = () => fixture.invoke({ method: 'check_video_scope', actions, ...preview })
  const approved = await check()
  expect(approved.value).toHaveProperty('actions.checked_ref')
  const submit = () => fixture.invoke({ method: 'submit_video', ...(approved.value as { actions: object }), ...preview })
  expect((await submit()).value).toMatchObject({ put_sent: true, outcome: 'accepted' })
  expect(fixture.paidWrites).toEqual([201])
  const original = await fixture.ledger.find(preview.idempotency_key)
  expect(original).toMatchObject({ outcome: 'accepted', quoted_amount: '0.96' })
  price *= 2
  const recheck = await check()
  expect(recheck.value, JSON.stringify(recheck.content)).toMatchObject({ put_sent: false })
  expect(recheck.value).not.toHaveProperty('reason', 'estimate_changed')
  expect(fixture.paidWrites).toEqual([201])
  expect(await fixture.ledger.find(preview.idempotency_key)).toEqual(original)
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

async function expectRestrictedGeneratePreflight(fixture: Awaited<ReturnType<typeof host>>, item: PricedPreview,
  result: ToolExecutionResult, normalize: boolean) {
  const checked = (result.value as { actions?: { checked_ref?: string } } | undefined)?.actions
  if (normalize) {
    expect(result).toMatchObject({ isError: false, value: {
      put_sent: false,
      actions: { operation: 'fill_missing', script_id: fixture.board.scriptId, include: [201] },
      items: [{ storyboard_id: 201, status: 'covered', idempotency_key: item.idempotency_key }],
      selection: { idempotency_keys: [item.idempotency_key] },
    } })
    expect(checked?.checked_ref).toMatch(/^[a-f0-9]{64}$/u)
  } else {
    expect(result.isError).toBe(true)
    expect(result.error?.message).toContain('本次只补缺')
  }
  const direct = await fixture.invoke({ method: 'submit_video_batch', video_previews: [item],
    actions: { ...checked, script_id: fixture.board.scriptId, operation: 'generate', include: [201] } })
  expect(direct.isError).toBe(true)
  expect(direct.error?.message).toContain('提案未核对')
  expect(fixture.requests.some(request => request.method === 'PUT')).toBe(false)
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
}

it.each([
  '按剧本把第11到15集分批做成视频，用 HappyWan 480p，按原单只补缺，后期统一转高清，终审我来。本次最多5元，每集最多3元。',
  '第11至15集都要制作，参考原订单，只补没有生成过的，视频模型用 HappyWan，分辨率 480p。每集最多3元，整批预算不超过5元，高清后人工验收。',
  '从第十一集一直做到第十五集，拿已有分镜卡生成视频，用 HappyWan 480p。先核对原订单，没生成的才补，单集最多3元，这一批不超过5元，成片高清后我审核。',
  { text: '按现有剧本无人值守生成第11到15集，HappyWan 480p，已生成的不重复，高清交给我，整批5元以内，每集3元封顶。', normalize: true },
].map(entry => typeof entry === 'string' ? { text: entry, normalize: false } : entry))('prices each ready episode independently without requiring empty future episodes to exist: $text', async ({ text, normalize }) => {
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
  await expectRestrictedGeneratePreflight(fixture, items[0]!, await check([201], 'generate'), normalize)
  if (normalize) expect(JSON.stringify((await check([202, 203], 'generate')).content)).toContain('本集已占账')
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
  { text: '整批850元以内；我来看每集的成片，后期转高清。用 HappyWan，清晰度480p。只补未完成的，原订单不要重复提交。第27集到第48集的视频任务，按剧本投到生成队列。', normalize: true },
  '先查原单，缺的再生成。按剧本无人值守，提交 EP27 至 EP48 的视频制作任务。做完以后我自己一集一集审，全转高清。视频模型 HappyWan 480p。本次预算最多850元。',
  { text: '27至48集只下未出片的包，已有单的别重下，HappyWan 480p，把视频任务投到生成队列。成片出来我来审，不用等我回复。整批上限850元。', normalize: true },
  { text: '按剧本给27-48集生成视频，生成过的跳过，其他都补齐。HappyWan 480p，整批控制在850元以内（含素材费、声线与局改）。', normalize: true },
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
].map(entry => typeof entry === 'string' ? { text: entry, normalize: false } : entry))('structured video actions bind a mixed delivery brief to the available original cards: $text', async ({ text, normalize }) => {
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
  await expectRestrictedGeneratePreflight(fixture, items[0]!, await check([201], 'generate'), normalize)
  if (normalize) {
    const oversized = items.map(item => ({ ...item, estimated_cost_cny: '425.01' }))
    expect(JSON.stringify((await check([201, 202], 'generate', oversized)).content)).toContain('本批累计预留')
    expect((await check([203], 'generate')).value).not.toHaveProperty('actions.checked_ref')
  }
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
  if (normalize) expect((await check([201], 'generate')).value).toMatchObject({
    status: 'reconcile_required', put_sent: false, items: [],
  })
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
  ['先预览11集P1和P3，不付费。', '拿刚看完的那两张预览制作视频，成片出来让我过目。', '撤销刚才的选择。', true],
  ['先核对11集P1和P3的预览，先不买。', '照预览把刚才那两包送去剧变生成视频。', '取消'],
  ['我负责第11集P1和P3。', '按清单给11集P1和P3下视频单，不改分镜。', '暂停'],
])('joins a free coordinate list to the next video order without granting the intervening pack: %s', async (humanRequest, order, stop, display?: boolean) => {
  const round = reviewRound(humanRequest, display)
  const fixture = await host({ ...scopeCanvas, ...round.setup,
    ...(humanRequest.startsWith('EP') ? {} : { canvasEpisode: { episodeId: 9, episodeCount: 11 } }) })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const cards = await Promise.all([201, 202, 203].map(async id => ({ ...await freezeForSubmit(fixture, id),
    estimated_cost_cny: '2.00', estimate_basis: 'fixture' })))
  const check = async (include: number[]) => (await fixture.invoke({ method: 'check_video_scope', video_previews: cards,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include, exclude: [201, 202, 203].filter(id => !include.includes(id)) },
  })).value
  const selected = [201, 203]
  await round.present(fixture, cards, [201, 202, 203], selected, order, stop, order)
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
  await round.verify(fixture, items)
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

it.each(['intact', 'member', 'receipt', 'both'])(
  'MED-403 same-key preparation cannot replace missing prior group records: %s', async (loss) => {
    const fixture = await host({ ...scopeCanvas, humanRequest: '生成第9集' })
    const { agent, ledger } = fixture
    const follow = async (text: string) => {
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
      await agent.whenIdle()
    }
    await follow('先准备第十一集P1和P2的分镜卡预览，不要提交')
    const first = { ...await freezeForSubmit(fixture, 201), estimated_cost_cny: '2.00', estimate_basis: 'fixture price' }
    await freezeForSubmit(fixture, 203)
    const second = await freezeForSubmit(fixture, 202)
    const prior = paidVideoIntent.stateSchema.parse(fixture.ctx.sessionProjections.checkpoint(agent.session).jubianPaidVideoIntent?.val)
    const name = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify([agent.id, ...parts])).digest('hex')
    const folder = join(ledger.root, 'video-prepared-receipts')
    const receipt = name(prior.messageId, fixture.board.scriptId, 202, second.idempotency_key)
    const member = join(folder, name(prior.messageId), receipt)
    expect(JSON.parse(await readFile(member, 'utf8'))).toMatchObject({ card: 202, key: second.idempotency_key })
    expect(await readFile(join(folder, receipt), 'utf8')).toBe('prepared')
    if (loss === 'member' || loss === 'both') await rm(member)
    if (loss === 'receipt' || loss === 'both') await rm(join(folder, receipt))
    await follow('不打断你，只问一下现在做到哪一步了？')
    await follow('请直接提交生成视频')
    expect(await freezeForSubmit(fixture, 202)).toEqual(second)
    const proposal = { operation: 'generate', script_id: fixture.board.scriptId, include: [201] }
    const checked = await fixture.invoke({ method: 'check_video_scope', ...first, actions: proposal })
    expect(checked.value).toMatchObject({ items: [{ storyboard_id: 201, prior_receipt: true }], put_sent: false })
    const submit = { method: 'submit_video', ...first }
    if (loss === 'intact') {
      expect(checked.value).toHaveProperty('actions.checked_ref')
      const { actions } = checked.value as { actions: unknown }
      expect((await fixture.invoke({ ...submit, actions })).isError).toBe(false)
      await fixture.invoke({ ...submit, actions })
      expect(fixture.paidWrites).toEqual([201])
      expect(await ledger.records()).toMatchObject([{ idempotency_key: first.idempotency_key, outcome: 'accepted' }])
    } else {
      expect(checked.value).not.toHaveProperty('actions.checked_ref')
      expect((await fixture.invoke(submit)).isError).toBe(true)
      expect((await fixture.invoke({ ...submit, actions: proposal })).isError).toBe(true)
      expect(fixture.paidWrites).toEqual([])
      expect(await ledger.records()).toEqual([])
    }
  })

it('MED-460 rejects an empty group key without replacing the original receipts', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '生成第9集' })
  const { agent, ledger } = fixture
  const say = async (text: string) => {
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await agent.whenIdle()
  }
  await say('先准备第十一集P1和P2的分镜卡预览，不要提交')
  const first = { ...await freezeForSubmit(fixture, 201), estimated_cost_cny: '2.00', estimate_basis: 'fixture price' }
  const second = await freezeForSubmit(fixture, 202)
  const prepared = paidVideoIntent.stateSchema.parse(fixture.ctx.sessionProjections.checkpoint(agent.session).jubianPaidVideoIntent?.val)
  const folder = join(ledger.root, 'video-prepared-receipts')
  const idFor = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify([agent.id, ...parts])).digest('hex')
  const round = idFor(prepared.messageId)
  const proof = idFor(prepared.messageId, fixture.board.scriptId, 202, second.idempotency_key)
  const pointer = join(folder, idFor(fixture.board.scriptId, 202))
  const member = join(folder, round, proof)
  const receipt = join(folder, proof)
  const savedPointer = await readFile(pointer, 'utf8')
  const savedMember = await readFile(member, 'utf8')
  const savedCursor = await readFile(pointer + '.cursor', 'utf8')
  const reference: unknown = JSON.parse(savedPointer)
  expect(reference).toEqual([expect.any(String), second.idempotency_key])
  expect(await readFile(receipt, 'utf8')).toBe('prepared')
  await say('请直接提交生成视频')
  const actionRequest = { operation: 'generate', script_id: fixture.board.scriptId, include: [201] }
  const check = () => fixture.invoke({ method: 'check_video_scope', ...first, actions: actionRequest })
  const valid = await check()
  expect(valid.value, JSON.stringify(valid.content)).toHaveProperty('actions.checked_ref')
  const { actions } = valid.value as { actions: unknown }
  const submit = () => fixture.invoke({ method: 'submit_video', ...first, actions })
  if (!Array.isArray(reference) || typeof reference[0] !== 'string') throw new Error('Missing native group pointer')
  const broken = JSON.stringify([reference[0], ''])
  await writeFile(pointer, broken)
  expect((await check()).value).not.toHaveProperty('actions.checked_ref')
  expect((await submit()).isError).toBe(true)
  expect(fixture.paidWrites).toEqual([])
  expect(await ledger.records()).toEqual([])
  expect(await readFile(pointer, 'utf8')).toBe(broken)
  expect(await readFile(pointer + '.cursor', 'utf8')).toBe(savedCursor)
  expect(await readFile(member, 'utf8')).toBe(savedMember)
  expect(await readFile(receipt, 'utf8')).toBe('prepared')
  await writeFile(pointer, savedPointer)
  expect((await check()).value).toHaveProperty('actions.checked_ref')
  expect((await submit()).isError).toBe(false)
  expect(fixture.paidWrites).toEqual([201])
  expect(await ledger.records()).toMatchObject([{ idempotency_key: first.idempotency_key, outcome: 'accepted' }])
})

it.each(['later', 'restarted', 'counted', 'count-full', 'count-spaced', 'count-cards', 'count-episode', 'whole', 'original-whole',
  'interrupted', 'blocked-folder', 'incomplete', 'pause', 'price', 'version', 'restored', 'original-restored', 'subset-restored',
  'reserved', 'reserved-inventory', 'same', 'outside', 'outside-change'])(
  'MED-417 prior preparation window: %s', async (mode) => {
    const canvasPrompts: Record<number, string> = {}
    const canvasTitles: Record<number, string> = { ...scopeCanvas.canvasTitles }
    let rate = 15
    const fixture = await host({ ...scopeCanvas, humanRequest: '生成第9集', canvasPrompts, canvasTitles, restorable: mode === 'restarted',
      ...(mode === 'price' ? { minuteRate: () => rate } : {}) })
    const { ledger } = fixture
    let agent = fixture.agent
    const follow = async (text: string) => {
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
      await agent.whenIdle()
    }
    const prepare = async (id: number) => ({ ...await freezeForSubmit(fixture, id),
      estimated_cost_cny: '2.00', estimate_basis: 'fixture price' })
    await follow(mode === 'original-whole' ? '先准备第十一集P1和P2的全部分镜卡预览，不要提交'
      : mode === 'subset-restored' ? '先准备第十一集P1和P2和P3的分镜卡预览，不要提交' : '先准备第十一集P1和P2的分镜卡预览，不要提交')
    if (mode === 'interrupted' || mode === 'blocked-folder') {
      const state = paidVideoIntent.stateSchema.parse(fixture.ctx.sessionProjections.checkpoint(agent.session).jubianPaidVideoIntent?.val)
      const folder = join(ledger.root, 'video-prepared-receipts')
      const obstacle = mode === 'blocked-folder' ? folder
        : join(folder, createHash('sha256').update(JSON.stringify([agent.id, state.messageId])).digest('hex'))
      await mkdir(dirname(obstacle), { recursive: true })
      await writeFile(obstacle, 'unavailable', { flag: 'wx' })
      const incomplete = await fixture.invoke({ method: 'prepare_video', storyboard_id: 202, project_dir: fixture.root })
      const warnings: unknown = expect.arrayContaining([expect.stringContaining('未能保存本轮预览回执')])
      expect(incomplete.value).toMatchObject({ warnings })
      await rm(obstacle)
    }
    const first = await prepare(201)
    const outside = await prepare(203)
    if (mode === 'original-restored') {
      canvasPrompts[201] = '@[Lead](lead) returns to the doorway.'
      expect((await prepare(201)).idempotency_key).not.toBe(first.idempotency_key)
      delete canvasPrompts[201]
      expect(await prepare(201)).toEqual(first)
    }
    const afterReservation = mode === 'reserved' || mode === 'reserved-inventory'
    const complete = afterReservation || ['version', 'restored', 'same', 'count-full'].includes(mode)
    const second = complete ? await prepare(202) : undefined
    await follow('不打断你，只问一下现在做到哪一步了？')
    await follow(mode === 'count-spaced' ? '这 2 包直接生成视频' : mode === 'count-cards' ? '这两个分镜卡直接生成视频'
      : mode === 'count-episode' ? '这一集直接生成视频' : mode.startsWith('count') ? '这两包直接生成视频'
        : mode === 'whole' ? '把刚才准备好的分镜卡全部生成视频' : '请直接提交生成视频')
    const later = await prepare(202)
    const view = paidVideoIntent.stateSchema.parse(fixture.ctx.sessionProjections.checkpoint(agent.session).jubianPaidVideoIntent?.val)
    if (second) expect(later).toEqual(second)
    if (fixture.handle) {
      await fixture.ctx.sessions.flush(agent.session)
      await fixture.handle.dispose()
      agent = (await fixture.ctx.agents.resume({ resumeSessionId: agent.id, agentOptions: selection })).agent
    }
    const invoke = resumedVideoTool(fixture, agent)
    const check = (id: number, item: PricedPreview) => invoke('window-check-' + String(id), { method: 'check_video_scope', ...item,
      actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [id] } })
    if (!complete) expect((await check(202, later)).value ?? {}).not.toHaveProperty('actions.checked_ref')
    if (mode === 'subset-restored') expect((await check(203, outside)).value).toHaveProperty('actions.checked_ref')
    else expect((await check(203, outside)).value ?? {}).not.toHaveProperty('actions.checked_ref')
    const checked = await check(201, first)
    const submit = { method: 'submit_video', ...first }
    const blocked = mode.startsWith('count') && !complete
      || ['whole', 'original-whole', 'interrupted', 'blocked-folder', 'original-restored'].includes(mode)
    if (blocked) expect(checked.value ?? {}).not.toHaveProperty('actions.checked_ref')
    if (mode === 'original-whole') expect(view.boundaryPreviewGroup?.selection).not.toBe('prepared')
    else if (mode === 'count-episode') expect(view.boundaryPreviewGroup?.selection).toEqual([{ unit: 'episode', value: 1 }])
    else if (mode.startsWith('count')) expect(view.boundaryPreviewGroup?.selection).toEqual([{ unit: 'selected', value: 2 }])
    else expect(view.boundaryPreviewGroup?.selection).toBe(mode === 'whole' ? 'whole' : 'prepared')
    if (blocked) {
      expect((await invoke('window-raw', submit)).isError).toBe(true)
      expect(fixture.paidWrites).toEqual([])
      expect(await ledger.records()).toEqual([])
      return
    }
    expect(checked.value, JSON.stringify(checked.content)).toHaveProperty('actions.checked_ref')
    const { actions } = checked.value as { actions: unknown }
    const replace = async (id: number, original: PricedPreview) => {
      canvasPrompts[id] = '@[Lead](lead) returns to the doorway.'
      expect((await prepare(id)).idempotency_key).not.toBe(original.idempotency_key)
      if (mode !== 'version' && mode !== 'outside-change') {
        Reflect.deleteProperty(canvasPrompts, id)
        expect(await prepare(id)).toEqual(original)
      }
    }
    if (mode === 'version' || mode === 'restored') await replace(202, later)
    if (mode.startsWith('outside') || mode === 'subset-restored') await replace(203, outside)
    if (mode === 'pause') await follow('暂停制作，不要再下单。')
    if (mode === 'price') rate *= 2
    if (mode === 'incomplete') {
      const warnings = new Set<string>()
      const record = scopeEvidence.preparedVideoRecorder(fixture.ctx, { stateOf: () => view }, agent, ledger.root, warnings)
      record?.({ projectDir: fixture.root, scriptId: fixture.board.scriptId, storyboardId: 202, episode: 11 })
      expect(warnings.size).toBe(1)
    }
    let reserved = false
    if (afterReservation) {
      type Begin = JubianLedger['beginChecked']
      const begin: (this: JubianLedger, ...args: Parameters<Begin>) => ReturnType<Begin> = Reflect.get(JubianLedger.prototype, 'beginChecked')
      const fence = vi.spyOn(JubianLedger.prototype, 'beginChecked').mockImplementation(async function (this: JubianLedger, ...args) {
        const result = await begin.apply(this, args)
        if (!reserved && this.root === ledger.root) {
          reserved = true
          if (mode === 'reserved-inventory') canvasTitles[204] = 'EP11-P2'
          else await replace(202, later)
        }
        return result
      })
      onTestFinished(() => { fence.mockRestore() })
    }
    const sent = await invoke('window-submit', { ...submit, actions })
    await invoke('window-replay', { ...submit, actions })
    expect(reserved).toBe(afterReservation)
    if (afterReservation || ['version', 'restored', 'subset-restored', 'incomplete', 'pause', 'price'].includes(mode)) {
      expect(fixture.paidWrites).toEqual([])
      if (mode === 'price') expect(JSON.stringify(sent.content)).toContain('4.00')
      else expect((await check(201, first)).value ?? {}).not.toHaveProperty('actions.checked_ref')
      if (afterReservation) {
        expect(await ledger.records()).toMatchObject([{ idempotency_key: first.idempotency_key, outcome: 'unknown' }])
      } else expect(await ledger.records()).toEqual([])
    } else {
      expect(sent.isError, JSON.stringify(sent.content)).toBe(false)
      expect(fixture.paidWrites).toEqual([201])
      expect(await ledger.records()).toMatchObject([{ idempotency_key: first.idempotency_key, outcome: 'accepted' }])
    }
    expect(await ledger.find(later.idempotency_key)).toBeUndefined()
    expect(await ledger.find(outside.idempotency_key)).toBeUndefined()
  })

it.each(['legacy', 'legacy-partial', 'legacy-change', 'legacy-both', 'absent', 'partial-line', 'cut-tail', 'no-stamp', 'empty-member',
  'changed-member', 'gap', 'moved', 'cursor', 'lost-cursor', 'unreadable', 'incomplete', 'changed-counter', 'old-receipt'])(
  'MED-417 validates the original round independently of current receipts: %s', async (fault) => {
    const canvasPrompts: Record<number, string> = {}
    const canvasTitles: Record<number, string> = { ...scopeCanvas.canvasTitles }
    const fixture = await host({ ...scopeCanvas, humanRequest: '生成第9集', canvasPrompts, canvasTitles })
    const { agent, ledger } = fixture
    const follow = async (text: string) => {
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
      await agent.whenIdle()
    }
    await follow('先准备第十一集P1和P2的分镜卡预览，不要提交')
    const first = { ...await freezeForSubmit(fixture, 201), estimated_cost_cny: '2.00', estimate_basis: 'fixture price' }
    const other = await freezeForSubmit(fixture, 203)
    const complete = ['legacy', 'legacy-change', 'legacy-both', 'absent', 'cut-tail', 'moved'].includes(fault)
    const second = complete ? await freezeForSubmit(fixture, 202) : undefined
    const state = paidVideoIntent.stateSchema.parse(fixture.ctx.sessionProjections.checkpoint(agent.session).jubianPaidVideoIntent?.val)
    const folder = join(ledger.root, 'video-prepared-receipts')
    const script = fixture.board.scriptId
    const digest = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify([agent.id, ...parts])).digest('hex')
    const group = join(folder, digest(state.messageId))
    const index = group + '.window'
    const cursor = (id: number) => join(folder, digest(script, id) + '.cursor')
    const member = join(group, digest(state.messageId, script, 201, first.idempotency_key))
    const raw = await readFile(member, 'utf8')
    const original = JSON.parse(raw) as { revision?: string; card: number; pack: number }
    const revision: unknown = expect.any(String)
    expect(original).toMatchObject({ card: 201, pack: 1, revision })
    const entries = await readFile(index, 'utf8')
    expect(entries).toContain(raw)
    if (fault.startsWith('legacy')) {
      await rm(index)
      await rm(group + '.seal')
      for (const name of await readdir(group)) {
        const file = join(group, name)
        const record = JSON.parse(await readFile(file, 'utf8')) as { revision?: string; card: number }
        delete record.revision
        await writeFile(file, JSON.stringify(record))
        await rm(cursor(record.card))
        if (fault === 'legacy-both' && record.card === 202) {
          await rm(file)
          await rm(join(folder, name))
        }
      }
    } else if (fault === 'cut-tail' && second) {
      const receipt = digest(state.messageId, script, 202, second.idempotency_key)
      const record = await readFile(join(group, receipt), 'utf8')
      expect(entries.endsWith(record + '\n')).toBe(true)
      await rm(join(folder, receipt))
      await rm(join(group, receipt))
      await writeFile(index, entries.slice(0, -record.length - 1))
    } else if (fault === 'absent') await rm(index)
    else if (fault === 'partial-line') await writeFile(index, entries.slice(0, -1))
    else if (fault === 'no-stamp') {
      delete original.revision
      await writeFile(index, entries.replace(raw, JSON.stringify(original)))
    } else if (fault === 'empty-member') await writeFile(member, '')
    else if (fault === 'changed-member') await writeFile(member, JSON.stringify({ ...original, pack: 2 }))
    else if (fault === 'gap') await writeFile(index, entries.replace(raw + '\n', ''))
    else if (fault === 'moved') {
      delete canvasTitles[202]
      canvasTitles[204] = 'EP11-P2'
    }
    else if (fault === 'cursor') await writeFile(cursor(201), '{')
    else if (fault === 'lost-cursor') await rm(cursor(201))
    else if (fault === 'unreadable') {
      await rm(index)
      await mkdir(index)
    } else if (fault === 'incomplete') {
      await writeFile(join(ledger.root, 'video-prepared-' + basename(group) + '.pending'), 'unfinished', { flag: 'wx' })
    } else if (fault === 'changed-counter') {
      const head: unknown = JSON.parse(await readFile(cursor(201), 'utf8'))
      if (!head || typeof head !== 'object' || !('changes' in head) || typeof head.changes !== 'number') {
        throw new Error('Expected a numeric preview cursor counter')
      }
      await writeFile(cursor(201), JSON.stringify({ ...head, changes: head.changes + 1 }))
    } else await rm(join(folder, digest(state.messageId, script, 203, other.idempotency_key)))
    await follow('按刚才准备好的分镜卡，直接生成视频')
    if (fault === 'legacy-change') {
      canvasPrompts[202] = '@[Lead](lead) returns to the doorway.'
      expect((await freezeForSubmit(fixture, 202)).idempotency_key).not.toBe(second?.idempotency_key)
      delete canvasPrompts[202]
    }
    const later = await freezeForSubmit(fixture, fault === 'moved' ? 204 : 202)
    if (second && fault !== 'moved') expect(later).toEqual(second)
    const actions = { operation: 'generate', script_id: script, include: [201] }
    const check = await fixture.invoke({ method: 'check_video_scope', ...first, actions })
    const submit = { method: 'submit_video', ...first }
    if (fault === 'legacy') {
      expect(check.value, JSON.stringify(check.content)).toHaveProperty('actions.checked_ref')
      const issued = (check.value as { actions: unknown }).actions
      await fixture.invoke({ ...submit, actions: issued })
      await fixture.invoke({ ...submit, actions: issued })
      expect(fixture.paidWrites).toEqual([201])
      expect(await ledger.records()).toMatchObject([{ idempotency_key: first.idempotency_key, outcome: 'accepted' }])
    } else {
      expect(check.value, JSON.stringify(check.content)).not.toHaveProperty('actions.checked_ref')
      expect((await fixture.invoke({ ...submit, actions })).isError).toBe(true)
      expect(fixture.paidWrites).toEqual([])
      expect(await ledger.records()).toEqual([])
    }
    expect(await ledger.find(later.idempotency_key)).toBeUndefined()
    expect(await ledger.find(other.idempotency_key)).toBeUndefined()
  })

it('MED-417 does not turn a partial presentation into per-card permission', () =>
  exerciseNativeReview({ first: '先准备第31集P1和P2的分镜卡预览，不要提交', next: '请直接提交生成视频',
    receipts: [201, 202], files: [201], groups: [[], [201, 202]], route: 'incomplete' }))

it('MED-417 refuses an empty original intersection even if every selected pack is prepared later', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '生成第9集' })
  const follow = async (text: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  await follow('先准备第十一集P1和P2的分镜卡预览，不要提交')
  const outside = await freezeForSubmit(fixture, 203)
  await follow('请直接提交生成视频')
  const first = await freezeForSubmit(fixture, 201)
  const second = await freezeForSubmit(fixture, 202)
  for (const [id, preview] of [[201, first], [202, second], [203, outside]] as const) {
    const item = { ...preview, estimated_cost_cny: '2.00', estimate_basis: 'fixture' }
    const actions = { operation: 'generate', script_id: fixture.board.scriptId, include: [id] }
    expect((await fixture.invoke({ method: 'check_video_scope', ...item, actions })).value ?? {}).not.toHaveProperty('actions.checked_ref')
    expect((await fixture.invoke({ method: 'submit_video', ...item, actions })).isError).toBe(true)
    expect(await fixture.ledger.find(item.idempotency_key)).toBeUndefined()
  }
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it('MED-417 submits only the two original prepared keys even after a third is prepared', async () => {
  const fixture = await host({ ...scopeCanvas, humanRequest: '生成第9集' })
  const follow = async (text: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const prepare = async (card: number) => ({ ...await freezeForSubmit(fixture, card), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  await follow('先准备第十一集P1和P2和P3的分镜卡预览，不要提交')
  const originals = [await prepare(201), await prepare(203)]
  await follow('按刚才准备好的分镜卡，直接生成视频')
  const check = (video_previews: PricedPreview[], include: number[]) => fixture.invoke({ method: 'check_video_scope', video_previews,
    actions: { operation: 'generate', script_id: fixture.board.scriptId, include } })
  const checked = await check(originals, [201, 203])
  expect(checked.value, JSON.stringify(checked.content)).toHaveProperty('actions.checked_ref')
  const later = await prepare(202)
  const mixed = await check([...originals, later], [201, 203, 202])
  expect(mixed.value ?? {}).not.toHaveProperty('actions.checked_ref')
  const submit = { method: 'submit_video_batch', video_previews: originals, actions: (checked.value as { actions: unknown }).actions }
  expect((await fixture.invoke(submit)).isError).toBe(false)
  await fixture.invoke(submit)
  expect(fixture.paidWrites.toSorted()).toEqual([201, 203])
  expect(await fixture.ledger.records()).toHaveLength(2)
  for (const item of originals) expect(await fixture.ledger.find(item.idempotency_key)).toMatchObject({ outcome: 'accepted' })
  expect(await fixture.ledger.find(later.idempotency_key)).toBeUndefined()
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
  const brief = '按顺序给《测试剧》第05～09集生成视频，剧变项目900000123。\n只做第5至9集。'
  const f = await host({ recorded: false, requireVideoIntent: true, projectId: 900000123, humanRequest: brief, projectTitle: '测试剧' })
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
  ['按顺序给《测试剧》第01～30集生成视频，剧变项目900000123。\n从第六集开始，先做五集。', '', [6, 7, 8, 9, 10]],
] as const)('limits paid provider requests to the named ordinal or count for %s %s', async (original, clarification, allowed) => {
  const f = await host({ recorded: false, requireVideoIntent: true, numberedBoards: true, projectId: 900000123,
    humanRequest: original, ...(original.includes('《测试剧》') ? { projectTitle: '测试剧' } : {}) })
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
    const blocked = assertPaidVideoIntent(f.ctx, { stateOf: () => state }, f.agent,
      { projectDir: f.root, scriptId: 999000123, episode: 7 }, f.ledger.root)
    await expect(blocked).rejects.toThrow(/前一条范围.*只读对账.*不重问已知集数或费用/u)
    await expect(blocked).rejects.not.toThrow(/一句话|复述|复制/u)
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

it.each(['single', 'multiple', 'recorded'] as const)('preflights only a viable one-card confirmation: %s', async (mode) => {
  const fixture = await host({ recorded: false, requireVideoIntent: true, humanRequest: '生成这一镜。',
    sharedCanvas: true, canvasTitles: { 201: 'EP09-P1', 202: 'EP09-P2' },
    placements: { 201: { episodeId: 9, episodeCount: 9, sortOrder: 1 }, 202: { episodeId: 9, episodeCount: 9, sortOrder: 2 } } })
  const video_previews = await Promise.all((mode === 'single' ? [201] : [201, 202]).map(async card => ({
    ...await freezeForSubmit(fixture, card), estimated_cost_cny: '1.00', estimate_basis: 'fixture price',
  })))
  if (mode === 'recorded') {
    const item = video_previews[1]!
    const frozen = JSON.parse(await readFile(item.preview_path, 'utf8')) as { payload: Record<string, unknown> }
    await fixture.ledger.begin({ idempotencyKey: item.idempotency_key, scriptId: fixture.board.scriptId,
      method: 'storyboard_native_submit', requestSha256: bodyHash(frozen.payload) })
    await fixture.ledger.settle(item.idempotency_key, { outcome: 'unknown', httpStatus: null, applicationCode: null, responseSha256: null })
  }
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const actions = { operation: 'generate', script_id: fixture.board.scriptId, include: mode === 'single' ? [201] : [201, 202] }
  const probe = await fixture.invoke({ method: 'check_video_scope', video_previews, actions })
  if (mode === 'multiple') {
    expect(probe.value).toMatchObject({ items: [{ status: 'not_covered' }, { status: 'not_covered' }], put_sent: false })
    expect(probe.value).not.toHaveProperty('actions.checked_ref')
    expect(probe.value).not.toHaveProperty('items.0.confirmation_kind')
    expect(probe.value).not.toHaveProperty('items.1.confirmation_kind')
    expect((await fixture.invoke({ method: 'submit_video_batch', video_previews })).isError).toBe(true)
  } else {
    expect(probe.value, JSON.stringify(probe.content)).toHaveProperty('actions.checked_ref')
    expect(probe.value).toMatchObject({ items: [{ status: 'needs_confirmation' },
      ...(mode === 'recorded' ? [{ status: 'needs_confirmation' }] : [])], put_sent: false })
  }
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.requests.filter(row => row.method === 'PUT')).toEqual([])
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

async function ordinaryFamily(generationWatch = true, humanRequest = '生成第9集P1', withInventory = false,
  upscaleAllowanceReview = false, providerTaskRows?: ReadonlyMap<number, Record<string, unknown>>) {
  const responses: ConstructorParameters<typeof MockAdapter>[0] = [textResponse('准备原分镜')]
  const fixture = await host({ recorded: false, requireVideoIntent: true, humanRequest, responses, generationWatch, upscaleAllowanceReview,
    ...(providerTaskRows ? { providerTaskRows } : {}),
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

it('MED-498 captures an original subject only from a single native owner message', async () => {
  const request = '把第8集的庭院镜头做成视频。'
  const fixture = await host({ ...scopeCanvas, loopback: false,
    responses: Array.from({ length: 7 }, () => textResponse('保留原卡。')),
    humanRequest: '先准备预览，不提交。', canvasTitles: { 201: 'EP08-P1' },
    placements: { 201: { episodeId: 308, episodeCount: 8, sortOrder: 1 } } })
  const { saveFileVerbatim } = await import('../../../attachment/attachment-local/src/file-store.ts')
  const attachment = await saveFileVerbatim(join(fixture.root, 'attachments', 'v1'), { data: Buffer.from(request), name: 'suggestion.txt' })
  const { agent, ledger } = fixture
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const preview = { ...await freezeForSubmit(fixture, 201), estimated_cost_cny: '1.00', estimate_basis: 'fixture price' }
  const actions = { operation: 'generate', script_id: fixture.board.scriptId, include: [201] }
  const say = async (message: ReturnType<typeof createUserMessage>) => {
    agent.followup(message)
    await agent.whenIdle()
    const event = agent.session.snapshotEvents().findLast(event => event.type === 'user/message')
    if (!event) throw new Error('Expected a committed native user message')
    expect(event.data.content).toEqual(message.content)
    return scopeEvidence.contextPath(ledger.root, agent.session.id, event.data.id) + '.object'
  }
  for (const message of [
    createUserMessage({ source: { kind: 'user', principal: { kind: 'fixture-peer' } }, content: [{ type: 'text', text: request }] }),
    createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: `同事说：“${request}”` }] }),
    createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: request }, { type: 'file', attachment }] }),
    createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: request }, { type: 'text', text: '只看这段文字。' }] }),
  ]) {
    const proof = await say(message)
    await expect(readFile(proof, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    const check = await fixture.invoke({ method: 'check_video_scope', ...preview, actions })
    expect(check.value, JSON.stringify(check.content)).toMatchObject({ put_sent: false, items: [{ status: 'not_covered' }] })
    expect(check.value).not.toHaveProperty('actions.checked_ref')
    expect((await fixture.invoke({ method: 'submit_video', ...preview })).isError).toBe(true)
  }
  const proof = await say(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: request }] }))
  expect(JSON.parse(await readFile(proof, 'utf8'))).toEqual({ script: fixture.board.scriptId, label: '庭院' })
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.requests.filter(request => request.method === 'PUT')).toEqual([])
  expect(await ledger.records()).toEqual([])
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

it('ordinary HD handoff returns source and quote evidence to the child without approving or billing', async () => {
  const fixture = await ordinaryFamily(true, '第9集选好的原片转高清，最高3元。', false, true)
  const scriptId = fixture.board.scriptId
  fixture.historicalTasks.push({ id: 47, scriptId, taskType: 1, taskStatus: 'succeeded', taskName: 'EP09-P1',
    episodeId: 9, episodeCount: 9 })
  fixture.historicalChildren.push({ id: 721, firstResultId: 721, aigcVideoTaskId: 47, taskStatus: 'succeeded', duration: 8,
    resultList: [{ tosVideoUrl: 'https://fixture.invalid/source.mp4?token=secret-fixture' }] })
  const budget = await fixture.ctx.jubianBudget.read(scriptId)
  const hd = (id: string, projectId: number) => toolCallResponse(id, 'jubian_video',
    { method: 'upscale', script_id: projectId, task_id: 47, upscale_provider: 'jubian', idempotency_key: 'child-hd' })
  const child = await fixture.runChild([hd('child-hd', scriptId), hd('cross-project-hd', scriptId + 1),
    toolCallResponse('child-hd-budget', 'jubian_budget', { action: 'update_upscale_batch', script_id: scriptId,
      project_dir: fixture.root, source_task_ids: [47], batch_id: 'child-hd', limit_cny: '3.00', expected_revision: budget.revision }),
    textResponse('只回传核验结果。')])
  const [same, different, allowance] = child.results
  if (!same || !different || !allowance) throw new Error('Expected all HD handoff responses')
  expect(same.isError, JSON.stringify(same.content)).toBe(false)
  expect(returnedPayload(same)).toMatchObject({ status: 'handoff_required', submitted: false, can_submit_here: false,
    verified_sources: [{ task_id: 47, episode: 9, pack: 1, result_id: 721, quote_cny: '1.00' }], missing: ['parent_review'] })
  expect(JSON.stringify(same.content)).not.toMatch(/fixture\.invalid|secret-fixture/u)
  expect(different.isError).toBe(true)
  expect(returnedPayload(allowance)).toMatchObject({ status: 'handoff_required', submitted: false, budget_updated: false })
  expect(fixture.requests.every(({ method, path }) => method === 'GET'
    || (method === 'POST' && path === '/admin/aigc/video/task/sub/list'))).toBe(true)
  expect(await fixture.ctx.jubianBudget.read(scriptId)).toEqual(budget)
  expect(await fixture.ledger.records()).toEqual([])
})

it.each([
  { label: 'missing bound project', hasProject: false, resolution: '1080p', missing: ['bound_source', 'quote'] },
  { label: 'different output specification', hasProject: true, resolution: '720p', missing: ['selected_route_quote', 'selected_route_orders'] },
  { label: 'already queued original order', hasProject: true, resolution: '1080p', missing: ['order_status'] },
])('MED-434 reads back a child HD request without spending: $label', async ({ hasProject, resolution, missing }) => {
  const detail = new Map<number, Record<string, unknown>>()
  const fixture = await ordinaryFamily(true, '第9集选好的原片转高清，最高3元。', false, true, detail)
  const scriptId = fixture.board.scriptId
  const order = { id: 651, scriptId, taskType: 20, taskStatus: 'running', episodeId: 9, episodeCount: 9,
    parentResultId: 721, estimatedCost: '1.00' }
  detail.set(651, order)
  fixture.historicalTasks.push(
    { id: 47, scriptId, taskType: 1, taskStatus: 'succeeded', taskName: 'EP09-P1', episodeId: 9, episodeCount: 9 },
    order,
  )
  fixture.historicalChildren.push({ id: 721, firstResultId: 721, parentResultId: 721, aigcVideoTaskId: 47,
    taskStatus: 'succeeded', duration: 8, resultList: [{ tosVideoUrl: 'https://fixture.invalid/source.mp4' }] })
  const original = await fixture.ctx.jubianBudget.read(scriptId)
  const { results } = await fixture.runChild([toolCallResponse('child-original-hd', 'jubian_video', {
    method: 'upscale', ...(hasProject ? { script_id: scriptId } : {}), task_id: 47,
    upscale_provider: 'jubian', resolution, idempotency_key: 'child-hd',
  }), textResponse('只回读，不提交。')])
  const [result] = results
  if (!result) throw new Error('Expected a child HD tool result')
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  const value = returnedPayload(result)
  expect(value).toMatchObject({ status: 'handoff_required', submitted: false, can_submit_here: false, missing })
  if (hasProject) expect(value).toMatchObject({ cloud_orders: [{ order_id: '651', source_task_id: 47, actual_cny: null, reserved_cny: '1.00' }] })
  else expect(value).not.toHaveProperty('cloud_orders')
  expect(value).not.toHaveProperty('verified_sources')
  expect(fixture.requests.every(({ method, path }) => method === 'GET' ||
    (method === 'POST' && path === '/admin/aigc/video/task/sub/list'))).toBe(true)
  expect(await fixture.ctx.jubianBudget.read(scriptId)).toEqual(original)
  expect(await fixture.ledger.records()).toEqual([])
})

it.each(['cwd detached', 'runtime released', 'released during read', 'resume without selection', 'aborted'] as const)(
  'MED-434 goal reads cannot carry an execution instruction after %s', async (mode) => {
    const fixture = await host({ requireVideoIntent: true, recorded: false,
      humanRequest: '生成第9集到第11集的视频。', generationWatch: true, restorable: true })
    const { ctx, agent } = fixture
    const before = await fixture.ledger.records()
    const observe = ctx.get('goalReadObservationSource')
    const progress = ctx.get('goalReadProgressNote')
    const handoff = ctx.get('goalLocalReadHandoff')
    if (!observe || !progress || !handoff) throw new Error('Missing native goal readers')
    const history = agent.session.snapshotEvents()
    const owner = history.findLast(event => event.type === 'user/message' && event.data.source.kind === 'user')
    if (owner?.type !== 'user/message') throw new Error('Missing native owner message')
    const cancellation = new AbortController()
    const handle = fixture.handle
    if (!handle) throw new Error('Missing restorable goal reader session')
    if (mode === 'cwd detached') await fixture.directoryFiber.dispose()
    if (mode === 'runtime released') await handle.dispose()
    if (mode === 'aborted') cancellation.abort()
    if (mode === 'resume without selection') {
      const service = ctx.get('jubianVideoSelection')
      expect(service?.current(agent)).toBeNull()
    }
    if (mode === 'cwd detached' || mode === 'runtime released') expect(observe(agent, history)).toBeUndefined()
    const reading = progress(agent, owner.data.id, history, cancellation.signal)
    if (mode === 'released during read') await handle.dispose()
    expect(await reading).toBeUndefined()
    expect(await handoff(agent, owner.data.id, history, cancellation.signal,
      mode === 'resume without selection' ? 'goal-resume' : undefined)).toBeUndefined()
    expect(fixture.paidWrites).toEqual([])
    expect(await fixture.ledger.records()).toEqual(before)
  },
)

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
  const f = await host({ recorded: false, preserveTempAlias: true })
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

async function trialDispatch(options: { reject?: boolean; canvasPrompts?: Record<number, string> } = {}) {
  const canvasTitles = { 201: 'EP09-P1', 202: 'EP09-P2', 203: 'EP26-P1' }
  const fixture = await host({ requireVideoIntent: true, recorded: false, loopback: true,
    humanRequest: '先生成ep9-p1给我看看', sharedCanvas: true, videoBatchMaxItems: 3, canvasTitles,
    ...(options.reject ? { rejectPaidBoard: 201 } : {}),
    ...(options.canvasPrompts ? { canvasPrompts: options.canvasPrompts } : {}),
    placements: { 201: { episodeId: 9, episodeCount: 9, sortOrder: 1 },
      202: { episodeId: 9, episodeCount: 9, sortOrder: 2 }, 203: { episodeId: 26, episodeCount: 26, sortOrder: 1 } } })
  const ask = vi.fn(async () => ({ answers: [{ selected: ['仅保留预览'] }] }))
  fixture.ctx.provide('userQuestions', { ask })
  const say = async (text: string) => {
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await fixture.agent.whenIdle()
  }
  const cards = new Map<number, PricedPreview>()
  for (const id of [201, 202, 203]) {
    cards.set(id, { ...await freezeForSubmit(fixture, id), estimated_cost_cny: '1.00', estimate_basis: 'fixture' })
  }
  const check = async (id: number) => {
    const result = await fixture.invoke({ method: 'check_video_scope', video_previews: [cards.get(id)],
      actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [id] } })
    return result.value as { actions?: { checked_ref?: string }; items?: { status: string }[] } | undefined
  }
  const submit = (id: number, actions: unknown, amount = '1.00') => fixture.invoke({
    method: 'submit_video', ...cards.get(id), estimated_cost_cny: amount, actions,
  })
  return { fixture, canvasTitles, cards, ask, say, check, submit }
}

const trialProofRequired = '无法核实同一项目、同集原卡的受理记录。请按原键查单，不换卡或重发。'
const menuProofRequired = '无法核实本次指代对应的原模型选择。保留预览和原单，不新增付费提交。'

it.each(['directory', 'truncated', 'other-project', 'other-card', 'other-key', 'duplicate'] as const)(
  'MED-446 refuses a checked replacement after damage to the accepted trial: %s', async (fault) => {
    const { fixture, cards, ask, say, check, submit } = await trialDispatch()
    const { ledger, board, paidWrites } = fixture
    const first = cards.get(201)!
    const next = cards.get(202)!
    const initial = await check(201)
    expect(initial?.actions?.checked_ref).toEqual(expect.any(String))
    expect((await submit(201, initial?.actions)).value).toMatchObject({ put_sent: true })
    const accepted = await ledger.records()
    expect(accepted).toMatchObject([{ outcome: 'accepted', method: 'storyboard_native_submit',
      script_id: board.scriptId, video_storyboard_id: 201, idempotency_key: first.idempotency_key }])
    if (fault === 'duplicate') await say('只做EP09-P01')
    await say('换 EP09-P02')
    const replacement = await check(202)
    expect(replacement).toMatchObject({ items: [{ status: 'covered' }], actions: { include: [202] } })
    expect(replacement?.actions?.checked_ref).toEqual(expect.any(String))
    const folder = join(ledger.root, 'video-intent-projects')
    const slots = (await readdir(folder)).filter(name => name.endsWith('.9.1'))
    expect(slots).toHaveLength(1)
    const path = join(folder, slots[0]!)
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual([board.scriptId, 201, first.idempotency_key])
    if (fault === 'directory') {
      await rm(path)
      await mkdir(path)
    } else if (fault === 'duplicate') {
      const checkpoint = fixture.ctx.sessionProjections.checkpoint(fixture.agent.session)
      const state = paidVideoIntent.stateSchema.parse(checkpoint.jubianPaidVideoIntent?.val)
      const origin = state.trialOrigin
      if (!origin?.terms.choiceRound) throw new Error('Missing original trial selection')
      const slot = (source: string) => join(folder,
        basename(scopeEvidence.contextPath(ledger.root, fixture.agent.id, source), '.json') + '.9.1')
      expect(slot(origin.terms.choiceRound)).toBe(path)
      expect(slot(origin.source)).not.toBe(path)
      await copyFile(path, slot(origin.source))
    } else if (fault === 'truncated') await writeFile(path, '{')
    else await writeFile(path, JSON.stringify([fault === 'other-project' ? board.scriptId + 1 : board.scriptId,
      fault === 'other-card' ? 202 : 201, fault === 'other-key' ? next.idempotency_key : first.idempotency_key]))
    const rejected = await check(202)
    expect(rejected).toMatchObject({ items: [{ status: 'not_covered', reason: trialProofRequired }] })
    expect(rejected?.actions).toBeUndefined()
    for (const attempt of [1, 2]) {
      const result = await submit(202, replacement?.actions)
      expect(result.isError, String(attempt)).toBe(true)
      expect(JSON.stringify(result.content)).toContain(trialProofRequired)
      expect(paidWrites).toEqual([201])
      expect(await ledger.find(next.idempotency_key)).toBeUndefined()
      expect(await ledger.records()).toEqual(accepted)
    }
    expect((await readdir(folder)).some(name => name.endsWith('.9.2'))).toBe(false)
    expect(ask).not.toHaveBeenCalled()
  })

it('MED-446 a checked trial cannot replace the accepted pack without its original inventory and proof', async () => {
  const { fixture, cards, ask, say, check, submit } = await trialDispatch()
  const { agent, ledger, board } = fixture
  const first = await check(201)
  expect((await submit(201, first?.actions)).value).toMatchObject({ put_sent: true })
  await say('换 EP09-P02')
  const watch = vi.spyOn(scopeEvidence, 'assertPaidVideoIntent')
  try {
    const allowed = await check(202)
    expect(allowed?.actions?.checked_ref).toEqual(expect.any(String))
    const call = watch.mock.calls.find(args => args[3].storyboardId === 202 && args[3].checkedAction?.trial)
    if (!call) throw new Error('Expected the provider inventory from the checked replacement')
    const [ctx, projection, owner, target, root] = call
    const origin = projection?.stateOf(agent.session).trialOrigin
    const action = target.checkedAction!
    const { trial, ...unverified } = action
    if (!origin || !trial) throw new Error('Expected an accepted original trial')
    const { resolveBoard } = await import('../src/board-intent.ts')
    expect(resolveBoard(origin, agent.id, board.scriptId, trial.rows)).toMatchObject({
      inventory: [[201, 202]], boundary: { slices: [{ episode: 9, include: [1] }] },
    })
    const rows = trial.rows.filter(row => row.id !== 201)
    expect(resolveBoard(origin, agent.id, board.scriptId, rows)).toBeUndefined()
    const { pack, ...unnumbered } = target
    expect(pack).toBe(2)
    for (const changed of [unnumbered, { ...target, pack: 1 }, { ...target, projectDir: ledger.root },
      { ...target, checkedAction: unverified }, { ...target, checkedAction: { ...action, operation: 'fill_missing' as const } },
      { ...target, checkedAction: { ...action, trial: { ...trial, rows } } }]) {
      await expect(assertPaidVideoIntent(ctx, projection, owner, changed, root, undefined, false))
        .rejects.toMatchObject({ code: 'INVALID_ARGUMENT', detail: trialProofRequired })
    }
    expect(fixture.paidWrites).toEqual([201])
    expect(await ledger.records()).toMatchObject([{ outcome: 'accepted', video_storyboard_id: 201,
      idempotency_key: cards.get(201)!.idempotency_key }])
    expect(await ledger.find(cards.get(202)!.idempotency_key)).toBeUndefined()
    expect(ask).not.toHaveBeenCalled()
  } finally { watch.mockRestore() }
})

it('MED-446 retrying an accepted trial can replay its exact key but cannot spend on a revised original', async () => {
  const canvasPrompts: Record<number, string> = {}
  const { fixture, cards, ask, say, check, submit } = await trialDispatch({ canvasPrompts })
  const previous = cards.get(201)!
  const first = await check(201)
  expect((await submit(201, first?.actions)).value).toMatchObject({ put_sent: true })
  await say('再重试一次')
  const retry = await check(201)
  expect(retry?.actions?.checked_ref).toEqual(expect.any(String))
  expect((await submit(201, retry?.actions)).value).toMatchObject({ replayed: true, put_sent: false })
  const accepted = await fixture.ledger.records()
  expect(accepted).toMatchObject([{ idempotency_key: previous.idempotency_key, outcome: 'accepted', video_storyboard_id: 201 }])
  canvasPrompts[201] = '@[Lead](lead) leaves the courtyard.'
  const revised = await freezeForSubmit(fixture, 201)
  expect(revised.idempotency_key).not.toBe(previous.idempotency_key)
  cards.set(201, { ...previous, ...revised })
  const refused = await check(201)
  expect(refused).toMatchObject({ items: [{ status: 'not_covered', reason: trialProofRequired }] })
  expect(refused?.actions).toBeUndefined()
  expect((await submit(201, retry?.actions)).isError).toBe(true)
  expect(fixture.paidWrites).toEqual([201])
  expect(await fixture.ledger.find(revised.idempotency_key)).toBeUndefined()
  expect(await fixture.ledger.records()).toEqual(accepted)
  expect(ask).not.toHaveBeenCalled()
})

async function menuPayment() {
  const fixture = await host({ ...scopeCanvas, humanRequest: '只核对当前模型设置。', sessionVideoSelection: true,
    referenceModel: true, restorable: true, canvasTitles: { 201: 'EP11-P1' },
    placements: { 201: { episodeId: 9, episodeCount: 11, sortOrder: 1 } } })
  const { agent, board } = fixture
  const ctx = fixture.ctx.isolate('typert')
  const connection = await import('@deepseek-ai/dsh-client-connection')
  const { default: Gateway } = await import('@deepseek-ai/dsh-api-gateway')
  await ctx.plugin(connection)
  await ctx.plugin(TypertRegistry)
  ctx.typert.lookups.register('agent', {
    parameter: 'agent', wire: 'agentId', resource: 'session',
    hostTypeSymbol: '@deepseek-ai/dsh-agent#Agent', wireTypeSymbol: '@deepseek-ai/dsh-session/types#SessionId',
    resolve: sessionId => ctx.agents.get(sessionId),
  })
  await ctx.plugin(Gateway)
  const service = ctx.get('jubianVideoSelection')!
  const menu = (method: 'catalogue' | 'select', args: Record<string, unknown>) => ctx.typertGateway.invoke({
    namespace: 'jubianVideoSelection', method, args, peer: ctx.connection.browserPeer,
  })
  const key = '11:480p'
  await menu('catalogue', {})
  const selection = await menu('select', { agentId: agent.id, key, expectedRevision: service.current(agent)?.revision ?? 0 })
  expect(selection).toMatchObject({ key, platformId: 'YU_DIAN', modelId: 'happywan', resolution: '480p' })
  agent.followup(createUserMessage({ source: { kind: 'user' },
    content: [{ type: 'text', text: '生成第11集视频，模型保持当前选项。' }] }))
  await agent.whenIdle()
  const projection = await ctx.sessionProjections.register(paidVideoIntent)
  const state = projection.stateOf(agent.session)
  expect(state.boundary).toMatchObject({ modelId: 'happywan', resolution: '480p' })
  expect(state.boundary?.menuReferenceSeq).toEqual(expect.any(Number))
  const sequence = state.boundary!.menuReferenceSeq!
  expect(await service.verifiedMenuReference(agent.session, sequence)).toBe(true)
  const card = { ...await freezeForSubmit(fixture, 201), estimated_cost_cny: '1.00', estimate_basis: 'fixture' }
  const check = () => fixture.invoke({ method: 'check_video_scope', video_previews: [card],
    actions: { operation: 'generate', script_id: board.scriptId, include: [201] } })
  const submit = (actions: unknown) => fixture.invoke({ method: 'submit_video', ...card, actions })
  return { fixture, service, sequence, selection, check, submit, card, projection }
}

it.each(['stable', 'revoked', 'between-checks', 'during-submit'] as const)(
  'MED-446 verifies the browser choice on both sides of the payment pin: %s', async (mode) => {
    const { fixture, service, sequence, selection, check, submit, card } = await menuPayment()
    const { agent, ctx, paidWrites, ledger } = fixture
    const { credentialRef } = await import('@deepseek-ai/dsh-credentials')
    const { JUBIAN_TOKEN_REF } = await import('@deepseek-ai/dsh-jubian')
    const invalidate = () => { ctx.emit('credentials/reference-updated', credentialRef(JUBIAN_TOKEN_REF)) }
    if (mode === 'revoked') invalidate()
    const verified = Jubian.JubianVideoSelection.prototype.verifiedMenuReference.bind(service)
    const results: boolean[] = []
    const calls = vi.spyOn(Jubian.JubianVideoSelection.prototype, 'verifiedMenuReference').mockImplementation(
      async (session, turn) => {
        const valid = await verified(session, turn)
        results.push(valid)
        if (mode === 'between-checks' && results.length === 1 || mode === 'during-submit' && results.length === 3) invalidate()
        return valid
      })
    try {
      const checked = await check()
      expect(results).toEqual(mode === 'revoked' ? [false] : [true, mode !== 'between-checks'])
      expect(calls.mock.calls.map(([session, turn]) => [session.id, turn])).toEqual(results.map(() => [agent.id, sequence]))
      expect(service.current(agent)).toEqual(selection)
      expect(paidWrites).toEqual([])
      expect(await ledger.records()).toEqual([])
      if (mode === 'stable' || mode === 'during-submit') {
        expect(checked.value, JSON.stringify(checked.content)).toMatchObject({
          items: [{ status: 'covered' }], actions: { include: [201] },
        })
        expect(checked.value).toHaveProperty('actions.checked_ref', expect.any(String))
        const { actions } = checked.value as { actions: unknown }
        if (mode === 'during-submit') {
          const blocked = await submit(actions)
          expect(blocked.isError).toBe(true)
          expect(JSON.stringify(blocked.content)).toContain(menuProofRequired)
          expect(results).toEqual([true, true, true, false])
          expect(paidWrites).toEqual([])
          expect(await ledger.records()).toEqual([])
          return
        }
        expect((await submit(actions)).value).toMatchObject({ put_sent: true })
        expect((await submit(actions)).value).toMatchObject({ put_sent: false, replayed: true })
        expect(paidWrites).toEqual([201])
        expect(await ledger.records()).toMatchObject([{ outcome: 'accepted', video_storyboard_id: 201,
          idempotency_key: card.idempotency_key }])
      } else {
        expect(checked.value).toMatchObject({ items: [{ status: 'not_covered', reason: menuProofRequired }] })
        expect(checked.value).not.toHaveProperty('actions')
        expect(await ledger.find(card.idempotency_key)).toBeUndefined()
      }
    } finally { calls.mockRestore() }
  })

it('MED-446 the verified menu belongs to the selecting session and exact provider specification', async () => {
  const { fixture, card, projection } = await menuPayment()
  const { ctx, agent, ledger } = fixture
  const { validateNativeVideoPreview } = await import('@deepseek-ai/dsh-jubian-api')
  const preview = validateNativeVideoPreview(JSON.parse(await readFile(card.preview_path, 'utf8')))
  const target = nativeVideo.paymentTarget(card.preview_path, preview)
  const source = projection.stateOf(agent.session).messageId!
  const action = { ...target, checkedAction: { operation: 'generate' as const, source } }
  const model = target.model!
  expect(target.key).toBe(card.idempotency_key)
  expect(model).toEqual({ modelId: 'happywan', resolution: '480p', platformId: 'YU_DIAN' })
  const inspect = (scope = ctx, owner = agent, choice = model) => assertPaidVideoIntent(scope, projection, owner,
    { ...action, model: choice }, ledger.root, undefined, false)
  await expect(inspect()).resolves.toBeUndefined()
  const deny = { code: 'INVALID_ARGUMENT', detail: menuProofRequired }
  for (const choice of [{ ...model, modelId: 'HappyWan' }, { ...model, resolution: '480P' }, { ...model, platformId: 'OTHER' }]) {
    await expect(inspect(ctx, agent, choice)).rejects.toMatchObject(deny)
  }
  await expect(inspect(ctx.isolate('jubianVideoSelection'))).rejects.toMatchObject(deny)
  const child = await ctx.agents.create({ sessionId: SessionId('menu-delegate'), agentOptions: selection,
    meta: { cwd: fixture.root, origin: 'subagent', parentSession: agent.id, delegationDepth: 1 } })
  try {
    await expect(inspect(ctx, child.agent)).rejects.toMatchObject(deny)
  } finally { await child.dispose() }
  expect(fixture.paidWrites).toEqual([])
  expect(await ledger.records()).toEqual([])
})

function ownerCheckedActions(value: unknown) {
  expect(value).toHaveProperty('actions.checked_ref', expect.any(String))
  if (!value || typeof value !== 'object' || !('actions' in value)) throw new Error('Missing checked video actions')
  return value.actions
}

it.each(['intact', 'lost-label', 'another-card', 'unsettled'] as const)(
  'MED-462 resolves the accepted first pack by its second inventory position before amending: %s', async (mode) => {
    const canvasTitles = { 201: 'EP09-P1', 202: 'EP09-P2', 203: 'EP09-P3' }
    const episode = { episodeId: 9, episodeCount: 9 }
    const fixture = await host({ ...scopeCanvas, humanRequest: '先生成ep9-p1给我看看', canvasTitles,
      placements: { 201: { ...episode, sortOrder: 2 }, 202: { ...episode, sortOrder: 1 }, 203: { ...episode, sortOrder: 3 } },
      ...(mode === 'unsettled' ? { rejectPaidBoard: 201 } : {}) })
    const { agent, board, invoke, paidWrites, ledger } = fixture
    const priced = async (id: number) => ({ ...await freezeForSubmit(fixture, id), estimated_cost_cny: '1.00', estimate_basis: 'fixture' })
    const first = await priced(201)
    const next = await priced(202)
    const check = async (id: number, card: PricedPreview) => (await invoke({ method: 'check_video_scope', video_previews: [card],
      actions: { operation: 'generate', script_id: board.scriptId, include: [id] } })).value
    const submit = (card: PricedPreview, actions: unknown) => invoke({ method: 'submit_video', ...card, actions })
    const initial = ownerCheckedActions(await check(201, first))
    await submit(first, initial)
    const records = await ledger.records()
    expect(paidWrites).toEqual([201])
    expect(records).toMatchObject([{ outcome: mode === 'unsettled' ? 'unknown' : 'accepted',
      video_storyboard_id: 201, idempotency_key: first.idempotency_key }])
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '换 EP09-P02' }] }))
    await agent.whenIdle()
    const proposal = await check(202, next)
    if (mode === 'unsettled') {
      expect(proposal).toMatchObject({ items: [{ status: 'not_covered', reason: trialProofRequired }] })
      expect(proposal).not.toHaveProperty('actions')
      expect((await submit(next, initial)).isError).toBe(true)
    } else {
      const actions = ownerCheckedActions(proposal)
      if (mode === 'intact') {
        expect((await submit(next, actions)).value).toMatchObject({ put_sent: true })
        expect((await submit(next, actions)).value).toMatchObject({ put_sent: false, replayed: true })
        expect(paidWrites).toEqual([201, 202])
        expect(await ledger.find(first.idempotency_key)).toEqual(records[0])
        expect(await ledger.find(next.idempotency_key)).toMatchObject({ outcome: 'accepted', video_storyboard_id: 202 })
        expect(await ledger.records()).toHaveLength(2)
        return
      }
      canvasTitles[201] = 'EP09-P4'
      if (mode === 'another-card') canvasTitles[203] = 'EP09-P1'
      const result = await submit(next, actions)
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result.content)).toContain(trialProofRequired)
      const refused = await check(202, next)
      expect(refused).toMatchObject({ items: [{ status: 'not_covered', reason: trialProofRequired }] })
      expect(refused).not.toHaveProperty('actions')
    }
    expect(paidWrites).toEqual([201])
    expect(await ledger.find(next.idempotency_key)).toBeUndefined()
    expect(await ledger.records()).toEqual(records)
  })

it('MED-462 a resumed session keeps its model but cannot spend with a previous browser proof', async () => {
  const { fixture, service, sequence, projection, check, card } = await menuPayment()
  const { ctx, agent, handle, ledger, paidWrites } = fixture
  if (!handle) throw new Error('Expected a restorable menu session')
  const actions = ownerCheckedActions((await check()).value)
  const saved = service.current(agent)
  expect(await service.verifiedMenuReference(agent.session, sequence)).toBe(true)
  await ctx.sessions.flush(agent.session)
  await handle.dispose()
  const restored = await ctx.agents.resume({ resumeSessionId: agent.id, agentOptions: selection })
  try {
    const resumed = restored.agent
    expect(resumed.session).not.toBe(agent.session)
    expect(service.current(resumed)).toEqual(saved)
    expect(projection.stateOf(resumed.session).boundary?.menuReferenceSeq).toBe(sequence)
    expect(await service.verifiedMenuReference(resumed.session, sequence)).toBe(false)
    const invoke = resumedVideoTool(fixture, resumed)
    const stale = await invoke('old-menu', { method: 'submit_video', ...card, actions })
    expect(stale.isError).toBe(true)
    expect(JSON.stringify(stale.content)).toContain(menuProofRequired)
    const checked = await invoke('menu-check', { method: 'check_video_scope', video_previews: [card],
      actions: { operation: 'generate', script_id: fixture.board.scriptId, include: [201] } })
    expect(checked.value).toMatchObject({ items: [{ status: 'not_covered', reason: menuProofRequired }] })
    expect(checked.value).not.toHaveProperty('actions')
    expect(paidWrites).toEqual([])
    expect(await ledger.find(card.idempotency_key)).toBeUndefined()
    expect(await ledger.records()).toEqual([])
  } finally { await restored.dispose() }
})

it.each([false, true])('amends only an accepted trial pack without restating the order, replay: %s', async (retry) => {
  const { fixture, cards, ask, say, check, submit } = await trialDispatch()
  await say('进度怎么样？')
  const incomplete = await fixture.invoke({ method: 'check_video_scope', video_previews: [...cards.values()] })
  expect(incomplete.value).toMatchObject({ put_sent: false, required_fields: ['actions'],
    scope_recovery: { reason: 'actions_missing', clarification: 'none_from_this_result', grants_approval: false } })
  expect((await check(202))?.actions).toBeUndefined()
  const first = await check(201)
  const checkedRef: unknown = expect.any(String)
  expect(first).toMatchObject({ items: [{ status: 'covered' }], actions: { include: [201], checked_ref: checkedRef } })
  expect((await submit(201, first?.actions)).value).toMatchObject({ put_sent: true })
  if (retry) {
    await say('再重试一次')
    const recovery = await check(201)
    expect(recovery).toMatchObject({ items: [{ status: 'covered' }] })
    expect((await submit(201, recovery?.actions)).value).toMatchObject({ replayed: true, put_sent: false })
  }
  expect(fixture.paidWrites).toEqual([201])
  await say('换 EP09-P02')
  expect((await check(201))?.actions).toBeUndefined()
  expect((await check(203))?.actions).toBeUndefined()
  const second = await check(202)
  expect(second).toMatchObject({ items: [{ status: 'covered' }], actions: { include: [202], checked_ref: checkedRef } })
  expect(second?.actions?.checked_ref).not.toEqual(first?.actions?.checked_ref)
  await submit(202, first?.actions)
  await submit(202, second?.actions, '1.01')
  expect(fixture.paidWrites).toEqual([201])
  expect((await submit(202, second?.actions)).value).toMatchObject({ put_sent: true })
  await say('先暂停')
  await say('继续')
  expect((await check(202))?.actions).toBeUndefined()
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.paidWrites).toEqual([201, 202])
  expect(await fixture.ledger.records()).toHaveLength(2)
})

it.each(['checked', 'unknown', 'lost', 'changed', 'pause', 'episode', 'quoted', 'retry'])(
  'does not extend an unverified trial amendment: %s', async (reason) => {
    const { fixture, canvasTitles, ask, say, check, submit } = await trialDispatch({ reject: reason === 'unknown' })
    const first = await check(201)
    expect(first?.actions?.checked_ref).toBeDefined()
    const sent = reason !== 'checked' && reason !== 'retry'
    if (sent) await submit(201, first?.actions)
    if (reason === 'lost') {
      const directory = join(fixture.ledger.root, 'video-episode-contexts')
      const current = (await readdir(directory)).filter(name => name.endsWith('.active'))
      expect(current).toHaveLength(1)
      await rm(join(directory, current[0]!))
    }
    if (reason === 'changed') canvasTitles[201] = 'EP09-P3'
    if (reason === 'pause') await say('先暂停')
    await say(reason === 'episode' ? '换 EP26-P01' : reason === 'quoted' ? '他说：“换 EP09-P02”'
      : reason === 'retry' ? '再重试一次' : '换 EP09-P02')
    const target = reason === 'episode' ? 203 : reason === 'retry' ? 201 : 202
    const result = await check(target)
    expect(result?.items?.[0]?.status).not.toBe('covered')
    await submit(target, result?.actions ?? first?.actions)
    expect(fixture.paidWrites).toEqual(sent ? [201] : [])
    expect(ask.mock.calls.length).toBe(0)
    expect(ask).not.toHaveBeenCalled()
  })

it('does not amend when the accepted card changed under its original number', async () => {
  const canvasPrompts: Record<number, string> = {}
  const { fixture, ask, say, check, submit } = await trialDispatch({ canvasPrompts })
  const first = await check(201)
  expect(first?.actions?.checked_ref).toBeDefined()
  expect((await submit(201, first?.actions)).value).toMatchObject({ put_sent: true })
  canvasPrompts[201] = '@[Lead](lead) starts reading a book without dialogue.'
  await say('换 EP09-P02')
  const next = await check(202)
  expect(next?.actions).toBeUndefined()
  expect(fixture.paidWrites).toEqual([201])
  expect(ask).not.toHaveBeenCalled()
})

it.each([false, true])('links the same trial selection before or after acceptance: %s', async (alreadySent) => {
  const { fixture, ask, say, check, submit } = await trialDispatch()
  const initial = await check(201)
  expect(initial?.actions?.checked_ref).toBeDefined()
  if (alreadySent) await submit(201, initial?.actions)
  await say('只做EP09-P01')
  const focused = await check(201)
  expect(focused?.actions?.checked_ref).toBeDefined()
  expect(focused?.actions?.checked_ref).not.toEqual(initial?.actions?.checked_ref)
  await submit(201, focused?.actions)
  expect(fixture.paidWrites).toEqual([201])
  await say('再重试一次')
  const recovery = await check(201)
  expect(recovery?.items?.[0]?.status).toBe('covered')
  expect((await submit(201, recovery?.actions)).value).toMatchObject({ replayed: true, put_sent: false })
  await say('换 EP09-P02')
  const next = await check(202)
  expect(next?.items?.[0]?.status).toBe('covered')
  await submit(202, next?.actions)
  expect(fixture.paidWrites).toEqual([201, 202])
  expect(ask).not.toHaveBeenCalled()
})

it('does not link two different pack selections as the same trial', async () => {
  const { fixture, ask, say, check, submit } = await trialDispatch()
  await say('只做EP09-P02')
  const selected = await check(202)
  expect(selected?.actions?.checked_ref).toBeDefined()
  expect((await submit(202, selected?.actions)).value).toMatchObject({ put_sent: true })
  await say('换 EP09-P01')
  expect((await check(201))?.actions).toBeUndefined()
  expect(fixture.paidWrites).toEqual([202])
  expect(ask).not.toHaveBeenCalled()
})

it('MED-451 discards a usable read-only progress note if its actual owner is released mid-read', async () => {
  const responses: ConstructorParameters<typeof MockAdapter>[0] = [textResponse('准备原任务。')]
  const fixture = await host({ ...scopeCanvas, loopback: false, restorable: true,
    humanRequest: '第1到34集按剧本做成视频，全部转高清。', responses,
    canvasTitles: { 201: 'EP04-P1', 202: 'EP05-P1' },
    placements: { 201: { episodeId: 504, episodeCount: 4, sortOrder: 1 }, 202: { episodeId: 505, episodeCount: 5, sortOrder: 1 } },
    canvasPrompts: { 201: '@[Lead](lead) speaks.\n【配音指令】\nLead：“回来了。”' } })
  const { ctx, ledger, agent, handle } = fixture
  if (!handle) throw new Error('Missing owned native agent handle')
  await ctx.plugin(GoalService)
  const goal = ctx.goals.create(agent, { objective: '完成原来明确的生产范围' })
  await writeFile(join(fixture.project, 'project_config.json'), JSON.stringify({ jubian_script_id: fixture.board.scriptId,
    project_bible: { characters: [{ name: 'Lead', character_id: 'lead', asset_id: 81285, voice_profiles: [{ voice_period_id: 'adult' }] }] } }))
  const previous = 'f'.repeat(64)
  await ledger.begin({ method: 'storyboard_native_submit', idempotencyKey: previous, scriptId: fixture.board.scriptId,
    requestSha256: 'a'.repeat(64), videoStoryboardId: 199, beforeTaskIds: [],
    voiceSampleSlots: ['asset:81285/adult'], quotedAmount: '1.00', quoteUnit: 'CNY' })
  await ledger.settle(previous, { outcome: 'accepted', httpStatus: 200, applicationCode: 200, responseSha256: null })
  const preview = { ...await freezeForSubmit(fixture, 201), estimated_cost_cny: '1.00', estimate_basis: 'fixture' }
  const action = { script_id: fixture.board.scriptId, include: [201], operation: 'generate' }
  responses.push(toolCallResponse('451-progress-check', 'jubian_storyboard', { method: 'check_video_scope', ...preview, actions: action }),
    (options) => {
      const reply = options.messages.findLast(message => message.role === 'tool')
      if (!reply) throw new Error('Missing real preflight receipt')
      const checked: unknown = returnedPayload(reply)
      if (!checked || typeof checked !== 'object' || !('actions' in checked)) throw new Error('Missing checked actions')
      expect(checked).toHaveProperty('actions.checked_ref')
      return toolCallResponse('451-progress-held', 'jubian_storyboard', { method: 'submit_video', ...preview, actions: checked.actions })
    },
    (options) => {
      const reply = options.messages.findLast(message => message.role === 'tool')
      if (!reply) throw new Error('Missing real voice wait result')
      expect(returnedPayload(reply)).toMatchObject({ status: 'waiting_for_voice_reference', put_sent: false })
      return textResponse('等待原声线。')
    })
  agent.followup(createUserMessage({ source: { kind: 'goal', goalId: goal.id, revision: goal.revision, round: 1 },
    content: [{ type: 'text', text: '原目标本轮。' }] }))
  await agent.whenIdle()
  const events = agent.session.snapshotEvents()
  const owner = events.findLast(event => event.type === 'user/message' && event.data.source.kind === 'user')
  const read = ctx.get('goalReadProgressNote')
  if (owner?.type !== 'user/message' || !read) throw new Error('Missing native progress owner')
  const after = events.slice(owner.seq + 1)
  const before = await ledger.records()
  const signal = new AbortController().signal
  expect(await read(agent, owner.data.id, after, signal)).toMatch(/第4集.*第5集.*免费/u)
  expect(ctx.agents.get(agent.id)).toBe(agent)
  const reading = read(agent, owner.data.id, after, signal)
  await handle.dispose()
  expect(ctx.agents.get(agent.id)).toBeUndefined()
  expect(await reading).toBeUndefined()
  expect(await read(agent, owner.data.id, after, signal)).toBeUndefined()
  expect(fixture.paidWrites).toEqual([])
  expect(await ledger.records()).toEqual(before)
})

it('MED-451 does not turn cancellation during original placeholder history into a receipt', async () => {
  const controller = new AbortController()
  const transport = globalThis.fetch
  let armed = false
  let interrupted = false
  const provider = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = new URL(input instanceof Request ? input.url : input instanceof URL ? input.href : input)
    if (armed && url.pathname.endsWith('/admin/aigc/video/task/list') && !interrupted) {
      interrupted = true
      controller.abort(new DOMException('Operator cancelled the placeholder history read', 'AbortError'))
    }
    return transport(input, init)
  })
  onTestFinished(() => { provider.mockRestore() })
  const { fixture, item } = await defaultCanvasFixture(0)
  armed = true
  const result = await executeToolFixture(fixture.ctx, { callId: ToolCallId('451-cancel-placeholder-history'),
    name: 'jubian_storyboard', agent: fixture.agent, signal: controller.signal, arguments: {
      method: 'check_video_scope', ...item, actions: { script_id: fixture.board.scriptId, operation: 'fill_missing', include: [201] },
    } })
  expect(interrupted).toBe(true)
  expect(controller.signal.aborted).toBe(true)
  expect(result.isError, JSON.stringify(result.content)).toBe(true)
  expect(result.value ?? {}).not.toHaveProperty('actions.checked_ref')
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it.each([
  { next: '生成P1视频，P2除外。', include: [1] },
  { next: '除P2外的其余分包全部生成视频。', include: [] },
])('MED-451 retains exclusions from the displayed original group: $next', async ({ next, include }) => {
  const responses: ConstructorParameters<typeof MockAdapter>[0] = [textResponse('只核对既有工作区。')]
  const fixture = await host({ ...scopeCanvas, responses, humanRequest: '只准备预览，不下单。',
    canvasTitles: { 201: 'EP31-P1', 202: 'EP31-P2' },
    placements: { 201: { episodeId: 931, episodeCount: 31, sortOrder: 1 }, 202: { episodeId: 931, episodeCount: 31, sortOrder: 2 } } })
  await fixture.ctx.plugin(Present, { maxFiles: 2 })
  const priced = async (card: number) => ({ ...await freezeForSubmit(fixture, card), estimated_cost_cny: '2.00', estimate_basis: 'fixture' })
  const selected = await priced(201), excluded = await priced(202)
  const previews = [selected, excluded]
  const files = queueNativeReview(fixture, responses, previews, [201, 202], [201], [201])
  const first = createUserMessage({ source: { kind: 'user' },
    content: [{ type: 'text', text: '先准备第31集分镜卡预览，不要提交。' }] })
  fixture.agent.followup(first)
  await fixture.agent.whenIdle()
  const shown = fixture.agent.session.snapshotEvents().flatMap(event => event.type === 'deliverables/presented'
    ? event.data.files.map(file => file.path) : [])
  expect(shown).toEqual(files)
  const projected = () => paidVideoIntent.stateSchema.parse(
    fixture.ctx.sessionProjections.checkpoint(fixture.agent.session).jubianPaidVideoIntent?.val)
  expect(projected().prepared?.round).toBe(first.id)
  responses.push(textResponse('只核对原组范围。'))
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: next }] }))
  await fixture.agent.whenIdle()
  const state = projected()
  expect(state.board).toBeUndefined()
  expect(state.boundaryPreviewGroup).toMatchObject({ round: first.id, reviewPaths: files,
    slices: [{ episode: 31, unit: 'pack', include, exclude: [2] }] })
  const actionsFor = (cards: number[]) => ({ operation: 'generate', script_id: fixture.board.scriptId, include: cards,
    exclude: [201, 202].filter(card => !cards.includes(card)) })
  const check = (cards: number[]) => fixture.invoke({ method: 'check_video_scope', video_previews: previews, actions: actionsFor(cards) })
  for (const cards of [[202], [201, 202]]) {
    const outside = await check(cards)
    expect(outside.value).toMatchObject({ put_sent: false, scope_recovery: { reason: 'prior_receipt', grants_approval: false } })
    expect(outside.value).not.toHaveProperty('actions.checked_ref')
  }
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  const checked = await check([201])
  const value: unknown = checked.value
  if (!include.length) {
    expect(value).toMatchObject({ put_sent: false, scope_recovery: { reason: 'scope_unresolved', grants_approval: false } })
    expect(value).not.toHaveProperty('actions.checked_ref')
    expect((await fixture.invoke({ method: 'submit_video', ...selected, actions: actionsFor([201]) })).isError).toBe(true)
    expect(fixture.paidWrites).toEqual([])
    expect(await fixture.ledger.records()).toEqual([])
    return
  }
  expect(value).toMatchObject({ put_sent: false, actions: { include: [201] },
    items: [{ storyboard_id: 201, idempotency_key: selected.idempotency_key, prior_receipt: true, status: 'covered' }] })
  expect(value).toHaveProperty('actions.checked_ref')
  if (!value || typeof value !== 'object' || !('actions' in value)) throw new Error('Missing checked original group')
  const actions = value.actions
  expect((await fixture.invoke({ method: 'submit_video', ...excluded, actions })).isError).toBe(true)
  expect(fixture.paidWrites).toEqual([])
  const original = { method: 'submit_video', ...selected, actions }
  for (const attempt of [original, original]) {
    const result = await fixture.invoke(attempt)
    expect(result.isError, JSON.stringify(result.content)).toBe(false)
  }
  expect(fixture.paidWrites).toEqual([201])
  const records = await fixture.ledger.records()
  expect(records).toHaveLength(1)
  expect(records).toMatchObject([{ idempotency_key: selected.idempotency_key, outcome: 'accepted' }])
  expect(await fixture.ledger.find(excluded.idempotency_key)).toBeUndefined()
})

it.each([2708, 2709])('MED-458 keeps project %i when recovering an unqualified missing-pack request', async (project) => {
  const fixture = await host({ ...completeFirstEpisode, generationWatch: true, minuteRate: () => 7.5,
    humanRequest: `剧变项目${project}，请生成第2集的视频。` })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const projection = await fixture.ctx.sessionProjections.register(paidVideoIntent)
  const prior = projection.stateOf(fixture.agent.session)
  expect(fixture.board.scriptId).toBe(2708)
  expect(prior.projectId).toBe(project)
  const preview = { ...await freezeForSubmit(fixture, 201), estimated_cost_cny: '1.00', estimate_basis: 'fixture price' }
  fixture.agent.followup(createUserMessage({ source: { kind: 'user' },
    content: [{ type: 'text', text: '第1集第1包只补没生成的。' }] }))
  await fixture.agent.whenIdle()
  const current = projection.stateOf(fixture.agent.session)
  expect(current.messageId).not.toBe(prior.messageId)
  expect(current).toMatchObject({ projectId: project, grantId: current.messageId,
    boundary: { source: current.messageId, missing: true, slices: [{ episode: 1, unit: 'pack', include: [1] }] } })
  expect(current.boundary).not.toHaveProperty('project')
  expect(current.boundary).not.toHaveProperty('choiceRound')
  expect(current.boundary).not.toHaveProperty('priorRound')
  const request = { method: 'check_video_scope', video_previews: [preview] }
  const missing = await fixture.invoke(request)
  expect(missing.value, JSON.stringify(missing.content)).toMatchObject({ put_sent: false, status: 'needs_inventory',
    required_fields: ['actions'], scope_recovery: { reason: 'actions_missing', grants_approval: false } })
  expect(missing.value).not.toHaveProperty('actions')
  const check = { ...request, actions: { operation: 'fill_missing', script_id: fixture.board.scriptId, include: [201] } }
  const checked = await fixture.invoke(check)
  if (project === fixture.board.scriptId) {
    expect(missing.value, JSON.stringify(missing.content)).toHaveProperty('scope_recheck', check)
    expect(checked.value, JSON.stringify(checked.content)).toMatchObject({ put_sent: false,
      items: [{ storyboard_id: 201, idempotency_key: preview.idempotency_key, status: 'covered' }],
      actions: check.actions, selection: { idempotency_keys: [preview.idempotency_key] } })
    expect(checked.value).toHaveProperty('actions.checked_ref', expect.stringMatching(/^[a-f0-9]{64}$/u))
    if (!checked.value || typeof checked.value !== 'object' || !('actions' in checked.value)) throw new Error('Missing receipt')
    const changed = await fixture.invoke({ method: 'submit_video_batch', actions: checked.value.actions,
      video_previews: [{ ...preview, estimated_cost_cny: '1.01' }] })
    expect(changed.isError, JSON.stringify(changed.content)).toBe(true)
    expect(changed.error?.message).toContain('原键、报价已变动')
  } else {
    expect(missing.value).not.toHaveProperty('scope_recheck')
    expect(missing.value).not.toHaveProperty('scope_proposal')
    expect(missing.value).not.toHaveProperty('scope_read')
    expect(checked.value, JSON.stringify(checked.content)).toMatchObject({ put_sent: false,
      items: [{ storyboard_id: 201, idempotency_key: preview.idempotency_key, status: 'not_covered' }] })
    expect(checked.value).not.toHaveProperty('actions')
  }
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.requests.some(request => request.method === 'PUT')).toBe(false)
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it('MED-458 keeps an out-of-episode refusal between two possible previews for one shot', async () => {
  const fixture = await host({ ...scopeCanvas, loopback: false, humanRequest: '生成 Episode 11 的这一镜。',
    canvasTitles: { 201: 'EP11-P1', 202: 'EP11-P2', 203: 'EP12-P1' },
    placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 }, 202: { episodeId: 711, episodeCount: 11, sortOrder: 2 },
      203: { episodeId: 712, episodeCount: 12, sortOrder: 1 } } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const prepare = async (card: number) => ({ ...await freezeForSubmit(fixture, card),
    estimated_cost_cny: '1.00', estimate_basis: 'fixture price' })
  const first = await prepare(201)
  const outside = await prepare(203)
  const second = await prepare(202)
  for (const preview of [first, second]) {
    const single = await fixture.invoke({ method: 'check_video_scope', ...preview })
    expect(single.value, JSON.stringify(single.content)).toMatchObject({ put_sent: false, items: [
      { episode: 11, idempotency_key: preview.idempotency_key, status: 'needs_confirmation', confirmation_kind: 'paid_previews' },
    ] })
  }
  const denied = await fixture.invoke({ method: 'check_video_scope', ...outside })
  expect(denied.value, JSON.stringify(denied.content)).toMatchObject({ put_sent: false, items: [
    { episode: 12, storyboard_id: 203, idempotency_key: outside.idempotency_key, status: 'not_covered' },
  ] })
  expect(denied.value).toHaveProperty('items.0.reason', expect.stringMatching(/\S/u))
  if (!denied.value || typeof denied.value !== 'object' || !('items' in denied.value) || !Array.isArray(denied.value.items)) {
    throw new Error('Missing individual refusal')
  }
  const mixed = await fixture.invoke({ method: 'check_video_scope', video_previews: [first, outside, second] })
  const reason = '用户只指向一张分镜，但有多个待核候选'
  expect(mixed.value, JSON.stringify(mixed.content)).toMatchObject({ put_sent: false, items: [
    { storyboard_id: 201, idempotency_key: first.idempotency_key, status: 'not_covered' },
    { storyboard_id: 203, idempotency_key: outside.idempotency_key, status: 'not_covered' },
    { storyboard_id: 202, idempotency_key: second.idempotency_key, status: 'not_covered' },
  ] })
  for (const index of [0, 2]) expect(mixed.value).toHaveProperty(`items.${index}.reason`, expect.stringContaining(reason))
  expect(mixed.value).not.toHaveProperty('items.1.reason', expect.stringContaining(reason))
  expect(mixed.value).toHaveProperty('items.1', denied.value.items[0])
  expect(mixed.value).not.toHaveProperty('actions')
  for (const index of [0, 1, 2]) expect(mixed.value).not.toHaveProperty(`items.${index}.confirmation_kind`)
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.requests.some(request => request.method === 'PUT')).toBe(false)
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it.each([
  { instruction: 'Episode 11 的这一镜帮我生成。', confirms: true },
  { instruction: '生成 Episode 11 这一镜的标题。', confirms: false },
  { instruction: '生成 Episode 11 的这一镜 2号。', confirms: false },
  { instruction: '请生成 Episode 11 and 12 的这一镜。', confirms: false },
  { instruction: '等我确认后，再生成 Episode 11 的这一镜。', confirms: false },
  { instruction: '先暂停制作，之后生成 Episode 11 的这一镜。', confirms: false },
])('MED-475 binds only one named episode for a video candidate: $instruction', async ({ instruction, confirms }) => {
  const fixture = await host({ ...scopeCanvas, loopback: false, humanRequest: instruction,
    canvasTitles: { 201: 'EP11-P1', 203: 'EP12-P1' },
    placements: { 201: { episodeId: 711, episodeCount: 11, sortOrder: 1 }, 203: { episodeId: 712, episodeCount: 12, sortOrder: 1 } } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  const prepare = async (card: number) => ({ ...await freezeForSubmit(fixture, card),
    estimated_cost_cny: '1.00', estimate_basis: 'fixture price' })
  const correct = await prepare(201)
  const outside = await prepare(203)
  for (const preview of [correct, outside]) {
    const result = await fixture.invoke({ method: 'check_video_scope', ...preview })
    const eligible = confirms && preview === correct
    expect(result.value, JSON.stringify(result.content)).toMatchObject({ put_sent: false, items: [{
      idempotency_key: preview.idempotency_key, status: eligible ? 'needs_confirmation' : 'not_covered',
    }] })
    if (eligible) expect(result.value).toHaveProperty('items.0.confirmation_kind', 'paid_previews')
    else expect(result.value).not.toHaveProperty('items.0.confirmation_kind')
    expect(result.value).not.toHaveProperty('actions.checked_ref')
  }
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.requests.some(request => request.method === 'PUT')).toBe(false)
  expect(fixture.paidWrites).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it.each([
  { humanRequest: '生成 Episode 12 的这一镜。', candidateEpisode: 12 },
  { humanRequest: '生成 Episode 1 2 的这一镜。', candidateEpisode: null },
])('MED-488 admits only the same parsed episode: $humanRequest', async ({ humanRequest, candidateEpisode }) => {
  const fixture = await host({ ...scopeCanvas, loopback: false, humanRequest,
    canvasTitles: { 201: 'EP01-P1', 203: 'EP12-P1' },
    placements: { 201: { episodeId: 701, episodeCount: 1, sortOrder: 1 }, 203: { episodeId: 712, episodeCount: 12, sortOrder: 1 } } })
  const ask = vi.fn()
  fixture.ctx.provide('userQuestions', { ask })
  for (const { card, episode } of [{ card: 201, episode: 1 }, { card: 203, episode: 12 }]) {
    const preview = await freezeForSubmit(fixture, card)
    const priced = { ...preview, estimated_cost_cny: '1.00', estimate_basis: 'fixture price' }
    const result = await fixture.invoke({ method: 'check_video_scope', ...priced })
    expect(result.value, JSON.stringify(result.content)).toMatchObject({ put_sent: false, items: [{
      episode, storyboard_id: card, idempotency_key: preview.idempotency_key,
      status: episode === candidateEpisode ? 'needs_confirmation' : 'not_covered',
    }] })
    expect(result.value).not.toHaveProperty('actions.checked_ref')
    if (episode === candidateEpisode) {
      expect(result.value).toHaveProperty('items.0.confirmation_kind', 'paid_previews')
    } else {
      expect(result.value).not.toHaveProperty('items.0.confirmation_kind')
      expect((await fixture.invoke({ method: 'submit_video', ...priced })).isError).toBe(true)
    }
  }
  expect(ask).not.toHaveBeenCalled()
  expect(fixture.requests.filter(request => request.method === 'PUT')).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})
