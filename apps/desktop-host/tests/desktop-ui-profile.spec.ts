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

it('keeps the native shell, conversation, video data and account while retiring shipped UI plugins', () => {
  const read = (path: string) => loadOverlayPatches('desktop-test', join(import.meta.dirname, '../../..', path))
  const bundled = [
    'packages/bundle/base/cordis.patch.yml', 'packages/bundle/web-app/cordis.patch.yml',
    'apps/desktop-host/config/defaults.cordis.patch.yml', 'third_party/plugins/ds-bot/cordis.patch.yml',
    'third_party/plugins/deep-view/cordis.patch.yml', 'third_party/plugins/dsh-visualize/cordis.patch.yml',
  ].flatMap(read)
  const previous = ['bot', 'ui-session-video', 'deep-view', 'dsh-visualize', 'dsh-visualize-bridge']
  const source = fixture(previous.map(id => ({ id, disabled: false })), bundled)
  const { rows } = check(source, [], read('apps/desktop-host/config/desktop.cordis.patch.yml'))
  for (const id of previous) expect(rows.find(row => row.id === id), id).toMatchObject({ disabled: true })
  for (const id of ['ui-settings-general', 'ui-conversation', 'ui-workspace', 'session-video', 'muse-account', 'ui-muse-account', 'ui-muse-data']) {
    expect(rows.some(row => row.id === id && row.disabled !== true), id).toBe(true)
  }
  expect(rows.find(row => row.id === 'muse-account')?.config).toMatchObject({ videoGeneration: true, generationTools: true })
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

it('removes an anonymous home Client from the live registry without rewriting its source or the native Client', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-ui-profile-'))
  const ctx = new Context()
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  ctx.baseUrl = pathToFileURL(dir).href + '/'
  for (const name of ['ds-bot', 'native-plugin']) {
    const folder = join(dir, 'node_modules', name)
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'package.json'), JSON.stringify({
      name, type: 'module', exports: { '.': './index.js', './client': './client.js', './package.json': './package.json' },
      dsh: { client: { platform: 'web' } },
    }))
    writeFileSync(join(folder, 'index.js'), 'export function apply() {}')
    writeFileSync(join(folder, 'client.js'), 'export function apply() {}')
  }
  const home = load('- insert: [{ name: ds-bot }, { name: native-plugin }]') as PatchOptions[]
  const { disableArchivedClients } = archiveDesktopUi(fixture([]), home, {})
  await ctx.plugin(Loader).await()
  // The Host guard refuses the old module. The Client discovers packages separately by entry name.
  vi.spyOn(ctx.loader, 'import').mockImplementation(async (name: string) => name === 'ds-bot' ? RetiredBot : { apply() {} })
  const committed = vi.spyOn(ctx.loader, 'commit')
  const options = composeEntries([home])
  await ctx.loader.root.update(options)
  await ctx.loader.await()
  const archived = [...ctx.loader.entries()].find(entry => entry.options.name === 'ds-bot')!
  await expect(archived.fiber?.await()).rejects.toThrow('archived Bot packages')
  await ctx.plugin(ClientModuleRegistry).await()
  const visible = () => ctx.clientModules.graph().entries.map(entry => entry.id).sort()
  expect(visible()).toEqual(['ds-bot', 'native-plugin'])
  await disableArchivedClients(ctx.loader)
  expect(visible()).toEqual(['native-plugin'])
  expect(archived.disabled).toBe(true)
  await disableArchivedClients(ctx.loader)
  expect(visible()).toEqual(['native-plugin'])
  expect(options[0]).not.toHaveProperty('disabled')
  expect(committed).not.toHaveBeenCalled()
})
