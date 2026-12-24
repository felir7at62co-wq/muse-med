import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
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
import { z } from 'zod'
import { createSessionTestController } from '../../../api/session-controller/tests/test-remote.ts'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'

const scriptId = 17
const cards = [92, 24]
const quote = '0.50'
const originals = [
  '场景：庭院。时间：白天。@[男主](lead)在石阶旁等待，无对白。',
  '场景：林间。时间：月夜。@[小猫](cat)在树下等待，无对白。',
] as const
const nightPrompt = '场景：庭院。时间：月夜。@[男主](lead)在石阶旁等待，无对白。'
const readbackSchema = z.object({
  storyboardId: z.number(),
  next: z.string(),
  nextAction: z.string().optional(),
  scope_recovery: z.object({ reason: z.string(), next: z.string() }).optional(),
  video_submission_scope: z.object({ status: z.string() }),
  payload: z.object({ modelConfig: z.string(), storyboardMaterialList: z.array(z.object({ materialKey: z.string() })) }),
  submission_ref: z.object({ preview_path: z.string(), idempotency_key: z.string() }),
  existing_video_sources: z.object({ status: z.string(), complete: z.boolean(), coverage: z.object({ tasks_found: z.number() }) }),
  voice_continuity_review: z.object({ status: z.string(), message: z.string() }),
})

type Readback = z.infer<typeof readbackSchema>

async function workspace(instruction: string, prompts: readonly string[] = originals, generationWatch = false) {
  const cwd = await mkdtemp(join(await realpath(tmpdir()), 'prepare-guidance-'))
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
    videoStandardId: 91, ratio: '9:16', resolution: '480p', duration: 8, genNum: 1, materialList: [], backupModelList: [] }
  const assets = cards.map((id, index) => {
    const label = index ? '小猫' : '男主'
    return { id, scriptId, assetId: id, hsAssetId: `asset-${id}`, assetUrl: `https://fixtures.invalid/${id}.png`,
      name: label, assetName: label, hsAssetStatus: 'Active', isUsed: 1 }
  })
  const rows = cards.map((id, sortOrder) => ({
    id, scriptId, episodeId: 308, episodeCount: 8, sortOrder, storyboardName: `EP08-P${sortOrder + 1}`, isGenerate: 0,
    modelConfig: JSON.stringify({ ...model, prompt: prompts[sortOrder] }),
    storyboardMaterialList: [{ materialAssetId: id, assetId: `asset-${id}`, fileName: sortOrder ? '小猫' : '男主',
      materialKey: sortOrder ? 'cat' : 'lead', materialType: 'image', materialUrl: `https://fixtures.invalid/${id}.png`, sortOrder: 1 }],
  }))
  const writes: { id: number; prompt: string }[] = []
  const freeEdits: { id: number; prompt: string }[] = []
  const baseUrl = 'https://prepare-guidance.invalid'
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== baseUrl) throw new Error('External traffic forbidden')
    let data: unknown
    if (init?.method === 'PUT' && url.pathname === '/aigc/storyboard') {
      if (typeof init.body !== 'string') throw new Error('Expected native JSON submission')
      const { id, isGenerate, modelConfig, storyboardMaterialList } = z.object({
        id: z.number(), scriptId: z.literal(scriptId), isGenerate: z.union([z.literal(0), z.literal(1)]),
        modelConfig: z.string(), storyboardMaterialList: z.array(z.unknown()),
      }).parse(JSON.parse(init.body))
      const { prompt } = z.object({ prompt: z.string() }).parse(JSON.parse(modelConfig))
      if (isGenerate === 1) writes.push({ id, prompt })
      else {
        const row = rows.find(candidate => candidate.id === id)
        if (!row) throw new Error('Missing synthetic provider card')
        expect(storyboardMaterialList).toEqual(row.storyboardMaterialList)
        row.modelConfig = modelConfig
        freeEdits.push({ id, prompt })
      }
      data = 1
    } else if (url.pathname === '/aigc/storyboard/list') data = { rows, total: rows.length, hasMore: false }
    else if (url.pathname === '/aigc/episode/list') data = { rows: [{ id: 308, scriptId, episodeCount: 8 }], total: 1 }
    else if (url.pathname.startsWith('/aigc/storyboard/byStoryboard/')) data = { rows: [], total: 0 }
    else if (url.pathname.startsWith('/aigc/storyboard/')) data = rows.find(row => url.pathname === `/aigc/storyboard/${row.id}`)
    else if (url.pathname === '/model/charge/getSelectList') data = [{ ...model, id: 11, genTypes: [{ id: 7, type: 3 }],
      videoStandards: [{ id: 91, ratio: model.ratio, resolution: model.resolution, genNum: 1 }] }]
    else if (url.pathname.startsWith('/aigc/asset/')) data = assets.find(asset => url.pathname === `/aigc/asset/${asset.id}`)
    else if (url.pathname === '/aigc/material/list') data = { total: assets.length, rows: assets }
    else if (url.pathname === '/admin/aigc/video/task/list') data = { rows: [], total: 0 }
    else throw new Error('Unexpected fixture request: ' + url.pathname)
    return Response.json({ code: 200, data })
  })
  onTestFinished(() => { transport.mockRestore() })
  const ask = vi.fn(async () => ({ answers: [{ selected: ['仅保留预览'] }] }))
  const sessionId = SessionId('prepare-guidance-500')
  const mount = async (resume = false) => {
    const { ctx } = await configurationFixture({ hmr: false, rows: [
      { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' }, { id: 'executor', name: 'cordis:executor' },
      { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline' } },
      { id: 'jubian', name: 'cordis:jubian', config: { baseUrl, workspaceSecrets: false, ledgerRoot,
        requireVideoIntent: true, generationWatch, generationWatchRoot: join(cwd, 'watch'), videoBatchMaxItems: 4 } },
    ], builtins: { prompt: SystemPrompt, tools: Tools, executor: NativeExecutor, credentials: MemoryCredentials, jubian: Jubian } })
    await ctx.plugin(Llm)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(Persist, { root: join(cwd, 'sessions'), compression: 'none' })
    await ctx.plugin(AgentLoop, { agents: [] })
    ctx.llm.registerAdapter(['mock'], new MockAdapter([textResponse('OK')]))
    ctx.provide('userQuestions', { ask })
    if (generationWatch) await createSessionTestController(ctx, { cwd, defaultModelSelection: () => ({ provider: 'mock', model: 'mock' }) })
    const agent = resume ? (await ctx.agents.resume({ resumeSessionId: sessionId })).agent
      : await ctx.agentLoop.create(sessionId, { provider: 'mock', model: 'mock' }, { cwd })
    return { ctx, agent }
  }
  let host = await mount()
  onTestFinished(async () => { await host.ctx.fiber.dispose() })
  const tell = async (text: string) => {
    host.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await host.agent.whenIdle()
  }
  await tell(instruction)
  const restart = async () => {
    const previous = host.agent.session
    await host.ctx.sessions.flush(previous)
    await host.ctx.fiber.dispose()
    host = await mount(true)
    expect(host.agent.session).not.toBe(previous)
  }
  let calls = 0
  const invoke = (args: Record<string, unknown>) => executeToolFixture(host.ctx, { callId: ToolCallId(`guidance-${++calls}`),
    name: 'jubian_storyboard', arguments: args, agent: host.agent, signal: new AbortController().signal })
  const prepare = async (id: number, directory = cwd) => {
    const result = await invoke({ method: 'prepare_video', storyboard_id: id, project_dir: directory })
    expect(result.isError).toBe(false)
    const receipt = readbackSchema.parse(result.value)
    expect(receipt.storyboardId).toBe(id)
    expect(result.value).toHaveProperty('idempotencyKey', receipt.submission_ref.idempotency_key)
    expect(result.value).toHaveProperty('preview_path', receipt.submission_ref.preview_path)
    return receipt
  }
  const check = async (readbacks: Readback[]) => {
    const video_previews = readbacks.map(receipt => ({ ...receipt.submission_ref, estimated_cost_cny: quote, estimate_basis: 'fixture' }))
    const proposal = { operation: 'generate', script_id: scriptId, include: readbacks.map(receipt => receipt.storyboardId), exclude: [] }
    const result = await invoke({ method: 'check_video_scope', video_previews, actions: proposal })
    const value: unknown = result.value
    const actions = value && typeof value === 'object' && 'actions' in value ? value.actions : undefined
    const submit = () => invoke({ method: 'submit_video_batch', video_previews, actions: actions ?? proposal })
    return { result, submit, keys: video_previews.map(preview => preview.idempotency_key) }
  }
  const repair = async (id: number, prompt: string) => {
    const preview = await invoke({ method: 'edit_preview', storyboard_id: id, changes: { prompt }, project_dir: cwd, script_id: scriptId })
    expect(preview).toMatchObject({ isError: false, value: { status: 'ready', paid_requests: 0 } })
    const { preview_path, fingerprint } = z.object({ preview_path: z.string(), fingerprint: z.string() }).parse(preview.value)
    const saved = await invoke({ method: 'edit_apply', preview_path, idempotency_key: fingerprint, project_dir: cwd, script_id: scriptId })
    expect(saved).toMatchObject({ isError: false, value: { status: 'applied', paid_requests: 0,
      items: [{ storyboard_id: id, verified_readback: true }] } })
  }
  return { cwd, writes, freeEdits, ledger, ask, prepare, check, repair, restart, tell }
}

function readPrompt(receipt: Readback): string {
  return z.object({ prompt: z.string() }).parse(JSON.parse(receipt.payload.modelConfig)).prompt
}

async function expectOriginalCharges(fixture: Awaited<ReturnType<typeof workspace>>, keys: string[], prompts: readonly string[]) {
  expect(fixture.writes.toSorted((left, right) => right.id - left.id))
    .toEqual(cards.map((id, index) => ({ id, prompt: prompts[index] })))
  expect((await fixture.ledger.records()).filter(record => record.method === 'storyboard_native_submit')).toHaveLength(2)
  for (const [index, key] of keys.entries()) {
    expect(await fixture.ledger.find(key)).toMatchObject({ script_id: scriptId, outcome: 'accepted',
      video_storyboard_id: cards[index], quoted_amount: quote, quote_unit: 'CNY' })
  }
  expect(fixture.ask).not.toHaveBeenCalled()
}

it('guides a simulated agent to check the original readbacks together and refresh only the edited card after a cold start', async () => {
  const fixture = await workspace('把第8集的两包生成夜景视频。')
  const day = await fixture.prepare(92)
  const night = await fixture.prepare(24)
  const ready = await fixture.check([day, night])
  expect(ready.result.value).toHaveProperty('actions.checked_ref')
  await fixture.restart()
  const previous = await fixture.check([day, night])
  expect(previous.result.value).toHaveProperty('actions.checked_ref')
  expect(previous.keys).toEqual(ready.keys)
  expect([readPrompt(day), readPrompt(night)]).toEqual(originals)
  expect(day.payload.storyboardMaterialList).toEqual([{ materialKey: 'lead' }])
  expect(night.payload.storyboardMaterialList).toEqual([{ materialKey: 'cat' }])
  for (const readback of [day, night]) {
    expect(readback.next).toContain('本人委托和原剧本')
    expect(readback.next).toContain('一并核对')
    expect(readback.next).toContain('payload.modelConfig')
    expect(readback.next).toContain('payload.storyboardMaterialList')
    expect(readback.next).toContain('准备成功不代表符合成片要求')
    expect(readback.next).not.toContain(readPrompt(readback))
  }
  expect(day.next).toContain('先查 existing_video_sources')
  expect(day.next).toContain('按原键只读对账，不重买')
  expect(day.next).toContain('edit_preview/edit_apply')
  expect(day.next).toContain('未改卡沿用原键')
  expect(day.existing_video_sources).toMatchObject({ status: 'none_found', complete: true, coverage: { tasks_found: 0 } })
  expect(await fixture.ledger.records()).toEqual([])
  await fixture.repair(day.storyboardId, nightPrompt)
  expect(fixture.freeEdits).toEqual([{ id: 92, prompt: nightPrompt }])
  expect((await ready.submit()).isError).toBe(true)
  expect((await previous.submit()).isError).toBe(true)
  expect(fixture.writes).toEqual([])
  expect((await fixture.ledger.records()).every(record => record.method === 'storyboard_save')).toBe(true)
  const changed = await fixture.prepare(day.storyboardId)
  expect(readPrompt(changed)).toBe(nightPrompt)
  expect(changed.payload.storyboardMaterialList).toEqual(day.payload.storyboardMaterialList)
  const corrected = await fixture.check([changed, night])
  expect(corrected.keys[0]).not.toBe(ready.keys[0])
  expect(corrected.keys[1]).toBe(ready.keys[1])
  expect(corrected.result.value).toHaveProperty('actions.checked_ref')
  expect(corrected.result.value).toMatchObject({ put_sent: false, actions: { include: cards } })
  for (const put_sent of [true, false]) {
    expect(await corrected.submit()).toMatchObject({ isError: false, value: { results: corrected.keys.map(idempotency_key => ({
      idempotency_key, put_sent, ...(!put_sent ? { replayed: true } : {}),
    })) } })
  }
  await expectOriginalCharges(fixture, corrected.keys, [nightPrompt, readPrompt(night)])
})

const countedBasis = '把第8集的两包按原卡生成视频，成片我自己审。'

it('MED-510 checks both originals before charging and keeps the same keys after restart', async () => {
  const fixture = await workspace(countedBasis)
  const day = await fixture.prepare(92)
  const night = await fixture.prepare(24)
  for (const receipt of [day, night]) {
    expect(receipt.next).not.toContain('对象筛选或排除')
    expect(receipt.next).toContain('本人委托和原剧本')
  }
  for (const subset of [[day], [night], [day, night, day]]) {
    const denied = await fixture.check(subset)
    expect(denied.result.isError).toBe(true)
    expect((await denied.submit()).isError).toBe(true)
    expect(fixture.writes).toEqual([])
    expect(await fixture.ledger.records()).toEqual([])
  }
  const ready = await fixture.check([day, night])
  expect(ready.result.value).toHaveProperty('actions.checked_ref')
  expect(ready.result.value).not.toHaveProperty('actions.exclude')
  expect(ready.result.value).toMatchObject({ put_sent: false, actions: { operation: 'generate', script_id: scriptId, include: cards },
    items: cards.map((storyboard_id, index) => ({ storyboard_id, idempotency_key: ready.keys[index], status: 'covered' })),
  })
  expect(new Set(ready.keys).size).toBe(cards.length)
  for (const replayed of [false, true]) {
    if (replayed) {
      await fixture.restart()
      const stale = await ready.submit()
      expect(stale.isError).toBe(true)
      expect(JSON.stringify(stale.content)).toContain('清单核对已失效')
      await expectOriginalCharges(fixture, ready.keys, originals)
    }
    const current = replayed ? await fixture.check([day, night]) : ready
    expect(current.keys).toEqual(ready.keys)
    expect(current.result.value).toHaveProperty('actions.checked_ref')
    expect(await current.submit()).toMatchObject({ isError: false, value: { results: ready.keys.map(idempotency_key => ({
      idempotency_key, replayed, put_sent: !replayed, outcome: 'accepted', status: 'reconcile_required',
    })) } })
    expect(fixture.freeEdits).toEqual([])
    await expectOriginalCharges(fixture, ready.keys, originals)
  }
})

it.each([
  ['把第8集的两包按原卡夜景生成视频，成片我自己审。', 'object_filter_unverified'],
  ['把第8集的两包按原卡生成视频，成片我自己审，只做有小猫的。', 'scope_unresolved'],
  ['把第8集的三包按原卡生成视频，成片我自己审。', 'inventory_unverified'],
])('MED-510 retains the filter and real card count: %s', async (instruction, reason) => {
  const fixture = await workspace(instruction)
  const denied = await fixture.check([await fixture.prepare(92), await fixture.prepare(24)])
  expect(denied.result.value).toMatchObject({ put_sent: false, scope_recovery: { reason, grants_approval: false } })
  expect(denied.result.value).not.toHaveProperty('actions.checked_ref')
  expect((await denied.submit()).isError).toBe(true)
  expect(fixture.writes).toEqual([])
  expect(fixture.freeEdits).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  expect(fixture.ask).not.toHaveBeenCalled()
})

it.each(['成片', '视频，成片我自己审'])('does not add a charge gate to an ordinary result or the operator’s final review: %s', async (result) => {
  const fixture = await workspace('把第8集的两包生成' + result + '。')
  const ready = await fixture.check([await fixture.prepare(92), await fixture.prepare(24)])
  expect(ready.result.value).toHaveProperty('actions.checked_ref')
  expect(await ready.submit()).toMatchObject({ isError: false, value: { results: ready.keys.map(idempotency_key => ({
    idempotency_key, put_sent: true,
  })) } })
  expect(fixture.freeEdits).toEqual([])
  await expectOriginalCharges(fixture, ready.keys, originals)
})

it('advises a check only when the source has dialogue and preserves the existing voice finding', async () => {
  const dialogue = '场景：庭院。@[男主](lead)站定。\n台词：男主：门开了。'
  const fixture = await workspace('把第8集的两包先做预览，我看过再决定。', [dialogue, originals[1]])
  const spoken = await fixture.prepare(92)
  const silent = await fixture.prepare(24)
  expect(spoken.voice_continuity_review).toMatchObject({ status: 'dialogue_without_voice_reference' })
  expect(spoken.voice_continuity_review.message).toContain('先核对首包实际声线并绑定同一角色的认可参考')
  expect(silent.voice_continuity_review).toMatchObject({ status: 'no_dialogue_detected' })
  expect(silent.voice_continuity_review.message).toContain('原剧本本镜有对白')
  expect(silent.voice_continuity_review.message).not.toContain('人工核对')
  expect(silent.next).toContain('若为只预览或先看，到此展示结果')
  expect(silent.next).not.toContain('本人委托和原剧本')
  const denied = await fixture.check([spoken, silent])
  expect(denied.result.value).not.toHaveProperty('actions.checked_ref')
  expect((await denied.submit()).isError).toBe(true)
  expect(fixture.writes).toEqual([])
  expect(fixture.freeEdits).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  expect(fixture.ask).not.toHaveBeenCalled()
})

const groupedPreparation = '单卡范围未匹配不代表整批拒绝'

it.each(['夜景视频', '成片，成片我自己审'])('MED-514 points a counted group to one free scope check: %s', async (product) => {
  const fixture = await workspace('把第8集的两包生成' + product + '。')
  const prepared = [await fixture.prepare(92), await fixture.prepare(24)]
  for (const receipt of prepared) {
    expect(receipt.video_submission_scope.status).toBe('not_covered')
    expect(receipt.scope_recovery?.reason).toBe('scope_unresolved')
    expect(receipt.nextAction).toContain(groupedPreparation)
    expect(receipt.nextAction).toContain('submission_ref')
    expect(receipt.nextAction).toContain('逐卡报价')
    expect(receipt.nextAction).toContain('check_video_scope')
    expect(receipt.next).toContain(receipt.nextAction)
    expect(receipt.next).toContain(receipt.scope_recovery?.next)
  }
  const checked = await fixture.check(prepared)
  expect(checked.result).toMatchObject({ isError: false, value: { put_sent: false, actions: { include: cards },
    items: cards.map(storyboard_id => ({ storyboard_id, status: 'covered' })) } })
  expect(checked.result.value).toHaveProperty('actions.checked_ref', expect.any(String))
  expect(checked.result.value).not.toHaveProperty('actions.exclude')
  expect(checked.keys).toEqual(prepared.map(receipt => receipt.submission_ref.idempotency_key))
  expect(await fixture.ledger.records()).toEqual([])
  expect(fixture.writes).toEqual([])
  expect(fixture.ask).not.toHaveBeenCalled()
})

it('MED-516 guides the original counted request to one free check using both original previews', async () => {
  const fixture = await workspace(countedBasis)
  const prepared = [await fixture.prepare(92), await fixture.prepare(24)]
  for (const receipt of prepared) {
    expect(receipt.video_submission_scope.status).toBe('not_covered')
    expect(receipt.scope_recovery?.reason).toBe('scope_unresolved')
    expect(receipt.next).toContain(groupedPreparation)
    expect(receipt.nextAction).toContain('submission_ref')
    expect(receipt.nextAction).toContain('逐卡报价')
    expect(receipt.nextAction).toContain('check_video_scope')
    expect(receipt.next).toContain(receipt.nextAction)
  }
  const keys = prepared.map(receipt => receipt.submission_ref.idempotency_key)
  expect(new Set(keys).size).toBe(cards.length)
  const checked = await fixture.check(prepared)
  expect(checked.keys).toEqual(keys)
  expect(checked.result).toMatchObject({ isError: false, value: {
    put_sent: false, actions: { operation: 'generate', script_id: scriptId, include: cards },
    selection: { idempotency_keys: keys },
    items: cards.map((storyboard_id, index) => ({ storyboard_id, idempotency_key: keys[index], status: 'covered' })),
  } })
  expect(checked.result.value).toHaveProperty('actions.checked_ref', expect.stringMatching(/\S/u))
  expect(checked.result.value).not.toHaveProperty('actions.exclude')
  expect(fixture.writes).toEqual([])
  expect(fixture.freeEdits).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  expect(fixture.ask).not.toHaveBeenCalled()
})

it.each([
  { text: '第8集的两包只准备预览，不生成视频。', reason: 'preparation_only' },
  { text: '第8集这两包生成多少钱？先只报价。', reason: 'scope_unresolved' },
  { text: '把第8集的两包按原卡夜景生成视频，成片我自己审。', reason: 'object_filter_unverified', unresolvedFilter: true },
  { text: '把第8集的两包视频交给同事生成，你只接手剪辑。' },
  { text: '把第7集的两包生成视频。' },
  { text: '把第8集的五包生成视频。' },
  { text: '请找一下第8集的两包。' },
  { text: '把第8集的两包生成视频。', afterwards: '暂停制作。' },
])('MED-514 does not offer grouped recovery outside the supported scope: $text $afterwards', async (scenario) => {
  const fixture = await workspace(scenario.text)
  if (scenario.afterwards) {
    await fixture.prepare(92)
    await fixture.tell(scenario.afterwards)
  }
  const prepared = [await fixture.prepare(92), await fixture.prepare(24)]
  for (const receipt of prepared) {
    expect(receipt.next).not.toContain(groupedPreparation)
    expect(receipt.nextAction ?? '').not.toContain(groupedPreparation)
    if (scenario.reason) expect(receipt.scope_recovery?.reason).toBe(scenario.reason)
  }
  const checked = await fixture.check(prepared)
  expect(checked.result.value).not.toHaveProperty('actions.checked_ref')
  if (scenario.unresolvedFilter) {
    expect(checked.result).toMatchObject({ isError: false, value: {
      put_sent: false, scope_recovery: { reason: 'object_filter_unverified', grants_approval: false },
      items: cards.map(storyboard_id => ({ storyboard_id, status: 'not_covered' })),
    } })
    expect(fixture.freeEdits).toEqual([])
  }
  expect(fixture.writes).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  expect(fixture.ask).not.toHaveBeenCalled()
})

it.each(['other directory', 'unbound owner'])('MED-514 retains the ownership boundary for %s', async (scenario) => {
  const fixture = await workspace('把第8集的两包生成视频。', originals, scenario === 'unbound owner')
  const directory = scenario === 'other directory' ? await mkdtemp(join(fixture.cwd, 'other-')) : fixture.cwd
  if (directory !== fixture.cwd) await writeFile(join(directory, 'project_config.json'), JSON.stringify({ jubian_script_id: scriptId }))
  const prepared = [await fixture.prepare(92, directory), await fixture.prepare(24, directory)]
  for (const receipt of prepared) {
    expect(receipt.next).not.toContain(groupedPreparation)
    expect(receipt.nextAction ?? '').not.toContain(groupedPreparation)
  }
  const checked = await fixture.check(prepared)
  expect(checked.result.value).not.toHaveProperty('actions.checked_ref')
  expect(fixture.writes).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  expect(fixture.ask).not.toHaveBeenCalled()
})
