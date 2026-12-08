/**
 * A completed update leaves its downloaded installer behind. Startup removes
 * the finished target and older packages, keeps what the running version
 * still uses, and never delays the shell.
 */

import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  cleanCompletedUpdateResidue,
  updaterCacheDirectory,
} from '../src/updates/electron-updater/residue.ts'
import type { UpdateResidueFileSystem } from '../src/updates/electron-updater/residue.ts'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

/** Create one isolated updater cache with an optional pending directory. */
async function cacheRoot(): Promise<{ cache: string; logs: string }> {
  const root = await mkdtemp(join(tmpdir(), 'desktop-update-residue-'))
  roots.push(root)
  const cache = join(root, 'muse-med-updater')
  await mkdir(join(cache, 'pending'), { recursive: true })
  return { cache, logs: join(root, 'logs') }
}

/** Seed one downloaded installer in the pending directory and point update-info at it. */
async function stagePending(cache: string, fileName: string): Promise<void> {
  await writeFile(join(cache, 'pending', fileName), 'downloaded payload')
  await writeFile(join(cache, 'pending', 'update-info.json'), JSON.stringify({
    fileName,
    sha512: 'not-a-real-hash',
    isAdminRightsRequired: false,
  }))
}

/** Seed one downloaded installer directly in the cache root. */
async function stageInstaller(cache: string, fileName: string): Promise<void> {
  await writeFile(join(cache, fileName), 'downloaded installer')
}

/** Cleanup diagnostics written by the sweep, one JSON object per line. */
async function cleanupDiagnostics(logs: string): Promise<Record<string, unknown>[]> {
  const text = await readFile(join(logs, 'update-cleanup.jsonl'), 'utf8')
  return text.trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
}

describe('completed update residue', () => {
  it('removes the pending target and its package when the running version is not older', async () => {
    const { cache, logs } = await cacheRoot()
    await stagePending(cache, 'muse-med-1.2.3-mac-arm64.zip')
    await stageInstaller(cache, 'muse-med-1.2.3-mac-arm64.dmg')
    // Files the running version still uses for differential downloads.
    await stageInstaller(cache, 'update.zip')
    await stageInstaller(cache, 'current.blockmap')

    const result = await cleanCompletedUpdateResidue({
      cacheDirectory: cache,
      currentVersion: '1.2.3',
      logDirectory: logs,
    })

    expect(result.completed).toBe(true)
    expect([...result.removed].sort()).toEqual(['muse-med-1.2.3-mac-arm64.dmg', 'pending'])
    expect((await readdir(cache)).sort()).toEqual(['current.blockmap', 'update.zip'])
  })

  it('removes older packages and keeps a newer pending target untouched', async () => {
    const { cache, logs } = await cacheRoot()
    await stagePending(cache, 'muse-med-1.2.3-win-x64.exe')
    await stageInstaller(cache, 'muse-med-1.0.0-win-x64.exe')
    await stageInstaller(cache, 'muse-med-0.9.0-win-x64.exe')
    await stageInstaller(cache, 'muse-med-1.4.0-win-x64.exe')
    await mkdir(join(cache, 'installer-logs'))

    const result = await cleanCompletedUpdateResidue({
      cacheDirectory: cache,
      currentVersion: '1.2.3',
      logDirectory: logs,
    })

    expect(result.completed).toBe(true)
    expect([...result.removed].sort()).toEqual([
      'muse-med-0.9.0-win-x64.exe',
      'muse-med-1.0.0-win-x64.exe',
      'pending',
    ])
    expect((await readdir(cache)).sort()).toEqual(['installer-logs', 'muse-med-1.4.0-win-x64.exe'])
  })

  it('keeps everything while the running version is older than the pending target', async () => {
    const { cache, logs } = await cacheRoot()
    await stagePending(cache, 'muse-med-2.0.0-mac-arm64.zip')
    await stageInstaller(cache, 'muse-med-1.0.0-mac-arm64.dmg')

    const result = await cleanCompletedUpdateResidue({
      cacheDirectory: cache,
      currentVersion: '1.2.3',
      logDirectory: logs,
    })

    expect(result).toEqual({ completed: false, removed: [] })
    expect((await readdir(cache)).sort()).toEqual(['muse-med-1.0.0-mac-arm64.dmg', 'pending'])
    expect((await readdir(join(cache, 'pending'))).sort()).toEqual(['muse-med-2.0.0-mac-arm64.zip', 'update-info.json'])
  })

  it('does nothing when the cache holds no pending target', async () => {
    const { cache, logs } = await cacheRoot()
    await rm(join(cache, 'pending'), { recursive: true, force: true })
    await stageInstaller(cache, 'muse-med-1.0.0-mac-arm64.dmg')

    const result = await cleanCompletedUpdateResidue({
      cacheDirectory: cache,
      currentVersion: '1.2.3',
      logDirectory: logs,
    })

    expect(result).toEqual({ completed: false, removed: [] })
    expect(await readdir(cache)).toEqual(['muse-med-1.0.0-mac-arm64.dmg'])
  })

  it('reads the staged version from the updater record when the file name has none', async () => {
    const { cache, logs } = await cacheRoot()
    await writeFile(join(cache, 'pending', 'latest-mac.zip'), 'downloaded payload')
    await writeFile(join(cache, 'pending', 'update-info.json'), JSON.stringify({
      fileName: 'muse-med-1.2.3-mac-arm64.zip',
      sha512: 'not-a-real-hash',
      isAdminRightsRequired: false,
    }))

    const result = await cleanCompletedUpdateResidue({
      cacheDirectory: cache,
      currentVersion: '1.2.3',
      logDirectory: logs,
    })

    expect(result).toEqual({ completed: true, removed: ['pending'] })
    expect(await readdir(cache)).toEqual([])
  })

  it('uses the update journal when the pending file carries no version', async () => {
    const { cache, logs } = await cacheRoot()
    const journal = join(cache, 'journal')
    await mkdir(journal)
    await stagePending(cache, 'latest-mac.zip')
    await writeFile(join(journal, '100-old.jsonl'), `${JSON.stringify({
      schemaVersion: 2,
      event: 'installer-handoff',
      version: '1.2.2',
    })}\n`)

    const result = await cleanCompletedUpdateResidue({
      cacheDirectory: cache,
      currentVersion: '1.2.3',
      logDirectory: logs,
      journalDirectory: journal,
    })

    expect(result.completed).toBe(true)
    expect(result.removed).toEqual(['pending'])
    expect(await readdir(cache)).toEqual(['journal'])
  })

  it('keeps an unversioned pending target when the journal records no completed install', async () => {
    const { cache, logs } = await cacheRoot()
    const journal = join(cache, 'journal')
    await mkdir(journal)
    await stagePending(cache, 'latest-mac.zip')
    // A handoff from the version that is running now is not evidence that an
    // install finished; the pending target still belongs to a future restart.
    await writeFile(join(journal, '100-current.jsonl'), `${JSON.stringify({
      schemaVersion: 2,
      event: 'installer-handoff',
      version: '1.2.3',
    })}\n`)

    const result = await cleanCompletedUpdateResidue({
      cacheDirectory: cache,
      currentVersion: '1.2.3',
      logDirectory: logs,
      journalDirectory: journal,
    })

    expect(result).toEqual({ completed: false, removed: [] })
    expect((await readdir(cache)).sort()).toEqual(['journal', 'pending'])
  })

  it('records a failed removal and still reports the completed sweep', async () => {
    const { cache, logs } = await cacheRoot()
    await stagePending(cache, 'muse-med-1.2.3-mac-arm64.zip')
    const pending = join(cache, 'pending')
    const failure = Object.assign(new Error('file is locked'), { code: 'EPERM' })
    const fileSystem: UpdateResidueFileSystem = {
      list: directory => readdir(directory),
      read: path => readFile(path, 'utf8'),
      remove: async (path) => {
        if (path === pending) throw failure
        await rm(path, { recursive: true, force: true })
      },
    }

    const result = await cleanCompletedUpdateResidue({
      cacheDirectory: cache,
      currentVersion: '1.2.3',
      logDirectory: logs,
      fileSystem,
    })

    expect(result).toEqual({ completed: true, removed: [] })
    expect(await readdir(join(cache, 'pending'))).toEqual(['muse-med-1.2.3-mac-arm64.zip', 'update-info.json'])
    expect(await cleanupDiagnostics(logs)).toEqual([
      expect.objectContaining({
        event: 'update-cache-cleanup-failed',
        operation: 'remove',
        path: pending,
        code: 'EPERM',
        reason: 'file is locked',
      }),
    ])
  })

  it('records a failed listing and resolves without touching the cache', async () => {
    const { cache, logs } = await cacheRoot()
    await stagePending(cache, 'muse-med-1.2.3-mac-arm64.zip')
    const failure = Object.assign(new Error('permission denied'), { code: 'EACCES' })
    const fileSystem: UpdateResidueFileSystem = {
      list: () => Promise.reject(failure),
      read: path => readFile(path, 'utf8'),
      remove: path => rm(path, { recursive: true, force: true }),
    }

    await expect(cleanCompletedUpdateResidue({
      cacheDirectory: cache,
      currentVersion: '1.2.3',
      logDirectory: logs,
      fileSystem,
    })).resolves.toEqual({ completed: false, removed: [] })

    expect(await cleanupDiagnostics(logs)).toEqual([
      expect.objectContaining({ operation: 'list', path: cache, code: 'EACCES' }),
    ])
    expect(await readdir(join(cache, 'pending'))).toEqual(['muse-med-1.2.3-mac-arm64.zip', 'update-info.json'])
  })
})

describe('updater cache directory', () => {
  it('mirrors electron-updater platform cache roots', () => {
    expect(updaterCacheDirectory('muse-med', 'darwin', {}, '/Users/example'))
      .toBe('/Users/example/Library/Caches/muse-med-updater')
    expect(updaterCacheDirectory('muse-med', 'win32', { LOCALAPPDATA: 'C:\\Users\\example\\AppData\\Local' }, 'C:\\Users\\example'))
      .toBe('C:\\Users\\example\\AppData\\Local\\muse-med-updater')
    expect(updaterCacheDirectory('muse-med', 'win32', {}, 'C:\\Users\\example'))
      .toBe('C:\\Users\\example\\AppData\\Local\\muse-med-updater')
    expect(updaterCacheDirectory('muse-med', 'linux', { XDG_CACHE_HOME: '/home/example/.cache' }, '/home/example'))
      .toBe('/home/example/.cache/muse-med-updater')
    expect(updaterCacheDirectory('muse-med', 'linux', {}, '/home/example'))
      .toBe('/home/example/.cache/muse-med-updater')
  })
})
