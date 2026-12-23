import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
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

async function task(instruction: string) {
  const cwd = await mkdtemp(join(tmpdir(), 'production-pace-'))
  const ledgerRoot = join(cwd, 'ledger')
  const ledger = new JubianLedger({ root: ledgerRoot })
  vi.stubEnv('DSH_HOME', cwd)
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(cwd, { recursive: true, force: true })
  })
  await mkdir(ledgerRoot)
  await writeFile(join(cwd, 'project_config.json'), JSON.stringify({ jubian_script_id: scriptId }))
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
    return { id, scriptId, episodeId: 300 + episode, episodeCount: episode, sortOrder,
      storyboardName: `EP0${episode}-P${sortOrder + 1}`, isGenerate: 0, modelConfig: JSON.stringify(model),
      storyboardMaterialList: [{ materialAssetId: asset.id, assetId: asset.hsAssetId, fileName: asset.name, materialKey: 'cat',
        materialType: 'image', materialUrl: image, sortOrder: 1 }] }
  })
  const sent: number[] = []
  const baseUrl = 'https://production-pace.invalid'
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
  const agent = await ctx.agentLoop.create(SessionId('production-pace'), { provider: 'mock', model: 'mock' }, { cwd })
  const projection = await ctx.sessionProjections.register(paidVideoIntent)
  const say = async (text: string) => {
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await agent.whenIdle()
    return projection.stateOf(agent.session)
  }
  const state = await say(instruction)
  let calls = 0
  const invoke = (args: Record<string, unknown>) => executeToolFixture(ctx, { callId: ToolCallId(`pace-${++calls}`),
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
    expect(result.isError, JSON.stringify(result.content)).toBe(false)
    expect(sent).toEqual([])
    expect(await ledger.records()).toEqual([])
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
  return { sent, state, say, check, ledger, ask }
}

const counted = '把第8集的两包抓紧做成视频。'
const collective = '把第8集的分镜一口气都生成视频。'

it.each([
  { instruction: counted, cards: episodeCards, episode: 8, counts: [{ unit: 'selected', value: 2 }] },
  { instruction: '请将第八集的两包现在抓紧时间做成视频。', cards: episodeCards, episode: 8, counts: [{ unit: 'selected', value: 2 }] },
  { instruction: '将第八集的分镜都抓紧做成视频，成片我本人审核。', cards: episodeCards, episode: 8, counts: [] },
  { instruction: '把EP9的分镜快些都生成视频。', cards: [otherCard], episode: 9, counts: [] },
])('MED-503 checks the named work and buys only its original keys once: $instruction', async ({ instruction, cards, episode, counts }) => {
  const fixture = await task(instruction)
  const { result, keys, submit } = await fixture.check(cards)
  expect(fixture.state.board).toMatchObject({ mode: 'execute', source: fixture.state.messageId,
    objects: { points: [{ unit: 'episode', values: [episode], whole: true, negative: false }], counts } })
  expect(result.value).toHaveProperty('actions.checked_ref', expect.stringMatching(/^[a-f0-9]{64}$/u))
  expect(result.value, JSON.stringify(result.content)).toMatchObject({ put_sent: false,
    actions: { operation: 'generate', script_id: scriptId, include: cards },
    selection: { idempotency_keys: keys },
    items: keys.map((idempotency_key, index) => ({ storyboard_id: cards[index], idempotency_key, status: 'covered' })),
  })
  expect(fixture.state.conditions?.include).toBeUndefined()
  expect(new Set(keys).size).toBe(cards.length)
  for (const replayed of [false, true]) {
    expect(await submit()).toMatchObject({ isError: false, value: {
      results: keys.map(idempotency_key => ({ idempotency_key, put_sent: !replayed, replayed })),
    } })
    expect(fixture.sent.toSorted()).toEqual(cards.toSorted())
    expect(await fixture.ledger.records()).toHaveLength(cards.length)
    for (const [index, key] of keys.entries()) {
      expect(await fixture.ledger.find(key)).toMatchObject({ script_id: scriptId, video_storyboard_id: cards[index],
        quoted_amount: quote, quote_unit: 'CNY', outcome: 'accepted' })
    }
  }
  expect(fixture.ask).not.toHaveBeenCalled()
})

it.each([
  { instruction: '把第8集的分镜夜景都生成视频。' },
  { instruction: '请把第八集的分镜夜景全部生成视频。' },
  { instruction: '把第8集的两包夜景做成视频。' },
  { instruction: '把第8集的两包夜景抓紧做成视频。' },
  { instruction: '把第8集的两包抓紧的手做成视频。' },
  { instruction: '把第8集的分镜一口井都生成视频。' },
  { instruction: '把第8集的分镜一口气客栈都生成视频。' },
  { instruction: '把第8集的分镜抓都紧生成视频。' },
  { instruction: '把第8集的两包抓紧生成夜景视频。' },
  { instruction: '把第8集的分镜抓紧生成视频。' },
  { instruction: '把第8集的第二包抓紧做成视频。', cards: [24] },
  { instruction: '把第8集的两包抓紧做成视频吗？', reason: 'scope_unresolved' },
  { instruction: '把第8集的三包抓紧做成视频。', reason: 'inventory_unverified' },
])('MED-503 does not consume an unbound condition or infer missing authority: $instruction',
  async ({ instruction, cards = episodeCards, reason = 'object_filter_unverified' }) => {
    const fixture = await task(instruction)
    const { result, submit, keys } = await fixture.check(cards)
    const filter = reason === 'object_filter_unverified'
    expect(result.value).toMatchObject({ put_sent: false,
      scope_recovery: { reason, grants_approval: false, paid_provider_decision: 'not_requested' },
      items: cards.map((storyboard_id, index) => ({ storyboard_id, idempotency_key: keys[index], status: 'not_covered',
        ...(filter ? { scope_feedback: { kind: reason, grants_approval: false } } : {}) })),
    })
    if (filter) expect(fixture.state.conditions?.include).toEqual({ source: fixture.state.messageId, clause: 1 })
    else for (const index of cards.keys()) expect(result.value).not.toHaveProperty(`items.${index}.scope_feedback`)
    expect(result.value).not.toHaveProperty('actions')
    expect((await submit()).isError).toBe(true)
    expect(fixture.sent).toEqual([])
    expect(await fixture.ledger.records()).toEqual([])
    expect(fixture.ask).not.toHaveBeenCalled()
  })

it.each([
  { instruction: counted, cards: [24, otherCard], statuses: ['covered', 'not_covered'] },
  { instruction: '把第8集的分镜一口气都生成视频，本集最多0.99元。', cards: [24], statuses: ['unavailable'] },
])('MED-503 rejects a mixed episode or a split that would bypass the episode ceiling: $instruction',
  async ({ instruction, cards, statuses }) => {
    const fixture = await task(instruction)
    const { result, submit } = await fixture.check(cards)
    expect(result.value).toMatchObject({ put_sent: false,
      items: cards.map((storyboard_id, index) => ({ storyboard_id, status: statuses[index] })),
    })
    expect(result.value).not.toHaveProperty('actions')
    expect((await submit()).isError).toBe(true)
    expect(fixture.sent).toEqual([])
    expect(await fixture.ledger.records()).toEqual([])
    expect(fixture.ask).not.toHaveBeenCalled()
  })

it.each([counted, collective])('MED-503 rejects repricing and splitting a checked pair: %s', async (instruction) => {
  const fixture = await task(instruction)
  const { result, shrink, reprice } = await fixture.check(episodeCards)
  expect(result.value).toHaveProperty('actions.checked_ref')
  const changed = await reprice()
  expect(changed.isError).toBe(true)
  expect(JSON.stringify(changed.content)).toContain('报价已变动')
  expect((await shrink()).isError).toBe(true)
  expect(fixture.sent).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  expect(fixture.ask).not.toHaveBeenCalled()
})

it.each(['抓紧。', '加快进度。'])('MED-503 never revives paused work on an isolated prompt: %s', async (prompt) => {
  const fixture = await task(collective)
  const original = await fixture.check(episodeCards)
  expect(original.result.value).toHaveProperty('actions.checked_ref')
  await fixture.say('先暂停制作。')
  await fixture.say(prompt)
  expect((await original.submit()).isError).toBe(true)
  const retry = await fixture.check(episodeCards)
  expect(retry.keys).toEqual(original.keys)
  expect(retry.result.value).not.toHaveProperty('actions')
  expect((await retry.submit()).isError).toBe(true)
  expect(fixture.sent).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  expect(fixture.ask).not.toHaveBeenCalled()
})
