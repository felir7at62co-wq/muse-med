import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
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
import { paidVideoIntent } from '../src/video-intent.ts'

const scriptId = 814
const baseUrl = 'https://preserve.invalid'
const held = [811, 705]
const active = [413, 271]
const outside = 961
const completed = '第41、42集的视频同事已经做完了，原样保留；'
const produce = '请把第43和第44集做成视频。'

function projectTransport(nightCards: readonly number[]) {
  const model = { modelId: 'happywan', platformId: 'YU_DIAN', standardId: 11, videoStandardId: 91,
    modelGenerationTypeId: 7, genType: 3, duration: 8, genNum: 1, ratio: '9:16', resolution: '480p',
    materialList: [], backupModelList: [] }
  const asset = { id: 63, scriptId, name: '木桥', assetUrl: baseUrl + '/bridge.png' }
  const rows = [...held, ...active, outside].map((id, index) => ({
    id, scriptId, episodeCount: 41 + index, episodeId: 600 + index, sortOrder: 1, isGenerate: 0,
    storyboardName: 'EP' + String(41 + index) + '-P1',
    modelConfig: JSON.stringify({ ...model, prompt: '@[木桥](bridge) '
      + (nightCards.includes(id) ? '夜晚，桥下水面映出月光。' : '白天，桥下水面泛起涟漪。') }),
    storyboardMaterialList: [{ materialAssetId: asset.id, assetId: 'asset-bridge', materialKey: 'bridge',
      materialType: 'image', materialUrl: asset.assetUrl, fileName: asset.name, sortOrder: 1 }],
  }))
  const reads = new Map<string, unknown>([
    ['/aigc/storyboard/list', { rows, total: rows.length, hasMore: false }],
    ['/admin/aigc/video/task/list', { rows: [], total: 0 }],
    ['/model/charge/getSelectList', [{ ...model, id: model.standardId, genTypes: [{ id: 7, type: 3 }],
      videoStandards: [{ id: 91, ratio: model.ratio, resolution: model.resolution, genNum: 1 }] }]],
    ['/aigc/asset/63', asset],
    ['/aigc/material/list', { total: 1, rows: [{ ...asset, assetId: asset.id, hsAssetId: 'asset-bridge',
      assetName: asset.name, hsAssetStatus: 'Active', isUsed: 1 }] }],
  ])
  for (const row of rows) reads.set('/aigc/storyboard/' + String(row.id), row)
  const sent: number[] = []
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== baseUrl) throw new Error('Unexpected service')
    if (init?.method === 'PUT' && url.pathname === '/aigc/storyboard' && typeof init.body === 'string') {
      const order = z.object({ id: z.number(), isGenerate: z.literal(1) }).parse(JSON.parse(init.body))
      sent.push(order.id)
      return Response.json({ code: 200, data: 1 })
    }
    if (!reads.has(url.pathname)) throw new Error('Unexpected route ' + url.pathname)
    return Response.json({ code: 200, data: reads.get(url.pathname) })
  })
  onTestFinished(() => { transport.mockRestore() })
  return sent
}

async function assignment(nightCards: readonly number[] = []) {
  const project = await mkdtemp(join(tmpdir(), 'completed-work-'))
  const ledgerRoot = join(project, 'ledger')
  vi.stubEnv('DSH_HOME', project)
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(project, { recursive: true, force: true })
  })
  await mkdir(ledgerRoot)
  await writeFile(join(project, 'project_config.json'), JSON.stringify({ jubian_script_id: scriptId }))
  await writeFile(join(ledgerRoot, 'authorization.json'), JSON.stringify({ version: 1,
    projects: { [scriptId]: { unit: 'CNY', limit: '1.00', estimates: { storyboard_native_submit: '0.50' } } } }))
  const sent = projectTransport(nightCards)
  const ledger = new JubianLedger({ root: ledgerRoot })
  const session = SessionId('completed-and-assigned')
  const mount = async (resume: boolean) => {
    const { ctx } = await configurationFixture({ hmr: false, builtins: {
      credentials: MemoryCredentials, prompt: SystemPrompt, tools: Tools, executor: NativeExecutor, jubian: Jubian,
    }, rows: [
      { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline' } },
      { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' }, { id: 'executor', name: 'cordis:executor' },
      { id: 'jubian', name: 'cordis:jubian', config: { baseUrl, ledgerRoot, workspaceSecrets: false, requireVideoIntent: true } },
    ] })
    await ctx.plugin(Llm)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(Persistence, { root: join(project, 'sessions'), compression: 'none' })
    await ctx.plugin(AgentLoop, { agents: [] })
    ctx.llm.registerAdapter(['mock'], new MockAdapter(Array.from({ length: 5 }, () => textResponse('OK'))))
    const agent = resume ? (await ctx.agents.resume({ resumeSessionId: session })).agent
      : await ctx.agentLoop.create(session, { provider: 'mock', model: 'mock' }, { cwd: project })
    const projection = await ctx.sessionProjections.register(paidVideoIntent)
    return { ctx, agent, state: () => projection.stateOf(agent.session) }
  }
  let host = await mount(false)
  const restart = async () => {
    await host.ctx.sessions.flush(host.agent.session)
    await host.ctx.fiber.dispose()
    host = await mount(true)
  }
  const say = async (text: string) => {
    host.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await host.agent.whenIdle()
    return host.state()
  }
  let calls = 0
  const invoke = (method: string, args: Record<string, unknown>) => executeToolFixture(host.ctx, { name: 'jubian_storyboard',
    callId: ToolCallId('preserve-' + String(++calls)), agent: host.agent, arguments: { method, ...args }, signal: new AbortController().signal })
  const prepare = async (include: number[]) => {
    const previews = []
    for (const storyboard_id of include) {
      const prepared = await invoke('prepare_video', { storyboard_id, project_dir: project })
      expect(prepared.isError, JSON.stringify(prepared.content)).toBe(false)
      const card = z.object({ preview_path: z.string(), idempotencyKey: z.string() }).parse(prepared.value)
      previews.push({ preview_path: card.preview_path, idempotency_key: card.idempotencyKey,
        estimated_cost_cny: '0.50', estimate_basis: 'fixture' })
    }
    return { video_previews: previews, actions: { operation: 'generate', script_id: scriptId, include } }
  }
  const check = async (include: number[]) => {
    const request = await prepare(include)
    const result = await invoke('check_video_scope', request)
    expect(result.isError, JSON.stringify(result.content)).toBe(false)
    const receipt = z.object({ put_sent: z.literal(false), actions: z.looseObject({ checked_ref: z.string().length(64) }).optional() })
      .parse(result.value)
    return { value: result.value, checked: receipt.actions, keys: request.video_previews.map(card => card.idempotency_key),
      submit: () => invoke('submit_video_batch', { ...request, actions: receipt.actions ?? request.actions }) }
  }
  const untouched = async () => {
    expect(sent).toEqual([])
    expect(await ledger.records()).toEqual([])
  }
  return { check, prepare, invoke, state: () => host.state(), say, restart, untouched, sent, ledger }
}

it('MED-487 narrows an active order across a restart and pays once on the two surviving keys', async () => {
  const task = await assignment()
  await task.say('请你把第41到44集做成视频。')
  const prior = await task.check(held)
  expect(prior.checked).toMatchObject({ include: held })
  const current = await task.say('第41，42集的视频同事已经做完了，原样保留；' + produce)
  expect(current.excluded).toEqual([41, 42])
  expect(current.conditions).toBeUndefined()
  expect((await prior.submit()).isError).toBe(true)
  const before = await task.check(active)
  expect(before.checked).toMatchObject({ include: active })
  await task.restart()
  expect(task.state().excluded).toEqual([41, 42])
  for (const ids of [held, [outside], [811, 413]]) {
    const rejected = await task.check(ids)
    expect(rejected.checked).toBeUndefined()
    expect((await rejected.submit()).isError).toBe(true)
  }
  const cold = await task.check(active)
  expect(cold.checked).toMatchObject({ include: active })
  expect(cold.keys).toEqual(before.keys)
  expect(cold.value).toMatchObject({ selection: { idempotency_keys: cold.keys },
    items: active.map((storyboard_id, index) => ({ storyboard_id, idempotency_key: cold.keys[index], status: 'covered' })) })
  await task.untouched()
  for (const replayed of [false, true]) {
    const submission = await cold.submit()
    expect(submission.value, JSON.stringify(submission.content)).toMatchObject({
      results: cold.keys.map(idempotency_key => ({ idempotency_key, put_sent: !replayed, replayed })),
    })
    expect(task.sent.toSorted()).toEqual(active.toSorted())
    const payments = await task.ledger.records()
    expect(payments).toHaveLength(2)
    for (const [index, key] of cold.keys.entries()) {
      expect(payments.find(record => record.idempotency_key === key)).toMatchObject({
        video_storyboard_id: active[index], outcome: 'accepted', quoted_amount: '0.50', quote_unit: 'CNY',
      })
    }
  }
})

it.each([
  { prior: '', instruction: completed + '把第43集的夜景生成视频。', clause: 3 },
  { prior: '', instruction: '第41,42集的视频同事已做完，原样保留；把第43、44集的夜景生成视频。', clause: 3 },
  { prior: '把第41到44集的夜景生成视频。', instruction: completed + produce, clause: 1 },
])('MED-487 keeps the original filter after removing only the completed facts: $prior / $instruction', async ({ prior, instruction, clause }) => {
  const task = await assignment()
  const original = prior ? await task.say(prior) : undefined
  const current = await task.say(instruction)
  const source = original?.messageId ?? current.messageId
  expect(current.excluded).toEqual([41, 42])
  expect(current.conditions?.include).toEqual({ source, clause })
  await task.restart()
  expect(task.state().conditions?.include).toEqual({ source, clause })
  const batch = await task.check([413])
  expect(batch.checked).toBeUndefined()
  expect(batch.value).toMatchObject({ scope_recovery: { reason: 'object_filter_unverified', grants_approval: false } })
  expect((await batch.submit()).isError).toBe(true)
  await task.untouched()
})

it.each(['暂停。', '改由同事生成第43集。', '本批最多0.99元。'])(
  'MED-487 rejects the old keys after %s and a restart', async (change) => {
    const task = await assignment()
    await task.say(completed + produce)
    const original = await task.check(active)
    expect(original.checked).toMatchObject({ include: active })
    await task.say(change)
    await task.restart()
    expect((await original.submit()).isError).toBe(true)
    expect((await task.check(active)).checked).toBeUndefined()
    await task.untouched()
  })

it('MED-487 keeps explicit exclusions separate from the two completed reports', async () => {
  const task = await assignment()
  const state = await task.say('第41集的成片同事已做完。第42集的视频同事已做完。请把第43和第44集做成视频。第43集留给同事。')
  expect(state.excluded).toEqual([41, 42])
  expect(state.board?.objects.points).toContainEqual({ unit: 'episode', values: [43], negative: true })
  expect(state.conditions).toBeUndefined()
  const mixed = await task.check(active)
  expect(mixed.checked).toBeUndefined()
  expect((await mixed.submit()).isError).toBe(true)
  await task.untouched()
  const last = await task.check([271])
  expect(last.checked).toMatchObject({ include: [271] })
  expect((await last.submit()).isError).toBe(false)
  expect(task.sent).toEqual([271])
  expect(await task.ledger.records()).toMatchObject([
    { idempotency_key: last.keys[0], video_storyboard_id: 271, quoted_amount: '0.50', quote_unit: 'CNY', outcome: 'accepted' },
  ])
})

it('MED-487 keeps the project limit separate from the lower amount in the assignment', async () => {
  const task = await assignment()
  const current = await task.say(completed + produce + '本批最多0.99元。')
  expect(current.board?.terms.batchCeiling).toBe(99)
  expect(current.conditions).toBeUndefined()
  const proposal = await task.prepare(active)
  const check = await task.invoke('check_video_scope', proposal)
  expect(check.isError).toBe(true)
  expect(check.content).toMatchObject([{ type: 'text' }])
  expect(check.content).toHaveProperty('0.text', expect.stringContaining('本批累计预留超出用户指定金额'))
  expect(check.value).toBeUndefined()
  expect((await task.invoke('submit_video_batch', proposal)).isError).toBe(true)
  await task.untouched()
})

const narrowed = '这次只把第43和第44集做成视频。'
const originalRange = '请你把第41到44集做成视频。'
const night = 413

it('MED-501 keeps a non-night storyboard filter through two cold opens', async () => {
  const task = await assignment([night])
  const initial = await task.say('请把第41到44集的非夜景分镜制作成视频。')
  const exclusion = initial.conditions?.exclude
  expect(exclusion).toMatchObject({ source: initial.messageId, episodes: [41, 42, 43, 44] })
  const original = await task.check([night])
  expect(original.checked).toBeUndefined()
  await task.restart()
  await task.say(completed + produce)
  await task.restart()
  expect(task.state().conditions?.exclude).toEqual(exclusion)
  const restored = await task.check([night])
  const attempt = await restored.submit()
  const ledger = await task.ledger.records()
  expect({ checked: !!restored.checked, error: attempt.isError, writes: task.sent, ledger: ledger.map(entry => entry.outcome) })
    .toEqual({ checked: false, error: true, writes: [], ledger: [] })
  expect(restored.keys).toEqual(original.keys)
  expect(restored.value).toMatchObject({ scope_recovery: { reason: 'object_filter_unverified', grants_approval: false } })
})

it.each([
  { label: 'completed episodes', narrow: completed + produce },
  { label: 'another wording for narrowing', narrow: narrowed },
])('MED-495 blocks an already checked night card after exclusion and $label', async ({ narrow }) => {
  const task = await assignment([night])
  await task.say(originalRange)
  const original = await task.check([night])
  expect(original.checked).toMatchObject({ include: [night] })
  const filtered = await task.say('排除夜景。')
  expect(filtered.conditions?.exclude).toMatchObject({ episodes: [41, 42, 43, 44] })
  expect((await original.submit()).isError).toBe(true)
  expect((await task.say(narrow)).conditions?.exclude).toEqual(filtered.conditions?.exclude)
  await task.restart()
  expect(task.state().conditions?.exclude).toEqual(filtered.conditions?.exclude)
  const narrowedCheck = await task.check([night])
  expect(narrowedCheck.checked).toBeUndefined()
  expect(narrowedCheck.value).toMatchObject({ scope_recovery: { reason: 'object_filter_unverified', grants_approval: false } })
  expect((await narrowedCheck.submit()).isError).toBe(true)
  expect((await original.submit()).isError).toBe(true)
  await task.untouched()
})

it.each([
  { first: '请生成第41到44集视频，排除夜景。', followup: completed + produce, kind: 'exclude' },
  { first: '把第41到44集的白天分镜生成视频。', followup: narrowed, kind: 'include' },
] as const)('MED-495 retains only the filter when the original $kind remains unverified', async ({ first, followup, kind }) => {
  const task = await assignment([night])
  const pending = await task.say(first)
  expect(pending.conditions?.[kind]).toMatchObject({ source: pending.messageId })
  const firstCheck = await task.check([night])
  expect(firstCheck.checked).toBeUndefined()
  expect((await firstCheck.submit()).isError).toBe(true)
  expect((await task.say(followup)).conditions?.[kind]).toEqual(pending.conditions?.[kind])
  await task.restart()
  const blocked = await task.check([night])
  expect(blocked.checked).toBeUndefined()
  expect((await blocked.submit()).isError).toBe(true)
  await task.untouched()
})

it.each([
  { label: 'withdrawal followed by a new instruction', step: '撤销之前的排除要求。', next: '请你把第43集做成视频。', card: night },
  { label: 'a new episode outside the original task', step: '', next: '请你把第45集的分镜做成视频。', card: outside },
])('MED-495 allows an independent scope after $label', async ({ step, next, card }) => {
  const task = await assignment([night, outside])
  await task.say(originalRange)
  const original = await task.check([night])
  expect(original.checked).toMatchObject({ include: [night] })
  await task.say('排除夜景。')
  expect((await original.submit()).isError).toBe(true)
  if (step) {
    expect((await task.say(step)).conditions?.exclude).toBeUndefined()
    expect((await original.submit()).isError).toBe(true)
  }
  const replacement = await task.say(next)
  expect(replacement.conditions?.exclude).toBeUndefined()
  await task.restart()
  const checked = await task.check([card])
  expect(checked.checked).toMatchObject({ include: [card] })
  expect((await original.submit()).isError).toBe(true)
  await task.untouched()
  for (const replayed of [false, true]) {
    expect((await checked.submit()).value).toMatchObject({
      results: [{ idempotency_key: checked.keys[0], put_sent: !replayed, replayed }],
    })
    expect(task.sent).toEqual([card])
    expect(await task.ledger.records()).toMatchObject([
      { idempotency_key: checked.keys[0], video_storyboard_id: card, quoted_amount: '0.50', outcome: 'accepted' },
    ])
  }
})

it.each([
  { change: '不要撤销之前的排除要求。', followup: narrowed, keep: true },
  { change: '暂停制作。', followup: '目前还有多少没做好？', keep: true },
  { change: '切换到剧变项目815，请把第43集做成视频。', followup: '', keep: false },
])('MED-495 rejects stale work after $change and restart', async ({ change, followup, keep }) => {
  const task = await assignment([night])
  await task.say(originalRange)
  const original = await task.check([night])
  expect(original.checked).toMatchObject({ include: [night] })
  await task.say('排除夜景。')
  await task.say(change)
  if (followup) await task.say(followup)
  await task.restart()
  expect(!!task.state().conditions?.exclude).toBe(keep)
  const after = await task.check([night])
  expect(after.checked).toBeUndefined()
  expect((await after.submit()).isError).toBe(true)
  expect((await original.submit()).isError).toBe(true)
  await task.untouched()
})
