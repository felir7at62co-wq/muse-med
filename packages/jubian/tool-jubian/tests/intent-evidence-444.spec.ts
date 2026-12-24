import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import Llm, { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { Session, SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools from '@deepseek-ai/dsh-tools'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'
import { actionState, canOfferPreview, captureEpisodeContext, contextPath, paidVideoIntent, recordActionTurn,
  taskCollectionMatch, unnumberedNamedSeries, type VideoPaymentTarget } from '../src/video-intent.ts'

const operator = SessionId('intent-evidence-444')
const projectId = 7421
const title = '沙洲纸鸢'
type State = ReturnType<typeof paidVideoIntent.stateSchema.parse>

async function workspace() {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'intent-facts-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const cwd = join(root, 'fixtures')
  await mkdir(cwd)
  await writeFile(join(cwd, 'project_config.json'), JSON.stringify({ jubian_script_id: projectId, project_bible: { title } }))
  const header = { ...Session.create(operator).header, cwd }
  const initial = paidVideoIntent.init(header, SessionLogOffset(0))
  let sequence = 0
  const say = (text: string, previous: State = initial) => {
    const seq = SessionSeq(++sequence)
    return paidVideoIntent.apply(previous, { seq, time: sequence, type: 'user/message', surfaceOp: 'append',
      data: createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }) })
  }
  const target = (episode: number, storyboardId = 91) => ({ scriptId: projectId, projectDir: cwd, storyboardId, episode,
    providerEpisodeId: 700 + episode, key: `card-${storyboardId}` }) satisfies VideoPaymentTarget
  const receipt = (state: State) => {
    if (!state.grantId) throw new Error('Expected an original operator action')
    captureEpisodeContext(root, operator, state)
    recordActionTurn(root, operator, state)
    return contextPath(root, operator, state.grantId)
  }
  return { root, cwd, say, target, receipt }
}

const hydrate = (state: State) => paidVideoIntent.stateSchema.parse(JSON.parse(JSON.stringify(state)))

it('binds an unnumbered named series to an exact local title, not a similarly named configured project', async () => {
  const { cwd, say, receipt } = await workspace()
  const instruction = `按剧本制作《${title}》第8到10集的视频，用 HappyWan 480p，已提交的不要重复下单。`
  const active = say(instruction)
  expect(unnumberedNamedSeries(active)).toBe(true)
  const original = receipt(active)
  await expect(readFile(original, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  const claim: unknown = JSON.parse(await readFile(original + '.named-project', 'utf8'))
  expect(claim).toEqual({ scriptId: projectId, directory: cwd, title })
  await writeFile(join(cwd, 'project_config.json'), JSON.stringify({ jubian_script_id: projectId, project_bible: { title: title + '续篇' } }))
  const mismatch = receipt(say(instruction))
  await expect(readFile(mismatch + '.named-project', 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(readFile(mismatch, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  expect(JSON.parse(await readFile(original + '.named-project', 'utf8'))).toEqual(claim)
})

const serial = `按顺序给《${title}》第8到10集生成视频，剧变项目${projectId}。`

it('keeps the declared serial scope and verified model alongside a single per-episode budget', async () => {
  const { say, receipt } = await workspace()
  const active = say(serial.replace('生成视频', '生成视频，用 HappyWan 480p') + '\n每集预算3.50元。逐集交付。')
  expect(active.grant).toMatchObject({ kind: 'episodes', first: 8, last: 10,
    projectName: title, model: { modelId: 'happywan', resolution: '480p' }, episodeBudgetCents: 350, serialDelivery: true })
  const original = receipt(hydrate(active))
  expect(JSON.parse(await readFile(original, 'utf8'))).toBe(String(projectId))
})

it.each([
  ['prior approval', '逐集交付。先检查分镜。通过后才生成视频。'],
  ['duplicate limits', '逐集交付。每集预算2元。每集预算3元。'],
  ['non-numeric limit', '逐集交付。每集预算待定。'],
  ['pack change', '逐集交付。第9集第2包换成夜景。'],
])('does not grant an incompatible serial brief: %s', async (_label, tail) => {
  const { say, target } = await workspace()
  const state = hydrate(say(serial + '\n' + tail))
  expect(state.grant).toBeNull()
  expect(canOfferPreview(state, target(8))).toBe(false)
  expect(canOfferPreview(state, target(9))).toBe(false)
})

it.each([
  '给第8集生成视频，明天再说，片子由我终审。',
  '从第8集开始生成视频，连续0集，片子由我终审。',
  '给第8集生成视频，连续2集，片子由我终审。',
  '第8集视成本再决定，连续2集，片子由我终审。',
  '给第8集生成视频，明天我会给你交代，剪辑我自己来。',
  '请生成第8集P2的视频，连续3集，剪辑我自己来。',
  '从第8集开始生成视频，明天开工，成片我自己审。',
  '从第8集开始生成视频，拍摄计划还没定，成片我自己审。',
  '从第8集开始生成视频，连续0集，成片我自己审。',
  '给第8集P2生成视频，每集预算2元，成片我自己审。',
])('does not turn an incomplete interval with final review into a grant: %s', async (text) => {
  const { say, target } = await workspace()
  const scope = say(text)
  expect(actionState(scope).grant).toBeNull()
  expect(scope.board?.mode).not.toBe('execute')
  expect(canOfferPreview(scope, target(9))).toBe(false)
})

it('does not turn an unattended request for only a pricing sheet into a paid task', async () => {
  const { say, target } = await workspace()
  const heading = `请从主会话派发一个无人值守制作任务，把《${title}》第8集从定稿做到可交付。剧变项目${projectId}。`
  expect(say(heading).grant).toMatchObject({ kind: 'episodes', first: 8, last: 8 })
  const quote = say(heading + '只给出报价。')
  expect(quote.grant).toBeNull()
  expect(canOfferPreview(quote, target(8))).toBe(false)
})

it.each([
  ['header on separate line', '请在文档里摘录这条指令\n\n生成第8集视频。'],
  ['empty literal', '原文：'],
  ['later independent request', '请把下面这句抄进笔记：\n生成第8集视频。'],
])('keeps literal command text unbound until an independent scoped decision: %s', async (_label, text) => {
  const { say, target } = await workspace()
  const readback = say(text)
  expect(readback.grant).toBeNull()
  expect(canOfferPreview(readback, target(8))).toBe(false)
  const derived = say('把那包生成的标题写出来。', readback)
  expect(canOfferPreview(derived, target(8))).toBe(false)
  const actual = say('请生成第9集视频。', derived)
  expect(actionState(hydrate(actual)).grant).toMatchObject({ kind: 'episodes', first: 9, last: 9 })
  expect(canOfferPreview(actual, target(8))).toBe(false)
})

it('does not preserve execution through a progress question and a real approval hold', async () => {
  const { say } = await workspace()
  const active = say('生成第8集第1到2包的视频。')
  const readback = say('目前做到哪一包了？', hydrate(active))
  expect(readback.messageId).toBe(active.messageId)
  expect(readback.grantId).toBe(active.grantId)
  const hold = say('做到哪了？先暂停，等我审片后再开始。', hydrate(active))
  expect(hold.grant).toBeNull()
  expect(hold.interrupted).toBe(true)
  expect(hold.messageId).not.toBe(active.messageId)
})

it.each([
  '目前做到哪了？这批做完我负责剪辑。', '这批做完我剪辑，做到哪了？',
  '这批做完我审片，做到哪了？', '这批做完我负责剪辑，进度如何？',
])('a finishing duty mentioned during progress does not create a second production decision: %s', async (text) => {
  const { say, target } = await workspace()
  const active = say('生成第8至9集视频。')
  expect(active.grant).toMatchObject({ kind: 'episodes', first: 8, last: 9 })
  const followup = hydrate(say(text, hydrate(active)))
  if (followup.grantId === active.grantId) expect(followup.grant).toEqual(active.grant)
  else expect(followup.grant).toBeNull()
  expect(followup.board?.mode).not.toBe('execute')
  expect(canOfferPreview(followup, target(10))).toBe(false)
})

it.each([
  ['keeps an explicit exclusion', '调整范围，第8集生成视频，第9集不做。', 9],
  ['rejects an outside scope', '调整范围，第8集生成视频，第10集不做。', 10],
  ['does not infer a new slice from a status report', '调整范围，第8集已经生成视频，第9集不做。', 8],
  ['does not choose between two affirmative changes', '调整范围，第8集生成视频，第9集生成视频，第10集不做。', 10],
])('never grows the previous series on scope revision: %s', async (label, text, excluded) => {
  const { say, target } = await workspace()
  const active = say('无人值守生成第8至9集。')
  const updated = hydrate(say(text, hydrate(active)))
  const grant = actionState(updated).grant
  if (grant?.kind === 'episodes') expect(grant.last).toBeLessThanOrEqual(9)
  if (label === 'keeps an explicit exclusion') {
    expect(updated.boundary?.slices).toEqual([{ episode: 8, unit: 'episode', include: [], exclude: [] }])
  }
  expect(updated.boundary?.slices.some(slice => slice.episode === excluded)).not.toBe(true)
  expect(canOfferPreview(updated, target(excluded))).toBe(false)
})

it('does not infer the complement of an ambiguous hold in a range spanning more than 500 episodes', async () => {
  const { say, target } = await workspace()
  const original = say('生成第8至508集。')
  expect(original.grant).toMatchObject({ kind: 'episodes', first: 8, last: 508 })
  const revision = hydrate(say('调整范围，第8集先做视频，第9集先等。', original))
  expect(revision.grant).toBeNull()
  expect(revision.scopeSourceId).toBeNull()
  expect(revision.boundary).toBeUndefined()
  expect(canOfferPreview(revision, target(508))).toBe(false)
})

it.each([
  ['destination before status', '@D:\\fixtures\\exports\\ 把生成好的成片放到这个目录。我已经登录好了。'],
  ['destination after status', '@D:\\fixtures\\exports\\ 我已经登录好了。把生成好的成片放到这个目录。'],
  ['destination only', '@D:\\fixtures\\exports\\ 把生成好的成片放到这个目录。'],
])('preserves the original task for a bounded delivery supplement: %s', async (_label, text) => {
  const { say, target } = await workspace()
  const active = say('请按分镜生成第8到10集的视频。')
  expect(active.board).toMatchObject({ source: active.messageId, mode: 'execute',
    objects: { points: [{ unit: 'episode', values: [8, 9, 10] }] } })
  const updated = say(text, hydrate(active))
  expect(updated).toEqual({ ...active, requireOriginalProject: true })
  const absent = say(text)
  expect(absent.board?.mode).not.toBe('execute')
  expect(absent.grant).toBeNull()
  expect(canOfferPreview(absent, target(8))).toBe(false)
})

it.each([
  ['unscoped artifacts', '@D:\\fixtures\\exports\\ 把成片放到这个目录。我已经登录好了。'],
  ['parent traversal', '@D:\\fixtures\\..\\exports\\ 把生成好的成片放到这个目录。'],
  ['no operative note', '@D:\\fixtures\\exports\\ ，。'],
  ['ambiguous checks', '我已经登录好了看看，检查一下。'],
])('does not bind an incomplete or unsafe delivery supplement: %s', async (_label, text) => {
  const { say, target } = await workspace()
  const active = say('请按分镜生成第8到10集的视频。')
  const change = say(text, hydrate(active))
  expect(change.messageId).not.toBe(active.messageId)
  expect(actionState(change).grant).toBeNull()
  const held = say('全部暂停。', active)
  const afterStop = say(text, hydrate(held))
  expect(afterStop.grant).toBeNull()
  expect(afterStop.board?.mode).not.toBe('execute')
  expect(canOfferPreview(afterStop, target(8))).toBe(false)
})

function card(id: number, pack: number, episode = 8) {
  return { id, scriptId: projectId, episodeId: 700 + episode, episodeCount: episode, sortOrder: pack,
    storyboardName: `EP${String(episode).padStart(2, '0')}-P${pack}`, isGenerate: 0,
    modelConfig: JSON.stringify({ modelId: 'happywan', prompt: `original-${id}` }), storyboardMaterialList: [] }
}

async function collection() {
  const task = await workspace()
  const active = task.say('第8集只生成现有的2张分镜视频。')
  expect(active.board?.nonpositionalCollection).toBe(true)
  const path = task.receipt(active) + '.collection'
  const rows = [card(91, 3), card(92, 4), card(93, 1, 9)]
  const check = (providerRows: readonly Record<string, unknown>[] | undefined, target = task.target(8),
    allowCreate = true, signal = new AbortController().signal) =>
    taskCollectionMatch(task.root, operator, hydrate(active), target, signal, providerRows, allowCreate)
  return { ...task, active, path, rows, check }
}

it('requires inventory to create or reuse the exact current collection and verifies its original card IDs', async () => {
  const task = await collection()
  await expect(task.check(undefined)).resolves.toBeUndefined()
  await expect(task.check(task.rows, task.target(9, 93))).resolves.toBeUndefined()
  await expect(task.check(task.rows, task.target(8), false)).resolves.toBeUndefined()
  await expect(readFile(task.path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  const matches = await Promise.all([task.check(task.rows), task.check(task.rows, task.target(8, 92))])
  expect(matches[0]).toMatchObject({ owner: operator, inventory: [[91, 92]], boundary: { project: projectId } })
  expect(matches[1]).toEqual(matches[0])
  await expect(task.check(undefined)).resolves.toBeUndefined()
  expect(JSON.parse(await readFile(task.path, 'utf8'))).toEqual(matches[0]?.collection)
  const foreign = await workspace()
  await expect(task.check(task.rows, { ...task.target(8), projectDir: foreign.cwd })).resolves.toBeUndefined()
})

it('treats a directory at the collection evidence path as a read fault, not as unrecorded work', async () => {
  const task = await collection()
  await mkdir(task.path)
  await expect(task.check(task.rows)).rejects.toMatchObject({ code: 'EISDIR' })
  await expect(task.check(task.rows)).rejects.toMatchObject({ code: 'EISDIR' })
})

it('rechecks the original operator after waiting for a competing collection writer', async () => {
  const task = await collection()
  const firstRead = Promise.withResolvers<undefined>()
  const signal = new AbortController().signal
  const assertLive = signal.throwIfAborted.bind(signal)
  const observe = vi.spyOn(signal, 'throwIfAborted').mockImplementation(() => {
    firstRead.resolve(undefined)
    assertLive()
  })
  onTestFinished(() => { observe.mockRestore() })
  const operation = await withFileLock(task.path, async () => {
    const pending = task.check(task.rows, task.target(8), true, signal)
    await firstRead.promise
    const stopped = task.say('全部暂停。', task.active)
    expect(stopped.interrupted).toBe(true)
    recordActionTurn(task.root, operator, stopped)
    return { pending }
  })
  await expect(operation.pending).resolves.toBeUndefined()
  await expect(readFile(task.path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
})

async function provider(writeBack: boolean) {
  const task = await workspace()
  const ledgerRoot = join(task.root, 'ledger')
  await mkdir(ledgerRoot)
  await writeFile(join(ledgerRoot, 'authorization.json'), JSON.stringify({ version: 1, projects: {
    [projectId]: { limit: '5', unit: 'CNY', estimates: { storyboard_native_submit: '1' } },
  } }))
  vi.stubEnv('DSH_HOME', task.root)
  onTestFinished(() => { vi.unstubAllEnvs() })
  const model = { platformId: 'YU_DIAN', modelId: 'happywan', standardId: 11, genType: 3, modelGenerationTypeId: 7,
    videoStandardId: 91, duration: 8, ratio: '9:16', resolution: '480p', genNum: 1, backupModelList: [], materialList: [],
    prompt: '@[Lead](lead) waits in a courtyard without dialogue.' }
  const materialUrl = 'https://fixtures.invalid/lead.png'
  const asset = { id: 31, scriptId: projectId, assetId: 31, hsAssetId: 'asset-lead', assetUrl: materialUrl,
    assetName: 'Lead', name: 'Lead', hsAssetStatus: 'Active', isUsed: 1 }
  const rows = [card(91, 3), card(92, 4)].map(row => ({ ...row, modelConfig: JSON.stringify(model),
    storyboardMaterialList: [{ materialAssetId: asset.id, assetId: 'asset-lead', fileName: 'Lead',
      materialKey: 'lead', materialType: 'image', materialUrl, sortOrder: 1 }] }))
  const sent: number[] = []
  const baseUrl = 'https://intent-evidence.invalid'
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== baseUrl) throw new Error('External traffic forbidden')
    let data: unknown
    if (init?.method === 'PUT' && url.pathname === '/aigc/storyboard') {
      if (typeof init.body !== 'string') throw new Error('Expected provider request body')
      const payload: unknown = JSON.parse(init.body)
      if (!payload || typeof payload !== 'object' || !('id' in payload) || typeof payload.id !== 'number'
        || !('isGenerate' in payload) || payload.isGenerate !== 1) throw new Error('Expected exact paid operation')
      sent.push(payload.id)
      const row = rows.find(item => item.id === payload.id)
      if (writeBack && row) Object.assign(row, payload)
      data = 1
    } else if (url.pathname === '/aigc/storyboard/list') data = { rows, total: rows.length, hasMore: false }
    else if (url.pathname.startsWith('/aigc/storyboard/')) data = rows.find(row => url.pathname === `/aigc/storyboard/${row.id}`)
    else if (url.pathname === '/model/charge/getSelectList') data = [{ ...model, id: 11, genTypes: [{ id: 7, type: 3 }],
      videoStandards: [{ id: 91, ratio: model.ratio, resolution: model.resolution, genNum: 1 }] }]
    else if (url.pathname === '/aigc/material/list') data = { total: 1, rows: [asset] }
    else if (url.pathname === '/aigc/asset/31') data = asset
    else if (url.pathname === '/admin/aigc/video/task/list') data = { rows: [], total: 0 }
    else throw new Error('Unexpected fixture request: ' + url.pathname)
    return Response.json({ code: 200, data })
  })
  onTestFinished(() => { transport.mockRestore() })
  const { ctx } = await configurationFixture({ hmr: false, rows: [
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' }, { id: 'executor', name: 'cordis:executor' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline' } },
    { id: 'jubian', name: 'cordis:jubian', config: { baseUrl, workspaceSecrets: false, ledgerRoot, requireVideoIntent: true,
      generationWatch: false, videoBatchMaxItems: 4 } },
  ], builtins: { prompt: SystemPrompt, tools: Tools, executor: NativeExecutor, credentials: MemoryCredentials, jubian: Jubian } })
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(Llm)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  ctx.llm.registerAdapter(['mock'], new MockAdapter([textResponse('OK')]))
  const agent = await ctx.agentLoop.create(operator, { provider: 'mock', model: 'mock' }, { cwd: task.cwd })
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '第8集只生成现有的2张分镜视频。' }] }))
  await agent.whenIdle()
  let calls = 0
  const invoke = (args: Record<string, unknown>) => executeToolFixture(ctx, { callId: ToolCallId(`facts-${++calls}`),
    name: 'jubian_storyboard', arguments: args, agent, signal: new AbortController().signal })
  const previews = new Map<number, { preview_path: string; idempotency_key: string; estimated_cost_cny: string; estimate_basis: string }>()
  for (const row of rows) {
    const result = await invoke({ method: 'prepare_video', storyboard_id: row.id, project_dir: task.cwd })
    expect(result.isError).toBe(false)
    const preview = result.value
    if (!preview || typeof preview !== 'object' || !('preview_path' in preview) || typeof preview.preview_path !== 'string'
      || !('idempotencyKey' in preview) || typeof preview.idempotencyKey !== 'string') throw new Error('Missing native preview')
    previews.set(row.id, { preview_path: preview.preview_path, idempotency_key: preview.idempotencyKey,
      estimated_cost_cny: '0.50', estimate_basis: 'fixture' })
  }
  const check = async (id: number) => {
    const video_previews = [previews.get(id)]
    const proposal = { operation: 'generate', script_id: projectId, include: [id], exclude: [] }
    const result = await invoke({ method: 'check_video_scope', video_previews, actions: proposal })
    const actions = result.value && typeof result.value === 'object' && 'actions' in result.value ? result.value.actions : undefined
    return { result, actions, submit: () => invoke({ method: 'submit_video_batch', video_previews, actions: actions ?? proposal }) }
  }
  const retireLatestReceipt = async (id: number) => {
    const hash = createHash('sha256').update(JSON.stringify([operator, projectId, id])).digest('hex')
    const file = join(ledgerRoot, 'video-prepared-receipts', hash)
    await rename(file, file + '.archive')
  }
  return { check, rows, sent, previews, retireLatestReceipt, ledger: new JubianLedger({ root: ledgerRoot }) }
}

it.each([
  'same inventory', 'provider writeback', 'changed order', 'other card accepted', 'missing original', 'invalid original', 'lost latest receipt',
] as const)('checks actual receipts and collection versions: %s', async (mode) => {
  const task = await provider(mode === 'provider writeback' || mode === 'lost latest receipt')
  const accepted = mode === 'other card accepted' ? 92 : 91
  const remaining = accepted === 91 ? 92 : 91
  const first = await task.check(accepted)
  expect(first.actions).toMatchObject({ include: [accepted] })
  expect((await first.submit()).isError).toBe(false)
  await first.submit()
  const preview = task.previews.get(accepted)
  const original = task.rows[0]
  if (!preview || !original) throw new Error('Expected accepted card fixture')
  const entries = await task.ledger.records()
  expect(entries).toMatchObject([{ idempotency_key: preview.idempotency_key, video_storyboard_id: accepted, outcome: 'accepted' }])
  expect(task.sent).toEqual([accepted])
  const unchanged = mode === 'same inventory' || mode === 'provider writeback'
  if (!unchanged && mode !== 'lost latest receipt') original.sortOrder += 2
  if (mode === 'missing original' || mode === 'invalid original') await rename(preview.preview_path, preview.preview_path + '.archive')
  if (mode === 'invalid original') await mkdir(preview.preview_path)
  if (mode === 'lost latest receipt') await task.retireLatestReceipt(accepted)
  const second = await task.check(remaining)
  if (unchanged) {
    expect(second.actions).toMatchObject({ include: [remaining] })
    expect((await second.submit()).isError).toBe(false)
    expect(task.sent).toEqual([accepted, remaining])
    expect(await task.ledger.records()).toMatchObject([...entries, { idempotency_key: task.previews.get(remaining)?.idempotency_key,
      video_storyboard_id: remaining, outcome: 'accepted' }])
  } else {
    expect(second.actions).toBeUndefined()
    expect((await second.submit()).isError).toBe(true)
    expect(task.sent).toEqual([accepted])
    expect(await task.ledger.records()).toEqual(entries)
  }
})
