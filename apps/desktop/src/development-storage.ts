/** Private locations used by the supported Muse Dev launcher. */
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

function canonical(path: string): string {
  let current = resolve(path)
  const missing: string[] = []
  while (true) {
    try { return resolve(realpathSync(current), ...missing) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const parent = dirname(current)
      if (parent === current) throw error
      missing.unshift(basename(current))
      current = parent
    }
  }
}

function contains(parent: string, child: string): boolean {
  const path = relative(parent, child)
  return path === '' || path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)
}

/**
 * Resolve development storage without inheriting the installed product's home or browser data.
 * @param root - This checkout's development directory.
 * @param environment - Launcher environment with optional development-specific overrides.
 * @param userHome - Operating-system user home used for installed product locations.
 * @param platform - Operating system used to locate Electron's installed product data.
 * @returns Separate Harness home and Electron user-data directory.
 * @throws {Error} When either development location overlaps installed Muse data.
 */
export function developmentStorage(root: string, environment: NodeJS.ProcessEnv, userHome = homedir(),
  platform: NodeJS.Platform = process.platform): { home: string; userData: string } {
  const storage = {
    home: resolve(environment.DSH_DESKTOP_DEV_HOME ?? join(root, 'home')),
    userData: resolve(environment.DSH_DESKTOP_DEV_USER_DATA_DIR ?? join(root, 'electron-user-data')),
  }
  assertDevelopmentStorageSeparated([storage.home, storage.userData], environment, userHome, platform)
  return storage
}

/**
 * Reject development paths that overlap installed product data, including symlink aliases.
 * @param candidates - Effective development homes and browser-data directory.
 * @param environment - Environment that may declare a custom installed product home.
 * @param userHome - Operating-system user home.
 * @param platform - Operating system used to locate Electron's installed product data.
 * @throws {Error} When a development location overlaps installed Muse data.
 */
export function assertDevelopmentStorageSeparated(candidates: readonly string[], environment: NodeJS.ProcessEnv,
  userHome = homedir(), platform: NodeJS.Platform = process.platform): void {
  const appData = platform === 'darwin' ? join(userHome, 'Library', 'Application Support')
    : platform === 'win32' ? environment.APPDATA ?? join(userHome, 'AppData', 'Roaming')
      : environment.XDG_CONFIG_HOME ?? join(userHome, '.config')
  const installed = [join(userHome, '.muse'), join(userHome, '.muse-med'), join(appData, 'muse-med')]
  if (environment.MUSE_MED_HOME?.trim()) installed.push(resolve(environment.MUSE_MED_HOME))
  const protectedPaths = installed.map(canonical)
  for (const candidate of candidates.map(canonical)) {
    if (protectedPaths.some(path => contains(path, candidate) || contains(candidate, path))) {
      throw new Error('Muse Dev: choose development home and browser-data directories separate from installed Muse data')
    }
  }
}
