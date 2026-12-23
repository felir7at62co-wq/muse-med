import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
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

const scriptId = 7
type Report = {
  video_submission_scope: { status: string; reason: string }
  scope_recovery: { reason: string; next: string; unresolved: string[] }
}

async function fixture(instruction: string) {
  const root = await mkdtemp(join(tmpdir(), 'video-scope-response-'))
  const ledgerRoot = join(root, 'ledger')
  vi.stubEnv('DSH_HOME', root)
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })
  await mkdir(ledgerRoot)
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: scriptId }))
  await writeFile(join(ledgerRoot, 'authorization.json'), JSON.stringify({ version: 1, projects: {
    [scriptId]: { limit: '10', unit: 'CNY', estimates: { storyboard_native_submit: '1' } } } }))
  const model = { platformId: 'YU_DIAN', modelId: 'happywan', standardId: 11, genType: 3, modelGenerationTypeId: 7,
    videoStandardId: 91, duration: 8, ratio: '9:16', resolution: '480p', genNum: 1, materialList: [], backupModelList: [],
    prompt: '@[Lead](lead) waits in a courtyard without dialogue.' }
  const image = 'https://cdn.invalid/lead.png'
  const rows = [92, 24].map((id, index) => ({ id, scriptId, episodeId: 302, episodeCount: 2, sortOrder: index,
    storyboardName: 'EP02-P' + String(index + 1), isGenerate: 0, modelConfig: JSON.stringify(model),
    storyboardMaterialList: [{ materialAssetId: 31, assetId: 'asset-lead', fileName: 'Lead',
      materialKey: 'lead', materialType: 'image', materialUrl: image, sortOrder: 1 }] }))
  const ask = vi.fn(async () => { throw new Error('No decision supplied') })
  const sent: number[] = []
  const baseUrl = 'https://response.invalid'
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== baseUrl) throw new Error('External traffic forbidden')
    const path = url.pathname
    let data: unknown
    if (init?.method === 'PUT' && path === '/aigc/storyboard') {
      if (typeof init.body !== 'string') throw new SyntaxError('Expected a JSON request body')
      const body = JSON.parse(init.body) as { id: number; isGenerate: number }
      if (body.isGenerate === 1) sent.push(body.id)
      data = 1
    } else if (path === '/aigc/storyboard/list') data = { rows, total: rows.length, hasMore: false }
    else if (path.startsWith('/aigc/storyboard/')) data = rows.find(row => path === '/aigc/storyboard/' + String(row.id))
    else if (path === '/model/charge/getSelectList') data = [{ ...model, id: 11, genTypes: [{ id: 7, type: 3 }],
      videoStandards: [{ id: 91, ratio: model.ratio, resolution: model.resolution, genNum: 1 }] }]
    else if (path === '/aigc/asset/31') data = { id: 31, scriptId, assetUrl: image, name: 'Lead' }
    else if (path === '/aigc/material/list') data = { total: 1,
      rows: [{ id: 31, scriptId, assetId: 31, hsAssetId: 'asset-lead', assetUrl: image, assetName: 'Lead', hsAssetStatus: 'Active', isUsed: 1 }] }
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
    ctx.llm.registerAdapter(['mock'], new MockAdapter(Array.from({ length: 5 }, () => textResponse('OK'))))
    const session = SessionId('response')
    const agent = cold ? (await ctx.agents.resume({ resumeSessionId: session })).agent
      : await ctx.agentLoop.create(session, { provider: 'mock', model: 'mock' }, { cwd: root })
    ctx.provide('userQuestions', { ask })
    return { ctx, agent }
  }
  let host = await mount()
  onTestFinished(async () => { await host.ctx.fiber.dispose() })
  const restart = async () => {
    await host.ctx.sessions.flush(host.agent.session)
    await host.ctx.fiber.dispose()
    host = await mount(true)
  }
  const say = async (text: string) => {
    host.agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
    await host.agent.whenIdle()
  }
  await say(instruction)
  let calls = 0
  const invoke = (args: Record<string, unknown>) => executeToolFixture(host.ctx, { callId: ToolCallId('call-' + String(++calls)),
    name: 'jubian_storyboard', arguments: args, agent: host.agent, signal: new AbortController().signal })
  const prepare = async (id = 92) => {
    const result = await invoke({ method: 'prepare_video', storyboard_id: id, project_dir: root })
    expect(result.isError, JSON.stringify(result.content)).toBe(false)
    const preview = result.value as Report & { preview_path: string; idempotencyKey: string; nextAction: string }
    const item = { preview_path: preview.preview_path, idempotency_key: preview.idempotencyKey,
      estimated_cost_cny: '0.50', estimate_basis: 'fixture' }
    return { preview, item }
  }
  return { invoke, say, prepare, restart, ask, sent }
}

const original = '生成第2集。'
const retryPrompt = /确认要生成的集数或分镜|无人值守|请在此项目会话告知|逐包发送|重新指定项目和集数|重新授权/u

it.each<{ steps: [string, ...string[]]; reason: string; advice: string; cold?: boolean }>([
  { steps: [original, '暂停。', '现在做到哪里了？'], reason: 'paused', advice: '不重问', cold: true },
  { steps: [original, '先别生成，我要先改一下。'], reason: 'scope_unresolved', advice: '不追问' },
  { steps: [original, '原先的范围改一下，只保留第1集。'], reason: 'scope_unresolved', advice: '具体差异', cold: true },
  { steps: ['先做五集', '暂停。'], reason: 'paused', advice: '不重问' },
  { steps: ['只看预览，暂不生成。'], reason: 'preparation_only', advice: '免费准备' },
  { steps: ['请查第2集P1的报价。'], reason: 'quote_only', advice: '同规格实时价格' },
  { steps: ['第2集已经有成片了，只转高清。'], reason: 'upscale_only', advice: '已有高清单' },
  { steps: ['先做五集'], reason: 'scope_unresolved', advice: '只问起点', cold: true },
  { steps: ['视频帮我处理一下'], reason: 'scope_unresolved', advice: '已核实的差异' },
  { steps: ['请用 HappyWan 480p 生成第2集P1视频，预算以平台限额为准。'],
    reason: 'configuration_unverified', advice: '已核实的限额' },
])('keeps $reason consistent across previews, preflight and dispatch: $steps', async ({ steps, reason, advice, cold }) => {
  const host = await fixture(steps[0])
  for (const step of steps.slice(1)) await host.say(step)
  if (cold) await host.restart()
  const { preview, item } = await host.prepare()
  const second = await host.prepare(24)
  const video_previews = [item, second.item]
  const actions = { operation: 'generate', script_id: scriptId, include: [92, 24], exclude: [] }
  const receipts: Report[] = [preview, second.preview]
  for (const args of [{ ...item }, { actions, video_previews }]) {
    const checked = await host.invoke({ method: 'check_video_scope', ...args })
    expect(checked.value).toMatchObject({ put_sent: false })
    expect(checked.value).not.toHaveProperty('actions.checked_ref')
    const report = checked.value as { scope_recovery: Report['scope_recovery']; items: Report['video_submission_scope'][] }
    expect(report.items).toHaveLength('actions' in args ? 2 : 1)
    for (const row of report.items) receipts.push({ scope_recovery: report.scope_recovery, video_submission_scope: row })
  }
  const failures = []
  for (const args of [{ method: 'submit_video', ...item }, { method: 'generate', ...item },
    { method: 'submit_video_batch', video_previews }]) {
    const result = await host.invoke(args)
    expect(result.isError).toBe(true)
    failures.push(JSON.stringify(result.content))
  }
  expect(host.ask).not.toHaveBeenCalled()
  expect(host.sent).toEqual([])
  for (const receipt of receipts) {
    expect(receipt.scope_recovery).toMatchObject({ reason, grants_approval: false, paid_provider_decision: 'not_requested' })
    expect(receipt.scope_recovery.next).toContain(advice)
    expect(receipt.video_submission_scope.status).toBe('not_covered')
    if (advice === '只问起点') expect(receipt.scope_recovery.unresolved).toEqual(['start_episode'])
  }
  if (reason === 'paused') expect(preview.nextAction).not.toContain('check_video_scope')
  for (const detail of [...receipts.map(receipt => receipt.video_submission_scope.reason), ...failures]) {
    expect(detail).toContain(advice)
    expect(detail).not.toMatch(retryPrompt)
    if (advice !== '只问起点') expect(detail).not.toMatch(/尚未指定|只问起点/u)
  }
  for (const failure of failures) expect(failure).not.toContain('missing an argument')
})

it.each(['只做第1集', '生成第2集第2包', '从第6集开始，先做五集'])('keeps the known exclusion for %s', async (instruction) => {
  const host = await fixture(instruction)
  const { item, preview } = await host.prepare()
  expect(preview.video_submission_scope.status).toBe('not_covered')
  const blocked = await host.invoke({ method: 'submit_video', ...item })
  expect(blocked.isError).toBe(true)
  expect(JSON.stringify(blocked.content)).not.toMatch(retryPrompt)
  expect(JSON.stringify(blocked.content)).not.toMatch(/尚未指定|问起点/u)
  expect(host.ask).not.toHaveBeenCalled()
  expect(host.sent).toEqual([])
})

it('retains real missing arguments and does not turn a prior scope into a missing start', async () => {
  const host = await fixture(original)
  await host.say('先做五集')
  const { item, preview } = await host.prepare()
  expect(preview.scope_recovery.unresolved).not.toContain('start_episode')
  const blocked = await host.invoke({ method: 'submit_video', ...item })
  expect(blocked.isError).toBe(true)
  expect(JSON.stringify(blocked.content)).not.toMatch(/尚未指定|问起点/u)
  const incomplete = await host.invoke({ method: 'submit_video', preview_path: item.preview_path })
  expect(incomplete.isError).toBe(true)
  expect(JSON.stringify(incomplete.content)).toContain('idempotency_key')
  expect(host.ask).not.toHaveBeenCalled()
  expect(host.sent).toEqual([])
})

it('stops a previously checked batch after a hold and restart', async () => {
  const host = await fixture(original)
  const video_previews = [(await host.prepare()).item, (await host.prepare(24)).item]
  const actions = { operation: 'generate', script_id: scriptId, include: [92, 24], exclude: [] }
  const read = () => host.invoke({ method: 'check_video_scope', actions, video_previews })
  const before = await read()
  expect(before.value).toMatchObject({ items: [{ status: 'covered' }, { status: 'covered' }], put_sent: false })
  const checked = (before.value as { actions: { checked_ref: string } }).actions
  expect(checked.checked_ref).toBeTruthy()
  await host.say('全部暂停。')
  await host.restart()
  const after = await read()
  expect(after.value).toMatchObject({ scope_recovery: { reason: 'paused' }, put_sent: false,
    items: video_previews.map(() => {
      const status = 'not_covered'
      const reason: unknown = expect.stringContaining('不重问')
      return { status, reason }
    }) })
  expect(after.value).not.toHaveProperty('actions.checked_ref')
  const replay = await host.invoke({ method: 'submit_video_batch', actions: checked, video_previews })
  expect(replay.isError).toBe(true)
  expect(JSON.stringify(replay.content)).not.toMatch(retryPrompt)
  expect(host.ask).not.toHaveBeenCalled()
  expect(host.sent).toEqual([])
})

it.each([
  ['生成我找小张。', false],
  ['视频你继续，我接手片尾。生成改由小张做。', false],
  ['生成由Musu来做。', false],
  ['生成由MuseX来做。', false],
  ['你来生成。先停整批。', false],
  ['生成由Muse来做。', true],
  ['请抓紧生成。', true],
  ['请按约定原样生成。', true],
  ['你来生成。生成我找老秦。', false],
  ['生成之后通知我。', true],
  ['按原定的设置生成，片尾我来。', true],
  ['你来生成，后期由老秦来做。', true],
  ['视频你生成，剪辑我找小李。', true],
] as const)('MED-151 keeps a native question only for the operator’s remaining production: %s', async (change, askOnce) => {
  const host = await fixture(original)
  const video_previews = [(await host.prepare()).item, (await host.prepare(24)).item]
  const actions = { operation: 'generate', script_id: scriptId, include: [92, 24], exclude: [] }
  const read = () => host.invoke({ method: 'check_video_scope', actions, video_previews })
  const previous = (await read()).value as { actions: { checked_ref: string } }
  expect(previous.actions.checked_ref).toBeTruthy()
  await host.say(change)
  await host.restart()
  const check = await read()
  expect(check.value).toMatchObject({ put_sent: false, scope_recovery: { grants_approval: false },
    items: video_previews.map(() => ({ status: askOnce ? 'needs_confirmation' : 'not_covered' })) })
  const current = (check.value as { actions?: { checked_ref?: string } }).actions
  expect(Boolean(current?.checked_ref)).toBe(askOnce)
  expect(host.ask).not.toHaveBeenCalled()
  const submit = { method: 'submit_video_batch', video_previews }
  expect((await host.invoke({ ...submit, actions: current ?? actions })).isError).toBe(true)
  if (!askOnce) {
    await host.invoke({ ...submit, actions: previous.actions })
    await host.say('这批进展如何？')
    expect((await read()).value).not.toHaveProperty('actions.checked_ref')
    await host.invoke(submit)
  }
  expect(host.ask).toHaveBeenCalledTimes(askOnce ? 1 : 0)
  expect(host.sent).toEqual([])
})

it('keeps a known start after restart without asking again', async () => {
  const host = await fixture('先做五集')
  await host.say('从第二集开始')
  await host.restart()
  const { item, preview } = await host.prepare()
  expect(preview.video_submission_scope.status).toBe('covered')
  expect((await host.invoke({ method: 'submit_video', ...item })).isError).toBe(false)
  expect(host.ask).not.toHaveBeenCalled()
  expect(host.sent).toEqual([92])
})

it('does not replace or answer a real native confirmation', async () => {
  const host = await fixture('生成视频')
  const { item } = await host.prepare()
  const check = await host.invoke({ method: 'check_video_scope', ...item })
  expect(check.value).toMatchObject({ items: [{ status: 'needs_confirmation' }], put_sent: false,
    scope_recovery: { reason: 'confirmation_pending', clarification: 'existing_native_confirmation_once', grants_approval: false } })
  expect(host.ask).not.toHaveBeenCalled()
  expect((await host.invoke({ method: 'submit_video', ...item })).isError).toBe(true)
  expect(host.ask).toHaveBeenCalledTimes(1)
  expect(host.sent).toEqual([])
})
