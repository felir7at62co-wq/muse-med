import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import Llm, { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools from '@deepseek-ai/dsh-tools'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z as schema } from 'zod'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'
import { retainVideoConditions } from '../src/video-conditions.ts'
import { paidVideoIntent, productionInstruction } from '../src/video-intent.ts'

const scriptId = 17
const episodeCards = [92, 24]
const otherCard = 192
const quote = '0.50'

async function task(instruction: string, title = '春天的院子') {
  const cwd = await mkdtemp(join(await realpath(tmpdir()), 'source-contract-538-'))
  const ledgerRoot = join(cwd, 'ledger')
  const ledger = new JubianLedger({ root: ledgerRoot })
  vi.stubEnv('DSH_HOME', cwd)
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(cwd, { recursive: true, force: true })
  })
  await mkdir(ledgerRoot)
  await writeFile(join(cwd, 'project_config.json'), JSON.stringify({ jubian_script_id: scriptId, project_bible: { title } }))
  await writeFile(join(ledgerRoot, 'authorization.json'), JSON.stringify({ version: 1,
    projects: { [scriptId]: { limit: '10', unit: 'CNY', estimates: { storyboard_native_submit: '1' } } } }))
  const model = { platformId: 'YU_DIAN', modelId: 'happywan', standardId: 11, genType: 3, modelGenerationTypeId: 7,
    videoStandardId: 91, ratio: '9:16', resolution: '480p', duration: 8, genNum: 1, materialList: [], backupModelList: [],
    prompt: '@[Cat](cat) waits in the courtyard without dialogue.' }
  const image = 'https://fixtures.invalid/cat.png'
  const asset = { id: 31, scriptId, assetId: 31, hsAssetId: 'asset-cat', assetUrl: image, name: 'Cat', assetName: 'Cat',
    hsAssetStatus: 'Active', isUsed: 1 }
  const rows = [...episodeCards, otherCard].map((id, index) => {
    const episode = id === otherCard ? 9 : 8
    const sortOrder = id === otherCard ? 0 : index
    return { id, scriptId, scriptName: title, episodeId: 300 + episode, episodeCount: episode, sortOrder,
      storyboardName: `EP0${episode}-P${sortOrder + 1}`, isGenerate: 0, modelConfig: JSON.stringify(model),
      storyboardMaterialList: [{ materialAssetId: asset.id, assetId: asset.hsAssetId, fileName: asset.name, materialKey: 'cat',
        materialType: 'image', materialUrl: image, sortOrder: 1 }] }
  })
  const sent: number[] = []
  const baseUrl = 'https://source-contract-538.invalid'
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== baseUrl) throw new Error('External traffic forbidden')
    let data: unknown
    if (init?.method === 'PUT' && url.pathname === '/aigc/storyboard') {
      if (typeof init.body !== 'string') throw new Error('Expected native JSON submission')
      const order = schema.object({ id: schema.number(), scriptId: schema.literal(scriptId), isGenerate: schema.literal(1) })
        .parse(JSON.parse(init.body))
      sent.push(order.id)
      data = 1
    } else if (url.pathname === '/aigc/storyboard/list') data = { rows, total: rows.length, hasMore: false }
    else if (url.pathname.startsWith('/aigc/storyboard/')) data = rows.find(row => url.pathname === `/aigc/storyboard/${row.id}`)
    else if (url.pathname === '/model/charge/getSelectList') data = [{ ...model, id: 11, genTypes: [{ id: 7, type: 3 }],
      videoStandards: [{ id: 91, ratio: model.ratio, resolution: model.resolution, genNum: 1 }] }]
    else if (url.pathname === '/aigc/script/17') data = { id: scriptId, scriptName: title }
    else if (url.pathname === '/aigc/asset/31') data = asset
    else if (url.pathname === '/aigc/material/list') data = { total: 1, rows: [asset] }
    else if (url.pathname === '/admin/aigc/video/task/list') data = { rows: [], total: 0 }
    else throw new Error('Unexpected fixture request: ' + url.pathname)
    return Response.json({ code: 200, data })
  })
  onTestFinished(() => { transport.mockRestore() })
  const { ctx } = await configurationFixture({ hmr: false, rows: [
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' }, { id: 'executor', name: 'cordis:executor' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline' } },
    { id: 'jubian', name: 'cordis:jubian', config: { baseUrl, workspaceSecrets: false, ledgerRoot,
      requireVideoIntent: true, generationWatch: false, videoBatchMaxItems: 4 } },
  ], builtins: { prompt: SystemPrompt, tools: Tools, executor: NativeExecutor, credentials: MemoryCredentials, jubian: Jubian } })
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(Llm)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  ctx.llm.registerAdapter(['mock'], new MockAdapter(Array.from({ length: 4 }, () => textResponse('OK'))))
  const ask = vi.fn(async () => ({ answers: [{ selected: ['仅保留预览'] }] }))
  ctx.provide('userQuestions', { ask })
  const agent = await ctx.agentLoop.create(SessionId('source-contract-538'), { provider: 'mock', model: 'mock' }, { cwd })
  const projection = await ctx.sessionProjections.register(paidVideoIntent)
  const say = async (text: string) => {
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await agent.whenIdle()
    return projection.stateOf(agent.session)
  }
  const state = await say(instruction)
  let calls = 0
  const invoke = (args: Record<string, unknown>) => executeToolFixture(ctx, { callId: ToolCallId(`source-538-${++calls}`),
    name: 'jubian_storyboard', arguments: args, agent, signal: new AbortController().signal })
  const check = async (include: number[]) => {
    const video_previews: { preview_path: string; idempotency_key: string; estimated_cost_cny: string; estimate_basis: string }[] = []
    for (const id of include) {
      const result = await invoke({ method: 'prepare_video', storyboard_id: id, project_dir: cwd })
      expect(result.isError).toBe(false)
      const value = schema.object({ preview_path: schema.string(), idempotencyKey: schema.string() }).parse(result.value)
      video_previews.push({ preview_path: value.preview_path, idempotency_key: value.idempotencyKey,
        estimated_cost_cny: quote, estimate_basis: 'fixture' })
    }
    const proposal = { operation: 'generate', script_id: scriptId, include, exclude: [] }
    const result = await invoke({ method: 'check_video_scope', video_previews, actions: proposal })
    await unpaid()
    const value: unknown = result.value
    const actions = value && typeof value === 'object' && 'actions' in value ? value.actions : undefined
    const submit = () => invoke({ method: 'submit_video_batch', video_previews, actions: actions ?? proposal })
    const shrink = () => {
      if (!actions || typeof actions !== 'object' || !('checked_ref' in actions)) throw new Error('Missing original receipt')
      return invoke({ method: 'submit_video_batch', video_previews: video_previews.slice(0, 1),
        actions: { ...actions, include: include.slice(0, 1) } })
    }
    const reprice = () => invoke({ method: 'submit_video_batch', actions,
      video_previews: video_previews.map((preview, index) => index === 0 ? { ...preview, estimated_cost_cny: '0.49' } : preview) })
    return { result, submit, shrink, reprice, keys: video_previews.map(preview => preview.idempotency_key) }
  }
  const unpaid = async () => {
    expect(ask).not.toHaveBeenCalled()
    expect(sent).toEqual([])
    expect(await ledger.records()).toEqual([])
  }
  return { sent, state, say, check, ledger, ask, unpaid }
}

const originalCards = '把第8集的两包按原有卡生成视频，成片我自己审。'
const namedProject = '把项目17的第8集的两包按原卡生成视频，成片我自己审。'
const titleWithOrder = '第9集按定稿拍成视频，导演又改主意了'
const titled = `《${titleWithOrder}》，${originalCards}`

it.each([
  { instruction: originalCards, terms: { missing: false } },
  { instruction: namedProject, terms: { missing: false, project: scriptId } },
  { instruction: titled, title: titleWithOrder, terms: { missing: false, title: titleWithOrder.normalize('NFKC') } },
])('MED-538 buys the two verified originals on their own keys once: $instruction', async ({ instruction, title, terms }) => {
  const fixture = await task(instruction, title)
  const { result, keys, submit } = await fixture.check(episodeCards)
  expect(fixture.state.board).toMatchObject({ source: fixture.state.messageId, mode: 'execute', completeInput: true, terms,
    objects: { points: [{ unit: 'episode', values: [8], whole: true, negative: false }], counts: [{ unit: 'selected', value: 2 }] } })
  expect(fixture.state.conditions).toBeUndefined()
  expect(new Set(keys).size).toBe(episodeCards.length)
  expect(result.value).toHaveProperty('actions.checked_ref', expect.stringMatching(/^[a-f0-9]{64}$/u))
  expect(result.value).toMatchObject({ put_sent: false,
    actions: { operation: 'generate', script_id: scriptId, include: episodeCards }, selection: { idempotency_keys: keys },
    items: keys.map((idempotency_key, index) => ({ storyboard_id: episodeCards[index], idempotency_key, status: 'covered' })),
  })
  for (const replayed of [false, true]) {
    expect(await submit()).toMatchObject({ isError: false, value: {
      results: keys.map(idempotency_key => ({ idempotency_key, outcome: 'accepted', replayed, put_sent: !replayed })),
    } })
    expect(fixture.sent.toSorted()).toEqual(episodeCards.toSorted())
    expect(await fixture.ledger.records()).toHaveLength(episodeCards.length)
    for (const [index, key] of keys.entries()) {
      expect(await fixture.ledger.find(key)).toMatchObject({ script_id: scriptId, video_storyboard_id: episodeCards[index],
        quote_unit: 'CNY', quoted_amount: quote, outcome: 'accepted' })
    }
  }
  expect(fixture.ask).not.toHaveBeenCalled()
})

it.each([
  ['把项目18的第8集的两包按原卡生成视频，成片我自己审。', 'inventory_unverified'],
  ['把第8集的三包按原有卡生成视频，成片我自己审。', 'inventory_unverified'],
  ['把第8集的两包按原有卡夜景生成视频，成片我自己审。', 'object_filter_unverified'],
  ['把项目17的第8集的两包夜景按原卡生成视频，成片我自己审。', 'object_filter_unverified'],
  ['把第8集的两包按定稿里有小猫的生成视频，成片我自己审。', 'object_filter_unverified'],
  ['把项目17的第8集的两包按原卡生成视频，先等我审过再提交。', 'scope_unresolved'],
  ['把第8集的两包按原有卡生成视频，先让我看看预览。', 'scope_unresolved'],
  ['把项目17的第8集的两包按原卡生成视频，排除有小猫的。', 'scope_unresolved'],
])('MED-538 preserves the actual restriction: %s', async (instruction, reason) => {
  const fixture = await task(instruction)
  const { result, submit, keys } = await fixture.check(episodeCards)
  expect(result.value).toMatchObject({ put_sent: false,
    scope_recovery: { reason, grants_approval: false, paid_provider_decision: 'not_requested' },
    items: keys.map((idempotency_key, index) => ({ storyboard_id: episodeCards[index], idempotency_key, status: 'not_covered' })),
  })
  expect(result.value).not.toHaveProperty('actions')
  expect((await submit()).isError).toBe(true)
  await fixture.unpaid()
})

it.each([
  { instruction: originalCards, cards: [92], error: '整集已建分镜与提案不一致' },
  { instruction: namedProject, cards: [24], error: '整集已建分镜与提案不一致' },
  { instruction: titled, title: titleWithOrder, cards: [92, otherCard], error: '整集已建分镜与提案不一致' },
  { instruction: '把第8集的两包按原有卡生成视频，成片我自己审，整批不超过0.8元。', cards: episodeCards, error: '本批累计预留超出用户指定金额' },
])('MED-538 enforces the live board and ceiling for $cards: $instruction', async ({ instruction, title, cards, error }) => {
  const fixture = await task(instruction, title)
  const { result, submit } = await fixture.check(cards)
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result.content)).toContain(error)
  expect((await submit()).isError).toBe(true)
  await fixture.unpaid()
})

it.each(['换一批，改做第9集。', '先暂停制作。'])('MED-538 rejects modified receipts and retires the original after %s', async (change) => {
  const fixture = await task(namedProject)
  const { result, submit, shrink, reprice } = await fixture.check(episodeCards)
  expect(result.value).toHaveProperty('actions.checked_ref')
  expect((await shrink()).isError).toBe(true)
  expect((await reprice()).isError).toBe(true)
  await fixture.unpaid()
  await fixture.say(change)
  expect((await submit()).isError).toBe(true)
  await fixture.unpaid()
})

it('MED-538 does not transfer a counted source to a different clause', async () => {
  const fixture = await task(namedProject)
  const { state } = fixture
  const source = state.board?.source
  if (!source) throw new Error('Expected a bound episode')
  expect(retainVideoConditions(productionInstruction(namedProject), source, state)).toBeUndefined()
  for (const changed of ['把项目18的第8集的两包按原卡生成视频', '把项目17的第9集的两包按原卡生成视频',
    '把项目17的第8集的两包按原卡夜景生成视频']) {
    expect(retainVideoConditions(productionInstruction(changed), source, state))
      .toEqual({ include: { source, clause: 1 } })
  }
  await fixture.unpaid()
})
