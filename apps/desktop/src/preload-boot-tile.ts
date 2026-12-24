/** Application-document report of the greeting mark where the boot scene hands off to Muse. */
import { ipcRenderer, webFrame } from 'electron'
import { DESKTOP_IPC } from './ipc.ts'

/** Greeting mark box in product-document device-independent pixels, as centre and edge length. */
export interface MainTileRect { readonly x: number; readonly y: number; readonly size: number }

/** Answer main's landing requests with the laid-out canvas box, or null when the page has no greeting. */
export function installMainTileReport(): void {
  ipcRenderer.on(DESKTOP_IPC.mainTileRequest, (_event, id: unknown, timeoutMs: unknown) => {
    if (typeof id !== 'number' || typeof timeoutMs !== 'number') return
    void findMainTile(timeoutMs).then((rect) => { ipcRenderer.send(DESKTOP_IPC.mainTile, id, rect) })
  })
}

/**
 * @param timeoutMs - Longest wait for the greeting to be inserted and laid out.
 * @returns The visible canvas after first paint, or null on conversation restore, another panel or timeout.
 */
export function findMainTile(timeoutMs: number): Promise<MainTileRect | null> {
  return new Promise((resolve) => {
    let frame: number | undefined
    const finish = (rect: MainTileRect | null): void => {
      clearTimeout(timer)
      if (frame !== undefined) cancelAnimationFrame(frame)
      observer.disconnect()
      resolve(rect)
    }
    const timer = setTimeout(() => { finish(null) }, timeoutMs)
    const measure = (): void => {
      frame = undefined
      // Inactive conversation panels can remain mounted behind the visible page.
      for (const canvas of document.querySelectorAll('[data-muse-poetry] canvas')) {
        const box = canvas.getBoundingClientRect()
        if (box.width <= 0 || box.height <= 0 || canvas.closest('[data-muse-poetry]')?.closest('[hidden], [aria-hidden="true"]')) continue
        const zoom = webFrame.getZoomFactor()
        finish({ x: (box.left + box.width / 2) * zoom, y: (box.top + box.height / 2) * zoom, size: box.width * zoom })
        return
      }
      for (const panel of document.querySelectorAll('[data-conversation-content][data-content-phase="active"], [data-global-panel]')) {
        if (panel.getBoundingClientRect().width > 0) { finish(null); return }
      }
    }
    const schedule = (): void => {
      if (frame !== undefined) return
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(measure) })
    }
    const observer = new MutationObserver(schedule)
    observer.observe(document.documentElement, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ['data-content-phase', 'data-global-panel', 'hidden', 'aria-hidden', 'class', 'style'],
    })
    schedule()
  })
}
