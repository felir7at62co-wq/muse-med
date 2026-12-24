import { mkdir, mkdtemp, readFile, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import Llm, { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import * as Persistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools from '@deepseek-ai/dsh-tools'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'
import { contextPath, paidVideoIntent } from '../src/video-intent.ts'

const scriptId = 531
const day = 581
const night = 582
const nextDay = 583
const output = z.object({ preview_path: z.string().min(1), idempotencyKey: z.string().min(1) })
const complement = '请生成第8集视频，排除有小猫的镜头。'
const skipCast = '排除有小猫的镜头。'

function transport() {
  const origin = 'https://intent-state.invalid'
  const model = { modelId: 'happywan', platformId: 'YU_DIAN', standardId: 11, videoStandardId: 91,
    modelGenerationTypeId: 7, genType: 3, duration: 8, genNum: 1, ratio: '9:16', resolution: '480p',
    materialList: [], backupModelList: [] }
  const boatman = { id: 63, scriptId, name: '船夫', key: 'boatman', assetUrl: origin + '/boatman.png' }
  const kitten = { id: 64, scriptId, name: '小猫', key: 'cat', assetUrl: origin + '/cat.png' }
  const images = [boatman, kitten]
  const rows = [day, night, nextDay].map((id) => {
    const image = id === night ? kitten : boatman
    const episode = id === nextDay ? 9 : 8
    const pack = id === night ? 2 : 1
    return {
      id, scriptId, episodeCount: episode, episodeId: 599 + episode, sortOrder: pack, isGenerate: 0,
      storyboardName: 'EP0' + String(episode) + '-P' + String(pack),
      modelConfig: JSON.stringify({ ...model, prompt: '@[' + image.name + '](' + image.key + ') 出镜人物：' + image.name
        + (id === night ? '；场景：月夜庭院。' : '；场景：白天庭院。') }),
      storyboardMaterialList: [{ materialAssetId: image.id, assetId: 'asset-' + image.key, materialKey: image.key,
        materialType: 'image', materialUrl: image.assetUrl, fileName: image.name, sortOrder: 1 }],
    }
  })
  const reads = new Map<string, unknown>([
    ['/aigc/storyboard/list', { rows, total: rows.length, hasMore: false }],
    ['/admin/aigc/video/task/list', { rows: [], total: 0 }],
    ['/model/charge/getSelectList', [{ ...model, id: model.standardId, genTypes: [{ id: 7, type: 3 }],
      videoStandards: [{ id: 91, ratio: model.ratio, resolution: model.resolution, genNum: 1 }] }]],
    ['/aigc/material/list', { total: images.length, rows: images.map(image => ({ ...image,
      assetId: image.id, hsAssetId: 'asset-' + image.key, assetName: image.name, hsAssetStatus: 'Active', isUsed: 1 })) }],
  ])
  for (const image of images) reads.set('/aigc/asset/' + String(image.id), image)
  for (const row of rows) reads.set('/aigc/storyboard/' + String(row.id), row)
  const writes: number[] = []
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (request, init) => {
    const url = new URL(request instanceof Request ? request.url : String(request))
    if (url.origin !== origin) throw new Error('Unexpected service')
    if (init?.method === 'PUT' && url.pathname === '/aigc/storyboard' && typeof init.body === 'string') {
      writes.push(z.object({ id: z.number(), isGenerate: z.literal(1) }).parse(JSON.parse(init.body)).id)
      return Response.json({ code: 200, data: 1 })
    }
    if (init?.method !== 'GET' || !reads.has(url.pathname)) throw new Error('Unexpected route: ' + url.pathname)
    return Response.json({ code: 200, data: reads.get(url.pathname) })
  })
  onTestFinished(() => { fetcher.mockRestore() })
  return { origin, writes }
}

async function host() {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'intent-state-531-')))
  const ledger = new JubianLedger({ root: join(workspace, 'ledger') })
  const session = SessionId('intent-state-531')
  const remote = transport()
  vi.stubEnv('DSH_HOME', workspace)
  await mkdir(ledger.root)
  await writeFile(join(workspace, 'project_config.json'), JSON.stringify({ jubian_script_id: scriptId }))
  await writeFile(join(ledger.root, 'authorization.json'), JSON.stringify({ version: 1,
    projects: { [scriptId]: { unit: 'CNY', limit: '2.00', estimates: { storyboard_native_submit: '0.50' } } } }))
  const mount = async (resume: boolean) => {
    const { ctx } = await configurationFixture({ hmr: false, builtins: {
      credentials: MemoryCredentials, prompt: SystemPrompt, tools: Tools, executor: NativeExecutor, jubian: Jubian,
    }, rows: [
      { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline' } },
      { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' }, { id: 'executor', name: 'cordis:executor' },
      { id: 'jubian', name: 'cordis:jubian', config: { baseUrl: remote.origin, ledgerRoot: ledger.root,
        workspaceSecrets: false, requireVideoIntent: true, generationWatch: false } },
    ] })
    await ctx.plugin(Llm)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(Persistence, { root: join(workspace, 'sessions'), compression: 'none' })
    await ctx.plugin(AgentLoop, { agents: [] })
    ctx.llm.registerAdapter(['mock'], new MockAdapter(Array.from({ length: 8 }, () => textResponse('OK'))))
    const agent = resume ? (await ctx.agents.resume({ resumeSessionId: session })).agent
      : await ctx.agentLoop.create(session, { provider: 'mock', model: 'mock' }, { cwd: workspace })
    const projection = await ctx.sessionProjections.register(paidVideoIntent)
    return { ctx, agent, current: () => projection.stateOf(agent.session) }
  }
  let active = await mount(false)
  onTestFinished(async () => {
    await active.ctx.fiber.dispose()
    vi.unstubAllEnvs()
    await rm(workspace, { recursive: true, force: true })
  })
  const say = async (text: string) => {
    active.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await active.agent.whenIdle()
    return active.current()
  }
  let counter = 0
  const invoke = (method: string, args: object) => executeToolFixture(active.ctx, { name: 'jubian_storyboard',
    agent: active.agent, callId: ToolCallId('intent-state-' + String(++counter)), arguments: { method, ...args },
    signal: new AbortController().signal })
  const prepare = async (id: number) => {
    const prepared = await invoke('prepare_video', { storyboard_id: id, project_dir: workspace })
    expect(prepared.isError, JSON.stringify(prepared.content)).toBe(false)
    const receipt = output.parse(prepared.value)
    return { preview_path: receipt.preview_path, idempotency_key: receipt.idempotencyKey,
      estimated_cost_cny: '0.50', estimate_basis: 'fixture' }
  }
  const untouched = async () => {
    expect(remote.writes).toEqual([])
    expect(await ledger.records()).toEqual([])
  }
  const current = () => active.current()
  const restart = async () => {
    await active.ctx.sessions.flush(active.agent.session)
    await active.ctx.fiber.dispose()
    active = await mount(true)
  }
  return { current, restart, say, invoke, prepare, untouched, ledger, session, writes: remote.writes }
}

it('MED-531 removes only the previous exclusion and keeps an unresolved positive filter on restart', async () => {
  const task = await host()
  const ordered = await task.say('把第8集的夜景分镜生成视频。')
  const inclusion = ordered.conditions?.include
  expect(inclusion).toEqual({ source: ordered.messageId, clause: 1 })
  await task.say(skipCast)
  expect(task.current().conditions).toMatchObject({ include: inclusion, exclude: { episodes: [8] } })
  await task.say('撤销之前的排除要求。')
  expect(task.current().conditions?.include).toEqual(inclusion)
  expect(task.current().conditions?.exclude).toBeUndefined()
  expect(task.current().grant).toBeNull()
  await task.restart()
  expect(task.current().conditions?.include).toEqual(inclusion)
  const candidate = await task.prepare(day)
  const checked = await task.invoke('check_video_scope', candidate)
  expect(checked.value).not.toHaveProperty('actions.checked_ref')
  expect((await task.invoke('submit_video', candidate)).isError).toBe(true)
  await task.untouched()
})

it('MED-531 retains an episode-specific exclusion when the user names an overlapping range', async () => {
  const task = await host()
  await task.say('第8集生成第1包的视频。')
  const pending = await task.say(skipCast)
  expect(pending.conditions?.exclude).toMatchObject({ episodes: [8] })
  const resumed = await task.say('请生成第8集。')
  expect(resumed.conditions?.exclude).toEqual(pending.conditions?.exclude)
  await task.restart()
  expect(task.current().conditions?.exclude).toEqual(pending.conditions?.exclude)
  const candidate = await task.prepare(night)
  const checked = await task.invoke('check_video_scope', candidate)
  expect(checked.value).toMatchObject({ put_sent: false,
    scope_recovery: { reason: 'object_filter_unverified', grants_approval: false } })
  expect(checked.value).not.toHaveProperty('actions.checked_ref')
  expect((await task.invoke('submit_video', candidate)).isError).toBe(true)
  await task.untouched()
})

it('MED-531 refuses an exclusion amendment with no verifiable episode from the previous order', async () => {
  const task = await host()
  const order = await task.say('提交分镜卡582')
  expect(order.grant).toEqual({ kind: 'storyboard', id: night })
  const candidate = await task.prepare(night)
  expect((await task.invoke('check_video_scope', candidate)).value).toMatchObject({
    put_sent: false, items: [{ status: 'covered', storyboard_id: night, idempotency_key: candidate.idempotency_key }],
  })
  const stopped = await task.say(skipCast)
  expect(stopped.grant).toBeNull()
  expect(stopped.interrupted).toBe(true)
  await task.restart()
  expect(task.current().grant).toBeNull()
  expect(task.current().conditions?.exclude?.episodes).toBeUndefined()
  const checked = await task.invoke('check_video_scope', candidate)
  expect(checked.value).not.toHaveProperty('actions.checked_ref')
  expect((await task.invoke('submit_video', candidate)).isError).toBe(true)
  await task.untouched()
})

it('MED-531 freezes only the exact two-clause complement from the original user turn', async () => {
  const task = await host()
  const amended = await task.say(complement)
  if (!amended.messageId) throw new Error('Missing operator message')
  expect(amended.boundary?.exclusion).toEqual({ action: 1, clause: 2, label: '小猫' })
  const receipt = contextPath(task.ledger.root, task.session, amended.messageId) + '.object'
  expect(JSON.parse(await readFile(receipt, 'utf8'))).toEqual({ script: scriptId, label: '小猫', exclude: true })
  const candidate = await task.prepare(day)
  const checked = await task.invoke('check_video_scope', { video_previews: [candidate],
    actions: { operation: 'generate', script_id: scriptId, include: [day], exclude: [night] } })
  expect(checked.value, JSON.stringify(checked.value)).toMatchObject({ put_sent: false, actions: { include: [day], exclude: [night] } })
  expect(checked.value).toHaveProperty('actions.checked_ref', expect.stringMatching(/^[a-f0-9]{64}$/u))
  await task.untouched()
})

it('MED-531 does not split out an object complement from an order with an additional clause', async () => {
  const task = await host()
  const pending = await task.say('请生成第8集视频，排除有小猫的镜头，做完我来终审。')
  if (!pending.messageId) throw new Error('Missing operator message')
  expect(pending.conditions?.exclude).toMatchObject({ clause: 2, episodes: [8] })
  await expect(readFile(contextPath(task.ledger.root, task.session, pending.messageId) + '.object'))
    .rejects.toMatchObject({ code: 'ENOENT' })
  const candidate = await task.prepare(day)
  const checked = await task.invoke('check_video_scope', { video_previews: [candidate],
    actions: { operation: 'generate', script_id: scriptId, include: [day], exclude: [night] } })
  expect(checked.value).not.toHaveProperty('actions.checked_ref')
  expect((await task.invoke('submit_video', candidate)).isError).toBe(true)
  await task.untouched()
})

it('MED-531 never attaches a filter without episode evidence to a later independent assignment', async () => {
  const task = await host()
  const pending = await task.say('生成本剧全部视频，过滤夜景。')
  expect(pending.grant).toBeNull()
  expect(pending.conditions?.exclude).toEqual({ source: pending.messageId, clause: 2 })
  const original = await task.prepare(night)
  const blocked = await task.invoke('check_video_scope', original)
  expect(blocked.value).not.toHaveProperty('actions.checked_ref')
  expect((await task.invoke('submit_video', original)).isError).toBe(true)
  await task.restart()
  expect(task.current().conditions?.exclude).toEqual(pending.conditions?.exclude)
  const separate = await task.say('请另做第8集的视频。')
  expect(separate.boundary?.slices).toMatchObject([{ episode: 8 }])
  expect(separate.conditions?.exclude).toBeUndefined()
  const fresh = await task.prepare(night)
  expect(fresh.idempotency_key).toBe(original.idempotency_key)
  const checked = await task.invoke('check_video_scope', { video_previews: [fresh],
    actions: { operation: 'generate', script_id: scriptId, include: [night], exclude: [] } })
  expect(checked.value).toMatchObject({ put_sent: false, actions: { include: [night] },
    items: [{ status: 'covered', storyboard_id: night, idempotency_key: fresh.idempotency_key }] })
  await task.untouched()
})

it('MED-531 never revives the old excluded episode when the user retires it and commissions another', async () => {
  const task = await host()
  const pending = await task.say('请生成第8集的夜景视频，排除有小猫的镜头。')
  expect(pending.conditions?.exclude).toMatchObject({ episodes: [8] })
  expect(pending.grant).toBeNull()
  const original = await task.prepare(night)
  const stopped = await task.say('第8集不做了。')
  expect(stopped.interrupted).toBe(true)
  expect(stopped.conditions?.exclude).toEqual(pending.conditions?.exclude)
  await task.restart()
  const separate = await task.say('请另做第9集的视频。')
  expect(separate.boundary?.slices).toMatchObject([{ episode: 9 }])
  expect(separate.conditions?.exclude).toBeUndefined()
  expect((await task.invoke('submit_video', original)).isError).toBe(true)
  const fresh = await task.prepare(nextDay)
  const actions = { operation: 'generate', script_id: scriptId, include: [nextDay], exclude: [] }
  const request = { video_previews: [fresh], actions }
  const checked = await task.invoke('check_video_scope', request)
  expect(checked.value).toMatchObject({ put_sent: false, actions: { include: [nextDay] },
    items: [{ status: 'covered', storyboard_id: nextDay, idempotency_key: fresh.idempotency_key }] })
  const checkedActions = z.object({ actions: z.looseObject({ checked_ref: z.string().length(64) }) }).parse(checked.value).actions
  await task.untouched()
  for (const replayed of [false, true]) {
    const submitted = await task.invoke('submit_video_batch', { ...request, actions: checkedActions })
    expect(submitted.value).toMatchObject({ results: [{ idempotency_key: fresh.idempotency_key, put_sent: !replayed, replayed }] })
    expect(task.writes).toEqual([nextDay])
    expect(await task.ledger.records()).toMatchObject([{
      video_storyboard_id: nextDay, idempotency_key: fresh.idempotency_key, quoted_amount: '0.50', outcome: 'accepted',
    }])
  }
})

it('MED-531 does not attach a pending exclusion to an unresolved reference to a prior preview', async () => {
  const task = await host()
  await task.say('先看第8集的视频预览。')
  const candidate = await task.prepare(day)
  const order = await task.say('把刚才这张分镜卡生成视频。')
  expect(order.board).toMatchObject({ mode: 'execute' })
  expect(order.board?.objects.points).toEqual([])
  const unresolved = await task.say(skipCast)
  expect(unresolved.conditions?.exclude?.episodes).toBeUndefined()
  const checked = await task.invoke('check_video_scope', candidate)
  expect(checked.value).not.toHaveProperty('actions.checked_ref')
  expect((await task.invoke('submit_video', candidate)).isError).toBe(true)
  await task.untouched()
})

it('MED-531 keeps a previously checked card and its exact key when the authorization directory is unreadable', async () => {
  const task = await host()
  await task.say('请生成第8集。')
  const candidate = await task.prepare(day)
  const before = await task.invoke('check_video_scope', candidate)
  expect(before.value).toMatchObject({ put_sent: false, items: [{ status: 'covered', storyboard_id: day,
    idempotency_key: candidate.idempotency_key }] })
  const folder = join(task.ledger.root, 'video-intent-projects')
  await mkdir(folder, { recursive: true })
  const backup = join(task.ledger.root, 'grants-original')
  await rename(folder, backup)
  await writeFile(folder, 'unreadable directory fixture')
  await task.restart()
  const refused = await task.invoke('submit_video', candidate)
  expect(refused.error?.info).toMatchObject({ code: 'JUBIAN_LEDGER_INTEGRITY' })
  expect(refused.error?.message).toContain('保留原预览和原键')
  expect(await readFile(folder, 'utf8')).toBe('unreadable directory fixture')
  await task.untouched()
  await unlink(folder)
  await rename(backup, folder)
  const restored = await task.invoke('check_video_scope', candidate)
  expect(restored.value).toMatchObject({ put_sent: false, items: [{ status: 'covered', storyboard_id: day,
    idempotency_key: candidate.idempotency_key }] })
  await task.untouched()
})
