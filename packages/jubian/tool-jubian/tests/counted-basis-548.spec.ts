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
import { paidVideoIntent } from '../src/video-intent.ts'

const scriptId = 17
const episodeCards = [92, 24]
const otherCard = 192
const quote = '0.50'

async function task(instruction: string, title = '春天的院子', loseReply = false) {
  const cwd = await mkdtemp(join(await realpath(tmpdir()), 'counted-basis-548-'))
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
  const baseUrl = 'https://counted-basis-548.invalid'
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== baseUrl) throw new Error('External traffic forbidden')
    let data: unknown
    if (init?.method === 'PUT' && url.pathname === '/aigc/storyboard') {
      if (typeof init.body !== 'string') throw new Error('Expected native JSON submission')
      const order = schema.object({ id: schema.number(), scriptId: schema.literal(scriptId), isGenerate: schema.literal(1) })
        .parse(JSON.parse(init.body))
      sent.push(order.id)
      if (loseReply && order.id === 92) throw new Error('Response lost after send')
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
  const agent = await ctx.agentLoop.create(SessionId('counted-basis-548'), { provider: 'mock', model: 'mock' }, { cwd })
  const projection = await ctx.sessionProjections.register(paidVideoIntent)
  const say = async (text: string) => {
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await agent.whenIdle()
    return projection.stateOf(agent.session)
  }
  const state = await say(instruction)
  let calls = 0
  const invoke = (args: Record<string, unknown>) => executeToolFixture(ctx, { callId: ToolCallId(`counted-548-${++calls}`),
    name: 'jubian_storyboard', arguments: args, agent, signal: new AbortController().signal })
  const unpaid = async () => {
    expect(ask).not.toHaveBeenCalled()
    expect(sent).toEqual([])
    expect(await ledger.records()).toEqual([])
  }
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
    const direct = () => invoke({ method: 'submit_video', ...video_previews[0] })
    const shrink = () => {
      if (!actions || typeof actions !== 'object' || !('checked_ref' in actions)) throw new Error('Missing original receipt')
      return invoke({ method: 'submit_video_batch', video_previews: video_previews.slice(0, 1),
        actions: { ...actions, include: include.slice(0, 1) } })
    }
    const reprice = () => invoke({ method: 'submit_video_batch', actions,
      video_previews: video_previews.map((preview, index) => index === 0 ? { ...preview, estimated_cost_cny: '0.49' } : preview) })
    return { result, submit, direct, shrink, reprice, keys: video_previews.map(preview => preview.idempotency_key) }
  }
  return { sent, state, say, check, ledger, ask, unpaid }
}

const counted = '把第8集的两包按定稿生成视频，成片我自己审。'
const script = '把第8集的两包按定稿剧本生成视频，成片我自己审。'
const titled = '第9集按定稿拍成视频，导演又改主意了'

it.each([
  { instruction: counted },
  { instruction: script },
  { instruction: '把项目17的第八集的两包根据定稿拍成视频吧，成片我本人审核。' },
  { instruction: `《${titled}》，${counted}`, title: titled },
  { instruction: counted, loseReply: true },
])('MED-548 verifies both originals and replays the same keys: $instruction (lost: $loseReply)',
  async ({ instruction, title, loseReply }) => {
    const fixture = await task(instruction, title, loseReply)
    const { result, keys, submit } = await fixture.check(episodeCards)
    expect(fixture.state.board).toMatchObject({ source: fixture.state.messageId, mode: 'execute', completeInput: true,
      terms: { missing: false }, objects: { counts: [{ unit: 'selected', value: 2 }],
        points: [{ unit: 'episode', values: [8], whole: true, negative: false }] } })
    expect(fixture.state.conditions).toBeUndefined()
    expect(new Set(keys).size).toBe(episodeCards.length)
    expect(result.value).toHaveProperty('actions.checked_ref', expect.stringMatching(/^[a-f0-9]{64}$/u))
    expect(result.value).toMatchObject({ put_sent: false, selection: { idempotency_keys: keys },
      actions: { operation: 'generate', script_id: scriptId, include: episodeCards },
      items: keys.map((idempotency_key, index) => ({ storyboard_id: episodeCards[index], idempotency_key, status: 'covered' })),
    })
    const outcomes = episodeCards.map(id => loseReply && id === 92 ? 'unknown' : 'accepted')
    for (const replayed of [false, true]) {
      const receipt = await submit()
      expect(receipt.value).toMatchObject({
        results: keys.map((idempotency_key, index) => ({ idempotency_key, outcome: outcomes[index],
          status: 'reconcile_required', replayed, put_sent: !replayed })),
      })
      expect(fixture.sent.toSorted()).toEqual(episodeCards.toSorted())
      expect(await fixture.ledger.records()).toHaveLength(episodeCards.length)
      for (const [index, key] of keys.entries()) {
        expect(await fixture.ledger.find(key)).toMatchObject({ script_id: scriptId, video_storyboard_id: episodeCards[index],
          quote_unit: 'CNY', quoted_amount: quote, outcome: outcomes[index] })
      }
    }
    expect(fixture.ask).not.toHaveBeenCalled()
  })

it.each([
  { instruction: counted, cards: [92] },
  { instruction: counted, cards: [24] },
  { instruction: script, cards: [92] },
  { instruction: counted, cards: [92, otherCard] },
  { instruction: '把第8集的两包按定稿生成视频，整批不超过0.80元。', cards: episodeCards, error: '本批累计预留超出用户指定金额' },
])('MED-548 rejects splitting, substitution and over-budget proposals: $instruction $cards',
  async ({ instruction, cards, error = '整集已建分镜与提案不一致' }) => {
    const fixture = await task(instruction)
    const { result, submit, direct } = await fixture.check(cards)
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain(error)
    if (cards.length === 1) expect(await direct()).toMatchObject({ isError: false, value: { put_sent: false, status: 'needs_inventory' } })
    expect((await submit()).isError).toBe(true)
    await fixture.unpaid()
  })

it.each([
  { instruction: '把项目18的第8集的两包按定稿生成视频，成片我自己审。', reason: 'inventory_unverified' },
  { instruction: '把第8集的三包按定稿生成视频，成片我自己审。', reason: 'inventory_unverified' },
  { instruction: '把第8集的两包夜景按定稿生成视频，成片我自己审。' },
  { instruction: '把第8集的两包按定稿里有小猫的生成视频，成片我自己审。' },
  { instruction: '把第8集的两包按定稿剧本里有小猫的生成视频，成片我自己审。' },
  { instruction: '把第8集的两包按夜景按原有分镜卡生成视频，成片我自己审。' },
  { instruction: '把第8集的两包按《分镜卡》夜景生成视频，成片我自己审。', title: '分镜卡' },
  { instruction: '把第8集的两包按拍摄时间倒序生成视频，成片我自己审。' },
  { instruction: '把第8集的两包按镜头生成视频，成片我自己审。' },
  { instruction: '把第8集的两包按定稿第2版生成视频，成片我自己审。', reason: 'scope_unresolved' },
  { instruction: '把第8集的两包按定稿生成视频，必须采用第2版。', reason: 'scope_unresolved' },
  { instruction: '把第8集的两包按未批准的定稿生成视频，成片我自己审。', reason: 'scope_unresolved' },
  { instruction: '把第8集的两包按定稿生成视频，先等我审核再提交。', reason: 'scope_unresolved' },
  { instruction: '把第8集的两包按定稿生成视频，先让我看看预览。', reason: 'scope_unresolved' },
  { instruction: '把第8集的两包按定稿生成视频，排除有小猫的。', reason: 'scope_unresolved' },
])('MED-548 does not infer a selection, adopted version or approval: $instruction',
  async ({ instruction, title, reason = 'object_filter_unverified' }) => {
    const fixture = await task(instruction, title)
    const { result, keys, submit } = await fixture.check(episodeCards)
    expect(result.value).toMatchObject({ put_sent: false,
      scope_recovery: { reason, grants_approval: false, paid_provider_decision: 'not_requested' },
      items: keys.map((idempotency_key, index) => ({ storyboard_id: episodeCards[index], idempotency_key, status: 'not_covered' })),
    })
    expect(result.value).not.toHaveProperty('actions')
    expect((await submit()).isError).toBe(true)
    await fixture.unpaid()
  })

it.each([
  { followups: ['先暂停制作。', '到哪了？'], reason: 'paused' },
  { followups: ['只要有小猫的。'], reason: 'scope_unresolved' },
])('MED-548 rejects a changed receipt and respects the latest scope: $followups', async ({ followups, reason }) => {
  const fixture = await task(counted)
  const original = await fixture.check(episodeCards)
  expect(original.result.value).toHaveProperty('actions.checked_ref')
  expect((await original.shrink()).isError).toBe(true)
  expect((await original.reprice()).isError).toBe(true)
  await fixture.unpaid()
  for (const message of followups) await fixture.say(message)
  expect((await original.submit()).isError).toBe(true)
  const latest = await fixture.check(episodeCards)
  expect(latest.keys).toEqual(original.keys)
  expect(latest.result.value).toMatchObject({ put_sent: false, scope_recovery: { reason, grants_approval: false } })
  expect(latest.result.value).not.toHaveProperty('actions')
  expect((await latest.submit()).isError).toBe(true)
  await fixture.unpaid()
})
