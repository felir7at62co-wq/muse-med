/** Launch the Desktop profile through the Web application and report its URL to Electron. */

import { delimiter, join, sep } from 'node:path'
import { existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import type { Loader } from '@deepseek-ai/cordis-plugin-loader'
import { composeEntries, loadLayeredEnv, loadOverlayPatches, loadProfileDirectory, reportSkippedBundles, type Profile } from '@deepseek-ai/dsh-app-boot'
import { defaultPresetLayer } from './default-preset.ts'
import { bundledSkillDirectory, productSkillDirectory, desktopSkillDirectories } from './bundled-skills.ts'
import { z } from 'zod'
import { verifyBundledImClient } from './bundled-bridge.ts'
import { productModuleOverrides } from './product-modules.ts'
import { feishuGateLayer, migrateFeishuProfileName } from './feishu-gate.ts'
import { randomUUID } from 'node:crypto'
import type { PluginOperationRunId } from '@deepseek-ai/dsh-plugin-manager/diagnostic'
import { formatFatalDiagnostic } from './fatal-diagnostic.ts'
import { runProfile } from '@deepseek-ai/dsh/profile-boot'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-deepseek-account'
import { dshHomePath, resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import * as desktopOffice from './office.ts'
import { readPrimaryRuntime, workspaceDependencyPaths } from '@deepseek-ai/dsh-tool-workspace-dependencies'
import { localDragResource } from './file-drag.ts'

import { installDesktopUpdateTaskControl } from './update-tasks.ts'
import { shutdownDesktopHost } from './shutdown.ts'
import { installDesktopQuitInspection } from './quit-inspection.ts'
import { installPlatformSessionPublisher } from './platform-session.ts'
import { installMuseConsoleSessionPublisher } from './muse-console-session.ts'
import { attentionSoundForEvent } from './attention-sound.ts'
import { installOperationDiagnostics } from './operation-diagnostics.ts'
import { desktopDownloadEnvironment } from './download-runtime.ts'
import { installDesktopDouyinBrowser } from './douyin-browser.ts'
import { DESKTOP_HOST_PROTOCOL_VERSION, DESKTOP_HOST_SHUTDOWN_GRACE_MS } from './host-protocol.ts'

/**
 * Outbound times for the long-running Desktop Host: 30 seconds to open a connection to a remote model server, and
 * idle connections kept 60 seconds because agent requests often come more than undici's own 4 seconds apart.
 * `DSH_HTTP_CONNECT_TIMEOUT_MS` and `DSH_HTTP_KEEP_ALIVE_TIMEOUT_MS` override either.
 */
const DESKTOP_OUTBOUND_TRANSPORT = { connectTimeoutMs: 30_000, keepAliveTimeoutMs: 60_000 } as const
import { workspaceStorageLayer } from './workspace-storage-composition.ts'
import { generationLoopLayer } from './generation-loop-composition.ts'

const DESKTOP_PATCH = fileURLToPath(new URL('../config/desktop.cordis.patch.yml', import.meta.url))

function packageManifestPath(projectDir: string, packageName: string): string {
  const path = join(projectDir, 'node_modules', ...packageName.split('/'), 'package.json')
  if (!existsSync(path)) throw new Error(`muse-med: installed package ${JSON.stringify(packageName)} has no manifest`)
  return path
}

function isProjectPath(projectDir: string, target: string): boolean {
  const root = realpathSync(projectDir)
  const path = realpathSync(target)
  return path === root || path.startsWith(root + sep)
}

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
const ARCHIVED_DESKTOP_UI = {
  bot: 'ds-bot',
  'deep-view': 'deep-view',
  'ui-session-video': '@deepseek-ai/dsh-client-ui-session-video',
  'dsh-visualize': '@nagi-ovo/dsh-visualize',
  'dsh-visualize-bridge': '@nagi-ovo/dsh-visualize/bridge',
  'ui-muse-market': '@deepseek-ai/dsh-client-ui-muse-market',
  'muse-market-cloud': '@deepseek-ai/dsh-muse-market/cloud',
} as const

/**
 * Retire the separate Bot, card, review and Skill market interfaces for the native Desktop session shell.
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
  const retired = new Set<string>(Object.values(ARCHIVED_DESKTOP_UI))
  const absent = new Map<string, string>(Object.entries(ARCHIVED_DESKTOP_UI))
  const groups = new Set<string>()
  const patches: PatchOptions[] = []
  type UiRow = { name: string; id?: string; group?: boolean | null; config?: unknown; disabled?: boolean | null }
  const visit = (rows: readonly unknown[], effective: boolean): void => {
    for (const value of rows) {
      if (!value || typeof value !== 'object' || !('name' in value) || typeof value.name !== 'string') continue
      const row = value as UiRow
      if (effective && row.id) absent.delete(row.id)
      if (retired.has(row.name)) {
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
  visit(composeEntries([...layers, home]), true)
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
      if (!retired.has(entry.options.name) || entry.disabled) continue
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
  return loadOverlayPatches('muse-med', DESKTOP_PATCH)
    .filter(patch => patch.id !== 'dsh-visualize' && patch.id !== 'dsh-visualize-bridge')
}

async function desktopComposition(
  runtimeDir: string,
  projectDir: string,
  allowLinkedPackages: boolean,
): Promise<DesktopComposition> {
  const installAnchor = packageManifestPath(runtimeDir, '@deepseek-ai/dsh')
  verifyBundledImClient(runtimeDir, projectDir)
  await migrateFeishuProfileName(projectDir, resolveDshHome())
  const source = loadProfileDirectory('muse-med', projectDir, installAnchor)
  for (const layer of source.layers) {
    if (!allowLinkedPackages && !isProjectPath(projectDir, layer.packageDir) && !isProjectPath(runtimeDir, layer.packageDir)) {
      throw new Error(`muse-med: profile bundle ${JSON.stringify(layer.packageName)} resolved outside the Desktop runtime and profile`)
    }
  }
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
  const userSkillDir = dshHomePath('skills')
  mkdirSync(userSkillDir, { recursive: true })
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

async function main(): Promise<void> {
  const runId = randomUUID() as PluginOperationRunId
  if (process.connected) process.send?.({ type: 'starting', runId }, (error) => { if (error !== null) console.error(error) })
  const args = process.argv.slice(2)
  const allowLinkedPackages = args.at(-1) === '--allow-linked-profile'
  if (allowLinkedPackages) args.pop()
  const [runtimeDir, projectDir, primaryRuntime, pnpm, nodeBin] = args
  if (runtimeDir === undefined || projectDir === undefined || args.length > 5
    || (pnpm === undefined) !== (nodeBin === undefined) || process.send === undefined) {
    throw new Error('muse-med: expected runtime and profile directories, optional primary runtime and paired package-manager paths, and Node IPC')
  }
  const primarySource = primaryRuntime || join(runtimeDir, '..', 'runtime', 'primary-runtime')
  // Desktop-only behavior in the shared Desktop patch, such as keeping studio media as local files, keys on this.
  process.env.MUSE_DESKTOP_HOST = '1'
  process.env.DSH_PRIMARY_RUNTIME = primarySource
  process.env.MUSE_OCR_PYTHON_PATH = workspaceDependencyPaths(primarySource, await readPrimaryRuntime(primarySource)).python
  const downloadEnvironment = await desktopDownloadEnvironment(primarySource, process.env)
  process.env.MUSE_DOUYIN_PYTHON_PATH = downloadEnvironment.MUSE_DOUYIN_PYTHON_PATH
  for (const field of ['DSH_FFMPEG_PATH', 'DSH_FFPROBE_PATH']) {
    const value = downloadEnvironment[field]
    if (value === undefined) Reflect.deleteProperty(process.env, field)
    else process.env[field] = value
  }
  // The shipped driver runs in its own process; no PATH lookup or user installation is needed.
  process.env.MUSE_COMPUTER_USE_EXECUTABLE = join(primarySource, '..', 'cua', process.platform === 'win32' ? 'cua-driver.exe' : 'cua-driver')
  const installAnchor = join(runtimeDir, 'package.json')
  const composition = await desktopComposition(runtimeDir, projectDir, allowLinkedPackages)
  const { profile, patches, moduleOverrides, disableArchivedClients } = composition
  reportSkippedBundles('muse-med', profile)
  // JSON is YAML-compatible; inherited bundle rows remain owned by runProfile.
  const overlayPath = join(projectDir, 'desktop.product.patch.yml')
  writeFileSync(overlayPath, JSON.stringify(patches), { mode: 0o600 })
  const application = runProfile({
    environment: loadLayeredEnv('muse-med'),
    profile: 'desktop',
    shutdownTimeoutMs: DESKTOP_HOST_SHUTDOWN_GRACE_MS,
    outboundTransport: DESKTOP_OUTBOUND_TRANSPORT,
    resolvedProfile: { profile, installAnchor, moduleOverrides },
    patchFiles: [overlayPath],
    args: ['--no-open', '--host', '127.0.0.1', '--port', '0'],
    ...(pnpm === undefined ? {} : {
      packageManager: {
        command: process.execPath,
        args: ['--expose-internals', pnpm],
        env: {
          ELECTRON_RUN_AS_NODE: '1',
          DSH_DESKTOP_NODE_EXECUTABLE: process.execPath,
          PATH: `${nodeBin ?? ''}${delimiter}${process.env.PATH ?? ''}`,
        },
      },
    }),
  })
  let stopping: Promise<void> | undefined
  const dragReads = new Map<number, AbortController>()
  const dragTasks = new Set<Promise<void>>()
  const control: {
    updateTasks?: ReturnType<typeof installDesktopUpdateTaskControl>
    quitInspection?: ReturnType<typeof installDesktopQuitInspection>
  } = {}
  const send = (message: object): Promise<void> => new Promise((resolve, reject) => {
    if (!process.connected || process.send === undefined) { resolve(); return }
    process.send(message, (error) => { if (error === null) resolve(); else reject(error) })
  })
  const stop = (): Promise<void> => stopping ??= (async () => {
    for (const abort of dragReads.values()) abort.abort()
    await Promise.allSettled(dragTasks)
    await shutdownDesktopHost(application, () => send({ type: 'shutdown-complete' }))
  })()
  process.on('message', (message: unknown) => {
    if (typeof message !== 'object' || message === null || !('type' in message)) return
    if (message.type === 'shutdown') { void stop(); return }
    if (message.type === 'file-drag-cancel') {
      if ('requestId' in message && typeof message.requestId === 'number') dragReads.get(message.requestId)?.abort()
      return
    }
    if (message.type === 'file-drag-resource') {
      if (!('requestId' in message) || typeof message.requestId !== 'number' || !Number.isSafeInteger(message.requestId)
        || !('address' in message) || typeof message.address !== 'string') return
      const { requestId, address } = message
      const abort = new AbortController()
      dragReads.set(requestId, abort)
      const task = (async () => {
        try {
          if (stopping !== undefined) throw new Error('Host stopping')
          const { ctx } = await application
          const resource = await localDragResource(ctx, address, abort.signal)
          await send({ type: 'file-drag-resource', requestId, resource })
        } catch (error) {
          if (!abort.signal.aborted) console.error(error)
          await send({ type: 'file-drag-resource', requestId, resource: null, error: 'File drag resource unavailable' })
        } finally { dragReads.delete(requestId) }
      })().catch((error: unknown) => { console.error(error) })
      dragTasks.add(task)
      void task.finally(() => { dragTasks.delete(task) })
      return
    }
    if (message.type === 'quit-inspection') {
      if (!('requestId' in message) || !Number.isSafeInteger(message.requestId)) return
      const requestId = message.requestId
      void (async () => {
        try {
          if (stopping !== undefined || control.quitInspection === undefined) throw new Error('desktop quit: Host is unavailable')
          const inspection = await control.quitInspection()
          await send({ type: 'quit-inspection', requestId, ...inspection })
        } catch (error) {
          // The shell treats an unknown state as interruptible work and asks before quitting.
          await send({ type: 'quit-inspection', requestId, activeTasks: true, scheduledTasks: false,
            error: error instanceof Error ? error.message : String(error) })
        }
      })().catch((error: unknown) => { console.error(error) })
      return
    }
    if (message.type !== 'update-tasks' || !('requestId' in message) || !Number.isSafeInteger(message.requestId)
      || !('action' in message) || !['inspect', 'lock', 'unlock'].includes(String(message.action))) return
    void (async () => {
      try {
        if (stopping !== undefined || control.updateTasks === undefined) throw new Error('desktop update: Host is unavailable')
        const active = await control.updateTasks(message.action as 'inspect' | 'lock' | 'unlock')
        await send({ type: 'update-tasks', requestId: message.requestId, active })
      } catch (error) {
        await send({ type: 'update-tasks', requestId: message.requestId, active: true,
          error: error instanceof Error ? error.message : String(error) })
      }
    })().catch((error: unknown) => { console.error(error) })
  })
  process.once('disconnect', () => { void stop() })
  const { ctx } = await application
  await disableArchivedClients(ctx.loader)
  installDesktopDouyinBrowser(ctx)
  ctx.on('session/event', (session, event) => {
    const kind = attentionSoundForEvent(session.header, event)
    if (kind !== undefined && process.connected) process.send?.({ type: 'attention-sound', kind })
  })
  installOperationDiagnostics(ctx, record => send({ type: 'plugin-operation', record }), 32, runId)
  control.updateTasks = installDesktopUpdateTaskControl(ctx)
  control.quitInspection = installDesktopQuitInspection(ctx)
  const forceDraftSubtitleVisual = process.env.MUSE_FORCE_SUBTITLE_VISUAL === '1'
  const productSubtitleVisual = process.env.MUSE_DEFAULT_SUBTITLE_VISUAL
  const landscapeSubtitleVisual = process.env.MUSE_LANDSCAPE_SUBTITLE_VISUAL
  if (forceDraftSubtitleVisual && productSubtitleVisual === undefined) {
    throw new Error('Forced product subtitle visual is missing from the Desktop environment')
  }
  await ctx.plugin(desktopOffice, {
    source: primarySource,
    docxReviewMode: 'advisory',
    // The 480 px portrait subtitle layout leaves 432 px for 46 px text.
    episodeSubtitles: { maxChars: 9 },
    // Keep existing cuts available for export and versioning without the embedded editor.
    museCut: { musicCatalogUrl: MUSIC_CATALOG_URL, cardEnabled: false },
    ...(forceDraftSubtitleVisual && productSubtitleVisual !== undefined ? { jianyingDraft: {
      enforceSubtitleVisual: true,
      defaultSubtitleVisual: JSON.parse(productSubtitleVisual) as NonNullable<NonNullable<desktopOffice.Config['jianyingDraft']>['defaultSubtitleVisual']>,
      ...(landscapeSubtitleVisual === undefined ? {} : { landscapeSubtitleVisual:
        JSON.parse(landscapeSubtitleVisual) as NonNullable<NonNullable<desktopOffice.Config['jianyingDraft']>['landscapeSubtitleVisual']> }),
      ...(process.env.MUSE_FONTS_DIR === undefined ? {} : { fontsDir: process.env.MUSE_FONTS_DIR }),
      ...(process.env.MUSE_SUBTITLE_FONT_FAMILY === undefined ? {} : { subtitleFontFamily: process.env.MUSE_SUBTITLE_FONT_FAMILY }),
    } } : {}),
  })
  installPlatformSessionPublisher(ctx, (session) => {
    if (process.connected) process.send?.({ type: 'platform-session', session })
  })
  installMuseConsoleSessionPublisher(ctx, (session) => {
    if (process.connected) process.send?.({ type: 'muse-console-session', session })
  })
  const url = ctx.connection.authenticatedDesktopUrl(`${ctx.webServer.protocol}//127.0.0.1:${String(ctx.webServer.port)}`)
  if (process.connected) process.send({ type: 'ready', hostProtocolVersion: DESKTOP_HOST_PROTOCOL_VERSION, url, injections: ctx.webServer.collectIndexInjections(ctx.connection.browserPeer) }, (error) => { if (error !== null) console.error(error) })
}

/** The public music library of the product (the presets' `perception-bgm.catalogUrl`). */
const MUSIC_CATALOG_URL = 'https://muse.tos-cn-beijing.volces.com/bgm/catalog.json'

if (import.meta.main) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    // The shell receives the complete inspected error here, not through stderr:
    // stderr bytes and this IPC message race, and the shell reports the first
    // failure it sees.
    const diagnostic = formatFatalDiagnostic(error)
    if (process.connected) process.send?.({ type: 'fatal', message, diagnostic }, (error) => { if (error !== null) console.error(error) })
    console.error(error)
    process.exitCode = 1
    if (process.connected) {
      if (process.disconnect === undefined) throw new Error('desktop host: connected IPC has no disconnect method')
      process.disconnect()
    }
  })
}
