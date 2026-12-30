/** Desktop-only archive policy over the same layered Cordis patches used at startup. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import type { PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { composeEntries, loadOverlayPatches, type Profile } from '@deepseek-ai/dsh-app-boot'
import { ClientModuleRegistry } from '@deepseek-ai/dsh-client-modules'
import { load } from 'js-yaml'
import { expect, it, onTestFinished, vi } from 'vitest'
import { archiveDesktopUi } from '../src/index.ts'
import * as RetiredBot from '../src/retired-bot.ts'

function fixture(patches: PatchOptions[], bundles: PatchOptions[] = []): Profile {
  return {
    name: 'desktop', dir: '/test', patchPath: '/test/cordis.patch.yml', patches, skippedBundles: [],
    layers: [{ packageName: 'fixture', packageDir: '/test/fixture', patchPaths: [], patches: bundles }],
  }
}

function check(source: Profile, home: PatchOptions[] = [], product: PatchOptions[] = []) {
  const before = structuredClone({ source, home })
  const modules = { 'native-plugin': 'file:///test/native.js' }
  const { profile, patches, moduleOverrides } = archiveDesktopUi(source, home, modules)
  expect({ source, home }).toEqual(before)
  expect(modules).toEqual({ 'native-plugin': 'file:///test/native.js' })
  expect(moduleOverrides['native-plugin']).toBe(modules['native-plugin'])
  const rows = composeEntries([...profile.layers.map(layer => layer.patches), profile.patches, home, product, patches])
  return { rows, patches, moduleOverrides }
}

it('restores the Bot and viewer alongside native conversations, video data and account services', () => {
  const read = (path: string) => loadOverlayPatches('desktop-test', join(import.meta.dirname, '../../..', path))
  const bundled = [
    'packages/bundle/base/cordis.patch.yml', 'packages/bundle/web-app/cordis.patch.yml',
    'apps/desktop-host/config/defaults.cordis.patch.yml', 'third_party/plugins/dsh-visualize/cordis.patch.yml',
  ].flatMap(read)
  const previous = ['ui-session-video', 'dsh-visualize', 'dsh-visualize-bridge']
  const source = fixture(previous.map(id => ({ id, disabled: false })), bundled)
  for (const packageName of ['deep-view', 'ds-bot']) {
    const dir = `third_party/plugins/${packageName}`
    source.layers.push({ packageName, packageDir: dir, patchPaths: [], patches: read(`${dir}/cordis.patch.yml`) })
  }
  const { rows, moduleOverrides } = check(source, [], read('apps/desktop-host/config/desktop.cordis.patch.yml'))
  expect(moduleOverrides).not.toHaveProperty('ds-bot')
  expect(moduleOverrides).not.toHaveProperty('deep-view')
  expect(rows.find(row => row.id === 'bot')).toMatchObject({
    name: 'ds-bot', config: { agentPreset: 'short-drama-v2', mainName: 'Muse', updateCheck: false },
  })
  expect(rows.find(row => row.id === 'ui-settings-general')?.disabled).toBe(true)
  for (const id of previous) expect(rows.find(row => row.id === id), id).toMatchObject({ disabled: true })
  for (const id of ['bot', 'deep-view', 'ui-conversation', 'ui-workspace', 'session-video', 'tool-jubian', 'muse-account', 'ui-muse-account', 'ui-muse-data']) {
    expect(rows.some(row => row.id === id && row.disabled !== true), id).toBe(true)
  }
  const jubian: unknown = rows.find(row => row.id === 'tool-jubian')?.config
  expect(jubian).toEqual({
    officialMcp: true, workspaceSecrets: false, videoRecoverySettings: true,
    promptRiskReview: {
      terms: ['国旗', '国徽', '党旗', '党徽', '军旗', '军徽', '政治标语', '领袖画像', '共产主义红色象征', '露骨色情', '血腥伤害', '极端主义标识'],
      contextChars: 24, maxMatches: 100,
    },
  })
  const account: unknown = rows.find(row => row.id === 'muse-account')?.config
  expect(account).toMatchObject({ generationTools: false, videoGeneration: false, generationHistory: 'account', connectors: true })
  expect(account).not.toHaveProperty('jubianConsoleTokenRef')
})

function withBot(patches: PatchOptions[]): Profile {
  const source = fixture(patches, [{ insert: [{ id: 'ui-settings-general', name: '@deepseek-ai/dsh-client-ui-settings-general' }] }])
  source.layers.push({ packageName: 'ds-bot', packageDir: '/test/bot', patchPaths: [],
    patches: [{ insert: [{ id: 'bot', name: 'ds-bot' }] }, { id: 'ui-settings-general', disabled: true }] })
  return source
}

it.each([
  [true, undefined, true],
  [false, true, true],
  [true, false, false],
  [undefined, undefined, false],
] as const)('gives settings to exactly one shell for profile %s and home %s', (local, global, disabled) => {
  const toggle = (value: boolean | undefined): PatchOptions[] => value === undefined ? [] : [{ id: 'bot', disabled: value }]
  const { rows } = check(withBot(toggle(local)), toggle(global), [{ id: 'ui-settings-general', disabled: false }])
  expect(rows.find(row => row.id === 'bot')?.disabled === true).toBe(disabled)
  expect(rows.find(row => row.id === 'ui-settings-general')?.disabled).toBe(!disabled)
})

it('retains a conditional opt-out and prevents a second Bot from an old alias', () => {
  const dir = mkdtempSync(join(tmpdir(), 'muse-bot-overrides-'))
  onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
  const local = join(dir, 'profile.yml')
  const home = join(dir, 'home.yml')
  writeFileSync(local, '- insert:\n    - name: ds-bot\n    - name: ds-bot\n      id: legacy\n')
  writeFileSync(home, '- id: bot\n  disabled: !!js process.platform === "win32"\n- id: legacy\n  disabled: false\n')
  const source = withBot(loadOverlayPatches('desktop-test', local))
  const { rows } = check(source, loadOverlayPatches('desktop-test', home))
  expect(rows.filter(row => row.name === 'ds-bot' && row.disabled !== true).map(row => row.id)).toEqual(['bot'])
  expect(rows.find(row => row.id === 'ui-settings-general')?.disabled).toEqual({ __jsExpr: '!(process.platform === "win32")' })
})

it('retains native settings if Bot was skipped even with an old home override', () => {
  const source = withBot([])
  source.layers.pop()
  source.skippedBundles.push({ packageName: 'ds-bot', reason: 'Unavailable fixture' })
  const { rows, moduleOverrides } = check(source, [{ id: 'bot', disabled: false }], [{ id: 'ui-settings-general', disabled: false }])
  expect(rows.find(row => row.id === 'bot')?.disabled).toBe(true)
  expect(rows.find(row => row.id === 'ui-settings-general')?.disabled).toBe(false)
  expect(moduleOverrides['ds-bot']).toMatch(/\/retired-bot\.js$/u)
})

it('blocks old Skill market aliases without disabling local Skill releases or unrelated plugins', () => {
  const ui = '@deepseek-ai/dsh-client-ui-muse-market'
  const cloud = '@deepseek-ai/dsh-muse-market/cloud'
  const source = fixture([{ insert: [
    { id: 'old-market', name: ui },
    { id: 'other', name: ui + '-extra' },
  ] }])
  const { rows, moduleOverrides } = check(source, [
    { id: 'old-market', disabled: false },
    { insert: [{ id: 'old-publisher', name: cloud, config: { baseUrl: 'https://example.invalid' } }] },
  ])
  expect(rows.find(row => row.id === 'old-market')).toMatchObject({ disabled: true })
  expect(rows.find(row => row.id === 'old-publisher')).toMatchObject({ disabled: true, config: { baseUrl: 'https://example.invalid' } })
  expect(rows.find(row => row.id === 'other')).not.toHaveProperty('disabled')
  for (const name of [ui, cloud]) expect(moduleOverrides[name]).toMatch(/\/retired-bot\.js$/u)
  for (const name of ['@deepseek-ai/dsh-muse-market', '@deepseek-ai/dsh-muse-market/activation', ui + '-extra']) {
    expect(moduleOverrides).not.toHaveProperty(name)
  }
})

it('disables anonymous plugins and exact module names under aliased and nested rows without changing stored data', () => {
  const source = fixture(load(`
- insert:
    - name: ds-bot
      config: { mainName: "Old", historicalSession: "keep" }
    - id: team
      name: cordis:group
      group: true
      config:
        - id: custom-view
          name: deep-view
        - id: preserved
          name: native-plugin
          config: [{ name: ds-bot, disabled: false }]
        - id: nested
          name: cordis:group
          group: true
          config:
            - name: '@deepseek-ai/dsh-client-ui-session-video'
            - id: custom-card
              name: '@nagi-ovo/dsh-visualize'
        - id: bot
          name: ds-bot-tools
- id: custom-view
  disabled: false
- id: custom-card
  disabled: false
`) as PatchOptions[])
  const { rows, patches } = check(source, [{ id: 'custom-card', disabled: false }])
  expect(rows[0]).toEqual({ name: 'ds-bot', disabled: true, config: { mainName: 'Old', historicalSession: 'keep' } })
  expect(rows[1]?.config).toMatchObject([
    { name: 'deep-view', disabled: true },
    { name: 'native-plugin', config: [{ name: 'ds-bot', disabled: false }] },
    { name: 'cordis:group', config: [
      { name: '@deepseek-ai/dsh-client-ui-session-video', disabled: true },
      { name: '@nagi-ovo/dsh-visualize', disabled: true },
    ] },
    { name: 'ds-bot-tools' },
  ])
  expect(rows[1]).not.toHaveProperty('config.3.disabled')
  expect(patches).toHaveLength(2)
  expect(JSON.stringify(patches)).not.toContain('historicalSession')
})

it('handles a replacement group and later inserts without disabling the rest of the group', () => {
  const source = fixture([
    { id: 'group', config: [{ name: 'deep-view' }, { id: 'native', name: '@deepseek-ai/dsh-session-video' }] },
    { id: 'group', insert: [{ id: 'redirected', name: 'ds-bot' }] },
    { id: 'redirected', disabled: false, group: true },
  ], [{ insert: [{ id: 'group', group: true, name: 'cordis:group', config: [] }] }])
  const { rows } = check(source)
  expect(rows[0]?.config).toEqual([
    { name: 'deep-view', disabled: true },
    { id: 'native', name: '@deepseek-ai/dsh-session-video' },
    { id: 'redirected', name: 'ds-bot', disabled: true, group: false },
  ])
})

it('covers home aliases and redirects only archived imports when home rows have no id or load later', () => {
  const home = load(`
- insert:
    - id: old-bridge
      name: '@nagi-ovo/dsh-visualize/bridge'
    - name: ds-bot
    - id: other
      name: '@nagi-ovo/dsh-visualize-extra'
`) as PatchOptions[]
  const { rows, moduleOverrides } = check(fixture([]), home)
  expect(rows[0]).toMatchObject({ id: 'old-bridge', disabled: true })
  expect(rows[2]).not.toHaveProperty('disabled')
  expect(moduleOverrides[rows[1]!.name]).toMatch(/\/retired-bot\.js$/u)
  expect(moduleOverrides).not.toHaveProperty('@nagi-ovo/dsh-visualize-extra')
  expect(moduleOverrides).not.toHaveProperty('@deepseek-ai/dsh-session-video')
  expect(moduleOverrides).not.toHaveProperty('@deepseek-ai/dsh-muse-account')
})

it.each(['ds-bot', '@deepseek-ai/dsh-client-ui-muse-market'])('unmounts anonymous %s without editing home or peers', async (retired) => {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-ui-profile-'))
  const ctx = new Context()
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  ctx.baseUrl = pathToFileURL(dir).href + '/'
  for (const name of [retired, 'native-plugin']) {
    const folder = join(dir, 'node_modules', name)
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'package.json'), JSON.stringify({
      name, type: 'module', exports: { '.': './index.js', './client': './client.js', './package.json': './package.json' },
      dsh: { client: { platform: 'web' } },
    }))
    writeFileSync(join(folder, 'index.js'), 'export function apply() {}')
    writeFileSync(join(folder, 'client.js'), 'export function apply() {}')
  }
  const file = join(dir, 'home-patches.yml')
  writeFileSync(file, JSON.stringify([{ insert: [{ name: retired }, { name: 'native-plugin' }] }]))
  const home = loadOverlayPatches('desktop-archive', file)
  expect(home[0]?.insert?.[0]).not.toHaveProperty('id')
  const { disableArchivedClients } = archiveDesktopUi(fixture([]), home, {})
  await ctx.plugin(Loader).await()
  // The Host guard refuses the old module. The Client discovers packages separately by entry name.
  vi.spyOn(ctx.loader, 'import').mockImplementation(async (name: string) => name === retired ? RetiredBot : { apply() {} })
  const committed = vi.spyOn(ctx.loader, 'commit')
  const options = composeEntries([home])
  await ctx.loader.root.update(options)
  await ctx.loader.await()
  const archived = [...ctx.loader.entries()].find(entry => entry.options.name === retired)!
  await expect(archived.fiber?.await()).rejects.toThrow('archived Bot packages')
  await ctx.plugin(ClientModuleRegistry).await()
  const visible = () => ctx.clientModules.graph().entries.map(entry => entry.id).sort()
  expect(visible()).toEqual([retired, 'native-plugin'].sort())
  await disableArchivedClients(ctx.loader)
  expect(visible()).toEqual(['native-plugin'])
  expect(archived.disabled).toBe(true)
  await disableArchivedClients(ctx.loader)
  expect(visible()).toEqual(['native-plugin'])
  expect(options[0]).not.toHaveProperty('disabled')
  expect(committed).not.toHaveBeenCalled()
})
