/** Product classification and Chinese recall against schemas registered by real tool plugins. */
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { entryListSchema } from '@deepseek-ai/cordis-plugin-include'
import { interpolate } from '@deepseek-ai/cordis-plugin-loader'
import { Config as AccountConfig } from '@deepseek-ai/dsh-muse-account'
import * as yaml from 'js-yaml'
import { beforeAll, expect, it } from 'vitest'
import { collectToolCatalog, type ToolCatalog } from '../../../scripts/gen-tool-catalog.ts'
import { Context } from '@deepseek-ai/cordis'
import Tools from '@deepseek-ai/dsh-tools'
import Prompt from '@deepseek-ai/dsh-system-prompt'
import { capabilityMemberships } from '../../../packages/core/tool-discovery/src/capabilities.ts'
import { ToolSearchIndex } from '../../../packages/core/tool-discovery/src/search.ts'
import * as Qimao from '../../../third_party/plugins/muse-qimao-data/src/index.js'
import * as HongguoSearch from '../../../third_party/plugins/muse-hongguo-search/src/index.js'
import { registerLvpaopaoCatalog } from './fixtures/lvpaopao-catalog.mjs'
import { registerProductionCheck } from '../src/production-check.ts'
import { config, patchPath } from './fixtures/discovery-config.ts'

let catalog: ToolCatalog
let catalogIndex: ToolSearchIndex

function packagesFromRows(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null || !('name' in entry)
      || ('disabled' in entry && entry.disabled === true)) return []
    return [
      ...typeof entry.name === 'string' ? [entry.name] : [],
      ...'config' in entry ? packagesFromRows(entry.config) : [],
    ]
  })
}

beforeAll(async () => {
  // The reference catalogs both deployments. The production-search suite independently checks the live plugin registration.
  catalog = (await collectToolCatalog()).map(pack => pack.pkg === '@deepseek-ai/dsh-tool-jubian'
    ? { ...pack, schemas: pack.schemas.filter(schema => schema.name === 'jubian_official') } : pack)
  const schemas = new Map(catalog.flatMap(entry => entry.schemas).map(schema => [schema.name, schema]))
  // The desktop Office plugin registers this local tool outside the generic package catalog.
  const ctx = new Context()
  try {
    await ctx.plugin(Prompt)
    await ctx.plugin(Tools)
    registerProductionCheck(ctx, { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' })
    for (const schema of ctx.tools.schemas()) schemas.set(schema.name, schema)
    expect(schemas.has('production_check')).toBe(true)
    expect(capabilityMemberships('production_check', config.capabilities ?? [])).toContain('editing-delivery')
  } finally {
    await ctx.fiber.dispose()
  }
  catalogIndex = new ToolSearchIndex([...schemas.values()].map(schema => ({ ...schema, keywords: config.keywords?.[schema.name] ?? [] })),
    { k1: config.k1 ?? 1.2, b: config.b ?? 0.75 })
})

it('does not register or expose the removed daemon memory integration', () => {
  const plugins = loadOverlayPatches('desktop-memory-composition', patchPath)
    .flatMap(patch => packagesFromRows(patch.insert))
  expect(plugins).not.toContain('@deepseek-ai/dsh-desktop-host/hindsight')
  expect(catalog.flatMap(entry => entry.schemas).map(schema => schema.name)).not.toContain('hindsight_memory')
  const require = createRequire(new URL('../package.json', import.meta.url))
  expect(() => require.resolve('@deepseek-ai/dsh-desktop-host/hindsight'))
    .toThrow(expect.objectContaining({ code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' }))
})

it.each([undefined, '0', '1', 'true'])('offers company skills with Desktop sign-in unless explicitly disabled (%s)', (flag) => {
  const account = loadOverlayPatches('desktop-company-methods', patchPath)
    .flatMap(patch => patch.insert ?? []).find(entry => entry.id === 'muse-account')
  const baseUrl = 'http://127.0.0.1:12345'
  const env = { MUSE_BASE_URL: baseUrl, MUSE_COMPANY_KNOWLEDGE_SKILLS: flag }
  const resolved: unknown = interpolate({ process: { env, execPath: process.execPath } }, account?.config)
  if (typeof resolved !== 'object' || resolved === null || !('baseUrl' in resolved) || typeof resolved.baseUrl !== 'string') {
    throw new TypeError('Desktop account settings require a base URL')
  }
  const settings = AccountConfig({ ...resolved, baseUrl: resolved.baseUrl })
  expect(settings.baseUrl).toBe(baseUrl)
  expect(settings.knowledgeTool).toBe(true)
  expect(settings.consoleTools).toBe(true)
  if (flag !== '0') expect(settings.knowledgeSkills).toMatchObject({
    desktopMcp: true, requestTimeoutMs: 5000, retryMs: 10_000,
    preferredMethods: ['muse-asset-design', 'muse-video-production', 'muse-episode-delivery', 'protagonist-asset-sheet'],
  })
  else expect(settings.knowledgeSkills).toBeUndefined()
  expect(config.alwaysLoad).not.toContain('muse_kb')
  expect(capabilityMemberships('muse_kb', config.capabilities ?? [])).toEqual(['knowledge'])
})

it('offers the task selector before a project starts and keeps session switching searchable in Chinese', () => {
  expect(config.alwaysLoad).toContain('select_skill_task')
  expect(config.keywords?.select_skill_task).toEqual(expect.arrayContaining([
    '接着上个会话续写', '继续其他会话的任务', '继续上次的项目', '新开一本', '切换项目', '切回项目',
  ]))
  for (const name of ['select_skill_task', 'end_task_skill']) {
    expect(capabilityMemberships(name, config.capabilities ?? [])).toEqual(['knowledge'])
  }
})

it('keeps account feedback submission and receipt queries resident in ordinary conversations', () => {
  const account = loadOverlayPatches('desktop-feedback-composition', patchPath)
    .flatMap(patch => patch.insert ?? []).find(entry => entry.id === 'muse-account')
  expect(account?.config).toHaveProperty('feedbackTools', true)
  const names = catalog.flatMap(entry => entry.schemas).map(schema => schema.name)
  for (const name of ['muse_feedback_submit', 'muse_feedback_status']) {
    expect(config.alwaysLoad).toContain(name)
    expect(names).toContain(name)
  }
})

it.each(['short-drama', 'short-drama-v2', 'standard', 'bot-coordinator'])('classifies every harvested nonresident tool declared by the %s composition', async (preset) => {
  const source = await readFile(new URL(`../presets/${preset}/agent.cordis.yml`, import.meta.url), 'utf8')
  const packages = new Set(packagesFromRows(yaml.load(source, { schema: entryListSchema })))
  const defaultsPath = fileURLToPath(new URL('../config/defaults.cordis.patch.yml', import.meta.url))
  for (const patch of [...loadOverlayPatches('desktop-discovery-defaults', defaultsPath),
    ...loadOverlayPatches('desktop-discovery-catalog', patchPath)]) {
    for (const name of packagesFromRows(patch.insert)) packages.add(name)
  }
  const schemas = catalog.filter(entry => packages.has(entry.pkg)).flatMap(entry => entry.schemas)
  expect(schemas.length).toBeGreaterThan(30)
  const resident = new Set([...config.alwaysLoad, 'tool_search', 'tool_context'])
  // Product packaging and credential tools require explicit opt-in. Only names are classified here.
  // The workspace history suite checks the read-only schemas behind the two asset names.
  const account = loadOverlayPatches('desktop-discovery-catalog', patchPath)
    .flatMap(patch => patch.insert ?? []).find(entry => entry.id === 'muse-account')
  const settings: unknown = account?.config
  const allowTokenInChat = typeof settings === 'object' && settings !== null && 'connectorTokenSave' in settings
    && settings.connectorTokenSave === 'own-session'
  const deferred = schemas.filter(schema => !resident.has(schema.name) && schema.name !== 'muse_production'
    && (schema.name !== 'muse_connector_token' || allowTokenInChat))
  expect(deferred.length).toBeGreaterThan(10)
  expect(deferred.filter(schema => capabilityMemberships(schema.name, config.capabilities ?? []).length === 0)
    .map(schema => schema.name)).toEqual([])
  for (const name of ['drama_draft_dir', 'drama_project', 'video_contact_sheet']) {
    expect(schemas.map(schema => schema.name)).toContain(name)
  }
})

it.each([
  ['请找一下剪映草稿目录', 'drama_draft_dir'],
  ['先读取项目圣经', 'drama_project'],
  ['核对人物关系', 'drama_project'],
  ['我要修改画幅', 'drama_project'],
  ['帮我抽帧看视频', 'video_inspect'],
  ['需要提取字幕', 'video_ocr'],
  ['把台词转写出来', 'audio_transcribe'],
  ['写镜头脚本', 'drama_shot'],
  ['搜索技能目录', 'skill_catalog'],
  ['查找技能目录', 'skill_catalog'],
  ['下载意见箱里的日志附件', 'muse_feedback_download'],
  ['找一下背景音乐', 'drama_bgm'],
  ['搜索技能', 'skill_catalog'],
])('finds %s from actual registered descriptions and configured aliases', (query, expected) => {
  expect(catalogIndex.search(query, config.maxResults ?? 8).map(result => result.name)).toContain(expected)
})

it.each([
  ['修改剧变分镜卡', 'jubian_official'],
  ['剧变出片', 'jubian_official'],
  ['剧变去字幕', 'jubian_official'],
  ['剧变超分', 'jubian_official'],
  ['剧变任务进度', 'jubian_official'],
  ['取回视频', 'jubian_official'],
  ['核验成片', 'production_check'],
  ['项目映射', 'drama_project'],
  ['核对剧变分镜', 'jubian_official'],
  ['根据剧本写镜头脚本', 'drama_shot'],
])('prioritizes the editing surface requested by %s', (query, expected) => {
  expect(catalogIndex.explicitNames(query)).toContain(expected)
  expect(catalogIndex.search(query, 1)[0]?.name).toBe(expected)
})

it.each([
  '剧变余额', '剧变项目', '剧变预算', '剧变出片', '剧变原单', '剧变任务', '剧变写卡', '实卡回读',
  '只提交不下载', '叫停生成', '原单对账', '取回原单视频',
])(
  'recalls the only Desktop Jubian tool for %s', (query) => {
    expect(catalogIndex.search(query, 1)[0]?.name).toBe('jubian_official')
  })

it('limits general knowledge guidance to actions present with just the directory', () => {
  const knowledge = config.capabilities?.find(row => row.id === 'knowledge')
  expect(knowledge?.description).toContain('当前可见的技能简介')
  expect(knowledge?.description).not.toMatch(/skill_catalog|muse_skill_evolution|管理技能版本/u)
})

it('directs project and budget searches to the official tool without advertising a legacy deployment', () => {
  const tools = catalog.flatMap(entry => entry.schemas).filter(schema => schema.name.startsWith('jubian_'))
  expect(tools.map(tool => tool.name)).toEqual(['jubian_official'])
  expect(config.keywords?.jubian_official).toEqual(expect.arrayContaining(['剧变预算', '项目总预算', '项目额度', '剩余额度']))
  expect(Object.keys(config.keywords ?? {}).filter(name => name.startsWith('jubian_'))).toEqual(['jubian_official'])
  expect(config.capabilities?.find(row => row.id === 'jubian')?.tools).toEqual(['jubian_official'])
  expect(config.alwaysLoad).not.toContain('jubian_official')
})

it('keeps native delivery, project and memory tools deferred while giving each a capability', () => {
  for (const name of ['drama_draft_dir', 'drama_project', 'jianying_draft', 'screenplay_export_docx',
    'load_workspace_dependencies', 'manuscript_revision', 'source_recover', 'skill_catalog']) {
    expect(config.alwaysLoad).not.toContain(name)
    expect(capabilityMemberships(name, config.capabilities ?? []).length).toBeGreaterThan(0)
    expect(config.keywords?.[name]?.length).toBeGreaterThan(0)
  }
  expect(config.alwaysLoad).toContain('ask_user_question')
  expect(config.alwaysLoad).toContain('present')
})

it('recalls the account data-station Douyin downloader without making it resident or keeping local task controls', () => {
  const account = loadOverlayPatches('desktop-douyin-composition', patchPath)
    .flatMap(patch => patch.insert ?? []).find(entry => entry.id === 'muse-account')
  expect(account?.config).toHaveProperty('douyinDownloadTool', true)
  const schemas = new Map(catalog.flatMap(entry => entry.schemas).map(schema => [schema.name, schema]))
  expect(schemas.get('douyin_download')?.description).toContain('通过数据站下载抖音视频')
  const index = new ToolSearchIndex([...schemas.values()].map(schema => ({ ...schema, keywords: config.keywords?.[schema.name] ?? [] })),
    { k1: config.k1 ?? 1.2, b: config.b ?? 0.75 })
  for (const query of ['抖音下载', '下载抖音视频', '抖音合集下载', '抖音下载进度']) {
    expect(index.search(query, config.maxResults ?? 8).map(result => result.name), query).toContain('douyin_download')
  }
  expect(config.alwaysLoad).not.toContain('douyin_download')
  expect(capabilityMemberships('douyin_download', config.capabilities ?? [])).toContain('data-sourcing')
  expect(capabilityMemberships('muse_media_data', config.capabilities ?? [])).toContain('data-sourcing')
  for (const retired of ['douyin_data', 'douyin_download_task']) expect(config.keywords).not.toHaveProperty(retired)
})

it('keeps other connectors in Settings without syncing the official Jubian credential to the account console', () => {
  const account = loadOverlayPatches('desktop-connector-token-composition', patchPath)
    .flatMap(patch => patch.insert ?? []).find(entry => entry.id === 'muse-account')
  expect(account?.config).toHaveProperty('connectors', true)
  expect(account?.config).not.toHaveProperty('jubianConsoleTokenRef')
  const settings = loadOverlayPatches('desktop-connector-token-composition', patchPath)
    .flatMap(patch => patch.insert ?? []).find(entry => entry.id === 'tool-jubian')
  expect(settings?.config).toHaveProperty('officialMcp', true)
  expect(config.capabilities?.find(row => row.id === 'jubian')?.description).toContain('官方 MCP Key')
  expect(account?.config).not.toHaveProperty('connectorTokenSave')
  expect(capabilityMemberships('drama_spend_query', config.capabilities ?? [])).toContain('data-sourcing')
})

it('keeps the Hongguo downloader resident and recalls its title lookup for complete Douyin short dramas', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(Prompt)
    await ctx.plugin(Tools)
    await ctx.plugin(HongguoSearch)
    const schemas = new Map([...catalog.flatMap(entry => entry.schemas), ...ctx.tools.schemas()].map(schema => [schema.name, schema]))
    expect(schemas.has('hongguo_search')).toBe(true)
    const index = new ToolSearchIndex([...schemas.values()].map(schema => ({ ...schema, keywords: config.keywords?.[schema.name] ?? [] })),
      { k1: config.k1 ?? 1.2, b: config.b ?? 0.75 })
    expect(config.alwaysLoad).toContain('hongguo_download')
    expect(capabilityMemberships('hongguo_download', config.capabilities ?? [])).toContain('data-sourcing')
    for (const query of ['按剧名找短剧', '抖音短剧剧名']) {
      expect(index.search(query, config.maxResults ?? 8).map(result => result.name), query).toContain('hongguo_search')
    }
    for (const name of ['hongguo_search', 'hongguo_download_info', 'hongguo_download_task']) {
      expect(config.alwaysLoad, name).not.toContain(name)
      expect(capabilityMemberships(name, config.capabilities ?? []), name).toContain('data-sourcing')
      expect(config.keywords?.[name]?.length, name).toBeGreaterThan(0)
    }
  } finally {
    await ctx.fiber.dispose()
  }
})

it('recalls the registered Lvpaopao background controls without contacting the native bridge', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(Prompt)
    await ctx.plugin(Tools)
    registerLvpaopaoCatalog(ctx)
    const registered = ctx.tools.schemas()
    expect(registered.map(schema => schema.name)).toEqual(['lvpaopao'])
    const schema = registered[0]
    expect(schema?.parameters).toHaveProperty(['properties', 'action', 'enum'], expect.arrayContaining(['download_series', 'series_status', 'series_resume', 'series_cancel']))
    expect(schema?.parameters).toHaveProperty(['properties', 'mode', 'enum'], ['wait', 'background'])
    const schemas = new Map([...catalog.flatMap(entry => entry.schemas), ...registered].map(entry => [entry.name, entry]))
    const index = new ToolSearchIndex([...schemas.values()].map(entry => ({ ...entry, keywords: config.keywords?.[entry.name] ?? [] })),
      { k1: config.k1 ?? 1.2, b: config.b ?? 0.75 })
    for (const query of ['绿泡泡后台下载', '绿泡泡恢复下载', '绿泡泡下载进度', '绿泡泡取消下载']) {
      expect(index.search(query, config.maxResults ?? 8).map(result => result.name), query).toContain('lvpaopao')
    }
    expect(config.alwaysLoad).not.toContain('lvpaopao')
    expect(capabilityMemberships('lvpaopao', config.capabilities ?? [])).toContain('data-sourcing')
  } finally {
    await ctx.fiber.dispose()
  }
})

it('routes native account searches to available capabilities without advertising archived boards', () => {
  const cases = [
    ['muse_console_read', 'console', '候选剧目'],
    ['muse_console_change', 'console', '改派剧本'],
    ['muse_kb', 'knowledge', '公司知识库'],
    ['muse_script_fetch', 'console', '剧本库取稿'],
    ['muse_script_hand_in', 'console', '交到剧本库'],
  ] as const
  for (const [name, capability, query] of cases) {
    expect(config.alwaysLoad).not.toContain(name)
    expect(capabilityMemberships(name, config.capabilities ?? [])).toEqual([capability])
    expect(catalogIndex.search(query, 1)[0]?.name, query).toBe(name)
  }
  const account = catalog.find(entry => entry.pkg === '@deepseek-ai/dsh-muse-account')
  expect(account?.schemas.map(schema => schema.name)).toEqual(expect.arrayContaining(cases.map(([name]) => name)))
  expect(account?.schemas.map(schema => schema.name).filter(name => name.endsWith('_card'))).toEqual([])
  for (const name of ['muse_asset_manifest', 'muse_asset_generate']) {
    expect(config.alwaysLoad).not.toContain(name)
    expect(config.keywords?.[name]?.length).toBeGreaterThan(0)
    expect(capabilityMemberships(name, config.capabilities ?? [])).toEqual(['assets'])
  }
  const advertised = JSON.stringify([config.keywords, config.capabilities])
  expect(advertised).not.toMatch(/任务表|分派任务|改任务|改额度|删连接器|资产库|视频工作台|卡片/u)
  for (const tool of ['muse_cut_export', 'muse_cut_version']) expect(config.alwaysLoad).toContain(tool)
})

it('removes Bot-only tools from product discovery while retaining native questions and task controls', () => {
  expect(config.excludeFromSearch).toEqual(['ask_user_question'])
  // The generative-card tool is archived: neither resident nor in a capability.
  expect(config.alwaysLoad).not.toContain('visualize')
  expect(capabilityMemberships('visualize', config.capabilities ?? [])).toEqual([])
  for (const name of ['show_view', 'muse_cut_card', 'muse_asset_card', 'muse_console_card', 'muse_connector_token', 'list_bots', 'message_bot', 'stop_bot', 'create_bot', 'update_bot', 'list_bot_models',
    'create_group', 'update_group', 'delete_group', 'post_to_group', 'ask_user', 'request_secret',
    'list_secrets', 'group_relay', 'read_own_chat', 'read_group_chat', 'remember', 'forget', 'recall', 'read_browser',
    'list_capabilities', 'save_capability', 'delete_capability', 'attach_capability', 'detach_capability']) {
    expect(config.alwaysLoad, name).not.toContain(name)
    expect(config.keywords?.[name], name).toBeUndefined()
    expect(capabilityMemberships(name, config.capabilities ?? []), name).toEqual([])
  }
  for (const name of ['ask_user_question', 'present', 'job_output', 'job_list', 'job_kill', 'subagent',
    'subagent_fork', 'send_message', 'interrupt_agent', 'list_agents', 'web_search', 'web_fetch']) {
    expect(config.alwaysLoad, name).toContain(name)
    expect(capabilityMemberships(name, config.capabilities ?? []), name).not.toEqual([])
  }
  for (const name of ['mcp__muse-account__muse_kb_search', 'mcp__muse-account__muse_kb_wiki_read']) {
    expect(capabilityMemberships(name, config.capabilities ?? [])).toEqual([])
  }
  for (const name of ['source_recover', 'read_mcp_resource', 'list_mcp_resources', 'list_mcp_resource_templates']) {
    expect(capabilityMemberships(name, config.capabilities ?? [])).toContain('knowledge')
  }
})

it('discovers public Qimao data tools by Chinese requests while keeping them deferred', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(Prompt)
    await ctx.plugin(Tools)
    await ctx.plugin(Qimao)
    const qimaoSchemas = ctx.tools.schemas()
    expect(qimaoSchemas.map(schema => schema.name).sort()).toEqual(['qimao_detail', 'qimao_rankings', 'qimao_search'])
    const schemas = new Map([...catalog.flatMap(entry => entry.schemas), ...qimaoSchemas].map(schema => [schema.name, schema]))
    const index = new ToolSearchIndex([...schemas.values()].map(schema => ({
      ...schema, keywords: config.keywords?.[schema.name] ?? [],
    })), { k1: config.k1 ?? 1.2, b: config.b ?? 0.75 })
    for (const [query, name] of [['七猫榜单', 'qimao_rankings'], ['七猫搜书', 'qimao_search'], ['七猫详情', 'qimao_detail']] as const) {
      expect(index.search(query, config.maxResults ?? 8).map(result => result.name), query).toContain(name)
      expect(config.alwaysLoad).not.toContain(name)
      expect(capabilityMemberships(name, config.capabilities ?? [])).toContain('data-sourcing')
    }
  } finally {
    await ctx.fiber.dispose()
  }
})
