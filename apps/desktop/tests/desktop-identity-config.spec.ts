import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { expect, it } from 'vitest'

const patchPath = fileURLToPath(new URL('../../desktop-host/config/desktop.cordis.patch.yml', import.meta.url))

it('uses one gateway for Dev services and does not fall back to production when it is missing', () => {
  const entries = loadOverlayPatches('muse-med', patchPath).flatMap(patch => patch.insert ?? [])
  const expression = (id: string, field: string): string => {
    const config = entries.find(row => row.id === id)?.config as Record<string, { __jsExpr: string }>
    return config[field]!.__jsExpr
  }
  const evaluate = (value: string, env: Record<string, string>): unknown => runInNewContext(value, { process: { env }, URL })
  const account = expression('muse-account', 'baseUrl')
  const feedback = expression('ui-muse-account', 'feedbackUrl')
  const dev = { DSH_MUSE_DEVELOPMENT_CLIENT: '1', MUSE_BASE_URL: 'https://dev.muse.aigc-pipeline.cn' }
  expect(evaluate(account, dev)).toBe(dev.MUSE_BASE_URL)
  expect(evaluate(feedback, dev)).toBe(dev.MUSE_BASE_URL + '/feedback')
  expect(evaluate(account, { DSH_MUSE_DEVELOPMENT_CLIENT: '1' })).toBeUndefined()
  expect(() => evaluate(feedback, { DSH_MUSE_DEVELOPMENT_CLIENT: '1' })).toThrow()
  expect(evaluate(account, {})).toBe('https://muse.aigc-pipeline.cn')
})

it('keeps installed Skill releases and Session bindings without a market UI or cloud publisher', () => {
  const entries = loadOverlayPatches('muse-med', patchPath).flatMap(patch => patch.insert ?? [])
  const active = entries.filter(row => row.disabled !== true).map(row => row.name)
  expect(active).toContain('@deepseek-ai/dsh-muse-market')
  expect(active).toContain('@deepseek-ai/dsh-muse-market/activation')
  expect(active).not.toContain('@deepseek-ai/dsh-client-ui-muse-market')
  expect(active).not.toContain('@deepseek-ai/dsh-muse-market/cloud')
})

it('keeps the harness identity line out of every product agent prompt', () => {
  // The model repeats its own system prompt to the team, so the product must not
  // tell it that it is powered by the upstream harness.
  const patch = loadOverlayPatches('muse-med', patchPath).find(row => row.id === 'system-prompt')
  expect(patch?.config).toMatchObject({ includeHarnessIdentity: false })
  // A patch replaces the whole config, so the base bundle's own persona prefix has
  // to be restated rather than silently dropped.
  expect(patch?.config).toHaveProperty('personaPrefix')
})

it('enables video generation and includes its tools in Desktop discovery', () => {
  const entries = loadOverlayPatches('muse-med', patchPath).flatMap(patch => patch.insert ?? [])
  expect(entries.find(row => row.id === 'muse-account')?.config).toMatchObject({ generationTools: true, videoGeneration: true })
  const discovery: unknown = entries.find(row => row.id === 'tool-discovery')?.config
  const tools: unknown = expect.arrayContaining(['video_project', 'video_settings', 'video_generate', 'video_batch'])
  const capability: unknown = expect.objectContaining({ id: 'generation', tools })
  const capabilities: unknown = expect.arrayContaining([capability])
  expect(discovery).toMatchObject({ capabilities })
  expect(discovery).toHaveProperty('keywords.video_generate', expect.arrayContaining(['Muse 出片']))
})

it('ships discoverable computer controls only on the qualified Windows target', () => {
  const patches = loadOverlayPatches('muse-med', patchPath)
  const entries = patches.flatMap(patch => patch.insert ?? [])
  const registry = entries.find(row => row.id === 'computer-use')
  const provider = entries.find(row => row.id === 'muse-computer-use')
  const unavailable = { __jsExpr: "process.platform !== 'win32' || process.arch !== 'x64'" }
  expect(registry?.name).toBe('@deepseek-ai/dsh-computer-use')
  expect(registry?.disabled).toEqual(unavailable)
  expect(provider?.name).toBe('@deepseek-ai/dsh-desktop-host/computer-use')
  expect(provider?.disabled).toEqual(unavailable)
  expect(provider?.config).toMatchObject({ args: ['mcp'] })
  const discovery: unknown = entries.find(row => row.id === 'tool-discovery')?.config
  const capability: unknown = expect.objectContaining({ id: 'computer-use', tools: ['mcp__muse-computer__*'] })
  const capabilities: unknown = expect.arrayContaining([capability])
  expect(discovery).toMatchObject({ capabilities })
  expect(discovery).toHaveProperty('keywords.mcp__muse-computer__list_windows',
    ['操作电脑', '操作软件', '查找窗口', '桌面操作', '点击按钮', '帮我操作', 'computer use'])
  expect(discovery).toHaveProperty('keywords.mcp__muse-computer__launch_app', ['打开软件', '启动应用', '打开程序', 'launch app'])
  expect(discovery).not.toHaveProperty('keywords.mcp__muse-computer__list_apps')
})
