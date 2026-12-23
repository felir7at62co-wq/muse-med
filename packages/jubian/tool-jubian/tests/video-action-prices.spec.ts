import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import * as HostConnection from '@deepseek-ai/dsh-client-connection'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import Llm, { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools from '@deepseek-ai/dsh-tools'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'
import { readVideoBatchPreviews } from '../src/native.ts'
import { videoOrderContext } from '../src/video-actions.ts'
import { paidVideoIntent, stageJson } from '../src/video-intent.ts'
import { checkedQuote, quoteEvent } from '../src/video-quote.ts'

type Row = Record<string, unknown>
const origin = 'https://checked-prices.invalid'
const image = origin + '/lead.png'
const episode = { scriptId: 19, episodeId: 51, episodeCount: 8 }
const inquiry = '我要第8集这一集的视频，先报个价。'
const accept = '这个价格可以，照此制作。'
const whole = '老样子，按选好的模型开拍第8集全部分镜。'
const model = { platformId: 'YU_DIAN', modelId: 'happywan', standardId: 11, genType: 3,
  modelGenerationTypeId: 7, videoStandardId: 91, ratio: '9:16', resolution: '480p', genNum: 1,
  materialList: [], backupModelList: [], prompt: '@[Lead](lead) opens the window silently.' }

async function fixture(durations = [8], viaMenu = false) {
  const home = await mkdtemp(join(tmpdir(), 'action-prices-'))
  const ledgerRoot = join(home, 'ledger')
  const ledger = new JubianLedger({ root: ledgerRoot })
  await mkdir(ledgerRoot)
  await writeFile(join(home, 'project_config.json'), JSON.stringify({ jubian_script_id: 19 }))
  await writeFile(join(ledgerRoot, 'authorization.json'), JSON.stringify({
    version: 1, projects: { 19: { limit: '10', unit: 'CNY' } },
  }))
  const cards = durations.map((duration, index) => ({ ...episode, id: 301 + index, isGenerate: 0,
    storyboardName: 'EP08-P' + String(index + 1), sortOrder: index + 1, modelConfig: JSON.stringify({ ...model, duration }),
    storyboardMaterialList: [{ assetId: 'asset-lead', materialAssetId: 81285, fileName: 'Lead', materialKey: 'lead',
      materialType: 'image', materialUrl: image, sortOrder: 1 }] }))
  const pricing: { unit: string; price: number; base?: number } = { unit: '元/分钟', price: 7.2 }
  const writes: number[] = []
  const tasks = new Map<number, { parent: Row; child: Row }>()
  const page = (rows: Row[]) => ({ total: rows.length, rows })
  const intercepted = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    expect(url.origin).toBe(origin)
    const path = url.pathname
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Row : {}
    const id = Number(path.split('/').at(-1))
    let data: unknown
    if (method === 'GET' && path === '/model/charge/getSelectList') {
      data = [{ id: 11, standardId: 11, modelId: model.modelId, platformId: model.platformId,
        genTypes: [{ id: 7, type: 3 }], unit: pricing.unit, unitPrice: pricing.base,
        videoStandards: [{ id: 91, modelId: model.modelId, ratio: model.ratio, resolution: model.resolution, price: pricing.price }] }]
    } else if (method === 'GET' && path === '/aigc/storyboard/list') data = page(cards)
    else if (method === 'GET' && path === '/aigc/storyboard/' + String(id)) data = cards.find(card => card.id === id)
    else if (method === 'GET' && path === '/aigc/storyboard/byStoryboard/' + String(id)) {
      data = page([...tasks.values()].map(item => item.parent).filter(item => item.storyboardId === id))
    } else if (method === 'GET' && path === '/admin/aigc/video/task/list') data = page([...tasks.values()].map(item => item.parent))
    else if (method === 'GET' && path === '/admin/aigc/video/task/' + String(id)) data = tasks.get(id)?.parent
    else if (method === 'POST' && path === '/admin/aigc/video/task/sub/list') {
      const task = tasks.get(Number(body.aigcVideoTaskId))
      if (!task) throw new Error('Unknown original task')
      data = page([task.child])
    } else if (method === 'GET' && path === '/aigc/asset/81285') data = { id: 81285, scriptId: 19, assetUrl: image, name: 'Lead' }
    else if (method === 'GET' && path === '/aigc/material/list') data = page([{ id: 1, scriptId: 19, assetId: 81285,
      hsAssetId: 'asset-lead', assetUrl: image, assetName: 'Lead', hsAssetStatus: 'Active', isUsed: 1 }])
    else if (method === 'PUT' && path === '/aigc/storyboard') {
      const cardId = Number(body.id)
      writes.push(cardId)
      expect(body).toMatchObject({ ...episode, isGenerate: 1 })
      const taskId = cardId + 400
      const owner = { ...episode, storyboardId: cardId, taskStatus: 'running' }
      tasks.set(taskId, { parent: { ...owner, id: taskId, taskType: 1, taskName: body.storyboardName },
        child: { ...owner, id: taskId + 100, aigcVideoTaskId: taskId, modelConfig: body.modelConfig,
          imageMaterials: body.storyboardMaterialList, resultList: [] } })
      data = 1
    } else throw new Error('Unexpected offline operation: ' + method + ' ' + path)
    return Response.json({ code: 200, data })
  })
  onTestFinished(async () => {
    intercepted.mockRestore()
    await rm(home, { recursive: true, force: true })
  })
  const { ctx } = await configurationFixture({ hmr: false, rows: [
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
    { id: 'executor', name: 'cordis:executor' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'fixture' } },
    { id: 'jubian', name: 'cordis:jubian', config: { baseUrl: origin, workspaceSecrets: false, ledgerRoot,
      requireVideoIntent: true, generationWatch: false, sessionVideoSelection: true, videoBatchMaxItems: 3 } },
  ], builtins: { prompt: SystemPrompt, tools: Tools, executor: NativeExecutor, credentials: MemoryCredentials, jubian: Jubian } })
  await ctx.plugin(Llm)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  if (viaMenu) {
    await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 }).await()
    await ctx.plugin(HostConnection).await()
    await ctx.plugin(TypertRegistry).await()
    await ctx.plugin(RemoteAccess).await()
    await ctx.plugin(TypertGateway).await()
  }
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  const ask = vi.fn(() => { throw new Error('Unexpected confirmation') })
  ctx.provide('userQuestions', { ask })
  const responses: ConstructorParameters<typeof MockAdapter>[0] = []
  ctx.llm.registerAdapter(['fixture'], new MockAdapter(responses))
  const agent = await ctx.agentLoop.create(SessionId('prices-owner'), { provider: 'fixture', model: 'fixture' }, { cwd: home })
  const projection = await ctx.sessionProjections.register(paidVideoIntent)
  const menu = ctx.get('jubianVideoSelection')
  if (!menu) throw new Error('No session video menu')
  const expectedRevision = menu.current(agent)?.revision ?? 0
  if (viaMenu) {
    const peer = ctx.get('connection')?.browserPeer
    const gateway = ctx.get('typertGateway')
    if (!peer || !gateway) throw new Error('Missing owner menu')
    const namespace = 'jubianVideoSelection'
    const options = await gateway.invoke({ peer, namespace, method: 'catalogue', args: {} })
    expect(options).toMatchObject([{ key: '11:480p', standardId: 11, resolution: '480p' }])
    await gateway.invoke({ peer, namespace, method: 'select', args: { agentId: agent.id, key: '11:480p', expectedRevision } })
    expect(await menu.verifiedMenuReference(agent.session, agent.session.seq)).toBe(true)
  } else await menu.select(agent, '11:480p', expectedRevision)
  expect(menu.selectionFor(agent.session)).toMatchObject({ modelId: model.modelId, resolution: model.resolution })
  const state = () => projection.stateOf(agent.session)
  const say = async (text: string, reply = '核对本轮原卡。') => {
    responses.push(textResponse(reply))
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await agent.whenIdle()
  }
  let counter = 0
  const invoke = async (args: Row) => {
    const result = await executeToolFixture(ctx, { callId: ToolCallId('board-' + String(++counter)), name: 'jubian_storyboard',
      arguments: args, agent, signal: new AbortController().signal })
    const first = result.content[0]
    if (first?.type !== 'text') throw new Error('Expected a native text response')
    return { error: result.isError, text: first.text, value: result.isError ? undefined : JSON.parse(first.text) as Row }
  }
  const prepare = (card: number) => ({ method: 'prepare_video', storyboard_id: card, project_dir: home })
  const ids = cards.map(card => card.id)
  const order = { operation: 'generate', script_id: 19, include: ids }
  const check = (items: Row[], actions: unknown = order) => invoke({ method: 'check_video_scope', video_previews: items, actions })
  const submit = (items: Row[], actions: unknown) => invoke(items.length === 1
    ? { method: 'submit_video', ...items[0], actions }
    : { method: 'submit_video_batch', video_previews: items, actions })
  const noOrder = async () => {
    expect(writes).toEqual([])
    expect(await ledger.records()).toEqual([])
    expect(ask).not.toHaveBeenCalled()
  }
  return { agent, pricing, ledger, invoke, say, prepare, check, submit, responses, writes, noOrder, state, ids, cards, ask, order }
}

type Host = Awaited<ReturnType<typeof fixture>>

function proposal(value: Row | undefined, amount: string) {
  if (typeof value?.preview_path !== 'string' || typeof value.idempotencyKey !== 'string') throw new Error('No frozen preview')
  return { preview_path: value.preview_path, idempotency_key: value.idempotencyKey,
    estimated_cost_cny: amount, estimate_basis: 'native catalogue and per-card duration' }
}

async function freeze(host: Host, id: number, amount: string) {
  const prepared = await host.invoke(host.prepare(id))
  expect(prepared.error, prepared.text).toBe(false)
  return proposal(prepared.value, amount)
}

async function accepted(host: Host, items: ReturnType<typeof proposal>[], actions: unknown) {
  const receipt = (replayed: boolean) => {
    const results = items.map((item, index) => ({
      ...(items.length > 1 ? { storyboard_id: host.ids[index] } : {}),
      preview_path: item.preview_path, idempotency_key: item.idempotency_key, task_id: String(701 + index),
      status: 'submitted', outcome: 'accepted', put_sent: !replayed, replayed,
    }))
    const [first] = results
    if (!first) throw new Error('A paid receipt needs an original card')
    return items.length === 1 ? first : { status: 'submitted', total: items.length,
      submitted: items.length, reconcile_required: 0, results }
  }
  const result = await host.submit(items, actions)
  expect(result.error, result.text).toBe(false)
  expect(result.value, result.text).toMatchObject(receipt(false))
  const firstWrites = [...host.writes]
  expect(firstWrites.toSorted()).toEqual(host.ids)
  const records = await host.ledger.records()
  expect(records).toHaveLength(items.length)
  for (const [index, item] of items.entries()) {
    expect(await host.ledger.find(item.idempotency_key)).toMatchObject({ outcome: 'accepted', method: 'storyboard_native_submit',
      script_id: 19, video_storyboard_id: host.ids[index], quoted_amount: item.estimated_cost_cny,
      quote_unit: 'CNY', video_preview_path: item.preview_path })
  }
  const replay = await host.submit(items, actions)
  expect(replay.error, replay.text).toBe(false)
  expect(replay.value, replay.text).toMatchObject(receipt(true))
  expect(host.writes).toEqual(firstWrites)
  expect(await host.ledger.records()).toEqual(records)
  expect(host.ask).not.toHaveBeenCalled()
}

it('recovers the next settlement change after an atomic write failed without restoring a stale check', async () => {
  const root = await mkdtemp(join(tmpdir(), 'price-context-'))
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }) })
  const parent = join(root, 'settings')
  const path = join(parent, 'order')
  const context = videoOrderContext(path)
  await writeFile(parent, 'not a directory')
  await expect(context.invalidate()).rejects.toThrow()
  await expect(context.read()).rejects.toThrow('结算配置变更记录无法核实')
  await rm(parent)
  await context.invalidate()
  const current = await context.read()
  expect(current).toMatch(/^[a-f0-9-]{36}$/u)
  expect(await readFile(path, 'utf8')).toBe(current)
  await expect(context.assertCurrent(undefined)).rejects.toThrow('旧付费预检已失效')
  await expect(videoOrderContext(path).assertCurrent(current)).resolves.toBeUndefined()
})

it('does not infer a menu reference from a programmatic selection of the same model', async () => {
  const host = await fixture()
  await host.say(whole)
  expect(host.state().menuSetting).toBeUndefined()
  expect(host.state().evidence?.missing).toContain('settings')
  const items = [await freeze(host, 301, '0.96')]
  const result = await host.check(items)
  expect(result.value?.actions).toBeUndefined()
  await host.noOrder()
})

it('locks the session menu price for the full original episode', async () => {
  const host = await fixture([8], true)
  await host.say(whole)
  const current = host.state()
  expect(current.board, JSON.stringify({ board: current.board, evidence: current.evidence })).toMatchObject({
    completeInput: true, mode: 'execute', terms: { selectedModel: true, modelId: model.modelId, resolution: '480p' } })
  expect(current.board?.terms.menuReferenceSeq).toBeDefined()
  const items = [await freeze(host, 301, '0.96')]
  const result = await host.check(items)
  expect(result.value, result.text).toHaveProperty('actions.checked_ref')
  await host.noOrder()
  await accepted(host, items, result.value?.actions)
})

it.each([
  ['increase', 14.4],
  ['discount', 3.6],
  ['lost price', 0],
] as const)('rejects a menu-priced whole episode at dispatch after a catalogue %s', async (label, price) => {
  const host = await fixture([8], true)
  await host.say(whole)
  const items = [await freeze(host, 301, '0.96')]
  const checked = await host.check(items)
  expect(checked.value, checked.text).toHaveProperty('actions.checked_ref')
  host.pricing.price = price
  const blocked = await host.submit(items, checked.value?.actions)
  expect(blocked.error, label).toBe(true)
  expect(blocked.text).toContain('整集原卡的当前目录估价与本次提案不一致')
  const retry = await host.check(items)
  expect(retry.value?.actions).toBeUndefined()
  expect(retry.text).toContain('整集原卡的当前目录估价与本次提案不一致')
  await host.noOrder()
})

it('does not issue a receipt for an unpriced or partially priced menu order', async () => {
  const host = await fixture([8, 6], true)
  await host.say(whole)
  const first = await freeze(host, 301, '0.96')
  const second = await freeze(host, 302, '0.72')
  const unpriced = [first, { preview_path: second.preview_path, idempotency_key: second.idempotency_key }]
  const result = await host.check(unpriced)
  expect(result.value?.actions, result.text).toBeUndefined()
  expect(result.value, result.text).toMatchObject({ status: 'unavailable', put_sent: false,
    required_fields: ['estimated_cost_cny', 'estimate_basis'], scope_recovery: { reason: 'quote_missing' } })
  const checked = await host.check([first, second])
  expect(checked.value, checked.text).toHaveProperty('actions.checked_ref')
  const attempted = await host.submit(unpriced, checked.value?.actions)
  expect(attempted.error).toBe(true)
  expect(attempted.text).toContain('核对回执缺少原报价')
  await host.noOrder()
})

it('uses the accepted key instead of repricing a previous generation as a new order', async () => {
  const host = await fixture()
  await host.say('第8集生成视频。')
  const items = [await freeze(host, 301, '0.96')]
  const checked = await host.check(items)
  expect(checked.value, checked.text).toHaveProperty('actions.checked_ref')
  await accepted(host, items, checked.value?.actions)
  host.pricing.price = 14.4
  const old = await host.check(items)
  expect(old.value, old.text).toMatchObject({ items: [{ storyboard_id: 301, status: 'covered' }] })
  expect(host.writes).toEqual([301])
  expect(await host.ledger.records()).toMatchObject([{ outcome: 'accepted', quoted_amount: '0.96' }])
})

async function askPrice(host: Host, shown: string, amounts: string[]) {
  for (const id of host.ids) host.responses.push(toolCallResponse('price-' + String(id), 'jubian_storyboard', host.prepare(id)))
  await host.say(inquiry, shown)
  const events = host.agent.session.snapshotEvents()
  const items = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : []).map((message, index) => {
    expect(message.isError).toBe(false)
    const block = message.content[0]
    const amount = amounts[index]
    if (block?.type !== 'text' || !amount) throw new Error('Missing native preparation')
    const value = JSON.parse(block.text) as Row
    expect(value).toMatchObject({ scriptId: 19, storyboardId: host.ids[index],
      video_estimate: { currency: 'CNY', episode: 8, cents: Math.round(Number(amount) * 100) } })
    return proposal(value, amount)
  })
  expect(items).toHaveLength(host.ids.length)
  await host.noOrder()
  return { items, events, quote: host.state().board?.priceLink }
}

it.each([
  { shown: '第8集 1张，7.2 元/分钟 × 8 秒/60，报价 0.96 元。', unit: '元/分钟', price: 7.2, durations: [8], amounts: ['0.96'], total: 96 },
  { shown: 'EP08：1包，0.12元/秒 × 8秒，合计 0.96 元。', unit: '元/秒', price: 0.12, durations: [8], amounts: ['0.96'], total: 96 },
  { shown: '2张，时长14秒，报价1.68元。', unit: '元/分钟', price: 7.2, durations: [8, 6], amounts: ['0.96', '0.72'], total: 168 },
  { shown: 'EP08：视频费用0.48元。', unit: '元/分钟(1系数)', base: 7.2, price: 3.6, durations: [8], amounts: ['0.48'], total: 48 },
])('uses the original same-price inquiry only after the subsequent production request: $shown',
  async ({ shown, unit, price, durations, amounts, total, base }) => {
    const host = await fixture(durations)
    Object.assign(host.pricing, { unit, price, base })
    const { items, quote } = await askPrice(host, shown, amounts)
    expect(quote, JSON.stringify(host.state().board)).toMatchObject({ completed: true, total, pending: [] })
    expect(quote?.cards.map(item => item.idempotencyKey)).toEqual(items.map(item => item.idempotency_key))
    await host.say(accept)
    const result = await host.check(items)
    expect(result.value, result.text).toHaveProperty('actions.checked_ref')
    await accepted(host, items, result.value?.actions)
  })

it.each([
  '第9集，预计0.96元。', '2张，报价0.96元。', '7.2元/分钟×8秒，合计0.96元。', '视频时长9秒，报价0.96元。',
  '7.2元/分钟×8秒/30，合计0.96元。', '7.2元/分钟×7秒/60，合计0.96元。',
  '7.2元/秒×8秒，合计0.96元。', '折后0.96元。', '预计.96元。', '0.9 6元。', '~~0.96元~~', '原价0.96元，现价0.48元。',
])('does not treat an inconsistent or ambiguous display as the native invoice: %s', async (shown) => {
  const host = await fixture()
  const { items, quote } = await askPrice(host, shown, ['0.96'])
  expect(quote).toBeNull()
  await host.say(accept)
  const result = await host.check(items)
  expect(result.value, result.text).toMatchObject({ status: 'unavailable', reason: 'quote_unverified', put_sent: false })
  expect(result.value?.actions).toBeUndefined()
  await host.noOrder()
})

it.each([undefined, '这个价格可以。', '只核对报价，不要提交。', '暂停制作。'])(
  'keeps a priced preview read-only without a production request: %s', async (next) => {
    const host = await fixture()
    const { items, quote } = await askPrice(host, '视频费用0.96元。', ['0.96'])
    expect(quote).toMatchObject({ total: 96, completed: true })
    if (next) await host.say(next)
    const checked = await host.check(items)
    expect(checked.value?.actions, checked.text).toBeUndefined()
    expect((await host.submit(items, host.order)).error).toBe(true)
    await host.noOrder()
  })

it.each([
  ['new discount', 3.6],
  ['higher price', 14.4],
  ['same rounded cents, different rate', 7.19],
  ['unknown price', 0],
] as const)('compares the live price with the shown receipt again at dispatch: %s', async (label, next) => {
  const host = await fixture()
  const { items, quote } = await askPrice(host, '第8集，报价0.96元。', ['0.96'])
  expect(quote?.cards[0]?.video_estimate).toMatchObject({ price: 7.2, cents: 96 })
  await host.say(accept)
  const checked = await host.check(items)
  expect(checked.value, checked.text).toHaveProperty('actions.checked_ref')
  host.pricing.price = next
  const blocked = await host.submit(items, checked.value?.actions)
  expect(blocked.error, label).toBe(true)
  expect(blocked.text).toContain('无法核实原报价')
  await host.noOrder()
})

it('does not let a checked price survive cancellation or erase the operator ceiling', async () => {
  const host = await fixture()
  const { items } = await askPrice(host, '第8集，报价0.96元。', ['0.96'])
  await host.say(accept)
  const limited = await host.check(items, { ...host.order, max_cents: 95 })
  expect(limited.error).toBe(true)
  expect(limited.text).toContain('报价合计超出提案上限')
  const checked = await host.check(items, { ...host.order, max_cents: 96 })
  expect(checked.value, checked.text).toMatchObject({ actions: { max_cents: 96, include: [301] } })
  await host.say('取消制作，不要再提交。')
  expect((await host.submit(items, checked.value?.actions)).error).toBe(true)
  expect((await host.check(items)).value?.actions).toBeUndefined()
  await host.noOrder()
})

it('discards an unsafe batch sum even though the individual card prices are exact', async () => {
  const host = await fixture([8, 8])
  host.pricing.unit = '元/条'
  host.pricing.price = 50_000_000_000_000
  const { quote } = await askPrice(host, '共计100000000000000元。', ['50000000000000', '50000000000000'])
  expect(quote).toBeNull()
  await host.noOrder()
})

it('does not infer an episode label from a matching price on an unnumbered source', async () => {
  const host = await fixture()
  const [card] = host.cards
  if (!card) throw new Error('Missing storyboard')
  card.storyboardName = '庭院开场'
  host.responses.push(toolCallResponse('unnumbered', 'jubian_storyboard', host.prepare(card.id)))
  await host.say(inquiry, 'EP08：报价0.96元。')
  const result = host.agent.session.snapshotEvents().find(event => event.type === 'tool/result')
  const part = result?.data.message.content[0]
  if (part?.type !== 'text') throw new Error('Missing preparation')
  expect(JSON.parse(part.text)).toMatchObject({ storyboardId: card.id, video_estimate: { cents: 96, episode: null } })
  expect(host.state().board?.priceLink).toBeNull()
  await host.noOrder()
})

it.each(['no catalogue rate', 'no amount shown'] as const)('does not invent a quote when there is %s', async (mode) => {
  const host = await fixture()
  if (mode === 'no catalogue rate') host.pricing.price = 0
  host.responses.push(toolCallResponse('no-amount', 'jubian_storyboard', host.prepare(301)))
  await host.say(inquiry, mode === 'no amount shown' ? '只准备了预览。' : '视频0.96元。')
  const result = host.agent.session.snapshotEvents().find(event => event.type === 'tool/result')
  const part = result?.data.message.content[0]
  if (part?.type !== 'text') throw new Error('Missing preparation')
  const row = JSON.parse(part.text) as Row
  expect(row).toMatchObject({ storyboardId: 301, video_estimate: mode === 'no catalogue rate' ? null : { cents: 96 } })
  expect(host.state().board?.priceLink).toBeNull()
  await host.say(accept)
  const checked = await host.check([proposal(row, '0.96')])
  expect(checked.value, checked.text).toMatchObject({ reason: 'quote_unverified', put_sent: false })
  await host.noOrder()
})

it('rejects moving a cent between cards even when the proposed batch sum is unchanged', async () => {
  const host = await fixture([8, 6])
  const { items, quote } = await askPrice(host, '2包，预估1.68元。', ['0.96', '0.72'])
  expect(quote?.total).toBe(168)
  await host.say(accept)
  const shifted = items.map((item, index) => ({ ...item, estimated_cost_cny: index ? '0.73' : '0.95' }))
  const invalid = await host.check(shifted)
  expect(invalid.value, invalid.text).toMatchObject({ status: 'unavailable', reason: 'quote_unverified', put_sent: false })
  const correct = await host.check(items)
  expect(correct.value, correct.text).toHaveProperty('actions.checked_ref')
  expect((await host.submit(shifted, correct.value?.actions)).error).toBe(true)
  await host.noOrder()
})

it.each(['repeat', 'changed price', 'failed preparation', 'early amount'] as const)(
  'binds only consistent successful preparation results from the same round: %s', async (mode) => {
    const host = await fixture()
    host.responses.push(
      toolCallResponse('inventory', 'jubian_storyboard', { method: 'list', script_id: 19 }),
      toolCallResponse('first', 'jubian_storyboard', host.prepare(301), mode === 'early amount' ? '报价：0.96元' : undefined),
      () => {
        if (mode === 'changed price') host.pricing.price = 14.4
        return toolCallResponse('again', 'jubian_storyboard', host.prepare(mode === 'failed preparation' ? 999 : 301))
      },
    )
    await host.say(inquiry, '预计0.96元。')
    const events = host.agent.session.snapshotEvents()
    const results = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
    expect(results.map(message => message.isError)).toEqual([false, false, mode === 'failed preparation'])
    const quote = host.state().board?.priceLink
    if (mode === 'repeat') {
      expect(quote).toMatchObject({ total: 96, completed: true, cards: [{ storyboardId: 301 }] })
      expect(quote?.cards).toHaveLength(1)
    } else expect(quote).toBeNull()
    await host.noOrder()
  })

it('rejects a changed saved total against the actual original items on recovery', async () => {
  const host = await fixture([8, 6])
  const { items, quote } = await askPrice(host, '2包，预估1.68元。', ['0.96', '0.72'])
  expect(quote?.total).toBe(168)
  if (!quote?.total) throw new Error('Missing verified quote')
  const current = host.state()
  const saved = JSON.stringify({ ...current, board: { ...current.board, priceLink: { ...quote, total: quote.total + 1 } } })
  const restored = paidVideoIntent.stateSchema.parse(JSON.parse(saved))
  const receipt = restored.board?.priceLink
  if (!receipt) throw new Error('Missing recovered quote')
  const frozen = await readVideoBatchPreviews(items, 2)
  expect(receipt.cards.map(item => item.idempotencyKey)).toEqual(frozen.map(item => item.idempotency_key))
  expect(() => checkedQuote(receipt, host.ids, frozen)).toThrow('无法核实原报价')
  await host.noOrder()
})

it('does not pair an unrelated result or later call with a partially restored quote', async () => {
  const host = await fixture([8, 6])
  const { events, quote } = await askPrice(host, '2包，预估1.68元。', ['0.96', '0.72'])
  const [first, second] = events.filter(event => event.type === 'tool/call')
  const [one, two] = events.filter(event => event.type === 'tool/result')
  const shown = events.findLast(event => event.type === 'assistant/message')
  const end = events.findLast(event => event.type === 'turn/end')
  if (!first || !second || !one || !two || !shown || !end) throw new Error('Incomplete quote history')
  const pending = quoteEvent(undefined, first, stageJson)
  expect(pending?.pending).toHaveLength(1)
  expect(quoteEvent(pending, first, stageJson)).toBeNull()
  expect(quoteEvent(pending, two, stageJson)).toBe(pending)
  expect(quoteEvent(pending, shown, stageJson)).toBeNull()
  const partial = quoteEvent(pending, one, stageJson)
  expect(partial?.cards).toMatchObject([{ storyboardId: 301 }])
  const group = quoteEvent(quoteEvent(partial, second, stageJson), two, stageJson)
  const displayed = quoteEvent(group, shown, stageJson)
  expect(displayed?.total).toBe(168)
  expect(quoteEvent(displayed, second, stageJson)).toBeNull()
  expect(quoteEvent(displayed, shown, stageJson)).toBeNull()
  expect(quoteEvent(displayed, end, stageJson)).toEqual(quote)
  host.responses.push(toolCallResponse('later', 'jubian_storyboard', host.prepare(301)))
  await host.say('仅核对状态。', '仍在核对。')
  const history = host.agent.session.snapshotEvents()
  const later = history.findLast(event => event.type === 'tool/call')
  const note = history.findLast(event => event.type === 'assistant/message')
  if (!later || !note || later.data.turn === first.data.turn) throw new Error('No later round')
  expect(quoteEvent(partial, later, stageJson)).toBeNull()
  expect(quoteEvent(displayed, note, stageJson)).toBeNull()
  expect(quoteEvent(quote, note, stageJson)).toBe(quote)
  await host.noOrder()
})
