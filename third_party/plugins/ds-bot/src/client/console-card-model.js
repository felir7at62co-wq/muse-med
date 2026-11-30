// Console cards in a Bot's chat (tool `muse_console_card`): which card may hold a live console page, and what a card's call
// asks for. No React and no network here, so a test can run it without a browser.

export const CONSOLE_TOOL = 'muse_console_card'
/** The lease key the desktop gives console pages its own signed-in partition for. */
export const CONSOLE_WORKSPACE = 'muse-console'
/** Console pages open at once; each holds one of the console's few push streams per account. */
export const CONSOLE_LIVE_MAX = 3

/**
 * The page a card's call names, or nothing when the call is not a console card.
 * @param {{ kind?: string, url?: unknown, title?: unknown, board?: unknown } | undefined} meta - The call's presentation fields.
 * @returns {{ url: string, title: string, board: string } | undefined} An https page (http only on loopback), its heading and board.
 */
export function consolePageOf(meta) {
  if (meta?.kind !== CONSOLE_TOOL || typeof meta.url !== 'string') return undefined
  let url
  try { url = new URL(meta.url) } catch { return undefined }
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return undefined
  if (url.username || url.password) return undefined
  return { url: url.href, title: typeof meta.title === 'string' && meta.title ? meta.title : '', board: typeof meta.board === 'string' ? meta.board : '' }
}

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
 * Seats for live console pages: at most `max` cards hold one; a card that takes a seat when all are held sends the one held
 * longest back to its folded state.
 * @param {number} [max] - Seats.
 * @returns {{ take(id: string, fold: () => void): void, leave(id: string): void, held(): string[] }}
 */
export function createLiveSeats(max = CONSOLE_LIVE_MAX) {
  const seats = new Map()
  return {
    take(id, fold) {
      seats.delete(id)
      seats.set(id, fold)
      while (seats.size > max) {
        const [oldest, folds] = seats.entries().next().value
        seats.delete(oldest)
        folds()
      }
    },
    leave(id) { seats.delete(id) },
    held: () => [...seats.keys()],
  }
}
