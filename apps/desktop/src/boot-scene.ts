/** Cold-start boot scene: an isolated shell document over the main window until Muse lands on the Bot page. */
import { ipcMain, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { DESKTOP_IPC } from './ipc.ts'
import type { DesktopLocale } from './locale.ts'
import type { MainTileRect } from './preload-boot-tile.ts'
import type { DesktopUpdateOverlay, DesktopUpdateOverlays } from './update-overlay.ts'
import { WINDOWS_TITLEBAR_HEIGHT } from './windows-layout.ts'

/** Channels available only to the isolated boot-scene document. */
export const BOOT_SCENE_IPC = {
  status: 'dsh-boot-scene:status', changed: 'dsh-boot-scene:changed', finished: 'dsh-boot-scene:finished',
} as const

/** Startup milestones in startup order; each one lights one production stage, in whatever order they complete. */
export const BOOT_SCENE_STEPS = ['environment', 'profile', 'tools', 'host', 'connect', 'settings', 'open'] as const

/** One startup milestone shown by the boot scene. */
export type BootSceneStep = (typeof BOOT_SCENE_STEPS)[number]

/** Main Bot avatar box in boot-scene document pixels: centre and edge length. */
export interface BootSceneLanding { readonly x: number; readonly y: number; readonly size: number }

/** Main-owned copy and progress; the document shows nothing it did not receive here. */
export interface BootSceneView {
  /** Increases with every published change; the document ignores older views. */
  readonly revision: number
  readonly locale: string
  /** Accessible name of the scene. */
  readonly label: string
  /** Production-stage names, one per stage Bot, in `BOOT_SCENE_STEPS` order. */
  readonly stages: readonly string[]
  /** Caption shown while each step is the earliest unfinished one. */
  readonly captions: readonly string[]
  readonly readyCaption: string
  /** Shown under the caption while one step stays unfinished for a long time. */
  readonly slowCaption: string
  /** Completion of each step, in `BOOT_SCENE_STEPS` order. */
  readonly done: readonly boolean[]
  /** Present once the workspace is visible: where Muse lands, or null to fade out in place. */
  readonly landing?: BootSceneLanding | null
}

/** The document reads its view and reports only that its exit animation ended. */
export interface BootSceneApi {
  status(): Promise<BootSceneView | null>
  finished(): Promise<void>
  subscribe(listener: (view: BootSceneView) => void): () => void
}

/** Window the scene covers; the overlay view factory decides what it needs. */
type BootSceneOwner = Parameters<DesktopUpdateOverlays['create']>[0]

/** Workspace window the scene lands in. */
type BootSceneWorkspace = Pick<BrowserWindow, 'isDestroyed' | 'getContentBounds'> & {
  readonly webContents: Pick<WebContents, 'isDestroyed' | 'send'>
}

// main.ts's protocol.handle shell route serves this document and its renderer assets.
const page = 'dsh-app://shell/boot.html'
// The application document draws the Bot page only after the boot IPC resolves and its client plugins load.
const TILE_TIMEOUT_MS = 6000
// The document's own exit takes under a second; a document that never reports it still leaves.
const EXIT_TIMEOUT_MS = 3000
// A ds-bot avatar is 36 to 60 pixels; anything outside this range is not the Main Bot tile.
const TILE_SIZE = { min: 8, max: 256 } as const

/**
 * @param value - Untrusted renderer report.
 * @returns The avatar box when every field is a finite number in range, otherwise null.
 */
export function parseMainTile(value: unknown): MainTileRect | null {
  if (typeof value !== 'object' || value === null) return null
  const { x, y, size } = value as Record<string, unknown>
  if (typeof x !== 'number' || typeof y !== 'number' || typeof size !== 'number') return null
  if (!Number.isFinite(x) || !Number.isFinite(y) || !(size >= TILE_SIZE.min && size <= TILE_SIZE.max)) return null
  return { x, y, size }
}

/** One scene per cold start: shown before the Host is ready, landed or closed once, never reopened. */
export class DesktopBootScene {
  private readonly done = new Set<BootSceneStep>()
  private revision = 0
  private surface: DesktopUpdateOverlay | undefined
  private landing: BootSceneLanding | null | undefined
  private landingStarted = false
  private ended = false
  private exit: ReturnType<typeof setTimeout> | undefined
  private tileRequest = 0
  private tileWaiter: { readonly id: number; readonly contents: BootSceneWorkspace['webContents']; readonly finish: (rect: MainTileRect | null) => void } | undefined

  /**
   * @param preload - Bundled isolated preload.
   * @param locale - Reader of the current shell copy.
   * @param overlays - Application-owned view creation and input blocking.
   */
  constructor(private readonly preload: string, private readonly locale: () => DesktopLocale,
    private readonly overlays: Pick<DesktopUpdateOverlays, 'create'>) {
    ipcMain.handle(BOOT_SCENE_IPC.status, (event) => { this.owned(event); return this.view() })
    ipcMain.handle(BOOT_SCENE_IPC.finished, (event) => {
      this.owned(event)
      if (this.landing !== undefined) this.close()
    })
    ipcMain.on(DESKTOP_IPC.mainTile, this.receiveTile)
  }

  /** Whether the scene still covers its window. */
  get isOpen(): boolean { return this.surface !== undefined }

  /**
   * @param parent - Main window, still hidden.
   * @returns Whether the document loaded and is still wanted; only then does the caller show the window.
   */
  show(parent: BootSceneOwner): Promise<boolean> {
    if (this.ended || this.surface !== undefined) return Promise.resolve(false)
    const surface = this.overlays.create(parent, this.preload)
    this.surface = surface
    const contents = surface.webContents
    const failed = (): void => { if (this.surface === surface) this.close() }
    contents.once('destroyed', failed)
    contents.once('render-process-gone', failed)
    contents.once('preload-error', failed)
    contents.on('will-navigate', (event, url) => { if (url !== page) event.preventDefault() })
    contents.on('will-redirect', (event) => { event.preventDefault() })
    return surface.loadURL(page).then(() => this.surface === surface, (error: unknown) => {
      console.warn('desktop boot scene: document failed to load', error)
      failed()
      return false
    })
  }

  /** @param step - Startup milestone that has just completed. */
  complete(step: BootSceneStep): void {
    if (this.ended || this.done.has(step)) return
    this.done.add(step)
    this.publish()
  }

  /**
   * Land Muse on the Main Bot tile of the shown workspace, or fade out when the tile does not appear.
   * @param window - Main window, now showing the application document.
   * @returns Completion once the landing is published; the scene closes when the document reports its exit.
   */
  async land(window: BootSceneWorkspace): Promise<void> {
    if (this.surface === undefined || this.landingStarted) return
    this.landingStarted = true
    this.complete('open')
    const rect = await this.locate(window.webContents)
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- close() can run while locate() is awaited.
    if (this.surface === undefined || window.isDestroyed()) return
    this.landing = rect === null ? null : sceneLanding(rect, window.getContentBounds())
    this.publish()
    this.exit = setTimeout(() => { this.close() }, EXIT_TIMEOUT_MS)
  }

  /** Remove the scene at once; startup failure, the welcome window, and quitting use this. */
  close(): void {
    this.ended = true
    clearTimeout(this.exit)
    this.exit = undefined
    this.tileWaiter?.finish(null)
    const surface = this.surface
    this.surface = undefined
    surface?.destroy()
  }

  /** Close the scene and detach its IPC handlers. */
  dispose(): void {
    this.close()
    ipcMain.removeHandler(BOOT_SCENE_IPC.status)
    ipcMain.removeHandler(BOOT_SCENE_IPC.finished)
    ipcMain.off(DESKTOP_IPC.mainTile, this.receiveTile)
  }

  private locate(contents: BootSceneWorkspace['webContents']): Promise<MainTileRect | null> {
    const id = ++this.tileRequest
    return new Promise((resolve) => {
      const finish = (rect: MainTileRect | null): void => {
        if (this.tileWaiter?.id !== id) return
        clearTimeout(timer)
        this.tileWaiter = undefined
        resolve(rect)
      }
      const timer = setTimeout(() => { finish(null) }, TILE_TIMEOUT_MS)
      this.tileWaiter = { id, contents, finish }
      if (contents.isDestroyed()) { finish(null); return }
      contents.send(DESKTOP_IPC.mainTileRequest, id, TILE_TIMEOUT_MS)
    })
  }

  private readonly receiveTile = (event: IpcMainEvent, id: unknown, rect: unknown): void => {
    const waiter = this.tileWaiter
    const frame = event.senderFrame
    if (waiter === undefined || id !== waiter.id || event.sender !== waiter.contents
      || frame === null || frame !== event.sender.mainFrame || !frame.url.startsWith('dsh-app://app/')) return
    waiter.finish(parseMainTile(rect))
  }

  private view(): BootSceneView | null {
    if (this.surface === undefined) return null
    const { id, messages: m } = this.locale()
    return {
      revision: this.revision, locale: id, label: m.bootSceneLabel,
      stages: [
        m.bootStageAdapt, m.bootStageStoryboard, m.bootStageAssets, m.bootStageRender,
        m.bootStageVoice, m.bootStageEdit, m.bootStageDeliver,
      ],
      captions: [
        m.bootStepEnvironment, m.bootStepProfile, m.bootStepTools, m.bootStepHost,
        m.bootStepConnect, m.bootStepSettings, m.bootStepOpen,
      ],
      readyCaption: m.bootReady, slowCaption: m.bootSlow,
      done: BOOT_SCENE_STEPS.map(step => this.done.has(step)),
      ...(this.landing === undefined ? {} : { landing: this.landing }),
    }
  }

  private publish(): void {
    const surface = this.surface
    if (surface === undefined || surface.webContents.isDestroyed()) return
    this.revision++
    surface.webContents.send(BOOT_SCENE_IPC.changed, this.view())
  }

  private owned(event: IpcMainInvokeEvent): void {
    const surface = this.surface
    if (surface === undefined || event.sender !== surface.webContents
      || event.senderFrame !== surface.webContents.mainFrame || event.senderFrame.url !== page) {
      throw new Error('desktop boot scene: rejected unowned renderer')
    }
  }
}

/**
 * @param rect - Avatar box in product-document pixels; on Windows that document also spans the caption strip.
 * @param bounds - Main window content size.
 * @returns The box in boot-scene pixels, or null when it lies outside the scene.
 */
function sceneLanding(rect: MainTileRect, bounds: { readonly width: number; readonly height: number }): BootSceneLanding | null {
  const top = process.platform === 'win32' ? WINDOWS_TITLEBAR_HEIGHT : 0
  const landing = { x: rect.x, y: rect.y - top, size: rect.size }
  const inside = landing.x >= 0 && landing.x <= bounds.width && landing.y >= 0 && landing.y <= bounds.height - top
  return inside ? landing : null
}
