/**
 * The automatic ceiling in the real tool composition.
 *
 * The stack is booted from a real profile patch: the settings service, the drama
 * row that publishes the section, the credentials row and the Jubian tool row.
 * That composition is the point — the ceiling is read through the settings
 * service's own describe pass, so a drama row that publishes no namespace takes
 * the cap away without an error anywhere, and the paid call below is what shows
 * whether the composition still carries it.
 */
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeModelToolFixture, executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import * as DramaSettings from '@deepseek-ai/dsh-drama-settings'
import { JubianLedger, readProjectBudget, updateProjectBudget } from '@deepseek-ai/dsh-jubian'
import Llm, { ToolCallId, createUserMessage } from '@deepseek-ai/dsh-llm'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import UserQuestionService from '@deepseek-ai/dsh-user-questions'
import * as ToolAskUser from '../../../interaction/tool-ask-user/src/index.ts'
import { checkBudget } from '@deepseek-ai/dsh-jubian'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import { seriesBudgetLimit } from '../src/budget-settings.ts'
import { pinnedImageSelection } from '../src/image.ts'
import * as Jubian from '../src/index.ts'
import * as UpscaleOrders from '../src/upscale-orders.ts'

it('mounts the drama default and enforces its current limit in the real tool composition', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jubian-budget-loader-'))
  const ledgerRoot = join(root, 'ledger')
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const path = url instanceof Request ? url.url : url.toString()
    if (!path.includes('/model/charge/getSelectList?taskType=2')) {
      throw new Error(`Unexpected provider request: ${path}`)
    }
    return new Response(JSON.stringify({ code: 200, data: [{ id: 42, standardId: 42, modelId: 'gpt-image-2',
      platformId: 'YU_DIAN', unitPrice: 0.5, unit: '张', genTypes: [{ id: 7, type: 3 }],
      videoStandards: [{ id: 91, ratio: '16:9', resolution: '1K', width: 1280, height: 720, genNum: 1 }] }] }),
    { status: 200 })
  })
  try {
    const { ctx } = await configurationFixture({
      rows: [
        { id: 'tool-executor-native', name: 'cordis:native-executor' },
        { id: 'config-editor', name: 'cordis:editor' },
        { id: 'settings', name: 'cordis:settings' },
        { id: 'system-prompt', name: 'cordis:prompt' },
        { id: 'tools', name: 'cordis:tools' },
        { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'mocked-token' } },
        { id: 'drama-settings', name: 'cordis:drama' },
        { id: 'tool-jubian', name: 'cordis:jubian', config: { ledgerRoot, workspaceSecrets: false } },
      ],
      builtins: { 'native-executor': NativeToolExecutor,
        prompt: SystemPrompt, tools: Tools, credentials: MemoryCredentials,
        drama: DramaSettings, jubian: Jubian,
      },
    })
    // The row is composed under the id every reader addresses, so its section is
    // both served to the Settings page and readable as the automatic ceiling.
    expect(ctx.settings.describe().map(row => row.ns)).toContain('drama-settings')
    expect(seriesBudgetLimit(ctx)).toBe(400_000)

    await ctx.settings.update('drama-settings', { seriesBudgetCents: 0 })
    expect(seriesBudgetLimit(ctx)).toBe(0)
    const tool = ctx.tools.get('jubian_video')
    expect(tool).toBeDefined()
    if (!tool) throw new Error('Missing Jubian video tool')
    const args = { method: 'image_generate', script_id: 2708, asset_name: 'x', asset_type: 1,
      prompt: 'p', image_style: 'live_action', idempotency_key: 'new-paid-image' }
    const result = await executeModelToolFixture(ctx, {
      callId: ToolCallId('budget-loader'), name: 'jubian_video', arguments: args,
      signal: new AbortController().signal,
    })
    expect(result.isError).toBe(true)
    if (result.isError) expect(result.error.message).toContain('授权上限 0.00 CNY')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(await new JubianLedger({ root: ledgerRoot }).records()).toEqual([])

    // The row the Settings page pinned is read per paid call, and it beats this
    // row's own composition config rather than merging with it.
    expect(pinnedImageSelection(ctx, { imageStandardId: 66 })).toEqual({ standardId: 66 })
    await ctx.settings.update('drama-settings', { imageStandardId: 76 })
    expect(pinnedImageSelection(ctx, { imageStandardId: 66 })).toEqual({ standardId: 76 })

    const toolRow = [...ctx.loader.entries()].find(row => row.options.name === 'cordis:jubian')
    await toolRow?.fiber?.dispose()
    expect(ctx.tools.get('jubian_video')).toBeUndefined()
  } finally {
    fetch.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})

async function budgetProjectFixture(baseUrl?: string, episodeVideoBudget = false) {
  const { ctx, home } = await configurationFixture({ hmr: false, rows: [
    { id: 'tool-executor-native', name: 'cordis:native-executor' },
    { id: 'config-editor', name: 'cordis:editor' }, { id: 'settings', name: 'cordis:settings' },
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'test-token' } },
    { id: 'drama-settings', name: 'cordis:drama' },
  ], builtins: { 'native-executor': NativeToolExecutor, prompt: SystemPrompt, tools: Tools, credentials: MemoryCredentials, drama: DramaSettings } })
  const ledgerRoot = join(home, 'ledger')
  await writeFile(join(home, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708 }))
  const fiber = ctx.plugin(Jubian, { ledgerRoot, workspaceSecrets: false, episodeVideoBudget, requireVideoIntent: episodeVideoBudget,
    ...(baseUrl === undefined ? {} : { baseUrl }) })
  await fiber
  await ctx.plugin(Llm); await ctx.plugin(SessionStore); await ctx.plugin(SessionProjections)
  await ctx.plugin(AgentRegistry); await ctx.plugin(AgentLoop, { agents: [] })
  return { ctx, home, ledgerRoot, fiber }
}

it('reads the default Jubian ledger from the isolated OS home when DSH_HOME is absent', async () => {
  const isolatedProfile = await mkdtemp(join(tmpdir(), 'jubian-default-profile-'))
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(isolatedProfile, { recursive: true, force: true })
  })
  vi.stubEnv(process.platform === 'win32' ? 'USERPROFILE' : 'HOME', isolatedProfile)
  vi.stubEnv('DSH_HOME', undefined)
  expect(homedir()).toBe(isolatedProfile)
  const ledgerRoot = join(isolatedProfile, '.dsh', 'jubian', 'ledger')
  const authorizationPath = join(ledgerRoot, 'authorization.json')
  await mkdir(ledgerRoot, { recursive: true })
  await writeFile(authorizationPath, JSON.stringify({ version: 1, projects: { 2708: { limit: '8.50', unit: 'CNY' } } }))
  const { ctx } = await configurationFixture({ hmr: false, rows: [
    { id: 'native', name: 'cordis:native-executor' },
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
    { id: 'credentials', name: 'cordis:credentials' },
    { id: 'jubian', name: 'cordis:jubian', config: { workspaceSecrets: false, generationWatch: false } },
  ], builtins: { 'native-executor': NativeToolExecutor, prompt: SystemPrompt, tools: Tools,
    credentials: MemoryCredentials, jubian: Jubian } })
  const result = await executeModelToolFixture(ctx, { name: 'jubian_budget', callId: ToolCallId('default-ledger-read'),
    arguments: { action: 'read', script_id: 2708 }, signal: new AbortController().signal })
  expect(result).toMatchObject({ isError: false, value: {
    authorization_path: authorizationPath, source: 'project', limit_cents: 850, settled_cents: 0,
  } })
})

it.each(['current', 'windows', 'posix'])('logs the approved project budget update with %s project path comparison', async (platform) => {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!
  if (platform === 'windows') Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  if (platform === 'posix') Object.defineProperty(process, 'platform', { ...descriptor, value: 'linux' })
  onTestFinished(() => { Object.defineProperty(process, 'platform', descriptor) })
  const { ctx, home, ledgerRoot, fiber } = await budgetProjectFixture()
  const noNetwork = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No provider requests in budget control'))
  try {
    const adapter = new MockAdapter([
      toolCallResponse('budget-read', 'jubian_budget', { action: 'read', script_id: 2708 }),
      (options) => {
        const result = options.messages.findLast(message => message.role === 'tool')
        const block = result?.content[0]
        if (block?.type !== 'text') throw new Error('Missing logged budget read')
        const value = JSON.parse(block.text) as { revision: string }
        return toolCallResponse('budget-update', 'jubian_budget', { action: 'update', script_id: 2708,
          project_dir: home, limit_cny: '5000', expected_revision: value.revision })
      },
      toolCallResponse('project-read', 'drama_project', { action: 'read', project_dir: home }),
      textResponse('项目预算已保存为5000元。'),
    ])
    ctx.llm.registerAdapter(['mock'], adapter)
    const agent = await ctx.agentLoop.create(SessionId('budget-owner'), { provider: 'mock', model: 'mock' }, { cwd: home })
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '项目2708总预算调整为5000元，继续制作' }] }))
    await agent.whenIdle()
    expect(adapter.requests).toHaveLength(4)
    const outputs = agent.session.snapshotEvents().filter(event => event.type === 'tool/result').map((event) => {
      const message = event.data.message, block = message.content[0]
      if (block?.type !== 'text') throw new Error('Expected logged JSON budget result')
      const result = JSON.parse(block.text) as Record<string, unknown>
      const budget = message.toolCallId === ToolCallId('project-read') ? result.budget as Record<string, unknown> : result
      return { tool_call_id: message.toolCallId, limit_cents: budget.limit_cents, script_id: budget.script_id,
        source: budget.source, settled_cents: budget.settled_cents, reserved_cents: budget.reserved_cents }
    })
    expect(outputs).toEqual([
      { tool_call_id: 'budget-read', limit_cents: 400000, script_id: 2708, source: 'default', settled_cents: 0, reserved_cents: 0 },
      { tool_call_id: 'budget-update', limit_cents: 500000, script_id: 2708, source: 'project', settled_cents: 0, reserved_cents: 0 },
      { tool_call_id: 'project-read', limit_cents: 500000, script_id: 2708, source: 'project', settled_cents: 0, reserved_cents: 0 },
    ])
    await expect(`${JSON.stringify(outputs, null, 2)}\n`).toMatchFileSnapshot(fileURLToPath(new URL('./expected/project-budget-update.json', import.meta.url)))
    const ledger = new JubianLedger({ root: ledgerRoot, defaultLimitCents: () => seriesBudgetLimit(ctx) })
    expect(await checkBudget({ ledger, method: 'image_generate', scriptId: 2708,
      quote: { amount: '4500.00', unit: 'CNY' } })).toMatchObject({ status: 'authorized', limitCents: 500000 })
    expect(noNetwork).not.toHaveBeenCalled()
    await fiber.dispose()
    expect(ctx.tools.get('jubian_budget')).toBeUndefined()
    expect(ctx.get('jubianBudget')).toBeUndefined()
  } finally { noNetwork.mockRestore() }
})


it('explains why keeping the project ceiling needs no repeated confirmation or update', async () => {
  const { ctx, home, ledgerRoot } = await budgetProjectFixture()
  await ctx.plugin(UserQuestionService)
  await ctx.plugin(ToolAskUser)
  const noNetwork = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No provider requests in budget control'))
  onTestFinished(() => { noNetwork.mockRestore() })
  const before = await ctx.jubianBudget.read(2708)
  expect(before).toMatchObject({ limit_cents: 400000, source: 'default' })
  const id = 'jubian-budget-2708'
  const replies = ['沿用默认上限', '4000元']
  ctx.on('user-questions/request', async () => {
    const selected = replies.shift()
    if (selected === undefined) throw new Error('Unexpected extra question')
    return { answers: [{ id, selected: [selected] }] }
  })
  const update = { action: 'update', script_id: 2708, project_dir: home, limit_cny: '4000', expected_revision: before.revision }
  const adapter = new MockAdapter([
    toolCallResponse('write-before-answer', 'jubian_budget', update),
    toolCallResponse('select-keep', 'ask_user_question', { questions: [{ id,
      question: '项目2708的总预算如何处理？', options: [{ label: '沿用默认上限' }, { label: '3200元' }] }] }),
    toolCallResponse('write-after-keep', 'jubian_budget', update),
    toolCallResponse('select-existing-number', 'ask_user_question', { questions: [{ id,
      question: '项目2708的总预算保持不变吗？', options: [{ label: '4000元' }, { label: '3200元' }] }] }),
    toolCallResponse('write-after-number', 'jubian_budget', update),
    textResponse('预算核对结束。'),
  ])
  ctx.llm.registerAdapter(['mock'], adapter)
  const agent = await ctx.agentLoop.create(SessionId('budget-keep'), { provider: 'mock', model: 'mock' }, { cwd: home })
  agent.followup(createUserMessage({ source: { kind: 'user' },
    content: [{ type: 'text', text: '只给第11集P2的单包预算设为24元。' }] }))
  await agent.whenIdle()
  const results = agent.session.snapshotEvents().filter(event => event.type === 'tool/result').map(event => event.data.message)
  expect(results.map(result => [result.toolCallId, result.isError])).toEqual([
    ['write-before-answer', true], ['select-keep', false], ['write-after-keep', true],
    ['select-existing-number', false], ['write-after-number', true],
  ])
  expect(replies).toEqual([])
  expect(await ctx.jubianBudget.read(2708)).toEqual(before)
  await expect(readFile(join(ledgerRoot, 'authorization.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(noNetwork).not.toHaveBeenCalled()
  const ledger = new JubianLedger({ root: ledgerRoot })
  expect(await ledger.records()).toEqual([])
  for (const result of results.filter(message => message.isError)) {
    const text = result.content.filter(part => part.type === 'text').map(part => part.text).join('')
    expect(text).toContain('Keeping the existing project total needs no update or confirmation.')
    expect(text).toContain('No budget update was written.')
    expect(text).not.toContain('Use ask_user_question with id')
    expect(text).not.toContain('4000')
    expect(text).not.toContain('2708')
  }
})

const upscaleReviewCases = ['approved', 'declined', 'keep', 'cancelled', 'foreign-source', 'source-changed', 'price-changed',
  'over-ceiling', 'existing-order', 'order-arrives', 'above-human-limit', 'wrong-human-project',
  'stale-revision', 'pause-before-confirmation'] as const

it.each(upscaleReviewCases)('reviews exact cloud HD sources once before registering their allowance: %s', async (mode) => {
  let asked = 0
  const mutations: string[] = []
  const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    expect(url.origin).toBe('https://hd-review.invalid')
    const path = url.pathname.replace('/prod-api', '')
    const method = init?.method ?? 'GET'
    const order = { id: 651, scriptId: 2708, taskType: 20, episodeId: 407, episodeCount: 7,
      parentResultId: 721, taskStatus: 'running', estimatedCost: '1.00' }
    if (method === 'GET' && path === '/admin/aigc/video/task/list') {
      const rows = mode === 'existing-order' || (mode === 'order-arrives' && asked) ? [order] : []
      return Response.json({ code: 200, data: { total: rows.length, rows } })
    }
    if (method === 'GET' && path === '/admin/aigc/video/task/651') return Response.json({ code: 200, data: order })
    if (method === 'GET' && path === '/admin/aigc/video/task/451') {
      return Response.json({ code: 200, data: { id: 451, scriptId: mode === 'foreign-source' ? 2709 : 2708,
        episodeId: 407, episodeCount: 7, taskName: 'EP07-P1', taskType: 1, taskStatus: 'succeeded' } })
    }
    if (method === 'POST' && path === '/admin/aigc/video/task/sub/list') {
      const result = asked && mode === 'source-changed' ? 722 : 721
      return Response.json({ code: 200, data: { total: 1, rows: [{ id: result, firstResultId: result, parentResultId: result,
        aigcVideoTaskId: 451, taskStatus: 'succeeded', duration: 8,
        resultList: [{ tosVideoUrl: 'https://fixture.invalid/source.mp4?signature=private-fixture' }] }] } })
    }
    if (method === 'GET' && path === '/model/charge/getSelectList') {
      if (mode === 'pause-before-confirmation') agent.followup(createUserMessage({ source: { kind: 'user' },
        content: [{ type: 'text', text: '先暂停，别买高清。' }] }))
      return Response.json({ code: 200, data: [{ id: 27, modelId: 'AI MediaKit', platformId: 'AI_MEDIA_KIT',
        unit: '元/条', unitPrice: asked && mode === 'price-changed' ? 1.25 : 1,
        videoStandards: [{ id: 165, modelId: 'AI MediaKit', resolution: '1080p', height: 4, width: 0, frames: 31 }] }] })
    }
    mutations.push(method + ' ' + path)
    throw new Error('Unexpected request to offline HD fixture')
  })
  onTestFinished(() => { provider.mockRestore() })
  const { ctx, home, ledgerRoot } = await budgetProjectFixture('https://hd-review.invalid/prod-api')
  await ctx.plugin(UserQuestionService)
  const before = await ctx.jubianBudget.read(2708)
  ctx.on('user-questions/request', async ({ questions, agent }) => {
    asked++
    const [question] = questions
    expect(question?.question).toContain('第7集第1包（1.00 元）')
    expect(question?.question).toContain('预估 1.00 元，额度上限 3.00 元')
    expect(question?.question).not.toMatch(/451|721|private-fixture/u)
    expect(question?.intent?.kind).toBe('approval')
    if (!question) throw new Error('Missing HD review question')
    if (mode === 'cancelled') agent?.followup(createUserMessage({ source: { kind: 'user' },
      content: [{ type: 'text', text: '先暂停，别买高清。' }] }))
    return { answers: [{ id: question.id, selected: [mode === 'declined' ? '保留，不登记' : '同意这组选片和额度'] }] }
  })
  const update = { action: 'update_upscale_batch', script_id: 2708, project_dir: home, batch_id: 'selected-hd',
    source_task_ids: [451], limit_cny: mode === 'over-ceiling' ? '0.50' : '3.00',
    expected_revision: mode === 'stale-revision' ? 'stale-budget-revision' : before.revision }
  const adapter = new MockAdapter([
    toolCallResponse('hd-set', 'jubian_budget', update),
    ...(['approved', 'declined'].includes(mode) ? [toolCallResponse('hd-repeat', 'jubian_budget', update)] : []),
    textResponse('预算核对结束。'),
    textResponse('已暂停。'),
  ])
  ctx.llm.registerAdapter(['mock'], adapter)
  const agent = await ctx.agentLoop.create(SessionId('hd-budget-review'), { provider: 'mock', model: 'mock' }, { cwd: home })
  const instruction = mode === 'keep' ? '高清额度保持原样。' : mode === 'above-human-limit' ? '把第7集选片转高清，最高2元。'
    : mode === 'wrong-human-project' ? '把项目2709第7集选好的片段转高清，最高3元。' : '把第7集选好的片段转高清，最高3元。'
  agent.followup(createUserMessage({ source: { kind: 'user' },
    content: [{ type: 'text', text: instruction }] }))
  await agent.whenIdle()
  const results = agent.session.snapshotEvents().filter(event => event.type === 'tool/result').map(event => event.data.message)
  const set = results.find(result => result.toolCallId === ToolCallId('hd-set'))
  const resultText = set?.content.map(part => part.type === 'text' ? part.text : '').join('')
  expect(asked, resultText).toBe(['approved', 'declined', 'cancelled', 'source-changed', 'price-changed', 'order-arrives'].includes(mode) ? 1 : 0)
  const after = await ctx.jubianBudget.read(2708)
  if (mode === 'approved') {
    expect(set?.isError).toBe(false)
    const replay = results.find(result => result.toolCallId === ToolCallId('hd-repeat'))
    expect(replay?.isError).toBe(false)
    expect(after).toMatchObject({ limit_cents: before.limit_cents, source: 'default',
      upscale_batches: [{ batch_id: 'selected-hd', source_task_ids: [451] }] })
  } else {
    expect(after).toEqual(before)
    await expect(readFile(join(ledgerRoot, 'authorization.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    if (mode === 'existing-order') {
      expect(set?.isError, resultText).toBe(false)
      expect(resultText).toContain('"status":"existing_order"')
    } else if (mode !== 'cancelled') expect(set?.isError).toBe(true)
  }
  if (mode === 'declined') expect(results.at(-1)?.isError).toBe(true)
  if (mode === 'stale-revision') expect(resultText).toContain('高清额度版本已变化')
  if (mode === 'pause-before-confirmation') expect(resultText).toContain('用户指令已变更')
  expect(mutations).toEqual([])
  expect(await new JubianLedger({ root: ledgerRoot }).records()).toEqual([])
})

it('asks the human to approve resolved episode IDs and keeps the existing project ceiling', async () => {
  const project = await mkdtemp(join(tmpdir(), 'jubian-episode-budget-loader-'))
  onTestFinished(async () => { await rm(project, { recursive: true, force: true }) })
  await writeFile(join(project, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708 }))
  const ledgerRoot = join(project, 'ledger')
  let catalogueReads = 0
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString()
    if (init?.method === 'GET' && url.includes('/aigc/episode/list?scriptId=2708&pageNum=1&pageSize=1000')) {
      return Response.json({ code: 200, data: { total: catalogueReads++ === 0 ? 3 : 2, rows: [
        { id: 401, episodeCount: 11 }, { id: 402, episodeCount: 12 },
      ] } })
    }
    if (init?.method === 'GET' && url.endsWith('/admin/aigc/video/task/42')) {
      return Response.json({ code: 200, data: { id: 42, taskStatus: 'failed', realCost: '0' } })
    }
    if (init?.method === 'POST' && url.endsWith('/admin/aigc/video/task/sub/list')) {
      return Response.json({ code: 200, data: { rows: [{ id: 99, taskStatus: 'failed' }] } })
    }
    throw new Error('Unexpected fixture request ' + url)
  })
  onTestFinished(() => { fetch.mockRestore() })
  const { ctx } = await configurationFixture({ hmr: false, rows: [
    { id: 'tool-executor-native', name: 'cordis:native-executor' },
    { id: 'config-editor', name: 'cordis:editor' }, { id: 'settings', name: 'cordis:settings' },
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'mock-token' } },
    { id: 'drama-settings', name: 'cordis:drama' },
    { id: 'tool-jubian', name: 'cordis:jubian', config: { ledgerRoot, workspaceSecrets: false, episodeVideoBudget: true } },
  ], builtins: { 'native-executor': NativeToolExecutor, prompt: SystemPrompt, tools: Tools,
    credentials: MemoryCredentials, drama: DramaSettings, jubian: Jubian } })
  await ctx.plugin(Llm); await ctx.plugin(SessionStore); await ctx.plugin(SessionProjections)
  await ctx.plugin(AgentRegistry); await ctx.plugin(UserQuestionService); await ctx.plugin(AgentLoop, { agents: [] })
  const asked: string[] = []
  ctx.on('user-questions/request', async (request) => {
    const question = request.questions[0]!
    expect(request.agent?.session.id).toBe(SessionId('episode-budget-operator'))
    expect(request.agent?.session.header.cwd).toBe(project)
    expect(request.wait).toBeUndefined()
    asked.push(question.question)
    return { answers: [{ id: question.id, selected: [asked.length === 1 ? '拒绝' : '同意'] }] }
  })

  const ledger = new JubianLedger({ root: ledgerRoot, defaultLimitCents: () => 400000 })
  const previous = await readProjectBudget(ledger, 2708)
  const change = { action: 'update_episode_video', script_id: 2708,
    project_dir: project, limit_cny: '100.00', expected_revision: previous.revision, episode_ids: [401, 402] }
  const adapter = new MockAdapter([
    toolCallResponse('missing-episode-scope', 'jubian_budget', { ...change, episode_ids: undefined }),
    toolCallResponse('duplicate-episode-scope', 'jubian_budget', { ...change, episode_ids: [401, 401] }),
    toolCallResponse('incomplete-episode-catalogue', 'jubian_budget', change),
    toolCallResponse('unauthorized-episode', 'jubian_budget', { ...change, episode_ids: [400] }),
    toolCallResponse('stale-budget-scope', 'jubian_budget', { ...change, expected_revision: 'stale' }),
    toolCallResponse('refused-episode-budget', 'jubian_budget', change),
    toolCallResponse('approved-episode-budget', 'jubian_budget', change),
    toolCallResponse('retry-episode-budget', 'jubian_budget', change),
    toolCallResponse('retry-without-provider-scope', 'jubian_video', { method: 'retry', task_id: 42, idempotency_key: 'fixture-retry' }),
    textResponse('核对结束。'),
  ])
  ctx.llm.registerAdapter(['mock'], adapter)
  const agent = await ctx.agentLoop.create(SessionId('episode-budget-operator'), { provider: 'mock', model: 'mock' }, { cwd: project })
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '请核对第11至12集的基础视频额度。' }] }))
  await agent.whenIdle()

  expect(asked).toHaveLength(2)
  for (const question of asked) {
    expect(question).toMatch(/项目 2708.*第11集（ID 401）.*第12集（ID 402）.*100\.00 CNY/u)
  }
  expect(await readProjectBudget(ledger, 2708)).toMatchObject({
    limit_cents: 400000, source: 'default', settled_cents: 0, reserved_cents: 0,
    episode_video_limits_cents: { '401': 10000, '402': 10000 },
  })
  const results = agent.session.snapshotEvents().filter(event => event.type === 'tool/result')
  expect(results.map(result => result.data.message.isError ?? false)).toEqual([true, true, true, true, true, true, false, false, true])
  const responses = ['original bound Muse session', 'distinct positive provider episode IDs', 'catalogue is incomplete or ambiguous',
    'distinct episodes of the bound project', 'Budget revision changed', 'was not approved',
    'episode_video_limits_cents', 'episode_video_limits_cents', '未发送请求']
  for (const [index, result] of results.entries()) {
    expect(JSON.stringify(result.data.message.content)).toContain(responses[index])
  }
  expect(fetch.mock.calls.some(([input]) => {
    const url = input instanceof Request ? input.url : input.toString()
    return url.includes('/task/retry/')
  })).toBe(false)
  const saved: unknown = JSON.parse(await readFile(join(ledgerRoot, 'authorization.json'), 'utf8'))
  expect(saved).toMatchObject({ episode_video_approval_history: [{
    kind: 'user-answer', reference: 'episode-budget-operator/approved-episode-budget',
    script_id: 2708, episode_ids: [401, 402], limit_cents: 10000,
  }] })
  expect(await ledger.records()).toEqual([])
})

it('MED-434 does not display episode approval against a concurrently replaced budget revision', async () => {
  const competingText = '确认将项目2708的项目总预算调为1000元。'
  const competing = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: competingText }] })
  const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    expect(url.origin).toBe('https://revision-race.invalid')
    expect(url.pathname).toBe('/aigc/episode/list')
    expect(init?.method).toBe('GET')
    await updateProjectBudget(ledger, { script_id: 2708, limit_cents: 100_000, expected_revision: before.revision,
      authorization: { kind: 'user-message', reference: competing.id, text: competingText } })
    return Response.json({ code: 200, data: { total: 1, rows: [{ id: 401, episodeCount: 11 }] } })
  })
  onTestFinished(() => { provider.mockRestore() })
  const { ctx, home, ledgerRoot } = await budgetProjectFixture('https://revision-race.invalid', true)
  await ctx.plugin(UserQuestionService)
  const asked = vi.fn()
  ctx.on('user-questions/request', asked)
  const before = await ctx.jubianBudget.read(2708)
  const ledger = new JubianLedger({ root: ledgerRoot, defaultLimitCents: () => seriesBudgetLimit(ctx) })
  ctx.llm.registerAdapter(['mock'], new MockAdapter([toolCallResponse('revision-race', 'jubian_budget', {
    action: 'update_episode_video', script_id: 2708, project_dir: home, limit_cny: '10.00',
    expected_revision: before.revision, episode_ids: [401],
  }), textResponse('本次先保留。')]))
  const agent = await ctx.agentLoop.create(SessionId('episode-budget-race'), { provider: 'mock', model: 'mock' }, { cwd: home })
  agent.followup(createUserMessage({ source: { kind: 'user' },
    content: [{ type: 'text', text: '请核对第11集的基础视频额度。' }] }))
  await agent.whenIdle()
  const result = agent.session.snapshotEvents().find(event => event.type === 'tool/result')
  expect(result?.data.message.isError).toBe(true)
  expect(JSON.stringify(result?.data.message.content)).toContain('Budget revision changed')
  expect(asked).not.toHaveBeenCalled()
  expect(provider).toHaveBeenCalledTimes(1)
  const after = await ctx.jubianBudget.read(2708)
  expect(after).toMatchObject({ source: 'project', limit_cents: 100_000 })
  expect(after.episode_video_limits_cents ?? {}).toEqual({})
  expect(await ledger.records()).toEqual([])
})

it.each(['no human service', 'questions blocked'])('reads a matching episode allowance with %s without approval or writing', async (mode) => {
  const reads: string[] = []
  let verifiedCatalogue = { total: 3, rows: [
    { id: 401, episodeCount: 11 }, { id: 402, episodeCount: 12 }, { id: 403, episodeCount: 13 },
  ] }
  let onInventoryRead: (() => Promise<void>) | undefined
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    expect(init?.method).toBe('GET')
    const url = new URL(input instanceof Request ? input.url : input)
    expect(url.origin).toBe('https://episode-budget-review.invalid')
    expect(url.pathname).toBe('/prod-api/aigc/episode/list')
    expect(url.searchParams.get('scriptId')).toBe('2708')
    reads.push(url.pathname)
    await onInventoryRead?.()
    return Response.json({ code: 200, data: verifiedCatalogue })
  })
  onTestFinished(() => { transport.mockRestore() })
  const { ctx, home, ledgerRoot } = await budgetProjectFixture('https://episode-budget-review.invalid/prod-api', true)
  const prompted = vi.fn(() => { throw new Error('Read-only episode budget must not ask a question') })
  if (mode === 'questions blocked') {
    await ctx.plugin(UserQuestionService)
    ctx.on('user-questions/request', prompted)
    ctx.tools.guard(exec => exec.name === 'ask_user_question' ? 'fixture prevents questions' : undefined)
  }
  const authorization = join(ledgerRoot, 'authorization.json')
  const stored = { version: 1, projects: { 2708: { limit: '4000.00', unit: 'CNY' } },
    episode_video_limits: { 2708: { 401: 10000, 402: 10000, 403: 9000 } } }
  const originalBytes = JSON.stringify(stored)
  await mkdir(ledgerRoot, { recursive: true })
  await writeFile(authorization, originalBytes)
  const before = await ctx.jubianBudget.read(2708)
  ctx.llm.registerAdapter(['mock'], new MockAdapter([textResponse('可以核对现状。')]))
  const agent = await ctx.agentLoop.create(SessionId('episode-budget-read'), { provider: 'mock', model: 'mock' }, { cwd: home })
  const otherSession = await ctx.agentLoop.create(SessionId('unrelated-budget-read'), { provider: 'mock', model: 'mock' }, { cwd: ledgerRoot })
  const original = { action: 'update_episode_video', script_id: 2708, project_dir: home, episode_ids: [401, 402],
    limit_cny: '100', expected_revision: before.revision }
  const invoke = async (id: string, overrides: Partial<typeof original> = {}, caller = agent) => await executeToolFixture(ctx, {
    agent: caller, name: 'jubian_budget', callId: ToolCallId(id), arguments: { ...original, ...overrides },
    signal: new AbortController().signal,
  })
  const same = await invoke('same-episode-budget')
  expect(same).toMatchObject({ isError: false, value: { ...before, status: 'unchanged', budget_updated: false } })
  expect(reads).toHaveLength(1)
  const refusals: [string, Partial<typeof original>][] = [
    ['mixed-amounts', { episode_ids: [401, 403] }], ['missing-allowance', { episode_ids: [404] }],
    ['changed-amount', { limit_cny: '101' }], ['duplicate-scope', { episode_ids: [401, 401] }],
    ['empty-scope', { episode_ids: [] }], ['stale-different-amount', { expected_revision: 'stale', limit_cny: '101' }],
    ['foreign-project', { script_id: 2709 }],
  ]
  for (const [label, overrides] of refusals) {
    const result = await invoke(label, overrides)
    expect(result.isError, label).toBe(true)
  }
  expect((await invoke('wrong-session', {}, otherSession)).isError).toBe(true)
  const removeBudgetGuard = ctx.tools.guard(exec => exec.name === 'jubian_budget' ? 'fixture denies budget access' : undefined)
  try {
    const denied = await invoke('denied-budget-access')
    expect(denied.isError).toBe(true)
    expect(JSON.stringify(denied.content)).toContain('fixture denies budget access')
  } finally { removeBudgetGuard() }
  verifiedCatalogue = { total: 3, rows: [{ id: 401, episodeCount: 11 }, { id: 403, episodeCount: 13 }] }
  expect((await invoke('unverified-inventory')).isError).toBe(true)
  expect(await ctx.jubianBudget.read(2708)).toEqual(before)
  expect(await readFile(authorization, 'utf8')).toBe(originalBytes)
  expect(await new JubianLedger({ root: ledgerRoot }).records()).toEqual([])
  verifiedCatalogue = { total: 2, rows: [{ id: 401, episodeCount: 11 }, { id: 402, episodeCount: 12 }] }
  const projectConfig = join(home, 'project_config.json')
  const originalConfig = await readFile(projectConfig, 'utf8')
  onInventoryRead = async () => { await writeFile(projectConfig, JSON.stringify({ jubian_script_id: 2709 })) }
  try {
    expect((await invoke('concurrent-project-change')).isError).toBe(true)
  } finally { await writeFile(projectConfig, originalConfig) }
  onInventoryRead = undefined
  const otherEpisodeChanged = JSON.stringify({ ...stored, episode_video_limits: { 2708: { 401: 10000, 402: 10000, 403: 9100 } } })
  await writeFile(authorization, otherEpisodeChanged)
  const updated = await ctx.jubianBudget.read(2708)
  expect(updated.revision).not.toBe(before.revision)
  const retry = await invoke('read-existing-with-older-revision')
  expect(retry).toMatchObject({ isError: false, value: { ...updated, status: 'unchanged', budget_updated: false } })
  expect(await ctx.jubianBudget.read(2708)).toEqual(updated)
  expect(await readFile(authorization, 'utf8')).toBe(otherEpisodeChanged)
  await writeFile(authorization, originalBytes)
  const concurrentValue = JSON.stringify({ ...stored, episode_video_limits: { 2708: { 401: 8000, 402: 10000, 403: 9000 } } })
  onInventoryRead = async () => { await writeFile(authorization, concurrentValue) }
  const raced = await invoke('concurrent-budget-change')
  expect(raced.isError).toBe(true)
  expect(JSON.stringify(raced.content)).toContain('Budget revision changed')
  expect(await readFile(authorization, 'utf8')).toBe(concurrentValue)
  onInventoryRead = undefined
  await writeFile(authorization, originalBytes)
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '先暂停。' }] }))
  await agent.whenIdle()
  const paused = await invoke('paused-session')
  expect(paused.isError).toBe(true)
  expect(JSON.stringify(paused.content)).toContain('current session changed')
  expect(await readFile(authorization, 'utf8')).toBe(originalBytes)
  expect(prompted).not.toHaveBeenCalled()
})

it('registers only the authorized original sources and reconciles a manual cloud charge without changing production spend', async () => {
  const { ctx, home } = await budgetProjectFixture()
  const provider = vi.spyOn(UpscaleOrders, 'readUpscaleCharges')
    .mockResolvedValueOnce([{ source_task_id: 101, order_id: '7001', actual_cny: null, reserved_cny: '1.5' }])
    .mockResolvedValueOnce([{ source_task_id: 101, order_id: '7001', actual_cny: '0.225' }])
  onTestFinished(() => { provider.mockRestore() })
  const before = await ctx.jubianBudget.read(2708)
  const base = { script_id: 2708, project_dir: home, expected_revision: before.revision, limit_cny: '9' }
  const update = { action: 'update_upscale_batch', ...base, batch_id: 'episode-hd', source_task_ids: [101, 102] }
  const refresh = { action: 'refresh_upscale_batch', script_id: 2708, batch_id: 'episode-hd' }
  const adapter = new MockAdapter([
    toolCallResponse('no-batch', 'jubian_budget', refresh),
    toolCallResponse('no-sources', 'jubian_budget', { ...update, source_task_ids: [] }),
    toolCallResponse('changed-scope', 'jubian_budget', { ...update, source_task_ids: [101, 103] }),
    toolCallResponse('save', 'jubian_budget', update),
    toolCallResponse('other-batch', 'jubian_budget', { ...refresh, batch_id: 'another' }),
    toolCallResponse('refresh', 'jubian_budget', refresh),
    textResponse('已核对本批高清的云单。'),
  ])
  ctx.llm.registerAdapter(['mock'], adapter)
  const agent = await ctx.agentLoop.create(SessionId('upscale-owner'), { provider: 'mock', model: 'mock' }, { cwd: home })
  agent.followup(createUserMessage({ source: { kind: 'user' },
    content: [{ type: 'text', text: '项目2708 高清专项预算上限9元，来源任务 [102,101]' }] }))
  await agent.whenIdle()
  const outputs = agent.session.snapshotEvents().filter(e => e.type === 'tool/result').map(e => e.data.message)
  expect(outputs.map(m => [m.toolCallId, m.isError])).toEqual([
    ['no-batch', true], ['no-sources', true], ['changed-scope', true],
    ['save', false], ['other-batch', true], ['refresh', false],
  ])
  expect(provider.mock.calls.map(call => [call[1], call[2]])).toEqual([[2708, [101, 102]], [2708, [101, 102]]])
  const budget = await ctx.jubianBudget.read(2708)
  expect(budget).toMatchObject({ limit_cents: before.limit_cents, settled_cents: 0, reserved_cents: 0 })
  const batch = budget.upscale_batches?.[0]
  expect(batch).toMatchObject({ source_task_ids: [101, 102], accounting_complete: true })
  expect(Number(batch?.actual_cny)).toBe(0.225)
  expect(Number(batch?.remaining_cny)).toBe(8.775)
})

it.each(['mixed-currency', 'missing-currency'])
('logs %s accounting and refuses a new image before any paid request or intent', async (scenario) => {
  const root = await mkdtemp(join(tmpdir(), 'jubian-budget-currency-')), ledgerRoot = join(root, 'ledger')
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }) })
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const path = url instanceof Request ? url.url : url.toString()
    if (!path.includes('/model/charge/getSelectList?taskType=2')) throw new Error('Unexpected paid provider request')
    return new Response(JSON.stringify({ code: 200, data: [{ id: 42, standardId: 42, modelId: 'gpt-image-2',
      platformId: 'YU_DIAN', unitPrice: 0.5, unit: '张', genTypes: [{ id: 7, type: 3 }],
      videoStandards: [{ id: 91, ratio: '16:9', resolution: '1K', width: 1280, height: 720, genNum: 1 }] }] }),
    { status: 200 })
  })
  onTestFinished(() => { fetch.mockRestore() })
  const { ctx, home } = await configurationFixture({ hmr: false, rows: [
    { id: 'tool-executor-native', name: 'cordis:native-executor' },
    { id: 'config-editor', name: 'cordis:editor' }, { id: 'settings', name: 'cordis:settings' },
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'mocked-token' } },
    { id: 'drama-settings', name: 'cordis:drama' },
    { id: 'jubian', name: 'cordis:jubian', config: { ledgerRoot, workspaceSecrets: false } },
  ], builtins: { 'native-executor': NativeToolExecutor, prompt: SystemPrompt, tools: Tools, credentials: MemoryCredentials,
    drama: DramaSettings, jubian: Jubian } })
  const ledger = new JubianLedger({ root: ledgerRoot })
  if (scenario === 'mixed-currency') {
    for (const unit of ['CNY', 'USD']) {
      await ledger.begin({ idempotencyKey: `history-${unit}`, method: 'image_generate', scriptId: 2708,
        requestSha256: `sha256:history-${unit}`, quotedAmount: '1.00', quoteUnit: unit })
      await ledger.settle(`history-${unit}`, { httpStatus: 200, applicationCode: 200,
        responseSha256: 'sha256:history-response', outcome: 'accepted' })
    }
  } else {
    await mkdir(ledgerRoot, { recursive: true })
    const legacy = { phase: 'begin', record_id: 'history-missing-currency', idempotency_key: 'history-missing-currency',
      method: 'image_generate', script_id: 2708, at: '2026-10-05T00:00:00Z',
      request_sha256: 'sha256:history-missing-currency', quoted_amount: '1.00', quote_unit: null }
    await writeFile(join(ledgerRoot, '2026-10-05.ndjson'), `${JSON.stringify(legacy)}\n`)
  }
  const before = await ledger.records()
  await ctx.plugin(Llm); await ctx.plugin(SessionStore); await ctx.plugin(SessionProjections)
  await ctx.plugin(AgentRegistry); await ctx.plugin(AgentLoop, { agents: [] })
  try {
    const adapter = new MockAdapter([
      toolCallResponse('currency-budget', 'jubian_budget', { action: 'read', script_id: 2708 }),
      toolCallResponse('currency-image', 'jubian_video', { method: 'image_generate', script_id: 2708,
        asset_name: '场景', asset_type: 1, prompt: '明亮的房间', image_style: 'live_action', idempotency_key: 'currency-new-image' }),
      textResponse('项目历史币种无法核对，预算无法比较。本次没有提交生成，请先核对历史账务。'),
    ])
    ctx.llm.registerAdapter(['mock'], adapter)
    expect(await ctx.credentials.resolve(credentialRef('JUBIANAI_ADMIN_TOKEN'))).toMatchObject({ value: 'mocked-token' })
    const agent = await ctx.agentLoop.create(SessionId('currency-budget-owner'),
      { provider: 'mock', model: 'mock' }, { cwd: home })
    agent.followup(createUserMessage({ source: { kind: 'user' },
      content: [{ type: 'text', text: '读取项目2708预算并生成一张场景图' }] }))
    await agent.whenIdle()
    expect(adapter.requests).toHaveLength(3)
    const outputs = agent.session.snapshotEvents().filter(event => event.type === 'tool/result').map((event) => {
      const message = event.data.message, block = message.content[0]
      if (block?.type !== 'text') throw new Error('Expected logged budget output')
      if (message.isError) return { tool_call_id: message.toolCallId,
        is_error: true, message: block.text }
      const result = JSON.parse(block.text) as Record<string, unknown>
      return { tool_call_id: message.toolCallId, unit: result.unit,
        accounting_complete: result.accounting_complete, remaining_cents: result.remaining_cents }
    })
    const currencyMessage: unknown = expect.stringContaining(scenario === 'mixed-currency' ? 'CNY、USD' : '没有报价')
    expect(outputs).toMatchObject([
      { tool_call_id: 'currency-budget', unit: 'CNY', accounting_complete: false, remaining_cents: null },
      { tool_call_id: 'currency-image', is_error: true, message: currencyMessage },
    ])
    await expect(`${JSON.stringify(outputs, null, 2)}\n`).toMatchFileSnapshot(
      fileURLToPath(new URL(scenario === 'mixed-currency'
        ? './expected/project-budget-currency-refusal.json' : './expected/project-budget-missing-currency-refusal.json', import.meta.url)))
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(await ledger.records()).toEqual(before)
  } finally { fetch.mockRestore() }
})

it.each(['live', 'released'] as const)('MED-451 checks the original HD owner after the native catalogue read: %s', async (mode) => {
  const origin = 'https://owner-release.invalid'
  const calls: string[] = []
  const original = 'https://source.invalid/original.mp4'
  const key = 'original-hd-owner-release'
  const task = { id: 701, scriptId: 2708, storyboardId: 401, episodeId: 44, episodeCount: 4,
    taskType: 1, taskStatus: 'succeeded', taskName: 'EP04-P1' }
  const lifecycle: { releaseOwner?: () => Promise<void>; released: boolean } = { released: false }
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input instanceof URL ? input.href : input)
    expect(url.origin).toBe(origin)
    const method = init?.method ?? 'GET'
    const path = url.pathname
    const route = method + ' ' + path
    calls.push(route)
    let data: unknown
    if (route === 'GET /admin/aigc/video/task/701') data = task
    else if (route === 'GET /aigc/storyboard/401') data = { id: 401, scriptId: 2708, episodeId: 44, episodeCount: 4 }
    else if (route === 'GET /admin/aigc/video/task/list') data = { total: 0, rows: [] }
    else if (route === 'POST /admin/aigc/video/task/sub/list') {
      if (typeof init?.body !== 'string') throw new Error('Expected an original task lookup')
      expect(JSON.parse(init.body)).toEqual({ aigcVideoTaskId: 701 })
      data = { total: 1, rows: [{ id: 801, scriptId: 2708, episodeId: 44, episodeCount: 4, storyboardId: 401,
        aigcVideoTaskId: 701, taskStatus: 'succeeded', duration: 8, firstResultId: 901, parentResultId: 901,
        resultList: [{ firstResultId: 901, taskType: 1, resultStatus: 'succeeded', tosVideoUrl: original }] }] }
    } else if (route === 'GET /model/charge/getSelectList') {
      expect(url.searchParams.get('taskType')).toBe('20')
      if (mode === 'released' && !lifecycle.released) {
        if (!lifecycle.releaseOwner) throw new Error('Missing actual live owner release')
        await lifecycle.releaseOwner()
        lifecycle.released = true
      }
      data = [{ id: 27, modelId: 'AI MediaKit', platformId: 'AI_MEDIA_KIT', unitPrice: 1, unit: '元/条',
        videoStandards: [{ id: 165, modelId: 'AI MediaKit', resolution: '1080p', height: 4, width: 0, frames: 31 }] }]
    } else if (route === 'POST /aigc/storyboard/hdConversion') {
      expect(mode).toBe('live')
      if (typeof init?.body !== 'string') throw new Error('Expected a simulated HD write')
      expect(JSON.parse(init.body)).toMatchObject({ scriptId: 2708, episodeId: 44, firstResultId: 901,
        parentResultId: 901, videoUrl: original, taskType: 20 })
      data = 1007
    } else throw new Error('Unexpected provider call: ' + route)
    return Response.json({ code: 200, data })
  })
  onTestFinished(() => { fetch.mockRestore() })
  const { ctx, home, ledgerRoot } = await budgetProjectFixture(origin, true)
  ctx.llm.registerAdapter(['mock'], new MockAdapter([textResponse('保留原片与原任务。')]))
  const owner = await ctx.agents.create({ sessionId: SessionId('451-original-hd'), agentOptions: { provider: 'mock', model: 'mock' },
    meta: { cwd: home } })
  lifecycle.releaseOwner = async () => {
    expect(ctx.agents.get(owner.agent.id)).toBe(owner.agent)
    await owner.dispose()
    expect(ctx.agents.get(owner.agent.id)).toBeUndefined()
  }
  onTestFinished(async () => { if (ctx.agents.get(owner.agent.id) === owner.agent) await owner.dispose() })
  owner.agent.followup(createUserMessage({ source: { kind: 'user' },
    content: [{ type: 'text', text: '把第4集原任务701的原结果901转高清。' }] }))
  await owner.agent.whenIdle()
  const invoke = (label: string) => executeToolFixture(ctx, { callId: ToolCallId(label), name: 'jubian_video', agent: owner.agent,
    arguments: { method: 'upscale', script_id: 2708, task_id: 701, upscale_provider: 'jubian', idempotency_key: key },
    signal: new AbortController().signal })
  const result = await invoke('451-original-hd')
  const ledger = new JubianLedger({ root: ledgerRoot })
  expect(calls).toContain('GET /model/charge/getSelectList')
  expect(calls.filter(route => route === 'POST /admin/aigc/video/task/sub/list').length).toBeGreaterThan(1)
  if (mode === 'released') {
    expect(lifecycle.released).toBe(true)
    expect(result.isError, JSON.stringify(result.content)).toBe(true)
    expect(JSON.stringify(result.content)).toContain('高清委托或项目已有变化')
    expect(calls).not.toContain('POST /aigc/storyboard/hdConversion')
    expect(await ledger.records()).toEqual([])
  } else {
    expect(result.isError, JSON.stringify(result.content)).toBe(false)
    expect(result.value).toMatchObject({ replayed: false, outcome: 'accepted', accepted_task_id: '1007' })
    const replay = await invoke('451-original-hd-replay')
    expect(replay.isError, JSON.stringify(replay.content)).toBe(false)
    expect(replay.value).toMatchObject({ replayed: true, outcome: 'accepted', accepted_task_id: null })
    expect(calls.filter(route => route === 'POST /aigc/storyboard/hdConversion')).toHaveLength(1)
    const records = await ledger.records()
    expect(records).toMatchObject([{ idempotency_key: key, method: 'video_upscale', outcome: 'accepted',
      quoted_amount: '1.00', quote_unit: 'CNY' }])
    expect(records).toHaveLength(1)
  }
})
