import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import Gateway from '@deepseek-ai/dsh-api-gateway'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import Llm, { ToolCallId, createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools from '@deepseek-ai/dsh-tools'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'
import { proposalRelation } from '../src/operator-boundary.ts'
import { paidVideoIntent } from '../src/video-intent.ts'

const originalOrder = '按当前选好的模型,把第8集现有分镜卡全都出成片,做好我来审片。'

it.each([
  { text: originalOrder },
  { text: '用当前模型，把第8集现有的分镜卡全部做成视频，片子我自己审核。' },
])('keeps one episode and the selected model in the whole-card directive $text', ({ text }) => {
  expect(proposalRelation(text.normalize('NFKC'), 'owner')).toEqual({
    source: 'owner', slices: [{ episode: 8, unit: 'episode', include: [], exclude: [] }], missing: false, selectedModel: true,
  })
})

it.each([
  { text: '按当前选好的模型,把第8集现有分镜卡全都生成,做好我来审片。' },
  { text: '按当前选好的模型,把第8集现有分镜卡全都出成片,等我审完再提交。' },
  { text: '按当前选好的模型,第8集现有分镜卡我负责全都出成片,你只负责剪辑。' },
  { text: '按当前选好的模型,把第8集符合夜景条件的现有分镜卡全都出成片。' },
  { text: '原先那集先放着,改为生成第8集' },
  { text: '第8集,合计3张,合计5张,全部生成视频', previous: 9 },
  { text: '第8集,共0张,全部生成视频', previous: 9 },
  { text: '原先那集先放着,生成第8集', previous: 9 },
  { text: '原先那集先放着,改为生成第9集', previous: 9 },
])('keeps ambiguous, conditional, or withdrawn targets unavailable to proposals $text', ({ text, previous }) => {
  expect(proposalRelation(text, 'owner', undefined, 'preview', previous)).toBeUndefined()
})

it('keeps a withdrawn episode out of a distinct replacement order', () => {
  expect(proposalRelation('原先那集先放着,改为生成第8集', 'owner', undefined, 'preview', 9)).toEqual({
    source: 'owner', slices: [{ episode: 8, unit: 'episode', include: [], exclude: [] }], missing: false, heldEpisodes: [9],
  })
})

const previewResult = z.object({ preview_path: z.string(), idempotencyKey: z.string() })
const checkedResult = z.object({ actions: z.looseObject({ checked_ref: z.string() }).optional(), put_sent: z.literal(false) })
const providerBody = z.object({ id: z.number(), isGenerate: z.number(), modelConfig: z.string() })
const selectedModel = z.object({ modelId: z.string(), resolution: z.string() })

async function selectedModelHost() {
  const root = await mkdtemp(join(tmpdir(), 'jubian-owner-review-'))
  const savedHome = process.env.DSH_HOME
  process.env.DSH_HOME = root
  const stop: (() => void | Promise<void>)[] = []
  onTestFinished(async () => {
    try { for (const cleanup of stop.reverse()) await cleanup() } finally {
      if (savedHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = savedHome
      await rm(root, { recursive: true, force: true })
    }
  })
  const ledgerRoot = join(root, 'ledger')
  await mkdir(ledgerRoot)
  const scriptId = 7
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: scriptId }))
  await writeFile(join(ledgerRoot, 'authorization.json'), JSON.stringify({ version: 1, projects: {
    [scriptId]: { limit: '10', unit: 'CNY', estimates: { storyboard_native_submit: '1' } },
  } }))
  const model = { platformId: 'YU_DIAN', modelId: 'happywan', standardId: 11, genType: 3, modelGenerationTypeId: 7,
    videoStandardId: 91, duration: 8, ratio: '9:16', resolution: '480p', genNum: 1, materialList: [], backupModelList: [],
    prompt: '@[风车](pinwheel) 在窗边转动。' }
  const image = 'https://cdn.invalid/pinwheel.png'
  const cards = [{ id: 92, episode: 8, pack: 1 }, { id: 24, episode: 8, pack: 2 }, { id: 36, episode: 9, pack: 1 }]
  const rows = cards.map(({ id, episode, pack }) => ({
    scriptId, episodeId: 300 + episode, episodeCount: episode, sortOrder: pack - 1, id,
    storyboardName: `EP${String(episode).padStart(2, '0')}-P${pack}`, isGenerate: 0,
    modelConfig: JSON.stringify(model), storyboardMaterialList: [{ materialAssetId: 31, assetId: 'asset-pinwheel', fileName: '风车',
      materialKey: 'pinwheel', materialType: 'image', materialUrl: image, sortOrder: 1 }],
  }))
  const nativeWrites: { id: number; modelId: string; resolution: string }[] = []
  const baseUrl = 'https://operator-selected-model.invalid'
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== baseUrl) throw new Error('Unexpected transport destination')
    let data: unknown
    if (url.pathname === '/aigc/storyboard' && init?.method === 'PUT') {
      if (typeof init.body !== 'string') throw new Error('Expected the native JSON request body')
      const payload = providerBody.parse(JSON.parse(init.body))
      const row = rows.find(item => item.id === payload.id)
      if (!row) throw new Error('Unexpected original card')
      if (payload.isGenerate === 1) nativeWrites.push({ id: payload.id, ...selectedModel.parse(JSON.parse(payload.modelConfig)) })
      else row.modelConfig = payload.modelConfig
      data = 1
    } else if (url.pathname === '/aigc/storyboard/list') data = { rows, total: rows.length, hasMore: false }
    else if (url.pathname.startsWith('/aigc/storyboard/')) data = rows.find(row => url.pathname.endsWith('/' + String(row.id)))
    else if (url.pathname === '/model/charge/getSelectList') data = [{ ...model, id: 11, genTypes: [{ id: 7, type: 3 }],
      videoStandards: [{ id: 91, ratio: model.ratio, resolution: model.resolution, genNum: 1 }] }]
    else if (url.pathname === '/aigc/asset/31') data = { id: 31, scriptId, assetUrl: image, name: '风车' }
    else if (url.pathname === '/aigc/material/list') data = { total: 1, rows: [{
      id: 31, scriptId, assetId: 31, hsAssetId: 'asset-pinwheel', assetUrl: image, assetName: '风车', hsAssetStatus: 'Active', isUsed: 1,
    }] }
    else if (url.pathname === '/admin/aigc/video/task/list') data = { rows: [], total: 0 }
    else throw new Error('Unexpected route ' + url.pathname)
    return Response.json({ code: 200, data })
  })
  stop.push(() => { transport.mockRestore() })
  const { ctx } = await configurationFixture({ hmr: false, rows: [
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
    { id: 'executor', name: 'cordis:executor' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline' } },
    { id: 'jubian', name: 'cordis:jubian', config: { baseUrl, workspaceSecrets: false, ledgerRoot,
      requireVideoIntent: true, generationWatch: false, sessionVideoSelection: true, videoBatchMaxItems: 4 } },
  ], builtins: { prompt: SystemPrompt, tools: Tools, executor: NativeExecutor, credentials: MemoryCredentials, jubian: Jubian } })
  stop.push(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(Llm)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  ctx.llm.registerAdapter(['mock'], new MockAdapter(Array.from({ length: 5 }, () => textResponse('OK'))))
  const agent = await ctx.agentLoop.create(SessionId('selected-model-owner'), { provider: 'mock', model: 'mock' }, { cwd: root })
  const rpc = ctx.isolate('typert')
  await rpc.plugin(TypertRegistry)
  await rpc.plugin(Connection)
  await rpc.plugin(RemoteAccess)
  rpc.typert.lookups.register('agent', {
    parameter: 'agent', wire: 'agentId', resource: 'session',
    hostTypeSymbol: '@deepseek-ai/dsh-agent#Agent', wireTypeSymbol: '@deepseek-ai/dsh-session/types#SessionId',
    resolve: sessionId => ctx.agents.get(sessionId),
  })
  await rpc.plugin(Gateway)
  const service = ctx.get('jubianVideoSelection')
  if (!service) throw new Error('Missing ordinary video model menu')
  const menu = (method: 'catalogue' | 'select', args: Record<string, unknown>) => rpc.typertGateway.invoke({
    namespace: 'jubianVideoSelection', method, args, peer: rpc.connection.browserPeer,
  })
  await menu('catalogue', {})
  expect(await menu('select', { agentId: agent.id, key: '11:480p', expectedRevision: 0 })).toMatchObject({
    modelId: 'happywan', resolution: '480p',
  })
  const say = async (text: string) => {
    agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
    await agent.whenIdle()
  }
  let calls = 0
  const invoke = (args: Record<string, unknown>) => executeToolFixture(ctx, {
    callId: ToolCallId('selected-model-' + String(++calls)), name: 'jubian_storyboard',
    arguments: args, signal: new AbortController().signal, agent,
  })
  const prepare = async (id: number) => {
    const ready = await invoke({ method: 'prepare_video', storyboard_id: id, project_dir: root })
    expect(ready.isError, JSON.stringify(ready.content)).toBe(false)
    const item = previewResult.parse(ready.value)
    return { preview_path: item.preview_path, idempotency_key: item.idempotencyKey, estimated_cost_cny: '0.50', estimate_basis: 'fixture' }
  }
  const run = async (targets: number[]) => {
    const videoPreviews = await Promise.all(targets.map(prepare))
    const actions = { operation: 'generate', script_id: scriptId, include: targets, exclude: [] }
    const checked = await invoke({ method: 'check_video_scope', video_previews: videoPreviews, actions })
    expect(checked.isError, JSON.stringify(checked.value)).toBe(false)
    const review = checkedResult.parse(checked.value)
    const submit = () => invoke({ method: 'submit_video_batch', video_previews: videoPreviews, actions: review.actions ?? actions })
    return { review, submit, videoPreviews, observed: checked.value }
  }
  const state = () => paidVideoIntent.stateSchema.parse(ctx.sessionProjections.checkpoint(agent.session).jubianPaidVideoIntent?.val)
  return { say, run, state, nativeWrites, ledger: new JubianLedger({ root: ledgerRoot }) }
}

it.each(['accept', 'stop'] as const)('preserves the selected model and the exact paid set in the ordinary Host: %s', async (outcome) => {
  const host = await selectedModelHost()
  await host.say(originalOrder)
  const extra = await host.run([36])
  expect(extra.review.actions).toBeUndefined()
  await extra.submit()
  const order = await host.run([92, 24])
  expect(order.review.actions?.checked_ref, JSON.stringify({ observed: order.observed, scope: host.state() })).toEqual(expect.any(String))
  expect(host.nativeWrites).toEqual([])
  expect(await host.ledger.records()).toEqual([])
  if (outcome === 'stop') await host.say('第8集先停，别提交。')
  await order.submit()
  await order.submit()
  const expected = outcome === 'accept' ? [24, 92] : []
  expect(host.nativeWrites.toSorted((first, second) => first.id - second.id)).toEqual(expected.map(id => ({
    id, modelId: 'happywan', resolution: '480p',
  })))
  const records = await host.ledger.records()
  expect(records).toHaveLength(expected.length)
  for (const id of expected) {
    expect(records.find(record => record.video_storyboard_id === id)).toMatchObject({
      idempotency_key: order.videoPreviews[id === 92 ? 0 : 1]?.idempotency_key,
      outcome: 'accepted', quoted_amount: '0.50', quote_unit: 'CNY',
    })
  }
})
