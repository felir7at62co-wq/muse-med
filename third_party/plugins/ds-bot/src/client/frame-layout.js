// The Bot shell's frame geometry: the left column (open, avatar rail, drawer or
// hidden), the Bot panel and the conversation share the window. The conversation
// keeps at least MIN_CHAT px beside a panel and OPEN_CHAT px beside the open column;
// the column folds to a rail of avatars before the chat is squeezed, and in a window
// narrower than RAIL_MIN_WINDOW the rail goes too; an open panel that no longer fits
// folds away or covers the chat. These rules are pure so tests can drive them; the DOM side lives in
// frame-watch.js.
import { STORAGE } from './storage.js'

export const MIN_CHAT = 420
export const RAIL_WIDTH = 88
// Muse: the open column stays open only while the chat keeps this much beside it, so a window
// of half a screen folds the column to the rail and the conversation has the room.
export const OPEN_CHAT = 520
// Muse: below this window width the rail gives its room to the chat too; the top-left switch
// then brings the column back as a drawer over the conversation.
export const RAIL_MIN_WINDOW = 560
export const PANEL_MIN = { details: 320, browser: 360, side: 320, workspace: 360 }
// The shell collapses its own sidebar below this width.
export const DSH_NARROW = 1024
// What the shell's collapsed track takes from the window. A phone-width shell parks the
// whole sidebar off-canvas: it keeps its full width but leaves no room to subtract.
export const trackRoom = ({ width, right }) => Math.max(0, Math.min(width, right))

// The open column's width range; a drag released short of RAIL_SNAP lands on the rail.
export const SIDEBAR_MIN = 264
export const SIDEBAR_MAX = 420
export const FALLBACK_SIDEBAR_WIDTH = 280
export const RAIL_SNAP = (RAIL_WIDTH + SIDEBAR_MIN) / 2

/**
 * The width the collapsed shell sidebar still takes, from what the frame shows.
 * `measured` is the column's settled width while the shell reports itself collapsed.
 * `collapsed === null` means the frame has no sidebar column at all, so there is no
 * track to subtract: the narrow web shell on a phone keeps none, and a platform guess
 * would push the chat short by the same amount, under our rail (#1084). While the
 * shell slides its sidebar the widths in between are not settled, so the last stands.
 * @param {{measured: number|null, collapsed: boolean|null, animating?: boolean, last: number}} input
 * @returns {number}
 */
export const nextCollapsedWidth = ({ measured, collapsed, animating = false, last }) => {
  if (animating) return last
  if (collapsed === null) return 0
  if (collapsed === true) return measured ?? 0
  return last
}

/**
 * @param {{viewport: number, sidebarWidth: number,
 *   pref: 'open'|'rail'|'hidden', drawer?: boolean,
 *   panel: null | {view: string, yielded: boolean}}} input
 * @returns {{left: 'open'|'rail'|'drawer'|'hidden', panel: 'none'|'shown'|'folded'|'overlay', column: number, room: number}}
 *   `column` is what the left column occupies: its full width when open, nothing
 *   when hidden, else the rail's — a drawer floats over the rail's place, so the
 *   chat does not move under it. New chat, Bot exchanges and voice mode start at
 *   this edge. `room` is the width the panel and the conversation share: the
 *   viewport minus `column`.
 */
export function frameLayout({ viewport, sidebarWidth, pref, drawer = false, panel = null }) {
  const fits = pref === 'open' && viewport >= sidebarWidth + OPEN_CHAT
  const narrow = viewport < RAIL_MIN_WINDOW
  let left = pref === 'hidden' ? 'hidden' : fits ? 'open' : drawer && (pref === 'open' || narrow) ? 'drawer' : narrow ? 'hidden' : 'rail'
  // A drawer floats over the rail's place, or over nothing where there is no rail.
  let occupied = left === 'open' ? sidebarWidth : left === 'hidden' || narrow ? 0 : RAIL_WIDTH
  let panelState = 'none'
  if (panel !== null) {
    const need = (PANEL_MIN[panel.view] ?? PANEL_MIN.details) + MIN_CHAT
    if (occupied + need <= viewport) panelState = 'shown'
    else if (panel.yielded === true) {
      // A panel the user asks to see takes the column's room: it falls back to
      // the rail, and covers the conversation only when even that is not enough.
      if (left !== 'hidden') { left = narrow ? 'hidden' : 'rail'; occupied = narrow ? 0 : RAIL_WIDTH }
      panelState = occupied + need <= viewport ? 'shown' : 'overlay'
    } else panelState = 'folded'
  }
  return { left, panel: panelState, column: occupied, room: Math.max(0, viewport - occupied) }
}

/**
 * Where a drag of the column's edge to `x` lands: short of RAIL_SNAP the rail;
 * past it an open column of that width, docked while the chat keeps OPEN_CHAT
 * beside it, else floating as a drawer.
 * @returns {{left: 'rail'|'open'|'drawer', width: number}}
 */
export function dragColumn(x, viewport) {
  if (x < RAIL_SNAP) return { left: 'rail', width: RAIL_WIDTH }
  const docks = viewport >= SIDEBAR_MIN + OPEN_CHAT
  const high = docks ? Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, viewport - OPEN_CHAT)) : SIDEBAR_MAX
  return { left: docks ? 'open' : 'drawer', width: Math.round(Math.max(SIDEBAR_MIN, Math.min(x, high))) }
}

/**
 * What the column's switch (the shell's sidebar shortcut, or the narrow window's top-left button) does.
 * In a window narrower than RAIL_MIN_WINDOW, where no column shows, it floats the column over the chat
 * as a drawer and puts it away again without changing the preference; a column hidden earlier comes back
 * as that drawer at the first press. Elsewhere it moves the column between open and the rail, so the
 * column never leaves the window and its edge can always be dragged (owner 12-01: the layout changes by
 * dragging the edge alone); a column hidden before that comes back as the one it hid.
 * @param {{viewport: number, pref: 'open'|'rail'|'hidden', shown: 'open'|'rail', drawer: boolean}} now
 * @returns {{pref: 'open'|'rail'|'hidden', drawer: boolean}}
 */
export function switchColumn({ viewport, pref, shown, drawer }) {
  if (viewport >= RAIL_MIN_WINDOW) return { pref: pref === 'open' ? 'rail' : pref === 'rail' ? 'open' : shown, drawer: false }
  if (pref === 'hidden') return { pref: shown, drawer: true }
  return { pref, drawer: !drawer }
}

// The shell measures the window on its own frame, a beat apart from us, and
// re-applies its own rule when it does: a flip this soon after a width change is
// the shell settling, not a gesture.
export const RESIZE_SETTLE_MS = 500
// A flip of the shell's collapsed flag counts as the user's own switch gesture
// only when we did not request it, the width has settled, and it stayed on one
// side of the auto-collapse line (a crossing is the shell's own rule firing).
export const userSidebarToggle = ({ before, after, requested = false, sinceResize = Infinity }) =>
  before.collapsed !== after.collapsed && !requested && sinceResize >= RESIZE_SETTLE_MS
  && (before.viewport < DSH_NARROW) === (after.viewport < DSH_NARROW)

// The user's column survives restarts: `pref` is 'open' by default, 'rail' after a drag down to
// it; `shown` is the column last shown; `width` is the open column's. A column saved hidden, from
// before the layout changed by dragging alone, comes back as the rail.
const PREFS = ['open', 'rail', 'hidden']
export function readSidebar(storage = globalThis.localStorage) {
  try {
    const saved = JSON.parse(storage.getItem(STORAGE.sidebar) ?? 'null')
    const pref = saved?.pref === 'hidden' ? 'rail' : PREFS.includes(saved?.pref) ? saved.pref : 'open'
    const shown = saved?.shown === 'rail' ? 'rail' : 'open'
    const width = Number.isFinite(saved?.width) ? Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, saved.width)) : FALLBACK_SIDEBAR_WIDTH
    return { pref, shown, width }
  } catch { return { pref: 'open', shown: 'open', width: FALLBACK_SIDEBAR_WIDTH } }
}
export function writeSidebar(value, storage = globalThis.localStorage) {
  try { storage.setItem(STORAGE.sidebar, JSON.stringify(value)) } catch { /* storage unavailable */ }
}
