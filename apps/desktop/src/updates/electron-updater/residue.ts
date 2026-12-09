/**
 * Startup removal of downloaded update packages that a finished update made
 * obsolete.
 *
 * electron-updater keeps every download under one cache directory:
 * `<platform cache base>/<updaterCacheDirName>`, with the staged target in
 * `pending/` and the running version's differential-download copies in the
 * directory root. After the operating system's installer completes, the staged
 * target and every older installer would stay there indefinitely. This sweep
 * removes them once the running version is not older than the staged target,
 * or once the opt-in update journal recorded an installer handoff from an
 * older version, and keeps every entry the running version still uses.
 *
 * @module @deepseek-ai/dsh-desktop/updates/electron-updater/residue
 */

import { readdir, readFile, rm } from 'node:fs/promises'
import { join, posix, win32 } from 'node:path'
import { gte, gt, lt, lte, valid } from 'semver'
import { recordUpdateCleanupFailure } from '../../update-cleanup-log.ts'

/** The staged target electron-updater installs from. */
const PENDING_DIRECTORY = 'pending'
/** The record naming the staged target, written beside its download. */
const UPDATE_INFO_FILE = 'update-info.json'
/** Newest update-journal files inspected for completed-install evidence. */
const JOURNAL_SCAN_LIMIT = 20

/** Filesystem boundary for residue inspection and removal; tests substitute failures. */
export interface UpdateResidueFileSystem {
  /** List one directory's entry names. */
  list(directory: string): Promise<readonly string[]>
  /** Read one small UTF-8 file. */
  read(path: string): Promise<string>
  /** Remove one file or directory, ignoring an absent path. */
  remove(path: string): Promise<void>
}

/** Inputs for one startup sweep of downloaded update packages. */
export interface UpdateResidueOptions {
  /** electron-updater's download cache, as resolved by {@link updaterCacheDirectory}. */
  readonly cacheDirectory: string
  /** Version of the installed application that is running now. */
  readonly currentVersion: string
  /** Shell-owned log directory receiving cleanup diagnostics. */
  readonly logDirectory: string
  /** Opt-in update journal directory; without it a version-less target stays. */
  readonly journalDirectory?: string | undefined
  /** Filesystem boundary; production omits it to use `node:fs/promises`. */
  readonly fileSystem?: UpdateResidueFileSystem | undefined
}

/** What one sweep observed and removed. */
export interface UpdateResidueResult {
  /** Whether the staged target belonged to the running version or an older one. */
  readonly completed: boolean
  /** Removed entry names relative to the cache directory; `pending` counts as one. */
  readonly removed: readonly string[]
}

const NODE_FILE_SYSTEM: UpdateResidueFileSystem = {
  list: directory => readdir(directory),
  read: path => readFile(path, 'utf8'),
  remove: path => rm(path, { recursive: true, force: true }),
}

/** Whether a filesystem failure reports an absent path. */
function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

/** Whether a parsed JSON value is an object record. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Read the version embedded in one downloaded artifact name. Product builds use
 * `muse-med-<version>-<os>-<arch>.<ext>`; NSIS packages use
 * `package-<version>.7z`. Names without a version (`update.zip`,
 * `installer.exe`, `current.blockmap`, logs) belong to the running version.
 * @param name - Cache entry name.
 * @returns The normalized version, or `undefined` when the name carries none.
 */
function artifactVersion(name: string): string | undefined {
  const base = name.endsWith('.blockmap') ? name.slice(0, -'.blockmap'.length) : name
  const match = /^(?:muse-med-(.+)-(?:mac|win)-(?:arm64|x64|arm|ia32)|package-(.+))\.(?:dmg|zip|exe|7z|pkg)$/u.exec(base)
  const candidate = match?.[1] ?? match?.[2]
  if (candidate === undefined) return undefined
  return valid(candidate) ?? undefined
}

/** Read the staged target's file name from `update-info.json`, when readable. */
async function updateInfoFileName(
  pendingDirectory: string,
  fileSystem: UpdateResidueFileSystem,
): Promise<string | undefined> {
  let text: string
  try {
    text = await fileSystem.read(join(pendingDirectory, UPDATE_INFO_FILE))
  } catch (_error: unknown) {
    // A staged download whose record is absent or unreadable still leaves its file name beside it.
    return undefined
  }
  let record: unknown
  try {
    record = JSON.parse(text)
  } catch (_error: unknown) {
    // A corrupt record is not modeled; the staged files still name their version.
    return undefined
  }
  if (!isRecord(record)) return undefined
  const fileName = record['fileName']
  return typeof fileName === 'string' ? fileName : undefined
}

/**
 * Resolve the newest version staged in the pending directory, from the record's
 * target name and from every versioned file name beside it.
 * @param pendingDirectory - Absolute pending directory.
 * @param fileSystem - Injected filesystem boundary.
 * @returns The newest staged version, or `undefined` when no name carries one.
 */
async function pendingTargetVersion(
  pendingDirectory: string,
  fileSystem: UpdateResidueFileSystem,
): Promise<string | undefined> {
  const names = await fileSystem.list(pendingDirectory)
  const versions: string[] = []
  if (names.includes(UPDATE_INFO_FILE)) {
    const fileName = await updateInfoFileName(pendingDirectory, fileSystem)
    const recorded = fileName === undefined ? undefined : artifactVersion(fileName)
    if (recorded !== undefined) versions.push(recorded)
  }
  for (const name of names) {
    const version = artifactVersion(name)
    if (version !== undefined) versions.push(version)
  }
  return versions.reduce<string | undefined>(
    (newest, version) => newest === undefined || gt(version, newest) ? version : newest,
    undefined,
  )
}

/**
 * Whether the opt-in update journal recorded an installer handoff from a
 * version older than the one running now. That pairing is evidence that an
 * install finished before this process started; a handoff written by the
 * running version itself is not.
 * @param directory - Journal directory, or `undefined` when none is configured.
 * @param currentVersion - Normalized running version.
 * @param fileSystem - Injected filesystem boundary.
 * @returns True when an older process handed off to an installer.
 */
async function journalShowsCompletedInstall(
  directory: string | undefined,
  currentVersion: string,
  fileSystem: UpdateResidueFileSystem,
): Promise<boolean> {
  if (directory === undefined) return false
  let names: readonly string[]
  try {
    names = await fileSystem.list(directory)
  } catch (_error: unknown) {
    // Optional qualification evidence: an unreadable journal proves nothing.
    return false
  }
  for (const name of names.filter(entry => entry.endsWith('.jsonl')).sort().slice(-JOURNAL_SCAN_LIMIT)) {
    let text: string
    try {
      text = await fileSystem.read(join(directory, name))
    } catch (_error: unknown) {
      // One unreadable journal leaves the other records as evidence.
      continue
    }
    for (const line of text.split('\n')) {
      if (line.length === 0) continue
      let record: unknown
      try {
        record = JSON.parse(line)
      } catch (_error: unknown) {
        // A truncated final line cannot contain a completed handoff.
        continue
      }
      if (!isRecord(record) || record['event'] !== 'installer-handoff') continue
      const version = typeof record['version'] === 'string' ? valid(record['version']) : null
      if (version !== null && lt(version, currentVersion)) return true
    }
  }
  return false
}

/** Remove one entry, recording a filesystem failure instead of failing the sweep. */
async function removeEntry(
  path: string,
  fileSystem: UpdateResidueFileSystem,
  logDirectory: string,
): Promise<boolean> {
  try {
    await fileSystem.remove(path)
    return true
  } catch (error: unknown) {
    recordUpdateCleanupFailure(logDirectory, { operation: 'remove', path, error })
    return false
  }
}

/**
 * Resolve electron-updater's download cache the way the pinned library derives
 * it: the platform cache base plus `<lower-cased packaged name>-updater`
 * (app-builder-lib's `AppInfo.updaterCacheDirName`). The library reads its own
 * platform base rather than Electron's, so packaging and the sweep agree.
 * @param name - Packaged application name from the application manifest.
 * @param platform - Electron platform name.
 * @param environment - Environment carrying `LOCALAPPDATA` and `XDG_CACHE_HOME`.
 * @param home - Home directory used by the platform defaults.
 * @returns Absolute updater cache directory.
 */
export function updaterCacheDirectory(
  name: string,
  platform: NodeJS.Platform,
  environment: NodeJS.ProcessEnv,
  home: string,
): string {
  const cachePath = platform === 'win32' ? win32 : posix
  const base = platform === 'win32'
    ? environment['LOCALAPPDATA'] ?? cachePath.join(home, 'AppData', 'Local')
    : platform === 'darwin'
      ? cachePath.join(home, 'Library', 'Caches')
      : environment['XDG_CACHE_HOME'] ?? cachePath.join(home, '.cache')
  return cachePath.join(base, `${name.toLowerCase()}-updater`)
}

/**
 * Remove the pending target and downloaded packages that a finished update
 * made obsolete. The sweep never throws and never blocks startup: every
 * filesystem failure is recorded through {@link recordUpdateCleanupFailure},
 * and an unreadable or unversioned state leaves the cache untouched.
 * @param options - Cache location, running version, log directory, and optional
 *   journal evidence.
 * @returns Whether the running version caught up with the staged target, and
 *   which entries were removed.
 */
export async function cleanCompletedUpdateResidue(
  options: UpdateResidueOptions,
): Promise<UpdateResidueResult> {
  const fileSystem = options.fileSystem ?? NODE_FILE_SYSTEM
  const unchanged: UpdateResidueResult = { completed: false, removed: [] }
  const running = valid(options.currentVersion)
  if (running === null) return unchanged
  let names: readonly string[]
  try {
    names = await fileSystem.list(options.cacheDirectory)
  } catch (error: unknown) {
    if (!isMissing(error)) {
      recordUpdateCleanupFailure(options.logDirectory, { operation: 'list', path: options.cacheDirectory, error })
    }
    return unchanged
  }
  if (!names.includes(PENDING_DIRECTORY)) return unchanged
  const pendingDirectory = join(options.cacheDirectory, PENDING_DIRECTORY)
  let staged: string | undefined
  try {
    staged = await pendingTargetVersion(pendingDirectory, fileSystem)
  } catch (error: unknown) {
    if (!isMissing(error)) {
      recordUpdateCleanupFailure(options.logDirectory, { operation: 'list', path: pendingDirectory, error })
    }
    return unchanged
  }
  const completed = staged === undefined
    ? await journalShowsCompletedInstall(options.journalDirectory, running, fileSystem)
    : gte(running, staged)
  if (!completed) return unchanged

  const removed: string[] = []
  const pendingPath = join(options.cacheDirectory, PENDING_DIRECTORY)
  if (await removeEntry(pendingPath, fileSystem, options.logDirectory)) removed.push(PENDING_DIRECTORY)
  for (const name of names) {
    if (name === PENDING_DIRECTORY) continue
    const version = artifactVersion(name)
    if (version === undefined || !lte(version, running)) continue
    const path = join(options.cacheDirectory, name)
    if (await removeEntry(path, fileSystem, options.logDirectory)) removed.push(name)
  }
  return { completed: true, removed }
}
