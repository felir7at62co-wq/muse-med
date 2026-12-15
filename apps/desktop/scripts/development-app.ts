/** macOS development bundle that loads the current workspace through Electron. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { resolveDevelopmentProtocolRegistration } from '../src/development-protocol.ts'
import { DEVELOPMENT_MUSE_ORIGIN } from '../src/development-muse-origin.ts'

/** Workspace and runtime settings captured for Launch Services cold starts. */
export interface DevelopmentAppOptions {
  readonly electron: string
  readonly appRoot: string
  readonly directory: string
  readonly home: string
  readonly museHome: string
  /** Muse product version; Core package identity is recorded separately. */
  readonly productVersion: string
  readonly userData: string
  readonly primaryRuntime: string
  /** Decoder prepared by this checkout, including when the primary runtime is shared. */
  readonly bytevc2Runtime?: string
  readonly mainPort: number
  readonly rendererPort: number
  readonly hostPort: number
  readonly openDevtools: string
  /** Development-only protocol registration retained across Launch Services cold starts. */
  readonly registerProtocol?: string
}

function quote(value: string): string { return `'${value.replaceAll("'", "'\\''")}'` }

/**
 * Prepare and register a disposable .app without changing the installed Electron package.
 * @param options - Current workspace, Electron binary, and private development locations.
 * @returns executable used by the supported desktop development launcher.
 */
export function prepareDevelopmentApp(options: DevelopmentAppOptions): string {
  const source = dirname(dirname(dirname(options.electron)))
  const bundle = join(options.directory, 'Muse Dev.app')
  const executable = join(bundle, 'Contents', 'MacOS', 'MuseDev')
  const stamp = join(bundle, 'Contents', 'Resources', 'dsh-development.json')
  const launcher = developmentLauncher(options, bundle)
  const identity = JSON.stringify({ ...options, launcher, plist: readFileSync(join(source, 'Contents', 'Info.plist'), 'utf8') })
  if (!existsSync(stamp) || readFileSync(stamp, 'utf8') !== identity) {
    rmSync(bundle, { recursive: true, force: true })
    execFileSync('/usr/bin/ditto', [source, bundle])
    const plist = join(bundle, 'Contents', 'Info.plist')
    const values = {
      CFBundleIdentifier: `com.deepseek.harness.dev.${createHash('sha256').update(options.appRoot).digest('hex').slice(0, 12)}`,
      CFBundleName: 'Muse Dev',
      CFBundleDisplayName: 'Muse Dev',
      CFBundleExecutable: 'MuseDev',
      CFBundleShortVersionString: options.productVersion,
      CFBundleURLTypes: developmentProtocolUrlTypes(options.registerProtocol),
    }
    for (const [key, value] of Object.entries(values)) {
      execFileSync('/usr/bin/plutil', ['-replace', key, '-json', JSON.stringify(value), plist])
    }
    writeFileSync(executable, launcher, { mode: 0o755 })
    writeFileSync(stamp, identity, { mode: 0o600 })
    execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', bundle], { stdio: 'pipe' })
  }
  execFileSync('/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister', ['-f', bundle])
  return executable
}

/**
 * Select the protocol declarations for a disposable development bundle.
 * @param registerProtocol - Development opt-out; omission retains protocol registration.
 * @returns URL types for dsh links, or an empty list for an isolated development instance.
 */
export function developmentProtocolUrlTypes(registerProtocol?: string): {
  CFBundleURLName: string
  CFBundleURLSchemes: string[]
  CFBundleTypeRole: string
}[] {
  return resolveDevelopmentProtocolRegistration({ DSH_DESKTOP_DEV_REGISTER_PROTOCOL: registerProtocol }) === '0'
    ? [] : [{ CFBundleURLName: 'muse-med', CFBundleURLSchemes: ['dsh'], CFBundleTypeRole: 'Viewer' }]
}

/**
 * Create the development executable used by both the CLI and Launch Services.
 * @param options - Persisted development locations and debugging settings.
 * @param bundle - Generated application bundle.
 * @returns shell program with literal arguments and environment values.
 */
export function developmentLauncher(options: DevelopmentAppOptions, bundle: string): string {
  const environment = {
    DSH_HOME: options.home,
    MUSE_HOME: options.museHome,
    DSH_DESKTOP_DEV_APP: '1',
    DSH_DESKTOP_DEV_REGISTER_PROTOCOL: resolveDevelopmentProtocolRegistration({
      DSH_DESKTOP_DEV_REGISTER_PROTOCOL: options.registerProtocol,
    }),
    DSH_DESKTOP_HOST_INSPECT_PORT: String(options.hostPort),
    DSH_DESKTOP_OPEN_DEVTOOLS: options.openDevtools,
    DSH_DESKTOP_PRIMARY_RUNTIME_DIR: options.primaryRuntime,
    DSH_DESKTOP_BYTEVC2_RUNTIME_DIR: options.bytevc2Runtime ?? join(options.primaryRuntime, '..', 'bytevc2'),
    ELECTRON_ENABLE_LOGGING: '1',
    MUSE_BASE_URL: DEVELOPMENT_MUSE_ORIGIN,
  }
  const args = [
    join(bundle, 'Contents', 'MacOS', 'Electron'),
    `--inspect=127.0.0.1:${String(options.mainPort)}`,
    `--remote-debugging-port=${String(options.rendererPort)}`,
    `--user-data-dir=${options.userData}`,
    options.appRoot,
  ]
  return [
    '#!/bin/sh',
    'unset DSH_MUSE_DEV_TEST_ORIGIN',
    ...Object.entries(environment).map(([key, value]) => `export ${key}=${quote(value)}`),
    `cd ${quote(options.appRoot)}`,
    `exec ${args.map(quote).join(' ')} "$@"`,
    '',
  ].join('\n')
}
