import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { JubianClient, JubianLedger, type JubianLedgerRecord } from '@deepseek-ai/dsh-jubian'
import { readSubtaskPage, readTaskPage } from '@deepseek-ai/dsh-jubian-api'
import Llm, { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools from '@deepseek-ai/dsh-tools'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'
import { readVideoBatchPreviews } from '../src/native.ts'
import { recordUpscaleProject, upscaleCheck, upscaleIntent } from '../src/upscale-intent.ts'
import { actionPointer, contextPath, paidVideoIntent } from '../src/video-intent.ts'

const origin = 'https://original-receipts.invalid'
const videoUrl = origin + '/original.mp4'
const image = origin + '/lead.png'
const title = '北湾旧事'
const project = { jubian_script_id: 19 }
const scene = { scriptId: 19, episodeId: 44, episodeCount: 3 }
const model = { platformId: 'YU_DIAN', modelId: 'happywan', standardId: 11, genType: 3, modelGenerationTypeId: 7,
  videoStandardId: 91, duration: 8, ratio: '9:16', resolution: '480p', genNum: 1, materialList: [], backupModelList: [],
  prompt: '@[Lead](lead) waits quietly in the courtyard without dialogue.' }
const catalogue = [
  { id: 11, standardId: 11, modelId: model.modelId, platformId: model.platformId, genTypes: [{ id: 7, type: 3 }],
    videoStandards: [{ id: 91, ratio: model.ratio, resolution: model.resolution, genNum: 1 }] },
  { id: 27, modelId: 'AI MediaKit', platformId: 'AI_MEDIA_KIT', unit: '元/分钟(1系数)', unitPrice: 0.375, genTypes: [],
    videoStandards: [{ id: 165, modelId: 'AI MediaKit', resolution: '1080p', height: 4, width: 0, frames: 31 }] },
]
const task = { ...scene, id: 701, storyboardId: 401, taskType: 1, taskStatus: 'succeeded', taskName: 'EP03-P1' }
const nextTask = { ...task, id: 702, storyboardId: 402, episodeId: 45, episodeCount: 4, taskName: 'EP04-P1' }
const child = { ...scene, id: 801, storyboardId: 401, aigcVideoTaskId: 701, taskStatus: 'succeeded', duration: 8,
  firstResultId: 901, parentResultId: 901, resultList: [{ firstResultId: 901, taskType: 1, resultStatus: 'succeeded', tosVideoUrl: videoUrl }] }
const named = '剧变项目19，按剧本制作《北湾旧事》第3到6集的视频，用 HappyWan 480p，已提交的不要重复下单。'
const production = '第3到6集按剧本做成视频，全部转高清。'
const original = '把第3集的原片转高清。'
const exact = '把第3集原任务701的原结果901转高清。'
const pack = '只转第3集第一包的视频到高清。'
const sources = { method: 'sources', script_id: 19, storyboard_id: 401 }
const upscale = { method: 'upscale', script_id: 19, task_id: 701, upscale_provider: 'jubian',
  resolution: '1080p', idempotency_key: 'original-hd' }
type Row = Record<string, unknown>

async function fixture() {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'hd-receipts-'))
  const ledgerRoot = join(home, 'ledger')
  const ledger = new JubianLedger({ root: ledgerRoot })
  const config = join(home, 'project_config.json')
  await mkdir(ledgerRoot)
  await writeFile(config, JSON.stringify(project))
  await writeFile(join(ledgerRoot, 'authorization.json'), JSON.stringify({ version: 1, projects: {
    19: { limit: '20', unit: 'CNY', estimates: { storyboard_native_submit: '1' } },
  }, episode_video_limits: { 19: { 44: 1000, 45: 1000 } } }))
  const board = { ...scene, id: 401, storyboardName: 'EP03-P1', sortOrder: 1, isGenerate: 0,
    modelConfig: JSON.stringify(model), storyboardMaterialList: [{ assetId: 'asset-lead', materialAssetId: 81285,
      fileName: 'Lead', materialKey: 'lead', materialType: 'image', materialUrl: image, sortOrder: 1 }] }
  const remote = {
    delayed: false, paired: false, raceOrder: false, nextChildren: [] as Row[],
    sourceReadOffset: 0,
    card: { ...board } as Row, script: { id: 19, scriptName: title, name: title } as Row,
    parent: { ...task } as Row, children: [{ ...child }] as Row[], tasks: [{ ...task }] as Row[],
    history: [{ ...task }] as Row[], orders: [] as Row[], calls: [] as string[], writes: [] as string[],
  }
  const nextCard = { ...board, id: 402, episodeId: 45, episodeCount: 4, storyboardName: 'EP04-P1' }
  const page = (rows: Row[]) => ({ total: rows.length, rows })
  const transport: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    expect(url.origin).toBe(origin)
    const method = init?.method ?? 'GET'
    const path = url.pathname
    remote.calls.push(method + ' ' + path)
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Row : {}
    let data: unknown
    if (method === 'GET' && path === '/aigc/script/19') data = remote.script
    else if (method === 'GET' && path === '/aigc/storyboard/401') data = remote.card
    else if (method === 'GET' && path === '/aigc/storyboard/402' && remote.paired) data = nextCard
    else if (method === 'GET' && path === '/aigc/storyboard/list') data = page(remote.paired ? [remote.card, nextCard] : [remote.card])
    else if (method === 'GET' && path === '/aigc/storyboard/byStoryboard/401') data = page(remote.history)
    else if (method === 'GET' && path === '/aigc/storyboard/byStoryboard/402' && remote.paired) {
      data = page(remote.tasks.filter(item => item.storyboardId === 402))
    }
    else if (method === 'GET' && path === '/admin/aigc/video/task/701') data = remote.parent
    else if (method === 'GET' && path === '/admin/aigc/video/task/702') {
      data = (remote.paired ? remote.tasks : remote.history).find(item => item.id === 702)
    }
    else if (method === 'GET' && path === '/admin/aigc/video/task/list') {
      if (remote.raceOrder && url.searchParams.get('taskType') === '20' && await ledger.find(upscale.idempotency_key)) {
        remote.orders = [{ ...task, id: 1008, taskType: 20, taskStatus: 'running', parentResultId: 901 }]
      }
      data = page(url.searchParams.get('taskType') === '20' ? remote.orders : remote.tasks)
    } else if (method === 'POST' && path === '/admin/aigc/video/task/sub/list') {
      expect([701, 702]).toContain(Number(body.aigcVideoTaskId))
      data = page(Number(body.aigcVideoTaskId) === 701 ? remote.children : remote.nextChildren)
    } else if (method === 'GET' && path === '/model/charge/getSelectList') data = catalogue
    else if (method === 'GET' && path === '/aigc/asset/81285') data = { id: 81285, scriptId: 19, assetUrl: image, name: 'Lead' }
    else if (method === 'GET' && path === '/aigc/material/list') data = page([{ id: 1, scriptId: 19, assetId: 81285,
      hsAssetId: 'asset-lead', assetUrl: image, assetName: 'Lead', hsAssetStatus: 'Active', isUsed: 1 }])
    else if (method === 'PUT' && path === '/aigc/storyboard') {
      remote.writes.push('generation')
      const next = remote.paired && body.id === 402
      const target = next ? nextTask : task
      expect(body).toMatchObject({ id: target.storyboardId, episodeId: target.episodeId, scriptId: 19, isGenerate: 1 })
      const ready = { ...child, imageMaterials: body.storyboardMaterialList, modelConfig: body.modelConfig }
      remote.tasks.push(next ? nextTask : remote.parent)
      if (next) {
        remote.nextChildren = [{ ...ready, id: 802, storyboardId: 402, episodeId: 45, episodeCount: 4, aigcVideoTaskId: 702,
          firstResultId: 902, parentResultId: 902, resultList: [{ ...child.resultList[0], firstResultId: 902, tosVideoUrl: origin + '/second.mp4' }] }]
      } else {
        remote.history = [remote.parent]
        remote.children = [remote.delayed ? { ...ready, taskStatus: 'running', resultList: [] } : ready]
      }
      data = 1
    } else if (method === 'POST' && path === '/aigc/storyboard/hdConversion') {
      remote.writes.push('upscale')
      expect(body).toMatchObject({ scriptId: 19, episodeId: 44, firstResultId: 901, parentResultId: 901,
        videoUrl, taskType: 20, duration: 8, standardId: 27, videoStandardId: 165 })
      expect(await ledger.find(upscale.idempotency_key)).toMatchObject({ method: 'video_upscale', script_id: 19,
        quoted_amount: '1.50', quote_unit: 'CNY', quote_standard_id: 27, outcome: null })
      data = 1007
    } else throw new Error('Unexpected request: ' + method + ' ' + path)
    return Response.json({ code: 200, data })
  }
  const intercepted = vi.spyOn(globalThis, 'fetch').mockImplementation(transport)
  onTestFinished(async () => {
    intercepted.mockRestore()
    await rm(home, { force: true, recursive: true })
  })
  const { ctx } = await configurationFixture({ hmr: false, rows: [
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
    { id: 'executor', name: 'cordis:executor' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'fixture' } },
    { id: 'jubian', name: 'cordis:jubian',
      config: { baseUrl: origin, ledgerRoot, workspaceSecrets: false, requireVideoIntent: true, generationWatch: false,
        sessionVideoSelection: true } },
  ], builtins: { prompt: SystemPrompt, tools: Tools, executor: NativeExecutor, credentials: MemoryCredentials, jubian: Jubian } })
  await ctx.plugin(Llm); await ctx.plugin(SessionStore); await ctx.plugin(SessionProjections)
  await ctx.plugin(AgentRegistry); await ctx.plugin(AgentLoop, { agents: [] })
  const ask = vi.fn(() => { throw new Error('No interactive fallback') })
  ctx.provide('userQuestions', { ask })
  const responses: ConstructorParameters<typeof MockAdapter>[0] = []
  ctx.llm.registerAdapter(['fixture'], new MockAdapter(responses))
  const agent = await ctx.agentLoop.create(SessionId('hd-owner'), { provider: 'fixture', model: 'fixture' }, { cwd: home })
  const selection = await ctx.sessionProjections.register(upscaleIntent)
  const video = await ctx.sessionProjections.register(paidVideoIntent)
  const menu = ctx.get('jubianVideoSelection')
  if (!menu) throw new Error('Missing video catalogue')
  await menu.select(agent, '11:480p', menu.current(agent)?.revision ?? 0)
  expect(menu.selectionFor(agent.session)).toMatchObject({ modelId: model.modelId, resolution: model.resolution })
  const client = new JubianClient({ credential: async () => 'fixture', fetch: transport, baseUrl: origin })
  const say = async (text: string) => {
    responses.push(textResponse('核对本轮任务。'))
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await agent.whenIdle()
  }
  let calls = 0
  const convert = () => executeToolFixture(ctx, { callId: ToolCallId('convert-' + String(++calls)), name: 'jubian_video',
    arguments: upscale, agent, signal: new AbortController().signal })
  const prepare = () => executeToolFixture(ctx, { callId: ToolCallId('revised'), name: 'jubian_storyboard',
    arguments: { method: 'prepare_video', storyboard_id: 401, project_dir: home }, agent, signal: new AbortController().signal })
  const state = () => selection.stateOf(agent.session)
  const check = (directory: () => string | undefined = () => home) =>
    upscaleCheck(selection, agent, task.id, ledger, video, directory, new AbortController().signal)
  const record = () => {
    const source = state().choice?.source
    if (!source) throw new Error('Missing selection')
    return contextPath(ledger.root, agent.session.id, source)
  }
  return { home, config, agent, video, client, state, ledger, ask, responses, remote, say, convert, prepare, check, record }
}

type Host = Awaited<ReturnType<typeof fixture>>

function source(parent: Row = task, row: Row = child) {
  const parsed = readTaskPage(parent)
  const [slot] = readSubtaskPage({ total: 1, rows: [row] }).rows
  if (!parsed.script_id || !parsed.episode_id || !parsed.episode_count || !slot?.first_result_id
    || !slot.parent_result_id || !slot.video_url || !slot.duration_seconds) throw new Error('Incomplete fixture media')
  return {
    task: parsed, slot, original: parsed.task_type === 1 && parsed.status === 'succeeded'
      && slot.status === 'succeeded' && slot.parent_task_id === parsed.task_id,
    media: { scriptId: parsed.script_id, episodeId: parsed.episode_id, episodeCount: parsed.episode_count,
      firstResultId: slot.first_result_id, parentResultId: slot.parent_result_id,
      duration: slot.duration_seconds, videoUrl: slot.video_url },
  }
}

async function noPurchase(host: Host) {
  expect(host.remote.writes).toEqual([])
  expect(await host.ledger.records()).toEqual([])
  expect(host.ask).not.toHaveBeenCalled()
}

async function noAdditionalPurchase(host: Host, generation: JubianLedgerRecord[]) {
  expect(host.remote.writes).toEqual(generation.map(() => 'generation'))
  expect(await host.ledger.records()).toEqual(generation)
  expect(await host.ledger.find(upscale.idempotency_key)).toBeUndefined()
  expect(host.ask).not.toHaveBeenCalled()
}

function refused(detail: string, code = 'CONTRACT_CHANGED') {
  const message: unknown = expect.stringContaining(detail)
  return { code, detail: message }
}
const changed = refused('高清原片版本或归属无法核实')
const unbound = refused('缺少同一项目的原始高清选片记录', 'INVALID_ARGUMENT')

it.each([
  ['different parent', { parent: { ...task, id: 702 } }],
  ['new processing type', { parent: { ...task, taskType: 20 } }],
  ['parent no longer ready', { parent: { ...task, taskStatus: 'running' } }],
  ['reassigned project', { parent: { ...task, scriptId: 20 } }],
  ['reassigned episode', { parent: { ...task, episodeId: 45 } }],
  ['relabelled episode', { parent: { ...task, episodeCount: 4 } }],
  ['renamed parent', { parent: { ...task, taskName: 'EP03-P2' } }],
  ['parent assigned another card', { parent: { ...task, storyboardId: 402 } }],
  ['missing result', { children: [] }],
  ['duplicate results', { children: [child, { ...child, id: 802 }] }],
  ['different child', { children: [{ ...child, id: 803 }] }],
  ['child reassigned to different task', { children: [{ ...child, aigcVideoTaskId: 702 }] }],
  ['child reassigned to different card', { children: [{ ...child, storyboardId: 402 }] }],
  ['different original result', { children: [{ ...child, firstResultId: 903 }] }],
  ['different parent result', { children: [{ ...child, parentResultId: 903 }] }],
  ['changed duration', { children: [{ ...child, duration: 9 }] }],
  ['replaced video', { children: [{ ...child, resultList: [{ ...child.resultList[0], tosVideoUrl: origin + '/new.mp4' }] }] }],
  ['foreign project', { children: [{ ...child, scriptId: 20 }] }],
  ['foreign episode', { children: [{ ...child, episodeId: 45 }] }],
  ['inconsistent episode number', { children: [{ ...child, episodeCount: 4 }] }],
  ['conflicting result identity', { children: [{ ...child, resultList: [{ ...child.resultList[0], firstResultId: 902 }] }] }],
  ['foreign card', { card: { ...scene, scriptId: 20, id: 401, storyboardName: 'EP03-P1' } }],
  ['wrong episode label', { card: { ...scene, id: 401, storyboardName: 'EP04-P1' } }],
  ['wrong pack label', { card: { ...scene, id: 401, storyboardName: 'EP03-P2' } }],
] as const)('rechecks a quoted pack at dispatch: %s', async (label, replacement) => {
  const host = await fixture()
  await host.say(pack)
  expect(host.state().choice?.slots).toEqual([{ episodes: [3], packs: [1] }])
  const { verify } = host.check()
  const selected = source()
  await verify(host.client, host.client, selected, 'quote')
  Object.assign(host.remote, replacement)
  await expect(verify(host.client, host.client, selected, 'dispatch'), label).rejects.toMatchObject(changed)
  await noPurchase(host)
})

it.each([
  [exact, true, false],
  [pack, false, false],
  [pack, true, true],
  [original, false, true],
] as const)('does not infer a missing source card for %s (parent card: %s)', async (request, hasParent, allowed) => {
  const host = await fixture()
  await host.say(request)
  const row = { ...child, storyboardId: null }
  host.remote.children = [row]
  if (!hasParent) host.remote.parent.storyboardId = null
  const check = host.check()
  expect(check.result).toBe(request === exact ? 901 : undefined)
  const verification = check.verify(host.client, host.client, source(host.remote.parent, row), 'quote')
  if (allowed) await expect(verification).resolves.toBeUndefined()
  else await expect(verification).rejects.toMatchObject(changed)
  expect(host.remote.calls.includes('GET /aigc/storyboard/401')).toBe(hasParent && request === pack)
  await noPurchase(host)
})

it('requires the selected result even when the same task is available with a new URL', async () => {
  const host = await fixture()
  await host.say(exact)
  const check = host.check()
  expect(check.result).toBe(901)
  await check.verify(host.client, host.client, source(), 'quote')
  host.remote.children = [{ ...child, resultList: [{ ...child.resultList[0], tosVideoUrl: origin + '/new.mp4' }] }]
  await expect(check.verify(host.client, host.client, source(), 'dispatch')).rejects.toMatchObject(changed)
  await noPurchase(host)
})

it.each([
  ['project', '剧变项目20，' + original, task, refused('未核实当前高清选片', 'INVALID_ARGUMENT')],
  ['episode', original, { ...task, taskName: 'EP04-P1' }, refused('高清原片未能关联项目')],
  ['derivative', original, { ...task, taskType: 20 }, refused('高清原片未能关联项目')],
] as const)('rejects an inconsistent %s before any remote verification', async (label, request, parent, failure) => {
  const host = await fixture()
  await host.say(request)
  expect(host.state().choice?.project).toBe(label === 'project' ? 20 : undefined)
  const before = [...host.remote.calls]
  await expect(host.check().verify(host.client, host.client, source(parent), 'quote')).rejects.toMatchObject(failure)
  expect(host.remote.calls).toEqual(before)
  await noPurchase(host)
})

it('keeps the first recorded project and never fills a missing binding from the current directory', async () => {
  const host = await fixture()
  await writeFile(host.config, JSON.stringify({ jubian_script_id: 0 }))
  await host.say(original)
  const first = host.record()
  await expect(readFile(first + '.upscale')).rejects.toMatchObject({ code: 'ENOENT' })
  await writeFile(host.config, JSON.stringify(project))
  await expect(host.check().verify(host.client, host.client, source(), 'quote')).rejects.toMatchObject(unbound)
  await host.say(exact)
  const state = host.state()
  const path = host.record() + '.upscale'
  expect(await readFile(path, 'utf8')).toBe('"19"')
  await writeFile(host.config, JSON.stringify({ jubian_script_id: 20 }))
  if (!state.choice) throw new Error('Missing explicit selection')
  recordUpscaleProject(host.ledger.root, host.agent.session.id, state, state.choice.source, host.video.stateOf(host.agent.session))
  expect(await readFile(path, 'utf8')).toBe('"19"')
  await host.say(original)
  expect(host.record() + '.upscale').toBe(path)
  expect(host.check().result).toBe(901)
  await noPurchase(host)
})

it('does not retarget a recorded selection after replacing the workspace project', async () => {
  const host = await fixture()
  await writeFile(host.config, JSON.stringify({ jubian_script_id: 20 }))
  await host.say(original)
  expect(await readFile(host.record() + '.upscale', 'utf8')).toBe('"20"')
  await writeFile(host.config, JSON.stringify(project))
  await expect(host.check().verify(host.client, host.client, source(), 'quote')).rejects.toMatchObject(unbound)
  await noPurchase(host)
})

it('does not switch account or lose its directory after a successful quote', async () => {
  const host = await fixture()
  await host.say(original)
  let directory: string | undefined = host.home
  const { verify } = host.check(() => directory)
  await verify(host.client, host.client, source(), 'quote')
  const offline: typeof fetch = async () => { throw new Error('No request during reservation') }
  const prior = new JubianClient({ credential: async () => 'fixture', fetch: offline })
  const switched = new JubianClient({ credential: async () => 'other-fixture', fetch: offline })
  await expect(verify(prior, switched, source(), 'reserve')).rejects.toMatchObject(refused('账号已切换'))
  directory = undefined
  await expect(verify(host.client, host.client, source(), 'dispatch'))
    .rejects.toMatchObject(refused('高清委托或项目已有变化', 'INVALID_ARGUMENT'))
  await noPurchase(host)
})

it.each([901, 902, 903])('checks both result identities against order %i appearing after reservation', async (parentResultId) => {
  const host = await fixture()
  await host.say(original)
  const row = { ...child, parentResultId: 902 }
  host.remote.children = [row]
  const selected = source(task, row)
  const { verify } = host.check()
  await verify(host.client, host.client, selected, 'quote')
  await verify(host.client, host.client, selected, 'reserve')
  host.remote.orders = [{ ...task, id: 1007, taskType: 20, parentResultId }]
  const dispatch = verify(host.client, host.client, selected, 'dispatch')
  if (parentResultId === 903) await expect(dispatch).resolves.toBeUndefined()
  else await expect(dispatch).rejects.toMatchObject(refused('原片已有高清单'))
  expect(host.remote.calls.at(-1)).toBe('GET /admin/aigc/video/task/list')
  await noPurchase(host)
})

it.each(['intact', 'lost scope', 'lost project', 'paused'] as const)('uses an earlier production binding only with its exact scope: %s', async (mode) => {
  const host = await fixture()
  if (mode === 'intact') await generate(host, 'returned', production)
  else await host.say(production)
  const generation = await host.ledger.records()
  expect(generation).toHaveLength(mode === 'intact' ? 1 : 0)
  const path = host.record()
  expect(host.state().choice).toMatchObject({ output: true })
  expect(await readFile(path, 'utf8')).toBe('"19"')
  await rm(path + '.upscale')
  const { verify } = host.check()
  if (mode === 'lost scope') await rm(path + '.pack')
  if (mode === 'lost project') await rm(path)
  if (mode === 'paused') await host.say('暂停制作，先别转高清。')
  const result = verify(host.client, host.client, source(), 'quote')
  if (mode === 'intact') await expect(result).resolves.toBeUndefined()
  else await expect(result).rejects.toMatchObject(unbound)
  if (mode === 'intact') await noAdditionalPurchase(host, generation)
  else await noPurchase(host)
})

it('requires the explicit original project when a standalone legacy selection lacks a file', async () => {
  const host = await fixture()
  await host.say('剧变项目19，' + original)
  expect(host.state().choice?.project).toBe(19)
  await rm(host.record() + '.upscale')
  await expect(host.check().verify(host.client, host.client, source(), 'quote')).resolves.toBeUndefined()
  await noPurchase(host)
})

it.each(['running', 'failed', 'missing', 'unchanged'] as const)('revalidates card history after native source readback: %s', async (mode) => {
  const host = await fixture()
  await generate(host, 'returned', '第3至4集请你按照剧本制作视频，做好以后都要转高清。')
  const generation = await host.ledger.records()
  expect(generation).toHaveLength(1)
  expect(host.state()).toMatchObject({ choice: { readback: true }, seen: [{ card: 401, task: 701 }] })
  const { verify } = host.check()
  await verify(host.client, host.client, source(), 'quote')
  if (mode === 'missing') host.remote.history = []
  if (mode === 'running' || mode === 'failed') host.remote.history.push({ ...task, id: 702, taskStatus: mode })
  const dispatch = verify(host.client, host.client, source(), 'dispatch')
  if (mode === 'failed' || mode === 'unchanged') await expect(dispatch).resolves.toBeUndefined()
  else await expect(dispatch).rejects.toMatchObject(refused('无法对应原先回读的任务及结果'))
  expect(host.remote.calls.slice(host.remote.sourceReadOffset).filter(call => call.endsWith('/byStoryboard/401'))).toHaveLength(2)
  await noAdditionalPurchase(host, generation)
})

it.each(['running', 'missing', 'failed', 'unchanged'] as const)('dispatches this batch only with complete matching card history: %s', async (mode) => {
  const host = await fixture()
  await generate(host, 'returned', '第3至4集请你按照剧本制作视频，做好以后都要转高清。')
  const generation = await host.ledger.records()
  if (mode === 'missing') host.remote.history = []
  if (mode === 'running' || mode === 'failed') host.remote.history.push({ ...task, id: 702, taskStatus: mode })
  const blocked = mode === 'missing' || mode === 'running'
  const response = await host.convert()
  expect(response.isError, JSON.stringify(response.content)).toBe(blocked)
  if (blocked) expect(JSON.stringify(response.content)).toContain('无法对应原先回读的任务及结果')
  else expect(response.value).toMatchObject({ replayed: false, outcome: 'accepted', accepted_task_id: '1007' })
  const originalHd = await host.ledger.find(upscale.idempotency_key)
  expect(originalHd).toMatchObject(blocked ? { outcome: 'unknown', http_status: null, response_sha256: null }
    : { outcome: 'accepted', upscale_source_task_id: 701 })
  const replay = await host.convert()
  expect(replay.value).toMatchObject({ replayed: true, outcome: blocked ? 'unknown' : 'accepted' })
  expect(await host.ledger.records()).toEqual([...generation, originalHd])
  expect(host.remote.writes).toEqual(blocked ? ['generation'] : ['generation', 'upscale'])
  expect(host.remote.calls.slice(host.remote.sourceReadOffset).filter(call => call.endsWith('/byStoryboard/401'))).toHaveLength(2)
  expect(host.ask).not.toHaveBeenCalled()
})

it('honors an explicitly selected historical result even with another source on the same card', async () => {
  const host = await fixture()
  const other = { ...task, id: 702 }
  host.remote.history.push(other)
  host.remote.tasks.push(other)
  host.remote.nextChildren = [{ ...child, id: 802, aigcVideoTaskId: 702, firstResultId: 902, parentResultId: 902,
    resultList: [{ ...child.resultList[0], firstResultId: 902, tosVideoUrl: origin + '/other.mp4' }] }]
  await host.say(exact)
  expect(host.state().choice?.slots).toMatchObject([{ task: 701, result: 901 }])
  expect(host.state().choice?.readback).toBeUndefined()
  const response = await host.convert()
  expect(response.isError, JSON.stringify(response.content)).toBe(false)
  expect(response.value).toMatchObject({ accepted_task_id: '1007', outcome: 'accepted' })
  expect(host.remote.calls.filter(call => call.endsWith('/byStoryboard/401'))).toEqual([])
  expect(host.remote.writes).toEqual(['upscale'])
  expect(await host.ledger.find(upscale.idempotency_key)).toMatchObject({ outcome: 'accepted', upscale_source_task_id: 701 })
})

it.each(['missing storyboard identity', 'missing original media URL', 'unreadable original card'] as const)(
  'holds the HD write until this batch’s original evidence is restored: %s', async (fault) => {
    const host = await fixture()
    const preview = await generate(host, 'returned', production)
    const generation = await host.ledger.records()
    expect(generation).toMatchObject([{ method: 'storyboard_native_submit', idempotency_key: preview.idempotency_key,
      outcome: 'accepted', video_storyboard_id: 401 }])
    const { remote } = host
    const { card, children } = remote
    const callsBefore = remote.calls.length
    if (fault === 'missing storyboard identity') {
      remote.children = children.map(row => ({ ...row, storyboardId: null }))
    } else if (fault === 'missing original media URL') {
      remote.children = children.map(row => ({ ...row, videoMaterials: [{ videoUrl }],
        resultList: [{ firstResultId: 901, taskType: 1, resultStatus: 'succeeded' }] }))
    } else remote.card = {}

    const refusal = await host.convert()
    expect(refusal.isError).toBe(true)
    expect(JSON.stringify(refusal.content)).toContain('无法核实本批生成原单及回片')
    expect(remote.calls.slice(callsBefore).filter(call => call === 'GET /aigc/storyboard/401'))
      .toHaveLength(fault === 'unreadable original card' ? 1 : 0)
    await noAdditionalPurchase(host, generation)

    remote.card = card
    remote.children = children
    const accepted = await host.convert()
    expect(accepted.isError, JSON.stringify(accepted.content)).toBe(false)
    expect(accepted.value).toMatchObject({ replayed: false, outcome: 'accepted', accepted_task_id: '1007' })
    const hd = await host.ledger.find(upscale.idempotency_key)
    expect(hd).toMatchObject({ outcome: 'accepted', upscale_source_task_id: 701, quoted_amount: '1.50' })
    expect((await host.convert()).value).toMatchObject({ replayed: true, outcome: 'accepted' })
    expect(remote.writes).toEqual(['generation', 'upscale'])
    expect(await host.ledger.records()).toEqual([...generation, hd])
    expect(host.ask).not.toHaveBeenCalled()
  })

async function generate(host: Host, mode: 'returned' | 'delayed' | 'unread' | 'pair' = 'returned', instruction?: string) {
  const { remote, responses, agent, ledger } = host
  remote.delayed = mode === 'delayed'
  remote.paired = mode === 'pair'
  remote.tasks = []
  remote.history = []
  remote.children = []
  if (instruction === undefined) await host.say(named)
  let preview: { preview_path: string; idempotency_key: string; estimated_cost_cny: string; estimate_basis: string } | undefined
  const results = () => agent.session.snapshotEvents().flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
  const last = () => {
    const item = results().at(-1)?.content[0]
    if (item?.type !== 'text') throw new Error('Missing original tool output')
    return JSON.parse(item.text) as Row
  }
  const cards = remote.paired ? [402, 401] : [401]
  for (const card of cards) {
    const suffix = String(card)
    responses.push(
      toolCallResponse('prepare-' + suffix, 'jubian_storyboard',
        { method: 'prepare_video', storyboard_id: card, project_dir: host.home }),
      () => {
        const response = last()
        preview = { preview_path: String(response.preview_path), idempotency_key: String(response.idempotencyKey),
          estimated_cost_cny: '1.00', estimate_basis: 'fixture' }
        return toolCallResponse('check-' + suffix, 'jubian_storyboard', { method: 'check_video_scope', ...preview,
          actions: { operation: instruction === undefined ? 'fill_missing' : 'generate', script_id: 19, include: [card] } })
      },
      () => toolCallResponse('dispatch-' + suffix, 'jubian_storyboard',
        { method: 'submit_video', storyboard_id: card, ...preview, actions: last().actions }),
    )
    if (mode !== 'unread') responses.push(() => {
      if (remote.delayed) remote.children = remote.children.map(item => ({ ...item, ...child }))
      remote.sourceReadOffset = remote.calls.length
      return toolCallResponse('read-' + suffix, 'jubian_video', { ...sources, storyboard_id: card })
    })
  }
  await host.say(instruction ?? production)
  const events = results()
  expect(events.map(result => result.isError === true), JSON.stringify(events.filter(row => row.isError).map(row => row.content)))
    .toEqual(cards.flatMap(() => mode === 'unread' ? [false, false, false] : [false, false, false, false]))
  if (!preview) throw new Error('Missing native preview')
  const outputs = events.slice(-4).map(event => event.content[0]?.type === 'text' ? JSON.parse(event.content[0].text) as Row : undefined)
  expect(outputs[1], JSON.stringify(outputs[1])).toHaveProperty('actions.checked_ref')
  expect(outputs[2], JSON.stringify(outputs[2])).toMatchObject({ status: 'submitted', outcome: 'accepted', put_sent: true,
    idempotency_key: preview.idempotency_key, replayed: false, result_urls: remote.delayed ? [] : [videoUrl] })
  expect(remote.writes).toEqual(cards.map(() => 'generation'))
  expect(await ledger.find(preview.idempotency_key)).toMatchObject({ outcome: 'accepted', video_storyboard_id: 401, video_episode_id: 44 })
  const submitted = host.state().choice?.submitted
  expect(host.state().choice?.output).toBe(true)
  expect(submitted?.at(-1)).toMatchObject({ task: 701, card: 401, key: preview.idempotency_key, returned: !remote.delayed })
  expect(submitted).toHaveLength(cards.length)
  if (mode === 'unread') expect(host.state().seen).toBeUndefined()
  else {
    expect(outputs[3]).toMatchObject({ sources: { status: 'available', complete: true, sources: [{ first_result_id: 901 }] } })
    expect(host.state().seen?.at(-1)).toMatchObject({ card: 401, task: 701 })
  }
  return preview
}

it.each(['returned', 'delayed'] as const)('converts the named production receipt and reuses the accepted key: %s', async (mode) => {
  const host = await fixture()
  await generate(host, mode)
  const result = await host.convert()
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(host.remote.writes).toEqual(['generation', 'upscale'])
  const first = result.content[0]
  if (first?.type !== 'text') throw new Error('Missing acceptance')
  expect(JSON.parse(first.text)).toMatchObject({ accepted_task_id: '1007', outcome: 'accepted',
    replayed: false, budget: { status: 'authorized' } })
  const accepted = await host.ledger.find(upscale.idempotency_key)
  expect(accepted).toMatchObject({ outcome: 'accepted', idempotency_key: upscale.idempotency_key, method: 'video_upscale' })
  const replay = await host.convert()
  expect(replay.isError).toBe(false)
  const response = replay.content[0]
  if (response?.type !== 'text') throw new Error('Missing replay')
  expect(JSON.parse(response.text)).toMatchObject({ replayed: true, outcome: 'accepted' })
  expect(await host.ledger.find(upscale.idempotency_key)).toEqual(accepted)
  expect(host.remote.writes).toEqual(['generation', 'upscale'])
  expect(await host.ledger.records()).toHaveLength(2)
  expect(host.ask).not.toHaveBeenCalled()
})

const missingReceipt = '无法核实本批补缺原片'

it('binds the second original by task, card, readback and key rather than list position', async () => {
  const host = await fixture()
  const preview = await generate(host, 'pair')
  const first = host.state().choice?.submitted?.[0]
  expect(first).toMatchObject({ task: 702, card: 402, returned: true })
  if (!first) throw new Error('Missing earlier submission')
  expect(first.key).not.toBe(preview.idempotency_key)
  expect(await host.ledger.find(first.key)).toMatchObject({ outcome: 'accepted', video_storyboard_id: 402, video_episode_id: 45 })
  expect(host.state().seen).toMatchObject([{ card: 402, task: 702 }, { card: 401, task: 701 }])
  const result = await host.convert()
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(host.remote.writes).toEqual(['generation', 'generation', 'upscale'])
  expect(await host.ledger.records()).toHaveLength(3)
  expect(await host.ledger.find(upscale.idempotency_key)).toMatchObject({ outcome: 'accepted', upscale_source_task_id: 701 })
})

it('holds an already reserved key when another order appears at the last provider read', async () => {
  const host = await fixture()
  await host.say(original)
  host.remote.raceOrder = true
  const result = await host.convert()
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result.content)).toContain('原片已有高清单')
  expect(host.remote.writes).toEqual([])
  expect(await host.ledger.records()).toMatchObject([{ idempotency_key: upscale.idempotency_key,
    outcome: 'unknown', quoted_amount: '1.50', http_status: null, response_sha256: null }])
  const held = await host.ledger.unresolved(19)
  expect(held).toHaveLength(1)
  host.remote.raceOrder = false
  host.remote.orders = []
  const replay = await host.convert()
  const output = replay.content[0]
  if (output?.type !== 'text') throw new Error('Missing reconciliation response')
  expect(JSON.parse(output.text)).toMatchObject({ accepted_task_id: null, replayed: true, outcome: 'unknown' })
  expect(await host.ledger.records()).toEqual(held)
  expect(host.remote.writes).toEqual([])
})

async function noConversion(host: Host) {
  const before = await host.ledger.records()
  const writes = [...host.remote.writes]
  const result = await host.convert()
  expect(result.isError, JSON.stringify(result.content)).toBe(true)
  expect(JSON.stringify(result.content)).toContain(missingReceipt)
  expect(host.remote.writes).toEqual(writes)
  expect(await host.ledger.records()).toEqual(before)
  expect(await host.ledger.find(upscale.idempotency_key)).toBeUndefined()
  expect(host.ask).not.toHaveBeenCalled()
}

it.each([named, '剧变项目19，按剧本制作《北湾旧事》第3到6集的视频，已提交的不要重复下单。'])(
  'does not adopt a task from outside the named order: %s', async (initial) => {
    const host = await fixture()
    await host.say(initial)
    await host.say(production)
    expect(host.state().choice).toMatchObject({ output: true })
    expect(host.state().choice?.submitted).toBeUndefined()
    expect(host.video.stateOf(host.agent.session).board?.terms).toMatchObject({ title, missing: true })
    await noConversion(host)
    await noPurchase(host)
  })

it.each(['project claim', 'active action', 'pack scope', 'lost settlement', 'lost ledger', 'lost preview', 'damaged preview',
  'blank local title', 'different provider project', 'missing provider title', 'different provider title',
  'different episode id', 'different card', 'task removed', 'new pack', 'edited prompt', 'new preview',
  'changed readback', 'changed receipt'] as const)(
  'does not replace evidence on the original generation key: %s', async (failure) => {
    const host = await fixture()
    const preview = await generate(host, failure === 'changed receipt' ? 'unread' : 'returned')
    const { remote } = host
    switch (failure) {
      case 'project claim': await rm(host.record() + '.named-project'); break
      case 'active action': await rm(actionPointer(host.ledger.root, host.agent.session.id)); break
      case 'pack scope': await rm(host.record() + '.pack'); break
      case 'lost settlement':
      case 'lost ledger': {
        const locations = [host.ledger.root]
        if (failure === 'lost ledger') locations.push(join(host.ledger.root, 'video-reservations'))
        for (const directory of locations) {
          const journals = (await readdir(directory)).filter(name => name.endsWith('.ndjson'))
          expect(journals.length).toBeGreaterThan(0)
          for (const journal of journals) await rm(join(directory, journal))
        }
        const record = await host.ledger.find(preview.idempotency_key)
        if (failure === 'lost ledger') expect(record).toBeUndefined()
        else expect(record).toMatchObject({ outcome: null, retained_video_reservation: true, video_storyboard_id: 401 })
        break
      }
      case 'lost preview': await rm(preview.preview_path); break
      case 'damaged preview':
        await writeFile(preview.preview_path, '{')
        await expect(readVideoBatchPreviews([preview], 1)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
        break
      case 'blank local title': await writeFile(host.config, JSON.stringify({ ...project, project_bible: { title: ' ' } })); break
      case 'different provider project': remote.script.id = 20; break
      case 'missing provider title': remote.script = { id: 19 }; break
      case 'different provider title': remote.script = { id: 19, scriptName: '南湾' }; break
      case 'different episode id': remote.parent.episodeId = 45; break
      case 'different card': remote.children = [{ ...child, storyboardId: 402 }]; break
      case 'task removed': remote.tasks = []; break
      case 'new pack': remote.parent.taskName = 'EP03-P2'; break
      case 'edited prompt':
      case 'new preview':
        remote.card.modelConfig = JSON.stringify({ ...model, prompt: '@[Lead](lead) walks into the garden.' })
        if (failure === 'new preview') {
          const result = await host.prepare()
          expect(result.isError).toBe(false)
          const block = result.content[0]
          if (block?.type !== 'text') throw new Error('Missing revised preview')
          const revised = JSON.parse(block.text) as Row
          expect(revised.idempotencyKey).toMatch(/^[a-f0-9]{64}$/u)
          expect(revised.idempotencyKey).not.toBe(preview.idempotency_key)
          expect(await readVideoBatchPreviews([preview], 1)).toMatchObject([{ idempotency_key: preview.idempotency_key }])
        }
        break
      case 'changed readback':
      case 'changed receipt':
        remote.children = [{ ...child, resultList: [{ ...child.resultList[0], tosVideoUrl: origin + '/replacement.mp4' }] }]
        break
    }
    await noConversion(host)
  })

it.each(['pause', 'project', 'configuration'] as const)('rejects a change between named quote and reserve: %s', async (failure) => {
  const host = await fixture()
  await generate(host)
  const initial = await host.ledger.records()
  const { verify } = host.check()
  await verify(host.client, host.client, source(), 'quote')
  if (failure === 'pause') await host.say('暂停制作，不要再转高清。')
  else await writeFile(host.config, failure === 'project' ? JSON.stringify({ jubian_script_id: 20 }) : JSON.stringify(project, null, 2))
  await expect(verify(host.client, host.client, source(), 'reserve')).rejects.toMatchObject(refused(missingReceipt, 'INVALID_ARGUMENT'))
  expect(host.remote.writes).toEqual(['generation'])
  expect(await host.ledger.records()).toEqual(initial)
})

it('rejects empty receipt inputs at the native projection and preview boundaries', async () => {
  const host = await fixture()
  await host.say(production)
  const state = host.state()
  expect(upscaleIntent.stateSchema.safeParse(state).success).toBe(true)
  const broken = upscaleIntent.stateSchema.safeParse({ ...state, choice: { ...state.choice, slots: [] } })
  expect(broken.success).toBe(false)
  if (!broken.success) expect(broken.error.issues[0]).toMatchObject({ path: ['choice', 'slots'], code: 'too_small' })
  await expect(readVideoBatchPreviews([], 1)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  await noPurchase(host)
})
