/** Session video choices survive reload and cannot silently change paid generation. */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Sessions, { SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import Agents from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import Llm, { createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import Subagents from '@deepseek-ai/dsh-subagent'
import * as Spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { mountWorkingDirectoryFixture } from '../../../subagent/subagent/tests/working-directory-fixture.ts'
import { JUBIAN_TOKEN_REF, JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { brandString } from '@deepseek-ai/dsh-brand'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { validateTypertManifest } from '@deepseek-ai/dsh-typert-loader'
import { TYPERT } from '@deepseek-ai/dsh-tool-jubian/typert'
import { provideBrowserCredentials } from '../../../api/gateway/tests/browser-credentials.ts'
import type { CoordinationTaskId } from '../../../session/session-coordinator/src/types.ts'
import { installCoordinatedVideoFence } from '../src/coordinated-video-control.ts'
import * as ModelSettings from '../src/model-settings.ts'
import { JubianVideoSelection, videoOptions, videoSelectionContext } from '../src/video-session.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionVideoSelection } from '../src/video-session-types.ts'

const catalogue = JSON.parse(await readFile(new URL('../../jubian-api/tests/fixtures/catalogue-20261016.json', import.meta.url), 'utf8')) as Record<string, unknown[]>
const huanchangCatalogue: unknown = JSON.parse(await readFile(new URL('../../jubian-api/tests/fixtures/catalogue-huanchang-20261114.json', import.meta.url), 'utf8'))
if (!Array.isArray(huanchangCatalogue)) throw new Error('Expected the recorded Huanchang catalogue rows')
const huanchangRows: readonly unknown[] = huanchangCatalogue
const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose() })

async function fixture(defaultModel?: { modelId: string; platformId: string; resolution: string }, enabled = true,
  modelCatalogue: readonly unknown[] = catalogue['1']!, menu?: {
    credential: () => Promise<string>
    readOrderContext: () => Promise<string | undefined>
    beforeCatalogue?: () => Promise<void>
    catalogueStatus?: () => number | undefined
  }) {
  const root = await mkdtemp(join(tmpdir(), 'muse-video-choice-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const ctx = new Context()
  cleanup.push(() => ctx.fiber.dispose())
  await ctx.plugin(Sessions)
  await ctx.plugin(SystemPrompt); await ctx.plugin(Tools)
  await ctx.plugin(NativeToolExecutor)
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(Llm); await ctx.plugin(SessionProjections); await ctx.plugin(Agents); await ctx.plugin(AgentLoop, { agents: [] })
  const script: ConstructorParameters<typeof MockAdapter>[0] = []
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  const agent = await ctx.agentLoop.create(SessionId('video-choice'), { provider: 'mock', model: 'mock' }, { cwd: root })
  const inject = vi.spyOn(agent, 'inject')
  const requests: Array<{ path: string; method: string; body?: Record<string, unknown> }> = []
  let board: Record<string, unknown> | undefined
  const client = new JubianClient({ credential: menu?.credential ?? (async () => 'fixture'), baseUrl: 'https://video.invalid', fetch: async (url, init) => {
    const path = new URL(url instanceof Request ? url.url : url.toString()).pathname
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : undefined
    requests.push({ path, method: init?.method ?? 'GET', ...(body ? { body } : {}) })
    if (path.includes('getSelectList')) {
      await menu?.beforeCatalogue?.()
      const status = menu?.catalogueStatus?.()
      if (status !== undefined) return new Response(null, { status })
    }
    if (init?.method === 'PUT' && body) board = body
    return new Response(JSON.stringify({ code: 200, data: path.includes('getSelectList') ? modelCatalogue : path.includes('/list') ? { rows: [board], total: 1 } : board }), { status: 200 })
  } })
  const ledger = new JubianLedger({ root })
  await ctx.plugin(JubianVideoSelection, { client, ledger, enabled, ...(defaultModel ? { defaultModel } : {}),
    ...(menu ? { readOrderContext: menu.readOrderContext } : {}) })
  const service = ctx.jubianVideoSelection
  return { ctx, agent, adapter, script, inject, service, requests, root, ledger, client,
    setBoard(value: Record<string, unknown>) { board = value } }
}

async function mountMenuGateway(ctx: Context) {
  provideBrowserCredentials(ctx)
  await ctx.plugin(Connection)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccess)
  await ctx.plugin(TypertGateway)
  ctx.typert.register(validateTypertManifest('@deepseek-ai/dsh-tool-jubian', TYPERT))
}

it('uses an actual browser menu selection only while its account, project and price context remain current', async () => {
  let credential = 'fixture-owner'
  let orderContext = 'project:11;quote:120'
  let unavailable = false
  let credentialUnavailable = false
  const { ctx, agent, service, ledger, requests, root } = await fixture(undefined, true, catalogue['1'], {
    async credential() {
      if (credentialUnavailable) throw new Error('fixture account unavailable')
      return credential
    },
    async readOrderContext() {
      if (unavailable) throw new Error('fixture context unavailable')
      return orderContext
    },
  })
  await mountMenuGateway(ctx)
  const invoke = (method: 'catalogue' | 'select', args: Record<string, unknown> = {}, peer = ctx.connection.browserPeer) =>
    ctx.typertGateway.invoke({ namespace: 'jubianVideoSelection', method, args, peer })
  const [choice] = await service.catalogue()
  if (!choice) throw new Error('Fixture catalogue is empty')
  const saved = await service.select(agent, choice.key, 0)
  const args = { agentId: agent.id, key: choice.key, expectedRevision: saved.revision }
  const confirm = async () => {
    await invoke('catalogue')
    await expect(invoke('select', args)).resolves.toEqual(saved)
  }
  const observed = () => service.verifiedMenuReference(agent.session, agent.session.seq)
  const sequenceBeforeMenu = agent.session.seq - 1
  await expect(observed()).resolves.toBe(false)
  const otherPeer = new Connection.Peer(ctx, { principal: { kind: 'owner' } })
  try {
    await invoke('catalogue', {}, otherPeer)
    await expect(invoke('select', args, otherPeer)).resolves.toEqual(saved)
    await expect(observed()).resolves.toBe(false)
  } finally { await otherPeer.dispose() }

  await confirm()
  const firstConfirmation = agent.session.seq
  expect(ctx.sessionProjections.checkpoint(agent.session).jubianVideoSelection).toMatchObject({
    val: { selection: saved, menuSession: agent.id },
  })
  await expect(service.verifiedMenuReference(agent.session, sequenceBeforeMenu)).resolves.toBe(false)
  await expect(observed()).resolves.toBe(true)
  await confirm()
  expect(agent.session.seq).toBe(firstConfirmation)
  agent.session.append('user/message', createUserMessage({ source: { kind: 'user' },
    content: [{ type: 'text', text: '只核对当前模型设置。' }] }), { surfaceOp: 'append' })
  const laterSequence = agent.session.seq
  expect(laterSequence).toBeGreaterThan(firstConfirmation)
  await confirm()
  await expect(service.verifiedMenuReference(agent.session, firstConfirmation)).resolves.toBe(true)

  orderContext = 'project:11;quote:121'
  await expect(observed()).resolves.toBe(false)
  await confirm()
  await expect(observed()).resolves.toBe(true)
  await expect(service.verifiedMenuReference(agent.session, firstConfirmation)).resolves.toBe(false)
  unavailable = true
  await expect(observed()).resolves.toBe(false)
  unavailable = false
  credentialUnavailable = true
  await expect(observed()).resolves.toBe(false)
  credentialUnavailable = false
  credential = 'fixture-different-account'
  await expect(observed()).resolves.toBe(false)
  ctx.emit('credentials/reference-updated', credentialRef(JUBIAN_TOKEN_REF))
  await expect(invoke('select', args)).resolves.toEqual(saved)
  await expect(observed()).resolves.toBe(false)

  await confirm()
  await expect(observed()).resolves.toBe(true)
  const moved = await mkdtemp(join(root, 'different-project-'))
  agent.session.append('working-directory/change', { cwd: moved })
  await expect(observed()).resolves.toBe(false)
  expect(ctx.sessionProjections.checkpoint(agent.session).jubianVideoSelection?.val).toEqual({ selection: saved })
  expect(service.current(agent)).toEqual(saved)
  expect(requests.map(request => request.method)).not.toContain('PUT')
  expect(await ledger.records()).toEqual([])
})

it.each([
  { method: 'catalogue', status: 503 },
  { method: 'select', status: 401 },
] as const)('does not renew a revoked menu proof when the fresh $method read fails with $status', async ({ method, status }) => {
  let failure: number | undefined
  let credential = 'fixture-original'
  const { ctx, agent, service, ledger, requests } = await fixture(undefined, true, catalogue['1'], {
    credential: async () => credential,
    readOrderContext: async () => 'project:11;quote:120',
    catalogueStatus: () => failure,
  })
  await mountMenuGateway(ctx)
  const peer = ctx.connection.browserPeer
  const getCatalogue = () => ctx.typertGateway.invoke({ namespace: 'jubianVideoSelection', method: 'catalogue', args: {}, peer })
  const [choice] = await service.catalogue()
  if (!choice) throw new Error('Fixture catalogue is empty')
  const select = (expectedRevision: number) => ctx.typertGateway.invoke({ namespace: 'jubianVideoSelection', method: 'select',
    args: { agentId: agent.id, key: choice.key, expectedRevision }, peer })
  await getCatalogue()
  const chosen = await select(0)
  const original = agent.session.seq
  await expect(service.verifiedMenuReference(agent.session, original)).resolves.toBe(true)

  credential = 'fixture-after-revocation'
  ctx.emit('credentials/reference-updated', credentialRef(JUBIAN_TOKEN_REF))
  agent.session.append('user/message', createUserMessage({ source: { kind: 'user' },
    content: [{ type: 'text', text: '只查询当前选择。' }] }), { surfaceOp: 'append' })
  const next = agent.session.seq
  if (method === 'select') await getCatalogue()
  failure = status
  await expect(method === 'select' ? select(1) : getCatalogue()).rejects.toThrow(`HTTP ${status}`)
  expect(service.current(agent)).toEqual(chosen)
  expect(agent.session.seq).toBe(next)
  await expect(service.verifiedMenuReference(agent.session, original)).resolves.toBe(false)
  await expect(service.verifiedMenuReference(agent.session, next)).resolves.toBe(false)

  failure = undefined
  await getCatalogue()
  await expect(select(1)).resolves.toEqual(chosen)
  await expect(service.verifiedMenuReference(agent.session, next)).resolves.toBe(true)
  await expect(service.verifiedMenuReference(agent.session, original)).resolves.toBe(false)
  expect(requests.every(request => request.method === 'GET')).toBe(true)
  expect(await ledger.records()).toEqual([])
})

it.each(['initial context', 'later context', 'credential', 'changed quote'] as const)(
  'keeps the explicit menu choice without supplying order evidence on %s loss', async (failure) => {
    let contextReads = 0
    let catalogueWasRead = false
    let armed = false
    const { ctx, service, agent, ledger, requests } = await fixture(undefined, true, catalogue['1'], {
      async credential() {
        if (armed && catalogueWasRead && failure === 'credential') throw new Error('fixture credential expired')
        return 'fixture-owner'
      },
      async readOrderContext() {
        contextReads++
        if (contextReads === (failure === 'initial context' ? 1 : 2) && failure.endsWith('context')) {
          throw new Error('fixture order context unavailable')
        }
        return failure === 'changed quote' && contextReads === 2 ? 'project:11;quote:121' : 'project:11;quote:120'
      },
      async beforeCatalogue() { if (armed) catalogueWasRead = true },
    })
    await mountMenuGateway(ctx)
    const peer = ctx.connection.browserPeer
    const [choice] = await service.catalogue()
    if (!choice) throw new Error('Fixture catalogue is empty')
    await ctx.typertGateway.invoke({ namespace: 'jubianVideoSelection', method: 'catalogue', args: {}, peer })
    armed = true
    const args = { agentId: agent.id, key: choice.key, expectedRevision: 0 }
    const chosen = await ctx.typertGateway.invoke({ namespace: 'jubianVideoSelection', method: 'select', args, peer })
    expect(chosen).toEqual({ ...choice, revision: 1 })
    expect(service.current(agent)).toEqual(chosen)
    expect(ctx.sessionProjections.checkpoint(agent.session).jubianVideoSelection?.val)
      .toEqual({ selection: chosen, menuSession: agent.id })
    await expect(service.verifiedMenuReference(agent.session, agent.session.seq)).resolves.toBe(false)
    expect(requests.every(request => request.method === 'GET')).toBe(true)
    expect(await ledger.records()).toEqual([])
  },
)

it('does not accept a catalogue delivered after its browser request is canceled as a menu receipt', async () => {
  const started = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  let delay = false
  const { ctx, service, agent, ledger } = await fixture(undefined, true, catalogue['1'], {
    credential: async () => 'fixture-owner',
    readOrderContext: async () => 'project:11;quote:120',
    async beforeCatalogue() {
      if (!delay) return
      started.resolve(undefined)
      await release.promise
    },
  })
  await mountMenuGateway(ctx)
  const [choice] = await service.catalogue()
  if (!choice) throw new Error('Fixture catalogue is empty')
  const peer = ctx.connection.browserPeer
  const abort = new AbortController()
  const missingMenu = await service.select(agent, choice.key, 0)
  delay = true
  const pending = ctx.typertGateway.invoke({ namespace: 'jubianVideoSelection', method: 'catalogue', args: {}, peer, signal: abort.signal })
  try {
    await started.promise
    abort.abort()
  } finally {
    delay = false
    release.resolve(undefined)
  }
  await expect(pending).resolves.toContainEqual(choice)
  await expect(ctx.typertGateway.invoke({ namespace: 'jubianVideoSelection', method: 'select',
    args: { agentId: agent.id, key: choice.key, expectedRevision: 1 }, peer })).resolves.toEqual(missingMenu)
  await expect(service.verifiedMenuReference(agent.session, agent.session.seq)).resolves.toBe(false)
  expect(ctx.sessionProjections.checkpoint(agent.session).jubianVideoSelection?.val).toEqual({ selection: missingMenu })
  expect(await ledger.records()).toEqual([])
})

it('preserves the model but removes paid provenance when the durable log is shorter than its checkpoint', async () => {
  const { ctx, service, agent, ledger, root } = await fixture(undefined, true, catalogue['1'], {
    credential: async () => 'fixture-owner',
    readOrderContext: async () => 'project:11;quote:120',
  })
  await ctx.plugin({ inject: ['sessionProjections'], apply: installCoordinatedVideoFence })
  await mountMenuGateway(ctx)
  const peer = ctx.connection.browserPeer
  const [choice, replacement] = await service.catalogue()
  if (!choice || !replacement) throw new Error('Fixture needs two available models')
  const select = async (key: string, expectedRevision: number) => {
    await ctx.typertGateway.invoke({ namespace: 'jubianVideoSelection', method: 'catalogue', args: {}, peer })
    return ctx.typertGateway.invoke({ namespace: 'jubianVideoSelection', method: 'select',
      args: { agentId: agent.id, key, expectedRevision }, peer })
  }
  const saved = await select(choice.key, 0)
  const retained = agent.session.snapshotEvents()
  expect(ctx.sessionProjections.checkpoint(agent.session).jubianVideoSelection?.val)
    .toEqual({ selection: saved, menuSession: agent.id })
  await select(replacement.key, 1)
  const checkpoint = ctx.sessionProjections.checkpoint(agent.session)
  const recovered = await ctx.agents.create({ sessionId: SessionId('recovered-video-choice'), seed: retained,
    meta: { cwd: root }, agentOptions: { provider: 'mock', model: 'mock' } })
  ctx.sessionProjections.hydrate(recovered.agent.session, checkpoint, retained, SessionLogOffset(0))
  expect(service.current(recovered.agent)).toEqual(saved)
  expect(ctx.sessionProjections.checkpoint(recovered.agent.session).jubianVideoSelection?.val).toEqual({ selection: saved })
  await expect(service.verifiedMenuReference(recovered.agent.session, recovered.agent.session.seq)).resolves.toBe(false)
  await expect(ctx.jubianCoordinatedVideoFence(recovered.agent, { scriptId: 11, episode: 2, projectDir: root },
    new AbortController().signal)).resolves.toEqual({ kind: 'blocked', reason: '原派工协调服务暂不可核实。' })
  expect(await ledger.records()).toEqual([])
})

it('does not turn an assignment relay into an independent order when its coordinator is unavailable', async () => {
  const { ctx, agent, ledger, requests, root } = await fixture()
  await ctx.plugin({ inject: ['sessionProjections'], apply: installCoordinatedVideoFence })
  const target = { scriptId: 11, episode: 2, projectDir: root }
  const fence = () => ctx.jubianCoordinatedVideoFence(agent, target, new AbortController().signal)
  await expect(fence()).resolves.toEqual({ kind: 'direct' })
  const relay = createUserMessage({
    source: { kind: 'muse-coordination', form: 'relay', purpose: 'assignment',
      sender: SessionId('main'), taskId: brandString<CoordinationTaskId>('fixture-assignment'), revision: 1 },
    content: [{ type: 'text', text: '原派工，请按已核范围处理。' }],
  })
  agent.session.append('user/message', relay, { surfaceOp: 'append' })
  agent.session.append('user/message', createUserMessage({ source: relay.source, content: relay.content }), { surfaceOp: 'append' })
  await expect(fence()).resolves.toEqual({ kind: 'blocked', reason: '原派工协调服务暂不可核实。' })
  expect(requests).toEqual([])
  expect(await ledger.records()).toEqual([])
})

it('records same-revision menu provenance without republishing the selected model', async () => {
  const { ctx, agent, service } = await fixture()
  const choice = (await service.catalogue())[0]!
  const changed = vi.fn()
  const unsubscribe = ctx.sessionProjections.onChanged((session, key, value) => {
    if (session === agent.session && key === 'jubianVideoSelection') changed(value)
  })
  try {
    const selected = await service.select(agent, choice.key, 0)
    const published = service.current(agent)
    expect(changed).toHaveBeenCalledTimes(1)
    changed.mockClear()
    agent.session.append('jubian/video-selection', { selection: { ...selected }, menuSession: agent.id })
    expect(service.current(agent)).toBe(published)
    expect(ctx.sessionProjections.checkpoint(agent.session).jubianVideoSelection).toMatchObject({
      ver: 2, val: { selection: selected, menuSession: agent.id },
    })
    expect(changed).not.toHaveBeenCalled()
  } finally { unsubscribe() }
})

it('records the parent video choice before a fresh spawned child requests its model', async () => {
  const f = await fixture(defaults)
  await f.ctx.plugin(Subagents)
  await f.ctx.plugin(Spawn, { providerName: 'spawn' })
  const options = await f.service.catalogue()
  const choice = options.find(option => option.maxDurationSeconds === 15)!
  await f.service.select(f.agent, choice.key, 0)
  f.script.push(textResponse('已按继承的视频模型核对本集。'))
  const run = await f.ctx.subagents.startActivation({ provider: 'spawn', label: 'video model inheritance', delivery: 'caller',
    parent: f.agent, prompt: [{ type: 'text', text: '核对本集所选视频模型与时长。' }], signal: new AbortController().signal })
  const child = f.ctx.agents.get(run.childId)
  if (child === undefined) throw new Error('Fresh video-choice child was not published')
  try {
    await run.result
    const inherited = f.service.selectionFor(child.session)
    expect(inherited).toEqual({ ...choice, revision: 1 })
    expect(child.session.snapshotEvents().filter(event => event.type === 'jubian/video-selection')).toHaveLength(1)
    const requestText = f.adapter.requests[0]!.messages.flatMap(message => message.content)
      .flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
    expect(requestText).toContain(videoSelectionContext(inherited))
    expect({ inherited, context: videoSelectionContext(inherited) }).toMatchSnapshot('fresh child video choice')
    expect(f.requests.every(request => request.method === 'GET')).toBe(true)
  } finally { await run.dispose() }
})

it('samples each new child from the latest parent choice without changing existing children or the parent', async () => {
  const f = await fixture(defaults)
  const options = await f.service.catalogue()
  const first = options.find(option => option.maxDurationSeconds === 15)!
  const second = options.find(option => option.maxDurationSeconds === 30)!
  const third = options.find(option => option.key !== first.key && option.key !== second.key)!
  await f.service.select(f.agent, first.key, 0)
  const create = async (id: string) => (await f.ctx.agents.create({ sessionId: SessionId(id), agentOptions: { provider: 'mock', model: 'mock' },
    meta: { cwd: f.root, origin: 'subagent', parentSession: f.agent.id } })).agent
  const older = await create('video-child-before-switch')
  await f.service.select(f.agent, second.key, 1)
  const newer = await create('video-child-after-switch')
  expect(f.service.selectionFor(older.session)).toEqual({ ...first, revision: 1 })
  expect(f.service.selectionFor(newer.session)).toEqual({ ...second, revision: 1 })
  await f.service.select(newer, third.key, 1)
  expect(f.service.selectionFor(f.agent.session)).toEqual({ ...second, revision: 2 })
  expect(f.service.selectionFor(newer.session)).toEqual({ ...third, revision: 2 })
  expect(await f.service.initialize(older)).toEqual({ ...first, revision: 1 })
  expect(f.requests.every(request => request.method === 'GET')).toBe(true)
})

it('keeps forked and child-owned choices and uses the configured default when the parent has no choice', async () => {
  const f = await fixture(defaults)
  const options = await f.service.catalogue()
  const own = options.find(option => option.maxDurationSeconds === 15)!
  const emptyChild = (await f.ctx.agents.create({ sessionId: SessionId('video-child-default'), agentOptions: { provider: 'mock', model: 'mock' },
    meta: { cwd: f.root, origin: 'subagent', parentSession: f.agent.id } })).agent
  expect(f.service.selectionFor(emptyChild.session)).toBeNull()
  expect(await f.service.initialize(emptyChild)).toMatchObject({ ...defaults, revision: 1 })
  const parentChoice = await f.service.select(f.agent, own.key, 0)
  const seed = f.agent.session.snapshotEvents()
  const forked = (await f.ctx.agents.create({ sessionId: SessionId('video-child-fork'), agentOptions: { provider: 'mock', model: 'mock' }, seed, inheritedEventCount: SessionLogOffset(seed.length),
    meta: { cwd: f.root, origin: 'subagent', parentSession: f.agent.id, isSeeded: true } })).agent
  expect(f.service.selectionFor(forked.session)).toEqual(parentChoice)
  expect(forked.session.snapshotEvents().filter(event => event.type === 'jubian/video-selection')).toHaveLength(1)
  const childChoice = options.find(option => option.key !== own.key)!
  const owned = (await f.ctx.agents.create({ sessionId: SessionId('video-child-own'), agentOptions: { provider: 'mock', model: 'mock' },
    meta: { cwd: f.root, origin: 'subagent', parentSession: f.agent.id },
    setup: async (_ctx, child) => { await f.service.select(child, childChoice.key, 0) } })).agent
  expect(f.service.selectionFor(owned.session)?.key).toBe(childChoice.key)
  expect(owned.session.snapshotEvents().filter(event => event.type === 'jubian/video-selection')).toHaveLength(1)
  expect(f.requests.every(request => request.method === 'GET')).toBe(true)
})

it('offers every video catalogue model with exact resolution, channel and known duration limits', () => {
  const options = videoOptions(catalogue['1'])
  expect(new Set(options.map(option => option.modelId))).toEqual(new Set(catalogue['1']!.map(value => (value as { modelId: string }).modelId)))
  expect(options.find(option => option.modelId === 'doubao-seedance-2-0-260128')?.maxDurationSeconds).toBe(15)
  expect(options.find(option => option.modelId === 'doubao-seedance-2-5-260628')?.maxDurationSeconds).toBe(30)
  expect(options.some(option => option.maxDurationSeconds === null)).toBe(true)
  expect(() => videoOptions({})).toThrow()
})

it('selects HappyWan from the account catalogue and stops a 46-second card before a write', async () => {
  const models: unknown = JSON.parse(await readFile(new URL('../../jubian-api/tests/fixtures/catalogue-happywan-20261208.json',
    import.meta.url), 'utf8'))
  if (!Array.isArray(models)) throw new Error('Expected the recorded HappyWan catalogue')
  const f = await fixture(undefined, true, models)
  const options = await f.service.catalogue()
  expect(options.map(option => option.key).sort()).toEqual(['121:1080p', '121:480p', '121:720p'])
  expect(options.find(option => option.key === '121:720p')).toMatchObject({ modelId: 'happywan', platformId: 'HH',
    standardId: 121, resolution: '720p', genTypes: [1, 2, 3, 4], ratios: ['9:16'], maxDurationSeconds: 45 })
  const selection = await f.service.select(f.agent, '121:720p', 0)
  expect(videoSelectionContext(selection)).toContain('单次生成时长上限 45 秒')
  const args = { method: 'prepare_video', storyboard_id: 12, project_dir: f.root }
  const saved = { modelId: 'happywan', platformId: 'HH', standardId: 121, resolution: '720p' }
  f.setBoard({ id: 12, modelConfig: { ...saved, duration: 45 } })
  await expect(f.service.reconcile(f.agent, args)).resolves.toBeUndefined()
  f.setBoard({ id: 12, modelConfig: { ...saved, duration: 46 } })
  await expect(f.service.reconcile(f.agent, args)).rejects.toThrow('上限 45 秒')
  expect(f.requests.every(request => request.method === 'GET')).toBe(true)
})

it('retains the recorded Huanchang wire identities and recognizes only known Seedance capability aliases', () => {
  const options = videoOptions(huanchangRows)
  expect(options.map(option => [option.key, option.platformId, option.modelId, option.maxDurationSeconds])).toEqual([
    ['92:480p', 'FZ_HUAN_CHANG', 'doubao-seedance-2.0', 15],
    ['92:720p', 'FZ_HUAN_CHANG', 'doubao-seedance-2.0', 15],
    ['93:480p', 'FZ_HUAN_CHANG', 'doubao-seedance-2.5', 30],
    ['93:720p', 'FZ_HUAN_CHANG', 'doubao-seedance-2.5', 30],
  ])
  expect(options.find(option => option.key === '93:480p')).toMatchObject({ genTypes: [3, 4], ratios: ['16:9', '9:16', 'adaptive'] })
  const unknown = videoOptions([{ id: 900, platformId: 'FZ_HUAN_CHANG', modelId: 'doubao-seedance-2.5-unknown',
    modelName: 'Unverified model', videoStandards: [{ resolution: '480p', ratio: '9:16' }], genTypes: [{ type: 3 }] }])
  expect(unknown[0]?.maxDurationSeconds).toBeNull()
})

it('persists only explicit choices, suppresses repeats and refuses concurrent stale selections', async () => {
  const f = await fixture()
  expect(f.service.selectionFor(f.agent.session)).toBeNull()
  const options = await f.service.catalogue()
  const option = options.find(option => option.modelId === 'doubao-seedance-2-5-260628')!
  const selected = await f.service.select(f.agent, option.key, 0)
  expect(f.service.selectionFor(f.agent.session)).toEqual(selected)
  expect(f.inject).toHaveBeenCalledOnce()
  expect(await f.service.select(f.agent, option.key, 1)).toEqual(selected)
  expect(f.agent.session.snapshotEvents().filter(event => event.type === 'jubian/video-selection')).toHaveLength(1)
  await expect(f.service.select(f.agent, options[0]!.key, 0)).rejects.toThrow('已改变')
  await expect(f.service.select(f.agent, 'missing-model', 1)).rejects.toThrow('不可用')
  const reopened = f.ctx.sessions.create(SessionId('reopened'), { seed: f.agent.session.snapshotEvents() })
  expect(f.service.selectionFor(reopened)).toEqual(selected)
  const context = videoSelectionContext(selected)
  expect(context).toContain('30 秒')
  expect(context).toContain('读取剧变项目不改变')
  expect(context).toContain('duration_conflict')
})

it('publishes an initial selection and later explicit changes, and releases an aborted stream', async () => {
  const f = await fixture()
  const controller = new AbortController()
  const iterator = f.service.watch(f.agent, controller.signal)[Symbol.asyncIterator]()
  expect((await iterator.next()).value).toBeNull()
  const next = iterator.next()
  const option = (await f.service.catalogue())[0]!
  const choice = await f.service.select(f.agent, option.key, 0)
  expect((await next).value).toEqual(choice)
  const ended = iterator.next()
  controller.abort()
  expect((await ended).done).toBe(true)
})

it.each(['prepare_video', 'generate'])('refuses overlong %s packages before any PUT and names the human decision tool', async (method) => {
  const f = await fixture()
  const option = (await f.service.catalogue()).find(option => option.modelId === 'doubao-seedance-2-0-260128')!
  await f.service.select(f.agent, option.key, 0)
  f.setBoard({ id: 12, scriptId: 9, modelConfig: { duration: 25 } })
  await expect(f.service.reconcile(f.agent, { method, storyboard_id: 12, project_dir: f.root }))
    .rejects.toThrow('jubian_video_model duration_conflict')
  expect(f.requests.every(request => request.method === 'GET')).toBe(true)
})

it.each(['submit_video', 'generate'])('refuses an old %s frozen preview after a model switch without creating a paid request', async (method) => {
  const f = await fixture()
  const options = await f.service.catalogue()
  const first = options[0]!
  await f.service.select(f.agent, first.key, 0)
  const path = join(f.root, 'preview.json')
  await writeFile(path, JSON.stringify({ payload: { modelConfig: JSON.stringify({ ...first }) } }))
  const second = options.find(option => option.key !== first.key)!
  await f.service.select(f.agent, second.key, 1)
  await expect(f.service.reconcile(f.agent, { method, preview_path: path, idempotency_key: 'unsubmitted' }))
    .rejects.toThrow('SESSION_VIDEO_SELECTION_CHANGED')
  expect(f.requests.every(request => request.method === 'GET')).toBe(true)
})

it('asks once about a duration decrease and keeps the selected model when the user chooses to replan', async () => {
  const f = await fixture()
  const option = (await f.service.catalogue()).find(option => option.modelId === 'doubao-seedance-2-0-260128')!
  const chosen = await f.service.select(f.agent, option.key, 0)
  const ask = vi.fn(async () => ({ answers: [{ id: 'duration', selected: ['保留当前模型，重新拆包'] }] }))
  f.ctx.provide('userQuestions', { ask })
  expect(await f.service.ask(f.agent, { method: 'duration_conflict', reason: '本批三张卡超过15秒', duration_seconds: 25 }, new AbortController().signal))
    .toMatchObject({ action: 'replan_packages', selection: chosen, paid_requests: 0 })
  expect(ask).toHaveBeenCalledOnce()
  expect(f.service.selectionFor(f.agent.session)).toEqual(chosen)
})

it.each(['prepare_video', 'generate'])('%s synchronizes an existing card without generating, preserving dialogue, assets, ratio and duration', async (method) => {
  const f = await fixture()
  await writeFile(join(f.root, 'project_config.json'), JSON.stringify({ jubian_script_id: 9 }))
  const option = (await f.service.catalogue()).find(option => option.modelId === 'doubao-seedance-2-5-260628' && option.resolution === '480p')!
  await f.service.select(f.agent, option.key, 0)
  const before = { modelId: 'doubao-seedance-2-0-260128', platformId: 'YU_DIAN', resolution: '720p', standardId: 11,
    genType: 3, duration: 12, ratio: '9:16', genNum: 1, prompt: '@小红说：“我回来了。”', materialList: [{ materialKey: '小红', assetId: 'a', sortOrder: 1 }] }
  f.setBoard({ id: 12, scriptId: 9, episodeId: 10, isGenerate: 1, modelConfig: JSON.stringify(before),
    storyboardMaterialList: [{ materialKey: '小红', assetId: 'a', sortOrder: 1 }] })
  await f.service.reconcile(f.agent, { method, storyboard_id: 12, project_dir: f.root })
  const writes = f.requests.filter(request => request.method !== 'GET')
  expect(writes).toHaveLength(1)
  expect(writes[0]).toMatchObject({ method: 'PUT', path: '/aigc/storyboard', body: { id: 12, isGenerate: 0 } })
  const saved = JSON.parse(String(writes[0]!.body!.modelConfig)) as Record<string, unknown>
  expect(saved).toMatchObject({ modelId: option.modelId, platformId: option.platformId, resolution: option.resolution,
    standardId: option.standardId, duration: 12, ratio: before.ratio, prompt: before.prompt, materialList: before.materialList })
  expect(writes[0]!.body!.storyboardMaterialList).toEqual([{ materialKey: '小红', assetId: 'a', sortOrder: 1 }])
})

it('opening the model menu or checking a duration never commits the deployment default during unattended recovery', async () => {
  const f = await fixture(defaults)
  f.ctx.provide('sessionCoordinator', { mode: { unattended: true } })
  const prompt = await f.ctx.systemPrompt.assemble({ agent: f.agent })
  expect(prompt.contexts.find(context => context.name === 'jubian:video-selection')?.text).toContain('分镜已保存')
  await f.service.reconcile(f.agent, { method: 'submit_video', idempotency_key: 'a'.repeat(64) })
  const controller = new AbortController()
  const watch = f.service.watch(f.agent, controller.signal)[Symbol.asyncIterator]()
  expect(await watch.next()).toMatchObject({ value: null })
  expect(await f.service.initialize(f.agent)).toBeNull()
  expect(await f.service.ask(f.agent, { method: 'duration_conflict', reason: '长分包', duration_seconds: 15 }, controller.signal))
    .toEqual({ action: 'replan_packages', selection: null, paid_requests: 0, unattended: true })
  expect(f.service.current(f.agent)).toBeNull()
  expect(f.requests).toHaveLength(0)
  controller.abort()
  await watch.return?.()
})

it('validates the saved provider model for an unattended worker without selecting or writing its deployment default', async () => {
  const f = await fixture(defaults)
  f.ctx.provide('sessionCoordinator', { mode: { unattended: true } })
  const saved = { modelId: 'doubao-seedance-2-0-260128', platformId: 'FANG_ZHOU', resolution: '720p',
    genType: 3, duration: 12, ratio: '9:16', genNum: 1 }
  f.setBoard({ id: 12, scriptId: 9, modelConfig: saved })
  const warnings = new Set<string>()
  await f.service.reconcile(f.agent, { method: 'prepare_video', storyboard_id: 12, project_dir: f.root }, warnings)
  expect([...warnings]).toHaveLength(1)
  expect(f.service.current(f.agent)).toBeNull()
  expect(f.requests.every(request => request.method === 'GET')).toBe(true)
  f.setBoard({ id: 12, scriptId: 9, modelConfig: { ...saved, platformId: '' } })
  await expect(f.service.reconcile(f.agent, { method: 'prepare_video', storyboard_id: 12, project_dir: f.root })).rejects.toThrow('缺少已保存')
})

it.each(['modelId', 'platformId', 'standardId', 'resolution'] as const)(
  'does not charge a valid saved %s over an unattended choice', async (field) => {
    const f = await fixture(defaults)
    f.ctx.provide('sessionCoordinator', { mode: { unattended: true } })
    const options = await f.service.catalogue()
    const initial = options[0]!
    await f.service.select(f.agent, initial.key, 0)
    const selected = await f.service.select(f.agent, options.find(option => option.key !== initial.key)!.key, 1)
    const current = { ...selected, duration: 8, genType: 3, genNum: 1, modelGenerationTypeId: 7, videoStandardId: 91, ratio: '9:16' }
    const stale = { ...current, [field]: field === 'standardId' ? 999 : 'other' }
    expect(() => { f.service.assertCurrent(f.agent, stale) }).toThrow('SESSION_VIDEO_SELECTION_CHANGED')
    expect(() => { f.service.assertCurrent(f.agent, current) }).not.toThrow()
    expect(f.requests.every(request => request.method === 'GET')).toBe(true)
  })

it('keeps the inherited choice local and checks the worker choice again before a new reservation', async () => {
  const f = await fixture(defaults)
  f.ctx.provide('sessionCoordinator', { mode: { unattended: true } })
  const first = await f.service.select(f.agent, (await f.service.catalogue())[0]!.key, 0)
  const { agent } = await f.ctx.agents.create({ sessionId: SessionId('video-worker'), agentOptions: { provider: 'mock', model: 'mock' },
    meta: { cwd: f.root, origin: 'subagent', parentSession: f.agent.id } })
  const saved = { ...first, duration: 8, genType: 3, genNum: 1, modelGenerationTypeId: 7, videoStandardId: 91, ratio: '9:16' }
  expect(() => { f.service.assertCurrent(agent, saved) }).not.toThrow()
  const other = (await f.service.catalogue()).find(option => option.key !== first.key)!
  await f.service.select(agent, other.key, 1)
  expect(() => { f.service.assertCurrent(agent, saved) }).toThrow('SESSION_VIDEO_SELECTION_CHANGED')
  expect(() => { f.service.assertCurrent(f.agent, saved) }).not.toThrow()
  expect(f.requests.every(request => request.method === 'GET')).toBe(true)
})

it('keeps the model without asking in an unattended run and replans a duration conflict', async () => {
  const f = await fixture()
  const option = (await f.service.catalogue()).find(option => option.modelId === 'doubao-seedance-2-0-260128')!
  const chosen = await f.service.select(f.agent, option.key, 0)
  const ask = vi.fn()
  f.ctx.provide('userQuestions', { ask })
  f.ctx.provide('sessionCoordinator', { mode: { unattended: true } })
  expect(await f.service.ask(f.agent, { method: 'duration_conflict', reason: '三张卡为25秒', duration_seconds: 25 }, new AbortController().signal))
    .toEqual({ action: 'replan_packages', selection: chosen, paid_requests: 0, unattended: true })
  expect(await f.service.ask(f.agent, { method: 'choose', reason: '换模型' }, new AbortController().signal))
    .toEqual({ action: 'unchanged', selection: chosen, paid_requests: 0, unattended: true })
  expect(ask).not.toHaveBeenCalled()
  expect(f.service.selectionFor(f.agent.session)).toEqual(chosen)
  expect(f.requests.every(request => request.method === 'GET')).toBe(true)
})

it.each([null, 'unattended', {}, { mode: null }, { mode: { unattended: false } }])('still asks a person when the coordinator is %j', async (coordinator) => {
  const f = await fixture()
  const option = (await f.service.catalogue()).find(option => option.modelId === 'doubao-seedance-2-0-260128')!
  await f.service.select(f.agent, option.key, 0)
  const ask = vi.fn(async () => ({ answers: [{ id: 'duration', selected: ['保留当前模型，重新拆包'] }] }))
  f.ctx.provide('userQuestions', { ask })
  f.ctx.provide('sessionCoordinator', coordinator)
  expect(await f.service.ask(f.agent, { method: 'duration_conflict', reason: 'conflict', duration_seconds: 25 }, new AbortController().signal))
    .toMatchObject({ action: 'replan_packages', paid_requests: 0 })
  expect(ask).toHaveBeenCalledOnce()
})

it('can select a longer model after one batch conflict question and records the explicit answer', async () => {
  const f = await fixture()
  const options = await f.service.catalogue()
  await f.service.select(f.agent, options.find(option => option.maxDurationSeconds === 15)!.key, 0)
  const ask = vi.fn(async (request: { questions: Array<{ options: Array<{ label: string }> }> }) => ({
    answers: [{ id: 'answer', selected: [ask.mock.calls.length === 1 ? '更换模型，保留原视频包' : request.questions[0]!.options[0]!.label] }],
  }))
  f.ctx.provide('userQuestions', { ask })
  const result = await f.service.ask(f.agent, { method: 'duration_conflict', reason: '三张卡为25秒', duration_seconds: 25 }, new AbortController().signal)
  expect(result).toMatchObject({ action: 'selected', selection: { maxDurationSeconds: 30, revision: 2 }, paid_requests: 0 })
  expect(ask).toHaveBeenCalledTimes(2)
  expect(f.service.selectionFor(f.agent.session)?.maxDurationSeconds).toBe(30)
  expect(f.requests.every(request => request.method === 'GET')).toBe(true)
})

it('permits original paid-key reconciliation after a switch and never permits a foreign ledger method', async () => {
  const f = await fixture()
  await f.ledger.begin({ idempotencyKey: 'accepted-original', method: 'storyboard_native_submit', requestSha256: 'sha256:old' })
  await expect(f.service.reconcile(f.agent, { method: 'submit_video', idempotency_key: 'accepted-original' })).resolves.toBeUndefined()
  await f.ledger.begin({ idempotencyKey: 'foreign', method: 'image_generate', requestSha256: 'sha256:other' })
  await expect(f.service.reconcile(f.agent, { method: 'submit_video', idempotency_key: 'foreign' })).rejects.toThrow('SESSION_VIDEO_MODEL_REQUIRED')
  expect(f.requests).toHaveLength(0)
})

it.each(['storyboard_generate', 'storyboard_native_submit'] as const)(
  'permits generate reconciliation of an original %s key without changing the session or card', async (method) => {
    const f = await fixture(defaults)
    await f.ledger.begin({ idempotencyKey: 'original-generate', method, requestSha256: 'sha256:original' })
    const before = f.agent.session.seq
    await expect(f.service.reconcile(f.agent, { method: 'generate', idempotency_key: 'original-generate' }))
      .resolves.toBeUndefined()
    expect(f.requests).toHaveLength(0)
    expect(f.agent.session.seq).toBe(before)
    expect(f.service.selectionFor(f.agent.session)).toBeNull()
  },
)

it('rejects missing generate preparation arguments and foreign keys before initializing or synchronizing', async () => {
  const f = await fixture(defaults)
  await expect(f.service.reconcile(f.agent, { method: 'generate', storyboard_id: 12 }))
    .rejects.toThrow('project_dir')
  await expect(f.service.reconcile(f.agent, { method: 'generate', project_dir: f.root }))
    .rejects.toThrow('storyboard_id')
  await f.ledger.begin({ idempotencyKey: 'foreign-generate', method: 'image_generate', requestSha256: 'sha256:other' })
  await expect(f.service.reconcile(f.agent, { method: 'generate', storyboard_id: 12,
    project_dir: f.root, idempotency_key: 'foreign-generate' })).rejects.toThrow()
  expect(f.requests).toHaveLength(0)
  expect(f.service.selectionFor(f.agent.session)).toBeNull()
})

it.each([false, true])('checks every batch preview and permits original batch keys after a conversation switch, unattended=%s', async (unattended) => {
  const f = await fixture()
  f.ctx.provide('sessionCoordinator', { mode: { unattended } })
  const option = (await f.service.catalogue())[0]!
  await f.service.select(f.agent, option.key, 0)
  const path = join(f.root, 'batch-preview.json')
  await writeFile(path, JSON.stringify({ payload: { modelConfig: { ...option, duration: 8 } } }))
  const video_previews = [{ preview_path: path, idempotency_key: 'batch-original' }]
  await expect(f.service.reconcile(f.agent, { method: 'submit_video_batch', video_previews })).resolves.toBeUndefined()
  const other = (await f.service.catalogue()).find(candidate => candidate.key !== option.key)!
  await f.service.select(f.agent, other.key, 1)
  await expect(f.service.reconcile(f.agent, { method: 'submit_video_batch', video_previews })).rejects.toThrow('SESSION_VIDEO_SELECTION_CHANGED')
  await f.ledger.begin({ idempotencyKey: 'batch-original', method: 'storyboard_native_submit', requestSha256: 'sha256:original' })
  await expect(f.service.reconcile(f.agent, { method: 'submit_video_batch', video_previews })).resolves.toBeUndefined()
})

const defaults = { modelId: 'doubao-seedance-2-5-260628', platformId: 'FANG_ZHOU', resolution: '480p' }
const huanchangDefaults = { modelId: 'doubao-seedance-2.5', platformId: 'FZ_HUAN_CHANG', resolution: '480p' }
it('initializes the verified Huanchang default once and records its actual channel and duration in context', async () => {
  const f = await fixture(huanchangDefaults, true, huanchangRows)
  const [first, second] = await Promise.all([f.service.initialize(f.agent), f.service.initialize(f.agent)])
  expect(first).toEqual(second)
  expect(first).toMatchObject({ ...huanchangDefaults, key: '93:480p', standardId: 93, revision: 1, maxDurationSeconds: 30 })
  expect(videoSelectionContext(first)).toContain('通道 FZ_HUAN_CHANG；modelId=doubao-seedance-2.5；standardId=93')
  expect(videoSelectionContext(first)).toContain('单次生成时长上限 30 秒')
  expect(f.agent.session.snapshotEvents().filter(event => event.type === 'jubian/video-selection').map(event => event.data.selection)).toEqual([first])
  expect(f.inject).toHaveBeenCalledOnce()
  expect(f.adapter.requests).toHaveLength(0)
  expect(f.requests).toEqual([{ method: 'GET', path: '/model/charge/getSelectList' }])
})

it('preserves an explicit old-channel choice when the deployment default moves to Huanchang', async () => {
  const f = await fixture(huanchangDefaults, true, [...catalogue['1']!, ...huanchangRows])
  const oldChoice = (await f.service.catalogue()).find(option => option.modelId === defaults.modelId
    && option.platformId === defaults.platformId && option.resolution === defaults.resolution)
  if (oldChoice === undefined) throw new Error('The old-channel fixture choice is missing')
  const selected = await f.service.select(f.agent, oldChoice.key, 0)
  const before = { requests: f.requests.length, seq: f.agent.session.seq }
  expect(await f.service.initialize(f.agent)).toEqual(selected)
  expect(f.service.current(f.agent)).toEqual(selected)
  expect(f.requests).toHaveLength(before.requests)
  expect(f.agent.session.seq).toBe(before.seq)
  expect(f.inject).toHaveBeenCalledOnce()
})

it('rejects an unavailable Huanchang default instead of falling back to the old channel', async () => {
  const f = await fixture(huanchangDefaults)
  await expect(f.service.initialize(f.agent)).rejects.toThrow('默认视频模型暂不可用')
  expect(f.service.current(f.agent)).toBeNull()
  expect(f.agent.session.snapshotEvents().some(event => event.type === 'jubian/video-selection')).toBe(false)
  expect(f.inject).not.toHaveBeenCalled()
  expect(f.adapter.requests).toHaveLength(0)
  expect(f.requests).toEqual([{ method: 'GET', path: '/model/charge/getSelectList' }])
})

it('initializes the live default once without waking the model or submitting generation', async () => {
  const f = await fixture(defaults)
  const [a, b] = await Promise.all([f.service.initialize(f.agent), f.service.initialize(f.agent)])
  expect(a).toMatchObject({ ...defaults, revision: 1, maxDurationSeconds: 30 })
  expect(a).toEqual(b)
  expect(f.inject).toHaveBeenCalledOnce()
  expect(f.requests).toHaveLength(1)
  expect(f.requests[0]!.method).toBe('GET')
  expect(f.adapter.requests).toHaveLength(0)
  expect(await f.service.initialize(f.agent)).toEqual(a)
  expect(f.agent.session.snapshotEvents().filter(event => event.type === 'jubian/video-selection')).toHaveLength(1)
})
it('keeps a human choice made while the default catalogue is being read', async () => {
  const f = await fixture(defaults)
  const options = videoOptions(catalogue['1'])
  let resume!: (value: typeof options) => void
  const paused = new Promise<typeof options>((resolve) => { resume = resolve })
  vi.spyOn(f.service, 'catalogue').mockImplementationOnce(() => paused)
  const initializing = f.service.initialize(f.agent)
  const other = options.find(option => option.maxDurationSeconds === 15)!
  const chosen = await f.service.select(f.agent, other.key, 0)
  resume(options)
  expect(await initializing).toEqual(chosen)
  expect(await f.service.initialize(f.agent)).toEqual(chosen)
  expect(f.inject).toHaveBeenCalledOnce()
})
it('reports an unavailable default while allowing an explicit supported replacement', async () => {
  const f = await fixture({ ...defaults, resolution: 'missing-resolution' })
  await expect(f.service.initialize(f.agent)).rejects.toThrow('默认视频模型暂不可用')
  expect(f.service.selectionFor(f.agent.session)).toBeNull()
  const choice = (await f.service.catalogue())[0]!
  await f.service.select(f.agent, choice.key, 0)
  expect(await f.service.initialize(f.agent)).toMatchObject({ key: choice.key })
  expect(f.requests.every(request => request.method === 'GET')).toBe(true)
})

it('reads configured defaults without resuming or changing a session, and projects legacy selections unchanged', async () => {
  const f = await fixture(defaults)
  const before = f.agent.session.seq
  expect(f.service.defaults()).toEqual(defaults)
  expect(f.requests).toHaveLength(0)
  expect(f.agent.session.seq).toBe(before)
  expect(f.ctx.sessionProjections.snapshot(f.agent.session, ['jubianVideoSelection']).values).toEqual({ jubianVideoSelection: null })
  const explicit = { ...videoOptions(catalogue['1']).find(option => option.maxDurationSeconds === 15)!, revision: 7 }
  f.agent.session.append('jubian/video-selection', { selection: explicit })
  expect(f.ctx.sessionProjections.snapshot(f.agent.session, ['jubianVideoSelection']).values).toEqual({ jubianVideoSelection: explicit })
  expect(await f.service.initialize(f.agent)).toEqual(explicit)
  expect(f.requests).toHaveLength(0)
  expect(f.inject).not.toHaveBeenCalled()
})

it('adds synchronous review advice to one selection context after the choice is committed', async () => {
  const f = await fixture()
  const option = videoOptions(catalogue['1']).find(option => option.maxDurationSeconds === 15)!
  const reviewer = vi.fn((agent: Agent, selection: SessionVideoSelection) => {
    expect(agent).toBe(f.agent)
    expect(f.service.current(agent)).toEqual(selection)
    return '上次检查的第2包请求21秒，超过当前15秒上限；完整台词未截断。'
  })
  const unregister = f.service.registerContextReviewer(reviewer)
  const before = f.agent.session.seq
  const selected = await f.service.select(f.agent, option.key, 0)
  expect(reviewer).toHaveBeenCalledOnce()
  expect(f.agent.session.eventAt(SessionSeq(before))?.type).toBe('jubian/video-selection')
  const afterSelection = f.agent.session.seq
  expect(f.inject).toHaveBeenCalledOnce()
  expect(f.inject.mock.calls[0]?.[0]).toMatchObject({ source: { kind: 'jubian-video-selection' }, content: [{ type: 'text',
    text: `${videoSelectionContext(selected)}\n上次检查的第2包请求21秒，超过当前15秒上限；完整台词未截断。` }] })
  expect(await f.service.select(f.agent, option.key, 1)).toEqual(selected)
  expect(reviewer).toHaveBeenCalledOnce()
  expect(f.inject).toHaveBeenCalledOnce()
  expect(f.agent.session.seq).toBe(afterSelection)
  unregister()
  unregister()
  const other = videoOptions(catalogue['1']).find(candidate => candidate.key !== option.key)!
  const next = await f.service.select(f.agent, other.key, 1)
  expect(reviewer).toHaveBeenCalledOnce()
  expect(f.inject.mock.calls[1]?.[0]).toMatchObject({ content: [{ type: 'text', text: videoSelectionContext(next) }] })
})

it('removes a plugin-owned reviewer when its registering fiber is disposed', async () => {
  const f = await fixture()
  const reviewer = vi.fn(() => '插件检查建议。')
  const plugin = f.ctx.plugin({ inject: ['jubianVideoSelection'], apply(scope) {
    scope.jubianVideoSelection.registerContextReviewer(reviewer)
  } })
  await plugin
  const options = videoOptions(catalogue['1'])
  const first = options[0]!
  await f.service.select(f.agent, first.key, 0)
  expect(reviewer).toHaveBeenCalledOnce()
  await plugin.dispose()
  const second = options.find(option => option.key !== first.key)!
  const selected = await f.service.select(f.agent, second.key, 1)
  expect(reviewer).toHaveBeenCalledOnce()
  expect(f.inject.mock.calls[1]?.[0]).toMatchObject({ content: [{ type: 'text', text: videoSelectionContext(selected) }] })
})

it('keeps a committed choice and other advice when one reviewer throws', async () => {
  const f = await fixture()
  f.service.registerContextReviewer(() => { throw new Error('synthetic reviewer failure') })
  const succeeding = vi.fn(() => '其余检查仍完成，仅供参考。')
  f.service.registerContextReviewer(succeeding)
  const option = videoOptions(catalogue['1'])[0]!
  const selected = await f.service.select(f.agent, option.key, 0)
  expect(f.service.current(f.agent)).toEqual(selected)
  expect(succeeding).toHaveBeenCalledOnce()
  expect(f.inject).toHaveBeenCalledOnce()
  const message = f.inject.mock.calls[0]?.[0]
  expect(message).toMatchObject({ source: { kind: 'jubian-video-selection' } })
  const content = JSON.stringify(message)
  expect(content).toContain(videoSelectionContext(selected))
  expect(content).toContain('其余检查仍完成，仅供参考。')
  expect(content).toContain('视频模型选择已保存；自动检查暂不可用')
  expect(content).not.toContain('synthetic reviewer failure')
  expect(f.adapter.requests).toHaveLength(0)
})

it('does not call a reviewer removed earlier in the same synchronous review', async () => {
  const f = await fixture()
  let unregisterLater: () => void = () => undefined
  f.service.registerContextReviewer(() => { unregisterLater(); return '' })
  const later = vi.fn(() => '已卸载检查不应进入上下文。')
  unregisterLater = f.service.registerContextReviewer(later)
  const option = videoOptions(catalogue['1'])[0]!
  const selected = await f.service.select(f.agent, option.key, 0)
  expect(later).not.toHaveBeenCalled()
  expect(f.inject).toHaveBeenCalledOnce()
  expect(f.inject.mock.calls[0]?.[0]).toMatchObject({ content: [{ type: 'text', text: videoSelectionContext(selected) }] })
})

it.each([null, [], 1, { id: 0, modelId: 'model', platformId: 'channel' },
  { standardId: 1, modelId: 'model', platformId: 'channel', videoStandards: null }])(
  'rejects malformed account video rows before publishing any choices: %j', (value) => {
    expect(() => videoOptions([value])).toThrow()
  },
)
it('keeps optional catalogue labels and generation types absent without borrowing defaults', () => {
  expect(videoOptions([{ standardId: 2, modelId: 'custom', platformId: 'LIVE', videoStandards: [
    { resolution: '720p' }, { resolution: null, ratio: '16:9' },
  ] }])).toEqual([{ key: '2:720p', modelId: 'custom', modelName: 'custom', platformId: 'LIVE',
    standardId: 2, resolution: '720p', genTypes: [], ratios: [], maxDurationSeconds: null }])
})
it('describes an unselected conversation and exposes no implicit deployment default', async () => {
  const f = await fixture()
  expect(f.service.defaults()).toBeNull()
  expect(videoSelectionContext(null)).toContain('尚未选择')
  expect(await f.service.initialize(f.agent)).toBeNull()
  expect(f.requests).toEqual([])
})
it('refuses explicit model selection when conversation selection is disabled', async () => {
  const f = await fixture(undefined, false)
  const assembled = await f.ctx.systemPrompt.assemble({ agent: f.agent })
  expect(assembled.contexts.some(item => item.name === 'jubian:video-selection' && item.text.length > 0)).toBe(false)
  await expect(f.service.select(f.agent, 'any', 0)).rejects.toThrow('未启用')
  expect(f.requests).toEqual([])
})
it('leaves a fresh child without an absent parent unselected', async () => {
  const f = await fixture()
  const missing = (await f.ctx.agents.create({ sessionId: SessionId('orphan-video-choice'),
    agentOptions: { provider: 'mock', model: 'mock' },
    meta: { cwd: f.root, origin: 'subagent', parentSession: SessionId('absent-parent') } })).agent
  expect(f.service.current(missing)).toBeNull()
})
it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('refuses a malformed conflict duration %s without asking', async (duration_seconds) => {
  const f = await fixture()
  const ask = vi.fn()
  f.ctx.provide('userQuestions', { ask })
  await expect(f.service.ask(f.agent, { method: 'choose', reason: 'select', duration_seconds }, new AbortController().signal))
    .rejects.toThrow('must be positive')
  expect(ask).not.toHaveBeenCalled()
})
it('requires a question service and complete conflict evidence without changing a choice', async () => {
  const f = await fixture()
  await expect(f.service.ask(f.agent, { method: 'choose', reason: 'select' }, new AbortController().signal))
    .rejects.toThrow('service unavailable')
  f.ctx.provide('userQuestions', { ask: vi.fn() })
  await expect(f.service.ask(f.agent, { method: 'duration_conflict', reason: 'conflict', duration_seconds: 25 }, new AbortController().signal))
    .rejects.toThrow('requires a current model')
  await f.service.select(f.agent, videoOptions(catalogue['1'])[0]!.key, 0)
  await expect(f.service.ask(f.agent, { method: 'duration_conflict', reason: 'conflict' }, new AbortController().signal))
    .rejects.toThrow('longest affected package')
})
it('does not change the selected model after a dismissed conflict or model question', async () => {
  const f = await fixture()
  const current = await f.service.select(f.agent, videoOptions(catalogue['1'])[0]!.key, 0)
  const ask = vi.fn(async () => ({ answers: [] }))
  f.ctx.provide('userQuestions', { ask })
  expect(await f.service.ask(f.agent, { method: 'duration_conflict', reason: 'conflict', duration_seconds: 25 }, new AbortController().signal))
    .toEqual({ action: 'unchanged', selection: current, paid_requests: 0 })
  expect(await f.service.ask(f.agent, { method: 'choose', reason: 'select' }, new AbortController().signal))
    .toEqual({ action: 'unchanged', selection: current, paid_requests: 0 })
  expect(f.service.current(f.agent)).toEqual(current)
})
it('selects an explicit first model from the human answer without a prior selection', async () => {
  const f = await fixture()
  const ask = vi.fn(async (request: { questions: Array<{ options: Array<{ label: string }> }> }) => ({
    answers: [{ id: 'video-model', selected: [request.questions[0]!.options[0]!.label] }],
  }))
  f.ctx.provide('userQuestions', { ask })
  expect(await f.service.ask(f.agent, { method: 'choose', reason: 'select' }, new AbortController().signal))
    .toMatchObject({ action: 'selected', selection: { revision: 1 }, paid_requests: 0 })
  expect(ask).toHaveBeenCalledOnce()
})
it('refuses to offer a model for an unsupported requested duration', async () => {
  const f = await fixture()
  const ask = vi.fn()
  f.ctx.provide('userQuestions', { ask })
  await expect(f.service.ask(f.agent, { method: 'choose', reason: 'select', duration_seconds: 300 }, new AbortController().signal))
    .rejects.toThrow('No verified model')
  expect(ask).not.toHaveBeenCalled()
})
it('refuses a stale candidate removed while the human question was pending', async () => {
  const f = await fixture()
  const option = videoOptions(catalogue['1'])[0]!
  const options = [option]
  vi.spyOn(options, 'filter').mockReturnValue(options)
  vi.spyOn(f.service, 'catalogue').mockResolvedValue(options)
  f.ctx.provide('userQuestions', { ask: async (request: { questions: Array<{ options: Array<{ label: string }> }> }) => {
    const label = request.questions[0]!.options[0]!.label
    options.splice(0)
    return { answers: [{ id: 'video-model', selected: [label] }] }
  } })
  await expect(f.service.ask(f.agent, { method: 'choose', reason: 'select' }, new AbortController().signal))
    .rejects.toThrow('Selected model unavailable')
  expect(f.service.current(f.agent)).toBeNull()
})
it('checks the selected duration at reservation and rejects missing preview paths', async () => {
  const f = await fixture()
  const option = videoOptions(catalogue['1']).find(value => value.maxDurationSeconds === 15)!
  await f.service.select(f.agent, option.key, 0)
  expect(() =>{  f.service.assertCurrent(f.agent, { ...option, duration: 20 }) }).toThrow('SESSION_VIDEO_DURATION_EXCEEDED')
  await expect(f.service.reconcile(f.agent, { method: 'submit_video' })).resolves.toBeUndefined()
  await expect(f.service.reconcile(f.agent, { method: 'submit_video_batch', video_previews: [{ idempotency_key: 5 }] }))
    .rejects.toThrow('Prepare a current video preview')
  expect(f.requests.every(request => request.method === 'GET')).toBe(true)
})
it('does not rewrite a card already using the conversation model', async () => {
  const f = await fixture()
  const option = videoOptions(catalogue['1'])[0]!
  await f.service.select(f.agent, option.key, 0)
  f.setBoard({ id: 12, scriptId: 9, modelConfig: { ...option, duration: 8 } })
  await f.service.reconcile(f.agent, { method: 'prepare_video', storyboard_id: 12, project_dir: f.root })
  expect(f.requests.filter(request => request.method === 'PUT')).toEqual([])
})
it.each(['platformId', 'resolution', 'standardId'] as const)('detects a mismatched saved %s before synchronizing', async (field) => {
  const f = await fixture()
  const option = videoOptions(catalogue['1'])[0]!
  await f.service.select(f.agent, option.key, 0)
  f.setBoard({ id: 12, scriptId: 9, modelConfig: { ...option, duration: 8, [field]: field === 'standardId' ? 999 : 'other' } })
  await expect(f.service.reconcile(f.agent, { method: 'prepare_video', storyboard_id: 12, project_dir: 5 }))
    .rejects.toThrow('先使用 prepare_video')
  expect(f.requests.filter(request => request.method === 'PUT')).toEqual([])
})
it.each(['preview', 'apply', 'readback'] as const)('does not continue after a model-sync %s conflict', async (phase) => {
  const f = await fixture()
  const options = videoOptions(catalogue['1'])
  const option = options.find(value => value.modelId === defaults.modelId && value.resolution === '480p')!
  await f.service.select(f.agent, option.key, 0)
  f.setBoard({ id: 12, scriptId: 9, modelConfig: { modelId: 'doubao-seedance-2-0-260128', platformId: 'YU_DIAN',
    resolution: '720p', standardId: 11, duration: 8, genType: 3, ratio: '9:16', genNum: 1 } })
  const change = () => f.service.select(f.agent, options.find(value => value.key !== option.key)!.key, 1)
  const model = vi.spyOn(ModelSettings, 'modelMethod').mockImplementation(async (_client, _ledger, args) => {
    if (args.method === 'preview') {
      if (phase === 'preview') await change()
      return { preview_path: 'frozen-plan', fingerprint: 'key' }
    }
    if (phase === 'apply') await change()
    return { items: [{ status: phase === 'readback' ? 'unknown' : 'applied' }] }
  })
  try {
    await expect(f.service.reconcile(f.agent, { method: 'prepare_video', storyboard_id: 12, project_dir: f.root }))
      .rejects.toThrow(phase === 'readback' ? '同步未确认' : '会话模型已变化')
    expect(model).toHaveBeenCalledTimes(phase === 'preview' ? 1 : 2)
    expect(f.requests.filter(request => request.method === 'PUT')).toEqual([])
  } finally { model.mockRestore() }
})

it('offers the configured default as context before initialization and asks for a choice only without that default', async () => {
  const withDefault = await fixture(defaults)
  const before = await withDefault.ctx.systemPrompt.assemble({ agent: withDefault.agent })
  expect(before.contexts.find(context => context.name === 'jubian:video-selection')?.text)
    .toContain(`本会话默认视频模型为 ${defaults.modelId}，分辨率 480p`)
  expect(withDefault.service.current(withDefault.agent)).toBeNull()
  expect(withDefault.requests).toEqual([])
  const withoutDefault = await fixture()
  const unselected = await withoutDefault.ctx.systemPrompt.assemble({ agent: withoutDefault.agent })
  expect(unselected.contexts.find(context => context.name === 'jubian:video-selection')?.text).toContain('尚未选择视频生成模型')
})
