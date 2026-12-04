import { afterEach, expect, it, vi } from 'vitest'
import { BOOT_SCENE_IPC, DesktopBootScene, parseMainTile, type BootSceneView } from '../src/boot-scene.ts'
import { DESKTOP_IPC } from '../src/ipc.ts'
import { resolveDesktopLocale } from '../src/locale.ts'
import { DesktopUpdateOverlays } from '../src/update-overlay.ts'

const fixture = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const listeners = new Map<string, (...args: unknown[]) => void>()
  const views: FakeView[] = []
  const load = { failure: false, hold: false }
  class FakeParent extends EventEmitter {
    destroyed = false
    readonly isFocused = vi.fn(() => false)
    readonly contentView = { addChildView: vi.fn(), removeChildView: vi.fn() }
    readonly webContents = Object.assign(new EventEmitter(), { focus: vi.fn() })
    getContentBounds() { return { x: 0, y: 0, width: 1280, height: 820 } }
    isDestroyed() { return this.destroyed }
    destroy() { this.destroyed = true; this.emit('closed') }
  }
  class FakeView {
    destroyed = false
    finishLoad: () => void = () => {}
    readonly webContents = Object.assign(new EventEmitter(), {
      send: vi.fn(), focus: vi.fn(), setWindowOpenHandler: vi.fn(),
      mainFrame: { url: 'dsh-app://shell/boot.html' },
      isDestroyed: () => this.destroyed,
      loadURL: vi.fn(() => new Promise<void>((resolve, reject) => {
        if (load.failure) { reject(new Error('load failed')); return }
        this.finishLoad = resolve
        if (!load.hold) resolve()
      })),
      close: vi.fn(() => { this.destroyed = true; this.webContents.emit('destroyed') }),
    })
    readonly setBackgroundColor = vi.fn()
    readonly setBounds = vi.fn()
    constructor() { views.push(this) }
  }
  return { handlers, listeners, views, load, FakeParent, FakeView }
})
vi.mock('electron', () => ({ WebContentsView: fixture.FakeView, ipcMain: {
  handle: (name: string, fn: (...args: unknown[]) => unknown) => fixture.handlers.set(name, fn),
  removeHandler: (name: string) => fixture.handlers.delete(name),
  on: (name: string, fn: (...args: unknown[]) => void) => fixture.listeners.set(name, fn),
  off: (name: string) => fixture.listeners.delete(name),
} }))

let scene: DesktopBootScene | undefined
afterEach(() => {
  scene?.dispose()
  scene = undefined
  vi.useRealTimers()
  fixture.views.length = 0
  fixture.handlers.clear()
  fixture.listeners.clear()
  Object.assign(fixture.load, { failure: false, hold: false })
  vi.restoreAllMocks()
})

function setup() {
  scene = new DesktopBootScene('preload-boot.cjs', () => resolveDesktopLocale('zh-CN'), new DesktopUpdateOverlays())
  const parent = new fixture.FakeParent()
  const appFrame = { url: 'dsh-app://app/' }
  const workspace = {
    destroyed: false,
    webContents: { mainFrame: appFrame, isDestroyed: () => false, send: vi.fn() },
    isDestroyed: () => workspace.destroyed,
    getContentBounds: () => ({ x: 0, y: 0, width: 1280, height: 820 }),
  }
  const view = () => fixture.views[0]!
  const owner = () => ({ sender: view().webContents, senderFrame: view().webContents.mainFrame })
  const status = () => fixture.handlers.get(BOOT_SCENE_IPC.status)!(owner()) as BootSceneView | null
  const sent = () => view().webContents.send.mock.calls.filter(([channel]) => channel === BOOT_SCENE_IPC.changed)
    .map(([, value]) => value as BootSceneView)
  const reportTile = (rect: unknown, from = workspace.webContents) => {
    const request = workspace.webContents.send.mock.calls.find(([channel]) => channel === DESKTOP_IPC.mainTileRequest)!
    fixture.listeners.get(DESKTOP_IPC.mainTile)!({ sender: from, senderFrame: from.mainFrame }, request[1], rect)
  }
  return { scene, parent, workspace, view, owner, status, sent, reportTile }
}

it('shows only after its own document loads and lights steps in any completion order', async () => {
  fixture.load.hold = true
  const f = setup()
  const shown = f.scene.show(f.parent)
  expect(f.view().webContents.loadURL).toHaveBeenCalledWith('dsh-app://shell/boot.html')
  f.scene.complete('profile')
  f.view().finishLoad()
  await expect(shown).resolves.toBe(true)
  f.scene.complete('environment')
  f.scene.complete('environment')
  const view = f.status()!
  expect(view.done).toEqual([true, true, false, false, false, false, false])
  expect(view.stages).toEqual(['改编', '分镜', '资产', '出片', '配音', '剪辑', '交付'])
  expect(view.captions[3]).toBe('正在启动 Muse 服务')
  expect(view).not.toHaveProperty('landing')
  expect(f.sent().map(item => item.revision)).toEqual([1, 2])
})

it('lands on the reported Main Bot tile and closes when the document finishes its exit', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  const f = setup()
  await f.scene.show(f.parent)
  const landing = f.scene.land(f.workspace)
  expect(f.workspace.webContents.send).toHaveBeenCalledWith(DESKTOP_IPC.mainTileRequest, 1, 6000)
  f.reportTile({ x: 140, y: 154, size: 60 })
  await landing
  expect(f.sent().at(-1)?.landing).toEqual({ x: 140, y: 154, size: 60 })
  expect(f.sent().at(-1)?.done.at(-1)).toBe(true)
  expect(f.scene.isOpen).toBe(true)
  fixture.handlers.get(BOOT_SCENE_IPC.finished)!(f.owner())
  expect(f.scene.isOpen).toBe(false)
  expect(f.view().destroyed).toBe(true)
  await expect(f.scene.show(f.parent)).resolves.toBe(false)
})

it('moves the landing below the Windows caption strip, which the scene does not cover', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  const f = setup()
  await f.scene.show(f.parent)
  const landing = f.scene.land(f.workspace)
  f.reportTile({ x: 140, y: 146, size: 60 })
  await landing
  expect(f.sent().at(-1)?.landing).toEqual({ x: 140, y: 106, size: 60 })
})

it('fades out in place when the tile never appears, and leaves even if the document never reports its exit', async () => {
  vi.useFakeTimers()
  const f = setup()
  await f.scene.show(f.parent)
  const landing = f.scene.land(f.workspace)
  await vi.advanceTimersByTimeAsync(6000)
  await landing
  expect(f.sent().at(-1)?.landing).toBeNull()
  await vi.advanceTimersByTimeAsync(3000)
  expect(f.scene.isOpen).toBe(false)
})

it('ignores tile reports from other renderers and rejects malformed boxes', async () => {
  const f = setup()
  await f.scene.show(f.parent)
  const landing = f.scene.land(f.workspace)
  const stranger = { mainFrame: { url: 'dsh-app://app/' }, isDestroyed: () => false, send: vi.fn() }
  f.reportTile({ x: 1, y: 1, size: 60 }, stranger)
  f.reportTile({ x: 140, y: Number.NaN, size: 60 })
  await landing
  expect(f.sent().at(-1)?.landing).toBeNull()
  expect(parseMainTile({ x: 10, y: 10, size: 4 })).toBeNull()
  expect(parseMainTile('tile')).toBeNull()
  expect(parseMainTile({ x: 10, y: 20, size: 36 })).toEqual({ x: 10, y: 20, size: 36 })
})

it('rejects status and exit requests from any renderer but its own document', async () => {
  const f = setup()
  await f.scene.show(f.parent)
  const other = { sender: f.view().webContents, senderFrame: { url: 'dsh-app://shell/update-dialog.html' } }
  expect(() => fixture.handlers.get(BOOT_SCENE_IPC.status)!(other)).toThrow('rejected unowned renderer')
  expect(() => fixture.handlers.get(BOOT_SCENE_IPC.finished)!(other)).toThrow('rejected unowned renderer')
  fixture.handlers.get(BOOT_SCENE_IPC.finished)!(f.owner())
  expect(f.scene.isOpen).toBe(true)
})

it('closes for good on load failure, owner closure, or an explicit close, and detaches its IPC on dispose', async () => {
  fixture.load.failure = true
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  let f = setup()
  await expect(f.scene.show(f.parent)).resolves.toBe(false)
  expect(f.scene.isOpen).toBe(false)
  f.scene.dispose()
  fixture.load.failure = false
  fixture.views.length = 0
  f = setup()
  await f.scene.show(f.parent)
  f.parent.destroy()
  expect(f.scene.isOpen).toBe(false)
  f.scene.complete('host')
  expect(f.sent()).toEqual([])
  f.scene.dispose()
  expect(fixture.handlers.size).toBe(0)
  expect(fixture.listeners.size).toBe(0)
})
