import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import Llm, { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import * as Persistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools from '@deepseek-ai/dsh-tools'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import SessionProjectionCache, { checkpointRecord, projectionCacheDomainSpec } from '../../../session/session-projection-cache/src/index.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import SessionQuery from '../../../session-query/session-query-sqlite/src/index.ts'
import * as Jubian from '../src/index.ts'
import { contextPath, paidVideoIntent } from '../src/video-intent.ts'

const script = 542
const day = 751
const night = 752
const original = '请生成第8集视频，排除有小猫的镜头。'
const sibling = '跳过船夫出镜的分镜，请把第8集做成视频。'
const cacheDocument = z.looseObject({ version: z.literal(projectionCacheDomainSpec.version), record: checkpointRecord })
const subjectReceipt = z.looseObject({ script: z.literal(script), label: z.string(), exclude: z.literal(true) })
const preview = z.object({ preview_path: z.string().min(1), idempotencyKey: z.string().min(1) })

function mockProvider() {
  const origin = 'https://intent-recovery.invalid'
  const model = { modelId: 'happywan', platformId: 'YU_DIAN', standardId: 11, videoStandardId: 91,
    modelGenerationTypeId: 7, genType: 3, duration: 8, genNum: 1, ratio: '9:16', resolution: '480p',
    materialList: [], backupModelList: [] }
  const cast = [
    { id: 63, scriptId: script, name: '船夫', key: 'boatman', assetUrl: origin + '/boatman.png' },
    { id: 64, scriptId: script, name: '小猫', key: 'cat', assetUrl: origin + '/cat.png' },
  ]
  const cards = cast.map((image, index) => ({
    id: index === 0 ? day : night, scriptId: script, episodeCount: 8, episodeId: 607, sortOrder: index + 1,
    isGenerate: 0, storyboardName: 'EP08-P' + String(index + 1),
    modelConfig: JSON.stringify({ ...model, prompt: '@[' + image.name + '](' + image.key + ') 出镜人物：' + image.name
      + (index === 0 ? '；场景：白天庭院。' : '；场景：月夜庭院。') }),
    storyboardMaterialList: [{ materialAssetId: image.id, assetId: 'asset-' + image.key, materialKey: image.key,
      materialType: 'image', materialUrl: image.assetUrl, fileName: image.name, sortOrder: 1 }],
  }))
  const reads = new Map<string, unknown>([
    ['/aigc/storyboard/list', { rows: cards, total: cards.length, hasMore: false }],
    ['/admin/aigc/video/task/list', { rows: [], total: 0 }],
    ['/model/charge/getSelectList', [{ ...model, id: model.standardId, genTypes: [{ id: 7, type: 3 }],
      videoStandards: [{ id: 91, ratio: model.ratio, resolution: model.resolution, genNum: 1 }] }]],
    ['/aigc/material/list', { total: cast.length, rows: cast.map(image => ({ ...image, assetId: image.id,
      hsAssetId: 'asset-' + image.key, assetName: image.name, hsAssetStatus: 'Active', isUsed: 1 })) }],
  ])
  for (const image of cast) reads.set('/aigc/asset/' + String(image.id), image)
  for (const card of cards) reads.set('/aigc/storyboard/' + String(card.id), card)
  const writes: number[] = []
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (request, init) => {
    const url = new URL(request instanceof Request ? request.url : String(request))
    if (url.origin !== origin) throw new Error('Unexpected service')
    if (init?.method === 'PUT' && url.pathname === '/aigc/storyboard' && typeof init.body === 'string') {
      writes.push(z.object({ id: z.number(), isGenerate: z.literal(1) }).parse(JSON.parse(init.body)).id)
      return Response.json({ code: 200, data: 1 })
    }
    if (init?.method !== 'GET' || !reads.has(url.pathname)) throw new Error('Unexpected route: ' + url.pathname)
    return Response.json({ code: 200, data: reads.get(url.pathname) })
  })
  onTestFinished(() => { fetcher.mockRestore() })
  return { origin, writes }
}

async function testWorkspace() {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'intent-recovery-542-'))
  const cacheRoot = join(root, 'checkpoints')
  const prefixRoot = join(root, 'prefix-checkpoint')
  const sessions = join(root, 'sessions')
  const ledger = new JubianLedger({ root: join(root, 'ledger') })
  const provider = mockProvider()
  const ask = vi.fn(async () => { throw new Error('No additional human input') })
  const session = SessionId('original-operator-542')
  const checkpointAt = (directory: string) => join(directory, projectionCacheDomainSpec.name, 'sessions', String(session) + '.json')
  const cachePath = checkpointAt(cacheRoot)
  vi.stubEnv('DSH_HOME', root)
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })
  await mkdir(ledger.root)
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: script }))
  await writeFile(join(ledger.root, 'authorization.json'), JSON.stringify({ version: 1,
    projects: { [script]: { unit: 'CNY', limit: '2.00', estimates: { storyboard_native_submit: '0.50' } } } }))
  let calls = 0
  const mount = async () => {
    const { ctx } = await configurationFixture({ hmr: false, builtins: {
      credentials: MemoryCredentials, prompt: SystemPrompt, tools: Tools, executor: NativeExecutor, jubian: Jubian,
    }, rows: [
      { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline' } },
      { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' }, { id: 'executor', name: 'cordis:executor' },
      { id: 'jubian', name: 'cordis:jubian', config: { baseUrl: provider.origin, ledgerRoot: ledger.root,
        workspaceSecrets: false, requireVideoIntent: true, generationWatch: false } },
    ] })
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(Llm)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(Storage)
    await ctx.plugin(StorageJson, { root: cacheRoot })
    await ctx.plugin(StorageDomain, { backend: 'json' })
    await ctx.plugin(SessionProjectionCache, { writeEveryEvents: 200, writeIntervalMs: 5000 })
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(Persistence, { root: sessions, compression: 'none' })
    await ctx.plugin(SessionQuery, { path: ':memory:', openAt: 'never' })
    await ctx.plugin(AgentLoop, { agents: [] })
    ctx.llm.registerAdapter(['mock'], new MockAdapter(Array.from({ length: 6 }, () => textResponse('OK'))))
    ctx.provide('userQuestions', { ask })
    const projection = await ctx.sessionProjections.register(paidVideoIntent)
    const open = async (id: SessionId, resume: boolean) => {
      const agent = resume ? (await ctx.agents.resume({ resumeSessionId: id })).agent
        : await ctx.agentLoop.create(id, { provider: 'mock', model: 'mock' }, { cwd: root })
      const state = () => projection.stateOf(agent.session)
      const say = async (text: string) => {
        agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
        await agent.whenIdle()
        return state()
      }
      const invoke = (method: string, args: object) => executeToolFixture(ctx, {
        name: 'jubian_storyboard', callId: ToolCallId('recovery-' + String(++calls)), agent,
        arguments: { method, ...args }, signal: new AbortController().signal,
      })
      const prepare = async (id: number) => {
        const result = await invoke('prepare_video', { storyboard_id: id, project_dir: root })
        expect(result.isError, JSON.stringify(result.content)).toBe(false)
        const item = preview.parse(result.value)
        return { preview_path: item.preview_path, idempotency_key: item.idempotencyKey,
          estimated_cost_cny: '0.50', estimate_basis: 'fixture' }
      }
      const flush = () => ctx.sessions.flush(agent.session)
      const objectFile = () => {
        const source = state().messageId
        if (!source) throw new Error('Original user event missing')
        return contextPath(ledger.root, id, source) + '.object'
      }
      return { state, say, invoke, prepare, flush, objectFile }
    }
    const inspect = async () => {
      using observation = await ctx.sessionQuery.observeSession(session)
      expect(observation.source).toBe('prepared')
      const state = await ctx.sessionQuery.inspectSession(session, prepared => structuredClone(projection.stateOf(prepared)))
      return { state, messages: observation.events.filter(event => event.type === 'user/message').map(event => event.data.id) }
    }
    return { open, inspect, close: () => ctx.fiber.dispose() }
  }
  const untouched = async () => {
    expect(provider.writes).toEqual([])
    expect(await ledger.records()).toEqual([])
    expect(ask).not.toHaveBeenCalled()
  }
  const savePrefix = async () => {
    const reader = new Context()
    try {
      await reader.plugin(SessionStore)
      await reader.plugin(SessionProjections)
      await reader.sessionProjections.register(paidVideoIntent)
      await reader.plugin(Storage)
      await reader.plugin(StorageJson, { root: prefixRoot })
      await reader.plugin(StorageDomain, { backend: 'json' })
      await reader.plugin(SessionProjectionCache, { writeEveryEvents: 200, writeIntervalMs: 5000 })
      await reader.plugin(Persistence, { root: sessions, compression: 'none' })
      await reader.plugin(SessionQuery, { path: ':memory:', openAt: 'never' })
      using observed = await reader.sessionQuery.observeSession(session, { projectionMode: 'none' })
      expect(observed.source).toBe('prepared')
      const written = new Promise<void>((resolve) => {
        const unsubscribe = reader.on('domain/changed', (change) => {
          if (change.domain !== projectionCacheDomainSpec.name || change.table !== 'sessions'
            || change.key !== session || change.operation !== 'put') return
          unsubscribe()
          resolve()
        })
      })
      reader.sessionProjectionCache.coldSnapshot(observed.header, observed.inheritedEventCount, observed.events)
      await written
      const document = cacheDocument.parse(JSON.parse(await readFile(checkpointAt(prefixRoot), 'utf8')))
      expect(Object.keys(document.record.rows)).toEqual([paidVideoIntent.key])
      return document
    } finally {
      await reader.fiber.dispose()
    }
  }
  return { session, mount, cachePath, savePrefix, untouched, ask, ledger, writes: provider.writes }
}

it.each(['null', 'missing'] as const)(
  'MED-542 verifies the actual stored suffix after the cached original message becomes %s',
  async (missing) => {
    const workspace = await testWorkspace()
    const warm = await workspace.mount()
    const live = await warm.open(workspace.session, false)
    const assigned = await live.say('把第8集的夜景分镜生成视频。')
    expect(assigned.board?.mode).toBe('execute')
    expect(assigned.grant).toBeNull()
    const prepared = await live.prepare(night)
    await live.flush()
    const saved = await workspace.savePrefix()
    const row = saved.record.rows[paidVideoIntent.key]
    if (!row) throw new Error('Native projection checkpoint missing')
    const earlier = paidVideoIntent.stateSchema.parse(row.val)
    expect(earlier).toEqual(JSON.parse(JSON.stringify(assigned)))
    const amendment = await live.say('排除有小猫的镜头。')
    expect(amendment.conditions?.exclude?.episodes).toEqual([8])
    await live.flush()
    await warm.close()
    const { messageId: removed, ...withoutMessage } = earlier
    expect(removed).toBe(assigned.messageId)
    const changed = missing === 'null' ? { ...withoutMessage, messageId: null } : withoutMessage
    expect(paidVideoIntent.stateSchema.safeParse(changed).success).toBe(missing === 'null')
    await writeFile(workspace.cachePath, JSON.stringify({ ...saved, record: { ...saved.record,
      rows: { ...saved.record.rows, [paidVideoIntent.key]: { ...row, val: changed } } } }))
    const cold = await workspace.mount()
    const observed = await cold.inspect()
    expect(observed.messages).toEqual([assigned.messageId, amendment.conditions?.exclude?.source])
    if (missing === 'missing') {
      expect(observed.state.conditions?.exclude).toEqual(amendment.conditions?.exclude)
    } else {
      expect(observed.state.conditions?.exclude?.episodes).toBeUndefined()
      expect(observed.state.grant).toBeNull()
    }
    const writer = await cold.open(workspace.session, true)
    expect(writer.state().conditions?.exclude).toEqual(amendment.conditions?.exclude)
    const request = { video_previews: [prepared],
      actions: { operation: 'generate', script_id: script, include: [night], exclude: [] } }
    const review = await writer.invoke('check_video_scope', request)
    expect(review.value).toMatchObject({ put_sent: false,
      scope_recovery: { reason: 'object_filter_unverified', grants_approval: false } })
    expect(review.value).not.toHaveProperty('actions.checked_ref')
    expect((await writer.invoke('submit_video_batch', request)).isError).toBe(true)
    await workspace.untouched()
  },
)

it('MED-542 rejects absent and another operator-turn object receipt after a genuine reopen', async () => {
  const workspace = await testWorkspace()
  const warm = await workspace.mount()
  const live = await warm.open(workspace.session, false)
  await live.say(original)
  const file = live.objectFile()
  const saved = await readFile(file)
  expect(subjectReceipt.parse(JSON.parse(saved.toString('utf8'))).label).toBe('小猫')
  const candidate = await live.prepare(day)
  const request = { video_previews: [candidate],
    actions: { operation: 'generate', script_id: script, include: [day], exclude: [night] } }
  const first = await live.invoke('check_video_scope', request)
  expect(first.value).toMatchObject({ put_sent: false, actions: { include: [day], exclude: [night] } })
  const donor = await warm.open(SessionId('separate-exclusion-542'), false)
  await donor.say(sibling)
  const another = await readFile(donor.objectFile())
  expect(subjectReceipt.parse(JSON.parse(another.toString('utf8'))).label).toBe('船夫')
  await live.flush()
  const document = await workspace.savePrefix()
  const originalRow = document.record.rows[paidVideoIntent.key]
  if (!originalRow) throw new Error('Native exclusion checkpoint missing')
  const savedState = paidVideoIntent.stateSchema.parse(originalRow.val)
  if (!savedState.conditions?.exclude) throw new Error('Original exclusion evidence missing')
  const { exclude: removed, ...remaining } = savedState.conditions
  expect(removed.source).toBe(savedState.messageId)
  await warm.close()

  const savedFile = file + '.original-fixture'
  await rename(file, savedFile)
  await writeFile(workspace.cachePath, JSON.stringify({ ...document, record: { ...document.record, rows: {
    ...document.record.rows, [paidVideoIntent.key]: { ...originalRow, val: { ...savedState, conditions: remaining } },
  } } }))
  const cold = await workspace.mount()
  const observed = await cold.inspect()
  expect(observed.state.conditions?.exclude).toBeUndefined()
  expect(observed.state.boundary?.exclusion?.label).toBe('小猫')
  const resumed = await cold.open(workspace.session, true)
  expect(resumed.state().conditions?.exclude).toEqual(removed)
  expect(resumed.state().boundary?.exclusion?.label).toBe('小猫')
  for (const fault of ['missing', 'another-original'] as const) {
    if (fault === 'another-original') await writeFile(file, another, { flag: 'wx' })
    const review = await resumed.invoke('check_video_scope', request)
    expect(review.value).toMatchObject({ put_sent: false,
      scope_recovery: { reason: 'object_filter_unverified', grants_approval: false } })
    expect(review.value).not.toHaveProperty('actions.checked_ref')
    expect((await resumed.invoke('submit_video_batch', request)).isError).toBe(true)
    await workspace.untouched()
  }
  await rm(file)
  await rename(savedFile, file)
  const wrong = await resumed.prepare(night)
  const mistaken = await resumed.invoke('check_video_scope', { video_previews: [wrong],
    actions: { operation: 'generate', script_id: script, include: [night], exclude: [day] } })
  expect(mistaken.value).toMatchObject({ put_sent: false })
  expect(mistaken.value).not.toHaveProperty('actions.checked_ref')
  await workspace.untouched()
  const recovered = await resumed.invoke('check_video_scope', request)
  expect(recovered.value).toMatchObject({ put_sent: false, actions: { include: [day], exclude: [night] },
    items: [{ storyboard_id: day, idempotency_key: candidate.idempotency_key, status: 'covered' }] })
  const actions = z.object({ actions: z.looseObject({ checked_ref: z.string().regex(/^[a-f0-9]{64}$/u) }) }).parse(recovered.value).actions
  for (const replayed of [false, true]) {
    const result = await resumed.invoke('submit_video_batch', { ...request, actions })
    expect(result.value).toMatchObject({ results: [{ idempotency_key: candidate.idempotency_key, put_sent: !replayed, replayed }] })
    expect(workspace.writes).toEqual([day])
    expect(await workspace.ledger.records()).toMatchObject([{
      video_storyboard_id: day, idempotency_key: candidate.idempotency_key, quoted_amount: '0.50', outcome: 'accepted',
    }])
  }
  expect(workspace.ask).not.toHaveBeenCalled()
})

it('MED-552 captures an original object only when the restored exclusion still cites its user message', async () => {
  const { SessionLogOffset } = await import('@deepseek-ai/dsh-session')
  const { actionState, captureEpisodeContext } = await import('../src/video-intent.ts')
  const workspace = await testWorkspace()
  const warm = await workspace.mount()
  const live = await warm.open(workspace.session, false)
  const assigned = await live.say(original)
  const liveReceipt = await readFile(live.objectFile(), 'utf8')
  await live.flush()
  const document = await workspace.savePrefix()
  await warm.close()

  const reader = new Context()
  onTestFinished(() => reader.fiber.dispose())
  await reader.plugin(SessionStore)
  await reader.plugin(SessionProjections)
  await reader.sessionProjections.register(paidVideoIntent)
  await reader.plugin(Persistence, { root: join(workspace.ledger.root, '..', 'sessions'), compression: 'none' })
  await reader.plugin(SessionQuery, { path: ':memory:', openAt: 'never' })
  using observed = await reader.sessionQuery.observeSession(workspace.session, { projectionMode: 'none' })
  expect(observed.source).toBe('prepared')
  const [event, extra] = observed.events.filter(entry => entry.type === 'user/message')
  if (!event || extra || event.data.source.kind !== 'user' || 'principal' in event.data.source) {
    throw new Error('Expected the single original operator message')
  }
  const [part, additional] = event.data.content
  if (part?.type !== 'text' || additional) throw new Error('Expected the original text part')
  expect(event.data.id).toBe(assigned.messageId)
  expect(part.text).toBe(original)
  const row = document.record.rows[paidVideoIntent.key]
  if (!row) throw new Error('Expected the original projection checkpoint')
  const state = paidVideoIntent.stateSchema.parse(row.val)
  if (!state.conditions?.exclude) throw new Error('Expected the original exclusion condition')
  const { exclude, ...conditions } = state.conditions
  expect(exclude.source).toBe(event.data.id)
  const incomplete = checkpointRecord.parse({ ...document.record, rows: { ...document.record.rows,
    [paidVideoIntent.key]: { ...row, val: { ...state, conditions } },
  } })
  const restore = (record: typeof document.record) => paidVideoIntent.stateSchema.parse(
    reader.sessionProjections.restore(record.rows, observed.events, SessionLogOffset(0),
      observed.header, observed.inheritedEventCount).checkpoint[paidVideoIntent.key]?.val,
  )
  const complete = restore(document.record)
  const missingSource = restore(incomplete)
  expect(complete).toMatchObject({ messageId: event.data.id, evidence: { source: event.data.id },
    boundary: { source: event.data.id, exclusion: { clause: exclude.clause, label: '小猫' } } })
  expect(missingSource).toEqual({ ...complete, conditions })
  const controls = join(workspace.ledger.root, '..', 'capture-complete')
  const damaged = join(workspace.ledger.root, '..', 'capture-source-missing')
  const present = contextPath(controls, workspace.session, event.data.id)
  const absent = contextPath(damaged, workspace.session, event.data.id)
  captureEpisodeContext(controls, workspace.session, actionState(complete), [], part.text)
  captureEpisodeContext(damaged, workspace.session, actionState(missingSource), [], part.text)
  await expect(readFile(present + '.object', 'utf8')).resolves.toBe(liveReceipt)
  await expect(readFile(absent, 'utf8')).resolves.toBe(JSON.stringify(String(script)))
  await expect(readFile(absent + '.object', 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  await workspace.untouched()
})
