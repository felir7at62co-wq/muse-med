import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { AppUpdater } from 'electron-updater'
import type { DesktopUpdater, DesktopUpdateFeedPolicy } from '../src/update-coordinator.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DESKTOP_HOST_PROTOCOL_VERSION } from '../src/host-protocol.ts'
import { DesktopHostProcess, DesktopHostUncleanExitError } from '../src/host-process.ts'
import { parseDesktopRelease } from '../src/release.ts'
import type { DesktopUpdateState } from '../src/ipc.ts'
import { DesktopUpdatePreparationError } from '../src/update-error.ts'
import { zh } from '../src/locale.ts'
import type { DesktopUpdateSource } from '../src/update-sources.ts'

vi.mock('electron', () => ({ app: { isPackaged: false } }))
vi.mock('electron-updater', () => ({
  default: { autoUpdater: { autoDownload: true, autoInstallOnAppQuit: true } },
}))

const { DesktopUpdateCoordinator } = await import('../src/update-coordinator.ts')

describe('desktop release metadata', () => {
  it('accepts one exact release identity for Electron and dsh', () => {
    expect(parseDesktopRelease({
      schemaVersion: 1,
      version: '1.2.3',
      hostProtocolVersion: DESKTOP_HOST_PROTOCOL_VERSION,
      nodeVersion: '24.17.0',
      pnpmVersion: '11.7.0',
    })).toEqual({
      schemaVersion: 1,
      version: '1.2.3',
      hostProtocolVersion: DESKTOP_HOST_PROTOCOL_VERSION,
      nodeVersion: '24.17.0',
      pnpmVersion: '11.7.0',
    })
  })

  it('rejects invalid versions and unsupported host protocols', () => {
    const base = {
      schemaVersion: 1,
      version: '1.2.3',
      hostProtocolVersion: DESKTOP_HOST_PROTOCOL_VERSION,
      nodeVersion: '24.17.0',
      pnpmVersion: '11.7.0',
    }
    expect(() => parseDesktopRelease({ ...base, version: 'stable' })).toThrow(/invalid desktop release metadata/u)
    expect(() => parseDesktopRelease({ ...base, hostProtocolVersion: 999 })).toThrow(/invalid desktop release metadata/u)
  })
})

type CheckResult = NonNullable<Awaited<ReturnType<DesktopUpdater['checkForUpdates']>>>

const mirrorSources: readonly DesktopUpdateSource[] = [
  { provider: 'generic', url: 'https://mirror.example.com/', channel: 'rc' },
  { provider: 'github', owner: 'example', repo: 'muse', channel: 'rc' },
]
const mirrorInfo = { version: '1.1.0-rc.2', files: [{ url: 'payload.zip', sha512: Buffer.alloc(64, 1).toString('base64'), size: 42 }] }

const coordinators: InstanceType<typeof DesktopUpdateCoordinator>[] = []
afterEach(() => { for (const item of coordinators.splice(0)) item.dispose() })

function fixture(channel: 'nightly' | 'latest' | 'stable' = 'nightly',
  sourcesOrVersion: readonly DesktopUpdateSource[] | string = [],
  manualOrDiscard: boolean | ((updater: AppUpdater) => Promise<void>) = false, platform: NodeJS.Platform = 'darwin',
  feedPolicy: DesktopUpdateFeedPolicy = {}) {
  const sources = typeof sourcesOrVersion === 'string' ? [] : sourcesOrVersion
  const version = typeof sourcesOrVersion === 'string' ? sourcesOrVersion : '1.1.0-alpha.1'
  const manual = typeof manualOrDiscard === 'boolean' ? manualOrDiscard : false
  const discard = typeof manualOrDiscard === 'function' ? manualOrDiscard : undefined
  const events = new EventEmitter()
  const checkForUpdates = vi.fn(async (): Promise<CheckResult | null> => ({
    isUpdateAvailable: true,
    updateInfo: { version: '1.1.0-rc.2' },
  }))
  const downloadUpdate = vi.fn(async () => {
    events.emit('download-progress', { percent: 58 })
    events.emit('download-progress', { percent: 100 })
    events.emit('update-downloaded', sources.length > 1 ? mirrorInfo : { version: '1.1.0-rc.2' })
    return ['verified-package']
  })
  const quitAndInstall = vi.fn()
  const setFeedURL = vi.fn<(source: DesktopUpdateSource) => void>()
  const beforeRestart = vi.fn(async () => true)
  const downloadResult = vi.fn()
  const verifyPreparedUpdate = vi.fn(async () => undefined)
  const openPreparedInstaller = vi.fn(async () => undefined)
  const states: DesktopUpdateState[] = []
  const updater = Object.assign(events, { checkForUpdates, downloadUpdate, quitAndInstall, setFeedURL, channel,
    ...manual ? { installationMode: 'manual-dmg' as const, verifyPreparedUpdate, openPreparedInstaller } : {},
    autoDownload: true, autoInstallOnAppQuit: true, allowPrerelease: false, allowDowngrade: false })
  const coordinator = new DesktopUpdateCoordinator(
    (state) => { states.push(state); return state },
    beforeRestart, updater, () => true, () => version, downloadResult, sources, platform, channel, discard, feedPolicy,
  )
  coordinators.push(coordinator)
  return { coordinator, updater, events, states, checkForUpdates, downloadUpdate, quitAndInstall,
    setFeedURL, beforeRestart, downloadResult, verifyPreparedUpdate, openPreparedInstaller }
}

it('hands an authorized Windows update to the visible installer and requests automatic reopening', async () => {
  const f = fixture(undefined, [], false, 'win32')
  await f.coordinator.check()
  await f.coordinator.download('1.1.0-rc.2')
  expect(f.quitAndInstall).not.toHaveBeenCalled()
  await f.coordinator.install('1.1.0-rc.2')
  expect(f.quitAndInstall).toHaveBeenCalledWith(false, true)
  expect(f.beforeRestart).toHaveBeenCalledOnce()
})

it.each([true, false])('uses the real Host receipt to decide the installer handoff, completed teardown: %s', async (clean) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-update-receipt-'))
  const entry = join(root, 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib')
  const marker = join(root, 'receipt.txt')
  const host = new DesktopHostProcess(process.execPath, root, root)
  try {
    await mkdir(entry, { recursive: true })
    await writeFile(join(entry, '../package.json'), JSON.stringify({ type: 'module' }))
    await writeFile(join(entry, 'index.js'), `
      import { writeFileSync } from 'node:fs'
      import { shutdownDesktopHost } from ${JSON.stringify(new URL('../../desktop-host/src/shutdown.ts', import.meta.url).href)}
      process.on('message', message => {
        if (message.type === 'shutdown-received') writeFileSync(${JSON.stringify(marker)}, 'observed')
        if (message.type !== 'shutdown') return
        if (!${clean}) process.exit(0)
        const application = Promise.resolve({ shutdown: { shutdown: async () => {} } })
        void shutdownDesktopHost(application, () => new Promise((resolve, reject) => {
          process.send({type: 'shutdown-complete'}, error => error === null ? resolve() : reject(error))
        }), message.confirmReceipt === true)
      })
      process.send({ type: 'ready', hostProtocolVersion: ${DESKTOP_HOST_PROTOCOL_VERSION}, url: 'http://127.0.0.1:1/' })
    `)
    await host.start()
    const f = fixture(undefined, [], false, 'win32')
    f.beforeRestart.mockImplementation(async () => {
      try { await host.stop(true) }
      catch (error) {
        if (!(error instanceof DesktopHostUncleanExitError)) throw error
        throw new DesktopUpdatePreparationError('stop-failed', zh.updateStopFailed, error.message)
      }
      expect(await readFile(marker, 'utf8')).toBe('observed')
      return true
    })
    await f.coordinator.check()
    await f.coordinator.download('1.1.0-rc.2')
    const state = await f.coordinator.install('1.1.0-rc.2')
    expect(f.quitAndInstall).toHaveBeenCalledTimes(clean ? 1 : 0)
    if (clean) {
      expect(state.phase).toBe('installing')
    } else {
      expect(state).toMatchObject({ phase: 'error', failedOperation: 'install' })
      expect(state.phase === 'error' && state.technicalDetails).toContain('exit 0, signal null, shutdown acknowledged false')
    }
  } finally {
    await host.stop()
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})

describe('manual macOS installation authorization', () => {
  it('keeps a verified download ready when the user defers, without opening an installer or stopping tasks', async () => {
    const f = fixture(undefined, [], true)
    await f.coordinator.check()
    await f.coordinator.download('1.1.0-rc.2')
    f.beforeRestart.mockResolvedValue(false)
    expect(f.coordinator.installationMode).toBe('manual-dmg')
    expect(await f.coordinator.install('1.1.0-rc.2')).toEqual({ phase: 'ready', version: '1.1.0-rc.2' })
    expect(f.verifyPreparedUpdate).toHaveBeenCalledOnce()
    expect(f.quitAndInstall).not.toHaveBeenCalled()
  })
  it('rejects changed cached bytes before task authorization and permits an explicit retry', async () => {
    const f = fixture(undefined, [], true)
    await f.coordinator.check()
    await f.coordinator.download('1.1.0-rc.2')
    f.verifyPreparedUpdate.mockRejectedValueOnce(new Error('SHA-512 mismatch'))
    expect(await f.coordinator.install('1.1.0-rc.2')).toMatchObject({ phase: 'error', failedOperation: 'download', message: 'SHA-512 mismatch' })
    expect(f.beforeRestart).not.toHaveBeenCalled()
    expect(f.quitAndInstall).not.toHaveBeenCalled()
    expect(await f.coordinator.download('1.1.0-rc.2')).toMatchObject({ phase: 'ready' })
    expect(await f.coordinator.install('1.1.0-rc.2')).toMatchObject({ phase: 'installing' })
    expect(f.beforeRestart).toHaveBeenCalledOnce()
  })
  it('propagates an asynchronous installer-open failure through the normal installation recovery state', async () => {
    const f = fixture(undefined, [], true)
    await f.coordinator.check()
    await f.coordinator.download('1.1.0-rc.2')
    f.openPreparedInstaller.mockRejectedValueOnce(new Error('open failed'))
    expect(await f.coordinator.install('1.1.0-rc.2')).toMatchObject({ phase: 'error', failedOperation: 'install', message: 'open failed' })
  })
  it('retains native installation mode for publisher-signed and older applications', () => {
    expect(fixture().coordinator.installationMode).toBe('native')
  })
})

describe('desktop update mirrors', () => {
  it('checks TOS first and uses GitHub only after an availability failure', async () => {
    const f = fixture(undefined, mirrorSources)
    f.checkForUpdates.mockRejectedValueOnce(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }))
      .mockResolvedValue({ isUpdateAvailable: true, updateInfo: mirrorInfo })
    expect(await f.coordinator.check()).toMatchObject({ phase: 'available', version: mirrorInfo.version })
    expect(f.setFeedURL.mock.calls.map(call => call[0])).toEqual(mirrorSources)
    await f.coordinator.download(mirrorInfo.version)
    expect(f.downloadUpdate).toHaveBeenCalledOnce()
  })

  it('downloads through the fallback only when version, size and SHA-512 remain identical', async () => {
    const f = fixture(undefined, mirrorSources)
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: mirrorInfo })
    await f.coordinator.check()
    expect(f.setFeedURL).toHaveBeenCalledOnce()
    f.downloadUpdate.mockRejectedValueOnce(Object.assign(new Error('unavailable'), { statusCode: 503 }))
    expect(await f.coordinator.download(mirrorInfo.version)).toMatchObject({ phase: 'ready', version: mirrorInfo.version })
    expect(f.setFeedURL.mock.calls.map(call => call[0])).toEqual(mirrorSources)
    expect(f.downloadUpdate).toHaveBeenCalledTimes(2)
    expect(f.downloadResult).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('rechecks the recovered primary on an explicit retry after rejecting an outdated fallback', async () => {
    const f = fixture(undefined, mirrorSources)
    let selected: DesktopUpdateSource | undefined
    f.setFeedURL.mockImplementation((source) => { selected = source })
    const stale = { ...mirrorInfo, version: '1.0.0' }
    f.checkForUpdates.mockImplementation(async () => isDeepStrictEqual(selected, mirrorSources[0])
      ? { isUpdateAvailable: true, updateInfo: mirrorInfo }
      : { isUpdateAvailable: false, updateInfo: stale })
    await f.coordinator.check(true)
    f.downloadUpdate.mockRejectedValueOnce(Object.assign(new Error('temporary unavailability'), { statusCode: 503 }))
    expect(await f.coordinator.download(mirrorInfo.version)).toMatchObject({ phase: 'error', failedOperation: 'download' })
    expect(f.setFeedURL.mock.calls.map(call => call[0])).toEqual(mirrorSources)

    const primaryChecksBeforeRetry = f.setFeedURL.mock.calls.filter(call => isDeepStrictEqual(call[0], mirrorSources[0])).length
    expect(await f.coordinator.download(mirrorInfo.version)).toMatchObject({ phase: 'ready', version: mirrorInfo.version })
    expect(f.setFeedURL.mock.calls.filter(call => isDeepStrictEqual(call[0], mirrorSources[0]))).toHaveLength(primaryChecksBeforeRetry + 1)
    expect(f.downloadUpdate).toHaveBeenCalledTimes(2)
  })

  it.each(['version', 'size', 'sha512'] as const)('rejects a changed primary %s during an explicit download retry', async (field) => {
    const f = fixture(undefined, mirrorSources)
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: mirrorInfo })
    await f.coordinator.check(true)
    f.downloadUpdate.mockRejectedValueOnce(Object.assign(new Error('temporary unavailability'), { statusCode: 503 }))
    f.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: false, updateInfo: { ...mirrorInfo, version: '1.0.0' } })
    expect(await f.coordinator.download(mirrorInfo.version)).toMatchObject({ phase: 'error', failedOperation: 'download' })

    const changed = structuredClone(mirrorInfo)
    if (field === 'version') changed.version = '1.2.0'
    else if (field === 'size') changed.files[0]!.size++
    else changed.files[0]!.sha512 = Buffer.alloc(64, 2).toString('base64')
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: changed })
    expect(await f.coordinator.download(mirrorInfo.version)).toMatchObject({ phase: 'error', failedOperation: 'download' })
    expect(f.setFeedURL.mock.calls.at(-1)?.[0]).toStrictEqual(mirrorSources[0])
    expect(f.downloadUpdate).toHaveBeenCalledOnce()
    await expect(f.coordinator.install(mirrorInfo.version)).rejects.toThrow(/not ready/u)
  })

  it('joins concurrent retries into one freshly verified primary download', async () => {
    const f = fixture(undefined, mirrorSources)
    f.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: mirrorInfo })
    await f.coordinator.check(true)
    f.downloadUpdate.mockRejectedValueOnce(Object.assign(new Error('temporary unavailability'), { statusCode: 503 }))
    f.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: false, updateInfo: { ...mirrorInfo, version: '1.0.0' } })
    expect(await f.coordinator.download(mirrorInfo.version)).toMatchObject({ phase: 'error', failedOperation: 'download' })

    const verification = Promise.withResolvers<CheckResult | null>()
    const verificationStarted = Promise.withResolvers<boolean>()
    f.checkForUpdates.mockImplementationOnce(() => {
      verificationStarted.resolve(true)
      return verification.promise
    })
    const first = f.coordinator.download(mirrorInfo.version)
    await verificationStarted.promise
    const second = f.coordinator.download(mirrorInfo.version)
    verification.resolve({ isUpdateAvailable: true, updateInfo: mirrorInfo })
    expect(await Promise.all([first, second])).toEqual([
      { phase: 'ready', version: mirrorInfo.version }, { phase: 'ready', version: mirrorInfo.version },
    ])
    expect(f.setFeedURL.mock.calls.map(call => call[0])).toEqual([mirrorSources[0], mirrorSources[1], mirrorSources[0]])
    expect(f.downloadUpdate).toHaveBeenCalledTimes(2)
  })

  it('preserves retries for a single source without requiring mirror metadata', async () => {
    const f = fixture(undefined, [mirrorSources[0]!])
    f.downloadUpdate.mockRejectedValueOnce(Object.assign(new Error('temporary unavailability'), { statusCode: 503 }))
    await f.coordinator.check(true)
    expect(await f.coordinator.download(mirrorInfo.version)).toMatchObject({ phase: 'error', failedOperation: 'download' })
    expect(await f.coordinator.download(mirrorInfo.version)).toMatchObject({ phase: 'ready', version: mirrorInfo.version })
    expect(f.checkForUpdates).toHaveBeenCalledOnce()
  })

  it('requires a fresh check and confirmation before downloading a newer primary release', async () => {
    const f = fixture(undefined, mirrorSources)
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: mirrorInfo })
    await f.coordinator.check(true)
    f.downloadUpdate.mockRejectedValueOnce(Object.assign(new Error('temporary unavailability'), { statusCode: 503 }))
    f.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: false, updateInfo: { ...mirrorInfo, version: '1.0.0' } })
    expect(await f.coordinator.download(mirrorInfo.version)).toMatchObject({ phase: 'error', failedOperation: 'download' })
    const newer = { ...mirrorInfo, version: '1.2.0' }
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: newer })
    expect(await f.coordinator.download(mirrorInfo.version)).toMatchObject({ phase: 'error', failedOperation: 'download' })
    expect(f.downloadUpdate).toHaveBeenCalledOnce()
    expect(await f.coordinator.check(true)).toEqual({ phase: 'available', version: newer.version })
    await expect(f.coordinator.download(mirrorInfo.version)).rejects.toThrow(/confirmation is stale/u)
    f.downloadUpdate.mockImplementation(async () => { f.events.emit('update-downloaded', newer); return ['verified-new-package'] })
    expect(await f.coordinator.download(newer.version)).toEqual({ phase: 'ready', version: newer.version })
    expect(f.quitAndInstall).not.toHaveBeenCalled()
  })

  it.each(['version', 'size', 'sha512'] as const)('rejects fallback changes to %s after download confirmation', async (field) => {
    const f = fixture(undefined, mirrorSources)
    f.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: mirrorInfo })
    await f.coordinator.check()
    const changed = structuredClone(mirrorInfo)
    if (field === 'version') changed.version = '1.2.0'
    else if (field === 'size') changed.files[0]!.size++
    else changed.files[0]!.sha512 = Buffer.alloc(64, 2).toString('base64')
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: changed })
    f.downloadUpdate.mockRejectedValueOnce(Object.assign(new Error('not found'), { statusCode: 404 }))
    const result = await f.coordinator.download(mirrorInfo.version)
    expect(result).toMatchObject({ phase: 'error', failedOperation: 'download' })
    if (result.phase !== 'error') throw new Error('expected a rejected fallback')
    expect(result.message).toContain('fallback payload differs')
    for (let retry = 0; retry < 2; retry++) {
      expect(await f.coordinator.download(mirrorInfo.version)).toMatchObject({ phase: 'error', failedOperation: 'download' })
      await expect(f.coordinator.install(mirrorInfo.version)).rejects.toThrow(/not ready/u)
    }
    expect(f.downloadUpdate).toHaveBeenCalledOnce()
    expect(f.downloadResult).toHaveBeenCalledTimes(3)
    expect(f.downloadResult).not.toHaveBeenCalledWith(true)
    expect(f.quitAndInstall).not.toHaveBeenCalled()
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: mirrorInfo })
    expect(await f.coordinator.download(mirrorInfo.version)).toMatchObject({ phase: 'ready', version: mirrorInfo.version })
    expect(f.downloadUpdate).toHaveBeenCalledTimes(2)
  })

  it.each(['unavailable', 'no result', 'invalid metadata'] as const)('revalidates the fallback after its check returns %s', async (failure) => {
    const f = fixture(undefined, mirrorSources)
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: mirrorInfo })
    await f.coordinator.check()
    if (failure === 'unavailable') f.checkForUpdates.mockRejectedValue(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }))
    else if (failure === 'no result') f.checkForUpdates.mockResolvedValue(null)
    else f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: { version: mirrorInfo.version } })
    f.downloadUpdate.mockRejectedValueOnce(Object.assign(new Error('unavailable'), { statusCode: 503 }))
    for (let attempt = 0; attempt < 3; attempt++) {
      expect(await f.coordinator.download(mirrorInfo.version)).toMatchObject({ phase: 'error', failedOperation: 'download' })
      await expect(f.coordinator.install(mirrorInfo.version)).rejects.toThrow(/not ready/u)
    }
    expect(f.downloadUpdate).toHaveBeenCalledOnce()
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: mirrorInfo })
    expect(await f.coordinator.download(mirrorInfo.version)).toMatchObject({ phase: 'ready' })
    expect(f.downloadUpdate).toHaveBeenCalledTimes(2)
  })

  it.each(['size', 'sha512', 'missing files'] as const)('rejects unconfirmed downloaded metadata: %s', async (field) => {
    const f = fixture(undefined, mirrorSources)
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: mirrorInfo })
    await f.coordinator.check()
    const changed = structuredClone(mirrorInfo)
    if (field === 'size') changed.files[0]!.size++
    else if (field === 'sha512') changed.files[0]!.sha512 = Buffer.alloc(64, 2).toString('base64')
    f.downloadUpdate.mockImplementation(async () => {
      f.events.emit('update-downloaded', field === 'missing files' ? { version: mirrorInfo.version } : changed)
      return ['unconfirmed-package']
    })
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await f.coordinator.download(mirrorInfo.version)).toMatchObject({ phase: 'error', failedOperation: 'download' })
      await expect(f.coordinator.install(mirrorInfo.version)).rejects.toThrow(/not ready/u)
    }
    expect(f.downloadResult).not.toHaveBeenCalledWith(true)
    expect(f.quitAndInstall).not.toHaveBeenCalled()
  })

  it('ignores readiness events before fallback metadata is validated', async () => {
    const f = fixture(undefined, mirrorSources)
    f.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: mirrorInfo })
    await f.coordinator.check()
    f.checkForUpdates.mockImplementationOnce(async () => {
      f.events.emit('update-downloaded', mirrorInfo)
      return { isUpdateAvailable: true, updateInfo: mirrorInfo }
    })
    f.downloadUpdate.mockRejectedValueOnce(Object.assign(new Error('unavailable'), { statusCode: 503 }))
      .mockResolvedValueOnce(['unprepared-package'])
    expect(await f.coordinator.download(mirrorInfo.version)).toMatchObject({ phase: 'error', failedOperation: 'download',
      message: 'desktop update: platform preparation did not report readiness' })
    await expect(f.coordinator.install(mirrorInfo.version)).rejects.toThrow(/not ready/u)
  })

  it('discards the prior target when a fresh metadata check fails', async () => {
    const f = fixture(undefined, mirrorSources)
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: mirrorInfo })
    await f.coordinator.check()
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: { version: mirrorInfo.version } })
    expect(await f.coordinator.check(true)).toMatchObject({ phase: 'error', failedOperation: 'check' })
    await expect(f.coordinator.download(mirrorInfo.version)).rejects.toThrow(/no checked update/u)
    expect(f.downloadUpdate).not.toHaveBeenCalled()
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: mirrorInfo })
    await f.coordinator.check(true)
    expect(await f.coordinator.download(mirrorInfo.version)).toMatchObject({ phase: 'ready' })
  })

  it.each([false, true])('clears an advertised version after a silent failed check with mirrors=%s and can recover', async (mirrors) => {
    const f = fixture(undefined, mirrors ? mirrorSources : [])
    const info = mirrors ? mirrorInfo : { version: '1.1.0-rc.2' }
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: info })
    expect(await f.coordinator.check()).toMatchObject({ phase: 'available', version: info.version })
    f.checkForUpdates.mockRejectedValue(Object.assign(new Error('offline'), { code: 'ETIMEDOUT' }))
    expect(await f.coordinator.check()).toMatchObject({ phase: 'error', failedOperation: 'check' })
    expect(f.checkForUpdates).toHaveBeenCalledTimes(mirrors ? 3 : 2)
    expect(f.coordinator.state).toEqual({ phase: 'idle' })
    await expect(f.coordinator.download(info.version)).rejects.toThrow(/no checked update/u)
    expect(f.downloadUpdate).not.toHaveBeenCalled()
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: info })
    expect(await f.coordinator.check(true)).toMatchObject({ phase: 'available', version: info.version })
    expect(await f.coordinator.download(info.version)).toMatchObject({ phase: 'ready', version: info.version })
  })

  it.each([false, true])('retains a visible manual check error when joining automatic failure, manual first=%s', async (manualFirst) => {
    const f = fixture()
    await f.coordinator.check()
    const pending = Promise.withResolvers<CheckResult | null>()
    f.checkForUpdates.mockImplementationOnce(() => pending.promise)
    const first = f.coordinator.check(manualFirst)
    const second = f.coordinator.check(!manualFirst)
    pending.reject(new Error('offline'))
    expect(await first).toMatchObject({ phase: 'error', failedOperation: 'check' })
    expect(await second).toMatchObject({ phase: 'error', failedOperation: 'check' })
    expect(f.coordinator.state).toMatchObject({ phase: 'error', failedOperation: 'check' })
  })

  it('requires a fresh confirmation when a later successful mirror check selects another version', async () => {
    const f = fixture(undefined, mirrorSources)
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: mirrorInfo })
    await f.coordinator.check()
    f.checkForUpdates.mockRejectedValue(Object.assign(new Error('offline'), { code: 'ETIMEDOUT' }))
    await f.coordinator.check()
    expect(f.coordinator.state).toEqual({ phase: 'idle' })
    const newer = { ...mirrorInfo, version: '1.1.0-rc.3' }
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: newer })
    expect(await f.coordinator.check(true)).toMatchObject({ phase: 'available', version: newer.version })
    await expect(f.coordinator.download(mirrorInfo.version)).rejects.toThrow(/confirmation is stale/u)
    expect(f.downloadUpdate).not.toHaveBeenCalled()
    f.downloadUpdate.mockImplementation(async () => { f.events.emit('update-downloaded', newer); return ['verified-package'] })
    expect(await f.coordinator.download(newer.version)).toMatchObject({ phase: 'ready', version: newer.version })
  })

  it('retains checksum rejection without trying another source', async () => {
    const f = fixture(undefined, mirrorSources)
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: mirrorInfo })
    await f.coordinator.check()
    f.downloadUpdate.mockRejectedValueOnce(Object.assign(new Error('checksum mismatch'), { code: 'ERR_CHECKSUM_MISMATCH' }))
    expect(await f.coordinator.download(mirrorInfo.version)).toMatchObject({ phase: 'error', failedOperation: 'download' })
    expect(f.setFeedURL).toHaveBeenCalledOnce()
    expect(f.checkForUpdates).toHaveBeenCalledOnce()
  })

  it('stops source switching when a pending primary check is disposed', async () => {
    const f = fixture(undefined, mirrorSources)
    const result = Promise.withResolvers<CheckResult>()
    f.checkForUpdates.mockImplementationOnce(() => result.promise)
    const pending = f.coordinator.check()
    await Promise.resolve()
    f.coordinator.dispose()
    result.reject(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }))
    await pending
    expect(f.setFeedURL).toHaveBeenCalledOnce()
    expect(f.states).toEqual([])
  })
})

describe('desktop update coordinator', () => {
  it.each(['stop-failed', 'fullscreen-timeout'] as const)('keeps safe %s diagnostics separate and clears them on an explicit retry', async (kind) => {
    const f = fixture()
    await f.coordinator.check()
    await f.coordinator.download('1.1.0-rc.2')
    f.beforeRestart.mockRejectedValueOnce(new DesktopUpdatePreparationError(kind, zh.updateStopFailed, 'exit 0; shutdown acknowledged false'))
    expect(await f.coordinator.install('1.1.0-rc.2')).toEqual({ phase: 'error', version: '1.1.0-rc.2',
      failedOperation: 'install', preparationFailure: kind, message: zh.updateStopFailed,
      technicalDetails: 'exit 0; shutdown acknowledged false' })
    expect(f.quitAndInstall).not.toHaveBeenCalled()
    f.beforeRestart.mockResolvedValueOnce(false)
    expect(await f.coordinator.install('1.1.0-rc.2')).toEqual({ phase: 'ready', version: '1.1.0-rc.2' })
    expect(f.quitAndInstall).not.toHaveBeenCalled()
  })

  it('retains an asynchronous installer failure after quitAndInstall returns', async () => {
    const f = fixture()
    await f.coordinator.check()
    await f.coordinator.download('1.1.0-rc.2')
    await f.coordinator.install('1.1.0-rc.2')
    f.events.emit('error', new Error('installer could not start'))
    expect(f.coordinator.state).toMatchObject({ phase: 'error', failedOperation: 'install', message: 'installer could not start' })
  })

  it('waits for platform preparation after its downloaded event and rejects stale download approval', async () => {
    const f = fixture()
    const prepared = Promise.withResolvers<string[]>()
    f.downloadUpdate.mockImplementationOnce(async () => {
      f.events.emit('update-downloaded', { version: '1.1.0-rc.2' })
      return prepared.promise
    })
    await f.coordinator.check()
    await expect(f.coordinator.download('1.1.0-rc.1')).rejects.toThrow(/stale/u)
    const downloading = f.coordinator.download('1.1.0-rc.2')
    await Promise.resolve()
    await Promise.resolve()
    try {
      expect(f.coordinator.state.phase).not.toBe('ready')
      await expect(f.coordinator.install('1.1.0-rc.2')).rejects.toThrow(/not ready/u)
    } finally { prepared.resolve(['verified']); await downloading }
    expect(f.coordinator.state.phase).toBe('ready')
  })

  it('consumes late updater errors until an in-flight check settles after disposal', async () => {
    const f = fixture()
    const checked = Promise.withResolvers<CheckResult>()
    f.checkForUpdates.mockImplementation(() => checked.promise)
    const pending = f.coordinator.check()
    await Promise.resolve()
    f.coordinator.dispose()
    expect(() => f.events.emit('error', new Error('late network failure'))).not.toThrow()
    checked.reject(new Error('offline'))
    await pending
    await Promise.resolve()
    expect(f.events.listenerCount('error')).toBe(0)
  })

  it('checks, downloads on demand, then requires separate installation approval', async () => {
    const f = fixture()
    await f.coordinator.check()
    expect(f.downloadUpdate).not.toHaveBeenCalled()
    await expect(f.coordinator.install('1.1.0-rc.2')).rejects.toThrow(/not ready/u)
    await f.coordinator.download('1.1.0-rc.2')
    expect(f.quitAndInstall).not.toHaveBeenCalled()
    expect(f.beforeRestart).not.toHaveBeenCalled()
    expect(f.coordinator.state).toEqual({ phase: 'ready', version: '1.1.0-rc.2' })
    await f.coordinator.install('1.1.0-rc.2')
    expect(f.beforeRestart).toHaveBeenCalledOnce()
    expect(f.quitAndInstall).toHaveBeenCalledWith(true, true)
    expect(f.states.map(state => state.phase)).toEqual([
      'available', 'downloading', 'downloading', 'verifying', 'ready', 'installing',
    ])
    expect(f.updater).toMatchObject({
      autoDownload: false, autoInstallOnAppQuit: false,
      allowPrerelease: true, allowDowngrade: false,
    })
  })

  it('retains the sealed legacy discovery feed channel', () => {
    const f = fixture('nightly', mirrorSources)
    expect(f.updater.channel).toBe('rc')
  })

  it('joins checks and downloads without retargeting a prepared release', async () => {
    const f = fixture()
    const checked = Promise.withResolvers<CheckResult>()
    f.checkForUpdates.mockImplementation(() => checked.promise)
    const checking = f.coordinator.check()
    const manual = f.coordinator.check(true)
    const firstDownload = f.coordinator.download('1.1.0-rc.2')
    const secondDownload = f.coordinator.download('1.1.0-rc.2')
    checked.resolve({ isUpdateAvailable: true, updateInfo: { version: '1.1.0-rc.2' } })
    await Promise.all([checking, manual, firstDownload, secondDownload])
    expect(f.checkForUpdates).toHaveBeenCalledOnce()
    expect(f.downloadUpdate).toHaveBeenCalledOnce()
    await f.coordinator.check(true)
    expect(f.checkForUpdates).toHaveBeenCalledOnce()
    await expect(f.coordinator.install('1.2.0')).rejects.toThrow(/not ready/u)
  })

  it('keeps automatic failures silent and exposes a manual caller joining the same check', async () => {
    const f = fixture()
    f.checkForUpdates.mockRejectedValue(new Error('offline'))
    expect(await f.coordinator.check()).toMatchObject({ phase: 'error', failedOperation: 'check' })
    expect(f.states).toEqual([])
    await Promise.all([f.coordinator.check(), f.coordinator.check(true)])
    expect(f.states).toEqual([expect.objectContaining({ phase: 'error', failedOperation: 'check' })])
    expect(f.downloadUpdate).not.toHaveBeenCalled()
  })

  it.each(['1.0.0', '1.1.0-alpha.1', 'invalid'])('does not download or install inapplicable version %s', async (version) => {
    const f = fixture()
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: { version } })
    await f.coordinator.check()
    await expect(f.coordinator.download('1.1.0-rc.2')).rejects.toThrow(/no checked update/u)
    expect(f.downloadUpdate).not.toHaveBeenCalled()
  })

  it('retains retry state after download failure and never equates 100 percent with readiness', async () => {
    const f = fixture()
    f.downloadUpdate.mockImplementationOnce(async () => {
      f.events.emit('download-progress', { percent: 100 })
      throw new Error('signature rejected')
    })
    await f.coordinator.check()
    expect(await f.coordinator.download('1.1.0-rc.2')).toMatchObject({ phase: 'error', failedOperation: 'download' })
    await expect(f.coordinator.install('1.1.0-rc.2')).rejects.toThrow(/not ready/u)
    await f.coordinator.download('1.1.0-rc.2')
    expect(f.coordinator.state.phase).toBe('ready')
    expect(f.quitAndInstall).not.toHaveBeenCalled()
  })

  it('refuses handoff after failed task preparation while retaining the prepared package', async () => {
    const f = fixture()
    f.beforeRestart.mockRejectedValueOnce(new Error('tasks could not stop'))
    await f.coordinator.check()
    await f.coordinator.download('1.1.0-rc.2')
    expect(await f.coordinator.install('1.1.0-rc.2')).toMatchObject({ phase: 'error', failedOperation: 'install' })
    expect(f.quitAndInstall).not.toHaveBeenCalled()
    await f.coordinator.install('1.1.0-rc.2')
    expect(f.downloadUpdate).toHaveBeenCalledOnce()
    expect(f.quitAndInstall).toHaveBeenCalledOnce()
  })

  it('does not publish late check completion after disposal', async () => {
    const f = fixture()
    const checked = Promise.withResolvers<CheckResult>()
    f.checkForUpdates.mockImplementation(() => checked.promise)
    const pending = f.coordinator.check()
    f.coordinator.dispose()
    checked.resolve({ isUpdateAvailable: true, updateInfo: { version: '1.1.0-rc.2' } })
    await pending
    expect(f.states).toEqual([])
    expect(f.events.listenerCount('download-progress')).toBe(0)
  })
})


it('reports one download result when callers share an operation and none for cached readiness', async () => {
  const f = fixture()
  await f.coordinator.check()
  await Promise.all([f.coordinator.download('1.1.0-rc.2'), f.coordinator.download('1.1.0-rc.2')])
  await f.coordinator.download('1.1.0-rc.2')
  expect(f.downloadResult).toHaveBeenCalledExactlyOnceWith(true)
})


it.each([new DesktopUpdatePreparationError('stop-failed', 'private diagnostic'), new Error('private URL')])('reports safe download failure classification: %s', async (error) => {
  const f = fixture()
  await f.coordinator.check()
  f.downloadUpdate.mockRejectedValueOnce(error)
  await f.coordinator.download('1.1.0-rc.2')
  expect(f.downloadResult).toHaveBeenCalledExactlyOnceWith(false, error instanceof DesktopUpdatePreparationError ? 'stop-failed' : 'download_failed')
  expect(JSON.stringify(f.downloadResult.mock.calls)).not.toContain('private')
})


it.each(['nightly', 'stable'] as const)('accepts newer prereleases on the selected %s channel', async (channel) => {
  const f = fixture(channel, '1.0.0')
  expect(f.updater.channel).toBe(channel)
  expect(f.updater.allowPrerelease).toBe(true)
  expect(f.updater.allowDowngrade).toBe(false)
  for (const version of ['1.1.0-alpha.1', '1.1.0-rc.2', '1.1.0']) {
    f.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: { version } })
    expect(await f.coordinator.check()).toMatchObject({ phase: 'available', version })
    expect(f.updater.channel).toBe(channel)
  }
})

it.each(['nightly', 'stable'] as const)('rejects older, equal and malformed versions on %s', async (channel) => {
  for (const version of ['0.9.0', '1.0.0-rc.1', '1.0.0', 'invalid']) {
    const f = fixture(channel, '1.0.0')
    f.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: { version } })
    expect((await f.coordinator.check()).phase).toBe(version === 'invalid' ? 'error' : 'idle')
    await expect(f.coordinator.download(version)).rejects.toThrow(/no checked update/u)
    await expect(f.coordinator.install(version)).rejects.toThrow(/confirmed target is not ready/u)
    expect(f.downloadUpdate).not.toHaveBeenCalled()
    expect(f.quitAndInstall).not.toHaveBeenCalled()
  }
})


it('retires a downloaded target and rejects its old confirmation after switching', async () => {
  const f = fixture()
  await f.coordinator.check()
  const revision = f.coordinator.revision
  await f.coordinator.download('1.1.0-rc.2')
  const save = vi.fn(async () => {})
  f.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: { version: '1.2.0' } })
  await f.coordinator.switchChannel('stable', save)
  expect(save).toHaveBeenCalledOnce()
  expect(f.coordinator.selectedChannel).toBe('stable')
  expect(f.updater.allowDowngrade).toBe(false)
  expect(f.coordinator.state).toMatchObject({ phase: 'available', version: '1.2.0' })
  await f.coordinator.install('1.1.0-rc.2', revision)
  expect(f.quitAndInstall).not.toHaveBeenCalled()
})

it('leaves the current target intact if saving the choice fails', async () => {
  const f = fixture()
  await f.coordinator.check()
  await f.coordinator.download('1.1.0-rc.2')
  await expect(f.coordinator.switchChannel('stable', () => Promise.reject(new Error('read only')))).rejects.toThrow('read only')
  expect(f.coordinator.selectedChannel).toBe('nightly')
  expect(f.coordinator.state.phase).toBe('ready')
  await f.coordinator.install('1.1.0-rc.2')
  expect(f.quitAndInstall).toHaveBeenCalledOnce()
})

it('discards a check result that belongs to the previous channel', async () => {
  const f = fixture()
  const started = Promise.withResolvers<undefined>()
  const checked = Promise.withResolvers<{ isUpdateAvailable: boolean; updateInfo: { version: string } }>()
  f.checkForUpdates.mockImplementationOnce(() => { started.resolve(undefined); return checked.promise })
  const checking = f.coordinator.check()
  await started.promise
  const saved = Promise.withResolvers<undefined>()
  const switching = f.coordinator.switchChannel('stable', async () => { saved.resolve(undefined) })
  await saved.promise
  f.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: { version: '1.2.0' } })
  checked.resolve({ isUpdateAvailable: true, updateInfo: { version: '9.0.0-alpha.1' } })
  await Promise.all([checking, switching])
  expect(f.states.some(state => state.version === '9.0.0-alpha.1')).toBe(false)
  expect(f.coordinator.state).toMatchObject({ phase: 'available', version: '1.2.0' })
})

it('does not check or install while startup channel configuration is invalid', async () => {
  const f = fixture()
  f.coordinator.suspendConfiguration('/settings.json')
  expect(f.coordinator.configurationFailure).toBe('startup')
  await f.coordinator.check(true)
  await f.coordinator.download('1.1.0-rc.2')
  expect(f.checkForUpdates).not.toHaveBeenCalled()
  expect(f.downloadUpdate).not.toHaveBeenCalled()
  expect(f.coordinator.state).toMatchObject({ phase: 'error', failedOperation: 'configuration' })
  await f.coordinator.switchChannel('nightly', async () => {})
  expect(f.coordinator.state.phase).toBe('available')
  expect(f.coordinator.configurationFailure).toBeUndefined()
})


it('waits for a cancelled download before checking the new channel and ignores late progress', async () => {
  const f = fixture()
  const entered = Promise.withResolvers<undefined>()
  const finished = Promise.withResolvers<string[]>()
  f.downloadUpdate.mockImplementationOnce(async () => { entered.resolve(undefined); return finished.promise })
  await f.coordinator.check()
  const downloading = f.coordinator.download('1.1.0-rc.2')
  await entered.promise
  const persisted = Promise.withResolvers<undefined>()
  const switching = f.coordinator.switchChannel('stable', async () => { persisted.resolve(undefined) })
  await persisted.promise
  await Promise.resolve()
  const count = f.states.length
  f.events.emit('download-progress', { percent: 99 })
  f.events.emit('update-downloaded', { version: '1.1.0-rc.2' })
  expect(f.states).toHaveLength(count)
  expect(f.checkForUpdates).toHaveBeenCalledTimes(1)
  f.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: { version: '1.2.0' } })
  finished.resolve([])
  await Promise.all([downloading, switching])
  expect(f.coordinator.state).toEqual({ phase: 'available', version: '1.2.0' })
  expect(f.downloadResult).not.toHaveBeenCalled()
  expect(f.updater.allowDowngrade).toBe(false)
})

it('rejects a channel switch during installation preparation without persisting it', async () => {
  const f = fixture()
  await f.coordinator.check()
  await f.coordinator.download('1.1.0-rc.2')
  const preparation = Promise.withResolvers<boolean>()
  f.beforeRestart.mockReturnValueOnce(preparation.promise)
  const installing = f.coordinator.install('1.1.0-rc.2')
  const save = vi.fn(async () => {})
  await expect(f.coordinator.switchChannel('stable', save)).rejects.toThrow('installation is in progress')
  expect(save).not.toHaveBeenCalled()
  preparation.resolve(false)
  await installing
  expect(f.coordinator.state.phase).toBe('ready')
})


it('does not accept a channel switch after installer handoff even if a later error is reported', async () => {
  const f = fixture()
  await f.coordinator.check()
  await f.coordinator.download('1.1.0-rc.2')
  await f.coordinator.install('1.1.0-rc.2')
  f.events.emit('error', new Error('native updater failed after handoff'))
  expect(f.coordinator.state.phase).toBe('error')
  const save = vi.fn(async () => {})
  await expect(f.coordinator.switchChannel('stable', save)).rejects.toThrow('installation is in progress')
  expect(save).not.toHaveBeenCalled()
})

it('suspends updates if retiring a downloaded target fails and recovers on a later switch', async () => {
  const discard = vi.fn().mockRejectedValueOnce(new Error('native target busy')).mockResolvedValueOnce(undefined)
  const f = fixture('nightly', '1.1.0-alpha.1', discard)
  await f.coordinator.check()
  await f.coordinator.download('1.1.0-rc.2')
  await expect(f.coordinator.switchChannel('stable', async () => {})).rejects.toThrow('native target busy')
  expect(f.coordinator.configurationFailure).toBe('cleanup')
  expect(f.coordinator.state).toMatchObject({ phase: 'error', failedOperation: 'configuration' })
  const checks = f.checkForUpdates.mock.calls.length
  await f.coordinator.check(true)
  await expect(f.coordinator.install('1.1.0-rc.2')).rejects.toThrow('channel selection is not ready')
  expect(f.checkForUpdates).toHaveBeenCalledTimes(checks)
  expect(f.quitAndInstall).not.toHaveBeenCalled()
  await f.coordinator.switchChannel('stable', async () => {})
  expect(f.coordinator.configurationFailure).toBeUndefined()
})


it.each(['idle', 'downloading', 'ready'] as const)('preserves %s when the current channel is selected again', async (phase) => {
  const f = fixture()
  const save = vi.fn(async () => {})
  const pending = Promise.withResolvers<string[]>()
  const started = Promise.withResolvers<undefined>()
  let downloading: Promise<DesktopUpdateState> | undefined
  if (phase !== 'idle') {
    await f.coordinator.check()
    if (phase === 'downloading') f.downloadUpdate.mockImplementationOnce(() => { started.resolve(undefined); return pending.promise })
    downloading = f.coordinator.download('1.1.0-rc.2')
    if (phase === 'ready') await downloading
    else await started.promise
  }
  const before = f.coordinator.state
  const revision = f.coordinator.revision
  const checks = f.checkForUpdates.mock.calls.length
  try {
    expect(await f.coordinator.switchChannel('nightly', save)).toBe('unchanged')
    expect(save).not.toHaveBeenCalled()
    expect(f.coordinator.state).toBe(before)
    expect(f.coordinator.revision).toBe(revision)
    expect(f.checkForUpdates).toHaveBeenCalledTimes(checks)
  } finally {
    pending.resolve(['verified-package'])
    await downloading
  }
})

it.each([
  ['ENOSPC', 'space'], ['EACCES', 'permission'], ['EPERM', 'permission'], ['EROFS', 'permission'], ['EBUSY', 'busy'],
] as const)('reports the current %s download failure without attributing it to cleanup', async (code, kind) => {
  const f = fixture()
  await f.coordinator.check()
  f.downloadUpdate.mockRejectedValueOnce(Object.assign(new Error('write failed'), {
    code, path: '/cache/new.zip', dest: '/cache/pending/new.zip',
  }))
  const state = await f.coordinator.download('1.1.0-rc.2')
  expect(state).toMatchObject({ phase: 'error', failedOperation: 'download', downloadFailure: kind,
    technicalDetails: `${code}\nwrite failed\n/cache/new.zip\n/cache/pending/new.zip` })
  await expect(f.coordinator.install('1.1.0-rc.2')).rejects.toThrow('not ready')
  expect((await f.coordinator.download('1.1.0-rc.2')).phase).toBe('ready')
  expect(f.coordinator.state.downloadFailure).toBeUndefined()
})

it('does not diagnose a filesystem cause from error wording alone', async () => {
  const f = fixture()
  await f.coordinator.check()
  f.downloadUpdate.mockRejectedValueOnce(new Error('ENOSPC or EACCES in a remote response'))
  expect((await f.coordinator.download('1.1.0-rc.2')).downloadFailure).toBeUndefined()
})

it.each(['latest', 'stable'] as const)('retains the explicitly sealed %s feed across channel changes', async (feed) => {
  const source = { provider: 'generic' as const, url: 'https://sealed.example.com/', channel: feed }
  const f = fixture('stable', [source])
  f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: { version: '1.2.0' } })
  expect(f.updater.channel).toBe(feed)
  await f.coordinator.switchChannel('nightly', async () => {})
  expect(f.updater.channel).toBe('nightly')
  await f.coordinator.switchChannel('stable', async () => {})
  expect(f.updater.channel).toBe(feed)
  expect(f.setFeedURL).toHaveBeenLastCalledWith(source)
})

it('uses explicit legacy manifest evidence for a single-source latest feed before and after switching', async () => {
  const f = fixture('stable', [], false, 'darwin', { legacyStableFeed: 'latest' })
  f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: { version: '1.2.0' } })
  expect(f.updater.channel).toBe('latest')
  await f.coordinator.switchChannel('nightly', async () => {})
  expect(f.updater.channel).toBe('nightly')
  await f.coordinator.switchChannel('stable', async () => {})
  expect(f.updater.channel).toBe('latest')
})
