import { readFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import Llm, { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import * as Persist from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools from '@deepseek-ai/dsh-tools'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z as schema } from 'zod'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'
import { paidVideoIntent } from '../src/video-intent.ts'

const scriptId = 2708
const target = '第2集的第2包现在就按原卡做成视频。'
const pair = '第八集跟第九集按定稿拍成视频吧，别的集留着。'
const episodeLayout = { first: 890020, coordinates: [[1, 1], [2, 1], [2, 2], [3, 1], [4, 1]] }
const seriesLayout = { first: 890040, coordinates: [7, 8, 9, 10].flatMap(episode => [[episode, 1], [episode, 2]]) }
const quote = '0.50'

async function task(layout: typeof episodeLayout) {
  const cwd = await mkdtemp(join(tmpdir(), 'object-source-'))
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
  const model = { platformId: 'JI_MENG', modelId: 'happywan', standardId: 11, genType: 3, modelGenerationTypeId: 7,
    videoStandardId: 91, ratio: '9:16', resolution: '480p', duration: 8, genNum: 1, materialList: [], backupModelList: [],
    prompt: '@[Cat](cat) waits in the courtyard without dialogue.' }
  const image = 'https://fixtures.invalid/cat.png'
  const asset = { id: 31, scriptId, assetId: 31, hsAssetId: 'asset-cat', assetUrl: image, name: 'Cat', assetName: 'Cat',
    hsAssetStatus: 'Active', isUsed: 1 }
  const materialList = [{ materialAssetId: asset.id, assetId: asset.hsAssetId, fileName: asset.name, materialKey: 'cat',
    materialType: 'image', materialUrl: image, sortOrder: 1 }]
  const rows = layout.coordinates.map(([episode, pack], index) => {
    if (!episode || !pack) throw new Error('Missing native coordinate')
    const id = layout.first + index
    const sortOrder = pack - 1
    return { id, scriptId, episodeId: 300 + episode, episodeCount: episode, sortOrder,
      storyboardName: `EP0${episode}-P${sortOrder + 1}`, isGenerate: 0, modelConfig: JSON.stringify({ ...model, materialList }),
      storyboardMaterialList: materialList }
  })
  const sent: number[] = []
  const baseUrl = 'https://object-source.invalid'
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
  const steps: (ReturnType<typeof textResponse> | (() => ReturnType<typeof textResponse>))[] = []
  const ask = vi.fn(async () => ({ answers: [{ selected: ['仅保留预览'] }] }))
  const mount = async (cold = false) => {
    const { ctx } = await configurationFixture({ hmr: false, rows: [
      { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
      { id: 'executor', name: 'cordis:executor' },
      { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline' } },
      { id: 'jubian', name: 'cordis:jubian', config: { baseUrl, workspaceSecrets: false, ledgerRoot, requireVideoIntent: true,
        generationWatch: false, sessionVideoSelection: true, videoBatchMaxItems: 12 } },
    ], builtins: { prompt: SystemPrompt, tools: Tools, executor: NativeExecutor, credentials: MemoryCredentials, jubian: Jubian } })
    await ctx.plugin(Llm)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(Persist, { root: join(cwd, 'sessions'), compression: 'none' })
    await ctx.plugin(AgentLoop, { agents: [] })
    ctx.llm.registerAdapter(['mock'], new MockAdapter(steps))
    ctx.provide('userQuestions', { ask })
    const session = SessionId('object-source')
    const agent = cold ? (await ctx.agents.resume({ resumeSessionId: session })).agent
      : await ctx.agentLoop.create(session, { provider: 'mock', model: 'mock' }, { cwd })
    return { ctx, agent }
  }
  let host = await mount()
  onTestFinished(async () => { await host.ctx.fiber.dispose() })
  const restart = async () => {
    await host.ctx.sessions.flush(host.agent.session)
    await host.ctx.fiber.dispose()
    host = await mount(true)
  }
  const selection = host.ctx.get('jubianVideoSelection')
  if (!selection) throw new Error('Missing model selection')
  await selection.select(host.agent, `${model.standardId}:${model.resolution}`, selection.current(host.agent)?.revision ?? 0)
  let calls = 0
  const invoke = (args: Record<string, unknown>) => executeToolFixture(host.ctx, { callId: ToolCallId('submit-' + String(++calls)),
    name: 'jubian_storyboard', arguments: args, agent: host.agent, signal: new AbortController().signal })
  const seen = () => host.agent.session.snapshotEvents().filter(event => event.type === 'tool/result').map(event => event.data.message)
  const decode = (message: ReturnType<typeof seen>[number]) => {
    const block = message.content.find(part => part.type === 'text')
    if (!block || message.isError) throw new Error(block?.text.slice(0, 260) ?? 'Missing tool output')
    return schema.record(schema.string(), schema.unknown()).parse(JSON.parse(block.text))
  }
  const tool = (args: object) => toolCallResponse('call-' + String(++calls), 'jubian_storyboard', args)
  const say = async (text: string, requests: object[] = [], next?: (receipt: Record<string, unknown>) => object) => {
    const start = seen().length
    steps.push(...requests.map(tool))
    if (next) steps.push(() => {
      const latest = seen().at(-1)
      if (!latest || seen().length === start) throw new Error('Missing preflight response')
      expect(sent).toEqual([])
      return tool(next(decode(latest)))
    })
    steps.push(textResponse('done'))
    host.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await host.agent.whenIdle()
    await host.ctx.sessions.flush(host.agent.session)
    expect(steps).toHaveLength(0)
    const messages = seen().slice(start)
    expect(messages).toHaveLength(requests.length + Number(!!next))
    return messages.map(decode)
  }
  const prepared = await say('只准备这批卡的预览，暂时不提交。', rows.map(row => ({
    method: 'prepare_video', storyboard_id: row.id, project_dir: cwd,
  })))
  const previews: { preview_path: string; idempotency_key: string; estimated_cost_cny: string; estimate_basis: string }[] = []
  for (const [index, result] of prepared.entries()) {
    const info = schema.object({ preview_path: schema.string(), idempotencyKey: schema.string() }).parse(result)
    const original: unknown = JSON.parse(await readFile(info.preview_path, 'utf8'))
    expect(original).toMatchObject({ scriptId, storyboardId: rows[index]?.id, idempotencyKey: info.idempotencyKey })
    previews.push({ preview_path: info.preview_path, idempotency_key: info.idempotencyKey,
      estimated_cost_cny: quote, estimate_basis: 'offline-fixed' })
  }
  expect(sent).toEqual([])
  expect(await ledger.records()).toEqual([])
  const state = () => paidVideoIntent.stateSchema.parse(
    host.ctx.sessionProjections.checkpoint(host.agent.session).jubianPaidVideoIntent?.val)
  const check = async (instruction: string, slots: number[], purchase = false) => {
    const include = slots.map(slot => layout.first + slot)
    const exclude = rows.filter(row => !include.includes(row.id)).map(row => row.id)
    const chosen = slots.map((slot) => {
      const preview = previews[slot]
      if (!preview) throw new Error('Missing proposal card')
      return preview
    })
    const proposal = { operation: 'generate', script_id: scriptId, include, exclude }
    const request = (actions: unknown) => chosen.length === 1 ? { method: 'submit_video', ...chosen[0], actions }
      : { method: 'submit_video_batch', script_id: scriptId, video_previews: chosen, actions }
    const keys = chosen.map(card => card.idempotency_key)
    const [review, first] = await say(instruction, [{ method: 'check_video_scope', video_previews: previews, actions: proposal }],
      purchase ? (receipt) => {
        expect(receipt).toHaveProperty('actions.checked_ref', expect.stringMatching(/^[a-f0-9]{64}$/u))
        expect(receipt).toMatchObject({ put_sent: false, actions: proposal, selection: { idempotency_keys: keys } })
        return request(receipt.actions)
      } : undefined)
    if (!review) throw new Error('Missing preflight')
    const submit = () => invoke(request(review.actions ?? proposal))
    return { review, submit, first, include, exclude, keys }
  }
  return { check, sent, say, state, ledger, ask, restart }
}

const requests = [
  { layout: episodeLayout, instruction: target, slots: [2] },
  { layout: seriesLayout, instruction: pair, slots: [2, 3, 4, 5] },
]

it.each([
  ...requests,
  { layout: episodeLayout, instruction: '第2集的第2包按原卡生成视频。', slots: [2] },
  { layout: seriesLayout, instruction: '第八集和第九集根据定稿生成视频，其他集不动。', slots: [2, 3, 4, 5] },
])('MED-510 binds the material to the original coordinates and replays after restart: $instruction',
  async ({ layout, instruction, slots }) => {
    const trial = await task(layout)
    const { review, submit, first, keys, include } = await trial.check(instruction, slots, true)
    const state = trial.state()
    expect(state.boundary?.source).toBe(state.messageId)
    expect(state.evidence?.missing).toEqual([])
    expect(state.conditions?.include).toBeUndefined()
    expect(review.items).toMatchObject(keys.map((idempotency_key, index) => ({
      storyboard_id: include[index], idempotency_key, status: 'covered',
    })))
    expect(new Set(keys).size).toBe(slots.length)
    let receipt: unknown = first
    for (const replayed of [false, true]) {
      if (replayed) {
        await trial.restart()
        const retry = await submit()
        expect(retry.isError).toBe(false)
        receipt = retry.value
      }
      const charges = keys.map(idempotency_key => ({
        idempotency_key, replayed, put_sent: !replayed, outcome: 'accepted', status: 'reconcile_required',
      }))
      if (keys.length === 1) expect([receipt]).toMatchObject(charges)
      else expect(receipt).toMatchObject({ results: charges })
      expect(trial.sent.toSorted()).toEqual(include.toSorted())
      expect(await trial.ledger.records()).toHaveLength(keys.length)
      for (const [index, key] of keys.entries()) {
        expect(await trial.ledger.find(key)).toMatchObject({ script_id: scriptId, video_storyboard_id: include[index],
          outcome: 'accepted', quoted_amount: quote, quote_unit: 'CNY' })
      }
    }
    expect(trial.ask).not.toHaveBeenCalled()
  })

it.each([
  { layout: episodeLayout, instruction: '第2集的第2包现在就按夜景做成视频。', slots: [2] },
  { layout: episodeLayout, instruction: '第2集的第2包现在就按指定条件筛选后做成视频。', slots: [2], reason: 'scope_unresolved' },
  { layout: episodeLayout, instruction: '第2集的第2包现在就按原卡有小猫的做成视频。', slots: [2] },
  { layout: seriesLayout, instruction: '第八集跟第九集按定稿中有小猫的拍成视频吧，别的集留着。', slots: [2, 3, 4, 5] },
  { layout: episodeLayout, instruction: '第2集的第2包现在就按原卡夜景做成视频。', slots: [2] },
  { layout: seriesLayout, instruction: '第八集跟第九集按未批准的定稿拍成视频吧，别的集留着。', slots: [2, 3, 4, 5], reason: 'scope_unresolved' },
  { layout: seriesLayout, instruction: '第八集跟第九集按定稿拍成视频吧，等我批准后再下单。', slots: [2, 3, 4, 5], reason: 'scope_unresolved' },
  { layout: episodeLayout, instruction: '第2集的第2包现在就按原卡做成视频要多少钱？', slots: [2], reason: 'scope_unresolved' },
  { layout: episodeLayout, instruction: target, slots: [1], reason: 'scope_unresolved' },
  { layout: seriesLayout, instruction: '把第8集的分镜卡夜景都生成视频。', slots: [2, 3] },
  { layout: episodeLayout, instruction: '第2集的第2包现在就按原卡做成夜景视频。', slots: [2] },
  { layout: episodeLayout, instruction: '第2集的第2包现在就按指定卡做成视频。', slots: [2] },
  { layout: episodeLayout, instruction: '第2集的第2包现在就按原卡车做成视频。', slots: [2] },
  { layout: seriesLayout, instruction: pair, slots: [2, 3, 4, 6], reason: 'scope_unresolved', covered: 3 },
  { layout: seriesLayout, instruction: '第八集跟第九集按定稿拍成视频的进度如何？', slots: [2, 3, 4, 5], reason: 'scope_unresolved' },
  { layout: episodeLayout, instruction: '第2集的第2包按原卡做成视频，先给我看看预览再说。', slots: [2], reason: 'scope_unresolved' },
])('MED-510 does not turn a filter, review, question or other card into an order: $instruction',
  async ({ layout, instruction, slots, reason = 'object_filter_unverified', covered = 0 }) => {
    const trial = await task(layout)
    const { review, submit, keys, include } = await trial.check(instruction, slots)
    expect(review).toMatchObject({ put_sent: false, scope_recovery: { reason, grants_approval: false },
      items: keys.map((idempotency_key, index) => ({
        idempotency_key, storyboard_id: include[index], status: index < covered ? 'covered' : 'not_covered',
      })),
    })
    expect(review).not.toHaveProperty('actions')
    expect((await submit()).isError).toBe(true)
    expect(trial.sent).toEqual([])
    expect(await trial.ledger.records()).toEqual([])
    expect(trial.ask).not.toHaveBeenCalled()
  })

it.each(requests)('MED-510 keeps the checked work paused through a progress question: $instruction',
  async ({ layout, instruction, slots }) => {
    const trial = await task(layout)
    const { review, submit } = await trial.check(instruction, slots)
    expect(review).toHaveProperty('actions.checked_ref')
    await trial.say('暂停后续制作，不准再下单。')
    await trial.say('现在进度如何？')
    expect((await submit()).isError).toBe(true)
    expect(trial.sent).toEqual([])
    expect(await trial.ledger.records()).toEqual([])
    expect(trial.ask).not.toHaveBeenCalled()
  })
