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
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import * as DramaSettings from '@deepseek-ai/dsh-drama-settings'
import { JubianLedger, readProjectBudget } from '@deepseek-ai/dsh-jubian'
import Llm, { ToolCallId, createUserMessage } from '@deepseek-ai/dsh-llm'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import UserQuestionService from '@deepseek-ai/dsh-user-questions'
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

async function budgetProjectFixture() {
  const { ctx, home } = await configurationFixture({ hmr: false, rows: [
    { id: 'tool-executor-native', name: 'cordis:native-executor' },
    { id: 'config-editor', name: 'cordis:editor' }, { id: 'settings', name: 'cordis:settings' },
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'test-token' } },
    { id: 'drama-settings', name: 'cordis:drama' },
  ], builtins: { 'native-executor': NativeToolExecutor, prompt: SystemPrompt, tools: Tools, credentials: MemoryCredentials, drama: DramaSettings } })
  const ledgerRoot = join(home, 'ledger')
  await writeFile(join(home, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708 }))
  const fiber = ctx.plugin(Jubian, { ledgerRoot, workspaceSecrets: false })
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
