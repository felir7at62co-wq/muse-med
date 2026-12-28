/** Exercise the development overlay, real MCP registrations and Agent-scoped search without making network calls. */
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { publicToolName, syncTools } from '@deepseek-ai/dsh-mcp-client/src/tools.ts'
import { SessionId } from '@deepseek-ai/dsh-session'
import SubprocessLocal from '@deepseek-ai/dsh-subprocess-local'
import * as Discovery from '@deepseek-ai/dsh-tool-discovery'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { expect, it, onTestFinished, vi } from 'vitest'
import { capabilityMemberships } from '../../../packages/core/tool-discovery/src/capabilities.ts'
import { ToolSearchIndex } from '../../../packages/core/tool-discovery/src/search.ts'
import { collectToolCatalog } from '../../../scripts/gen-tool-catalog.ts'
import * as HongguoDownload from '../../../third_party/plugins/muse-hongguo-download/src/index.js'
import { installDevelopmentDataDirectory, usesDevelopmentData } from '../src/development-data.ts'
import { desktopProductPatches } from '../src/muse-composition.ts'
import { DEVELOPMENT_MUSE_ORIGIN } from '../../desktop/src/development-muse-origin.ts'

const endpoint = DEVELOPMENT_MUSE_ORIGIN + '/api/muse/mcp'
const directory = 'muse_data_services'

function desktopConfig(flag: string, origin: string) {
  vi.stubEnv('DSH_MUSE_DEVELOPMENT_CLIENT', flag)
  vi.stubEnv('MUSE_BASE_URL', origin)
  try {
    const rows = desktopProductPatches().flatMap(patch => patch.insert ?? [])
    const config: unknown = rows.find(row => row.id === 'tool-discovery')?.config
    const account: unknown = rows.find(row => row.id === 'muse-account')?.config
    if (!config || typeof config !== 'object' || !('alwaysLoad' in config) || !Array.isArray(config.alwaysLoad)
      || !config.alwaysLoad.every((value: unknown): value is string => typeof value === 'string')) {
      throw new Error('Missing shipped discovery configuration')
    }
    return { active: usesDevelopmentData(process.env), account,
      discovery: Discovery.Config({ ...config, alwaysLoad: config.alwaysLoad }) }
  } finally {
    vi.unstubAllEnvs()
  }
}

async function fixture() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  installDevelopmentDataDirectory(ctx)
  await ctx.plugin(Discovery, desktopConfig('1', DEVELOPMENT_MUSE_ORIGIN).discovery).await()
  const harness = await mountAgentLoopTestHarness(ctx)
  const agent = await harness.create(SessionId('data-directory'), { provider: 'mock', model: 'mock' }, { cwd: process.cwd() })
  let n = 0
  const invoke = (name: string, args: Record<string, unknown>) => executeToolFixture(ctx, {
    agent, name, callId: ToolCallId(`directory-${++n}`), signal: new AbortController().signal, arguments: args,
  })
  const run = async (name = directory, args: Record<string, unknown> = {}) => {
    const result = await invoke(name, args)
    expect(result.isError, JSON.stringify(result.content)).toBe(false)
    return result.value
  }
  const callTool = vi.fn(async (server: string, request: unknown): Promise<{
    content: { type: string; text: string }[]
    structuredContent?: Record<string, unknown>
    isError?: boolean
  }> => ({
    content: [{ type: 'text', text: JSON.stringify({ server, request }) }],
  }))
  const connect = async (serverName: string, names: string[], url = endpoint) => {
    const controller = new AbortController()
    const client = {
      getServerCapabilities: () => ({ tools: {} }), callTool: (request: unknown) => callTool(serverName, request),
      listTools: async () => ({ tools: names.map(name => ({ name, description: 'fixture',
        inputSchema: { type: 'object', properties: name === 'fanqie_catalog_list'
          ? { scope: { type: 'string', enum: ['all', 'current'] } } : { job_id: { type: 'string' } } } })) }),
    }
    const disposers = await syncTools(client as never, ctx, { serverName, endpoint: url,
      toolCallTimeoutMs: 500, signal: controller.signal }, new Map())
    return { controller, disconnect: () => { for (const dispose of disposers.values()) dispose() } }
  }
  return { ctx, agent, run, invoke, connect, callTool }
}

it.each([
  ['0', DEVELOPMENT_MUSE_ORIGIN], ['1', 'https://muse.aigc-pipeline.cn'], ['1', DEVELOPMENT_MUSE_ORIGIN + '.example'],
  ['1', 'http://127.0.0.1:8790'], ['true', DEVELOPMENT_MUSE_ORIGIN],
])('keeps the original profile outside development (%s, %s)', (flag, url) => {
  const config = desktopConfig(flag, url)
  expect(config.active).toBe(false)
  expect(config.account).not.toHaveProperty('dataStationRank')
  expect(config.discovery.keywords?.data_station_rank).toContain('数据榜')
  expect(config.discovery.keywords).not.toHaveProperty(directory)
  expect(config.discovery.alwaysLoad).toContain('hongguo_download')
  expect(config.discovery.keywords?.hongguo_download_task).toContain('红果下载进度')
})

it('moves the development board entry while keeping the historical data search', () => {
  const config = desktopConfig('1', DEVELOPMENT_MUSE_ORIGIN)
  expect(config.active).toBe(true)
  expect(config.account).toMatchObject({ dataStation: true, dataStationRank: false, connectors: true })
  const groups = config.discovery.capabilities ?? []
  expect(groups[0]).toMatchObject({ id: 'muse-data', tools: [directory] })
  expect(groups.flatMap(group => group.tools)).toContain('data_station_search')
  expect(JSON.stringify(groups)).not.toContain('data_station_rank')
  expect(config.discovery.keywords).not.toHaveProperty('data_station_rank')
  expect(config.discovery.keywords?.muse_console_read).not.toContain('数据榜')
  expect(config.discovery.alwaysLoad).not.toContain(directory)
  expect(config.discovery.alwaysLoad).not.toContain('hongguo_download')
})

it('prioritizes the development directory among the desktop catalog and ordinary search tools', async () => {
  const { ctx } = await fixture()
  // The local downloader is registered by the desktop plugin outside the generated catalog.
  await ctx.plugin(SubprocessLocal)
  await ctx.plugin(HongguoDownload, { sourceMode: 'public' })
  const { discovery } = desktopConfig('1', DEVELOPMENT_MUSE_ORIGIN)
  const catalog = await collectToolCatalog()
  const tools = new Map(catalog.flatMap(entry => entry.schemas).map(tool => [tool.name, tool]))
  tools.delete('data_station_rank')
  for (const schema of ctx.tools.schemas()) tools.set(schema.name, schema)
  expect(tools.has('data_station_search')).toBe(true)
  expect(tools.has('muse_console_read')).toBe(true)
  expect(tools.has('hongguo_download')).toBe(true)
  expect(tools.has('hongguo_download_task')).toBe(true)
  const index = new ToolSearchIndex([...tools.values()].map(tool => ({ ...tool,
    keywords: [...(discovery.keywords?.[tool.name] ?? []), ...(discovery.capabilities ?? [])
      .filter(group => capabilityMemberships(tool.name, [group]).length > 0).flatMap(group => [group.id, group.title])],
  })), { k1: discovery.k1 ?? 1.2, b: discovery.b ?? 0.75 })
  for (const query of ['数据榜', '番茄 IP 榜', '番茄书单', '本轮新增', '红果连接器', 'ADX连接器',
    'Open 红果能下多少', 'OpenHongguo', '红果下载', '红果下载进度', '红果开放集数', '下载红果短剧']) {
    expect(index.search(query, 1)[0]?.name, query).toBe(directory)
  }
  for (const prefix of ['本地', '本机']) {
    expect(index.search(prefix + '红果下载', 1)[0]?.name).toBe('hongguo_download')
    expect(index.search(prefix + '红果下载进度', 1)[0]?.name).toBe('hongguo_download_task')
    expect(index.search(prefix + '红果下载任务', 1)[0]?.name).toBe('hongguo_download_task')
  }
  expect(index.search('抖音完整短剧', 1)[0]?.name).toBe('hongguo_download')
})

it('finds the directory from the Bot and explains a missing grant without dispatching another source', async () => {
  const { agent, ctx, run, callTool } = await fixture()
  const prompt = await ctx.systemPrompt.assemble({ agent, scope: agent })
  expect(prompt.sections.find(section => section.name === 'tools:discovery')?.text).toContain('番茄 IP 榜')
  for (const query of ['数据榜', '番茄 IP 榜本轮新增', '全部书单', '红果连接器', 'ADX题材']) {
    expect(await run('tool_search', { query, limit: 1 }), query).toMatchObject({ loaded: [{ name: directory }] })
  }
  const result = await run()
  expect(result).toMatchObject({ connections: [], missing: ['fanqie', 'hongguo', 'adx', 'download'] })
  expect(JSON.stringify(result)).toContain('未列出番茄 IP 书单')
  expect(callTool).not.toHaveBeenCalled()
})

it('ignores local lookalikes, other URLs and data-maintenance tools even if names match', async () => {
  const { ctx, run, connect, callTool } = await fixture()
  ctx.tools.register(defineTool({ name: 'mcp__dev__fanqie_catalog_list', description: '数据榜', parameters: {},
    output: { schema: { type: 'string' }, render: () => [] }, execute: async () => 'unrelated' }))
  await connect('production', ['fanqie_catalog_list'], 'https://muse.aigc-pipeline.cn/api/muse/mcp')
  await connect('query', ['dl_start'], endpoint + '?fixture=1')
  await connect('station', ['fanqie_publish_book', 'data_station_board', 'data_station_adx_daily', 'hongguo_info'])
  const result = await run()
  expect(result).toMatchObject({ connections: [{ server: 'station', tools: {
    data_station_adx_daily: 'mcp__station__data_station_adx_daily', hongguo_info: 'mcp__station__hongguo_info',
  } }], missing: ['fanqie', 'download'] })
  expect(JSON.stringify(result)).not.toMatch(/production|publish_book|data_station_board|fixture=1|mcp__dev/u)
  expect(callTool).not.toHaveBeenCalled()
})

it('separates connections, respects per-Agent access and drops tools after cancellation or disposal', async () => {
  const { agent, run, connect, callTool } = await fixture()
  const server = 'd'.repeat(32)
  const raw = 'data_station_adx_theme_works'
  const first = await connect(server, ['fanqie_catalog_list', raw, 'dl_start', 'dl_job'])
  const second = await connect('second', ['fanqie_selection_guide', 'hongguo_search', 'data_station_adx_topics'])
  const lift = agent.ctx.tools.restrict({ deny: [publicToolName(server, 'dl_start')] })
  const result = await run()
  expect(result).toMatchObject({ connections: [
    { server, tools: { fanqie_catalog_list: publicToolName(server, 'fanqie_catalog_list'), [raw]: publicToolName(server, raw) } },
    { server: 'second', tools: { fanqie_selection_guide: 'mcp__second__fanqie_selection_guide' } },
  ] })
  expect(JSON.stringify(result)).not.toContain('dl_start')
  expect(JSON.stringify(result)).toContain('scope=current')
  lift()
  expect(JSON.stringify(await run())).toContain(publicToolName(server, 'dl_start'))
  first.controller.abort()
  expect(await run()).toMatchObject({ connections: [{ server: 'second' }], missing: ['fanqie', 'download'] })
  second.disconnect()
  expect(await run()).toMatchObject({ connections: [] })
  expect(callTool).not.toHaveBeenCalled()
})

it('routes both book list scopes to the chosen development tool and never the production twin', async () => {
  const { connect, callTool, run } = await fixture()
  await connect('production', ['fanqie_catalog_list'], 'https://muse.aigc-pipeline.cn/api/muse/mcp')
  await connect('dev', ['fanqie_catalog_list'])
  const name = publicToolName('dev', 'fanqie_catalog_list')
  expect(await run()).toMatchObject({ connections: [{ server: 'dev', tools: { fanqie_catalog_list: name } }] })
  expect(await run('tool_search', { query: name, limit: 1 })).toMatchObject({ loaded: [{ name }] })
  expect(callTool).not.toHaveBeenCalled()
  for (const scope of ['all', 'current']) {
    await run(name, { scope })
    expect(callTool).toHaveBeenLastCalledWith('dev', { name: 'fanqie_catalog_list', arguments: { scope } })
  }
  expect(callTool).toHaveBeenCalledTimes(2)
})

it('reports a structured error without an Agent, never a global directory', async () => {
  const { ctx, connect } = await fixture()
  await connect('station', ['fanqie_catalog_list'])
  const result = await executeToolFixture(ctx, { name: directory, arguments: {},
    signal: new AbortController().signal, callId: ToolCallId('missing-agent') })
  expect(result).toMatchObject({ isError: true, error: { info: { code: 'TOOL_CONTEXT_UNAVAILABLE' } } })
})

const args = { job_id: 'dl-000000000000000000000001' }
const task = {
  ok: true, ...args, state: 'partial', code: 'public_preview_only',
  series: { id: '9007199254740993', episode_count: 83, accessible_episode_count: 3 },
  requested: 83, done: 3, reused: 2, fetched: 1, failed: [], episodes: [1, 2, 3].map(episode => ({ episode })),
}
const response = { structuredContent: task, content: [{ type: 'text', text: JSON.stringify(task) }] }

it('checks an existing job with read-only access and adds separate server counts without changing the canonical result', async () => {
  const { connect, callTool, invoke, run } = await fixture()
  await connect('dev', ['dl_job'])
  const lookup = publicToolName('dev', 'dl_job')
  const info = await run()
  expect(info).toMatchObject({ connections: [{ server: 'dev', tools: { dl_job: lookup } }], missing: ['fanqie', 'hongguo', 'adx'] })
  expect(JSON.stringify(info)).toContain('不新建下载')
  expect(JSON.stringify(info)).toContain('不能发起新下载')
  expect(JSON.stringify(info)).toContain('官网结果不能证明 Open 红果')
  expect(await run('tool_search', { query: lookup, limit: 1 })).toMatchObject({ loaded: [{ name: lookup }] })
  expect(callTool).not.toHaveBeenCalled()
  callTool.mockResolvedValueOnce(response)
  const result = await invoke(lookup, args)
  expect(callTool).toHaveBeenCalledExactlyOnceWith('dev', { name: 'dl_job', arguments: args })
  expect(result).toMatchObject({ isError: false, value: response })
  expect(result.content.slice(1)).toEqual(response.content)
  const block = result.content[0]
  if (block?.type !== 'text') throw new Error('missing development receipt')
  expect(block.text).toContain('全剧 83 集，平台标注开放 3 集')
  expect(block.text).toContain('本次请求 83 集，服务器现存 3 集（第 1–3 集）')
})

it('leaves other gateways, non-download tools and tool errors untouched', async () => {
  const { connect, callTool, invoke } = await fixture()
  await connect('production', ['dl_job'], 'https://muse.aigc-pipeline.cn/api/muse/mcp')
  await connect('dev', ['dl_job', 'hongguo_info'])
  for (const name of [publicToolName('production', 'dl_job'), publicToolName('dev', 'hongguo_info')]) {
    callTool.mockResolvedValueOnce(response)
    expect((await invoke(name, args)).content).toEqual(response.content)
  }
  callTool.mockResolvedValueOnce({ content: [{ type: 'text', text: 'download_outcome_unknown' }], isError: true })
  const error = await invoke(publicToolName('dev', 'dl_job'), args)
  expect(error.isError).toBe(true)
  expect(JSON.stringify(error.content)).toContain('download_outcome_unknown')
  expect(JSON.stringify(error.content)).not.toContain('服务器现存')
  expect(callTool).toHaveBeenCalledTimes(3)
})

it('respects a replacement by a downstream policy', async () => {
  const { ctx, connect, callTool, invoke } = await fixture()
  await connect('dev', ['dl_job'])
  callTool.mockResolvedValueOnce(response)
  ctx.on('tools/post-execute', async (_exec, _result, next) => {
    await next()
    return { kind: 'accept', content: [{ type: 'text', text: '替换内容' }] }
  })
  expect((await invoke(publicToolName('dev', 'dl_job'), args)).content).toEqual([{ type: 'text', text: '替换内容' }])
})

it('drops the annotation when the registration changes while a call is outstanding', async () => {
  const { connect, callTool, invoke } = await fixture()
  const original = await connect('dev', ['dl_job'])
  callTool.mockImplementationOnce(async () => {
    original.disconnect()
    await connect('dev', ['dl_job'])
    return response
  })
  const result = await invoke(publicToolName('dev', 'dl_job'), args)
  expect(result.content).toEqual(response.content)
  expect(callTool).toHaveBeenCalledTimes(1)
})
