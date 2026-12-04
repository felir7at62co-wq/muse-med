/** Application-document report of the Main Bot avatar box, where the boot scene lands Muse. */
import { ipcRenderer, webFrame } from 'electron'
import { DESKTOP_IPC } from './ipc.ts'

/** Main Bot avatar box in product-document device-independent pixels: centre and edge length. */
export interface MainTileRect { readonly x: number; readonly y: number; readonly size: number }

// ds-bot marks the Main Bot tile with data-main-bot-tile; BotAvatar's `.bt-mark` inside it is the avatar box.
const TILE_AVATAR = '[data-main-bot-tile] .bt-mark'

/** Answer main's tile requests with the laid-out avatar box, or null when it does not appear in time. */
export function installMainTileReport(): void {
  ipcRenderer.on(DESKTOP_IPC.mainTileRequest, (_event, id: unknown, timeoutMs: unknown) => {
    if (typeof id !== 'number' || typeof timeoutMs !== 'number') return
    void findMainTile(timeoutMs).then((rect) => { ipcRenderer.send(DESKTOP_IPC.mainTile, id, rect) })
  })
}

/**
 * @param timeoutMs - Longest wait for the tile to be inserted and laid out.
 * @returns The avatar box once it has a size after two animation frames, or null at the deadline.
 */
export function findMainTile(timeoutMs: number): Promise<MainTileRect | null> {
  return new Promise((resolve) => {
    let observer: MutationObserver | undefined
    let settled = false
    const finish = (rect: MainTileRect | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      observer?.disconnect()
      resolve(rect)
    }
    const timer = setTimeout(() => { finish(null) }, timeoutMs)
    const measure = (avatar: Element): void => {
      observer?.disconnect()
      // The first frame lays out the inserted tile; the second runs after it has painted once.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const box = avatar.getBoundingClientRect()
          if (!avatar.isConnected || box.width <= 0) { watch(); return }
          const zoom = webFrame.getZoomFactor()
          finish({ x: (box.left + box.width / 2) * zoom, y: (box.top + box.height / 2) * zoom, size: box.width * zoom })
        })
      })
    }
    const watch = (): void => {
      if (settled) return
      const avatar = document.querySelector(TILE_AVATAR)
      if (avatar !== null) { measure(avatar); return }
      observer = new MutationObserver(() => {
        const inserted = document.querySelector(TILE_AVATAR)
        if (inserted !== null) measure(inserted)
      })
      observer.observe(document.documentElement, { childList: true, subtree: true })
    }
    watch()
  })
}
