/** Development-only discovery and interpretation of existing Muse data receipts. Neither issues business calls. */
import type { Context } from '@deepseek-ai/cordis'
import { mcpToolSourceAt } from '@deepseek-ai/dsh-mcp-client'
import { defineTool, type PostToolDecision, ToolContextUnavailableError, type ToolDefinition, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import { downloadSummary } from './development-download.ts'

const ORIGIN = 'https://dev.muse.aigc-pipeline.cn'
const ENDPOINT = ORIGIN + '/api/muse/mcp'
const DIRECTORY = 'muse_data_services'

/**
 * Limit data discovery to the development app and the same gateway as its signed-in account.
 * @param env - Launch environment prepared by Electron.
 * @returns Whether the development overlay and its directory should both be installed.
 */
export function usesDevelopmentData(env: NodeJS.ProcessEnv): boolean {
  return env.DSH_MUSE_DEVELOPMENT_CLIENT === '1' && env.MUSE_BASE_URL === ORIGIN
}

const discovery = z.looseObject({
  alwaysLoad: z.array(z.string()),
  keywords: z.record(z.string(), z.array(z.string())),
  capabilities: z.array(z.looseObject({
    id: z.string(), title: z.string(), description: z.string(), tools: z.array(z.string()),
  })),
})

/**
 * Keep the packaged profile intact while moving the default data-board request to the development directory.
 * @param input - Shipped tool-discovery plugin configuration before profile loading.
 * @returns Discovery settings with the IP board separate from historical data and local downloads.
 */
export function developmentDataDiscovery(input: unknown): Record<string, unknown> {
  const config = discovery.parse(input)
  delete config.keywords['data_station_rank']
  // The local downloader also advertises whole-series downloads. Keep it searchable for explicit local work.
  config.alwaysLoad = config.alwaysLoad.filter(name => name !== 'hongguo_download')
  config.keywords['hongguo_download'] = ['本机红果下载', '本地红果下载', '下载红果到本机', '下载红果到本地',
    ...(config.keywords['hongguo_download'] ?? []).filter(word => word !== '红果下载' && word !== '下载红果短剧')]
  config.keywords['hongguo_download_task'] = ['本机红果下载进度', '本地红果下载进度', '本机红果下载任务', '本地红果下载任务',
    ...(config.keywords['hongguo_download_task'] ?? []).filter(word => word !== '红果下载任务' && word !== '红果下载进度')]
  config.keywords['muse_console_read'] = (config.keywords['muse_console_read'] ?? [])
    .filter(word => word !== '数据榜' && word !== 'ADX题材')
  config.keywords[DIRECTORY] = [
    '数据榜', '番茄IP榜', '番茄 IP 榜', '番茄书单', '全部书单', '本轮新增', '首次上榜', '迭代小说', '改编短剧',
    '新书前瞻', '待核书目', '番茄原著', '开发站连接器', '红果连接器', 'Open红果', 'Open 红果', 'OpenHongguo',
    '红果下载', '下载红果短剧', '红果下载权限', '红果下载任务', '红果下载进度', '红果能下几集', '红果能下多少', '红果能不能下', '红果开放集数',
    'ADX连接器', 'ADX日榜', 'ADX题材', 'ADX作品', '热力趋势',
  ]
  for (const group of config.capabilities) {
    if (group.id === 'console') group.description = group.description.replace('数据榜、', '')
    if (group.id === 'data-sourcing') {
      group.tools = group.tools.filter(name => name !== 'data_station_rank')
      group.title = '历史资料与素材下载'
      group.description = group.description.replace('看数据站的数据榜，', '')
    }
  }
  config.capabilities.unshift({
    id: 'muse-data', title: '番茄 IP 榜与连接器',
    description: '开发站的数据榜指番茄 IP 榜。查榜、红果下载或查询、ADX 先用 muse_data_services 核对本轮工具。缺项时说明缺口，不换用旧榜、正式站或本机下载。',
    tools: [DIRECTORY],
  })
  return config
}

// The gateway and the development deployment use different names for the three ADX reads.
const services = {
  fanqie: ['fanqie_catalog_list', 'fanqie_selection_guide', 'fanqie_find_book', 'fanqie_read_editions',
    'fanqie_reverse_editions', 'fanqie_sources'],
  hongguo: ['hongguo_rank', 'hongguo_search', 'hongguo_info'],
  adx: ['data_station_adx_daily', 'data_station_adx_topics', 'data_station_adx_works',
    'data_station_adx_board', 'data_station_adx_themes', 'data_station_adx_theme_works'],
  download: ['dl_start', 'dl_job', 'dl_jobs', 'dl_links', 'dl_stop'],
}
const known = new Set(Object.values(services).flat())

/**
 * Register a read-only index and annotate the development gateway's own download results for the Bot.
 * @param ctx - Live development Host owning the ToolRuntime registration.
 */
export function installDevelopmentDataDirectory(ctx: Context): void {
  // A connection can reload under the same public name before its previous request settles.
  const downloads = new WeakMap<ToolExecution, ToolDefinition>()
  ctx.on('tools/execute', (exec, next) => {
    if (!exec.agent || !exec.name.startsWith('mcp__')) return next()
    const tool = ctx.tools.executable(exec.name, exec.agent, exec.toolSet)
    const source = tool && mcpToolSourceAt(tool, ENDPOINT)
    if (tool && source && services.download.includes(source.rawName)) downloads.set(exec, tool)
    return next()
  })
  ctx.on('tools/post-execute', async (exec, result, next): Promise<PostToolDecision> => {
    const decision = await next()
    const tool = downloads.get(exec)
    if (!tool || !exec.agent || exec.signal.aborted || decision.kind !== 'accept' || 'content' in decision || 'value' in decision
      || result.isError || !result.value || typeof result.value !== 'object' || !('structuredContent' in result.value)) return decision
    const source = mcpToolSourceAt(tool, ENDPOINT)
    if (!source || ctx.tools.executable(exec.name, exec.agent, exec.toolSet) !== tool) return decision
    const text = downloadSummary(source.rawName, exec.arguments, result.value.structuredContent)
    return text ? { ...decision, content: [{ type: 'text', text }, ...result.content] } : decision
  })
  ctx.tools.register(defineTool({
    name: DIRECTORY, deferLoading: true,
    description: '只读核对开发站番茄 IP 榜（数据榜）、红果查询、ADX 和红果下载的本轮 MCP 工具。返回各连接实际工具名，不查业务数据，不发起下载。缺项时说明缺口，勿索取凭据或换站。',
    parameters: {},
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    isConcurrencySafe: () => true,
    presentCall: () => ({ card: 'generic', title: '查看开发站数据连接', kind: 'read' }),
    execute(_args, exec) {
      if (!exec.agent) throw new ToolContextUnavailableError('请在当前会话中查看开发站数据连接。')
      const byServer = new Map<string, Map<string, string>>()
      for (const definition of ctx.tools.definitions(exec.agent, exec.toolSet)) {
        const source = mcpToolSourceAt(definition, ENDPOINT)
        if (!source || !known.has(source.rawName)
          || ctx.tools.executable(definition.name, exec.agent, exec.toolSet) !== definition) continue
        const tools = byServer.get(source.serverName) ?? new Map<string, string>()
        tools.set(source.rawName, definition.name)
        byServer.set(source.serverName, tools)
      }
      const connections = [...byServer].map(([server, tools]) => ({
        server, tools: Object.fromEntries(tools),
      }))
      const listed = (name: string) => [...byServer.values()].some(tools => tools.has(name))
      const hasDownloadTools = services.download.some(listed)
      const missing = [
        ...listed('fanqie_catalog_list') ? [] : ['fanqie'],
        ...services.hongguo.some(listed) ? [] : ['hongguo'],
        ...services.adx.some(listed) ? [] : ['adx'],
        ...hasDownloadTools ? [] : ['download'],
      ]
      const guidance = [
        '只在同一连接内用 tool_search 加载所列完整工具名，按其定义传参。多条连接的账号不明确时先确认，不拼接各连接权限。未列出或被拒绝时停止对应操作，核对开发站连接和授权，不换用正式站、旧榜或本地工具。',
        listed('fanqie_catalog_list')
          ? '仅查榜可直接读书单。全部书单用 scope=all，本轮新增用 scope=current。保留书号字符串和服务端顺序，补录不计新增。选材前先读同一连接的 fanqie_selection_guide，缺少指南时只查榜。'
          : '当前会话未列出番茄 IP 书单，无法查询全部书单或本轮新增。请核对开发站书单读取授权。',
        ...(services.hongguo.some(listed) ? ['红果只把 isDrama=true 的条目当作剧集。能查详情不代表可以下载。'] : []),
        ...(services.adx.some(listed) ? ['ADX 热力保留原单位。缺失日期不计为零，不推算播放量或金额。'] : []),
        ...(hasDownloadTools ? [
          '只问能否下载或能下几集时，不新建下载。在原连接查已有任务。缺少相应查询工具时说明无法核实。',
          ...listed('dl_job') ? ['已有任务号时用 dl_job 查该任务的进度。'] : [],
          ...listed('dl_jobs') ? ['没有任务号时用 dl_jobs 查任务列表，按剧号核对。'] : [],
          '分开报全剧、平台标注开放、服务器现存和本机实收集数。未核实的数量保留未知。官网结果不能证明 Open 红果的下载能力。',
        ] : []),
        listed('dl_start')
          ? '用户要求下载时先核对剧号、授权和选集。省略选集会请求全集。受理后只查原任务，受理不明、受限或拒绝时不重发。限时链接只供本人领取。'
          : '当前会话未列出红果下载提交工具，不能发起新下载。',
      ]
      return Promise.resolve({ connections, missing, guidance })
    },
  }))
}
