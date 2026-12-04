/** Ordinary Host routing preserves the original watch and never repeats an unknown paid submission. */
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { modelSelectionProjectionDefinition } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import Llm, { ReasoningEffortId, ToolCallId, createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { Session, SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { createSessionTestController } from '../../../api/session-controller/tests/test-remote.ts'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import * as JsonlSessionPersistence from '../../../session/session-persistence-jsonl/src/index.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'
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
import { projectPreviewPath, resolveVideoSubmitPaths, sameFrozenPreview } from '../src/video-submit-paths.ts'

const selection = { provider: 'mock', model: 'mock' }

async function host(options: {
  recorded?: boolean
  missingSelection?: boolean
  reasoningEffort?: ReasoningEffortId
  projectId?: number
  generationWatch?: boolean
  sessionVideoSelection?: boolean
  nestedProject?: boolean
  sharedWatch?: string
  sharedLedger?: string
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'muse-watch-dispatch-'))
  const project = options.nestedProject ? join(root, 'current-project') : root
  const scriptId = options.projectId ?? 2708
  const ledgerRoot = options.sharedLedger ?? join(root, 'ledger')
  const watchRoot = options.sharedWatch ?? join(root, 'jubian', 'generation-watches')
  const resources: { ctx?: Context; restoreTransport?: () => void } = {}
  onTestFinished(async () => {
    try { await resources.ctx?.fiber.dispose() }
    finally { resources.restoreTransport?.(); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }) }
  })
  vi.stubEnv('DSH_HOME', root)
  const imageUrl = 'https://cdn.invalid/lead.png'
  const model = { platformId: 'YU_DIAN', modelId: 'doubao-seedance-2-0-260128', standardId: 11, genType: 3,
    modelGenerationTypeId: 7, videoStandardId: 91, duration: 8, ratio: '9:16', resolution: '720p', genNum: 1,
    materialList: [], backupModelList: [], prompt: '@[Lead](lead) waits quietly in the courtyard without dialogue.' }
  const board = { id: 1, scriptId, episodeId: 9, isGenerate: 0, storyboardName: 'EP09-P1',
    modelConfig: JSON.stringify(model), storyboardMaterialList: [{ assetId: 'asset-lead', materialAssetId: 81285,
      fileName: 'Lead', materialKey: 'lead', materialType: 'image', materialUrl: imageUrl, sortOrder: 1 }] }
  const requests: { method: string; path: string }[] = []
  const historicalTasks: Record<string, unknown>[] = []
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString())
    const method = String(init?.method), path = url.pathname
    requests.push({ method, path })
    if (url.origin !== 'https://watch-dispatch.invalid') throw new Error('Offline dispatch fixture rejects external traffic')
    if (method === 'PUT' && path === '/aigc/storyboard' && options.recorded === false) return Response.json({ code: 200, data: 1 })
    if (method !== 'GET') throw new Error('Offline dispatch fixture rejects unexpected writes')
    let data: unknown
    if (path === '/aigc/storyboard/1') data = board
    else if (path === '/aigc/storyboard/2') data = { ...board, id: 2, storyboardName: 'EP09-P2' }
    else if (path === '/model/charge/getSelectList') data = [{ id: 11, standardId: 11,
      modelId: model.modelId, platformId: model.platformId, genTypes: [{ id: 7, type: 3 }],
      videoStandards: [{ id: 91, ratio: '9:16', resolution: '720p', genNum: 1 }] }]
    else if (path === '/aigc/asset/81285') data = { id: 81285, scriptId, assetUrl: imageUrl, name: 'Lead' }
    else if (path === '/aigc/material/list') data = { total: 1, rows: [{ id: 1, scriptId,
      assetId: 81285, hsAssetId: 'asset-lead', assetUrl: imageUrl, assetName: 'Lead', hsAssetStatus: 'Active', isUsed: 1 }] }
    else if (path === '/admin/aigc/video/task/list') data = { total: historicalTasks.length, rows: historicalTasks }
    else throw new Error(`Unexpected offline route: ${method} ${path}`)
    return Response.json({ code: 200, data })
  })
  resources.restoreTransport = () => { transport.mockRestore() }
  if (options.nestedProject) await mkdir(project)
  await writeFile(join(project, 'project_config.json'), JSON.stringify({ jubian_script_id: scriptId }))
  const configured = await configurationFixture({ hmr: false, rows: [
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
    { id: 'native', name: 'cordis:native-executor' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline' } },
    { id: 'llm', name: 'cordis:llm' }, { id: 'sessions', name: 'cordis:sessions' },
    { id: 'projections', name: 'cordis:projections' }, { id: 'agents', name: 'cordis:agents' },
    { id: 'persistence', name: 'cordis:persistence', config: { root: join(root, 'sessions'), compression: 'none' } },
    { id: 'loop', name: 'cordis:loop', config: { agents: [] } },
    { id: 'controller', name: 'cordis:controller' },
    { id: 'jubian', name: 'cordis:jubian', config: { baseUrl: 'https://watch-dispatch.invalid', workspaceSecrets: false,
      ledgerRoot, generationWatchRoot: watchRoot, generationWatch: options.generationWatch !== false,
      watchPollIntervalMs: 60_000, watchTimeoutMs: 60_000,
      videoBatchMaxItems: 2, sessionVideoSelection: options.missingSelection === true || options.sessionVideoSelection === true } },
  ], builtins: { prompt: SystemPrompt, tools: Tools, 'native-executor': NativeExecutor, credentials: MemoryCredentials, llm: Llm, sessions: SessionStore,
    projections: SessionProjections, agents: AgentRegistry, loop: AgentLoop, persistence: JsonlSessionPersistence,
    controller: { inject: ['llm', 'sessions', 'sessionProjections', 'agents'], apply: async (scope: Context) => {
      await createSessionTestController(scope, { cwd: root, defaultModelSelection: () => selection })
    } }, jubian: Jubian } })
  resources.ctx = configured.ctx
  const current = configured.ctx
  for (const entry of current.loader.entries()) await entry.fiber?.await()
  current.llm.registerAdapter(['mock'], new MockAdapter(Array.from({ length: 4 }, () => textResponse('Keep the original operation.')),
    options.reasoningEffort === undefined ? undefined : { efforts: [{ id: options.reasoningEffort, name: 'High' }] }))
  await current.plugin(LocalFileSystem, { cwd: root })
  const directoryFiber = current.plugin(WorkingDirectory); await directoryFiber
  const agent = await current.agentLoop.create(SessionId('ordinary-production-owner'),
    { ...selection, ...options.reasoningEffort === undefined ? {} : { reasoningEffort: options.reasoningEffort } }, { cwd: root })
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Open the original production task.' }], source: { kind: 'user' } }))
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
  if (options.nestedProject) await current.workingDirectory.set(agent, project)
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
  return { ctx: current, root, project, requests, historicalTasks, agent, store, ledger, plan, invoke, workspace,
    directoryFiber, ownedFiber, board, model, coordinator }
}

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
