// Console cards in a Bot's chat (tool `muse_console_card`): which card may hold a live console page, and what a card's call
// asks for. No React and no network here, so a test can run it without a browser.

export { CONSOLE_TOOL, consolePageOf } from '../shared/console-page.js'
/** The lease key the desktop gives console pages its own signed-in partition for. */
export const CONSOLE_WORKSPACE = 'muse-console'
/** Console pages open at once; each holds one of the console's few push streams per account. */
export const CONSOLE_LIVE_MAX = 3

/**
 * The address a card's live page opens: the console's embedded view of the page.
 * @param {string} url - The page as the tool named it.
 * @returns {string} The same page with `embed=card`, its fragment kept.
 */
export function embeddedUrl(url) {
  const next = new URL(url)
  next.searchParams.set('embed', 'card')
  return next.href
}

/**
 * Whether a page can open in a frame of the chat itself: the web client served from the console's own origin (the gateway's
 * relay), where the browser already holds the person's console sign-in.
 * @param {string} url - The page as the tool named it.
 * @param {string} here - The chat page's own origin.
 * @returns {boolean} True when both share one origin.
 */
export function framesHere(url, here) {
  try { return new URL(url).origin === here } catch { return false }
}

/**
 * Seats for live console pages: at most `max` cards hold one; a card that takes a seat when all are held sends the one held
 * longest back to its folded state, and when a seat is left the card folded last opens again.
 * @param {number} [max] - Seats.
 * @returns {{ take(id: string, fold: () => void, unfold?: () => void): void, leave(id: string): void, held(): string[] }}
 */
export function createLiveSeats(max = CONSOLE_LIVE_MAX) {
  const seats = new Map()
  const folded = []
  return {
    take(id, fold, unfold) {
      seats.delete(id)
      const waiting = folded.findIndex(entry => entry.id === id)
      if (waiting >= 0) folded.splice(waiting, 1)
      seats.set(id, { fold, unfold })
      while (seats.size > max) {
        const [oldest, entry] = seats.entries().next().value
        seats.delete(oldest)
        if (entry.unfold !== undefined) folded.push({ id: oldest, unfold: entry.unfold })
        entry.fold()
      }
    },
    leave(id) {
      if (!seats.delete(id)) return
      const next = folded.pop()
      next?.unfold()
    },
    held: () => [...seats.keys()],
  }
}
