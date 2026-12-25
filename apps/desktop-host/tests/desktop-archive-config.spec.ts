/** Profile and home overrides that predate the removal of bundled Desktop interfaces. */
import { join } from 'node:path'
import type { PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { composeEntries, loadOverlayPatches, type Profile } from '@deepseek-ai/dsh-app-boot'
import { expect, it } from 'vitest'
import { archiveDesktopUi, desktopProductPatches } from '../src/index.ts'

function compose(patches: PatchOptions[], home: PatchOptions[] = []) {
  const source: Profile = {
    name: 'desktop', dir: '/test', patchPath: '/test/cordis.patch.yml', patches, skippedBundles: [], layers: [],
  }
  const original = structuredClone({ source, home })
  const desktop = archiveDesktopUi(source, home, {})
  const warnings: string[] = []
  const entries = composeEntries([desktop.profile.patches, home, desktop.patches], (message) => { warnings.push(message) })
  expect({ source, home }).toEqual(original)
  return { entries, warnings }
}

it('does not add retired rows to a fresh profile', () => {
  expect(compose([])).toEqual({ entries: [], warnings: [] })
})

it('keeps old profile and home overrides addressable without loading the missing packages', () => {
  const { entries, warnings } = compose([
    { id: 'ui-session-video', disabled: false, config: { pixelsPerSecond: 36 } },
    { id: 'dsh-visualize-bridge', name: '@nagi-ovo/dsh-visualize/bridge', disabled: false },
  ], [
    { id: 'ui-session-video', disabled: false, group: true },
    { id: 'bot', disabled: false }, { id: 'deep-view', disabled: false },
    { id: 'dsh-visualize', disabled: false }, { id: 'muse-market-cloud', disabled: false }, { id: 'ui-muse-market', disabled: false },
  ])
  expect(warnings).toEqual([])
  expect(entries).toHaveLength(7)
  expect(entries.every(row => row.disabled === true && row.group === false)).toBe(true)
  expect(entries.find(row => row.id === 'ui-session-video')).toMatchObject({
    name: '@deepseek-ai/dsh-client-ui-session-video', config: { pixelsPerSecond: 36 },
  })
})

it('leaves a reused ID with its nested native plugin and reports genuinely unknown targets', () => {
  const { entries, warnings } = compose([{ insert: [
    { id: 'my-group', name: 'cordis:group', group: true, config: [{ id: 'bot', name: 'native-plugin' }] },
  ] }], [
    { id: 'bot', disabled: false }, { id: 'unknown', disabled: false },
    { id: 'deep-view', name: 'unrelated', disabled: false },
  ])
  expect(entries).toHaveLength(1)
  expect(entries[0]?.config).toEqual([{ id: 'bot', name: 'native-plugin', disabled: false }])
  expect(warnings).toEqual([expect.stringContaining('unknown'), expect.stringContaining('deep-view')])
})

it('does not apply the shared cloud card overrides to a desktop plugin with a reused ID', () => {
  const patches = desktopProductPatches()
  expect(patches.some(patch => patch.id === 'mcp-manager' && patch.disabled)).toBe(true)
  expect(patches.map(patch => patch.id)).not.toContain('dsh-visualize')
  expect(patches.map(patch => patch.id)).not.toContain('dsh-visualize-bridge')
})

it('removes the shared video default only from the Desktop copy of the product bundle', () => {
  const patches = loadOverlayPatches('test', join(import.meta.dirname, '../config/defaults.cordis.patch.yml'))
  const source: Profile = {
    name: 'desktop', dir: '/test', patchPath: '/test/cordis.patch.yml', patches: [], skippedBundles: [],
    layers: [{ packageName: '@deepseek-ai/dsh-desktop-host', packageDir: '/test/host', patchPaths: [], patches }],
  }
  const desktop = archiveDesktopUi(source, [], {})
  const shipped = composeEntries([patches])
  const selected = composeEntries(desktop.profile.layers.map(layer => layer.patches))
  expect(shipped.find(row => row.id === 'ui-session-video')).toMatchObject({ disabled: true })
  expect(selected).toEqual(shipped.filter(row => row.id !== 'ui-session-video'))
})
