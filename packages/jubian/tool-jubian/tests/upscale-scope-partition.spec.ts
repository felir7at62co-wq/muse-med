import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import GoalService from '@deepseek-ai/dsh-goal'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import Llm from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import * as Persistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'
import { upscaleIntent } from '../src/upscale-intent.ts'

const projectId = 2713
const origin = 'https://scope-partition.invalid'
const episodeIds = [11, 13, 14]
const cardId = (episode: number, pack = 1) => episode * 10 + pack
const fixtureRows = episodeIds.flatMap(episode => [1, 2].map((pack) => {
  const id = cardId(episode, pack)
  return { episode, pack, id, taskId: 1000 + id, result: 2000 + id, subtaskId: 3000 + id, url: origin + '/file/' + String(id) }
}))

async function fixture(reads: number[] = [], atCatalogue?: () => Promise<void>, generate = false) {
  const home = await mkdtemp(join(generate ? await realpath(tmpdir()) : tmpdir(), 'jubian-upscale-partition-'))
  const ledgerRoot = join(home, 'ledger')
  const ledger = new JubianLedger({ root: ledgerRoot })
  const sent: number[] = []
  const generated = new Map<number, { modelConfig: unknown; imageMaterials: unknown }>()
  const image = origin + '/lead.png'
  const model = { platformId: 'YU_DIAN', modelId: 'happywan', standardId: 11, genType: 3, modelGenerationTypeId: 7,
    videoStandardId: 91, duration: 8, ratio: '9:16', resolution: '480p', genNum: 1, materialList: [], backupModelList: [],
    prompt: '@[Lead](lead) waits quietly in the courtyard without dialogue.' }
  const scope = (row: typeof fixtureRows[number]) => ({ scriptId: projectId, episodeId: 400 + row.episode, episodeCount: row.episode })
  const parent = (row: typeof fixtureRows[number]) => ({ ...scope(row), id: row.taskId, taskType: 1,
    taskStatus: 'succeeded', storyboardId: row.id, taskName: `EP${row.episode}-P${row.pack}` })
  const board = (row: typeof fixtureRows[number]) => ({ ...scope(row), id: row.id, sortOrder: row.pack, isGenerate: 0,
    storyboardName: `EP${row.episode}-P${corruptPack ? 9 : row.pack}`, modelConfig: JSON.stringify(model),
    storyboardMaterialList: [{ assetId: 'asset-lead', materialAssetId: 81285, fileName: 'Lead', materialKey: 'lead',
      materialType: 'image', materialUrl: image, sortOrder: 1 }] })
  const asked = vi.fn(() => { throw new Error('Unexpected approval request') })
  await mkdir(ledgerRoot)
  await writeFile(join(ledgerRoot, 'authorization.json'),
    JSON.stringify({ version: 1, projects: { [projectId]: { limit: '35', unit: 'CNY',
      ...(generate ? { estimates: { storyboard_native_submit: '1' } } : {}) } },
    ...(generate ? { episode_video_limits: { [projectId]: { 413: 1000, 414: 1000 } } } : {}) }))
  await writeFile(join(home, 'project_config.json'), JSON.stringify({ jubian_script_id: projectId }))
  let corruptPack = false
  let sourceChange: 'media' | 'parent' | undefined
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input instanceof URL ? input.href : input)
    expect(url.origin).toBe(origin)
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as {
      aigcVideoTaskId?: number | string
      firstResultId?: number
      parentResultId?: number
      episodeId?: number
      scriptId?: number
      id?: number
      isGenerate?: number
      modelConfig?: unknown
      storyboardMaterialList?: unknown
    } : undefined
    const key = url.pathname.split('/').at(-1)
    let data: unknown
    if (method === 'GET' && url.pathname === '/admin/aigc/video/task/list') {
      expect(url.searchParams.get('scriptId')).toBe(String(projectId))
      const rows = generate && url.searchParams.get('taskType') !== '20'
        ? fixtureRows.filter(row => generated.has(row.id)).map(parent) : []
      data = { rows, total: rows.length }
    } else if (method === 'GET' && url.pathname.startsWith('/admin/aigc/video/task/')) {
      const row = fixtureRows.find(value => value.taskId === Number(key))
      if (!row) throw new Error('Unexpected video source')
      data = parent(row)
    } else if (method === 'POST' && url.pathname === '/admin/aigc/video/task/sub/list') {
      const row = fixtureRows.find(value => value.taskId === Number(body?.aigcVideoTaskId))
      if (!row) throw new Error('Unexpected video result')
      data = { total: 1, rows: [{ id: row.subtaskId, aigcVideoTaskId: row.taskId, taskStatus: 'succeeded',
        storyboardId: row.id, scriptId: projectId, episodeId: 400 + row.episode, episodeCount: row.episode,
        duration: generated.has(row.id) ? 8 : 13.5, firstResultId: row.result, parentResultId: row.result + Number(sourceChange === 'parent'),
        resultList: [{ tosVideoUrl: sourceChange === 'media' ? `${row.url}-replacement` : row.url }],
        ...generated.get(row.id) }] }
    } else if (reads.length && method === 'GET' && url.pathname.startsWith('/aigc/storyboard/byStoryboard/')) {
      const row = fixtureRows.find(value => value.id === Number(key))
      if (!row) throw new Error('Unexpected history')
      const rows = !generate || !reads.includes(row.id) || generated.has(row.id) ? [parent(row)] : []
      data = { total: rows.length, rows }
    } else if (generate && method === 'GET' && url.pathname === '/aigc/storyboard/list') {
      const rows = fixtureRows.map(board)
      data = { total: rows.length, rows }
    } else if (method === 'GET' && url.pathname.startsWith('/aigc/storyboard/')) {
      const row = fixtureRows.find(value => value.id === Number(key))
      if (!row) throw new Error('Unexpected storyboard')
      data = generate ? board(row) : { ...scope(row), id: row.id, storyboardName: `EP${row.episode}-P${corruptPack ? 9 : row.pack}` }
    } else if (generate && method === 'GET' && url.pathname === '/aigc/asset/81285') {
      data = { id: 81285, scriptId: projectId, assetUrl: image, name: 'Lead' }
    } else if (generate && method === 'GET' && url.pathname === '/aigc/material/list') {
      data = { total: 1, rows: [{ id: 1, scriptId: projectId, assetId: 81285, hsAssetId: 'asset-lead',
        assetUrl: image, assetName: 'Lead', hsAssetStatus: 'Active', isUsed: 1 }] }
    } else if (generate && method === 'PUT' && url.pathname === '/aigc/storyboard') {
      const row = fixtureRows.find(item => item.id === body?.id)
      if (!row || !reads.includes(row.id) || generated.has(row.id)) throw new Error('Unexpected generation order')
      expect(body).toMatchObject({ scriptId: projectId, episodeId: 400 + row.episode, isGenerate: 1 })
      generated.set(row.id, { modelConfig: body?.modelConfig, imageMaterials: body?.storyboardMaterialList })
      data = 1
    } else if (method === 'GET' && url.pathname === '/model/charge/getSelectList') {
      await atCatalogue?.()
      data = [{ id: 27, modelId: 'AI MediaKit', platformId: 'AI_MEDIA_KIT', unit: '元/分钟(1系数)', unitPrice: 0.375,
        genTypes: [], videoStandards: [{ id: 165, modelId: 'AI MediaKit', resolution: '1080p', height: 4, width: 0 }] },
      ...(generate ? [{ id: 11, standardId: 11, modelId: model.modelId, platformId: model.platformId, genTypes: [{ id: 7, type: 3 }],
        videoStandards: [{ id: 91, ratio: model.ratio, resolution: model.resolution, genNum: 1 }] }] : [])]
    } else if (method === 'POST' && url.pathname === '/aigc/storyboard/hdConversion') {
      const row = fixtureRows.find(value => value.result === body?.firstResultId)
      if (!row) throw new Error('Unexpected paid target')
      expect(body).toMatchObject({ scriptId: projectId, episodeId: 400 + row.episode,
        firstResultId: row.result, parentResultId: row.result, videoUrl: row.url, taskType: 20 })
      expect(await ledger.find('hd-' + String(row.id))).toMatchObject({ quoted_amount: '1.50', quote_unit: 'CNY', script_id: projectId })
      sent.push(row.id)
      data = 7000 + row.id
    } else throw new Error(`Unexpected offline request: ${method} ${url.pathname}`)
    return Response.json({ code: 200, data })
  })
  const sid = SessionId('upscale-partition')
  const mount = async (resume: boolean) => {
    const { ctx } = await configurationFixture({ hmr: false, rows: [
      { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
      { id: 'executor', name: 'cordis:executor' },
      { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'fixture' } },
      { id: 'jubian', name: 'cordis:jubian',
        config: { baseUrl: origin, ledgerRoot, workspaceSecrets: false, requireVideoIntent: true, generationWatch: false,
          ...(generate ? { sessionVideoSelection: true } : {}) } },
    ], builtins: { prompt: SystemPrompt, tools: Tools, executor: NativeToolExecutor, credentials: MemoryCredentials, jubian: Jubian } })
    await ctx.plugin(Llm); await ctx.plugin(SessionStore); await ctx.plugin(SessionProjections)
    await ctx.plugin(AgentRegistry); await ctx.plugin(Persistence, { root: join(home, 'sessions'), compression: 'none' })
    await ctx.plugin(AgentLoop, { agents: [] })
    ctx.provide('userQuestions', { ask: asked })
    const sources: ConstructorParameters<typeof MockAdapter>[0] = []
    const last = () => {
      const event = agent.session.snapshotEvents().findLast(item => item.type === 'tool/result')
      const block = event?.data.message.content[0]
      if (event?.data.message.isError || block?.type !== 'text') throw new Error(JSON.stringify(event?.data.message.content))
      return JSON.parse(block.text) as { preview_path: string; idempotencyKey: string; actions: Record<string, unknown> }
    }
    if (!resume) for (const id of reads) {
      const suffix = String(id)
      if (generate) {
        let preview: { preview_path: string; idempotency_key: string; estimated_cost_cny: string; estimate_basis: string }
        sources.push(toolCallResponse('prepare-' + suffix, 'jubian_storyboard',
          { method: 'prepare_video', storyboard_id: id, project_dir: home }),
        () => {
          const result = last()
          preview = { preview_path: result.preview_path, idempotency_key: result.idempotencyKey,
            estimated_cost_cny: '1.00', estimate_basis: 'fixture' }
          return toolCallResponse('check-' + suffix, 'jubian_storyboard', { method: 'check_video_scope', ...preview,
            actions: { operation: 'generate', script_id: projectId, include: [id] } })
        },
        () => toolCallResponse('dispatch-' + suffix, 'jubian_storyboard',
          { method: 'submit_video', storyboard_id: id, ...preview, actions: last().actions }))
      }
      sources.push(toolCallResponse('source-' + suffix, 'jubian_video', { method: 'sources', script_id: projectId, storyboard_id: id }))
    }
    ctx.llm.registerAdapter(['fixture'], new MockAdapter([...sources, ...Array.from({ length: 8 }, () => textResponse('OK'))]))
    const agent = resume ? (await ctx.agents.resume({ resumeSessionId: sid })).agent
      : await ctx.agentLoop.create(sid, { provider: 'fixture', model: 'fixture' }, { cwd: home })
    if (!resume && generate) {
      const menu = ctx.get('jubianVideoSelection')
      if (!menu) throw new Error('Missing generation catalogue')
      await menu.select(agent, '11:480p', menu.current(agent)?.revision ?? 0)
    }
    return { ctx, agent }
  }
  let active = await mount(false)
  onTestFinished(async () => {
    await active.ctx.fiber.dispose()
    fetch.mockRestore()
    await rm(home, { recursive: true, force: true })
  })
  const cold = async () => {
    const session = active.agent.session
    await active.ctx.sessions.flush(session)
    const projections = active.ctx.sessionProjections
    const checkpoint = projections.checkpoint(session).jubianUpscaleIntent!
    const older = { jubianUpscaleIntent: { ...checkpoint, ver: 5 } }
    const zero = SessionLogOffset(0)
    expect(projections.restoreFloor(older)).toBe(zero)
    const reader = await active.ctx.sessionPersistence.open(session.id, 'read')
    try {
      const events = (await reader.read()).events
      expect(projections.restore(older, events, zero, session.header, zero).checkpoint.jubianUpscaleIntent).toEqual(checkpoint)
    } finally {
      await reader.close()
    }
    await active.ctx.fiber.dispose()
    active = await mount(true)
    expect(active.agent.session).not.toBe(session)
  }
  const say = async (text: string) => {
    active.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await active.agent.whenIdle()
    if (generate) {
      const checkpoint = active.ctx.sessionProjections.checkpoint(active.agent.session).jubianUpscaleIntent
      const state = upscaleIntent.stateSchema.parse(checkpoint?.val)
      const outputs = active.agent.session.snapshotEvents().flatMap(event => event.type === 'tool/result'
        ? event.data.message.content : [])
      expect([...generated.keys()]).toEqual(reads)
      expect(state.choice?.submitted?.map(item => item.task), JSON.stringify(outputs)).toEqual(reads.map(id => id + 1000))
    }
  }
  let calls = 0
  const upscale = (id: number) => executeToolFixture(active.ctx, {
    callId: ToolCallId('hd-partition-' + String(++calls)), name: 'jubian_video',
    arguments: { method: 'upscale', script_id: projectId, task_id: 1000 + id, resolution: '1080p', idempotency_key: 'hd-' + String(id) },
    agent: active.agent, signal: new AbortController().signal,
  })
  const choice = () => active.ctx.sessionProjections.checkpoint(active.agent.session).jubianUpscaleIntent?.val
  const blockGoal = async () => {
    await active.ctx.plugin(GoalService)
    const goal = active.ctx.goals.create(active.agent, { objective: 'Deliver the original production' })
    return active.ctx.goals.block(active.agent, { id: goal.id, revision: goal.revision }, { code: 'model-reported', message: 'Waiting for a sample' })
  }
  const currentGoal = () => active.ctx.goals.get(active.agent)
  return { asked, cold, say, choice, upscale, sent, blockGoal, currentGoal, ledger,
    corruptPack: () => { corruptPack = true }, changeSource: (kind: typeof sourceChange) => { sourceChange = kind } }
}

const both = '请把第11集、第13集和第14集的原片转高清。'
it.each([
  { label: 'existing result baseline', turns: [both], allowed: [111, 131, 141] },
  { label: 'separate editorial work', turns: ['把第11集的原片转高清，第13集只用原片剪辑就好。'], allowed: [111] },
  { label: 'separate production', turns: ['第11集的视频交给你生成，第13集现有的视频帮我转高清。'], allowed: [131] },
  { label: 'overlapping production is not a source selection',
    turns: ['第11集的视频交给你生成，第11集现有的视频帮我转高清。'], allowed: [] },
  { label: 'local reassignment', turns: [both, '第13集的高清我来处理，先前第11集的安排不变。'], allowed: [111, 141] },
  { label: 'local hold with an unchanged remainder', turns: [both, '第13集先不转高清，其他集照旧。'], allowed: [111, 141] },
  { label: 'hold an unenumerated pack without widening the same episode',
    turns: [both, '第13集的第二包不要动，其他集照旧。'], allowed: [111, 141] },
  { label: 'global hold wins', turns: [both, '全部暂停，不要再提交任何付费操作。', '其他集照旧。'], allowed: [] },
  { label: 'existing clips are not a new batch output', turns: ['第11到13集按剧本制作视频，做好以后都要转高清。'], allowed: [] },
  { label: 'unmet approval wins', turns: [both, '第13集我来转高清，其他集等我确认后再转。'], allowed: [] },
  { label: 'conflicting reaffirmation', turns: [both, '第13集先不转高清，先前第13集的安排不变。'], allowed: [] },
  { label: 'an unrequested episode cannot be reaffirmed', turns: [both, '第13集先不转高清，先前第15集的安排不变。'], allowed: [] },
])('MED-230 submits only the original verified source after $label', async ({ turns, allowed, label }) => {
  const host = await fixture()
  for (const text of turns) await host.say(text)
  if (label === 'local reassignment' || label === 'global hold wins') await host.cold()
  expect(host.sent).toEqual([])
  for (const id of [111, 131, 141]) {
    const result = await host.upscale(id)
    expect(result.isError, JSON.stringify(result.value ?? result.content)).toBe(!allowed.includes(id))
    if (allowed.includes(id)) await host.upscale(id)
  }
  expect(host.sent).toEqual(allowed)
  expect(host.asked).not.toHaveBeenCalled()
})

const production = '第13至14集请你按照剧本制作视频，做好以后都要转高清。'
const originals = '请把第13集和第14集现有的视频都转高清。'
const completed = '第13集我这边已经转好了，只要你转第14集。'

it.each([
  { turns: [production], allowed: [131, 141] },
  { turns: [originals, completed], allowed: [141] },
  { turns: [originals, completed, '全部暂停。', '现在进度怎么样？'], allowed: [] },
  { turns: [originals, '第13集我这边已经转好了，只要你转第11集。'], allowed: [] },
  { turns: [originals, '第13集我这边已经转好了，只要你转第13集。'], allowed: [] },
  { turns: [originals, '第13集我这边已经转好了，只要同事转第14集。'], allowed: [] },
  { turns: ['第13至14集请你制作视频，等我确认以后都要转高清。'], allowed: [] },
])('MED-252 keeps the returned source and the original assignment across restart: $turns', async ({ turns, allowed }) => {
  const host = await fixture([131, 141], undefined, turns[0] === production)
  for (const text of turns) await host.say(text)
  await host.cold()
  expect(host.sent).toEqual([])
  for (const id of [111, 142, 131, 141]) {
    const result = await host.upscale(id)
    expect(result.isError, JSON.stringify(result.content)).toBe(!allowed.includes(id))
    if (!result.isError) await host.upscale(id)
  }
  expect(host.sent).toEqual(allowed)
  expect(host.asked).not.toHaveBeenCalled()
})

it.each([{ turns: [production] }, { turns: [originals, completed] }])(
  'MED-252 rejects changed pack identity even with the original receipt: $turns', async ({ turns }) => {
    const host = await fixture([131, 141], undefined, turns[0] === production)
    for (const text of turns) await host.say(text)
    host.corruptPack()
    expect((await host.upscale(141)).isError).toBe(true)
    expect(host.sent).toEqual([])
    expect(host.asked).not.toHaveBeenCalled()
  },
)

it.each(['media', 'parent'] as const)('does not buy an HD conversion when the recorded source changes its %s', async (change) => {
  const host = await fixture([131, 141])
  await host.say(originals)
  await host.say(completed)
  await host.cold()
  const projected = upscaleIntent.stateSchema.parse(host.choice())
  expect(projected.choice).toMatchObject({ readback: true, slots: [{ episodes: [14] }] })
  expect(projected.choice?.frozen).toHaveLength(2)
  host.changeSource(change)
  const result = await host.upscale(141)
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result.content)).toMatch(/无法对应原先回读的任务及结果/u)
  expect(host.sent).toEqual([])
  expect(await host.ledger.find('hd-141')).toBeUndefined()
  expect(host.asked).not.toHaveBeenCalled()
})

it('MED-230 narrows a production-output selection without turning it into existing footage', async () => {
  const host = await fixture()
  await host.say('第11到14集按剧本做成视频，全部转高清。')
  const before = host.choice() as { choice: { source: string } }
  expect(before).toMatchObject({ choice: { output: true, slots: [{ episodes: [11, 12, 13, 14] }] } })
  await host.say('第11集先不转高清，其他集照旧。')
  expect(host.choice()).toMatchObject({ choice: { source: before.choice.source, output: true, slots: [{ episodes: [12, 13, 14] }] } })
  expect(host.sent).toEqual([])
})

it.each([false, true])('MED-230 requires matching task and storyboard pack identity: %s', async (wrongPack) => {
  const host = await fixture()
  await host.say('第11集的第二包不要动。只转第13集第一包的视频到高清。')
  if (wrongPack) host.corruptPack()
  expect((await host.upscale(112)).isError).toBe(true)
  expect((await host.upscale(132)).isError).toBe(true)
  const result = await host.upscale(131)
  expect(result.isError, JSON.stringify(result.value ?? result.content)).toBe(wrongPack)
  if (!wrongPack) await host.upscale(131)
  expect(host.sent).toEqual(wrongPack ? [] : [131])
})

it('MED-238 preserves the selection but cannot reactivate a blocked goal', async () => {
  const host = await fixture()
  await host.say('第11到14集按剧本做成视频，全部转高清。')
  const blocked = await host.blockGoal()
  expect(blocked.phase).toBe('blocked')
  const before = host.choice()
  expect(before).toMatchObject({ goal: { active: false }, choice: { output: true } })
  await host.say('从生成的模型里自己提取首个对白后 继续任务 电话音暂时可以做首个对白')
  expect(host.choice()).toEqual(before)
  expect(host.currentGoal()).toMatchObject({ id: blocked.id, revision: blocked.revision, phase: 'blocked' })
  expect((await host.upscale(131)).isError).toBe(true)
  expect(host.sent).toEqual([])
  expect(host.asked).not.toHaveBeenCalled()
})

it.each([
  { label: 'pause', text: '全部暂停，不要再提交任何付费操作。', accepts: false },
  { label: 'progress question', text: '现在进度怎么样？', accepts: true },
])('rechecks the native HD selection when a $label arrives during the live quote', async ({ text, accepts }) => {
  const catalogueRequested = Promise.withResolvers<undefined>()
  const continueQuote = Promise.withResolvers<undefined>()
  const host = await fixture([], async () => {
    catalogueRequested.resolve(undefined)
    await continueQuote.promise
  })
  await host.say('请把第13集的原片转高清。')
  const first = host.upscale(131)
  try {
    const early = await Promise.race([catalogueRequested.promise.then(() => false), first.then(() => true)])
    expect(early).toBe(false)
    await host.say(text)
    expect(host.sent).toEqual([])
  } finally {
    continueQuote.resolve(undefined)
  }
  const result = await first
  expect(result.isError, JSON.stringify(result.content)).toBe(!accepts)
  if (accepts) expect(result.value).toMatchObject({ accepted_task_id: '7131', outcome: 'accepted', replayed: false })
  else expect(JSON.stringify(result.content)).toMatch(/高清委托或项目已有变化/u)
  const settled = await host.ledger.records()
  expect(settled.filter(record => record.outcome === 'accepted')).toHaveLength(accepts ? 1 : 0)
  await host.cold()
  const retry = await host.upscale(131)
  expect(retry.isError, JSON.stringify(retry.content)).toBe(!accepts)
  if (accepts) expect(retry.value).toMatchObject({ outcome: 'accepted', replayed: true })
  expect(host.sent).toEqual(accepts ? [131] : [])
  expect(await host.ledger.records()).toEqual(settled)
  expect(host.asked).not.toHaveBeenCalled()
})
