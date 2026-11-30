/** Keep Muse bridge providers on the application's reviewed package. */

import { lstatSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const entries = [
  { specifier: '@wenbin_wb/dsh-bridge/remote', packageName: '@wenbin_wb/dsh-bridge', entry: '@wenbin_wb/dsh-bridge/remote' },
  { specifier: '@wenbin_wb/dsh-bridge', packageName: '@xmanrui/dsh-im', entry: '@xmanrui/dsh-im' },
  { specifier: '@xmanrui/dsh-im', packageName: '@xmanrui/dsh-im', entry: '@xmanrui/dsh-im' },
] as const

/**
 * Resolve remote access and the retained Feishu row through their bundled providers.
 * @param runtimeDir - Application runtime directory containing its reviewed node_modules.
 * @returns Exact module-specifier overrides for root Include imports.
 * @throws When the bundled package or a required entry is unavailable.
 */
export function bundledBridgeModules(runtimeDir: string): Readonly<Record<string, string>> {
  return Object.fromEntries(entries.map(({ specifier, packageName, entry }) => {
    let filename: string
    try {
      const anchor = realpathSync(join(runtimeDir, 'node_modules', packageName, 'package.json'))
      filename = createRequire(anchor).resolve(entry)
    } catch (error) {
      throw new Error(`muse-med: bundled bridge entry ${JSON.stringify(specifier)} is unavailable`, { cause: error })
    }
    return [specifier, pathToFileURL(filename).href]
  }))
}

/**
 * Require the IM row's Host and browser metadata to resolve to the same reviewed artifact.
 * An unlinked profile uses the installation fallback established by the profile runner.
 * @param runtimeDir - Application runtime containing the reviewed IM package.
 * @param projectDir - Root Include directory checked for a profile-local IM package.
 * @throws When a profile installation shadows the bundled IM entry or it is unavailable.
 */
export function verifyBundledImClient(runtimeDir: string, projectDir: string): void {
  verifyBundledClient(runtimeDir, projectDir, '@xmanrui/dsh-im', 'IM')
}

/**
 * Require the bundled Bot patch and browser metadata to come from the same reviewed package.
 * @param runtimeDir Application runtime containing the bundled Bot.
 * @param projectDir Desktop profile checked for a conflicting local Bot package.
 * @throws When a profile installation shadows the bundled Bot entry or it is unavailable.
 */
export function verifyBundledBotClient(runtimeDir: string, projectDir: string): void {
  verifyBundledClient(runtimeDir, projectDir, 'ds-bot', 'Bot')
}

function verifyBundledClient(runtimeDir: string, projectDir: string, specifier: string, label: string): void {
  let bundled: string
  let bundledPackage: string
  let selected: string
  let selectedPackage: string
  try {
    bundledPackage = realpathSync(join(runtimeDir, 'node_modules', specifier))
    const anchor = realpathSync(join(bundledPackage, 'package.json'))
    bundled = realpathSync(createRequire(anchor).resolve(specifier))
  } catch (error) {
    throw new Error('muse-med: the bundled ' + label + ' package is unavailable', { cause: error })
  }
  try {
    lstatSync(join(projectDir, 'node_modules', specifier))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  try {
    selectedPackage = realpathSync(join(projectDir, 'node_modules', specifier))
    selected = realpathSync(createRequire(join(projectDir, 'package.json')).resolve(specifier))
  } catch (error) {
    throw new Error('muse-med: the profile-installed ' + label + ' package is invalid; remove the profile-installed copy before starting Muse', { cause: error })
  }
  if (selected !== bundled || selectedPackage !== bundledPackage) {
    throw new Error(`muse-med: profile package ${specifier} conflicts with the bundled ${label} package; remove the profile-installed copy before starting Muse`)
  }
}
