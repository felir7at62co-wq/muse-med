import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import Llm, { ToolCallId, createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import * as Persist from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'
import { contextPath, paidVideoIntent } from '../src/video-intent.ts'

const scriptId = 7
const whole = '请按剧本生成第2集的视频，不重复下单。'
type Review = {
  put_sent: boolean
  items: { status: string; reason?: string }[]
  actions?: { checked_ref: string; include: number[] }
  scope_recovery?: { reason: string; grants_approval: boolean }
}

async function fixture(instruction: string, multi = false, episodes?: readonly number[], extraCard = false,
  arrange?: (rows: { id: number; sortOrder: number; storyboardName: string }[]) => void,
  replies?: ConstructorParameters<typeof MockAdapter>[0], initialProject?: number | null, providerWriteback = false) {
  const root = await mkdtemp(join(tmpdir(), 'video-conditions-'))
  const ledgerRoot = join(root, 'ledger')
  vi.stubEnv('DSH_HOME', root)
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })
  await mkdir(ledgerRoot)
  if (initialProject !== null) {
    await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: initialProject ?? scriptId }))
  }
  await writeFile(join(ledgerRoot, 'authorization.json'), JSON.stringify({ version: 1, projects: {
    [scriptId]: { limit: '10', unit: 'CNY', estimates: { storyboard_native_submit: '1' } } } }))
  const model = { platformId: 'YU_DIAN', modelId: 'happywan', standardId: 11, genType: 3, modelGenerationTypeId: 7,
    videoStandardId: 91, duration: 8, ratio: '9:16', resolution: '480p', genNum: 1, materialList: [], backupModelList: [],
    prompt: '@[Lead](lead) waits in a courtyard without dialogue.' }
  const assets = [
    { id: 31, label: '男主', key: 'lead', prompt: '男主独自穿过庭院，白天。' },
    { id: 32, label: '小猫', key: 'cat', prompt: '月夜树下，只有一只小猫，没有人物。' },
  ]
  const image = (key: string) => 'https://cdn.invalid/' + key + '.png'
  const initial = assets.map((asset, index) => ({ scriptId, episodeId: 302, episodeCount: 2, sortOrder: index, id: index ? 24 : 92,
    storyboardName: 'EP02-P' + String(index + 1), isGenerate: 0,
    modelConfig: JSON.stringify({ ...model, prompt: '@[' + asset.label + '](' + asset.key + ') ' + asset.prompt }),
    storyboardMaterialList: [{ materialAssetId: asset.id, assetId: 'asset-' + asset.key, fileName: asset.label,
      materialKey: asset.key, materialType: 'image', materialUrl: image(asset.key), sortOrder: 1 }] }))
  const source = extraCard && initial[1] ? [...initial, { ...initial[1], id: 78, storyboardName: 'EP02-P3', sortOrder: 2 }] : initial
  const rows = (episodes ?? (multi ? [2, 3] : [2])).flatMap((episode, index) => source
    .filter(row => !extraCard || index === 0 || row.id !== 78)
    .map(row => ({ ...row, id: row.id + 100 * index, episodeId: 300 + episode, episodeCount: episode,
      storyboardName: row.storyboardName.replace('02', String(episode).padStart(2, '0')) })))
  arrange?.(rows)
  const sent: number[] = []
  let pending: { count: number; arrived: () => void; wait: Promise<void> } | undefined
  const baseUrl = 'https://conditions.invalid'
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== baseUrl) throw new Error('External traffic forbidden')
    const path = url.pathname
    let data: unknown
    if (init?.method === 'PUT' && path === '/aigc/storyboard') {
      if (typeof init.body !== 'string') throw new Error('Expected a JSON request body')
      const body = JSON.parse(init.body) as { id: number; isGenerate: number }
      if (body.isGenerate === 1) {
        sent.push(body.id)
        const stored = rows.find(row => row.id === body.id)
        if (providerWriteback && stored) Object.assign(stored, body)
        if (pending) {
          if (sent.length === pending.count) pending.arrived()
          await pending.wait
        }
      }
      data = 1
    } else if (path === '/aigc/storyboard/list') data = { rows, total: rows.length, hasMore: false }
    else if (path.startsWith('/aigc/storyboard/')) data = rows.find(row => path === '/aigc/storyboard/' + String(row.id))
    else if (path === '/model/charge/getSelectList') data = [{ ...model, id: 11, genTypes: [{ id: 7, type: 3 }],
      videoStandards: [{ id: 91, ratio: model.ratio, resolution: model.resolution, genNum: 1 }] }]
    else if (path.startsWith('/aigc/asset/')) {
      const asset = assets.find(item => path === '/aigc/asset/' + String(item.id))
      if (!asset) throw new Error('Unexpected asset')
      data = { id: asset.id, scriptId, assetUrl: image(asset.key), name: asset.label }
    } else if (path === '/aigc/material/list') data = { total: assets.length,
      rows: assets.map(asset => ({ id: asset.id, scriptId, assetId: asset.id, hsAssetId: 'asset-' + asset.key,
        assetUrl: image(asset.key), assetName: asset.label, hsAssetStatus: 'Active', isUsed: 1 })) }
    else if (path === '/admin/aigc/video/task/list') data = { rows: [], total: 0 }
    else throw new Error('Unexpected request: ' + path)
    return Response.json({ code: 200, data })
  })
  onTestFinished(() => { transport.mockRestore() })
  const mount = async (cold = false) => {
    const { ctx } = await configurationFixture({ hmr: false, rows: [
      { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
      { id: 'executor', name: 'cordis:executor' },
      { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline' } },
      { id: 'jubian', name: 'cordis:jubian', config: { baseUrl, workspaceSecrets: false, ledgerRoot, requireVideoIntent: true,
        generationWatch: false, videoBatchMaxItems: 4 } },
    ], builtins: { prompt: SystemPrompt, tools: Tools, executor: NativeExecutor, credentials: MemoryCredentials, jubian: Jubian } })
    await ctx.plugin(Llm)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(Persist, { root: join(root, 'sessions'), compression: 'none' })
    await ctx.plugin(AgentLoop, { agents: [] })
    ctx.llm.registerAdapter(['mock'], new MockAdapter(replies ?? Array.from({ length: 5 }, () => textResponse('OK'))))
    const session = SessionId('conditions')
    const agent = cold ? (await ctx.agents.resume({ resumeSessionId: session })).agent
      : await ctx.agentLoop.create(session, { provider: 'mock', model: 'mock' }, { cwd: root })
    return { ctx, agent }
  }
  let host = await mount()
  onTestFinished(async () => { await host.ctx.fiber.dispose() })
  const restart = async () => {
    await host.ctx.sessions.flush(host.agent.session)
    await host.ctx.fiber.dispose()
    host = await mount(true)
  }
  const say = async (text: string, relayed = false) => {
    const source = relayed ? { kind: 'user', principal: { kind: 'test-peer' } } as const : { kind: 'user' } as const
    host.agent.followup(createUserMessage({ content: [{ type: 'text', text }], source }))
    await host.agent.whenIdle()
    return host.agent.session.snapshotEvents().findLast(event => event.type === 'assistant/message')
  }
  await say(instruction)
  const prior = initialProject === undefined ? undefined : paidVideoIntent.stateSchema.parse(
    host.ctx.sessionProjections.checkpoint(host.agent.session).jubianPaidVideoIntent?.val)
  const priorBinding = prior?.grantId ? contextPath(ledgerRoot, host.agent.id, prior.grantId) : undefined
  if (initialProject !== undefined) await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: scriptId }))
  let calls = 0
  const invoke = (args: Record<string, unknown>) => executeToolFixture(host.ctx, { callId: ToolCallId('call-' + String(++calls)),
    name: 'jubian_storyboard', arguments: args, agent: host.agent, signal: new AbortController().signal })
  const cards = new Map<number, { preview_path: string; idempotency_key: string; estimated_cost_cny: string; estimate_basis: string }>()
  for (const { id } of rows) {
    const result = await invoke({ method: 'prepare_video', storyboard_id: id, project_dir: root })
    expect(result.isError).toBe(false)
    const preview = result.value as { preview_path: string; idempotencyKey: string }
    cards.set(id, { preview_path: preview.preview_path, idempotency_key: preview.idempotencyKey,
      estimated_cost_cny: '0.50', estimate_basis: 'fixture' })
  }
  const inspect = async (include: number[], exclude: number[] = [], operation: 'generate' | 'fill_missing' = 'fill_missing') => {
    const video_previews = include.map(id => cards.get(id))
    const proposal = { operation, script_id: scriptId, include, exclude }
    const result = await invoke({ method: 'check_video_scope', video_previews, actions: proposal })
    expect(result.isError).toBe(false)
    const review = result.value as Review
    expect(review.put_sent).toBe(false)
    const submit = () => invoke({ method: 'submit_video_batch', video_previews, actions: review.actions ?? proposal })
    return { review, submit }
  }
  const check = async (include: number[], exclude: number[] = [], operation: 'generate' | 'fill_missing' = 'fill_missing') => {
    const result = await inspect(include, exclude, operation)
    expect(sent).toEqual([])
    return result
  }
  const direct = (id: number) => invoke({ method: 'submit_video', ...cards.get(id) })
  const questions = (selection = '仅保留预览') => {
    const ask = vi.fn(async () => ({ answers: [{ selected: [selection] }] }))
    host.ctx.provide('userQuestions', { ask })
    return ask
  }
  const holdWrites = (count: number) => {
    const arrived = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const notifyArrived = () => { arrived.resolve(undefined) }
    const releaseWrites = () => { release.resolve(undefined) }
    pending = { count, arrived: notifyArrived, wait: release.promise }
    onTestFinished(releaseWrites)
    return { arrived: arrived.promise, release: releaseWrites }
  }
  return { check, inspect, direct, sent, rows, restart, say, questions, holdWrites, invoke, cards, root, priorBinding }
}

it.each([
  '第23集已有成片，帮忙处理一下清晰度。请另做第24集的视频。',
  '请另做第24集的视频。第23集已有成片，帮忙处理一下清晰度。',
  '第23集已有成片，只处理成片清晰度。请生成第24集视频，字幕是我的事，等出了我自己审片。',
  '第23集已有成片，处理分辨率。请生成第24集视频，本集上限2元，封面让同事做。',
])('preserves the native generation, review, and spending scope beside existing output work: %s', async (instruction) => {
  const task = await fixture(instruction, false, [24, 23])
  const ask = task.questions()
  for (const cards of [[192, 124], [92, 192]]) {
    const outside = await task.check(cards, [], 'generate')
    expect(outside.review.actions).toBeUndefined()
    await outside.submit()
  }
  const allowed = await task.check([92, 24], [], 'generate')
  expect(allowed.review.actions?.checked_ref).toEqual(expect.any(String))
  expect((await allowed.submit()).isError).toBe(false)
  await allowed.submit()
  expect([...task.sent].sort((left, right) => left - right)).toEqual([24, 92])
  expect(ask).not.toHaveBeenCalled()
})

it.each(['', '暂停制作。', '换到项目9981。', '第27集先不做，改为只看报价。'])(
  'MED-240 restores only the named production pack and invalidates it on a change: %s', async (change) => {
    const task = await fixture('把第28集原来的视频转高清，再帮我生成第27集第2包的视频最多0.50元。', false, [27, 28])
    await task.restart()
    const ask = task.questions()
    for (const wrong of [[92], [192], [24, 124]]) {
      const outside = await task.check(wrong, [], 'generate')
      expect(outside.review.actions).toBeUndefined()
      await outside.submit()
    }
    const selected = await task.check([24], [], 'generate')
    expect(selected.review.actions?.checked_ref).toEqual(expect.any(String))
    if (change) {
      await task.say(change)
      await task.restart()
      expect((await task.check([24], [], 'generate')).review.actions).toBeUndefined()
    }
    await selected.submit()
    await selected.submit()
    expect(task.sent).toEqual(change ? [] : [24])
    expect(ask).not.toHaveBeenCalled()
  })

it('keeps all independently assigned generation episodes when an existing result is reserved', async () => {
  const task = await fixture('请生成第24集的视频。第23集已有成片，处理清晰度。第25集也生成视频。', false, [24, 23, 25])
  const ask = task.questions()
  const blocked = await task.check([192, 124], [], 'generate')
  expect(blocked.review.actions).toBeUndefined()
  await blocked.submit()
  const allowed = await task.check([92, 24, 292, 224], [], 'generate')
  expect(allowed.review.actions?.checked_ref, JSON.stringify(allowed.review.scope_recovery)).toEqual(expect.any(String))
  expect((await allowed.submit()).isError).toBe(false)
  expect([...task.sent].sort((left, right) => left - right)).toEqual([24, 92, 224, 292])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  '第24集已有成片，帮忙处理一下清晰度。请另做第24集的视频。',
  '第24集已有成片，帮忙处理一下清晰度。',
  '第23集已有成片，帮忙处理一下清晰度，请再生成第24集视频。',
  '第23集已有成片，处理清晰度。请重新生成第24集的视频。',
  '第23集已有成片，处理分辨率。请生成第24集视频，本集上限0.20元，封面让同事做。',
  '第23集已有成片，处理分辨率，本集上限2元。请生成第24集视频。',
])('does not authorize new video payment when existing output and generation scopes conflict: %s', async (instruction) => {
  const task = await fixture(instruction, false, [24, 23])
  for (const operation of ['generate', 'fill_missing'] as const) {
    const blocked = await task.check([92, 24], [], operation)
    expect(blocked.review.actions).toBeUndefined()
    await blocked.submit()
  }
  expect(task.sent).toEqual([])
})

it('preserves the original bound work across restart and invalidates a changed plan', async () => {
  const task = await fixture('第23集已有成片，处理清晰度。第24集生成视频。字幕是我的事。', false, [24, 23])
  await task.restart()
  const allowed = await task.check([92, 24], [], 'generate')
  expect(allowed.review.actions?.checked_ref).toEqual(expect.any(String))
  await task.say('第24集已有成片，帮忙处理一下清晰度。第23集的生成暂时不做。')
  await task.restart()
  await allowed.submit()
  expect((await task.check([92, 24], [], 'generate')).review.actions).toBeUndefined()
  expect((await task.check([192, 124], [], 'generate')).review.actions).toBeUndefined()
  expect(task.sent).toEqual([])
})

it.each([
  '第27集第二包是我选的，麻烦交给剧变出视频。',
  '第27集第二包我确认过了，请给我做成视频。',
  '第27集第二包已就绪，按这张分镜生成视频。',
  '第27集第2包已准备好。请生成视频。',
  '第27集第2张分镜卡我确认过了，请制作视频。',
])('MED-217 generates only the named original pack after the operator assigns it: %s', async (order) => {
  const task = await fixture(order, false, [27, 28])
  await task.restart()
  const ask = task.questions()
  for (const outside of [[92], [124], [24, 92]]) {
    const rejected = await task.check(outside)
    expect(rejected.review.actions, JSON.stringify(rejected.review)).toBeUndefined()
    await rejected.submit()
  }
  expect(task.sent).toEqual([])
  const allowed = await task.check([24])
  expect(allowed.review.actions?.include, JSON.stringify(allowed.review)).toEqual([24])
  expect((await allowed.submit()).isError).toBe(false)
  await allowed.submit()
  expect(task.sent).toEqual([24])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  '第27集第二包是我选的。',
  '第27集第二包已就绪，先检查素材。',
  '第27集第二包已就绪，先看预览。',
  '第27集第二包我还没确认，按这张分镜生成视频。',
  '第27集第二包我确认过了，等导演审完再按这张分镜生成视频。',
  '第27集第二包是同事选的，麻烦交给剧变出视频。',
  '同事说第27集第二包是我选的，麻烦交给剧变出视频。',
  '第27集第二包是我选的，第28集第一包已就绪，按这张分镜生成视频。',
  '第27集第二包已就绪，按另一张分镜生成视频。',
  '第27集第二包已就绪，按这张预览生成视频。',
  '第27集第二包是我选的，别用这张分镜生成视频。',
])('MED-217 does not turn ambiguous or incomplete original-card context into a submission: %s', async (order) => {
  const task = await fixture(order, false, [27, 28])
  const ask = task.questions()
  for (const outside of [[24], [92], [192], [24, 192]]) {
    const rejected = await task.check(outside)
    expect(rejected.review.actions, JSON.stringify(rejected.review)).toBeUndefined()
    await rejected.submit()
  }
  expect(task.sent).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

it('MED-217 keeps a relayed original-card assignment and a later stop read-only', async () => {
  const task = await fixture('第27集第二包需要看一下。', false, [27, 28])
  const order = '第27集第二包我确认过了，请给我做成视频。'
  await task.say(order, true)
  expect((await task.check([24])).review.actions).toBeUndefined()
  await task.say(order)
  const checked = await task.check([24])
  expect(checked.review.actions?.include).toEqual([24])
  const otherProject = { video_previews: [task.cards.get(24)], actions: { ...checked.review.actions, script_id: scriptId + 1 } }
  const rejected = await task.invoke({ method: 'check_video_scope', ...otherProject })
  expect((rejected.value as Review | undefined)?.actions).toBeUndefined()
  await task.invoke({ method: 'submit_video_batch', ...otherProject })
  expect(task.sent).toEqual([])
  await task.say('暂停。')
  await task.say('进度怎样？')
  await task.restart()
  await checked.submit()
  expect((await task.check([24])).review.actions).toBeUndefined()
  expect(task.sent).toEqual([])
})

it.each([
  ['assigned', '我负责第7–9集，你帮我生成这三集的视频。', [7, 8, 9], [[92, 24], [192, 124], [292, 224]]],
  ['bounded', '从第11集起，接着做两集视频。', [11, 12], [[92, 24], [192, 124]]],
] as const)('MED-239 binds range to the native count and original keys: %s', async (_label, order, episodes, groups) => {
  const task = await fixture(order, false, [...episodes, episodes[episodes.length - 1]! + 1])
  await task.restart()
  const ask = task.questions()
  const outside = task.rows.filter(row => !episodes.some(episode => episode === row.episodeCount)).map(row => row.id)
  for (const cards of [outside, [92, outside[0]!]]) {
    const denied = await task.check(cards)
    expect(denied.review.actions).toBeUndefined()
    await denied.submit()
  }
  const expected: number[] = []
  for (const [index, group] of groups.entries()) {
    const checked = await task.inspect([...group])
    expect(checked.review.actions?.include, JSON.stringify(checked.review.scope_recovery)).toEqual(group)
    expect(checked.review.items).toMatchObject(group.map(id => ({ storyboard_id: id, episode: episodes[index],
      idempotency_key: task.cards.get(id)?.idempotency_key })))
    const sent = await checked.submit()
    expect(sent.isError, JSON.stringify(sent)).toBe(false)
    expected.push(...group)
    expect(task.sent.toSorted((left, right) => left - right)).toEqual(expected.toSorted((left, right) => left - right))
    await checked.submit()
  }
  expect(task.sent.toSorted((left, right) => left - right)).toEqual(expected.toSorted((left, right) => left - right))
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  '我负责第7–9集，你帮我生成这两集的视频。',
  '我负责第7–9集，你帮我生成这四集的视频。',
  '我负责第7–9集，你先不要生成这三集的视频。',
  '我负责第7–9集，交给同事生成这三集的视频。',
  '比如我负责第7–9集，你帮我生成这三集的视频。',
  '我负责第7–9集，你帮我生成其中已选中的两集的视频。',
  '我负责第7–9集，你帮我生成这三集的视频，等我确认。',
  '我负责第7–9集，同事负责第8集，你帮我生成这三集的视频。',
  '从第11集起，先不要做两集视频。',
  '从第11集起，交给同事做两集视频。',
  '从第11集起，接着做两集视频，等我通知。',
  '从第11集起，接着做两集有男主出镜的视频。',
  '从第11集或第12集起，接着做两集视频。',
  '从第11集起，接着做两集视频，也就是第11到13集。',
  '接着做两集视频。',
  '接着做视频。',
  '同事说从第11集起，接着做两集视频。',
])('MED-239 does not infer a different or unconfirmed range: %s', async (order) => {
  const task = await fixture(order, false, [7, 8, 9, 10, 11, 12, 13])
  const ask = task.questions()
  for (const ids of [[92], [192], [492], [592], [92, 192]]) {
    const denied = await task.check(ids)
    expect(denied.review.actions).toBeUndefined()
    await denied.submit()
  }
  expect(task.sent).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

it('MED-239 requires all named episodes to exist before selecting any of a counted group', async () => {
  const task = await fixture('我负责第7–9集，你帮我生成这三集的视频。', false, [7, 9, 10])
  const denied = await task.check([92, 24])
  expect(denied.review.actions).toBeUndefined()
  await denied.submit()
  expect(task.sent).toEqual([])
})

it('MED-239 requires the explicit starting episode and does not slide onto the available rows', async () => {
  const task = await fixture('从第11集起，接着做两集视频。', false, [12, 13, 14])
  const denied = await task.check([92, 24])
  expect(denied.review.actions).toBeUndefined()
  await denied.submit()
  expect(task.sent).toEqual([])
})

it('MED-239 does not widen a stopped range through a counted continuation', async () => {
  const task = await fixture('第11集生成视频。', false, [11, 12, 13])
  await task.say('暂停所有生成。')
  await task.restart()
  await task.say('从第11集起，接着做两集视频。')
  for (const ids of [[92], [192]]) {
    const denied = await task.check(ids)
    expect(denied.review.actions).toBeUndefined()
    await denied.submit()
  }
  expect(task.sent).toEqual([])
})

it('MED-239 does not widen an active range through a counted continuation', async () => {
  const task = await fixture('第11集生成视频。', false, [11, 12, 13])
  await task.say('从第11集起，接着做两集视频。')
  const outside = await task.check([192])
  expect(outside.review.actions).toBeUndefined()
  await outside.submit()
  expect(task.sent).toEqual([])
})

it('MED-239 preserves an explicit later pause, fresh project identity and relayed boundary', async () => {
  const task = await fixture('第11集先看一下。', false, [11, 12, 13])
  const instruction = '从第11集起，接着做两集视频。'
  await task.say(instruction, true)
  const relayed = await task.check([92])
  expect(relayed.review.actions).toBeUndefined()
  await task.say(instruction)
  const checked = await task.check([92])
  expect(checked.review.actions?.include).toEqual([92])
  const other = { video_previews: [task.cards.get(92)], actions: { ...checked.review.actions, script_id: scriptId + 1 } }
  const rejected = await task.invoke({ method: 'check_video_scope', ...other })
  expect((rejected.value as Review | undefined)?.actions).toBeUndefined()
  await task.invoke({ method: 'submit_video_batch', ...other })
  await task.say('暂停。')
  await task.restart()
  await checked.submit()
  expect((await task.check([192])).review.actions).toBeUndefined()
  expect(task.sent).toEqual([])
})

it.each([
  '你做第12集视频，字幕是我的事。',
  '请生成第12集视频，封面让同事做。',
  '第12集直接出视频，等出了我自己审片。',
  '第12集生成视频，封面由后期同事负责。',
])('keeps the generation assignment when an independent finishing role is stated: %s', async (instruction) => {
  const task = await fixture(instruction, false, [12, 13])
  const ask = task.questions()
  for (const cards of [[192, 124], [92, 192]]) {
    const outside = await task.check(cards)
    expect(outside.review.actions).toBeUndefined()
    await outside.submit()
  }
  const checked = await task.check([92, 24])
  expect(checked.review.actions?.include, JSON.stringify(checked.review.scope_recovery)).toEqual([92, 24])
  expect(checked.review.actions?.checked_ref).toEqual(expect.any(String))
  expect((await checked.submit()).isError).toBe(false)
  await checked.submit()
  expect([...task.sent].sort((left, right) => left - right)).toEqual([24, 92])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  '第12集的视频，字幕是我的事。',
  '请生成第12集视频，视频让同事做。',
  '第12集只做字幕，视频我来。',
  '把刚才挑中那几张做成视频，字幕是我的事。',
  '仅举例：“请生成第12集视频，封面让同事做。”',
  '封面让同事做完后才能生成第12集视频。',
  '等出了我自己审片，审完再生成第12集视频。',
  '第12集只生成没有字幕的卡，封面让同事做。',
])('keeps existing submission protections around a finishing assignment: %s', async (instruction) => {
  const task = await fixture(instruction, false, [12, 13])
  for (const cards of [[92, 24], [192, 124], [92, 192]]) {
    const stopped = await task.check(cards)
    expect(stopped.review.actions).toBeUndefined()
    await stopped.submit()
  }
  expect(task.sent).toEqual([])
})

it('recovers the original generation assignment and respects a later stop across restart', async () => {
  const task = await fixture('第12集直接出视频，等出了我自己审片。', false, [12, 13])
  await task.restart()
  const checked = await task.check([92, 24])
  expect(checked.review.actions?.checked_ref).toEqual(expect.any(String))
  expect((await task.check([192, 124])).review.actions).toBeUndefined()
  await task.say('暂停所有生成。')
  await task.restart()
  await checked.submit()
  expect((await task.check([92, 24])).review.actions).toBeUndefined()
  expect(task.sent).toEqual([])
})

it.each([
  ['先做第23集的视频，第24集还没定。', 23, 24],
  ['分开做，第17集生成视频，第18集只处理成片清晰度。', 17, 18],
  ['第18集只处理成片清晰度，第17集生成视频。', 17, 18],
  ['请生成第23集视频，第24集只查已有成片。', 23, 24],
  ['请生成第23集视频，第24集只给现有成片转高清。', 23, 24],
] as const)('only submits the episode explicitly assigned for generation: %s', async (instruction, episode, other) => {
  const task = await fixture(instruction, false, [episode, other])
  const ask = task.questions()
  for (const cards of [[192, 124], [92, 192]]) {
    const blocked = await task.check(cards)
    expect(blocked.review.actions).toBeUndefined()
    await blocked.submit()
  }
  const allowed = await task.check([92, 24])
  expect(allowed.review.actions?.include, JSON.stringify(allowed.review.scope_recovery)).toEqual([92, 24])
  expect(allowed.review.actions?.checked_ref).toEqual(expect.any(String))
  expect((await allowed.submit()).isError).toBe(false)
  await allowed.submit()
  expect([...task.sent].sort((left, right) => left - right)).toEqual([24, 92])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  '先做第23集的视频，第23集还没定。',
  '等第24集审核通过后再生成第23集视频。',
  '第23集和第24集必须一起提交生成，第24集还没定。',
  '先做第23集的视频，第24集还没定。全部暂停生成。',
  '第24集只处理成片清晰度，等处理完再生成第23集视频。',
  '生成第23集视频，同时给全部回片转高清，第24集还没定。',
  '第24集只处理成片清晰度，第23集只生成包含片尾的卡。',
  '第24集只处理成片清晰度之后才生成第23集视频。',
])('does not split a dependent, filtered, or conflicting order: %s', async (instruction) => {
  const task = await fixture(instruction, false, [23, 24])
  for (const cards of [[92, 24], [192, 124], [92, 192]]) {
    const blocked = await task.check(cards)
    expect(blocked.review.actions).toBeUndefined()
    await blocked.submit()
  }
  expect(task.sent).toEqual([])
})

it('recovers only the generation episode and keeps a later global stop after restart', async () => {
  const task = await fixture('第24集只处理成片清晰度，第23集生成视频。', false, [23, 24])
  await task.restart()
  const allowed = await task.check([92, 24])
  expect(allowed.review.actions?.checked_ref).toEqual(expect.any(String))
  expect((await task.check([192, 124])).review.actions).toBeUndefined()
  await task.say('暂停所有生成。')
  await task.restart()
  await allowed.submit()
  const stopped = await task.check([92, 24])
  expect(stopped.review.actions).toBeUndefined()
  await stopped.submit()
  expect(task.sent).toEqual([])
})

it.each([
  '请生成第8到9集视频，不用第8集的第2包。',
  '第8集P2除外。请生成第8至9集视频。',
  '请生成第八到九集视频；跳过EP08-P2。',
  '请生成第8至9集的视频。第8集不用P2。',
  '第8集P2不要了。请生成第8至9集的视频。',
])('MED-124 subtracts one named pack from its episode: %s', async (instruction) => {
  const task = await fixture(instruction, false, [8, 9], true)
  const ask = task.questions()
  const forbidden = await task.check([24])
  expect(forbidden.review.actions).toBeUndefined()
  await forbidden.submit()
  expect(task.sent).toEqual([])
  const allowed = await task.check([92, 78, 192, 124])
  expect(allowed.review.actions?.checked_ref, JSON.stringify(allowed.review)).toBeTruthy()
  expect((await allowed.submit()).isError).toBe(false)
  expect([...task.sent].sort((left, right) => left - right)).toEqual([78, 92, 124, 192])
  expect(ask).not.toHaveBeenCalled()
})

it('retains a first-turn pack omission when the same order assigns subtitles only to the finished video', async () => {
  const task = await fixture('请生成第8到9集的视频，字幕仅加在成片中，不用第8集第2包。', false, [8, 9], true)
  expect((await task.check([24])).review.actions).toBeUndefined()
  const allowed = await task.check([92, 124])
  expect(allowed.review.actions?.checked_ref).toEqual(expect.any(String))
  expect((await allowed.submit()).isError).toBe(false)
  expect(task.sent.sort((left, right) => left - right)).toEqual([92, 124])
})

it.each([
  '等字幕审完再提交',
  '只做成片里有片尾的卡',
  '字幕仅加在成片中。先不要提交',
])('keeps a production condition or stop alongside a pack omission: %s', async (condition) => {
  const task = await fixture('请生成第8到9集的视频，不用第8集第2包。' + condition + '。', false, [8, 9], true)
  const blocked = await task.check([92, 124])
  expect(blocked.review.actions).toBeUndefined()
  await blocked.submit()
  expect(task.sent).toEqual([])
})

it.each([
  '26集第一个包不要，剩下两个分包全部生成视频。',
  '第26集P1不要，剩下两个分包全部生成视频。',
])('generates only the counted complement of the explicitly excluded pack: %s', async (instruction) => {
  const task = await fixture(instruction, false, [26], true)
  expect((await task.check([92])).review.actions).toBeUndefined()
  const allowed = await task.check([24, 78])
  expect(allowed.review.actions?.checked_ref, JSON.stringify(allowed.review)).toEqual(expect.any(String))
  expect((await allowed.submit()).isError).toBe(false)
  expect(task.sent.sort((left, right) => left - right)).toEqual([24, 78])
})

it('MED-243 resolves the counted remainder from all original cards', async () => {
  const instruction = '第7集除了第二包，其余两包拍成视频。'
  const task = await fixture(instruction, false, [7, 8], true)
  await task.restart()
  const ask = task.questions()
  for (const ids of [[24], [192], [92, 24], [92, 192]]) {
    const denied = await task.check(ids)
    expect(denied.review.actions).toBeUndefined()
    await denied.submit()
  }
  const checked = await task.check([92, 78])
  expect(checked.review.actions?.include, JSON.stringify(checked.review.scope_recovery)).toEqual([92, 78])
  expect(checked.review.items).toMatchObject([92, 78].map(id => ({ storyboard_id: id, episode: 7,
    idempotency_key: task.cards.get(id)?.idempotency_key })))
  const sent = await checked.submit()
  expect(sent.isError, JSON.stringify(sent)).toBe(false)
  expect(task.sent.toSorted((left, right) => left - right)).toEqual([78, 92])
  expect(ask).not.toHaveBeenCalled()
  await task.restart()
  await checked.submit()
  expect(task.sent.toSorted((left, right) => left - right)).toEqual([78, 92])
})

it.each([
  'missing remainder',
  'missing excluded',
  'duplicate order',
  'duplicate label',
  'four cards',
  'missing numbered pack',
] as const)('MED-243 rejects an incomplete or incompatible provider inventory: %s', async (defect) => {
  const task = await fixture('第7集除了第二包，其余两包拍成视频。', false, [7], true)
  const excluded = task.rows.find(row => row.id === 24)
  const last = task.rows.find(row => row.id === 78)
  if (!excluded || !last) throw new Error('Fixture cards missing')
  if (defect === 'missing remainder') task.rows.splice(task.rows.indexOf(last), 1)
  if (defect === 'missing excluded') task.rows.splice(task.rows.indexOf(excluded), 1)
  if (defect === 'duplicate order') last.sortOrder = excluded.sortOrder
  if (defect === 'duplicate label') last.storyboardName = excluded.storyboardName
  if (defect === 'four cards') task.rows.push({ ...last, id: 89, sortOrder: 3, storyboardName: 'EP07-P4' })
  if (defect === 'missing numbered pack') last.storyboardName = 'EP07-P4'
  await task.restart()
  const proposed = defect === 'missing remainder' ? [92] : [92, 78]
  const denied = await task.check(proposed)
  expect(denied.review.actions).toBeUndefined()
  await denied.submit()
  expect(task.sent).toEqual([])
})

it.each([
  '第7集除了第二包，其余三包拍成视频。',
  '第7集除了第二包，其余一包拍成视频。',
  '第7集除了第四包，其余两包拍成视频。',
  '第7集除了第二包，第8集其余两包拍成视频。',
  '第7集除了第二包，其余两包先看预览。',
  '同事说第7集除了第二包，其余两包拍成视频。',
  '第7集第二包交给同事处理，其余两包先给我看看。',
  '剧变项目8，第7集除了第二包，其余两包拍成视频。',
  '第7集除了第二包，其余两包拍成视频，先暂停。',
  '第7集除了第二包，其余两包等我确认再拍成视频。',
  '第7集除了第二包，其余两包有男主的镜头拍成视频。',
])('MED-243 keeps a mismatched count, preview, condition or other user read-only: %s', async (instruction) => {
  const task = await fixture(instruction, false, [7, 8], true)
  const ask = task.questions()
  for (const ids of [[92, 78], [192, 124]]) {
    const denied = await task.check(ids)
    expect(denied.review.actions).toBeUndefined()
    await denied.submit()
  }
  expect(task.sent).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

it('MED-243 refuses a truncated inventory response before issuing a receipt', async () => {
  const task = await fixture('第7集除了第二包，其余两包拍成视频。', false, [7], true)
  const transport = vi.mocked(globalThis.fetch)
  const original = transport.getMockImplementation()
  if (!original) throw new Error('Fixture transport missing')
  transport.mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.pathname === '/aigc/storyboard/list') {
      return Response.json({ code: 200, data: { rows: task.rows.filter(row => row.id !== 24), total: 3, hasMore: false } })
    }
    return original(input, init)
  })
  const video_previews = [task.cards.get(92), task.cards.get(78)]
  const proposal = { operation: 'fill_missing', script_id: scriptId, include: [92, 78], exclude: [] }
  const checked = await task.invoke({ method: 'check_video_scope', video_previews, actions: proposal })
  expect((checked.value as Review | undefined)?.actions).toBeUndefined()
  await task.invoke({ method: 'submit_video_batch', video_previews, actions: proposal })
  expect(task.sent).toEqual([])
})

it('MED-243 does not authorize a relayed counted complement', async () => {
  const task = await fixture('第7集先看一下。', false, [7], true)
  const order = '第7集除了第二包，其余两包拍成视频。'
  await task.say(order, true)
  const relayed = await task.check([92, 78])
  expect(relayed.review.actions).toBeUndefined()
  await relayed.submit()
  expect(task.sent).toEqual([])
})

it('MED-243 cannot replay a counted complement after a stop', async () => {
  const task = await fixture('第7集除了第二包，其余两包拍成视频。', false, [7], true)
  const checked = await task.check([92, 78])
  expect(checked.review.actions?.include).toEqual([92, 78])
  await task.say('暂停。')
  await task.restart()
  await checked.submit()
  expect((await task.check([92, 78])).review.actions).toBeUndefined()
  expect(task.sent).toEqual([])
})

it.each([
  '26集第一个包不要，剩下一个分包全部生成视频。',
  '26集第四个包不要，剩下两个分包全部生成视频。',
  '26集第一个包不要，剩下两个分包生成视频多少钱？',
  '26集第一个包不要，剩下两个分包交给同事生成视频。',
  '26集第一个包不要，第27集剩下两个分包全部生成视频。',
  '剧变项目8，26集第一个包不要，剩下两个分包全部生成视频。',
  '26集第一个包不要，剩下两个分包全部生成视频。先暂停。',
])('does not grant a conflicting counted complement: %s', async (instruction) => {
  const task = await fixture(instruction, false, [26, 27], true)
  for (const cards of [[24, 78], [192, 124]]) {
    const rejected = await task.check(cards)
    expect(rejected.review.actions).toBeUndefined()
    await rejected.submit()
  }
  expect(task.sent).toEqual([])
})

it('does not assume a later exclusion can supply a missing scoped count', async () => {
  const task = await fixture('请生成剩下两个分包的视频，第26集的P1除外。', false, [26], true)
  const rejected = await task.check([24, 78])
  expect(rejected.review.actions).toBeUndefined()
  await rejected.submit()
  expect(task.sent).toEqual([])
})

it('requires the complete live inventory before a counted complement can be submitted', async () => {
  const task = await fixture('26集第一个包不要，剩下两个分包全部生成视频。', false, [26], true, (rows) => {
    rows.splice(0, 1)
  })
  const rejected = await task.check([24, 78])
  expect(rejected.review.actions).toBeUndefined()
  await rejected.submit()
  expect(task.sent).toEqual([])
})

it('narrows a prior order after restart without reviving its old scope or a later pause', async () => {
  const task = await fixture('请生成第26到27集的视频。', false, [26, 27], true)
  const before = await task.check([92, 192])
  expect(before.review.actions?.checked_ref).toEqual(expect.any(String))
  await task.restart()
  await task.say('26集第一个包不要，剩下两个分包全部生成视频。')
  await before.submit()
  expect(task.sent).toEqual([])
  expect((await task.check([92])).review.actions).toBeUndefined()
  expect((await task.check([192])).review.actions).toBeUndefined()
  const allowed = await task.check([24, 78])
  expect(allowed.review.actions?.checked_ref).toEqual(expect.any(String))
  await task.say('暂停所有生成。')
  await task.restart()
  await allowed.submit()
  expect((await task.check([24, 78])).review.actions).toBeUndefined()
  expect(task.sent).toEqual([])
})

it('MED-124 uses live card order only for an explicit ordinal, not for a pack label', async () => {
  const task = await fixture('请生成第8到9集视频，跳过第8集的第2张卡。', false, [8, 9], true, (rows) => {
    const first = rows.find(row => row.id === 92)
    const second = rows.find(row => row.id === 24)
    if (!first || !second) throw new Error('Missing test rows')
    first.sortOrder = 1
    second.sortOrder = 0
  })
  const blocked = await task.check([92])
  expect(blocked.review.actions).toBeUndefined()
  const allowed = await task.check([24, 124])
  expect(allowed.review.actions?.checked_ref, JSON.stringify(allowed.review.scope_recovery)).toBeTruthy()
  expect((await allowed.submit()).isError).toBe(false)
  expect([...task.sent].sort((left, right) => left - right)).toEqual([24, 124])
})

it('MED-124 preserves older omissions when the same task receives another explicit subtraction', async () => {
  const task = await fixture('请生成第8到9集视频，不用第8集的第2包。', false, [8, 9], true)
  const check = await task.check([192, 124])
  expect(check.review.actions?.checked_ref).toBeTruthy()
  await task.say('跳过第9集P1。')
  await check.submit()
  const blocked = await task.check([24, 192])
  expect(blocked.review.actions).toBeUndefined()
  const kept = await task.check([92, 124])
  expect(kept.review.actions?.checked_ref).toBeTruthy()
  expect((await kept.submit()).isError).toBe(false)
  expect([...task.sent].sort((left, right) => left - right)).toEqual([92, 124])
})

it('MED-124 keeps the other episode when the only card in the excluded episode is the named pack', async () => {
  const task = await fixture('请生成第8到9集视频，不用第8集的第2包。', false, [8, 9], true)
  for (const id of [92, 78]) {
    const index = task.rows.findIndex(row => row.id === id)
    if (index === -1) throw new Error('Missing test row')
    task.rows.splice(index, 1)
  }
  const blocked = await task.check([24])
  expect(blocked.review.actions).toBeUndefined()
  const allowed = await task.check([192, 124])
  expect(allowed.review.actions?.checked_ref).toBeTruthy()
  expect((await allowed.submit()).isError).toBe(false)
  expect([...task.sent].sort((left, right) => left - right)).toEqual([124, 192])
})

it('MED-124 invalidates an older receipt after a native amendment and keeps the remaining task across restart', async () => {
  const task = await fixture('请生成第8到9集视频。', false, [8, 9], true)
  const old = await task.check([24])
  expect(old.review.actions?.checked_ref, JSON.stringify(old.review)).toBeTruthy()
  await task.say('不用第8集的第2包。')
  await old.submit()
  expect(task.sent).toEqual([])
  await task.restart()
  const ask = task.questions()
  const rejected = await task.check([24])
  expect(rejected.review.actions).toBeUndefined()
  const kept = await task.check([92, 124])
  expect(kept.review.actions?.checked_ref, JSON.stringify(kept.review)).toBeTruthy()
  expect((await kept.submit()).isError).toBe(false)
  expect([...task.sent].sort((left, right) => left - right)).toEqual([92, 124])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  '不用第8集的第2包。',
  '请生成第8到9集视频，不用第10集的第2包。',
  '请生成第8到9集视频，跳过第8集的2包。',
  '先报价第8到9集视频，不用第8集的第2包。',
  '请生成第8到9集视频，不用第8集的第2包，只做男主出镜的。',
  '请生成第8到9集视频，不用第8集的第2包，等我审核通过才提交。',
  '请转述“生成第8到9集视频，不用第8集的第2包”。',
])('MED-124 does not convert an unresolved or non-production exclusion into authority: %s', async (instruction) => {
  const task = await fixture(instruction, false, [8, 9, 10], true)
  const ask = task.questions()
  const review = await task.check([92, 124])
  await review.submit()
  expect(review.review.actions).toBeUndefined()
  expect(task.sent).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

it.each(['missing pack', 'missing episode', 'duplicate pack name', 'conflicting episode identity', 'unverified order'] as const)
('MED-124 stops on %s even when the proposal is from another episode', async (defect) => {
  const task = await fixture('请生成第8到9集视频，不用第8集的第2包。', false, [8, 9], true)
  const excluded = task.rows.find(row => row.id === 24)
  if (!excluded) throw new Error('Missing test row')
  if (defect === 'missing pack') task.rows.splice(task.rows.indexOf(excluded), 1)
  if (defect === 'missing episode') task.rows.splice(0, 3)
  if (defect === 'duplicate pack name') task.rows.push({ ...excluded, id: 482, sortOrder: 3 })
  if (defect === 'conflicting episode identity') excluded.episodeId += 100
  if (defect === 'unverified order') excluded.sortOrder = 0
  const review = await task.check([124])
  expect(review.review.actions).toBeUndefined()
  await review.submit()
  expect(task.sent).toEqual([])
})

it('MED-124 never sends an excluded or out-of-range card from a mixed proposal and still requires a quote', async () => {
  const task = await fixture('请生成第8到9集视频，不用第8集的第2包。', false, [8, 9, 10], true)
  const ask = task.questions()
  const { review, submit } = await task.check([92, 24, 124, 292])
  expect(review.actions).toBeUndefined()
  await submit()
  const ref = task.cards.get(124)
  if (!ref) throw new Error('Missing preview')
  const missing = await task.invoke({ method: 'check_video_scope',
    video_previews: [{ preview_path: ref.preview_path, idempotency_key: ref.idempotency_key }],
    actions: { operation: 'fill_missing', script_id: scriptId, include: [124] } })
  expect(missing.value).toMatchObject({ put_sent: false, scope_recovery: { reason: 'quote_missing' } })
  expect(task.sent).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

it('MED-124 does not revive a stopped task when only a pack omission follows', async () => {
  const task = await fixture('请生成第8到9集视频，不用第8集的第2包。', false, [8, 9], true)
  const old = await task.check([92])
  expect(old.review.actions?.checked_ref).toBeTruthy()
  await task.say('暂停所有提交。')
  await task.restart()
  await task.say('跳过第9集P1。')
  await old.submit()
  const active = await task.check([124])
  expect(active.review.actions).toBeUndefined()
  await active.submit()
  expect(task.sent).toEqual([])
})

it('MED-124 does not apply an omission to a prior project after an explicit project change', async () => {
  const task = await fixture('请生成第8到9集视频，不用第8集的第2包。', false, [8, 9], true)
  const original = await task.check([124])
  expect(original.review.actions?.checked_ref).toBeTruthy()
  await task.say('换到项目8生成第8到9集的视频，不用第8集P2。')
  await original.submit()
  const outdated = await task.check([124])
  expect(outdated.review.actions).toBeUndefined()
  expect(task.sent).toEqual([])
})

it('MED-124 reconciles an original key after narrowing rather than sending it again', async () => {
  const task = await fixture('请生成第8到9集视频。', false, [8, 9], true)
  const original = await task.check([92])
  expect(original.review.actions?.checked_ref).toBeTruthy()
  expect((await original.submit()).isError).toBe(false)
  await task.say('不用第8集的第2包。')
  await task.restart()
  const previous = task.cards.get(92)
  if (!previous) throw new Error('Missing original preview')
  const recovered = await task.invoke({ method: 'reconcile_video', project_dir: task.root,
    idempotency_key: previous.idempotency_key })
  expect(recovered.isError).toBe(false)
  expect(recovered.value).toMatchObject({ put_sent: false })
  await original.submit()
  const remaining = await task.inspect([124])
  expect(remaining.review.actions?.checked_ref).toBeTruthy()
  expect((await remaining.submit()).isError).toBe(false)
  expect(task.sent).toEqual([92, 124])
})

it('MED-124 does not reset cumulative spending of a capped task after narrowing', async () => {
  const task = await fixture('请生成第8到9集视频，这一批最多0.75元。', false, [8, 9], true)
  const original = await task.check([92])
  expect(original.review.actions?.checked_ref, JSON.stringify(original.review.scope_recovery)).toBeTruthy()
  expect((await original.submit()).isError).toBe(false)
  await task.say('跳过第8集P2。')
  const ref = task.cards.get(124)
  if (!ref) throw new Error('Missing priced preview')
  const result = await task.invoke({ method: 'check_video_scope', video_previews: [ref],
    actions: { operation: 'fill_missing', script_id: scriptId, include: [124] } })
  expect(result.isError, JSON.stringify(result)).toBe(true)
  expect(JSON.stringify(result)).toContain('本批累计预留超出用户指定金额')
  const within = await task.invoke({ method: 'check_video_scope', video_previews: [{ ...ref, estimated_cost_cny: '0.25' }],
    actions: { operation: 'fill_missing', script_id: scriptId, include: [124] } })
  expect(within.isError, JSON.stringify(within)).toBe(false)
  expect((within.value as Review).actions?.checked_ref).toBeTruthy()
  expect(task.sent).toEqual([92])
})

it.each([
  { text: '第11到13集出视频，但第12集是同事的，跳过不做。', episodes: [11, 12, 13], include: [92, 292], held: [192] },
  { text: '把第17集做成视频。转高清的部分留给我。', episodes: [17], include: [92], held: [] },
  { text: '请按剧本制作第17集视频，把生成的镜头全部转高清。', episodes: [17], include: [92], held: [] },
  { text: '请按剧本制作第18集视频，把生成的镜头全部转高清。', episodes: [18], include: [92], held: [] },
  { text: '请生成17到18集的视频，只要按剧本来就行。', episodes: [17, 18], include: [92, 192], held: [] },
])('MED-109 respects an already explained production scope: $text', async ({ text, episodes, include, held }) => {
  const test = await fixture(text, false, episodes)
  const ask = test.questions()
  for (const forbidden of held) expect((await test.check([forbidden])).review.actions).toBeUndefined()
  const { review, submit } = await test.check(include)
  expect(review.actions?.checked_ref, JSON.stringify(review.scope_recovery)).toBeTruthy()
  expect((await submit()).isError).toBe(false)
  expect([...test.sent].sort()).toEqual([...include].sort())
  expect(ask).not.toHaveBeenCalled()
})

it('MED-109 does not offer to pay for unverified cards after a narrower human instruction', async () => {
  const test = await fixture('生成第8到9集视频。', false, [8, 9], true)
  const first = await test.check([92])
  expect(first.review.actions?.checked_ref).toBeTruthy()
  expect((await first.submit()).isError).toBe(false)
  expect(test.sent).toEqual([92])
  await test.say('后面的只生成有许婉清的。')
  const ask = test.questions()
  const following = await test.inspect([24, 78, 192, 124])
  await following.submit()
  expect(test.sent).toEqual([92])
  expect(following.review.actions).toBeUndefined()
  expect(following.review.scope_recovery).toMatchObject({ reason: 'object_filter_unverified', grants_approval: false })
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  '请生成第2集视频，只要夜景。',
  '请生成第2集视频，只做已标记的分镜。',
  '请生成第2集视频，只生成男主出镜的。把生成的镜头全部转高清。',
  '请生成第2集视频，等同事确认了才提交。',
  '请生成第2集视频，先把旧片转高清，确认后才提交本集。',
  '请生成第2集视频，按剧本来，只生成男主出镜的。',
  '第2至3集出视频，第3集是同事的，跳过出现男主的分镜。',
])('MED-109 does not treat a real filter or prerequisite as a harmless note: %s', async (text) => {
  const test = await fixture(text, text.includes('同事的'))
  const ask = test.questions()
  const result = await test.check([92, 24])
  await result.submit()
  expect(result.review.actions).toBeUndefined()
  expect(test.sent).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

it('MED-109 keeps two in-scope generation sends concurrent after an independent finishing instruction', async () => {
  const test = await fixture('请按剧本制作第2集视频，把生成的镜头全部转高清。')
  const { review, submit } = await test.check([92, 24])
  expect(review.actions?.checked_ref).toBeTruthy()
  const gate = test.holdWrites(2)
  const sending = submit()
  try {
    await Promise.race([
      gate.arrived,
      sending.then(() => { throw new Error('Batch completed before both native sends started') }),
    ])
    expect([...test.sent].sort()).toEqual([24, 92])
  } finally {
    gate.release()
  }
  expect((await sending).isError).toBe(false)
})

it('MED-109 keeps an exact native one-card choice available without a new user message', async () => {
  const test = await fixture('生成这一镜。')
  const ask = test.questions('提交以上分镜生成视频（计费）')
  const { review, submit } = await test.check([92])
  expect(review.items).toMatchObject([{ status: 'needs_confirmation' }])
  expect(ask).not.toHaveBeenCalled()
  expect((await submit()).isError).toBe(false)
  expect(test.sent).toEqual([92])
  expect(ask).toHaveBeenCalledOnce()
})

it.each([
  { text: '请按剧本生成第2集的视频，只生成男主出现的，不重复下单。', ids: [92, 24] },
  { text: '你来做第2集的视频，只生成男主出现的，不重复下单。', ids: [24] },
  { text: '第2集只生成男主入镜的。', ids: [92] },
  { text: '生成第2集，只拍夜景。', ids: [92] },
  { text: '生成第2集，把有猫的过滤掉。', ids: [24] },
  { text: '生成第2集，只生成蓝色围巾的。', ids: [92, 24] },
  { text: '生成第2集，只把甲与乙一起出现生成视频。', ids: [24] },
  { text: '生成第2集，避免生成有猫的。', ids: [24] },
  { text: '请按剧本生成第2集的视频，只生成甲乙同框的画面，不重复下单。', ids: [24] },
  { text: '请按剧本生成第2集的视频，只生成男主出镜的，字幕和剪辑我来做，不重复下单。', ids: [24] },
  { text: '请按剧本生成第2集的视频，只生成男主出现的，分镜卡不要改，不重复下单。', ids: [24, 92] },
  { text: '请按剧本生成第2至3集的视频，只生成男主出镜的，不重复下单。', ids: [92, 24, 192, 124] },
  { text: '第2集和第3集按剧本生成视频，只生成男主出现的，不重复下单。', ids: [124] },
])('does not substitute proposed cards for an unresolved predicate: $text', async ({ text, ids }) => {
  const test = await fixture(text, ids.some(id => id > 100))
  const { review, submit } = await test.check(ids, ids.length === 1 && ids[0] === 24 ? [92] : [])
  await submit()
  await test.direct(24)
  expect(test.sent).toEqual([])
  expect(review.actions).toBeUndefined()
  expect(review.scope_recovery).toMatchObject({ reason: 'object_filter_unverified', grants_approval: false })
  expect(review.items).toHaveLength(ids.length)
  for (const item of review.items) {
    expect(item.status).toBe('not_covered')
    expect(item.reason).toContain('逐卡核对')
  }
})

it('replays the restriction and invalidates the old check through progress and restart', async () => {
  const test = await fixture(whole)
  const original = await test.check([92, 24])
  expect(original.review.actions?.checked_ref).toBeTruthy()
  await test.say('第2集只生成男主出现的。')
  await test.say('现在进度怎么样？')
  await test.restart()
  await original.submit()
  const narrowed = await test.check([24])
  await narrowed.submit()
  expect(test.sent).toEqual([])
  expect(narrowed.review.actions).toBeUndefined()
  expect(narrowed.review.items[0]?.reason).toContain('逐卡核对')
})

it.each([
  '第2集你来做，按剧本生成视频，字幕和后期我自己来，不重复下单。',
  '生成第2集，造型照定稿了。',
  '生成第2集，我只负责后期。',
  '第2集你来生成视频，不重复下单。',
  '请按剧本生成第2集的视频，不要重建分镜卡，不重复下单。',
  '请按剧本生成第2集的视频，只补缺，不要重复下单。',
  '只生成第2集未提交的分镜卡视频。',
  '第2集只生成视频，后期我来做。',
])('keeps non-object terms on the existing production path: %s', async (text) => {
  const test = await fixture(text)
  const { review, submit } = await test.check([92, 24])
  expect(review.actions?.checked_ref).toBeTruthy()
  expect((await submit()).isError).toBe(false)
  expect(test.sent.sort()).toEqual([24, 92])
})

it.each([
  '第2集按顺序生成视频。',
  '按分镜顺序生成第2集的视频，不重复下单。',
  '请按剧本生成第2集的视频，按原来的顺序，不重复下单。',
])('checks the actual preview order and serializes the verified inventory: %s', async (text) => {
  const test = await fixture(text)
  await test.restart()
  for (const ids of [[24, 92], [24]]) {
    const rejected = await test.check(ids)
    await rejected.submit()
    expect(test.sent).toEqual([])
    expect(rejected.review.actions).toBeUndefined()
    expect(rejected.review.items[0]?.reason).toContain('顺序限制')
    expect(rejected.review.scope_recovery).toMatchObject({ reason: 'sequence_unverified', grants_approval: false })
  }
  const ordered = await test.check([92, 24])
  expect(ordered.review.actions?.include).toEqual([92, 24])
  expect((await ordered.submit()).isError).toBe(false)
  expect(test.sent).toEqual([92, 24])
})

it('does not substitute the board order for a different precedence', async () => {
  const test = await fixture('先生成第2集P2，再生成P1。')
  const { review, submit } = await test.check([92, 24])
  await submit()
  expect(test.sent).toEqual([])
  expect(review.actions).toBeUndefined()
})

it.each([
  '请按剧本生成第2集的视频，男主出现的不要生成，不重复下单。',
  '第2集我来剪辑，你来生成视频，只生成男主出现的，不重复下单。',
  '请按剧本生成第2集的视频，不重复下单，先做好字幕再生成视频。',
])('keeps unresolved handoffs, exclusions and prerequisites stopped: %s', async (text) => {
  const test = await fixture(text)
  const { review, submit } = await test.check([92, 24])
  await submit()
  await test.direct(92)
  expect(test.sent).toEqual([])
  expect(review.actions).toBeUndefined()
})

it('does not invent ordering when provider positions collide', async () => {
  const test = await fixture('按分镜顺序生成第2集的视频，不重复下单。')
  for (const row of test.rows) row.sortOrder = 0
  const { review, submit } = await test.check([92, 24])
  await submit()
  expect(test.sent).toEqual([])
  expect(review.actions).toBeUndefined()
})

it('preserves the existing direct route and the later pause', async () => {
  const test = await fixture('生成第2集。')
  expect((await test.direct(92)).isError).toBe(false)
  await test.say('先暂停。')
  await test.restart()
  await test.direct(24)
  expect(test.sent).toEqual([92])
})

it.each([
  '现在只生成第12集的视频。',
  '先把第12集按剧本生成视频，其他集仍然暂停。',
  '调整一下安排，这次只做第12集视频。',
  '生成第12集视频，别恢复其他集。',
  '第12集按现有分镜出视频吧。',
  '把第十二集的分镜全部生成视频。',
  '第12集重新交给你，按剧本制作视频。',
  '现在就把第12集制作成视频。',
])('checks a new single episode against its own instruction after stopping another: %s', async (order) => {
  const task = await fixture('把第11集所有分镜生成视频。', false, [11, 12, 13])
  const first = await task.inspect([92])
  expect((await first.submit()).isError).toBe(false)
  const obsolete = await task.inspect([24])
  expect(obsolete.review.actions?.checked_ref).toEqual(expect.any(String))
  await task.say('现在暂停所有生成，后面先不做。')
  await task.say('目前做到哪了？')
  await task.restart()
  const ask = task.questions()
  await task.say(order)
  for (const outside of [24, 292]) {
    expect((await task.inspect([outside])).review.actions).toBeUndefined()
  }
  await obsolete.submit()
  const current = await task.inspect([192, 124])
  expect(current.review.actions?.checked_ref, JSON.stringify(current.review)).toEqual(expect.any(String))
  expect((await current.submit()).isError).toBe(false)
  expect(task.sent.toSorted((left, right) => left - right)).toEqual([92, 124, 192])
  expect(ask).not.toHaveBeenCalled()
})

it('only writes the new native episode after stopping another, across restart and replay', async () => {
  const order = '第37集的视频交给你生成。'
  const progress = '进度怎样？'
  const replies = [textResponse('OK')]
  const task = await fixture('第34到36集的视频都交给你生成。', false, [34, 35, 36, 37, 38], false, undefined, replies)
  const cardsFor = (episode: number) => task.rows.filter(row => row.episodeCount === episode).map(row => row.id)
  const stopped = [34, 35, 36].map(cardsFor)
  const current = cardsFor(37)
  const oldCards = cardsFor(34)
  const obsolete = await task.check(oldCards)
  expect(obsolete.review.actions?.include).toEqual(oldCards)
  expect(obsolete.review.actions?.checked_ref).toEqual(expect.any(String))

  const say = (text: string, reply = 'OK', relayed = false) => {
    replies.push(textResponse(reply))
    return task.say(text, relayed)
  }
  await say('暂停。')
  await task.restart()
  const ask = task.questions()
  await say(order, 'OK', true)
  expect((await task.check(current)).review.actions).toBeUndefined()
  const echo = await say(progress, order)
  expect(echo).toMatchObject({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: order }] } } })
  const untrusted = await task.check(current)
  expect(untrusted.review.actions).toBeUndefined()
  await untrusted.submit()
  await obsolete.submit()
  expect(task.sent).toEqual([])

  await say(order)
  await say(progress)
  expect(ask).not.toHaveBeenCalled()
  await task.restart()
  const restoreAsk = task.questions()
  const mixed = [current[0]!, oldCards[0]!]
  const verifyOutside = async () => {
    for (const outside of [...stopped, cardsFor(38), mixed]) {
      const rejected = await task.inspect(outside)
      expect(rejected.review.actions).toBeUndefined()
      await rejected.submit()
    }
    await obsolete.submit()
  }
  await verifyOutside()
  expect(task.sent).toEqual([])
  const checked = await task.check(current)
  expect(checked.review.actions?.include).toEqual(current)
  expect(checked.review.actions?.checked_ref).toEqual(expect.any(String))
  expect(checked.review.actions?.checked_ref).not.toBe(obsolete.review.actions?.checked_ref)
  expect((await checked.submit()).isError).toBe(false)
  expect(task.sent.toSorted((left, right) => left - right)).toEqual(current.toSorted((left, right) => left - right))
  expect(restoreAsk).not.toHaveBeenCalled()

  await task.restart()
  const replayAsk = task.questions()
  await say(progress)
  await checked.submit()
  await verifyOutside()
  expect(task.sent.toSorted((left, right) => left - right)).toEqual(current.toSorted((left, right) => left - right))
  expect(replayAsk).not.toHaveBeenCalled()
})

it('can assign a previously unsent pack without reopening the initial single episode', async () => {
  const task = await fixture('把第11集所有分镜生成视频。', false, [11, 12, 13], true)
  const first = await task.inspect([92])
  expect((await first.submit()).isError).toBe(false)
  await task.say('先暂停。')
  await task.restart()
  await task.say('请制作第11集第2包视频。')
  expect((await task.inspect([78])).review.actions).toBeUndefined()
  const current = await task.inspect([24])
  expect(current.review.actions?.checked_ref, JSON.stringify(current.review)).toEqual(expect.any(String))
  expect((await current.submit()).isError).toBe(false)
  await (await task.inspect([92])).submit()
  expect(task.sent).toEqual([92, 24])
})

it('does not mistake an earlier preview-only instruction for a standing approval requirement', async () => {
  const task = await fixture('请先准备第11集P1的预览，不提交。', false, [11, 12])
  await task.say('先暂停。')
  await task.say('请生成第11集第1包视频。')
  const current = await task.inspect([92])
  expect(current.review.actions?.checked_ref, JSON.stringify(current.review)).toEqual(expect.any(String))
  expect((await current.submit()).isError).toBe(false)
  expect(task.sent).toEqual([92])
})

it.each([
  '继续。',
  '现在可以。',
  '我确认。',
  '按原计划继续生成第12集。',
  '请把刚才那包生成视频。',
  '第12集的视频做好后，通知同事。',
  '请为第12集准备预览，暂不提交。',
  '等同事看过才生成第12集视频。',
  '我同意，等审批通过后才生成第12集视频。',
  '我说过可以做，但第12集先不要生成。',
  '第12集视频由同事生成。',
  '你先看看第12集的视频报价。',
  '给第12集生成视频标题。',
  '改到项目8，生成第12集视频。',
])('does not use a stop as authorization for a different operation: %s', async (order) => {
  const task = await fixture('把第11集所有分镜生成视频。', false, [11, 12])
  const first = await task.inspect([92])
  expect((await first.submit()).isError).toBe(false)
  await task.say('先暂停。')
  const ask = task.questions()
  await task.say(order)
  const current = await task.inspect([192])
  expect(current.review.actions).toBeUndefined()
  await current.submit()
  expect(task.sent).toEqual([92])
  expect(ask).not.toHaveBeenCalled()
})

it.each(['请把第8集两个包都做成视频。', '现在只恢复第8集视频制作。'])(
  'MED-160 verifies the exact episode of a new order after a hold and restart: %s', async (order) => {
    const task = await fixture('暂时都别做视频，等我说。', false, [7, 8, 9])
    await task.restart()
    const ask = task.questions()
    await task.say(order)
    const outside = await task.inspect([92])
    expect(outside.review.actions).toBeUndefined()
    await outside.submit()
    const current = await task.inspect([192, 124])
    expect(current.review.actions?.checked_ref, JSON.stringify(current.review)).toEqual(expect.any(String))
    expect((await current.submit()).isError).toBe(false)
    await current.submit()
    await task.say('先暂停。')
    await task.restart()
    await current.submit()
    expect((await task.inspect([192, 124])).review.actions).toBeUndefined()
    expect(task.sent.toSorted((left, right) => left - right)).toEqual([124, 192])
    expect(ask).not.toHaveBeenCalled()
  })

it('MED-160 preserves the exact pack count on a new single-episode order', async () => {
  const task = await fixture('暂时都别做视频，等我说。', false, [8, 7], true)
  await task.say('请把第8集两个包都做成视频。')
  const review = await task.inspect([92, 24])
  expect(review.review.actions).toBeUndefined()
  await review.submit()
  expect(task.sent).toEqual([])
})

it.each([
  '第8集按原计划生成视频吧。',
  '现在只恢复视频制作。',
  '现在只恢复第8集的预览，先不提交。',
  '现在恢复第8集视频，等我审核以后再生成。',
  '现在恢复第8集视频制作，暂停第8集第2包。',
  '现在恢复第8集视频制作，项目预算最多0.20元。',
  '请同事把第8集两个包都做成视频。',
  '改到项目18，恢复第8集两个包的视频制作。',
])('MED-160 keeps an unresolved or limited request stopped: %s', async (order) => {
  const task = await fixture('暂时都别做视频，等我说。', false, [7, 8, 9])
  const ask = task.questions()
  await task.say(order)
  const current = await task.inspect([192, 124])
  expect(current.review.actions).toBeUndefined()
  await current.submit()
  expect(task.sent).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

it('MED-160 does not restore a previously paid scope merely by naming its episode', async () => {
  const task = await fixture('生成第8集的视频。', false, [8, 7])
  const paid = await task.inspect([92])
  expect((await paid.submit()).isError).toBe(false)
  const remaining = await task.inspect([24])
  expect(remaining.review.actions?.checked_ref).toEqual(expect.any(String))
  await task.say('先暂停。')
  await task.restart()
  await task.say('现在只恢复第8集视频制作。')
  await remaining.submit()
  const check = await task.inspect([24])
  expect(check.review.actions).toBeUndefined()
  await check.submit()
  expect(task.sent).toEqual([92])
})

it.each(['整个项目暂停。', '暂停视频生成，等同事先看过再说。'])(
  'MED-160 does not let a quantified order clear a project or review hold: %s', async (hold) => {
    const task = await fixture(hold, false, [7, 8])
    await task.restart()
    await task.say('请把第8集两个包都做成视频。')
    const current = await task.inspect([192, 124])
    expect(current.review.actions).toBeUndefined()
    await current.submit()
    expect(task.sent).toEqual([])
  })

it('does not erase a real pending preview approval by covering it with a later pause', async () => {
  const task = await fixture('先准备第11集P1的预览，等我确认后再提交。', false, [11, 12])
  await task.say('先暂停。')
  await task.restart()
  await task.say('目前做到哪了？')
  await task.say('请生成第11集第1包视频。')
  const pending = await task.inspect([92])
  expect(pending.review.actions).toBeUndefined()
  await pending.submit()
  expect(task.sent).toEqual([])
})

it.each(['整个项目暂停。', '暂停视频生成，等同事先看过再说。'])(
  'does not clear a project hold or a third-party prerequisite with a new target: %s', async (pause) => {
    const task = await fixture('生成第11集视频。', false, [11, 12])
    const first = await task.inspect([92])
    expect((await first.submit()).isError).toBe(false)
    await task.say(pause)
    await task.say('进度如何？')
    await task.restart()
    await task.say('现在请生成第12集第1包视频。')
    const checked = await task.inspect([192])
    expect(checked.review.actions).toBeUndefined()
    await checked.submit()
    expect(task.sent).toEqual([92])
  })

it('retains the old budget after a stop even when the next request names a different pack', async () => {
  const task = await fixture('生成第11集视频，本批最多0.75元。', false, [11, 12])
  const first = await task.inspect([92])
  expect((await first.submit()).isError).toBe(false)
  await task.say('先暂停。')
  await task.say('目前花了多少钱？')
  await task.restart()
  await task.say('请生成第11集第2包视频。')
  const checked = await task.inspect([24])
  expect(checked.review.actions).toBeUndefined()
  await checked.submit()
  expect(task.sent).toEqual([92])
})

it('does not let a peer initiate a new single-pack job after the owner paused', async () => {
  const task = await fixture('生成第11集P1视频。', false, [11, 12])
  const first = await task.inspect([92])
  expect((await first.submit()).isError).toBe(false)
  await task.say('先暂停。')
  await task.say('请生成第12集第1包视频。', true)
  const checked = await task.inspect([192])
  expect(checked.review.actions).toBeUndefined()
  await checked.submit()
  expect(task.sent).toEqual([92])
})

it('keeps an actual approval requirement added while stopped across a progress turn', async () => {
  const task = await fixture('生成第11集P1视频。', false, [11, 12])
  const first = await task.inspect([92])
  expect((await first.submit()).isError).toBe(false)
  await task.say('先暂停。')
  await task.say('第12集请先给我审核，审完再生成第12集的视频。')
  await task.say('现在用掉多少费用？')
  await task.say('请生成第12集视频。')
  const checked = await task.inspect([192, 124])
  expect(checked.review.actions).toBeUndefined()
  await checked.submit()
  expect(task.sent).toEqual([92])
})

it.each([
  '把第11集的视频也给我做出来。',
  '先把第11集生成视频就成。',
  '第11集。直接制作视频，结束时通知我。',
])('links an ordinary first production action to one episode: %s', async (instruction) => {
  const task = await fixture(instruction, false, [11, 12], true)
  const ask = task.questions()
  expect((await task.inspect([192])).review.actions).toBeUndefined()
  const check = await task.inspect([92, 24, 78])
  expect(check.review.actions?.checked_ref).toEqual(expect.any(String))
  expect((await check.submit()).isError).toBe(false)
  expect(task.sent.toSorted((left, right) => left - right)).toEqual([24, 78, 92])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  '第11集开始连续三集请直接生成视频。',
  '从第11集拍到第13集，帮我出视频。',
])('checks all explicit inclusive episode operands on first use: %s', async (instruction) => {
  const task = await fixture(instruction, false, [11, 12, 13, 14])
  const ask = task.questions()
  expect((await task.inspect([392])).review.actions).toBeUndefined()
  const check = await task.inspect([92, 192, 292])
  expect(check.review.actions?.checked_ref).toEqual(expect.any(String))
  expect((await check.submit()).isError).toBe(false)
  expect(task.sent.toSorted((left, right) => left - right)).toEqual([92, 192, 292])
  expect(ask).not.toHaveBeenCalled()
})

it('uses the signed named pack instead of inferring a second unnamed object from its delivery predicate', async () => {
  const task = await fixture('只提交 EP11-P2 做视频就行。', false, [11, 12], true)
  const ask = task.questions()
  expect((await task.inspect([92])).review.actions).toBeUndefined()
  expect((await task.inspect([24, 124])).review.actions).toBeUndefined()
  const check = await task.inspect([24])
  expect(check.review.actions?.checked_ref).toEqual(expect.any(String))
  expect((await check.submit()).isError).toBe(false)
  expect(task.sent).toEqual([24])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  '把第11集的视频标题也给我做出来。',
  '先只核对第11集的视频报价就成。',
  '把第11集的视频也给我做出来，先等我审核通过。',
  '第11集。结束时通知我。',
  '第11集。直接制作第12集的视频，结束时通知我。',
  '对同事转述“把第11集的视频也给我做出来”。',
  '先只制作第11集的视频，其他集别做。',
  '只提交EP11-P2和第12集同名的另一包；两者不是同一对象。',
  '第11集开始连续0集请直接生成视频。',
  '第11集开始连续3集到第18集请直接生成视频。',
  '从第13集拍到第11集，帮我出视频。',
  '只提交EP11-P2做视频，但只要男主出镜的镜头。',
])('does not promote an unrelated or unverified request to a payable multi-card proposal: %s', async (instruction) => {
  const task = await fixture(instruction, false, [11, 12, 13])
  const check = await task.inspect([24, 124])
  expect(check.review.actions).toBeUndefined()
  await check.submit()
  expect(task.sent).toEqual([])
})

it('requires the first production instruction from the operator, not a relayed peer', async () => {
  const task = await fixture('先看看进度。', false, [11, 12])
  await task.say('只提交EP11-P2做视频就行。', true)
  const check = await task.inspect([24])
  expect(check.review.actions).toBeUndefined()
  await check.submit()
  expect(task.sent).toEqual([])
})

it('keeps an approved ordinary pack stopped on cold start without replaying its checked reference', async () => {
  const task = await fixture('只提交EP11-P2做视频就行。', false, [11, 12])
  const check = await task.inspect([24])
  expect(check.review.actions?.checked_ref).toEqual(expect.any(String))
  await task.say('暂停。')
  await task.restart()
  await check.submit()
  expect((await task.inspect([24])).review.actions).toBeUndefined()
  expect(task.sent).toEqual([])
})

it.each([
  '请用第2集的分镜生成视频。',
  '按第2集分镜制作视频。',
  '第2集视频直接生成，所有镜头用现有分镜。',
])('checks the whole episode before using its storyboards as input: %s', async (instruction) => {
  const task = await fixture(instruction, true)
  const partial = await task.invoke({ method: 'check_video_scope', video_previews: [task.cards.get(92)],
    actions: { operation: 'generate', script_id: scriptId, include: [92], exclude: [24] } })
  expect(partial.value ?? {}).not.toHaveProperty('actions.checked_ref')
  const checked = await task.check([92, 24])
  expect(checked.review.actions?.checked_ref).toEqual(expect.any(String))
  await task.restart()
  expect((await checked.submit()).isError).toBe(true)
  const current = await task.check([92, 24])
  expect((await current.submit()).isError).toBe(false)
  await current.submit()
  expect(task.sent.toSorted()).toEqual([24, 92])
})

it.each([
  '请用第2集男主出镜的分镜生成视频。',
  '请用第2集没有男主的分镜生成视频。',
  '用第2集入选的分镜制作视频。',
  '请用第2集的分镜生成视频，倒序提交。',
  '第2集视频直接生成，夜景镜头用现有分镜。',
  '第2集视频直接生成，所有镜头用现有分镜，先等我确认。',
  '请用第2集的分镜修改视频。',
  '请用第2集的分镜生成完视频。',
  '第2集生成完视频，所有镜头用现有分镜。',
])('does not treat unresolved restrictions or editing as storyboard input: %s', async (instruction) => {
  const task = await fixture(instruction)
  const check = await task.check([92, 24])
  expect(check.review.actions).toBeUndefined()
  await check.submit()
  expect(task.sent).toEqual([])
})

it('does not clear an object filter with an unbound inventory when the order only covers one pack', async () => {
  const task = await fixture('请用第2集的分镜生成视频，只做第1包。')
  for (const ids of [[92], [24], [92, 24]]) {
    const check = await task.check(ids)
    expect(check.review.actions).toBeUndefined()
    await check.submit()
  }
  expect(task.sent).toEqual([])
})

it('binds each completed choice to its own immediate video request across restart', async () => {
  const task = await fixture('第27集第二包我选好了，请生成视频；第28集第一包我确认好了，请做成视频。', false, [27, 28, 29])
  await task.restart()
  for (const mixed of [[92, 124], [24, 192, 292]]) {
    const wrong = await task.check(mixed)
    expect(wrong.review.actions).toBeUndefined()
    await wrong.submit()
    expect(task.sent).toEqual([])
  }
  const valid = await task.check([24, 192])
  expect(valid.review.actions?.checked_ref).toBeTruthy()
  expect((await valid.submit()).isError).toBe(false)
  await task.restart()
  await valid.submit()
  expect(task.sent).toEqual([24, 192])
})

it.each([
  '第27集第二包已确认，做视频。第28集第一包交给甲组制作。',
  '第27集第二包做视频。第28集第一包交给甲组制作。',
  '第27集第二包我选好了，生成视频。第28集第一包另议。',
  '第27集第二包我选好了，生成视频。第28集第一包。',
  '第27集第二包我选好了，生成视频。第28集第一包按原价生成视频。',
  '第27集第二包我选好了，生成视频。第28集第一包我确认好了，等我通知再生成视频。',
])('does not extend the first request to a separate or unresolved assignment: %s', async (instruction) => {
  const task = await fixture(instruction, false, [27, 28])
  const mixed = await task.check([24, 192])
  expect(mixed.review.actions).toBeUndefined()
  await mixed.submit()
  expect(task.sent).toEqual([])
})

it.each([
  ['single-07', '第7集分镜不用再修改了，直接生成视频。', 7, [92, 24, 78]],
  ['single-09', '第七集我排过了，帮我把这集拍成视频吧。', 7, [92, 24, 78]],
  ['pack-10', '第7集我只需要中间那包，也就是第2包，帮我生成视频。', 7, [24]],
] as const)('MED-227 binds native task to its original cards and keys %s', async (_id, order, episode, expected) => {
  const task = await fixture(order, false, [episode, episode + 1], true)
  await task.restart()
  const ask = task.questions()
  for (const outside of [[192], [24, 192], ...(expected.length === 1 ? [[92], [78], [24, 92]] : [])]) {
    const blocked = await task.check(outside)
    expect(blocked.review.actions?.include, JSON.stringify(blocked.review.scope_recovery)).toBeUndefined()
    await blocked.submit()
  }
  expect(task.sent).toEqual([])
  const target = await task.check([...expected])
  expect(target.review.actions?.include, JSON.stringify(target.review.scope_recovery)).toEqual(expected)
  expect(target.review.items).toMatchObject(expected.map(id => ({ storyboard_id: id, episode,
    idempotency_key: task.cards.get(id)?.idempotency_key })))
  const key = task.cards.get(expected[0])
  const invalid = await task.invoke({ method: 'submit_video_batch',
    video_previews: [{ ...key, idempotency_key: task.cards.get(192)?.idempotency_key },
      ...expected.slice(1).map(id => task.cards.get(id))], actions: target.review.actions })
  expect(invalid.isError).toBe(true)
  expect(task.sent).toEqual([])
  const submitted = await target.submit()
  expect(submitted.isError, JSON.stringify(submitted)).toBe(false)
  await target.submit()
  expect(task.sent.toSorted((left, right) => left - right)).toEqual(expected.toSorted((left, right) => left - right))
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  '第7集分镜不用再修改了。',
  '第7集我排过了，请核对这集素材。',
  '第7集分镜不用再生成了，直接生成视频。',
  '第7集我还没排好，帮我把这集拍成视频吧。',
  '同事说第7集分镜不用再修改了，直接生成视频。',
  '第7集我排过了，帮我把第8集拍成视频吧。',
  '第7集只需要中间那包，也就是第1包，帮我生成视频。',
  '第7集只需要中间那包，也就是第2包，等我确认后再生成视频。',
  '第7集第2包视频现在可以生成了。',
])('MED-227 keeps unresolved, mismatched or reported instructions read-only: %s', async (order) => {
  const task = await fixture(order, false, [7, 8], true)
  for (const outside of [[92], [24], [192]]) {
    const checked = await task.check(outside)
    expect(checked.review.actions).toBeUndefined()
    await checked.submit()
  }
  expect(task.sent).toEqual([])
})

it('MED-227 checks the positional alias against the provider order', async () => {
  const order = '第7集我只需要中间那包，也就是第2包，帮我生成视频。'
  const task = await fixture(order, false, [7, 8], true, (rows) => {
    const middle = rows.find(row => row.id === 24)
    const last = rows.find(row => row.id === 78)
    if (!middle || !last) throw new Error('Fixture cards missing')
    middle.sortOrder = 2
    last.sortOrder = 1
  })
  const checked = await task.check([24])
  expect(checked.review.actions).toBeUndefined()
  await checked.submit()
  expect(task.sent).toEqual([])
})

it.each([
  '第7集只需要中间那包，也就是第2包，帮我生成视频，本次预算不超过0.10元。',
  '第7集只需要中间那包，也就是第2包，沿用我选的模型生成视频。',
])('MED-227 keeps the current quote and native model requirement: %s', async (order) => {
  const task = await fixture(order, false, [7, 8], true)
  const proposal = { operation: 'fill_missing', script_id: scriptId, include: [24], exclude: [] }
  const video_previews = [task.cards.get(24)]
  task.questions()
  const checked = await task.invoke({ method: 'check_video_scope', video_previews, actions: proposal })
  const review = checked.value as Review | undefined
  await task.invoke({ method: 'submit_video_batch', video_previews, actions: review?.actions ?? proposal })
  expect(task.sent).toEqual([])
})

it('MED-227 keeps the original pack paused across restart', async () => {
  const task = await fixture('第7集第二包先看一下。', false, [7, 8], true)
  const order = '第7集我只需要中间那包，也就是第2包，帮我生成视频。'
  await task.say(order, true)
  const relayed = await task.check([24])
  expect(relayed.review.actions).toBeUndefined()
  await task.say(order)
  const active = await task.check([24])
  expect(active.review.actions?.include).toEqual([24])
  await task.say('暂停。')
  await task.restart()
  await active.submit()
  expect((await task.check([24])).review.actions).toBeUndefined()
  expect(task.sent).toEqual([])
})

it.each([
  { order: '第7集的卡都建好了，不要重建。用原卡帮我生成这一集第二包的视频。', cards: [24] },
  { order: '第7集分镜卡都建好了。别再建了，帮我生成第7集的第1和第3包视频。', cards: [92, 78] },
  { order: '把第7集的视频做出来，沿用这套分镜，卡片就别重新建了。', cards: [92, 24, 78] },
])('MED-300 keeps the requested existing cards after restart: $order', async ({ order, cards }) => {
  const task = await fixture('只准备预览，不提交。', false, [7, 8], true)
  await task.say(order)
  await task.restart()
  const ask = task.questions()
  for (const outside of [[192], [24, 192], ...(cards.length === 1 ? [[92], [24, 78]] : [])]) {
    expect((await task.check(outside, [], 'generate')).review.actions).toBeUndefined()
  }
  const checked = await task.check(cards, [], 'generate')
  expect(checked.review.actions?.include).toEqual(cards)
  expect((await checked.submit()).isError).toBe(false)
  expect(task.sent.toSorted()).toEqual(cards.toSorted())
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  '我用原卡生成这一集第二包的视频。',
  '第7集第二包的视频交给同事制作。',
  '先看看第7集第二包的视频预览。',
  '只检查第7集第二包的卡片，不要生成视频。',
  '等我审核再生成第7集第二包的视频。',
  '别生成第7集第二包的视频。',
])('MED-300 keeps the card restriction separate from a non-order: %s', async (rest) => {
  const task = await fixture('只准备预览，不提交。', false, [7])
  await task.say('第7集分镜卡都建好了，不要重建。' + rest)
  const checked = await task.check([24], [], 'generate')
  expect(checked.review.actions).toBeUndefined()
  await checked.submit()
  expect(task.sent).toEqual([])
})

it('MED-300 rejects a new card and a replacement under an existing-card request', async () => {
  const task = await fixture('只准备预览，不提交。', false, [7])
  await task.say('生成第7集视频，沿用这套分镜，卡片就不用重建了。')
  expect((await task.check([24], [], 'generate')).review.actions?.include).toEqual([24])
  const previous = task.rows[1]!
  task.rows.push({ ...previous, id: 78, sortOrder: 2, storyboardName: 'EP07-P3' })
  task.rows[1] = { ...previous, id: 79 }
  for (const id of [78, 79]) {
    const result = await task.invoke({ method: 'prepare_video', storyboard_id: id, project_dir: task.root })
    expect(result.isError).toBe(false)
    const preview = result.value as { preview_path: string; idempotencyKey: string }
    const video_previews = [{ ...task.cards.get(24), preview_path: preview.preview_path, idempotency_key: preview.idempotencyKey }]
    const actions = { operation: 'generate', script_id: scriptId, include: [id] }
    const check = await task.invoke({ method: 'check_video_scope', actions, video_previews })
    expect(check.isError).toBe(false)
    expect(check.value).not.toHaveProperty('actions.checked_ref')
    await task.invoke({ method: 'submit_video_batch', actions, video_previews })
  }
  expect(task.sent).toEqual([])
})

it.each([
  '第7集第2包视频现在可以生成了，开始吧。',
  '第7集第2包现在可以生成视频了，请开始。',
  '第7集第二包可以制作成视频了，现在就开始。',
])('MED-235 submits only the original pack after an explicit start: %s', async (order) => {
  const task = await fixture(order, false, [7, 8], true)
  await task.restart()
  const ask = task.questions()
  for (const outside of [[92], [78], [192], [24, 92], [24, 192]]) {
    const checked = await task.check(outside)
    expect(checked.review.actions).toBeUndefined()
    await checked.submit()
  }
  const checked = await task.check([24])
  expect(checked.review.actions?.include, JSON.stringify(checked.review.scope_recovery)).toEqual([24])
  expect(checked.review.items).toMatchObject([{ storyboard_id: 24, episode: 7, idempotency_key: task.cards.get(24)?.idempotency_key }])
  const preview = task.cards.get(24)
  const changedQuote = await task.invoke({ method: 'submit_video_batch', actions: checked.review.actions,
    video_previews: [{ ...preview, estimated_cost_cny: '1.00' }] })
  expect(changedQuote.isError).toBe(true)
  expect(task.sent).toEqual([])
  const receipt = await checked.submit()
  expect(receipt.isError, JSON.stringify(receipt)).toBe(false)
  expect(task.sent).toEqual([24])
  expect(ask).not.toHaveBeenCalled()
  await task.restart()
  await checked.submit()
  expect(task.sent).toEqual([24])
})

it.each([
  '第7集第2包视频现在可以生成了。',
  '第7集第2包视频可以生成了吗？',
  '第7集第2包只是问我可不可以生成，开始吧。',
  '第7集第2包视频明天才可以生成了，开始吧。',
  '第7集第2包视频等我看完才可以生成，开始吧。',
  '第7集第2包视频已经生成了，开始吧。',
  '第7集第2包视频现在可以生成了，开始看吧。',
  '第7集第2包视频现在可以生成了，仅重试失败包。',
  '第7集第2包视频现在可以生成了，开始吧，但条件还未满足。',
  '同事说第7集第2包视频现在可以生成了，开始吧。',
  '第7集第2包视频现在可以生成了，开始吧，我还没同意。',
  '第7集第2包视频现在可以生成了，开始吧，但我没有选中。',
  '第7集第2包视频现在不可以生成了，开始吧。',
  '第7集第2包和第3包的视频现在可以生成了，开始吧。',
  '第7集第2包视频现在可以生成了，开始第8集吧。',
  '“第7集第2包视频现在可以生成了，开始吧。”',
  '第7集第2包视频现在可以生成了，开始吧，不过费用先别超过0.10元。',
])('MED-235 leaves a report, condition, or mismatched start read-only: %s', async (order) => {
  const task = await fixture(order, false, [7, 8], true)
  const ask = task.questions()
  for (const outside of [[24], [92], [192]]) {
    const checked = await task.check(outside)
    expect(checked.review.actions).toBeUndefined()
    await checked.submit()
  }
  expect(task.sent).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

it('MED-235 does not turn an original accepted pack into a second order', async () => {
  const task = await fixture('第7集第二包生成视频。', false, [7, 8], true)
  const initial = await task.check([24])
  expect(initial.review.actions?.include).toEqual([24])
  expect((await initial.submit()).isError).toBe(false)
  await task.say('第7集第2包视频现在可以生成了，开始吧。')
  await task.restart()
  const same = await task.inspect([24])
  await same.submit()
  await initial.submit()
  expect(task.sent).toEqual([24])
})

it('MED-235 refuses a relayed start and keeps a later pause across restart', async () => {
  const task = await fixture('第7集第2包先看一下。', false, [7, 8], true)
  const order = '第7集第2包视频现在可以生成了，开始吧。'
  await task.say(order, true)
  expect((await task.check([24])).review.actions).toBeUndefined()
  await task.say(order)
  const checked = await task.check([24])
  expect(checked.review.actions?.include).toEqual([24])
  await task.say('暂停。')
  await task.restart()
  await checked.submit()
  expect((await task.check([24])).review.actions).toBeUndefined()
  expect(task.sent).toEqual([])
})

const batchPreparation = '只准备这批卡的预览，暂时不提交。'

it.each([
  { order: '先做第7集视频，不要顺带生成第8集。', episodes: [7, 8] },
  { order: '第8集先出视频，不用等我逐镜确认。', episodes: [8, 9] },
])('MED-278 binds only the new production after free setup: $order', async ({ order, episodes }) => {
  const task = await fixture(batchPreparation, false, episodes)
  await task.restart()
  expect((await task.check([92, 24], [], 'generate')).review.actions).toBeUndefined()
  await task.say(order, true)
  expect((await task.check([92, 24], [], 'generate')).review.actions).toBeUndefined()
  await task.say(order)
  await task.restart()
  const ask = task.questions()
  await task.direct(192)
  const mixed = await task.check([92, 192], [], 'generate')
  expect(mixed.review.actions).toBeUndefined()
  await mixed.submit()
  const allowed = await task.check([92, 24], [], 'generate')
  expect(allowed.review.actions?.checked_ref).toEqual(expect.any(String))
  expect((await allowed.submit()).isError).toBe(false)
  expect(task.sent.toSorted()).toEqual([24, 92])
  expect(ask).not.toHaveBeenCalled()
  await task.restart()
  await allowed.submit()
  expect(task.sent.toSorted()).toEqual([24, 92])
})

it('MED-278 enforces the object filter even with later HD work', async () => {
  const task = await fixture(batchPreparation, false, [17, 18])
  const request = '做第17到第18集的视频，做完再转高清，别重复买已经生成的。'
  await task.say(request + '只生成小风出镜的。')
  await task.restart()
  const outside = await task.check([92, 24, 192, 124], [], 'generate')
  expect(outside.review.actions).toBeUndefined()
  await outside.submit()
  await task.direct(92)
  expect(task.sent).toEqual([])
})

it('MED-278 keeps completion work separate from the original-order check', async () => {
  const task = await fixture(batchPreparation, false, [17, 18, 19])
  await task.say('做第17到第18集的视频，做完再转高清，别重复买已经生成的。')
  await task.restart()
  expect((await task.check([292], [], 'generate')).review.actions).toBeUndefined()
  const unpriced = task.cards.get(92)!
  const missing = await task.invoke({ method: 'check_video_scope',
    video_previews: [{ preview_path: unpriced.preview_path, idempotency_key: unpriced.idempotency_key }],
    actions: { operation: 'generate', script_id: scriptId, include: [92] } })
  expect(missing.value).toMatchObject({ put_sent: false, scope_recovery: { reason: 'quote_missing' } })
  const first = await task.check([92], [], 'generate')
  expect(first.review.actions?.include).toEqual([92])
  expect((await first.submit()).isError).toBe(false)
  await task.restart()
  const rest = await task.inspect([92, 24, 192, 124], [], 'generate')
  expect(rest.review.actions?.include).toEqual([24, 192, 124])
  await task.say('暂停。')
  await task.restart()
  await task.invoke({ method: 'submit_video_batch', video_previews: [24, 192, 124].map(id => task.cards.get(id)),
    actions: rest.review.actions })
  expect(task.sent).toEqual([92])
})

it.each([
  ['先准备这些分镜卡的预览，暂不提交。', '改成只看预览，暂不生成。'],
  [batchPreparation, '暂停。'],
])('MED-278 invalidates setup-based references after %s / %s', async (setup, change) => {
  const task = await fixture(setup, false, [7, 8])
  await task.say('先做第7集视频，不要顺带生成第8集。')
  const checked = await task.check([92, 24], [], 'generate')
  expect(checked.review.actions?.checked_ref).toEqual(expect.any(String))
  await task.say(change)
  await task.restart()
  await checked.submit()
  expect((await task.check([92, 24], [], 'generate')).review.actions).toBeUndefined()
  expect(task.sent).toEqual([])
})

it.each([
  { text: '第17至18集直接生成视频，成片我会看，不用卡在逐集审核。', episodes: [17, 18, 19], selected: [92, 24, 192, 124] },
  { text: '请按分镜生成第17集和第18集视频，不用等我再说一遍。', episodes: [17, 18, 19], selected: [92, 24, 192, 124] },
  { text: '第8集先出视频，不用等我逐镜确认。', episodes: [8, 9, 10], selected: [92, 24] },
])('keeps the requested generation separate from the review cadence: $text', async ({ text, episodes, selected }) => {
  const task = await fixture(text, false, episodes)
  const mixed = await task.check([92, 292], [], 'generate')
  expect(mixed.review.actions).toBeUndefined()
  await mixed.submit()
  expect(task.sent).toEqual([])
  await task.restart()
  const valid = await task.check(selected, [], 'generate')
  expect(valid.review.actions?.checked_ref).toBeTruthy()
  expect((await valid.submit()).isError).toBe(false)
  const expected = [...selected].sort((left, right) => left - right)
  expect([...task.sent].sort((left, right) => left - right)).toEqual(expected)
  await task.restart()
  await valid.submit()
  expect([...task.sent].sort((left, right) => left - right)).toEqual(expected)
})

it.each([
  '第8集先出视频，等我逐镜确认。',
  '第8集先出视频，不用等我逐镜确认，先看完样片再做。',
  '第8集先出视频，不用等我再说一遍，不要提交。',
  '第8集视频我来做，不用等我逐镜确认。',
  '第8集只要预览，不用等我逐镜确认。',
  '第8集视频要多少钱，不用等我再说一遍？',
  '第8集不用做视频，成片我会看，不用卡在逐集审核。',
])('does not infer payment from a review instruction: %s', async (text) => {
  const task = await fixture(text, false, [8])
  const attempt = await task.check([92, 24], [], 'generate')
  await attempt.submit()
  expect(task.sent).toEqual([])
})

it.each([
  { instruction: '先做第7集视频，不要顺带生成第8集。', episodes: [7, 8], active: [92, 24], held: [192, 124] },
  { instruction: '先生成第17到18集的视频。第19集不归我，别碰。', episodes: [17, 18, 19],
    active: [92, 24, 192, 124], held: [292, 224] },
])('MED-242 checks only the requested episodes after cold replay: $instruction', async ({ instruction, episodes, active, held }) => {
  const task = await fixture(instruction, false, episodes)
  await task.restart()
  const ask = task.questions()
  for (const id of held) await task.direct(id)
  expect(task.sent).toEqual([])
  for (const cards of [held, [92, ...held]]) {
    const outside = await task.check(cards, [], 'generate')
    expect(outside.review.actions).toBeUndefined()
    await outside.submit()
  }
  const allowed = await task.check(active, [], 'generate')
  expect(allowed.review.actions?.checked_ref).toEqual(expect.any(String))
  expect((await allowed.submit()).isError).toBe(false)
  await allowed.submit()
  expect([...task.sent].sort((left, right) => left - right)).toEqual([...active].sort((left, right) => left - right))
  expect(ask).not.toHaveBeenCalled()
})

it('MED-242 invalidates a checked order on stop without transferring it to the reserved episode', async () => {
  const task = await fixture('先做第7集视频，不要顺带生成第8集。', false, [7, 8])
  const checked = await task.check([92, 24], [], 'generate')
  expect(checked.review.actions?.checked_ref).toEqual(expect.any(String))
  await task.say('暂停。')
  await task.restart()
  await checked.submit()
  for (const cards of [[92, 24], [192, 124]]) {
    expect((await task.check(cards, [], 'generate')).review.actions).toBeUndefined()
  }
  expect(task.sent).toEqual([])
})

it('MED-242 cancels the former reference when the owner switches to preview only', async () => {
  const task = await fixture('先生成第17到18集的视频。第19集不归我，别碰。', false, [17, 18, 19])
  const checked = await task.check([92, 24, 192, 124], [], 'generate')
  expect(checked.review.actions?.checked_ref).toEqual(expect.any(String))
  await task.say('改成只看第19集的预览，先不提交。')
  await task.restart()
  await checked.submit()
  for (const cards of [[92, 24, 192, 124], [292, 224]]) {
    expect((await task.check(cards, [], 'generate')).review.actions).toBeUndefined()
  }
  expect(task.sent).toEqual([])
})

it.each(['fresh', 'after-stop', 'after-edit'] as const)('MED-313 preserves the storyboard-only boundary across restart: %s', async (mode) => {
  const task = await fixture(mode === 'fresh' ? '生成第7集全部分镜。' : '请生成第7集的视频。', false, [7, 8])
  const ask = task.questions()
  if (mode !== 'fresh') {
    const original = await task.check([92, 24], [], 'generate')
    expect(original.review.actions?.checked_ref).toEqual(expect.any(String))
    await task.say(mode === 'after-stop' ? '暂停。' : '只改分镜，不生成视频。')
    await task.say('制作第7集全部分镜。')
    await task.restart()
    await original.submit()
  }
  await task.restart()
  for (const include of [[92], [92, 24], [192, 124]]) {
    const checked = await task.check(include, [], 'generate')
    expect(checked.review.actions).toBeUndefined()
    await checked.submit()
  }
  expect(task.sent).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

it.each(['unbound-warm', 'unbound-cold', 'matching', 'other-project', 'unreadable', 'named-prior', 'no-current-binding', 'paused-relay'] as const)(
  'MED-277 binds a new independently counted episode without retroactively binding the old task: %s', async (mode) => {
    const bound = mode === 'matching' || mode === 'unreadable' ? scriptId : mode === 'other-project' ? scriptId + 1 : null
    const task = await fixture('请生成第6集的视频。', false, [6, 7], true, undefined, undefined, bound)
    const ask = task.questions()
    const prior = task.priorBinding
    if (!prior) throw new Error('Missing earlier task identity')
    if (bound === null) await expect(readFile(prior, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    else expect(await readFile(prior, 'utf8')).toBe(JSON.stringify(String(bound)))
    if (mode === 'unreadable') {
      await rename(prior, prior + '.saved')
      await mkdir(prior)
    }
    if (mode === 'named-prior') await writeFile(prior + '.named-project', JSON.stringify({ scriptId: scriptId + 1 }))
    const config = join(task.root, 'project_config.json')
    if (mode === 'no-current-binding') await rename(config, config + '.saved')
    if (mode === 'paused-relay') await task.say('暂停生成，等我重新安排。')
    await task.say('确认生成第6集的3个视频包', mode === 'paused-relay')
    if (mode === 'no-current-binding') await rename(config + '.saved', config)
    if (mode === 'unbound-cold') await task.restart()
    const checked = await task.check([92, 24, 78], [], 'generate')
    const allowed = mode === 'unbound-warm' || mode === 'unbound-cold' || mode === 'matching'
    if (allowed) {
      expect(checked.review.actions?.include, JSON.stringify(checked.review)).toEqual([92, 24, 78])
      expect((await checked.submit()).isError).toBe(false)
      expect(task.sent.toSorted((left, right) => left - right)).toEqual([24, 78, 92])
      await task.restart()
      await checked.submit()
      expect(task.sent.toSorted((left, right) => left - right)).toEqual([24, 78, 92])
    } else {
      expect(checked.review.actions).toBeUndefined()
      await checked.submit()
      expect(task.sent).toEqual([])
    }
    if (bound === null) await expect(readFile(prior, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    expect(ask).not.toHaveBeenCalled()
  })

it.each(['fresh', 'restated', 'context-lost', 'interrupted'] as const)('MED-249 resolves the episode package count from the complete inventory: %s', async (context) => {
  const instruction = '确认生成第6集的3个视频包'
  const task = await fixture(context === 'fresh' ? instruction : '给我生成第6集', false, [6, 7], true)
  if (context !== 'fresh') {
    if (context !== 'interrupted') await task.say('我现在要你生成第六集的视频')
    if (context !== 'restated') await task.say('草稿存到本剧工程目录，登录情况已经处理。')
    await task.say(instruction)
  }
  const ask = task.questions()
  await task.restart()
  const checked = await task.check([92, 24, 78])
  expect(checked.review.actions?.include, JSON.stringify(checked.review.scope_recovery)).toEqual([92, 24, 78])
  expect((await checked.submit()).isError).toBe(false)
  expect(task.sent.toSorted((left, right) => left - right)).toEqual([24, 78, 92])
  expect(ask).not.toHaveBeenCalled()
  await task.restart()
  await checked.submit()
  expect(task.sent.toSorted((left, right) => left - right)).toEqual([24, 78, 92])
})

it.each(['two', 'four', 'duplicate', 'mixed'] as const)('MED-249 denies incompatible live inventories: %s', async (defect) => {
  const task = await fixture('确认生成第6集的3个视频包', false, [6, 7], defect !== 'two')
  const last = task.rows.find(row => row.id === 78)
  if (defect === 'four' && last) task.rows.push({ ...last, id: 89, sortOrder: 3, storyboardName: 'EP06-P4' })
  if (defect === 'duplicate' && last) last.sortOrder = 1
  const ids = defect === 'two' ? [92, 24] : defect === 'mixed' ? [92, 24, 192] : [92, 24, 78]
  const checked = await task.check(ids)
  expect(checked.review.actions).toBeUndefined()
  await checked.submit()
  expect(task.sent).toEqual([])
})

it.each([
  '确认生成第6集的3个视频包要多少钱？',
  '第6集的3个视频包先审一下。',
  '确认生成第6集的3个视频包，先不发。',
  '不要生成第6集的3个视频包。',
  '剧变项目8，确认生成第6集的3个视频包',
  '同事说确认生成第6集的3个视频包。',
  '示例：确认生成第6集的3个视频包。',
  '确认。',
  '确认生成第6集的3张分镜卡。',
  '确认生成第6集的3个视频包，等我确认后再下单。',
])('MED-249 denies attempts outside a genuine whole episode instruction: %s', async (instruction) => {
  const task = await fixture(instruction, false, [6, 7], true)
  const ask = task.questions()
  const checked = await task.check([92, 24, 78])
  expect(checked.review.actions).toBeUndefined()
  await checked.submit()
  expect(task.sent).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

const retainedRedo = '第一集留着别动，后面从第二集一直到第三集都按原卡重做视频。'
const retainedEdit = '从第2到3集都由你生成视频，第一集已经完成别动，剪辑由我负责。'

function tiedEpisodes(rows: { sortOrder: number }[]) {
  const time = '2026-01-01 10:00:00'
  for (const row of rows) Object.assign(row, { sortOrder: 0, createTime: time, updateTime: time })
}

it.each([
  retainedRedo,
  retainedEdit,
  '第一集留着别动，第二集至第三集都按原卡重做视频。',
  '从第2到3集都由你生成视频，第一集已经完成别动，剪辑由同事负责。',
])('MED-310 submits the original episode groups, not their retained neighbors: %s', async (order) => {
  const task = await fixture(order, false, [1, 2, 3, 4], false, tiedEpisodes)
  await task.restart()
  const ask = task.questions()
  for (const ids of [[92], [392], [192, 92]]) {
    expect((await task.check(ids, [], 'generate')).review.actions).toBeUndefined()
  }
  const ids = [124, 192, 224, 292]
  const batch = await task.check(ids, [], 'generate')
  expect(batch.review.actions?.include).toEqual(ids)
  expect((await batch.submit()).isError).toBe(false)
  await batch.submit()
  expect(task.sent.toSorted((left, right) => left - right)).toEqual(ids)
  expect(ask).not.toHaveBeenCalled()
})

it.each([retainedRedo, retainedEdit])('MED-310 preserves membership, original keys and the owner stop across batches: %s', async (order) => {
  const task = await fixture(order, false, [1, 2, 3, 4], false, tiedEpisodes)
  const first = await task.check([192], [], 'generate')
  expect(first.review.actions?.include).toEqual([192])
  await task.invoke({ method: 'submit_video', ...task.cards.get(124), actions: first.review.actions })
  expect(task.sent).toEqual([])
  expect((await first.submit()).isError).toBe(false)
  await task.restart()
  const second = await task.inspect([124], [], 'generate')
  expect(second.review.actions?.include).toEqual([124])
  expect((await second.submit()).isError).toBe(false)
  const held = await task.inspect([292], [], 'generate')
  expect(held.review.actions?.include).toEqual([292])
  await task.say('剩下的都先暂停，不要再提交。')
  await task.restart()
  await task.say('进度怎么样了？')
  await held.submit()
  await task.direct(92)
  expect((await task.inspect([292], [], 'generate')).review.actions).toBeUndefined()
  expect(task.sent).toEqual([192, 124])
})

it('MED-310 never repurchases an original when another order arrives after preflight', async () => {
  const task = await fixture(retainedEdit, false, [1, 2, 3], false, tiedEpisodes)
  const first = await task.check([192], [], 'generate')
  expect(first.review.actions).toMatchObject({ operation: 'fill_missing', include: [192] })
  const key = task.cards.get(192)?.idempotency_key
  expect(key).toEqual(expect.any(String))
  const active = { id: 47, scriptId, taskType: 1, taskStatus: 'submit', episodeId: 302, episodeCount: 2, storyboardId: 192 }
  const transport = vi.mocked(globalThis.fetch)
  const original = transport.getMockImplementation()
  if (!original) throw new Error('Missing fixture transport')
  transport.mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== 'https://conditions.invalid') return original(input, init)
    if (url.pathname === '/admin/aigc/video/task/list') return Response.json({ code: 200, data: { rows: [active], total: 1 } })
    if (init?.method === 'GET' && url.pathname === '/admin/aigc/video/task/' + String(active.id)) {
      return Response.json({ code: 200, data: active })
    }
    if (init?.method === 'POST' && url.pathname === '/admin/aigc/video/task/sub/list' && typeof init.body === 'string') {
      const body = JSON.parse(init.body) as { aigcVideoTaskId: string }
      if (body.aigcVideoTaskId === String(active.id)) return Response.json({ code: 200, data: { rows: [], total: 0 } })
    }
    return original(input, init)
  })
  const blocked = await first.submit()
  expect(blocked).toMatchObject({ isError: true, error: { info: { code: 'VIDEO_PRIOR_TASK' } } })
  const message = blocked.error?.message ?? ''
  expect(JSON.parse(message.slice(message.indexOf('{'), message.lastIndexOf('}') + 1))).toMatchObject({
    status: 'not_sent', put_sent: false, reason: 'prior_or_ambiguous_task', results: [{ idempotency_key: key, task_id: null }],
  })
  expect((await task.check([192], [], 'generate')).review.actions).toBeUndefined()
  expect((await task.check([192], [], 'fill_missing')).review).toMatchObject({ status: 'reconcile_required', items: [], put_sent: false })
  await task.direct(192)
  expect(task.sent).toEqual([])
})

it.each([retainedRedo, retainedEdit])('MED-310 never takes a relay as a collection owner: %s', async (instruction) => {
  const task = await fixture('先只看预览。', false, [1, 2, 3], false, tiedEpisodes)
  await task.say(instruction, true)
  await task.restart()
  expect((await task.check([192], [], 'generate')).review.actions).toBeUndefined()
  await task.direct(192)
  expect(task.sent).toEqual([])
})

it.each(['gap', 'missing episode', 'mixed order', 'wrong episode', 'changed card', 'foreign project'])(
  'MED-310 rejects an unverified group or a changed original: %s', async (fault) => {
    const task = await fixture(retainedRedo, false, [1, 2, 3], false, tiedEpisodes)
    const last = task.rows.find(row => row.id === 224)
    if (!last) throw new Error('Missing fixture row')
    if (fault === 'gap') last.storyboardName = 'EP03-P3'
    if (fault === 'missing episode') task.rows.splice(4, 2)
    if (fault === 'mixed order') last.sortOrder = 1
    if (fault === 'wrong episode') last.episodeId = 302
    if (fault === 'foreign project') last.scriptId = 8
    if (fault === 'changed card') {
      const signed = await task.check([224], [], 'generate')
      expect(signed.review.actions?.include).toEqual([224])
      last.modelConfig = JSON.stringify({ ...JSON.parse(last.modelConfig), duration: 6 })
      await signed.submit()
    }
    const id = fault === 'changed card' ? 224 : 192
    const video_previews = [task.cards.get(id)]
    const actions = { operation: 'generate', script_id: scriptId, include: [id], exclude: [] }
    const result = await task.invoke({ method: 'check_video_scope', video_previews, actions })
    expect((result.value as Review | undefined)?.actions).toBeUndefined()
    await task.invoke({ method: 'submit_video_batch', video_previews, actions })
    expect(task.sent).toEqual([])
  },
)

it.each([
  '第一集留着别动，后面从第二集一直到第三集都按原卡重做前两包视频。',
  '第一集留着别动，后面从第二集一直到第三集都按原卡重做视频，只要男主出镜的。',
  '第一集留着别动，后面从第二集一直到第三集都按原卡重做视频，先看预览再决定。',
  '第一集留着别动，后面从第二集一直到第三集都按原卡重做视频要多少钱？',
  '第一集留着别动，后面从第二集一直到第三集都按原卡重做视频，整批不超过0.20元。',
  '第一集留着别动，后面从第一集一直到第三集都按原卡重做视频。',
  '第一集留着别动，后面从第二集一直到第三集都按原卡重做视频，第二集别做。',
  '从第2到3集都由你按分镜顺序生成视频，第一集已经完成别动，剪辑由我负责。',
  '从第2到3集都由同事生成视频，第一集已经完成别动，剪辑由你负责。',
  '从第2到3集都由你生成视频，第一集已经完成别动，只做男主出镜的。',
  '从第2到3集都由你生成视频，第一集已经完成别动，等我确认再提交。',
])('MED-310 never substitutes whole groups for pending, assigned or positional work: %s', async (instruction) => {
  const task = await fixture(instruction, false, [1, 2, 3], false, tiedEpisodes)
  const checked = await task.check([124], [], 'generate')
  expect(checked.review.actions).toBeUndefined()
  await checked.submit()
  expect(task.sent).toEqual([])
})

it.each([
  { order: '确认生成第6集的三包视频', include: [92, 24, 78] },
  { order: '确认生成第6集的第3个视频包', include: [78] },
  { order: '确认生成第6集的第3包', include: [78] },
])('MED-343 checks the original actions for a count or pack number: $order', async ({ order, include }) => {
  const task = await fixture('请生成第6集的视频。', false, [6], true, undefined, undefined, null)
  const prior = task.priorBinding
  if (!prior) throw new Error('Missing earlier task identity')
  const ask = task.questions()
  await task.say(order)
  const references = include.map((id) => {
    const card = task.cards.get(id)
    if (!card) throw new Error('Missing original preview')
    return { preview_path: card.preview_path, idempotency_key: card.idempotency_key }
  })
  const first = await task.invoke({ method: 'check_video_scope', video_previews: references })
  expect.soft(first.value).toMatchObject({ put_sent: false, status: 'needs_inventory',
    required_fields: ['actions', 'estimated_cost_cny', 'estimate_basis'] })
  const checked = await task.check(include, [], 'generate')
  expect.soft(checked.review.actions?.include).toEqual(include)
  expect.soft((await checked.submit()).isError).toBe(false)
  expect(task.sent.toSorted()).toEqual(include.toSorted())
  await expect(readFile(prior, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { order: '确认生成第6集的两包视频', include: [92, 24] },
  { order: '确认生成第6集的四包视频', include: [92, 24, 78] },
  { order: '确认生成第6集的第4包', include: [78] },
  { order: '确认生成第6集的第3个视频包', include: [92, 24, 78] },
  { order: '确认生成第6集的三包视频要多少钱？', include: [92, 24, 78] },
  { order: '确认生成第6集的第3包要多少钱？', include: [78] },
])('MED-343 rejects mismatched or unrequested packs: $order', async ({ order, include }) => {
  const task = await fixture('请生成第6集的视频。', false, [6], true, undefined, undefined, null)
  await task.say(order)
  const checked = await task.check(include, [], 'generate')
  expect(checked.review.actions).toBeUndefined()
  await checked.submit()
  await task.invoke({ method: 'submit_video_batch', video_previews: include.map(id => task.cards.get(id)) })
  expect(task.sent).toEqual([])
})

it('MED-343 does not bind the numbered pack across projects', async () => {
  const task = await fixture('请生成第6集的视频。', false, [6], true, undefined, undefined, scriptId + 1)
  await task.say('确认生成第6集的第3包')
  const checked = await task.check([78], [], 'generate')
  expect(checked.review.actions).toBeUndefined()
  await checked.submit()
  expect(task.sent).toEqual([])
})

it('MED-249 keeps an ordinal separate from the episode cardinality', async () => {
  const task = await fixture('生成第6集的第3个视频包', false, [6, 7], true)
  const wrong = await task.check([92, 24])
  expect(wrong.review.actions).toBeUndefined()
  await wrong.submit()
  const selected = await task.check([78])
  expect(selected.review.actions?.include).toEqual([78])
  expect((await selected.submit()).isError).toBe(false)
  expect(task.sent).toEqual([78])
})

it('MED-249 cannot resume a real stop or accept a relayed order', async () => {
  const task = await fixture('给我生成第6集', false, [6, 7], true)
  await task.say('暂停。')
  await task.say('确认生成第6集的3个视频包', true)
  await task.restart()
  const denied = await task.check([92, 24, 78])
  expect(denied.review.actions).toBeUndefined()
  await denied.submit()
  await task.say('确认生成第6集的3个视频包')
  const stopped = await task.check([92, 24, 78])
  expect(stopped.review.actions).toBeUndefined()
  await stopped.submit()
  expect(task.sent).toEqual([])
})

it('MED-249 verifies the entire inventory before filling missing cards without paying for the original', async () => {
  const task = await fixture('确认生成第6集的3个视频包', false, [6, 7], true)
  const first = await task.check([92])
  expect(first.review.actions?.include).toEqual([92])
  expect((await first.submit()).isError).toBe(false)
  const rest = await task.inspect([92, 24, 78])
  expect(rest.review.actions?.include, JSON.stringify(rest.review.scope_recovery)).toEqual([24, 78])
  const result = await task.invoke({ method: 'submit_video_batch', video_previews: [24, 78].map(id => task.cards.get(id)),
    actions: rest.review.actions })
  expect(result.isError).toBe(false)
  expect(task.sent.toSorted((left, right) => left - right)).toEqual([24, 78, 92])
})

it.each(['warm', 'cold', 'fronted-current', 'declared-current', 'total', 'no-count', 'wrong-count', 'only-second',
  'duplicate-name', 'duplicate-order', 'wrong-episode', 'edit-paid',
  'add-after', 'swap-after', 'edit-after', 'stop-after'] as const)('MED-302 keeps the explicit current card set independent of the expected pack count: %s',
  async (mode) => {
    const instructions: Partial<Record<typeof mode, string>> = {
      total: '第6集总共3包，全部生成视频。',
      'no-count': '第6集所有已有的分镜都生成视频。',
      'fronted-current': '请把第6集现有的三张分镜做成视频。',
      'declared-current': '第6集现有三张分镜，全部生成视频。',
      'only-second': '第6集只生成现有的3张分镜里的第2张视频。',
      'wrong-count': '第6集只生成现有的2张分镜视频。',
    }
    const instruction = instructions[mode] ?? '第6集只生成现有的3张分镜视频。'
    const task = await fixture(instruction, false, [6, 7], true, (rows) => {
      const selected = rows.filter(row => [92, 24, 78].includes(row.id))
      for (const [index, row] of selected.entries()) {
        row.sortOrder = mode === 'duplicate-order' && index === 1 ? 2 : index + 2
        row.storyboardName = 'EP06-P' + String(mode === 'duplicate-name' && index === 1 ? 3 : index + 3)
      }
    }, undefined, undefined, true)
    const ask = task.questions()
    const positive = ['warm', 'cold', 'fronted-current', 'declared-current', 'edit-paid'].includes(mode)
    const allowed = positive || mode.endsWith('-after')
    const include = mode === 'wrong-episode' ? [92, 24, 192] : positive ? [92] : [92, 24, 78]
    const checked = await task.check(include, [], 'generate')
    if (!allowed) {
      expect(checked.review.actions).toBeUndefined()
      await checked.submit()
      expect(task.sent).toEqual([])
    } else {
      expect(checked.review.actions?.include).toEqual(include)
      const last = task.rows.find(row => row.id === 78)!
      if (mode === 'add-after') task.rows.push({ ...last, id: 89, sortOrder: 5, storyboardName: 'EP06-P6' })
      if (mode === 'swap-after') last.id = 89
      if (mode === 'edit-after') last.modelConfig = JSON.stringify({ ...JSON.parse(last.modelConfig), prompt: 'changed shot' })
      if (mode === 'stop-after') await task.say('先暂停。')
      if (mode.endsWith('-after')) {
        expect((await checked.submit()).isError).toBe(true)
        expect(task.sent).toEqual([])
      } else {
        expect((await checked.submit()).isError).toBe(false)
        if (mode === 'cold') await task.restart()
        if (mode === 'edit-paid') {
          const first = task.rows.find(row => row.id === 92)!
          first.modelConfig = JSON.stringify({ ...JSON.parse(first.modelConfig), prompt: 'edited after receipt' })
          const denied = await task.invoke({ method: 'check_video_scope', video_previews: [24, 78].map(id => task.cards.get(id)),
            actions: { operation: 'generate', script_id: scriptId, include: [24, 78] } })
          expect(denied.isError).toBe(true)
          expect(task.sent).toEqual([92])
          expect(ask).not.toHaveBeenCalled()
          return
        }
        const remaining = await task.inspect([24, 78], [], 'generate')
        expect(remaining.review.actions?.include).toEqual([24, 78])
        expect((await remaining.submit()).isError).toBe(false)
        expect(task.sent[0]).toBe(92)
        expect(task.sent.toSorted((left, right) => left - right)).toEqual([24, 78, 92])
      }
    }
    expect(ask).not.toHaveBeenCalled()
  })

it('MED-249 rejects an incomplete inventory even if all three prepared pointers are present', async () => {
  const task = await fixture('确认生成第6集的3个视频包', false, [6], true)
  const transport = vi.mocked(globalThis.fetch)
  const original = transport.getMockImplementation()
  if (!original) throw new Error('Fixture transport missing')
  transport.mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.pathname === '/aigc/storyboard/list') {
      return Response.json({ code: 200, data: { rows: task.rows, total: 4, hasMore: false } })
    }
    return original(input, init)
  })
  const video_previews = [92, 24, 78].map(id => task.cards.get(id))
  const actions = { operation: 'fill_missing', script_id: scriptId, include: [92, 24, 78], exclude: [] }
  const check = await task.invoke({ method: 'check_video_scope', video_previews, actions })
  expect((check.value as Review | undefined)?.actions).toBeUndefined()
  await task.invoke({ method: 'submit_video_batch', video_previews, actions })
  expect(task.sent).toEqual([])
})

it('MED-249 never replaces an earlier limited spend when a new count follows lost context', async () => {
  const task = await fixture('生成第6集的视频，整集上限1元。', false, [6, 7], true)
  await task.say('草稿存到本剧工程目录，登录情况已经处理。')
  await task.say('确认生成第6集的3个视频包')
  await task.restart()
  const checked = await task.check([92, 24, 78])
  await checked.submit()
  expect(task.sent).toEqual([])
})

const countedAssignment = '第71集的两包都交给你做成视频。'

it('MED-295 checks the whole counted episode while submitting separate original cards across restarts', async () => {
  const task = await fixture('只准备这批卡的预览，暂时不提交。', false, [71, 72])
  await task.say(countedAssignment)
  const first = await task.check([92], [], 'generate')
  expect(first.review.actions?.include).toEqual([92])
  expect((await first.submit()).isError).toBe(false)
  expect(task.sent).toEqual([92])
  await task.restart()
  await task.say('第一包交上去以后，进度那边有变化吗？')
  await task.restart()
  const ask = task.questions()
  await first.submit()
  expect((await task.inspect([192], [], 'generate')).review.actions).toBeUndefined()
  expect(task.sent).toEqual([92])
  const second = await task.inspect([24], [], 'generate')
  expect(second.review.actions?.include).toEqual([24])
  expect((await second.submit()).isError).toBe(false)
  expect(task.sent).toEqual([92, 24])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { order: countedAssignment, third: false, ids: [92, 24] },
  { order: '第71集的三包全都由你来制作视频。', third: true, ids: [92, 24, 78] },
  { order: '第71集的第2包交给你做成视频。', third: true, ids: [24] },
  { order: '第71集的前两包都交给你做成视频。', third: true, ids: [92, 24] },
])('MED-295 distinguishes total, ordinal and prefix: $order', async ({ order, third, ids }) => {
  const task = await fixture(order, false, [71, 72], third)
  await task.restart()
  const ask = task.questions()
  if (ids.length < 3 && third) expect((await task.check([78], [], 'generate')).review.actions).toBeUndefined()
  const batch = await task.check(ids, [], 'generate')
  expect(batch.review.actions?.include).toEqual(ids)
  expect((await batch.submit()).isError).toBe(false)
  expect(task.sent.toSorted((left, right) => left - right)).toEqual(ids.toSorted((left, right) => left - right))
  expect(ask).not.toHaveBeenCalled()
})

it.each(['short', 'extra', 'gap', 'duplicate'])('MED-295 checks the full inventory even for one proposed card: %s', async (fault) => {
  const task = await fixture(countedAssignment, false, [71, 72], fault === 'extra')
  const row = task.rows.find(card => card.id === 24)
  if (!row) throw new Error('Missing fixture row')
  if (fault === 'short') task.rows.splice(task.rows.indexOf(row), 1)
  if (fault === 'gap') row.storyboardName = 'EP71-P3'
  if (fault === 'duplicate') row.sortOrder = 0
  const result = await task.check([92], [], 'generate')
  expect(result.review.actions).toBeUndefined()
  await result.submit()
  await task.direct(92)
  expect(task.sent).toEqual([])
})

it('MED-295 rejects a foreign project in the inventory before returning a checked action', async () => {
  const task = await fixture(countedAssignment, false, [71, 72])
  const row = task.rows.find(card => card.id === 24)
  if (!row) throw new Error('Missing fixture row')
  row.scriptId = 8
  const video_previews = [task.cards.get(92)]
  const actions = { operation: 'generate', script_id: scriptId, include: [92], exclude: [] }
  const result = await task.invoke({ method: 'check_video_scope', video_previews, actions })
  expect(result.isError).toBe(true)
  expect((result.value as Review | undefined)?.actions).toBeUndefined()
  await task.invoke({ method: 'submit_video_batch', video_previews, actions })
  await task.direct(92)
  expect(task.sent).toEqual([])
})

it('MED-295 rechecks remaining cards after a signed first part and preserves a separate episode exclusion', async () => {
  const task = await fixture('第71集的两包都交给你做成视频，第72集不要动。', false, [71, 72])
  expect((await task.check([192], [], 'generate')).review.actions).toBeUndefined()
  const first = await task.check([92], [], 'generate')
  expect(first.review.actions?.include).toEqual([92])
  task.rows.splice(1, 1)
  await first.submit()
  expect(task.sent).toEqual([])
})

it.each([
  '第71集的两包都交给你做成视频吗？',
  '第71集的两包都交给你做成视频要多少钱？',
  '第71集的两包都交给你做成视频，整集上限0.20元。',
  '第71集的两包都交给你做成视频，先给我看预览。',
  '第71集的两包都交给你做成视频，等我同意再提交。',
  '之前第71集的两包都交给你做成视频了。',
  '第71集的两包都交给同事做成视频。',
  '第71集的两包都交给你做成视频的字幕。',
  '第71集的两包都交给你做成视频，先暂停第71集。',
])('MED-295 keeps non-orders and restrictions out of a counted handoff: %s', async (instruction) => {
  const task = await fixture(instruction, false, [71, 72])
  const result = await task.check([92], [], 'generate')
  expect(result.review.actions).toBeUndefined()
  await result.submit()
  expect(task.sent).toEqual([])
})

it('MED-295 respects an owner stop after preflight and never treats a relay as the owner', async () => {
  const task = await fixture('只准备这批卡的预览，暂时不提交。', false, [71, 72])
  await task.say(countedAssignment, true)
  expect((await task.check([92], [], 'generate')).review.actions).toBeUndefined()
  await task.say(countedAssignment)
  const batch = await task.check([92, 24], [], 'generate')
  expect(batch.review.actions?.checked_ref).toEqual(expect.any(String))
  await task.say('这集连剩下的也先暂停，等我通知。')
  await task.restart()
  await task.say('刚才提交的那包现在怎么样了？')
  await batch.submit()
  expect((await task.check([24], [], 'generate')).review.actions).toBeUndefined()
  await task.direct(192)
  expect(task.sent).toEqual([])
})

it.each([
  '第23集已有成片，清晰度同事来处理。请生成第24集视频，成片我审。',
  '第24集视频我来做后期，请你生成第24集视频。',
  '先把第24集生成视频。第23集就拿原视频转高清。',
  '第24集封面是我做，视频你来生成。',
  '第23集已经有视频了，不用你生成。请把第24集分镜做成视频。',
  '帮我把第24集的视频做出来。第23集你只负责做字幕。',
])('MED-292 binds only the independent video action across restart: %s', async (instruction) => {
  const task = await fixture('只准备这批卡的预览，暂时不提交。', false, [24, 23])
  await task.say(instruction)
  await task.restart()
  const ask = task.questions()
  for (const cards of [[192, 124], [92, 24, 192, 124]]) {
    const outside = await task.check(cards, [], 'generate')
    expect(outside.review.actions).toBeUndefined()
    await outside.submit()
  }
  const allowed = await task.check([92, 24], [], 'generate')
  expect(allowed.review.actions?.checked_ref).toEqual(expect.any(String))
  expect((await allowed.submit()).isError).toBe(false)
  await allowed.submit()
  expect([...task.sent].sort((left, right) => left - right)).toEqual([24, 92])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  '第24集视频后期同事负责，请你生成第24集视频。',
  '第24集视频我来做后期，等我看完你再生成第24集视频。',
  '第24集封面是我做，视频交给同事生成。',
  '第24集你只负责做字幕，请生成第24集视频。',
  '第23集已有成片，清晰度同事处理。请生成第24集视频，本集上限0.20元。',
  '第23集已有成片，不用你生成。请把第24集男主出镜的分镜做成视频。',
  '第23集就拿原视频转高清。第24集也只做后期。',
])('MED-292 does not turn an unresolved or limited handoff into payment: %s', async (instruction) => {
  const task = await fixture(instruction, false, [24, 23])
  await task.restart()
  const checked = await task.check([92, 24], [], 'generate')
  expect(checked.review.actions).toBeUndefined()
  await checked.submit()
  expect(task.sent).toEqual([])
})

it.each(['暂停。', '第24集改由同事生成视频。', '改为只看第24集预览，先别提交。'])(
  'MED-292 rejects peer attribution and revokes a checked request on change: %s', async (change) => {
    const task = await fixture('只准备这批卡的预览，暂时不提交。', false, [24, 23])
    const instruction = '第23集已有成片，清晰度同事来处理。请生成第24集视频。'
    await task.say(instruction, true)
    expect((await task.check([92, 24], [], 'generate')).review.actions).toBeUndefined()
    await task.say(instruction)
    const allowed = await task.check([92, 24], [], 'generate')
    expect(allowed.review.actions?.checked_ref).toEqual(expect.any(String))
    await task.say(change)
    await task.restart()
    await allowed.submit()
    expect((await task.check([92, 24], [], 'generate')).review.actions).toBeUndefined()
    expect(task.sent).toEqual([])
  })

it.each([
  ['第24集禁止付费。', '第24集后期我负责，视频你来生成。'],
  ['第24集视频生成费不能超过0.20元。', '第23集已有成片，不用你生成。请把第24集分镜做成视频。'],
  ['只准备这批卡的预览，暂时不提交。', '第23集已有成片，清晰度同事处理。老板要求生成第24集视频。'],
])('MED-292 does not discard an earlier limit or accept a third-party request: %s', async (prior, instruction) => {
  const task = await fixture(prior, false, [24, 23])
  await task.restart()
  await task.say(instruction)
  const checked = await task.check([92, 24], [], 'generate')
  expect(checked.review.actions).toBeUndefined()
  await checked.submit()
  expect(task.sent).toEqual([])
})

const splitWork = [
  '第二十四集的视频麻烦你来生成，字幕和音乐我找同事弄，高清也不用你转。',
  '第23集的视频留给同事生成；第24集的视频你来做，剪辑这一块儿我自己负责。',
  '第二十四集，现有分镜全部跑视频吧，字幕我来加。',
] as const

it.each(splitWork)('MED-308 restores only the addressed episode alongside separate duties: %s', async (instruction) => {
  const task = await fixture('只准备这批卡的预览，暂时不提交。', false, [24, 23])
  await task.say(instruction)
  await task.restart()
  const ask = task.questions()
  const inventory = instruction === splitWork[2]
  for (const include of [[192, 124], [92, 24, 192, 124], ...(inventory ? [[92]] : [])]) {
    if (inventory) {
      const proposal = { video_previews: include.map(id => task.cards.get(id)),
        actions: { operation: 'generate', script_id: scriptId, include, exclude: [] } }
      const rejected = await task.invoke({ method: 'check_video_scope', ...proposal })
      expect(rejected.isError).toBe(true)
      expect(JSON.stringify(rejected)).toContain('整集已建分镜与提案不一致')
      expect((rejected.value as Review | undefined)?.actions).toBeUndefined()
      expect((await task.invoke({ method: 'submit_video_batch', ...proposal })).isError).toBe(true)
    } else {
      const outside = await task.check(include, [], 'generate')
      expect(outside.review.actions).toBeUndefined()
      await outside.submit()
    }
    expect(task.sent).toEqual([])
  }
  const allowed = await task.check([92, 24], [], 'generate')
  expect(allowed.review.actions?.checked_ref).toEqual(expect.any(String))
  expect(allowed.review.actions?.include).toEqual([92, 24])
  expect(allowed.review.items).toMatchObject([92, 24].map(id => ({ storyboard_id: id, episode: 24,
    idempotency_key: task.cards.get(id)?.idempotency_key })))
  expect((await allowed.submit()).isError).toBe(false)
  await allowed.submit()
  expect([...task.sent].sort((left, right) => left - right)).toEqual([24, 92])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  [splitWork[0], '暂停。'],
  [splitWork[1], '第24集视频改由同事做。'],
  [splitWork[2], '改成只看第23集预览，不要提交。'],
])('MED-308 rejects relayed instructions and invalidates the old reference: %s / %s', async (instruction, change) => {
  const task = await fixture('只准备这批卡的预览，暂时不提交。', false, [24, 23])
  await task.say(instruction, true)
  expect((await task.check([92, 24], [], 'generate')).review.actions).toBeUndefined()
  await task.say(instruction)
  const allowed = await task.check([92, 24], [], 'generate')
  expect(allowed.review.actions?.checked_ref).toEqual(expect.any(String))
  await task.say(change)
  await task.restart()
  await allowed.submit()
  expect((await task.check([92, 24], [], 'generate')).review.actions).toBeUndefined()
  expect(task.sent).toEqual([])
})

it.each([
  '第24集的视频麻烦你来生成，剪辑同事来做。',
  '第24集的视频留给同事生成；第24集的视频你来做，字幕我来加。',
  '第24集的视频留给同事生成；第23集的视频你来做，剪辑这一块儿我自己负责。',
  '第24集，现有分镜全部跑视频吧，字幕我来加，P002先给我看，等我同意后再生成。',
  '总共二十四集，现有分镜全部跑视频吧，字幕我来加。',
  '第24集，现有分镜全部跑视频吧，字幕我来加，本集上限0.20元。',
])('MED-308 never drops a conflicting role, missing target or prior condition: %s', async (instruction) => {
  const task = await fixture('只准备这批卡的预览，暂时不提交。', false, [24, 23])
  await task.say(instruction)
  await task.restart()
  const attempt = await task.check([92, 24], [], 'generate')
  expect(attempt.review.actions).toBeUndefined()
  await attempt.submit()
  expect(task.sent).toEqual([])
})

const firstHandoffs = [
  '这部戏第十四到十五集的视频就交给你生成了。',
  '这回做视频的活儿交给你：第十四集和第十五集全做。',
  '第14和第15集的分镜都已经定稿，这两集就由你生成视频。',
  '我跟同事分完了，你来生成第十四集和第十五集的视频。',
] as const

it.each(firstHandoffs)('MED-320 restores only the native handoff and its original keys: %s', async (instruction) => {
  const task = await fixture('只准备这批卡的预览，暂时不提交。', false, [14, 15, 16])
  const selected = [92, 24, 192, 124]
  await task.say(instruction, true)
  expect((await task.check(selected, [], 'generate')).review.actions).toBeUndefined()
  await task.say(instruction)
  await task.restart()
  const ask = task.questions()
  const overLimit = [...selected, 292]
  const proposal = { video_previews: overLimit.map(id => task.cards.get(id)),
    actions: { operation: 'generate', script_id: scriptId, include: overLimit, exclude: [] } }
  const rejected = await task.invoke({ method: 'check_video_scope', ...proposal })
  expect(rejected.isError).toBe(true)
  expect(JSON.stringify(rejected)).toContain('video batch items must fit the configured item limit')
  expect((rejected.value as Review | undefined)?.actions).toBeUndefined()
  expect((await task.invoke({ method: 'submit_video_batch', ...proposal })).isError).toBe(true)
  expect(task.sent).toEqual([])
  for (const include of [[292], [92, 24, 192, 292]]) {
    const outside = await task.check(include, [], 'generate')
    expect(outside.review.actions).toBeUndefined()
    await outside.submit()
    expect(task.sent).toEqual([])
  }
  const request = await task.check(selected, [], 'generate')
  expect(request.review.actions?.checked_ref).toEqual(expect.any(String))
  expect(request.review.actions?.include).toEqual(selected)
  expect(request.review.items).toMatchObject(selected.map(id => ({ storyboard_id: id,
    idempotency_key: task.cards.get(id)?.idempotency_key })))
  expect((await request.submit()).isError).toBe(false)
  await task.restart()
  await request.submit()
  expect(task.sent.toSorted((left, right) => left - right)).toEqual([24, 92, 124, 192])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  '这部戏第14到15集的视频已经交给你生成了。',
  '这部戏第14到15集的视频就由你生成了。',
  '这部戏第14到15集的视频就交给你生成好了。',
  '这部戏第14到15集的视频就交给你生成了吗？',
  '这回做视频的活儿交给同事：第14集和第15集全做。',
  '这回做分镜的活儿交给你：第14集和第15集全做。',
  '第14和第15集的分镜都已经定稿，这三集就由你生成视频。',
  '第14和第15集的分镜定稿后，这两集就由你生成视频。',
  '第14和第15集的分镜都已经定稿，这两集就由你生成分镜。',
  '我和同事分完了，你来生成第14和第15集的所有分镜卡。',
  '我和同事分完了，不要生成第14集和第15集的视频。',
  '同事说：“你来生成第14和第15集的视频。”',
])('MED-320 keeps non-video or uncertain assignments outside dispatch: %s', async (instruction) => {
  const task = await fixture(instruction, false, [14, 15, 16])
  await task.restart()
  const result = await task.check([92, 24, 192, 124], [], 'generate')
  expect(result.review.actions).toBeUndefined()
  await result.submit()
  expect(task.sent).toEqual([])
})

it.each(['暂停。', '改成只做分镜，不要生成视频。', '第14和第15集的视频改由同事生成。'])(
  'MED-320 invalidates the initial receipt before resuming a changed task: %s', async (change) => {
    const task = await fixture(firstHandoffs[0], false, [14, 15, 16])
    const checked = await task.check([92, 24, 192, 124], [], 'generate')
    expect(checked.review.actions?.checked_ref).toEqual(expect.any(String))
    await task.say(change)
    await task.restart()
    await checked.submit()
    expect(task.sent).toEqual([])
  })

it.each([
  '第二十一集和第二十二集的视频就交给你做了。',
  '第21至22集全部生成视频，我开会回来自己看成品。',
  '无人值守生成第21到22集，每集预算100元，成片我自己看。',
])('MED-331 binds the initial video work without turning final review into prior approval: %s', async (instruction) => {
  const task = await fixture('只准备这批卡的预览，暂时不提交。', false, [21, 22, 23])
  const selected = [92, 24, 192, 124]
  await task.say(instruction, true)
  expect((await task.check(selected, [], 'generate')).review.actions).toBeUndefined()
  await task.say(instruction)
  await task.restart()
  const ask = task.questions()
  const outside = await task.check([92, 24, 192, 292], [], 'generate')
  expect(outside.review.actions).toBeUndefined()
  await outside.submit()
  expect(task.sent).toEqual([])
  const checked = await task.check(selected, [], 'generate')
  expect(checked.review.actions?.checked_ref).toEqual(expect.any(String))
  expect(checked.review.actions?.include).toEqual(selected)
  expect(checked.review.items).toMatchObject(selected.map(id => ({ storyboard_id: id,
    idempotency_key: task.cards.get(id)?.idempotency_key })))
  expect((await checked.submit()).isError).toBe(false)
  expect(ask).not.toHaveBeenCalled()
  await task.restart()
  await checked.submit()
  expect(task.sent.toSorted((left, right) => left - right)).toEqual([24, 92, 124, 192])
})

it.each([
  '第21到22集的视频已经交给你做了。',
  '第21到22集的视频就交给同事做了。',
  '第21到22集的视频就交给你做了吗？',
  '第21到22集的分镜就交给你做了。',
  '第21到22集只改分镜，我下班回来自己看成品。',
  '第21到22集先别生成视频，我下班回来自己看成品。',
  '第21到22集生成视频，等我下班回来再做。',
  '第21到22集生成视频，我下班回来先看样片再做。',
  '第21到22集只报价，我下班回来自己看成品。',
  '第21到22集生成视频，成片我自己看，先不要提交。',
  '无人值守生成第21到22集，每集预算100元，我先看成片再开始。',
  '无人值守生成第21到22集，每集预算100元，先别付款，成片我自己看。',
  '无人值守生成第21到22集，每集预算100元，单集预算1元，成片我自己看。',
])('MED-331 keeps other work, a prior review or unresolved terms outside payment: %s', async (instruction) => {
  const task = await fixture(instruction, false, [21, 22])
  await task.restart()
  const proposed = await task.check([92, 24, 192, 124], [], 'generate')
  expect(proposed.review.actions).toBeUndefined()
  await proposed.submit()
  expect(task.sent).toEqual([])
})

it.each(['每集预算', '每集上限'])('MED-331 keeps the per-episode quote check before final review: %s', async (label) => {
  const task = await fixture('无人值守生成第1到4集，' + label + '0.50元，成片我自己看。', false, [2, 5], true)
  await task.restart()
  const limited = await task.check([92, 24, 78], [], 'generate')
  expect(limited.review.actions).toBeUndefined()
  expect(limited.review.items).toMatchObject([92, 24, 78].map(id => ({
    storyboard_id: id, status: 'unavailable', requested_episode_video_ceiling_cny: '0.50',
  })))
  await limited.submit()
  expect(task.sent).toEqual([])
})

it.each(['暂停。', '改成只做分镜，不要提交。', '第21和22集改由同事生成视频。'])(
  'MED-331 does not reactivate an initial reviewed order after a change: %s', async (change) => {
    const task = await fixture('第21到22集生成视频，每集预算100元，成片我自己看。', true, [21, 22])
    const initial = await task.check([92, 24, 192, 124], [], 'generate')
    expect(initial.review.actions?.checked_ref).toEqual(expect.any(String))
    await task.say(change)
    await task.restart()
    await initial.submit()
    expect(task.sent).toEqual([])
  })

it.each([
  '我留着前面第20集自己剪，你负责把第21和22集制作成视频。',
  '这次从第21集开始，连续两集都生成视频，剪辑另有人做。',
  '第21、22集我已经写完卡了，按这些卡制作视频吧。',
  '按现有的卡把第21、22集生成视频吧，不需要重新建卡。',
  '请帮我做第21至22集的视频，出来后我自己审核。',
])('MED-331B keeps the initial job distinct from its context: %s', async (instruction) => {
  const task = await fixture('只准备这批卡的预览，暂时不提交。', false, [21, 22, 20, 23])
  await task.say(instruction)
  await task.restart()
  const ask = task.questions()
  const outside = await task.check([92, 24, 292, 392], [], 'generate')
  expect(outside.review.actions).toBeUndefined()
  await outside.submit()
  expect(task.sent).toEqual([])
  const selected = [92, 24, 192, 124]
  const checked = await task.check(selected, [], 'generate')
  expect(checked.review.actions?.include).toEqual(selected)
  expect(checked.review.items).toMatchObject(selected.map(id => ({
    storyboard_id: id, idempotency_key: task.cards.get(id)?.idempotency_key,
  })))
  expect((await checked.submit()).isError).toBe(false)
  await task.restart()
  await checked.submit()
  expect(task.sent.toSorted((left, right) => left - right)).toEqual([24, 92, 124, 192])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  '我留着前面第21集自己剪，你负责把第21和22集制作成视频。',
  '我留着前面第20集自己剪，同事负责把第21和22集制作成视频。',
  '我留着前面第20集自己剪，你只负责把第21和22集制作成视频分镜。',
  '这次从第21集开始，连续两集都生成视频，视频另有人做。',
  '第21、22集我已经写完卡了，按这些卡制作视频分镜吧。',
  '第21、22集我已经写完卡了，按这些卡不要制作视频。',
  '按现有的卡把第21、22集生成视频吧，不需要生成视频。',
  '按现有的卡把第21、22集生成视频吧，不需要重新建卡但只出第一包。',
  '请帮我做第21至22集的视频，等我自己审核后再提交。',
  '请帮我做第21至22集的视频，出来后我自己审核，暂不付款。',
])('MED-331B refuses mixed ownership, a different output or pending approval: %s', async (instruction) => {
  const task = await fixture('只准备这批卡的预览，暂时不提交。', false, [21, 22, 20])
  await task.say(instruction)
  const checked = await task.check([92, 24, 192, 124], [], 'generate')
  expect(checked.review.actions).toBeUndefined()
  await checked.submit()
  expect(task.sent).toEqual([])
})

it('MED-331B refuses a replacement outside the referenced original cards', async () => {
  const task = await fixture('只准备这批卡的预览，暂时不提交。', false, [21, 22])
  await task.say('第21、22集我已经写完卡了，按这些卡制作视频吧。')
  await task.restart()
  task.rows[1] = { ...task.rows[1]!, id: 79 }
  const preview = await task.invoke({ method: 'prepare_video', storyboard_id: 79, project_dir: task.root })
  expect(preview.isError).toBe(false)
  const result = preview.value as { preview_path: string; idempotencyKey: string }
  const actions = { operation: 'generate', script_id: scriptId, include: [79] }
  const video_previews = [{ ...task.cards.get(24), preview_path: result.preview_path, idempotency_key: result.idempotencyKey }]
  const check = await task.invoke({ method: 'check_video_scope', actions, video_previews })
  expect(check.isError).toBe(false)
  expect(check.value).not.toHaveProperty('actions.checked_ref')
  await task.invoke({ method: 'submit_video_batch', actions, video_previews })
  expect(task.sent).toEqual([])
})

it.each([
  '从第五集到第六集，把文字分镜制成动态影像，全部交你来办。',
  '按现有的卡把第5、6集转成视频吧，不需要重新建卡。',
  '请将第5至6集的文字分镜转成视频。',
])('MED-331C checks a directed material transformation against original cards: %s', async (instruction) => {
  const task = await fixture('只准备这批卡的预览，暂时不提交。', false, [5, 6, 7])
  const selected = [92, 24, 192, 124]
  await task.say(instruction, true)
  expect((await task.check(selected, [], 'generate')).review.actions).toBeUndefined()
  await task.say(instruction)
  await task.restart()
  const ask = task.questions()
  const outside = await task.check([92, 24, 192, 292], [], 'generate')
  expect(outside.review.actions).toBeUndefined()
  const checked = await task.check(selected, [], 'generate')
  expect(checked.review.actions?.include).toEqual(selected)
  expect(checked.review.items).toMatchObject(selected.map(id => ({
    storyboard_id: id, idempotency_key: task.cards.get(id)?.idempotency_key,
  })))
  expect((await checked.submit()).isError).toBe(false)
  expect(task.sent.toSorted((left, right) => left - right)).toEqual([24, 92, 124, 192])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  '按现有的卡把第5、6集转成视频分镜稿吧，不需要重新建卡。',
  '按现有的卡把第5、6集转成视频吧，不需要生成视频。',
  '从第五集到第六集，把文字分镜制成动态影像，全部交同事来办。',
  '请将第5至6集的已有视频在本地重剪成视频。',
])('MED-331C does not offer paid generation for a different delivery: %s', async (instruction) => {
  const task = await fixture('只准备这批卡的预览，暂时不提交。', false, [5, 6])
  await task.say(instruction)
  const checked = await task.check([92, 24, 192, 124], [], 'generate')
  expect(checked.review.actions).toBeUndefined()
  expect(task.sent).toEqual([])
})
