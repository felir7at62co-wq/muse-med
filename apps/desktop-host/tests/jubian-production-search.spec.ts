/** Desktop discovery of official Jubian operations and read-only Muse history without a login or provider request. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import * as Account from '@deepseek-ai/dsh-muse-account'
import SessionStore from '@deepseek-ai/dsh-session'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import Prompt from '@deepseek-ai/dsh-system-prompt'
import * as Jubian from '@deepseek-ai/dsh-tool-jubian'
import Tools from '@deepseek-ai/dsh-tools'
import { collectToolCatalog, type ToolCatalog } from '../../../scripts/gen-tool-catalog.ts'
import { capabilityMemberships, capabilitySummaries } from '../../../packages/core/tool-discovery/src/capabilities.ts'
import { discoveryGuidance } from '../../../packages/core/tool-discovery/src/guidance.ts'
import { ToolSearchIndex, type ToolSearchDocument } from '../../../packages/core/tool-discovery/src/search.ts'
import { MemoryCredentials } from '../../../packages/credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../packages/settings/settings/tests/configuration-fixture.ts'
import { desktopProductPatches } from '../src/muse-composition.ts'
import { apply as mountCut } from '../src/muse-cut.ts'
import * as desktopDramaSettings from '../src/product-drama-settings.ts'
import { config, patchPath } from './fixtures/discovery-config.ts'

const rows = loadOverlayPatches('desktop-jubian-production', patchPath).flatMap(patch => patch.insert ?? [])
const account: unknown = desktopProductPatches().flatMap(patch => patch.insert ?? []).find(row => row.id === 'muse-account')?.config
const plugin = rows.find(row => row.id === 'tool-jubian')
const gatewayTools = ['muse_asset_manifest', 'muse_asset_generate', 'image_generate', 'video_generate',
  'video_project', 'video_settings', 'video_batch', 'video_upscale', 'subtitle_erase', 'generation_job']

let catalog: ToolCatalog
let search: ToolSearchIndex
let summary: string

/** The reference catalog lists both Jubian deployments. Collect the actual Desktop schemas in an empty home. */
async function desktopJubianSchemas() {
  const settings: unknown = plugin?.config
  if (typeof settings !== 'object' || settings === null) throw new Error('Missing Desktop Jubian configuration')
  const home = await mkdtemp(join(tmpdir(), 'desktop-jubian-search-'))
  const ctx = new Context()
  vi.stubEnv('DSH_HOME', home)
  try {
    await ctx.plugin(Prompt)
    await ctx.plugin(Tools)
    await ctx.plugin(MemoryCredentials, {})
    await ctx.plugin(LocalSubprocessRuntime)
    await ctx.plugin(Jubian, { ...settings })
    const jubian = ctx.tools.schemas()
    if (!account || typeof account !== 'object') throw new Error('Missing Desktop account configuration')
    const settingsHistory = Account.Config({ ...Object.fromEntries(Object.entries(account).filter(([key]) =>
      ['generationHistory', 'generationTools', 'videoGeneration', 'assetCard'].includes(key))), baseUrl: 'https://history.invalid' })
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    // Use the real flags from Desktop, leaving unrelated network and user services unmounted in this fixture.
    await Account.apply(ctx, Account.Config({ baseUrl: settingsHistory.baseUrl, accountHome: home, refreshOnDemand: true,
      generationHistory: settingsHistory.generationHistory, generationTools: settingsHistory.generationTools,
      videoGeneration: settingsHistory.videoGeneration, assetCard: settingsHistory.assetCard }))
    return { jubian, history: ctx.tools.schemas().filter(tool => gatewayTools.includes(tool.name)) }
  } finally {
    try { await ctx.fiber.dispose() } finally {
      vi.unstubAllEnvs()
      await rm(home, { recursive: true, force: true })
    }
  }
}

/** Desktop-specific registrations replace the generic package schema of the same name. */
function searchIndex(desktop: readonly ToolSearchDocument[] = []): ToolSearchIndex {
  const schemas = catalog.flatMap(pack => pack.schemas)
  const tools = new Map([...schemas, ...desktop].map(tool => [tool.name, tool]))
  const docs = [...tools.values()].filter(tool => !config.excludeFromSearch?.includes(tool.name))
    .map(tool => ({
      ...tool,
      keywords: [...config.keywords?.[tool.name] ?? [], ...config.capabilities?.filter(capability =>
        capabilityMemberships(tool.name, [capability]).length > 0).flatMap(capability => [capability.id, capability.title]) ?? []],
    }))
  return new ToolSearchIndex(docs, { k1: config.k1 ?? 1.2, b: config.b ?? 0.75 })
}

beforeAll(async () => {
  const { jubian, history } = await desktopJubianSchemas()
  catalog = (await collectToolCatalog()).map((pack) => {
    if (pack.pkg === plugin?.name) return { ...pack, schemas: jubian }
    if (pack.pkg !== '@deepseek-ai/dsh-muse-account') return pack
    return { ...pack, schemas: [...pack.schemas.filter(schema => !gatewayTools.includes(schema.name)), ...history] }
  })
  search = searchIndex()
  const official = jubian.find(tool => tool.name === 'jubian_official')
  if (!official) throw new Error('Missing official Desktop tool')
  summary = Array.from(official.description).slice(0, config.maxDescriptionChars ?? 320).join('')
})

it('keeps account generation off and registers only the official Jubian tool', () => {
  expect(account).toMatchObject({ generationTools: false, videoGeneration: false, generationHistory: 'workspace' })
  expect(account).not.toHaveProperty('jubianConsoleTokenRef')
  expect(rows.find(row => row.id === 'muse-account')?.config).toHaveProperty('generationHistory', 'account')
  expect(plugin?.name).toBe('@deepseek-ai/dsh-tool-jubian')
  expect(plugin?.disabled).not.toBe(true)
  expect(plugin?.config).toEqual({
    officialMcp: true, workspaceSecrets: false, videoRecoverySettings: true,
    promptRiskReview: {
      terms: ['国旗', '国徽', '党旗', '党徽', '军旗', '军徽', '政治标语', '领袖画像', '共产主义红色象征', '露骨色情', '血腥伤害', '极端主义标识'],
      contextChars: 24, maxMatches: 100,
    },
  })
  const official = config.capabilities?.find(capability => capability.id === 'jubian')
  expect(official?.tools).toEqual(['jubian_official'])
  expect(official?.description).toContain('写卡不授权生成')
  expect(official?.description).not.toMatch(/无法提交|不能建项|不需要连剧变|走 Muse 登录|video_upscale|subtitle_erase/u)
  const jubian = catalog.find(pack => pack.pkg === plugin?.name)?.schemas
  expect(jubian?.map(tool => tool.name)).toEqual(['jubian_official'])
  expect(capabilityMemberships('jubian_official', config.capabilities ?? [])).toEqual(['jubian'])
  expect(capabilityMemberships('jubian_storyboard', config.capabilities ?? [])).toEqual([])
  const history = catalog.find(pack => pack.pkg === '@deepseek-ai/dsh-muse-account')!.schemas
    .filter(tool => gatewayTools.includes(tool.name))
  expect(history.map(tool => tool.name).sort()).toEqual([...gatewayTools].sort())
  for (const tool of history) {
    expect(config.alwaysLoad).not.toContain(tool.name)
    if (tool.name === 'image_generate' || tool.name === 'video_generate') {
      expect(config.keywords?.[tool.name]).toBeUndefined()
      expect(search.search(tool.name, 1)[0]?.name).toBe(tool.name)
    } else expect(config.keywords?.[tool.name]?.length).toBeGreaterThan(0)
    expect(capabilityMemberships(tool.name, config.capabilities ?? []), tool.name)
      .toEqual([tool.name.startsWith('muse_asset_') ? 'assets' : 'generation'])
    expect(tool.description).toMatch(/history/iu)
    const schema = tool.parameters
    for (const field of ['prompt', 'items', 'pick']) expect(schema).not.toHaveProperty(['properties', field])
    if (tool.name === 'muse_asset_manifest') continue
    const actions = tool.name === 'generation_job' ? ['list', 'get', 'save'] : tool.name === 'video_project' ? ['get', 'list']
      : tool.name === 'muse_asset_generate' ? ['history'] : ['get']
    expect(schema).toHaveProperty(['properties', 'action', 'enum'], actions)
    if (tool.name !== 'muse_asset_generate') expect(schema).toHaveProperty(['properties', 'source', 'enum'], ['muse-history'])
  }
  expect(capabilitySummaries(config.capabilities ?? [], history.map(tool => tool.name))).toMatchObject([
    { id: 'generation', tool_count: 8 }, { id: 'assets', tool_count: 2 },
  ])
})

it.each([
  ['旧生图回执', 'generation_job'], ['旧视频回执', 'generation_job'], ['旧超分回执', 'video_upscale'],
  ['旧擦字幕回执', 'subtitle_erase'], ['历史选片', 'video_project'], ['历史视频设置', 'video_settings'],
  ['旧视频批次', 'video_batch'], ['旧任务取回', 'generation_job'], ['本地资产清单', 'muse_asset_manifest'],
  ['素材重做记录', 'muse_asset_generate'],
])('prefers the original history reader for %s', (query, name) => {
  expect(search.search(query, config.maxResults ?? 8)[0]?.name).toBe(name)
})

it('keeps production, old receipts and independent lookups visible within the prompt directory budget', () => {
  const groups = config.capabilities ?? []
  const names = catalog.flatMap(entry => entry.schemas).map(schema => schema.name)
  const summaries = capabilitySummaries(groups, names)
  const text = discoveryGuidance(summaries, config.maxDirectoryChars ?? 2000, config.maxDescriptionChars ?? 320)
  for (const subject of ['jubian_official', '写卡', '生成', '取回', '旧单只读', '公司知识', '数据榜', '项目']) {
    expect(text, subject).toContain(subject)
  }
})

it('exposes explicit preparation and submission alongside queries and recovery, without a retry method', () => {
  const tool = catalog.flatMap(pack => pack.schemas).find(schema => schema.name === 'jubian_official')
  const methods = ['get_balance', 'get_quota_user_available', 'list_quota_consumption', 'list_workflow_projects',
    'list_canvas_projects', 'get_script_detail', 'list_project_shares', 'list_episodes', 'list_assets', 'list_materials',
    'list_storyboards', 'list_storyboard_materials', 'list_charge_standards', 'list_video_standards',
    'query_task', 'query_task_sub_results', 'list_storyboard_generated_videos', 'describe', 'draft', 'capabilities',
    'inspect_video', 'discover_episode', 'inspect_episode', 'recover_video', 'prepare', 'submit']
  expect(tool?.parameters).toHaveProperty(['properties', 'method', 'enum'], expect.arrayContaining(methods))
  expect(tool?.parameters).toHaveProperty(['properties', 'method', 'enum'], expect.not.arrayContaining(['retry_task']))
})

it('ranks local setup and the official Jubian project tool ahead of editing and music', async () => {
  // The shared catalog omits the desktop cut tools and uses a different drama_project schema.
  const { ctx } = await configurationFixture({ hmr: false, rows: [
    { id: 'config-editor', name: 'cordis:editor' },
    { id: 'settings', name: 'cordis:settings' },
    { id: 'prompt', name: 'cordis:prompt' },
    { id: 'tools', name: 'cordis:tools' },
    { id: 'drama-settings', name: 'cordis:drama' },
  ], builtins: { prompt: Prompt, tools: Tools, drama: desktopDramaSettings } })
  mountCut(ctx, { cardEnabled: false })
  const desktop = ctx.tools.schemas()
  expect(desktop.map(tool => tool.name)).toEqual(expect.arrayContaining([
    'muse_cut_export', 'muse_cut_version', 'drama_project',
  ]))
  const index = searchIndex(desktop)
  for (const query of ['创建短剧项目 project create 项目文件夹 源文件', '新建短剧项目', '开一个短剧项目']) {
    const names = index.search(query, config.maxResults ?? 8).map(hit => hit.name)
    expect(names.slice(0, 2), query).toEqual(expect.arrayContaining([
      'drama_project', 'jubian_official',
    ]))
  }
  for (const [query, target] of [
    ['初始化本地项目', 'drama_project'],
    ['项目文件夹里还没有项目配置', 'drama_project'],
    ['剧变建项', 'jubian_official'],
    ['先完成稿件登记', 'jubian_official'],
    ['创建视频项目', 'jubian_official'],
    ['导出剪辑', 'drama_render'],
    ['配乐合成', 'drama_bgm'],
  ] as const) {
    expect(index.search(query, 1)[0]?.name, query).toBe(target)
  }
})

it.each([
  '生成角色图', '生成场景图', '生成道具图', '批量生图', '查询资产', '生成视频', '查看视频进度', '任务状态', '生成记录',
  '下载图片', '下载视频', '下载成片', '剧变报价', '项目剩余额度', '花了多少钱', '查询任务实扣', '擦字幕', '去字幕', '超分', '转高清',
  '剧变写卡', '写分镜卡', '保存分镜', '实卡回读', '只提交不下载', '叫停生成', '原单对账', '取回原单视频',
])('checks the official channel first for %s without implying the requested action is enabled', (request) => {
  expect(search.search(request, 1)[0]?.name, request).toBe('jubian_official')
})

it.each([
  ['把原稿拍成短剧', 'jubian_official'],
  ['这篇小说已经改完，接下来做成短剧', 'jubian_official'],
  ['按集出片', 'jubian_official'],
  ['剧本转视频', 'jubian_official'],
  ['批量出片', 'jubian_official'],
  ['剪辑成片', 'drama_render'],
])('finds the right production operation for %s', (request, target) => {
  expect(search.search(request, config.maxResults ?? 8).map(hit => hit.name)).toContain(target)
})

it('distinguishes preview, submission and recovery in the description visible to search', () => {
  for (const method of ['prepare', 'submit', 'discover_episode', 'inspect_episode', 'recover_video']) {
    expect(summary).toContain(method)
  }
  expect(summary).not.toMatch(/本入口不提交|不能建项|无法提交/u)
  const guidance = config.capabilities?.find(capability => capability.id === 'jubian')?.description
  expect(guidance).toMatch(/只提交.*停止.*叫停.*原单.*不重发/u)
})

it.each([['旧生图回执', 'image'], ['旧视频回执', 'video']])('keeps %s separate from a same-name subscription', (query, kind) => {
  const original = kind + '_generate', history = 'muse_' + kind + '_history'
  const reader = catalog.find(pack => pack.pkg === '@deepseek-ai/dsh-muse-account')!.schemas.find(tool => tool.name === original)!
  const index = searchIndex([{ ...reader, name: history },
    { name: original, description: 'Subscription', parameters: { properties: { prompt: { type: 'string' } } } }])
  expect([history, 'generation_job']).toContain(index.search(query, 1)[0]?.name)
  expect(index.search(original, 1)[0]?.name).toBe(original)
})
