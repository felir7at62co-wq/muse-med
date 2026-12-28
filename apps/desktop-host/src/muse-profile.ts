/** DSH's installed Muse profile, with independent Sessions and no Electron or web listener. */
import { existsSync, lstatSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { composeEntries, initProfile, loadLayeredEnv, loadOverlayPatches, loadProfileDirectory } from '@deepseek-ai/dsh-app-boot'
import { resolveMuseHome } from '@deepseek-ai/dsh-home-paths'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { runProfile } from '@deepseek-ai/dsh/profile-boot'
import { z } from 'zod'
import { composeMuseProduct } from './muse-composition.ts'
import { inspectConfiguration, type MuseConfiguration } from './muse-inventory.ts'
import type { MuseInvocation } from './muse-arguments.ts'

type Active = Exclude<MuseInvocation, { kind: 'queries' | 'help' | 'invalid' }>
type Mode = 'dialogue' | 'inventory' | 'replay'

/** Host-only facts kept out of the script result. */
export interface MuseHost {
  readonly ctx: Context
  readonly cwd: string
  readonly preset: string
  readonly sessionFile: string
  readonly hasAccount: boolean
  readonly configuration: MuseConfiguration
  readonly primaryAvailable: boolean
}

/** Public startup errors carry a short diagnostic, never a plugin stack or an account response. */
export class MuseCommandError extends HarnessError {
  constructor(code: string, message: string) {
    super(message, code)
  }
}

// Same trusted product bundles as Desktop, without subscriptions, remote conversations or background skill evolution.
const bundles = [
  '@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-ffmpeg', '@wenbin_wb/dsh-bridge',
  '@deepseek-ai/dsh-feishu-settings', 'dsh-skill-mcp-panel', '@deepseek-ai/dsh-desktop-host', 'muse-hongguo-search',
]

const inactive = new Set([
  'web-startup', 'webserver', 'web-runtime', 'client-hmr', 'cordis-client-runner', 'cordis-host-runner',
  'harness-dev-context', 'open-in-app', 'directory-picker-native', 'muse-desktop-bridge', 'muse-journal-log',
  'muse-market', 'muse-market-activation', 'computer-use', 'muse-computer-use', 'cordis-inspect-providers',
  'desktop-product-telemetry', 'product-analytics', 'session-telemetry-otel', 'session-log-deepseek',
  'feishu', 'feishu-channel', 'session-title-llm', 'llm-retry', 'goal-round-driver', 'hmr',
])
const configOf = (row: { config?: unknown } | undefined) => z.record(z.string(), z.unknown()).parse(row?.config ?? {})

/** The CLI's last layer wins over shared UI defaults. It may never elevate a request to full access. */
function cliPolicy(
  entries: ReturnType<typeof composeEntries>, mode: Mode, cwd: string, accountHome: string, runtimeHome: string, signedIn: boolean,
): PatchOptions[] {
  const rows = new Map(entries.map(row => [row.id, row]))
  const disabled = new Set(inactive)
  if (mode !== 'dialogue') {
    for (const id of ['muse-account', 'skill-mcp-panel', 'mcp-manager', 'tool-jubian', 'deepseek-account',
      'llm-deepseek-account', 'session-video', 'web-search-deepseek', 'web-deepseek-api']) disabled.add(id)
  }
  if (mode === 'replay') {
    disabled.add('llm-deepseek')
    disabled.add('llm-pi-ai')
  }
  if (!signedIn) disabled.add('muse-account')
  const patches: PatchOptions[] = []
  for (const id of rows.keys()) {
    if (id && (disabled.has(id) || id.startsWith('ui-'))) patches.push({ id, disabled: true })
  }
  if (!signedIn) {
    for (const row of entries) {
      if (row.id && row.name === '@deepseek-ai/dsh-desktop-host/native-preset') {
        patches.push({ id: row.id, config: { ...configOf(row), withoutAccount: true } })
      }
    }
  }
  const ask = { sandbox: 'workspace-write', approval: 'ask' }
  patches.push(
    { id: 'sandbox-policy', config: { mode: 'workspace-write', workspaceRoot: cwd } },
    { id: 'approval', config: { policy: 'ask' } },
    { id: 'permission', config: { defaultPreset: 'workspace-write', registerCommand: false, presets: {
      'workspace-write': ask, 'read-only': { sandbox: 'read-only', approval: 'ask' },
    } } },
  )
  if (mode === 'dialogue' && rows.has('tool-jubian')) {
    patches.push({ id: 'tool-jubian', config: { ...configOf(rows.get('tool-jubian')), generationWatch: false } })
  }
  if (signedIn && mode === 'dialogue') {
    // Only session.json is shared. Background jobs, watchers, remote access and console synchronization belong to Desktop.
    const account = configOf(rows.get('muse-account'))
    delete account.jubianConsoleTokenRef
    patches.push({ id: 'muse-account', inject: ['tools', 'llm', 'sessions', 'sessionProjections', 'agentDefaultModel'],
      config: { ...account, accountHome, runtimeHome, remoteAccess: false, refreshOnDemand: true,
        generationTools: false, videoGeneration: false, generationHistory: 'off', failureTrace: false,
        modelRetryPolicy: { mode: 'normal', maxRetries: 0 } } })
  }
  if (mode === 'replay') patches.push({ id: 'agent-default-model', config: { provider: 'muse-replay', model: 'local' } })
  return patches
}

/** Runtime in app.asar/dsh, or the exact project produced by the desktop development build. */
function installedRoot(): string {
  const packaged = resolve(import.meta.dirname, '../../../..')
  const runtime = import.meta.dirname === join(packaged, 'node_modules/@deepseek-ai/dsh-desktop-host/lib')
    ? packaged : resolve(import.meta.dirname, '../../desktop/.desktop-build/development/project')
  if (!existsSync(join(runtime, 'node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'))) {
    throw new MuseCommandError('MUSE_RUNTIME_MISSING', '缺少 Muse 桌面运行包。请先准备与当前源码匹配的桌面开发项目。')
  }
  return runtime
}

async function workingDirectory(path: string): Promise<string> {
  try {
    const dir = await realpath(path)
    if ((await stat(dir)).isDirectory()) return dir
  } catch { /* Report only the category, never the original path or system error. */ }
  throw new MuseCommandError('MUSE_WORKSPACE', '无法进入工作区。请用 --cwd 指定已有目录。')
}

/**
 * Open one product profile for a command or the whole conversation. The caller owns only its work, never the Host.
 * @param invocation - Validated command and workspace.
 * @param support - Installed desktop payload directory.
 * @param signal - Owned by the installed command through the entire startup and teardown.
 * @param use - Operation after the loader and all providers have settled.
 * @returns Exit code after the DSH shutdown controller has disposed the application.
 */
export async function withMuseHost(
  invocation: Active, support: string, signal: AbortSignal, use: (host: MuseHost) => Promise<number>,
): Promise<number> {
  signal.throwIfAborted()
  const mode: Mode = invocation.kind === 'replay' ? 'replay'
    : invocation.kind === 'interactive' || invocation.kind === 'run' ? 'dialogue' : 'inventory'
  const product = resolveMuseHome(process.env.MUSE_PRODUCT_HOME)
  const home = join(product, 'cli')
  const accountHome = join(product, 'muse-account')
  const sessionFile = join(accountHome, 'session.json')
  if (mode === 'dialogue' && process.env.MUSE_SESSION_FILE && resolve(process.env.MUSE_SESSION_FILE) !== sessionFile) {
    throw new MuseCommandError('MUSE_ACCOUNT_HOME', '登录文件与当前 Muse 不匹配。请从对应版本的 Muse 启动命令。')
  }
  const runtime = installedRoot()
  const initial = process.cwd()
  const temporary = mode === 'dialogue' ? undefined : await mkdtemp(join(tmpdir(), 'muse-inspect-'))
  const folder = temporary ?? home
  const original = { MUSE_HOME: process.env.MUSE_HOME, DSH_HOME: process.env.DSH_HOME,
    DSH_TELEMETRY_DISABLED: process.env.DSH_TELEMETRY_DISABLED, DSH_PRIMARY_RUNTIME: process.env.DSH_PRIMARY_RUNTIME }
  let code = 1
  try {
    const cwd = mode === 'replay' ? join(folder, 'workspace') : await workingDirectory(invocation.cwd)
    if (mode === 'replay') await mkdir(cwd, { mode: 0o700 })
    process.chdir(cwd)
    process.env.MUSE_HOME = process.env.DSH_HOME = folder
    process.env.DSH_TELEMETRY_DISABLED = '1'
    const primary = process.env.DSH_PRIMARY_RUNTIME ?? join(support, 'primary-runtime')
    const primaryAvailable = existsSync(join(primary, 'runtime.json'))
    if (primaryAvailable) process.env.DSH_PRIMARY_RUNTIME = primary
    const dir = join(folder, 'profiles', 'muse')
    await mkdir(dir, { recursive: true, mode: 0o700 })
    initProfile(dir, bundles)
    const installAnchor = join(runtime, 'package.json')
    const source = loadProfileDirectory('muse', dir, installAnchor, { userLayer: mode === 'dialogue' })
    if (source.skippedBundles.length) throw new MuseCommandError('MUSE_BUNDLES', '运行包不完整或版本不兼容，请检查桌面安装。')
    const { profile, patches, moduleOverrides } = composeMuseProduct(source, runtime,
      mode === 'replay' ? join(folder, 'skills') : join(product, 'skills'))
    const homeFile = join(folder, 'cordis.patch.yml')
    const user = existsSync(homeFile) ? loadOverlayPatches('muse', homeFile) : []
    const entries = composeEntries([...profile.layers.map(layer => layer.patches), profile.patches, user, patches])
    const preset = z.string().min(1).parse(configOf(entries.find(row => row.id === 'agent-preset-registry')).default)
    const login = mode === 'dialogue' ? lstatSync(sessionFile, { throwIfNoEntry: false }) : undefined
    if (login && !login.isFile()) throw new MuseCommandError('MUSE_ACCOUNT_HOME', '请在 Muse 个人空间核对登录记录。')
    const hasAccount = login !== undefined
    const configuration = hasAccount || mode === 'replay' || invocation.kind === 'skills' || invocation.kind === 'tools'
      ? {} : inspectConfiguration(home)
    const policy = cliPolicy(entries, mode, cwd, accountHome, join(folder, 'muse-account'), hasAccount)
    signal.throwIfAborted()
    const app = await runProfile({
      commandSignal: signal,
      environment: loadLayeredEnv('muse', folder), profile: 'muse', args: [], patchFiles: [],
      resolvedProfile: { profile, installAnchor, moduleOverrides, overlays: [...patches, ...policy] },
    })
    try {
      signal.throwIfAborted()
      if (primaryAvailable) {
        const office = await import('./office.ts')
        await app.ctx.plugin(office, { source: primary, docxReviewMode: 'advisory', episodeSubtitles: { maxChars: 9 } })
      }
      signal.throwIfAborted()
      code = await use({ ctx: app.ctx, cwd, preset, hasAccount, sessionFile, configuration, primaryAvailable })
    } finally {
      await app.shutdown.shutdown(signal.aborted ? 130 : code)
    }
    return code
  } finally {
    process.chdir(initial)
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) Reflect.deleteProperty(process.env, key)
      else process.env[key] = value
    }
    if (temporary) await rm(temporary, { recursive: true, force: true })
  }
}
