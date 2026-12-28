/** Shared Muse product composition. Only the Electron entry manages desktop migrations and IPC. */
import { join } from 'node:path'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { isJsExpr, type Loader } from '@deepseek-ai/cordis-plugin-loader'
import { composeEntries, loadOverlayPatches, type Profile } from '@deepseek-ai/dsh-app-boot'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { z } from 'zod'
import { defaultPresetLayer } from './default-preset.ts'
import { bundledSkillDirectory, productSkillDirectory, desktopSkillDirectories } from './bundled-skills.ts'
import { productModuleOverrides } from './product-modules.ts'
import { feishuGateLayer } from './feishu-gate.ts'
import { workspaceStorageLayer } from './workspace-storage-composition.ts'
import { generationLoopLayer } from './generation-loop-composition.ts'
import { developmentDataDiscovery, usesDevelopmentData } from './development-data.ts'

const DESKTOP_PATCH = fileURLToPath(new URL('../config/desktop.cordis.patch.yml', import.meta.url))

interface DesktopComposition {
  readonly profile: Profile
  readonly patches: PatchOptions[]
  /** Exact plugin specifiers mapped to the file: URLs of their packaged modules. */
  readonly moduleOverrides: Readonly<Record<string, string>>
  /** The Client module registry also checks the entry's enabled state after Host startup. */
  readonly disableArchivedClients: (loader: Loader | undefined) => Promise<void>
}

// Only former product IDs can receive a compatibility row for an old override.
// The same ID may now belong to an unrelated plugin installed by the user.
const OPTIONAL_DESKTOP_UI = {
  bot: 'ds-bot',
  'deep-view': 'deep-view',
} as const
const ARCHIVED_DESKTOP_UI = {
  'ui-session-video': '@deepseek-ai/dsh-client-ui-session-video',
  'dsh-visualize': '@nagi-ovo/dsh-visualize',
  'dsh-visualize-bridge': '@nagi-ovo/dsh-visualize/bridge',
  'ui-muse-market': '@deepseek-ai/dsh-client-ui-muse-market',
  'muse-market-cloud': '@deepseek-ai/dsh-muse-market/cloud',
} as const

/**
 * Admit the bundled Bot and viewer only when their layers loaded, and keep retired UIs inactive.
 * A missing bundle or a user-disabled Bot leaves the native settings shell in charge.
 * @param source - Loaded bundle and profile layers, retained unchanged for other hosts.
 * @param home - Shared home patches which the launcher reads after the profile.
 * @param modules - Existing application module redirects.
 * @returns A private profile copy, final disable patches and exact module redirects for later imports.
 */
export function archiveDesktopUi(source: Profile, home: PatchOptions[], modules: Readonly<Record<string, string>>): DesktopComposition {
  const profile = structuredClone(source)
  // This bundle is shared with independent hosts that still have the optional
  // video viewer. Drop only its shipped row, never a user's own insertion.
  for (const layer of profile.layers) {
    if (layer.packageName !== '@deepseek-ai/dsh-desktop-host') continue
    for (const patch of layer.patches) {
      if (patch.insert) patch.insert = patch.insert.filter(row => row.id !== 'ui-session-video'
        || row.name !== ARCHIVED_DESKTOP_UI['ui-session-video'])
    }
  }
  const layers = [...profile.layers.map(layer => layer.patches), profile.patches]
  const enabledIds = new Map<string, string>()
  const absent = new Map<string, string>(Object.entries(ARCHIVED_DESKTOP_UI))
  for (const [id, name] of Object.entries(OPTIONAL_DESKTOP_UI)) {
    const shipped = profile.layers.some(layer => layer.packageName === name
      && layer.patches.some(patch => patch.insert?.some(row => row.id === id && row.name === name)))
    if (shipped) enabledIds.set(name, id)
    else absent.set(id, name)
  }
  const retired = new Set(absent.values())
  const inactive = (name: string, id?: string): boolean =>
    retired.has(name) || (enabledIds.has(name) && enabledIds.get(name) !== id)
  const groups = new Set<string>()
  const patches: PatchOptions[] = []
  type UiRow = { name: string; id?: string; group?: boolean | null; config?: unknown; disabled?: boolean | null }
  const visit = (rows: readonly unknown[], effective: boolean): void => {
    for (const value of rows) {
      if (!value || typeof value !== 'object' || !('name' in value) || typeof value.name !== 'string') continue
      const row = value as UiRow
      if (effective && row.id) absent.delete(row.id)
      if (inactive(row.name, row.id)) {
        // The Loader always starts a row marked as a group, even when disabled.
        if (effective && row.id) patches.push({ id: row.id, name: row.name, disabled: true, group: false })
        if (!effective) {
          row.disabled = true
          if (row.group) row.group = false
        }
        continue
      }
      if (row.group === true || row.name === 'cordis:group' || row.name === '@deepseek-ai/cordis-plugin-group') {
        if (row.id) groups.add(row.id)
        if (Array.isArray(row.config)) visit(row.config, effective)
      }
    }
  }
  // A patch can replace an entire group or turn a named child back on. Only
  // the composed group membership identifies which config arrays hold plugins.
  const entries = composeEntries([...layers, home])
  visit(entries, true)
  // Resolve ownership after both user layers. Keep conditional switches in the Loader's context.
  const bot = entries.find(row => row.id === 'bot' && row.name === OPTIONAL_DESKTOP_UI.bot)
  const settings = entries.find(row => row.id === 'ui-settings-general' && row.name === '@deepseek-ai/dsh-client-ui-settings-general')
  if (enabledIds.has(OPTIONAL_DESKTOP_UI.bot) && bot && settings) {
    const owner: PatchOptions = { id: 'ui-settings-general', name: settings.name, disabled: !bot.disabled }
    if (isJsExpr(bot.disabled)) Object.assign(owner, { disabled: { __jsExpr: `!(${bot.disabled.__jsExpr})` } })
    patches.push(owner)
  }
  for (const layer of layers) {
    for (const patch of layer) {
      // Anonymous entries have no address until the Loader assigns their IDs.
      if (patch.insert) visit(patch.insert, false)
      else if (patch.id && groups.has(patch.id) && Array.isArray(patch.config)) visit(patch.config, false)
    }
  }
  // Old overlays can still target rows whose packages no longer ship. Provide
  // only the missing targets in memory and keep the final disable last, after
  // home overrides. A fresh profile gets no placeholders.
  const missing = []
  for (const patch of [...profile.patches, ...home]) {
    if (!patch.id || patch.insert) continue
    const name = absent.get(patch.id)
    if (!name || (patch.name && patch.name !== name)) continue
    absent.delete(patch.id)
    missing.push({ id: patch.id, name, disabled: true, group: false })
  }
  if (missing.length) {
    profile.patches.unshift({ insert: missing })
    patches.push(...missing)
  }
  // The root Include also resolves late and anonymous home entries through
  // this map. They must never import an archived module during recomposition.
  const moduleOverrides = { ...modules }
  for (const name of retired) moduleOverrides[name] = new URL('./retired-bot.js', import.meta.url).href
  const disableArchivedClients = async (loader: Loader | undefined): Promise<void> => {
    // The Host may already have stopped while startup was settling.
    if (loader === undefined) return
    for (const entry of loader.entries()) {
      if (!inactive(entry.options.name, entry.options.id) || entry.disabled) continue
      // A redirected import can still advertise the original package's Client.
      // Detach the live options from their source before disabling that entry.
      await entry.update({ ...entry.options, group: false, disabled: true }, true)
    }
  }
  return { profile, patches, moduleOverrides, disableArchivedClients }
}

/**
 * Read the shared product overlay without applying cloud-only card IDs to Desktop.
 * Desktop already retires those plugins by module name, even under custom IDs.
 * @returns Desktop patches in their original order.
 */
export function desktopProductPatches(): PatchOptions[] {
  const developmentData = usesDevelopmentData(process.env)
  return loadOverlayPatches('muse-med', DESKTOP_PATCH)
    .filter(patch => patch.id !== 'dsh-visualize' && patch.id !== 'dsh-visualize-bridge')
    .map(patch => patch.insert === undefined ? patch : { ...patch, insert: patch.insert.map((entry) => {
      if (developmentData && entry.id === 'tool-discovery') {
        return { ...entry, config: developmentDataDiscovery(entry.config) }
      }
      if (entry.id !== 'muse-account') return entry
      const config = z.record(z.string(), z.unknown()).parse(entry.config)
      if (developmentData) config['dataStationRank'] = false
      if (config['generationHistory'] === 'account') config['generationHistory'] = 'workspace'
      return { ...entry, config }
    }) })
}

/**
 * Compose the installed presets, product tools, Skill locations and storage from one loaded DSH profile.
 * @param source - Host-owned profile, with the application bundle layers in their declared order.
 * @param runtimeDir - Verified installation or prepared development project.
 * @param skills - Shared user Skills directory. Omit for the desktop default.
 * @returns Product layers and module mappings to pass to the DSH launcher.
 */
export function composeMuseProduct(source: Profile, runtimeDir: string, skills?: string): DesktopComposition {
  const home = dshHomePath('cordis.patch.yml')
  const { profile, patches: archived, moduleOverrides, disableArchivedClients } = archiveDesktopUi(source,
    existsSync(home) ? loadOverlayPatches('muse-med', home) : [], productModuleOverrides(runtimeDir))
  const layers = [
    ...profile.layers.map(layer => layer.patches),
    profile.patches,
    desktopProductPatches(),
  ]
  const inheritedEntries = composeEntries(layers.slice(0, -1))
  layers.push(archived)
  const configuredSkillFilesystem = inheritedEntries.find(row => row.id === 'skill-filesystem')
  layers.push(workspaceStorageLayer(inheritedEntries, dshHomePath('storages')))
  layers.push(generationLoopLayer(composeEntries(layers)))
  const rows = new Map(composeEntries(layers).flatMap(row => typeof row.id === 'string' ? [[row.id, row] as const] : []))
  if (rows.get('agent-preset-registry') === undefined) {
    throw new Error('muse-med: profile has no agent-preset-registry row')
  }
  const coordinator = rows.get('muse-session-coordinator')
  if (coordinator) {
    const config = z.record(z.string(), z.unknown()).parse(coordinator.config ?? {})
    layers.push([{ id: 'muse-session-coordinator', config: { ...config, inheritJubianVideoSelection: false } }])
  }
  const trialDefault = defaultPresetLayer(rows.get('agent-preset-registry')?.config, process.env.MUSE_DEFAULT_PRESET)
  if (trialDefault !== undefined) layers.push(trialDefault)
  // Product row ids are distinct from disabled base rows; the registered preset ids stay unchanged.
  // An active preset-<id> declaration already supplied by the profile takes precedence.
  const presetRoot = fileURLToPath(new URL('../presets', import.meta.url))
  const shadowedPresets: string[] = []
  const productPresetRows = readdirSync(presetRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort()
    .flatMap((preset) => {
      const declared = rows.get(`preset-${preset}`)
      if (declared !== undefined && declared.disabled !== true) {
        shadowedPresets.push(preset)
        return []
      }
      return [{
        id: `muse-preset-${preset}`,
        name: '@deepseek-ai/dsh-desktop-host/native-preset',
        config: { id: preset, directory: join(presetRoot, preset) },
      }]
    })
  if (productPresetRows.length === 0) throw new Error('muse-med: no product preset row could be declared')
  if (shadowedPresets.length > 0) {
    console.warn(`muse-med: shipped presets shadow the packaged product presets: ${shadowedPresets.join(', ')}`)
  }
  layers.push([{ insert: productPresetRows }])
  const skillFilesystem = rows.get('skill-filesystem')
  if (skillFilesystem === undefined) throw new Error('muse-med: profile has no skill-filesystem row')
  const bundledSkillDir = bundledSkillDirectory(runtimeDir)
  const productSkillDir = productSkillDirectory(fileURLToPath(new URL('..', import.meta.url)))
  const userSkillDir = skills ?? dshHomePath('skills')
  if (skills === undefined) mkdirSync(userSkillDir, { recursive: true })
  const skillConfig: unknown = skillFilesystem.config ?? {}
  if (typeof skillConfig !== 'object' || skillConfig === null || Array.isArray(skillConfig)) {
    throw new Error('muse-med: skill-filesystem requires an object config')
  }
  layers.push([{
    id: 'skill-filesystem',
    config: {
      ...skillConfig,
      bundledSkillDir,
      additionalBundledSkillDirs: [productSkillDir],
      customSkillDirs: desktopSkillDirectories(userSkillDir, configuredSkillFilesystem?.config),
    },
  }])
  // Resolve bridge Config only after the setup service installs its startup hook.
  layers.push(feishuGateLayer([...rows.values()]))
  return { profile, patches: layers.slice(profile.layers.length + 1).flat(), moduleOverrides, disableArchivedClients }
}
