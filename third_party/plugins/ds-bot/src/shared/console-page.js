/** The console tool result understood by the full chat card and the phone's link. */
export const CONSOLE_TOOL = 'muse_console_card'

/**
 * The page a card's call names, or nothing when the call is not a console card.
 * @param {{ kind?: string, url?: unknown, title?: unknown, board?: unknown } | undefined} meta - The call's presentation fields.
 * @returns {{ url: string, title: string, board: string, figures?: object } | undefined} An https page (http only on loopback), its heading
 *   and board, and the figures a small card draws (usage, quota, records) when the tool gave them.
 */
export function consolePageOf(meta) {
  if (meta?.kind !== CONSOLE_TOOL || typeof meta.url !== 'string') return undefined
  let url
  try { url = new URL(meta.url) } catch { return undefined }
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return undefined
  if (url.username || url.password) return undefined
  const figures = typeof meta.figures === 'object' && meta.figures !== null && !Array.isArray(meta.figures) ? meta.figures : undefined
  return { url: url.href, title: typeof meta.title === 'string' && meta.title ? meta.title : '', board: typeof meta.board === 'string' ? meta.board : '',
    ...(figures === undefined ? {} : { figures }) }
}
