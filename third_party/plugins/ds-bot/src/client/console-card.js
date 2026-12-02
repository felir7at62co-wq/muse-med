// A console page in a Bot's chat (tool `muse_console_card`). On the desktop the card holds the live page in a webview of the
// desktop's console partition, where the desktop has put the person's Muse login; the chat never sees that login. The page is
// the console's embedded view, so its own buttons, rules and live updates work as on the website. At most three cards hold a
// live page; the others fold to their heading and open again on a click. In the web client served from the console's own
// origin the page opens in a frame on the browser's own sign-in; anywhere else the card offers a link instead.
import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CONSOLE_TOOL, CONSOLE_WORKSPACE, consolePageOf, embeddedUrl, framesHere } from './console-card-model.js'
import { ConsoleFigures } from './console-figures.js'
import { t } from './i18n.js'

export { CONSOLE_TOOL }

const HEIGHT = 620

const desktopBrowser = () => (window.dshDesktop?.protocolVersion === 1 ? window.dshDesktop.browser : undefined)

const OutIcon = () => h('svg', { width: 14, height: 14, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
  h('path', { d: 'M11 4h5v5M16 4l-7 7M8 5H5.5A1.5 1.5 0 0 0 4 6.5v8A1.5 1.5 0 0 0 5.5 16h8a1.5 1.5 0 0 0 1.5-1.5V12' }))

/**
 * Put the live page into an element: lease the console partition, make the webview, load the page once the guest is ready.
 * @param {HTMLElement} box - Where the webview goes; it is never moved, so the page does not load again.
 * @param {{ browser: object, url: string, refused: () => void, escape: () => void }} options - The desktop bridge, the page, what to do
 *   when the desktop gives no signed-in page (signed out, or another origin), and what Escape inside the page does.
 * @returns {() => void} Takes the page away and gives the lease back.
 */
function mountPage(box, { browser, url, refused, escape }) {
  let stopped = false
  let lease
  let element
  const unsubscribe = []
  void (async () => {
    try {
      const page = embeddedUrl(url)
      const reservation = await browser.acquire(CONSOLE_WORKSPACE, undefined, page)
      if (stopped) { await browser.release(reservation.lease).catch(() => {}); return }
      lease = reservation.lease
      element = document.createElement('webview')
      element.setAttribute('name', reservation.lease)
      element.setAttribute('partition', reservation.partition)
      // A link that opens a new tab: another origin goes to the system browser (the desktop does that), the console's own opens here.
      element.setAttribute('allowpopups', '')
      element.setAttribute('src', `about:blank#${reservation.lease}`)
      unsubscribe.push(browser.onOpenRequested(reservation.lease, (next) => { void element.loadURL(next).catch(() => {}) }))
      if (typeof browser.onEscape === 'function') unsubscribe.push(browser.onEscape(reservation.lease, escape))
      element.className = 'bt-console-view'
      let loaded = false
      element.addEventListener('dom-ready', () => {
        if (loaded) return
        loaded = true
        void element.loadURL(page).catch(() => { if (!stopped) refused() })
      })
      box.append(element)
    } catch {
      // The desktop refuses a console page while the person is signed out of Muse: the card offers the link instead.
      if (!stopped) refused()
    }
  })()
  return () => {
    stopped = true
    for (const stop of unsubscribe) stop()
    element?.remove()
    if (lease !== undefined) void browser.release(lease).catch(() => {})
  }
}

/**
 * Put the live page into an element as a frame of the chat's own origin; Escape inside the page reaches the card.
 * @param {HTMLElement} box - Where the frame goes.
 * @param {{ url: string, escape: () => void }} options - The page and what Escape inside it does.
 * @returns {() => void} Takes the page away.
 */
function mountFrame(box, { url, escape }) {
  const frame = document.createElement('iframe')
  frame.className = 'bt-console-view'
  frame.setAttribute('referrerpolicy', 'same-origin')
  frame.src = embeddedUrl(url)
  const onKey = (event) => { if (event.key === 'Escape') escape() }
  let inner
  const onLoad = () => {
    inner?.removeEventListener('keydown', onKey)
    // The console's own origin: its document can be listened to; a page of another origin (a redirect) just has no Escape.
    try { inner = frame.contentWindow ?? undefined; inner?.addEventListener('keydown', onKey) } catch { inner = undefined }
  }
  frame.addEventListener('load', onLoad)
  box.append(frame)
  return () => {
    frame.removeEventListener('load', onLoad)
    try { inner?.removeEventListener('keydown', onKey) } catch { /* The frame went to another origin; nothing of ours is left on it. */ }
    frame.remove()
  }
}

/** The card of a `muse_console_card` call, drawn as its own block in the conversation. */
export function ConsoleCard({ block, hold, callId, full, setFull, consoleSeats }) {
  const page = consolePageOf(block?.meta)
  const box = useRef(null)
  const [live, setLive] = useState(true)
  const [linkOnly, setLinkOnly] = useState(false)
  const browser = desktopBrowser()
  const framed = browser === undefined && page !== undefined && framesHere(page.url, window.location.origin)
  const leave = useRef(setFull)
  leave.current = setFull
  useLayoutEffect(() => {
    hold(page !== undefined)
    return () => hold(false)
  }, [hold, page?.url])
  // A small card (figures) shows its live page only in full screen; a page card shows it while it holds a seat.
  const showPage = page?.figures === undefined ? live : full === true
  useEffect(() => {
    if (page === undefined || (browser === undefined && !framed) || linkOnly || !showPage || box.current === null) return undefined
    const id = String(callId ?? page.url)
    // A small card that loses its seat leaves full screen and shows its figures again; a page card folds and opens again later.
    if (page.figures === undefined) consoleSeats?.take(id, () => setLive(false), () => setLive(true))
    else consoleSeats?.take(id, () => leave.current?.(false))
    const escape = () => leave.current?.(false)
    const stop = browser === undefined ? mountFrame(box.current, { url: page.url, escape })
      : mountPage(box.current, { browser, url: page.url, refused: () => setLinkOnly(true), escape })
    return () => { consoleSeats?.leave(id); stop() }
  }, [page?.url, showPage, browser, framed, linkOnly])
  if (page === undefined) return null
  const title = page.title || t('Console')
  const outside = h('a', { className: 'bt-console-out', href: page.url, target: '_blank', rel: 'noopener noreferrer', title: t('Open in the console'), 'aria-label': t('Open in the console') }, h(OutIcon))
  const link = h('a', { className: 'bt-console-btn', href: page.url, target: '_blank', rel: 'noopener noreferrer' }, h(OutIcon), t('Open in the console'))
  const figures = page.figures === undefined ? null : h(ConsoleFigures, { board: page.board, figures: page.figures })
  if ((browser === undefined && !framed) || linkOnly) {
    if (figures === null) return h('div', { className: 'bt-console bt-console-link' }, h('b', null, title), h('span', { className: 'bt-console-sp' }), link)
    return h('div', { className: 'bt-console' }, h('div', { className: 'bt-console-head' }, h('b', null, title), h('span', { className: 'bt-console-sp' }), link), figures)
  }
  if (figures !== null && !showPage) {
    return h('div', { className: 'bt-console' }, h('div', { className: 'bt-console-head' }, h('b', null, title), h('span', { className: 'bt-console-sp' }), outside), figures)
  }
  return h('div', { className: `bt-console${showPage ? '' : ' folded'}` },
    h('div', { className: 'bt-console-head' }, h('b', null, title), h('span', { className: 'bt-console-sp' }),
      showPage ? null : h('button', { type: 'button', className: 'bt-console-btn', onClick: () => setLive(true) }, t('Open')), outside),
    showPage ? h('div', { ref: box, className: 'bt-console-body', style: full ? undefined : { height: `${HEIGHT}px` } }) : null)
}

export const CONSOLE_CARD_CSS = `
.bt-console{border:.5px solid var(--bt-line-2);border-radius:16px;background:var(--bt-card);overflow:hidden;color:var(--bt-ink);font-size:13px;display:flex;flex-direction:column;container-type:inline-size}
.bt-console-head{display:flex;align-items:center;gap:8px;min-height:44px;padding:0 48px 0 16px;border-bottom:.5px solid var(--bt-line)}
.bt-console.folded .bt-console-head{border-bottom:0}
.bt-console-head b{font-size:14px;font-weight:600}
.bt-console-sp{flex:1}
.bt-console-out{display:grid;place-items:center;width:28px;height:28px;border-radius:8px;color:var(--bt-ink-2)}
.bt-console-out:hover{background:var(--bt-hover);color:var(--bt-ink)}
.bt-console-btn{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 12px;border-radius:999px;border:.5px solid var(--bt-line-2);background:transparent;color:var(--bt-ink);font:inherit;text-decoration:none;cursor:pointer}
.bt-console-btn:hover{background:var(--bt-hover)}
.bt-console-link{flex-direction:row;align-items:center;gap:8px;padding:12px 48px 12px 16px}
.bt-console-body{position:relative;min-height:0}
.bt-console-view{display:flex;width:100%;height:100%;border:0}
.bt-card-block.full .bt-console{height:100%}
.bt-card-block.full .bt-console-body{flex:1}
`
