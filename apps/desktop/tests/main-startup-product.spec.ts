// Product-owned Desktop startup cases: product home and media environment, window identity,
// guarded shell publications, and native recovery actions. The Electron shell lifecycle suite
// kept from upstream lives in `main-startup.spec.ts`.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DesktopHostProcess } from '../src/host-process.ts'
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { delimiter, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import type { MessageBoxOptions, NotificationConstructorOptions } from 'electron'
import { DESKTOP_IPC } from '../src/ipc.ts'
import { en } from '../src/locale.ts'
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'

vi.mock('node:os', async importOriginal => ({
  ...await importOriginal<typeof import('node:os')>(),
  homedir: () => join(harness.appRoot, 'synthetic-user'),
}))

const harness = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  const { tmpdir } = await import('node:os')
  const { mkdtempSync, writeFileSync } = await import('node:fs')
  const paths = await import('node:path')
  // The shell reads its own package.json from the application path; keep it in the OS temp directory
  // so a test run never writes into the repository.
  const appRoot = mkdtempSync(paths.join(tmpdir(), 'dsh-desktop-test-app-'))
  writeFileSync(paths.join(appRoot, 'package.json'), '{"name":"dsh-desktop-test","version":"1.0.0","dshDesktopAppId":"com.muse.qa.test"}\n')
  writeFileSync(paths.join(appRoot, 'muse-product.json'), '{"version":"1.0.0-beta.1"}\n')
  function deferred() {
    let resolve!: () => void
    let reject!: (error: Error) => void
    const promise = new Promise<void>((accept, decline) => { resolve = accept; reject = decline })
    return { promise, resolve, reject }
  }
  const windows: FakeWindow[] = []
  const hosts: FakeHost[] = []
  const notifications: FakeNotification[] = []
  let focusedWindow: FakeWindow | null = null
  const setFocusedWindow = (window: FakeWindow | null): void => { focusedWindow = window }
  const mutations: unknown[] = []
  const listeners = new Map<string, (event: unknown, ...args: unknown[]) => void>()
  const handlers = new Map<string, (event: { senderFrame: { url: string } }, ...args: unknown[]) => unknown>()
  let pluginsEnabled = false
  let resets = 0
  let managerConstructions = 0
  let preparing = deferred()
  let prepared = deferred()
  let hostStarted = deferred()
  let errorPublished = deferred()
  let dialogShown = deferred()
  let quitCompleted = deferred()
  let welcomeState = { loggedIn: false, hasApiKey: true, writable: true, localePreference: null as string | null }
  let updatePublish: ((state: { phase: string; percent?: number }) => unknown) | undefined
  class FakeWindow extends EventEmitter {
    destroyed = false
    contentsDestroyed = false
    readonly urls: string[] = []
    readonly shown = deferred()
    readonly webContents = Object.assign(new EventEmitter(), {
      id: 1,
      mainFrame: { url: '' },
      setWindowOpenHandler: vi.fn(),
      openDevTools: vi.fn(),
      insertCSS: vi.fn(async () => 'inserted'),
      removeInsertedCSS: vi.fn(async () => {}),
      setIgnoreMenuShortcuts: vi.fn(),
      sendInputEvent: vi.fn(),
      focus: vi.fn(),
      isFocused: () => true,
      getZoomFactor: () => 1,
      getURL: () => this.urls.at(-1) ?? '',
      isLoadingMainFrame: vi.fn(() => false),
      isDestroyed: () => this.contentsDestroyed,
      send: vi.fn((channel: string, state: { phase?: string }) => {
        if (this.contentsDestroyed || this.destroyed) throw new TypeError('Object has been destroyed')
        if (channel === 'dsh-desktop:backend-state' && state.phase === 'error') errorPublished.resolve()
      }),
    })
    readonly show = vi.fn(() => { this.visible = true; this.shown.resolve() })
    readonly showInactive = vi.fn(() => { this.visible = true; this.shown.resolve() })
    readonly setSize = vi.fn()
    readonly setTitle = vi.fn()
    readonly focus = vi.fn(() => {
      setFocusedWindow(this)
      this.emit('focus')
      app.emit('browser-window-focus', {}, this)
    })
    readonly restore = vi.fn(() => { this.minimized = false; this.emit('restore') })
    visible = true
    readonly hide = vi.fn(() => { this.visible = false })
    readonly getBounds = vi.fn(() => ({ x: 0, y: 0, width: 1280, height: 820 }))
    readonly isVisible = vi.fn(() => this.visible)
    readonly isFullScreen = vi.fn(() => false)
    readonly setFullScreen = vi.fn()
    readonly setBounds = vi.fn()
    readonly setMinimumSize = vi.fn()
    readonly setBackgroundColor = vi.fn()
    readonly setTitleBarOverlay = vi.fn()
    readonly setVibrancy = vi.fn()
    readonly moveTop = vi.fn()
    constructor(readonly options: { show: boolean } & Record<string, unknown>) { super(); windows.push(this) }
    isDestroyed() { return this.destroyed }
    isFocused() { return focusedWindow === this }
    minimized = false
    isMinimized() { return this.minimized }
    async loadURL(url: string) {
      this.urls.push(url)
      this.webContents.mainFrame.url = url
    }
    async loadFile(file: string) { this.urls.push(file) }
    static getAllWindows() { return windows.filter(window => !window.destroyed) }
    static getFocusedWindow() { return focusedWindow }
    destroy() { this.destroyed = true; this.emit('closed') }
    close() {
      const event = { preventDefault: vi.fn() }
      this.emit('close', event)
      if (event.preventDefault.mock.calls.length === 0) this.destroy()
    }
  }
  class FakeNotification extends EventEmitter {
    static isSupported() { return true }
    readonly show = vi.fn()
    readonly close = vi.fn(() => { this.emit('close') })
    constructor(readonly options: NotificationConstructorOptions) { super(); notifications.push(this) }
  }
  class FakeHost {
    readonly ready = deferred()
    readonly exited = deferred()
    readonly stopping = deferred()
    readonly inspectQuit = vi.fn(async () => ({ activeTasks: false, scheduledTasks: false }))
    readonly start = vi.fn(async () => {
      hostStarted.resolve()
      await this.ready.promise
      return { url: 'http://127.0.0.1:9/', injections: [] }
    })
    readonly stop = vi.fn(() => {
      this.stopping.resolve()
      this.ready.reject(new Error('child stopped'))
      return this.exited.promise
    })
    constructor(
      readonly node: string, readonly runtime: string, readonly profile: string,
      readonly inspectPort?: number, readonly environment?: NodeJS.ProcessEnv,
      readonly onFailure?: (error: Error) => void, readonly primaryRuntime?: string,
      readonly packageManager?: { pnpm: string; nodeBin: string },
      readonly onPlatformSession?: (session: unknown) => void,
      readonly onAttentionSound?: (kind: 'complete' | 'question') => void,
      readonly onDouyinRequest?: ConstructorParameters<typeof DesktopHostProcess>[10],
      readonly onDouyinDisconnect?: ConstructorParameters<typeof DesktopHostProcess>[11],
      readonly onDouyinDataRequest?: ConstructorParameters<typeof DesktopHostProcess>[12],
      readonly onComputerUseState?: ConstructorParameters<typeof DesktopHostProcess>[13],
      readonly onPluginOperation?: ConstructorParameters<typeof DesktopHostProcess>[14],
    ) { hosts.push(this) }
  }
  const app = Object.assign(new EventEmitter(), {
    isPackaged: true,
    name: 'Desktop test',
    whenReady: () => Promise.resolve(),
    getLocale: () => 'en-US',
    getVersion: () => '1.0.0',
    getAppPath: () => appRoot,
    getPath: (name: string) => paths.join(appRoot, name),
    setAppLogsPath: vi.fn(),
    setAppUserModelId: vi.fn(),
    // The shell claims the product's Electron identity before it reads any path,
    // so the double has to answer the calls that carries.
    setName: vi.fn(),
    setPath: vi.fn(),
    commandLine: { hasSwitch: () => true, getSwitchValue: () => paths.join(appRoot, 'userData') },
    getPreferredSystemLanguages: () => ['en-US'],
    requestSingleInstanceLock: () => true,
    focus: vi.fn(),
    setAboutPanelOptions: vi.fn(),
    setAsDefaultProtocolClient: vi.fn(() => true),
    exit: vi.fn(),
    relaunch: vi.fn(),
    quit: vi.fn(() => {
      const event = { preventDefault: vi.fn() }
      app.emit('before-quit', event)
      if (event.preventDefault.mock.calls.length === 0) quitCompleted.resolve()
    }),
  })
  const disableAllPlugins = vi.fn(async () => {
    pluginsEnabled = false
    return 'desktop-test-profile/cordis.patch.yml.bak-1'
  })
  // Primary Windows windows follow `updated` appearance events and remove their listener when closed.
  const nativeTheme = Object.assign(new EventEmitter(), { shouldUseDarkColors: false, themeSource: 'system' })
  return {
    windows, hosts, notifications, mutations, listeners, handlers, app, appRoot, FakeWindow, FakeHost, FakeNotification, disableAllPlugins,
    setFocusedWindow, nativeTheme,
    dialog: { showErrorBox: vi.fn(), showMessageBox: vi.fn() },
    menu: { setApplicationMenu: vi.fn(), buildFromTemplate: vi.fn() },
    openExternal: vi.fn(async () => {}),
    clipboard: { writeText: vi.fn(), readText: vi.fn(() => '') },
    nativeImage: { createFromPath: vi.fn(() => ({ isEmpty: () => true })) },
    net: { fetch: vi.fn(async () => new Response('', { status: 200 })) },
    powerMonitor: new EventEmitter(),
    session: {
      defaultSession: {
        on: vi.fn(),
        cookies: { get: vi.fn(async () => []) },
        webRequest: { onBeforeSendHeaders: vi.fn(), onHeadersReceived: vi.fn() },
        setPermissionRequestHandler: vi.fn(),
        setPermissionCheckHandler: vi.fn(),
        closeAllConnections: vi.fn(async () => {}),
      },
    },
    applyRelease: vi.fn(() => { preparing.resolve(); return prepared.promise }),
    assertProfileRuntime: vi.fn(),
    canRecoverProfile: vi.fn(() => true),
    get preparing() { return preparing }, get prepared() { return prepared },
    get hostStarted() { return hostStarted },
    get errorPublished() { return errorPublished }, get dialogShown() { return dialogShown },
    get quitCompleted() { return quitCompleted },
    nextHostStart() { hostStarted = deferred(); return hostStarted.promise },
    noteReset() { resets += 1 },
    get resets() { return resets },
    countManager() { managerConstructions += 1 },
    get managerConstructions() { return managerConstructions },
    get pluginsEnabled() { return pluginsEnabled },
    set pluginsEnabled(value: boolean) { pluginsEnabled = value },
    get welcomeState() { return welcomeState },
    set welcomeState(value: { loggedIn: boolean; hasApiKey: boolean; writable: boolean; localePreference: string | null }) {
      welcomeState = value
    },
    set updatePublish(value: (state: { phase: string; percent?: number }) => unknown) { updatePublish = value },
    get updatePublish(): (state: { phase: string; percent?: number }) => unknown {
      if (updatePublish === undefined) throw new Error('desktop update coordinator was not constructed')
      return updatePublish
    },
    reset() {
      windows.length = 0; hosts.length = 0; notifications.length = 0; mutations.length = 0
      focusedWindow = null
      listeners.clear(); handlers.clear(); app.removeAllListeners()
      nativeTheme.removeAllListeners()
      nativeTheme.themeSource = 'system'; nativeTheme.shouldUseDarkColors = false
      app.isPackaged = true
      pluginsEnabled = false
      resets = 0
      managerConstructions = 0
      welcomeState = { loggedIn: false, hasApiKey: true, writable: true, localePreference: null }
      updatePublish = undefined
      preparing = deferred(); prepared = deferred(); hostStarted = deferred()
      errorPublished = deferred(); dialogShown = deferred(); quitCompleted = deferred()
    },
  }
})

vi.mock('electron', () => ({
  app: harness.app,
  BrowserWindow: harness.FakeWindow,
  Notification: harness.FakeNotification,
  clipboard: harness.clipboard,
  dialog: harness.dialog,
  ipcMain: {
    handle: (channel: string, handler: (event: { senderFrame: { url: string } }, ...args: unknown[]) => unknown) => {
      harness.handlers.set(channel, handler)
    },
    on: (channel: string, listener: (event: unknown, ...args: unknown[]) => void) => {
      harness.listeners.set(channel, listener)
    },
    removeHandler: vi.fn(),
  },
  Menu: harness.menu,
  nativeImage: harness.nativeImage,
  nativeTheme: harness.nativeTheme,
  net: harness.net,
  powerMonitor: harness.powerMonitor,
  session: harness.session,
  shell: { openExternal: harness.openExternal, beep: vi.fn() },
  Tray: class {
    readonly setToolTip = vi.fn()
    readonly setContextMenu = vi.fn()
    readonly setImage = vi.fn()
    readonly popUpContextMenu = vi.fn()
    readonly destroy = vi.fn()
    on = vi.fn()
    relabel = vi.fn()
  },
  protocol: { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn() },
}))
// Crash-report persistence has its own spec; here it must resolve inside microtasks so the native
// recovery dialog never outlives the test that opened it.
vi.mock('../src/crash-report.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/crash-report.ts')>(),
  pruneCrashReports: vi.fn(async () => {}),
  writeCrashReport: vi.fn(async () => 'desktop-test-logs/crash-test.log'),
}))
// The Windows tray acknowledgement is covered by its own spec; window close hides immediately here.
vi.mock('../src/background-notice.ts', () => ({
  DesktopBackgroundNotice: class {
    readonly close = vi.fn((hide: () => void) => { hide() })
    readonly dispose = vi.fn()
  },
}))
vi.mock('../src/welcome-backend.ts', () => ({
  connectDesktopWelcome: async () => ({
    read: async () => harness.welcomeState,
    readLocalePreference: async () => null,
    analyticsEnabled: async () => false,
    save: async () => ({ ok: true }),
    account: {
      watch: () => () => {},
      state: async () => ({ status: 'signed-out', attempt: null }),
      start: async () => { throw new Error('desktop welcome: sign-in is unavailable in this spec') },
      cancel: async () => undefined,
    },
  }),
}))
vi.mock('../src/paths.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/paths.ts')>()
  return { ...original, resolveDesktopPaths: (): ReturnType<typeof original.resolveDesktopPaths> => ({
    ...original.resolveDesktopPaths(), profile: 'desktop-test-profile',
  }) }
})
const fanqie = vi.hoisted(() => ({
  prepare: vi.fn<typeof import('../src/fanqie-runtime.ts').prepareDesktopFanqieEnvironment>(),
}))
vi.mock('../src/fanqie-runtime.ts', () => ({ prepareDesktopFanqieEnvironment: fanqie.prepare }))
vi.mock('../src/login-shell-environment.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/login-shell-environment.ts')>(),
  readDesktopLoginShellEnvironment: async (environment: NodeJS.ProcessEnv) => ({ environment, failures: [] }),
}))
// A packaged start writes the muse launcher into the product home, which in these tests is the real user home or a
// relative folder.
vi.mock('../src/muse-command.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/muse-command.ts')>(),
  writeMuseCommand: vi.fn(async () => true),
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>()
  return { ...original, readFile: vi.fn((path: Parameters<typeof original.readFile>[0], encoding?: 'utf8') => {
    if (path === join(harness.appRoot, 'package.json')) {
      return Promise.resolve(JSON.stringify({ name: 'dsh-desktop-test', version: '1.0.0', dshDesktopAppId: 'com.muse.qa.test' }))
    }
    return encoding === undefined ? original.readFile(path) : original.readFile(path, encoding)
  }) }
})
vi.mock('../src/project-manager.ts', () => ({
  DesktopProjectManager: class {
    constructor() { harness.countManager() }
    readonly applyRelease = harness.applyRelease
    readonly assertProfileRuntime = harness.assertProfileRuntime
    readonly disableAllPlugins = harness.disableAllPlugins
    canRecoverProfile = harness.canRecoverProfile
    async mutate(mutation: unknown, hooks: { beforeChange(): Promise<void>; afterChange(): Promise<void> }) {
      harness.mutations.push(mutation)
      await hooks.beforeChange()
      harness.pluginsEnabled = false
      await hooks.afterChange()
    }
    async resetConfiguration(hooks: { beforeChange(): Promise<void>; afterChange(): Promise<void> }) {
      harness.noteReset()
      await this.mutate(undefined, hooks)
    }
  },
}))
vi.mock('../src/host-process.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/host-process.ts')>(),
  DesktopHostProcess: harness.FakeHost,
}))
vi.mock('../src/web-document.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/web-document.ts')>(),
  serveWebDocument: vi.fn(async () => new Response('<html></html>', { status: 200 })),
  authenticateWebHost: vi.fn(async () => 'session=test'),
  forwardWebRequest: vi.fn(async () => new Response('', { status: 200 })),
}))
// The boot scene has its own spec; product startup runs without it.
vi.mock('../src/boot-scene.ts', () => ({ DesktopBootScene: class {
  readonly isOpen = false
  show() { return Promise.resolve(false) }
  complete() {}
  land() { return Promise.resolve() }
  close() {}
  dispose() {}
} }))
vi.mock('../src/update-coordinator.ts', () => ({
  DesktopUpdateCoordinator: class {
    state: { phase: string; version?: string } = { phase: 'idle' }
    constructor(publish: (state: { phase: string; percent?: number }) => unknown) { harness.updatePublish = publish }
    readonly check = vi.fn(async () => this.state)
    readonly download = vi.fn(async (version: string) => ({ phase: 'ready', version }))
    readonly install = vi.fn(async (version: string) => {
      this.state = { phase: 'ready', version }
      return this.state
    })
    readonly dispose = vi.fn()
  },
}))

type FakeWindowInstance = (typeof harness.windows)[number]

function invoke(channel: string, ...args: unknown[]): unknown {
  const handler = harness.handlers.get(channel)
  if (handler === undefined) throw new Error(`missing handler ${channel}`)
  return handler({ senderFrame: { url: 'dsh-app://shell/plugin-manager.html' } }, ...args)
}

/** Answer the native recovery dialog with one of its buttons. */
function answerRecovery(response: number): void {
  harness.dialog.showMessageBox.mockImplementation((options: { title?: string }) => {
    if (options.title === en.startupFailed) harness.dialogShown.resolve()
    return Promise.resolve({ response, checkboxChecked: false })
  })
}

/** Let the merged startup settle across the awaits that follow one resolved Host readiness. */
async function flushMicrotasks(): Promise<void> {
  for (let pass = 0; pass < 32; pass += 1) await Promise.resolve()
}

/** Prepare the profile, start the single Host, and wait for the first visible workspace window. */
async function reachWorkspace(): Promise<FakeWindowInstance> {
  await vi.waitFor(() => {
    const errors = vi.mocked(console.error).mock.calls
    if (errors.length > 0) throw errors[0]![0]
    expect(harness.applyRelease).toHaveBeenCalled()
  })
  await harness.preparing.promise
  harness.prepared.resolve()
  await harness.hostStarted.promise
  const window = harness.windows[0]!
  harness.hosts[0]!.ready.resolve()
  await window.shown.promise
  return window
}

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  vi.useFakeTimers()
  harness.reset()
  fanqie.prepare.mockReset().mockResolvedValue({})
  // The native recovery dialog stays open until the test chooses an action; every other dialog
  // (quit confirmation, update prompts) answers as cancelled.
  harness.dialog.showMessageBox.mockReset()
  harness.dialog.showMessageBox.mockImplementation((options: { title?: string }) => {
    if (options.title !== en.startupFailed) return Promise.resolve({ response: 1, checkboxChecked: false })
    harness.dialogShown.resolve()
    return new Promise(() => {})
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.stubEnv('DSH_DESKTOP_PNPM_ENTRY', 'test-pnpm')
  vi.stubEnv('DSH_CLIENT_VERSION', '0.2.2-rc.1')
  vi.stubEnv('DSH_CLIENT_PRODUCT_VERSION', '1.2.3')
  vi.stubEnv('DSH_CLIENT_COMMIT_HASH', 'abcdef0')
  vi.stubEnv('DSH_DESKTOP_DSH_DIR', 'test-runtime')
  vi.stubEnv('DSH_DESKTOP_PRIMARY_RUNTIME_DIR', 'test-primary-runtime')
  vi.stubGlobal('process', { ...process, resourcesPath: 'desktop-test-resources' })
  vi.stubEnv('DSH_DESKTOP_HOST_INSPECT_PORT', undefined)
  vi.stubEnv('DSH_HOME', 'upstream-dsh-home')
  vi.stubEnv('MUSE_MED_HOME', undefined)
  for (const name of ['PATH', 'Path', 'PYTHONHOME', 'PYTHONPATH', 'PYTHONDONTWRITEBYTECODE', 'MUSE_HOME',
    'DSH_FFMPEG_PATH', 'DSH_FFPROBE_PATH', 'FFMPEG_PATH', 'FFPROBE_PATH', 'MUSE_WHISPER_MODEL_DIR', 'MUSE_BGM_RUNTIME_DIR', 'MUSE_FONTS_DIR',
    'MUSE_FONT_FAMILY', 'MUSE_SUBTITLE_FONT_FAMILY', 'MUSE_WATERMARK_FONT_FAMILY', 'MUSE_DEFAULT_ENDING_EFFECT_FIT',
    'MUSE_DEFAULT_SUBTITLE_VISUAL', 'MUSE_LANDSCAPE_SUBTITLE_VISUAL', 'MUSE_FORCE_SUBTITLE_VISUAL', 'MUSE_NORMALIZE_SUBTITLE_TEXT']) {
    vi.stubEnv(name, process.env[name])
  }
})

afterAll(() => { rmSync(harness.appRoot, { recursive: true, force: true }) })

afterEach(async () => {
  harness.prepared.resolve()
  for (const host of harness.hosts) { host.ready.resolve(); host.exited.resolve() }
  harness.app.quit()
  // The quit decides asynchronously; a Host that starts meanwhile must still be released.
  await vi.advanceTimersByTimeAsync(0)
  for (const host of harness.hosts) { host.ready.resolve(); host.exited.resolve() }
  await harness.quitCompleted.promise
  harness.powerMonitor.removeAllListeners()
  vi.restoreAllMocks()
  harness.canRecoverProfile.mockReturnValue(true)
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('desktop main startup', () => {
  it('offers retained upgrade reports on the welcome window before entering the workspace', async () => {
    vi.stubGlobal('process', { ...process, platform: 'win32' })
    vi.stubEnv('LOCALAPPDATA', harness.appRoot)
    harness.welcomeState = { loggedIn: false, hasApiKey: false, writable: true, localePreference: null }
    vi.doMock('../src/product-identity.ts', async importOriginal => ({
      ...await importOriginal<typeof import('../src/product-identity.ts')>(), DESKTOP_PRIMARY_ACCOUNT: 'test-welcome',
    }))
    try {
      const { UpgradeBackupNotice } = await import('../src/upgrade-backup-notice.ts')
      const show = vi.spyOn(UpgradeBackupNotice.prototype, 'show').mockResolvedValue()
      await import('../src/main.ts')
      await vi.waitFor(() => { expect(harness.applyRelease).toHaveBeenCalled() })
      await harness.preparing.promise
      harness.prepared.resolve()
      await harness.hostStarted.promise
      harness.hosts[0]!.ready.resolve()
      await vi.waitFor(() => { expect(harness.windows.some(window => window.urls.some(url => url.endsWith('welcome.html')))).toBe(true) })
      await vi.waitFor(() => { expect(show).toHaveBeenCalled() })
      const welcome = harness.windows.find(window => window.urls.some(url => url.endsWith('welcome.html')))
      expect(welcome?.isVisible()).toBe(true)
      expect(harness.windows[0]?.isVisible()).toBe(false)
    } finally { vi.doUnmock('../src/product-identity.ts') }
  })

  it('leaves retired native plugin-management and configuration-reset channels unavailable', async () => {
    await import('../src/main.ts')
    await reachWorkspace()
    for (const name of ['plugins-catalog', 'plugins-list', 'plugins-add', 'plugins-remove', 'plugins-update',
      'plugins-toggle', 'plugins-disable-all', 'configuration-reset', 'locale-get']) {
      const channel = `dsh-desktop:${name}`
      expect(Object.values(DESKTOP_IPC)).not.toContain(channel)
      expect(harness.handlers.has(channel)).toBe(false)
    }
  })

  it.each([
    ['win32', true],
    ['win32', false],
    ['darwin', true],
    ['linux', true],
  ] as const)('uses the existing packaged AppID for Windows native notifications (platform=%s, packaged=%s)', async (platform, packaged) => {
    vi.stubGlobal('process', { ...process, platform })
    harness.app.isPackaged = packaged
    if (!packaged) vi.stubEnv('MUSE_HOME', join(harness.appRoot, 'dev-home'))
    await import('../src/main.ts')
    await reachWorkspace()
    expect(harness.hosts[0]!.environment).toMatchObject({
      DSH_CLIENT_VERSION: '0.2.2-rc.1', DSH_CLIENT_PRODUCT_VERSION: '1.2.3',
    })
    if (platform === 'win32' && packaged) {
      expect(harness.app.setAppUserModelId).toHaveBeenCalledExactlyOnceWith('com.muse.qa.test')
    } else {
      expect(harness.app.setAppUserModelId).not.toHaveBeenCalled()
    }
  })

  it('shows a background completion notification from the live Host callback while preserving audio', async () => {
    await import('../src/main.ts')
    const window = await reachWorkspace()
    harness.setFocusedWindow(null)
    window.webContents.send.mockClear()
    harness.hosts[0]!.onAttentionSound!('complete')
    expect(harness.notifications).toHaveLength(1)
    expect(harness.notifications[0]!.show).toHaveBeenCalledOnce()
    expect(harness.notifications[0]!.options).toMatchObject({ silent: true })
    expect(window.webContents.send).toHaveBeenCalledExactlyOnceWith(DESKTOP_IPC.attentionSound, 'complete')
  })

  it('keeps question cues audible without creating a completion notification', async () => {
    await import('../src/main.ts')
    const window = await reachWorkspace()
    harness.setFocusedWindow(null)
    window.webContents.send.mockClear()
    harness.hosts[0]!.onAttentionSound!('question')
    expect(harness.notifications).toEqual([])
    expect(window.webContents.send).toHaveBeenCalledExactlyOnceWith(DESKTOP_IPC.attentionSound, 'question')
  })

  it.each(['main', 'another Muse window'] as const)('withholds completion notifications while %s has focus', async (focused) => {
    await import('../src/main.ts')
    const window = await reachWorkspace()
    harness.setFocusedWindow(focused === 'main' ? window : new harness.FakeWindow({ show: true }))
    window.webContents.send.mockClear()
    harness.hosts[0]!.onAttentionSound!('complete')
    expect(harness.notifications).toEqual([])
    expect(window.webContents.send).toHaveBeenCalledExactlyOnceWith(DESKTOP_IPC.attentionSound, 'complete')
  })

  it.each(['hidden', 'minimized'] as const)('notifies completion while %s without showing or focusing Muse', async (state) => {
    await import('../src/main.ts')
    const window = await reachWorkspace()
    harness.setFocusedWindow(null)
    window.visible = state !== 'hidden'
    window.minimized = state === 'minimized'
    window.show.mockClear()
    window.restore.mockClear()
    window.focus.mockClear()
    harness.hosts[0]!.onAttentionSound!('complete')
    expect(harness.notifications).toHaveLength(1)
    expect(harness.notifications[0]!.show).toHaveBeenCalledOnce()
    expect(window.show).not.toHaveBeenCalled()
    expect(window.restore).not.toHaveBeenCalled()
    expect(window.focus).not.toHaveBeenCalled()
  })

  it.each(['hidden', 'minimized'] as const)('notifies %s completion despite a cached focus window', async (state) => {
    await import('../src/main.ts')
    const window = await reachWorkspace()
    harness.setFocusedWindow(window)
    window.visible = state !== 'hidden'
    window.minimized = state === 'minimized'
    window.focus.mockClear()
    harness.hosts[0]!.onAttentionSound!('complete')
    expect(harness.notifications).toHaveLength(1)
    const notice = harness.notifications[0]!
    harness.app.emit('browser-window-focus', {}, window)
    expect(notice.close).not.toHaveBeenCalled()
    expect(window.focus).not.toHaveBeenCalled()
    notice.emit('click')
    expect(window.focus).toHaveBeenCalledOnce()
    expect(notice.close).toHaveBeenCalledOnce()
  })

  it('returns to Muse through the primary window focus action only after a notification click', async () => {
    await import('../src/main.ts')
    const window = await reachWorkspace()
    harness.setFocusedWindow(null)
    window.visible = false
    window.minimized = true
    window.show.mockClear()
    window.restore.mockClear()
    window.focus.mockClear()
    harness.hosts[0]!.onAttentionSound!('complete')
    const notice = harness.notifications[0]!
    expect(notice).toBeDefined()
    expect(window.show).not.toHaveBeenCalled()
    notice.emit('click')
    expect(notice.close).toHaveBeenCalledOnce()
    expect(window.restore).toHaveBeenCalledOnce()
    expect(window.show).toHaveBeenCalledOnce()
    expect(window.focus).toHaveBeenCalledOnce()
    notice.emit('click')
    expect(window.focus).toHaveBeenCalledOnce()
  })

  it('replaces a completion notification and ignores its retained old click callback', async () => {
    await import('../src/main.ts')
    const window = await reachWorkspace()
    harness.setFocusedWindow(null)
    window.focus.mockClear()
    const cue = harness.hosts[0]!.onAttentionSound!
    cue('complete')
    const previous = harness.notifications[0]!
    expect(previous).toBeDefined()
    const staleClick = previous.listeners('click')[0] as () => void
    expect(staleClick).toBeTypeOf('function')
    cue('complete')
    expect(harness.notifications).toHaveLength(2)
    expect(previous.close).toHaveBeenCalledOnce()
    staleClick()
    expect(window.focus).not.toHaveBeenCalled()
    harness.notifications[1]!.emit('click')
    expect(window.focus).toHaveBeenCalledOnce()
  })

  it('clears the completion notification when another Muse window gains focus', async () => {
    await import('../src/main.ts')
    const window = await reachWorkspace()
    harness.setFocusedWindow(null)
    const cue = harness.hosts[0]!.onAttentionSound!
    cue('complete')
    const notice = harness.notifications[0]!
    expect(notice).toBeDefined()
    const staleClick = notice.listeners('click')[0] as () => void
    const plugin = new harness.FakeWindow({ show: true })
    plugin.focus()
    expect(notice.close).toHaveBeenCalledOnce()
    window.focus.mockClear()
    staleClick()
    expect(window.focus).not.toHaveBeenCalled()
    cue('complete')
    expect(harness.notifications).toHaveLength(1)
  })

  it('clears completion on a new main document without clearing for subframes or same-document navigation', async () => {
    await import('../src/main.ts')
    const window = await reachWorkspace()
    harness.setFocusedWindow(null)
    const cue = harness.hosts[0]!.onAttentionSound!
    cue('complete')
    const notice = harness.notifications[0]!
    expect(notice).toBeDefined()
    const staleClick = notice.listeners('click')[0] as () => void
    window.webContents.emit('did-start-navigation', {}, 'https://example.com/', false, false)
    expect(notice.close).not.toHaveBeenCalled()
    window.webContents.emit('did-start-navigation', {}, 'dsh-app://app/#/sessions/next', true, true)
    expect(notice.close).not.toHaveBeenCalled()
    window.webContents.emit('did-start-navigation', {}, 'dsh-app://app/', false, true)
    expect(notice.close).toHaveBeenCalledOnce()
    window.webContents.emit('did-finish-load')
    expect(harness.notifications).toHaveLength(1)
    window.focus.mockClear()
    staleClick()
    expect(window.focus).not.toHaveBeenCalled()
    cue('complete')
    expect(harness.notifications).toHaveLength(2)
  })

  it.each(['window closed', 'renderer crashed'] as const)('clears completion when the %s', async (event) => {
    await import('../src/main.ts')
    const window = await reachWorkspace()
    harness.setFocusedWindow(null)
    harness.hosts[0]!.onAttentionSound!('complete')
    const notice = harness.notifications[0]!
    expect(notice).toBeDefined()
    const staleClick = notice.listeners('click')[0] as () => void
    if (event === 'window closed') window.destroy()
    else window.webContents.emit('render-process-gone', {}, { reason: 'crashed' })
    expect(notice.close).toHaveBeenCalledOnce()
    window.focus.mockClear()
    staleClick()
    expect(window.focus).not.toHaveBeenCalled()
  })

  it('clears completion before Host stop and rejects callbacks from the replaced Host', async () => {
    await import('../src/main.ts')
    const window = await reachWorkspace()
    await flushMicrotasks()
    harness.setFocusedWindow(null)
    const previousHost = harness.hosts[0]!
    previousHost.onAttentionSound!('complete')
    const notice = harness.notifications[0]!
    expect(notice).toBeDefined()
    const staleClick = notice.listeners('click')[0] as () => void
    const started = harness.nextHostStart()
    previousHost.onFailure!(new Error('Host exited unexpectedly'))
    await previousHost.stopping.promise
    expect(notice.close).toHaveBeenCalledOnce()
    window.webContents.send.mockClear()
    previousHost.onAttentionSound!('complete')
    expect(harness.notifications).toHaveLength(1)
    expect(window.webContents.send).not.toHaveBeenCalled()
    previousHost.exited.resolve()
    await harness.errorPublished.promise
    const retry = Promise.resolve(invoke(DESKTOP_IPC.backendRetry))
    await started
    const nextHost = harness.hosts[1]!
    nextHost.ready.resolve()
    await retry
    window.focus.mockClear()
    staleClick()
    expect(window.focus).not.toHaveBeenCalled()
    window.webContents.send.mockClear()
    previousHost.onAttentionSound!('complete')
    expect(harness.notifications).toHaveLength(1)
    expect(window.webContents.send).not.toHaveBeenCalled()
    harness.setFocusedWindow(null)
    nextHost.onAttentionSound!('complete')
    expect(harness.notifications).toHaveLength(2)
    expect(window.webContents.send).toHaveBeenCalledExactlyOnceWith(DESKTOP_IPC.attentionSound, 'complete')
  })

  it('clears completion when the Host fails and rejects its late callbacks', async () => {
    await import('../src/main.ts')
    const window = await reachWorkspace()
    harness.setFocusedWindow(null)
    const host = harness.hosts[0]!
    host.onAttentionSound!('complete')
    const notice = harness.notifications[0]!
    expect(notice).toBeDefined()
    const staleClick = notice.listeners('click')[0] as () => void
    host.onFailure!(new Error('Host exited unexpectedly'))
    await host.stopping.promise
    expect(notice.close).toHaveBeenCalledOnce()
    window.webContents.send.mockClear()
    host.onAttentionSound!('complete')
    expect(harness.notifications).toHaveLength(1)
    expect(window.webContents.send).not.toHaveBeenCalled()
    window.focus.mockClear()
    staleClick()
    expect(window.focus).not.toHaveBeenCalled()
  })

  it('clears completion before shutdown and ignores retained clicks and late Host cues', async () => {
    await import('../src/main.ts')
    const window = await reachWorkspace()
    harness.setFocusedWindow(null)
    const host = harness.hosts[0]!
    host.onAttentionSound!('complete')
    const notice = harness.notifications[0]!
    expect(notice).toBeDefined()
    const staleClick = notice.listeners('click')[0] as () => void
    harness.app.quit()
    await host.stopping.promise
    expect(notice.close).toHaveBeenCalledOnce()
    window.focus.mockClear()
    staleClick()
    expect(window.focus).not.toHaveBeenCalled()
    window.webContents.send.mockClear()
    host.onAttentionSound!('complete')
    expect(harness.notifications).toHaveLength(1)
    expect(window.webContents.send).not.toHaveBeenCalled()
  })

  it('forwards live attention cues to the application while visible, hidden, or minimized', async () => {
    await import('../src/main.ts')
    const window = await reachWorkspace()
    expect(window.options).toMatchObject({ webPreferences: { autoplayPolicy: 'no-user-gesture-required' } })
    const cue = harness.hosts[0]!.onAttentionSound!
    window.webContents.send.mockClear()
    cue('complete')
    window.visible = false
    cue('question')
    window.minimized = true
    window.urls.push('dsh-app://app/#/sessions/current')
    cue('complete')
    window.urls.push('dsh-app://app/index.html?locale=zh#/sessions/current')
    cue('question')
    expect(window.webContents.send.mock.calls).toEqual([
      [DESKTOP_IPC.attentionSound, 'complete'],
      [DESKTOP_IPC.attentionSound, 'question'],
      [DESKTOP_IPC.attentionSound, 'complete'],
      [DESKTOP_IPC.attentionSound, 'question'],
    ])
  })

  it.each(['loading', 'foreign document', 'other application document', 'destroyed contents', 'destroyed window'] as const)(
    'drops attention cues for %s without replaying them on the next load', async (condition) => {
      await import('../src/main.ts')
      const window = await reachWorkspace()
      const cue = harness.hosts[0]!.onAttentionSound!
      window.webContents.send.mockClear()
      if (condition === 'loading') window.webContents.isLoadingMainFrame.mockReturnValue(true)
      if (condition === 'foreign document') window.urls.push('https://example.com/')
      if (condition === 'other application document') window.urls.push('dsh-app://app/other.html')
      if (condition === 'destroyed contents') window.contentsDestroyed = true
      if (condition === 'destroyed window') window.destroyed = true
      expect(() => { cue('complete') }).not.toThrow()
      expect(window.webContents.send).not.toHaveBeenCalled()
      expect(harness.notifications).toEqual([])
      window.webContents.isLoadingMainFrame.mockReturnValue(false)
      window.contentsDestroyed = false
      window.destroyed = false
      window.urls.push('dsh-app://app/')
      window.webContents.emit('did-finish-load')
      expect(window.webContents.send.mock.calls.filter(([channel]) => channel === DESKTOP_IPC.attentionSound)).toEqual([])
      expect(harness.notifications).toEqual([])
      cue('question')
      expect(window.webContents.send).toHaveBeenCalledWith(DESKTOP_IPC.attentionSound, 'question')
    },
  )

  it('reports a failed IPC delivery without interrupting the Host or replaying the cue', async () => {
    await import('../src/main.ts')
    const window = await reachWorkspace()
    const cue = harness.hosts[0]!.onAttentionSound!
    const error = new Error('Renderer IPC closed')
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    window.webContents.send.mockClear()
    window.webContents.send.mockImplementationOnce(() => { throw error })
    expect(() => { cue('complete') }).not.toThrow()
    expect(warning).toHaveBeenCalledWith('Desktop attention cue could not be delivered:', error)
    cue('question')
    expect(window.webContents.send.mock.calls).toEqual([
      [DESKTOP_IPC.attentionSound, 'complete'],
      [DESKTOP_IPC.attentionSound, 'question'],
    ])
  })

  it('drops attention cues once shutdown starts', async () => {
    await import('../src/main.ts')
    const window = await reachWorkspace()
    const host = harness.hosts[0]!
    harness.app.quit()
    await host.stopping.promise
    window.webContents.send.mockClear()
    host.onAttentionSound!('complete')
    expect(window.webContents.send).not.toHaveBeenCalled()
  })

  it('drops attention cues after Windows session end', async () => {
    vi.stubGlobal('process', { ...process, platform: 'win32' })
    await import('../src/main.ts')
    const window = await reachWorkspace()
    window.webContents.send.mockClear()
    window.emit('session-end')
    harness.hosts[0]!.onAttentionSound!('question')
    expect(window.webContents.send).not.toHaveBeenCalled()
  })

  it.each([undefined, '', '  '])('isolates product data from inherited DSH_HOME with override %s', async (override) => {
    vi.stubEnv('MUSE_MED_HOME', override)
    await import('../src/main.ts')
    await harness.preparing.promise
    expect(process.env.DSH_HOME).toBe(join(homedir(), '.muse'))
    expect(process.env.MUSE_HOME).toBe(join(homedir(), '.muse'))
  })

  it('uses the bundled Mac media tools and subtitle fonts for packaged startup', async () => {
    vi.stubGlobal('process', { ...process, platform: 'darwin', resourcesPath: 'desktop-test-resources' })
    for (const name of ['DSH_FFMPEG_PATH', 'DSH_FFPROBE_PATH', 'FFMPEG_PATH', 'FFPROBE_PATH', 'MUSE_FONTS_DIR',
      'MUSE_FONT_FAMILY', 'MUSE_SUBTITLE_FONT_FAMILY', 'MUSE_WATERMARK_FONT_FAMILY']) vi.stubEnv(name, undefined)
    await import('../src/main.ts')
    await harness.preparing.promise
    const media = join('desktop-test-resources', 'runtime', 'media')
    expect(process.env.DSH_FFMPEG_PATH).toBe(join(media, 'ffmpeg', 'bin', 'ffmpeg'))
    expect(process.env.DSH_FFPROBE_PATH).toBe(join(media, 'ffmpeg', 'bin', 'ffprobe'))
    expect(process.env.FFMPEG_PATH).toBe(process.env.DSH_FFMPEG_PATH)
    expect(process.env.FFPROBE_PATH).toBe(process.env.DSH_FFPROBE_PATH)
    expect(process.env.MUSE_FONTS_DIR).toBe(join(media, 'fonts'))
    expect(process.env.MUSE_SUBTITLE_FONT_FAMILY).toBe('Zhuque Fangsong (technical preview)')
    expect(process.env.MUSE_WATERMARK_FONT_FAMILY).toBe('Noto Sans CJK SC')
    expect(scrubbedParentEnv()).toMatchObject({ MUSE_FONTS_DIR: join(media, 'fonts'),
      MUSE_SUBTITLE_FONT_FAMILY: 'Zhuque Fangsong (technical preview)' })
  })

  it('preserves explicit Mac media tools but enforces the bundled product subtitle font', async () => {
    vi.stubGlobal('process', { ...process, platform: 'darwin', resourcesPath: 'desktop-test-resources' })
    vi.stubEnv('DSH_FFMPEG_PATH', 'custom-ffmpeg')
    vi.stubEnv('MUSE_FONTS_DIR', 'custom-fonts')
    vi.stubEnv('MUSE_SUBTITLE_FONT_FAMILY', 'custom-subtitle')
    vi.stubEnv('MUSE_FONT_FAMILY', 'old-parent-font')
    await import('../src/main.ts')
    await harness.preparing.promise
    expect(process.env.DSH_FFMPEG_PATH).toBe('custom-ffmpeg')
    expect(process.env.MUSE_FONTS_DIR).toBe(join('desktop-test-resources', 'runtime', 'media', 'fonts'))
    expect(process.env.MUSE_SUBTITLE_FONT_FAMILY).toBe('Zhuque Fangsong (technical preview)')
  })

  it('makes packaged Windows media tools available without a local ASR model', async () => {
    vi.stubGlobal('process', { ...process, platform: 'win32', resourcesPath: 'desktop-test-resources' })
    vi.stubEnv('PATH', 'system-tools')
    vi.stubEnv('PYTHONHOME', 'external-python')
    vi.stubEnv('PYTHONPATH', 'external-modules')
    vi.stubEnv('PYTHONDONTWRITEBYTECODE', '0')
    vi.stubEnv('MUSE_SUBTITLE_FONT_FAMILY', 'inherited subtitle')
    vi.stubEnv('MUSE_WATERMARK_FONT_FAMILY', 'inherited watermark')
    vi.stubEnv('MUSE_DEFAULT_ENDING_EFFECT_FIT', undefined)
    vi.stubEnv('MUSE_DEFAULT_SUBTITLE_VISUAL', JSON.stringify({ schema_version: 1, reference_width: 480,
      reference_height: 854, font_size_px: 48, outline_px: 2, center_y_ratio: 0.736747073, max_width_ratio: 0.9 }))
    vi.stubEnv('MUSE_FORCE_SUBTITLE_VISUAL', undefined)
    vi.stubEnv('MUSE_NORMALIZE_SUBTITLE_TEXT', undefined)
    await import('../src/main.ts')
    await harness.preparing.promise
    const media = join('desktop-test-resources', 'runtime', 'media')
    expect(process.env.PATH).toBe([join(media, 'python'), join(media, 'ffmpeg', 'bin'), 'system-tools'].join(delimiter))
    expect(process.env.DSH_FFMPEG_PATH).toBe(join(media, 'ffmpeg', 'bin', 'ffmpeg.exe'))
    expect(process.env.DSH_FFPROBE_PATH).toBe(join(media, 'ffmpeg', 'bin', 'ffprobe.exe'))
    expect(process.env.FFMPEG_PATH).toBe(process.env.DSH_FFMPEG_PATH)
    expect(process.env.FFPROBE_PATH).toBe(process.env.DSH_FFPROBE_PATH)
    expect(process.env.MUSE_WHISPER_MODEL_DIR).toBeUndefined()
    expect(process.env.MUSE_BGM_RUNTIME_DIR).toBe(join(media, 'bgm'))
    expect(process.env.PYTHONHOME).toBeUndefined()
    expect(process.env.PYTHONPATH).toBeUndefined()
    expect(process.env.PYTHONDONTWRITEBYTECODE).toBe('1')
    expect(process.env.MUSE_FONTS_DIR).toBe(join(media, 'fonts'))
    expect(process.env.MUSE_FONT_FAMILY).toBe('Noto Sans CJK SC')
    expect(process.env.MUSE_SUBTITLE_FONT_FAMILY).toBe('Zhuque Fangsong (technical preview)')
    expect(process.env.MUSE_WATERMARK_FONT_FAMILY).toBe('Noto Sans CJK SC')
    expect(process.env.MUSE_DEFAULT_ENDING_EFFECT_FIT).toBe('stretch_to_window')
    expect(JSON.parse(process.env.MUSE_DEFAULT_SUBTITLE_VISUAL ?? 'null')).toEqual({ schema_version: 1, reference_width: 480,
      reference_height: 854, font_size_px: 46, outline_px: 1.25, center_y_ratio: 0.736747073, max_width_ratio: 0.9 })
    expect(JSON.parse(process.env.MUSE_LANDSCAPE_SUBTITLE_VISUAL ?? 'null')).toEqual({ schema_version: 1, reference_width: 854,
      reference_height: 480, font_size_px: 23, outline_px: 0.625, center_y_ratio: 0.86, max_width_ratio: 0.9 })
    expect(process.env.MUSE_NORMALIZE_SUBTITLE_TEXT).toBe('1')
    expect(process.env.MUSE_FORCE_SUBTITLE_VISUAL).toBe('1')
    expect(scrubbedParentEnv()).toMatchObject({ MUSE_FONTS_DIR: join(media, 'fonts'), MUSE_FONT_FAMILY: 'Noto Sans CJK SC',
      MUSE_SUBTITLE_FONT_FAMILY: 'Zhuque Fangsong (technical preview)', MUSE_WATERMARK_FONT_FAMILY: 'Noto Sans CJK SC',
      MUSE_DEFAULT_ENDING_EFFECT_FIT: 'stretch_to_window', MUSE_NORMALIZE_SUBTITLE_TEXT: '1', MUSE_FORCE_SUBTITLE_VISUAL: '1',
      MUSE_DEFAULT_SUBTITLE_VISUAL: process.env.MUSE_DEFAULT_SUBTITLE_VISUAL })
  })

  it('passes the explicit product home to the backend environment', async () => {
    vi.stubEnv('MUSE_MED_HOME', 'muse test home')
    await import('../src/main.ts')
    await harness.preparing.promise
    expect(process.env.DSH_HOME).toBe(resolve('muse test home'))
    expect(process.env.MUSE_HOME).toBe(resolve('muse test home'))
  })

  it.each(['win32', 'darwin'] as const)('uses the %s Muse window artwork without changing renderer security', async (platform) => {
    vi.stubGlobal('process', { ...process, platform })
    await import('../src/main.ts')
    await harness.preparing.promise
    expect(harness.windows[0]?.options).toMatchObject({
      title: 'Muse',
      icon: join(harness.appRoot, 'renderer', platform === 'win32' ? 'window-icon.png' : 'icon.png'),
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true },
    })
  })

  it('exits through native recovery when the main window cannot be constructed', async () => {
    vi.spyOn(harness.app, 'getLocale').mockImplementationOnce(() => { throw new Error('locale unavailable') })
    answerRecovery(0)
    await import('../src/main.ts')
    await harness.quitCompleted.promise
    expect(harness.windows).toHaveLength(0)
    const options = harness.dialog.showMessageBox.mock.calls[0]![0] as MessageBoxOptions
    expect(options.detail).toContain('locale unavailable')
    expect(console.error).toHaveBeenCalledWith(expect.objectContaining({ message: 'locale unavailable' }))
    // Exiting through the dialog is the only path left once no window exists to navigate.
    expect(harness.app.relaunch).not.toHaveBeenCalled()
  })

  it('keeps configuration-reset unavailable after application resources fail to load', async () => {
    await import('../src/main.ts')
    await harness.preparing.promise
    harness.prepared.reject(new Error('runtime resources missing'))
    await harness.errorPublished.promise
    expect(invoke(DESKTOP_IPC.backendStatus)).toMatchObject({ phase: 'error' })
    // The window keeps the application document: recovery is the native dialog, not an in-window page.
    expect(harness.windows[0]!.urls).toEqual(['dsh-app://app/'])
    expect(harness.handlers.has('dsh-desktop:configuration-reset')).toBe(false)
    await harness.dialogShown.promise
    expect((harness.dialog.showMessageBox.mock.calls[0]![0] as MessageBoxOptions).detail).toContain('runtime resources missing')
  })

  it('offers credentials recovery for the failing product home and relaunches after backing up', async () => {
    const home = join(harness.appRoot, 'invalid-credentials-home')
    const path = join(home, '.credentials.yaml')
    const broken = 'version: 1\nrefs:\n  TEST: "fictitious" dangling\n'
    mkdirSync(home)
    writeFileSync(path, broken, { mode: 0o600 })
    vi.stubEnv('MUSE_MED_HOME', home)
    answerRecovery(2)
    const { DesktopHostFatalError } = await import('../src/host-process.ts')
    await import('../src/main.ts')
    await harness.preparing.promise
    harness.prepared.resolve()
    await harness.hostStarted.promise
    const host = harness.hosts[0]!
    const failure = new DesktopHostFatalError('dsh: startup failed: 1 required plugin did not activate\n'
      + `    Error: credentials-local: invalid document at ${path}: UNEXPECTED_TOKEN at line 3, column 22`, undefined)
    host.ready.reject(failure)
    host.onFailure!(failure)
    await host.stopping.promise
    expect(readFileSync(path, 'utf8')).toBe(broken)
    expect(harness.app.relaunch).not.toHaveBeenCalled()
    host.exited.resolve()
    await harness.dialogShown.promise
    await harness.quitCompleted.promise
    const options = harness.dialog.showMessageBox.mock.calls[0]![0] as MessageBoxOptions
    expect(options.buttons).toContain(en.credentialsRecoveryAction)
    expect(options.detail).not.toContain('fictitious')
    const backup = readdirSync(home).find(name => name.startsWith('.credentials-backup-'))
    expect(backup).toBeDefined()
    expect(readFileSync(join(home, backup!, '.credentials.yaml'), 'utf8')).toBe(broken)
    expect(readdirSync(home)).not.toContain('.credentials.yaml')
    expect(harness.disableAllPlugins).not.toHaveBeenCalled()
    expect(harness.app.relaunch).toHaveBeenCalledOnce()
  })

  it('reports a crashed startup renderer once and relaunches only through the recovery choice', async () => {
    answerRecovery(1)
    await import('../src/main.ts')
    const window = await reachWorkspace()
    window.webContents.emit('render-process-gone', {}, { reason: 'crashed' })
    window.webContents.emit('render-process-gone', {}, { reason: 'crashed' })
    await harness.dialogShown.promise
    expect(harness.dialog.showMessageBox).toHaveBeenCalledOnce()
    expect((harness.dialog.showMessageBox.mock.calls[0]![0] as MessageBoxOptions).detail).toContain('Desktop renderer exited: crashed')
    const quitting = harness.quitCompleted.promise
    const host = harness.hosts[0]!
    await host.stopping.promise
    host.exited.resolve()
    await quitting
    // The crashed window keeps its document; recovery relaunches the application instead of swapping the page.
    expect(window.urls).toEqual(['dsh-app://app/'])
    expect(harness.windows).toHaveLength(1)
    expect(harness.app.relaunch).toHaveBeenCalledOnce()
  })

  it('disables every plugin through native recovery before relaunching after a load failure', async () => {
    harness.pluginsEnabled = true
    answerRecovery(2)
    await import('../src/main.ts')
    const window = await reachWorkspace()
    const host = harness.hosts[0]!
    const quitting = harness.quitCompleted.promise
    window.webContents.emit('preload-error', {}, 'preload-app.cjs', new Error('preload unavailable'))
    await host.stopping.promise
    host.exited.resolve()
    await quitting
    const options = harness.dialog.showMessageBox.mock.calls[0]![0] as MessageBoxOptions
    expect(options.buttons).toEqual([en.exitApplication, en.restartApplication, en.disableThirdPartyPlugins, en.getDiagnosticReport])
    expect(options.detail).toContain('preload unavailable')
    expect(harness.disableAllPlugins).toHaveBeenCalledOnce()
    expect(harness.pluginsEnabled).toBe(false)
    expect(console.info).toHaveBeenCalledWith('Desktop profile recovery completed:', {
      profilePatchBackup: 'desktop-test-profile/cordis.patch.yml.bak-1', homePatch: 'unchanged',
    })
    expect(harness.app.relaunch).toHaveBeenCalledOnce()
    expect(harness.windows).toHaveLength(1)
    expect(window.urls).toEqual(['dsh-app://app/'])
  })

  it('keeps the application document and offers reinstall advice through the native recovery dialog', async () => {
    await import('../src/main.ts')
    await harness.preparing.promise
    const window = harness.windows[0]!
    window.webContents.emit('preload-error', {}, 'preload-app.cjs', new Error('preload unavailable'))
    await harness.dialogShown.promise
    window.webContents.emit('preload-error', {}, 'preload-app.cjs', new Error('secondary failure'))
    await flushMicrotasks()
    expect(harness.dialog.showMessageBox).toHaveBeenCalledOnce()
    const options = harness.dialog.showMessageBox.mock.calls[0]![0] as MessageBoxOptions
    expect(options.detail).toContain('preload unavailable')
    expect(options.detail).not.toContain('secondary failure')
    expect(options.detail).toContain(en.startupReinstallAdvice)
    expect(window.urls).toEqual(['dsh-app://app/'])
    expect(harness.windows).toHaveLength(1)
    expect(harness.dialog.showErrorBox).not.toHaveBeenCalled()
  })

  it('waits for Host exit before the application restart quit completes', async () => {
    await import('../src/main.ts')
    const window = await reachWorkspace()
    const host = harness.hosts[0]!
    let quitCompleted = false
    void harness.quitCompleted.promise.then(() => { quitCompleted = true })
    const restart = Promise.resolve(invoke(DESKTOP_IPC.applicationRestart))
    await host.stopping.promise
    await restart
    expect(harness.app.relaunch).toHaveBeenCalledOnce()
    await flushMicrotasks()
    // The relaunch is scheduled, but the process stays alive until the Host has exited.
    expect(quitCompleted).toBe(false)
    host.exited.resolve()
    await harness.quitCompleted.promise
    expect(window.urls).toEqual(['dsh-app://app/'])
  })

  it('prepares the profile offscreen and starts one actual Host before the first visible window', async () => {
    await import('../src/main.ts')
    await harness.preparing.promise
    expect(harness.windows).toHaveLength(1)
    const window = harness.windows[0]!
    expect(window.options.show).toBe(false)
    expect(window.show).not.toHaveBeenCalled()
    expect(window.urls).toEqual(['dsh-app://app/'])
    expect(harness.hosts).toHaveLength(0)
    const retry = invoke(DESKTOP_IPC.backendRetry)
    const secondRetry = invoke(DESKTOP_IPC.backendRetry)
    harness.prepared.resolve()
    await harness.hostStarted.promise
    expect(harness.hosts).toHaveLength(1)
    harness.hosts[0]!.ready.resolve()
    await Promise.all([retry, secondRetry, window.shown.promise])
    // Concurrent retries join one preparation and one Host.
    expect(harness.applyRelease).toHaveBeenCalledTimes(1)
    expect(harness.hosts[0]!.start).toHaveBeenCalledTimes(1)
    expect(harness.hosts[0]).toMatchObject({
      node: process.execPath,
      runtime: join(harness.appRoot, 'dsh'),
      primaryRuntime: join('desktop-test-resources', 'runtime', 'primary-runtime'),
      profile: 'desktop-test-profile',
    })
    expect(harness.windows).toHaveLength(1)
    expect(window.urls).toEqual(['dsh-app://app/'])
    expect(invoke(DESKTOP_IPC.backendStatus)).toEqual({ phase: 'ready' })
  })

  it.each([true, false])('awaits the local Fanqie environment before spawning the Host (packaged=%s)', async (packaged) => {
    harness.app.isPackaged = packaged
    if (!packaged) vi.stubEnv('MUSE_HOME', join(harness.appRoot, 'dev-home'))
    const entered = Promise.withResolvers<undefined>(), prepared = Promise.withResolvers<NodeJS.ProcessEnv>()
    const environment = {
      MUSE_FANQIE_PYTHON_PATH: join(harness.appRoot, 'primary-runtime', 'python'),
    }
    fanqie.prepare.mockImplementationOnce(async () => { entered.resolve(undefined); return await prepared.promise })
    await import('../src/main.ts')
    await harness.preparing.promise
    harness.prepared.resolve()
    await entered.promise
    try {
      expect(fanqie.prepare).toHaveBeenCalledExactlyOnceWith({
        primaryRuntime: packaged ? join('desktop-test-resources', 'runtime', 'primary-runtime') : 'test-primary-runtime',
      })
      expect(harness.hosts).toHaveLength(0)
      prepared.resolve(environment)
      await harness.hostStarted.promise
      expect(harness.hosts[0]!.environment).toMatchObject(environment)
      expect(process.env.MUSE_FANQIE_PYTHON_PATH).not.toBe(environment.MUSE_FANQIE_PYTHON_PATH)
      harness.hosts[0]!.ready.resolve()
      await harness.windows[0]!.shown.promise
    } finally { prepared.resolve(environment) }
  })

  it('refuses the Host spawn after Fanqie installation fails and retries the installation through startup recovery', async () => {
    const entered = Promise.withResolvers<undefined>(), prepared = Promise.withResolvers<NodeJS.ProcessEnv>()
    fanqie.prepare.mockImplementationOnce(async () => { entered.resolve(undefined); return await prepared.promise })
    await import('../src/main.ts')
    await harness.preparing.promise
    await entered.promise
    try {
      const initialRetry = expect(Promise.resolve(invoke(DESKTOP_IPC.backendRetry))).rejects.toThrow('Fanqie runtime: checksum mismatch')
      prepared.reject(new Error('Fanqie runtime: checksum mismatch'))
      harness.prepared.resolve()
      await harness.errorPublished.promise
      await initialRetry
      expect(harness.hosts).toHaveLength(0)
      expect(invoke(DESKTOP_IPC.backendStatus)).toMatchInlineSnapshot(`
        {
          "failure": [Error: Fanqie runtime: checksum mismatch],
          "message": "Fanqie runtime: checksum mismatch",
          "phase": "error",
        }
      `)
      const retry = Promise.resolve(invoke(DESKTOP_IPC.backendRetry))
      await harness.hostStarted.promise
      expect(fanqie.prepare).toHaveBeenCalledTimes(2)
      harness.hosts[0]!.ready.resolve()
      await retry
      expect(invoke(DESKTOP_IPC.backendStatus)).toEqual({ phase: 'ready' })
    } finally { prepared.resolve({}) }
  })

  it('starts the unpackaged Host from the application development directory', async () => {
    harness.app.isPackaged = false
    vi.stubEnv('MUSE_HOME', join(harness.appRoot, 'dev-home'))
    vi.stubEnv('DSH_DESKTOP_DSH_DIR', undefined)
    await import('../src/main.ts')
    await harness.preparing.promise
    expect(process.env.DSH_HOME).toBe('upstream-dsh-home')
    harness.prepared.resolve()
    await harness.hostStarted.promise
    const project = join(harness.appRoot, '.desktop-build', 'development', 'project')
    expect(harness.hosts[0]).toMatchObject({
      node: process.execPath, runtime: project, profile: project, primaryRuntime: 'test-primary-runtime',
    })
    // The merged startup prepares the profile before spawning, packaged or not.
    expect(harness.applyRelease).toHaveBeenCalledOnce()
    // The runtime assertion belongs to packaged profiles, whose state must match the bundled runtime.
    expect(harness.assertProfileRuntime).not.toHaveBeenCalled()
    harness.hosts[0]!.ready.resolve()
    await harness.windows[0]!.shown.promise
    expect(harness.dialog.showErrorBox).not.toHaveBeenCalled()
  })

  it('keeps startup errors and a successful retry in the same window', async () => {
    await import('../src/main.ts')
    await harness.preparing.promise
    harness.prepared.resolve()
    await harness.hostStarted.promise
    const first = harness.hosts[0]!
    const failedRetry = expect(Promise.resolve(invoke(DESKTOP_IPC.backendRetry))).rejects.toThrow('plugin composition failed')
    first.exited.resolve()
    first.ready.reject(new Error('plugin composition failed'))
    await harness.errorPublished.promise
    await failedRetry
    expect(invoke(DESKTOP_IPC.backendStatus)).toMatchObject({
      phase: 'error', message: 'plugin composition failed',
    })
    expect(harness.windows[0]!.urls).toEqual(['dsh-app://app/'])
    const nextStarted = harness.nextHostStart()
    const retry = Promise.resolve(invoke(DESKTOP_IPC.backendRetry))
    await nextStarted
    expect(harness.hosts).toHaveLength(2)
    harness.hosts[1]!.ready.resolve()
    await retry
    expect(harness.windows).toHaveLength(1)
    expect(harness.windows[0]!.urls).toEqual(['dsh-app://app/'])
    expect(harness.dialog.showErrorBox).not.toHaveBeenCalled()
  })

  it('skips destroyed windows for update and backend publications while live windows still receive them', async () => {
    await import('../src/main.ts')
    await reachWorkspace()
    const publish = harness.updatePublish
    const closing = harness.windows[0]!
    closing.destroyed = true
    closing.webContents.send.mockClear()
    const live = new harness.FakeWindow({ show: true })
    expect(publish({ phase: 'idle' })).toEqual({ phase: 'idle' })
    expect(live.webContents.send).toHaveBeenCalledWith(DESKTOP_IPC.updatesState, { phase: 'idle' })
    // A live window that cannot accept the state still surfaces its failure.
    live.webContents.send.mockImplementationOnce(() => { throw new Error('invalid update payload') })
    expect(() => publish({ phase: 'idle' })).toThrow('invalid update payload')
    live.webContents.send.mockClear()
    const stopped = harness.hosts.at(-1)!
    const started = harness.nextHostStart()
    stopped.onFailure!(new Error('Host exited unexpectedly'))
    await stopped.stopping.promise
    stopped.exited.resolve()
    await harness.errorPublished.promise
    const retry = Promise.resolve(invoke(DESKTOP_IPC.backendRetry))
    await started
    harness.hosts.at(-1)!.ready.resolve()
    await retry
    expect(closing.webContents.send).not.toHaveBeenCalled()
    expect(live.webContents.send).toHaveBeenCalledWith(DESKTOP_IPC.backendState, { phase: 'ready' })
  })

  it('skips a window whose WebContents is gone while other windows receive backend state', async () => {
    await import('../src/main.ts')
    await reachWorkspace()
    // Let the startup publication finish before adding a window that is already being torn down.
    await flushMicrotasks()
    const closing = new harness.FakeWindow({ show: false })
    closing.contentsDestroyed = true
    const live = new harness.FakeWindow({ show: true })
    const stopped = harness.hosts.at(-1)!
    const started = harness.nextHostStart()
    stopped.onFailure!(new Error('Host exited unexpectedly'))
    await stopped.stopping.promise
    stopped.exited.resolve()
    await harness.errorPublished.promise
    const retry = Promise.resolve(invoke(DESKTOP_IPC.backendRetry))
    await started
    harness.hosts.at(-1)!.ready.resolve()
    await retry
    // The send would have thrown: the destroyed contents never receive the publication.
    expect(closing.webContents.send).not.toHaveBeenCalled()
    expect(live.webContents.send).toHaveBeenCalledWith(DESKTOP_IPC.backendState, { phase: 'ready' })
  })

  it('keeps update state without notifying renderer windows on either update channel after quit begins', async () => {
    await import('../src/main.ts')
    const window = await reachWorkspace()
    const publish = harness.updatePublish
    const host = harness.hosts[0]!
    const quitting = harness.quitCompleted.promise
    harness.app.quit()
    await host.stopping.promise
    host.exited.resolve()
    await quitting
    window.webContents.send.mockClear()
    expect(publish({ phase: 'idle' })).toEqual({ phase: 'idle' })
    // Every shell publication stops with the quit, including the update presentation.
    expect(window.webContents.send).not.toHaveBeenCalledWith(DESKTOP_IPC.updatesState, expect.anything())
    expect(window.webContents.send).not.toHaveBeenCalledWith(DESKTOP_IPC.updatesPresentation, expect.anything())
    expect(window.webContents.send).not.toHaveBeenCalledWith(DESKTOP_IPC.backendState, expect.anything())
  })

  it('publishes no update presentation to a window whose WebContents is gone', async () => {
    await import('../src/main.ts')
    const window = await reachWorkspace()
    const publish = harness.updatePublish
    window.contentsDestroyed = true
    window.webContents.send.mockClear()
    // The presentation send would have thrown on destroyed WebContents.
    expect(publish({ phase: 'downloading', percent: 10 })).toEqual({ phase: 'downloading', percent: 10 })
    expect(window.webContents.send).not.toHaveBeenCalled()
  })

  it('waits for a pending child to exit on quit without late window navigation', async () => {
    await import('../src/main.ts')
    await harness.preparing.promise
    harness.prepared.resolve()
    await harness.hostStarted.promise
    const window = harness.windows[0]!
    const host = harness.hosts[0]!
    host.stop.mockImplementation(() => { host.stopping.resolve(); return host.exited.promise })
    window.close()
    harness.app.quit()
    await host.stopping.promise
    expect(harness.app.quit).toHaveBeenCalledTimes(1)
    host.ready.resolve()
    host.exited.resolve()
    await harness.quitCompleted.promise
    expect(host.stop).toHaveBeenCalledTimes(1)
    expect(window.urls).toEqual(['dsh-app://app/'])
    expect(harness.windows).toHaveLength(1)
  })
})
