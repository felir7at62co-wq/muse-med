/** Locate the main Bot avatar, with the native greeting as the fallback for ordinary sessions. */
import { ipcRenderer, webFrame } from 'electron'
import { DESKTOP_IPC } from './ipc.ts'

/** Landing target in product-document device-independent pixels, as centre and edge length. */
export interface MainTileRect { readonly x: number; readonly y: number; readonly size: number }

/** Answer each landing request after first paint, or report that there is no visible target. */
export function installMainTileReport(): void {
  ipcRenderer.on(DESKTOP_IPC.mainTileRequest, (_event, id: unknown, timeoutMs: unknown) => {
    if (typeof id !== 'number' || typeof timeoutMs !== 'number') return
    void findMainTile(timeoutMs).then((rect) => { ipcRenderer.send(DESKTOP_IPC.mainTile, id, rect) })
  })
}

/**
 * @param timeoutMs - Longest wait for the landing target to be inserted and laid out.
 * @returns A visible target after first paint, or null on panel restore without a target or timeout.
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
      // The greeting may still be mounted behind the Bot. Decorative images inside both targets are aria-hidden.
      for (const selector of ['[data-main-bot-tile] .bt-mark', '[data-muse-poetry] canvas']) {
        for (const target of document.querySelectorAll(selector)) {
          const container = target.closest('[data-main-bot-tile], [data-muse-poetry]')
          if (container?.closest('[hidden], [aria-hidden="true"]')) continue
          const box = target.getBoundingClientRect()
          if (box.width <= 0 || box.height <= 0) continue
          const x = box.left + box.width / 2
          const y = box.top + box.height / 2
          if (x < 0 || x > window.innerWidth || y < 0 || y > window.innerHeight) continue
          const zoom = webFrame.getZoomFactor()
          finish({ x: x * zoom, y: y * zoom, size: box.width * zoom })
          return
        }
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
      attributeFilter: ['data-main-bot-tile', 'data-content-phase', 'data-global-panel', 'hidden', 'aria-hidden', 'class', 'style'],
    })
    schedule()
  })
}
