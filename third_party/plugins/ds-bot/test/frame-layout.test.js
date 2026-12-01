import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  RAIL_WIDTH, RAIL_SNAP, SIDEBAR_MIN, SIDEBAR_MAX, MIN_CHAT, OPEN_CHAT, RAIL_MIN_WINDOW, FALLBACK_SIDEBAR_WIDTH,
  frameLayout, dragColumn, switchColumn, trackRoom, nextCollapsedWidth, userSidebarToggle, readSidebar, writeSidebar,
} from '../src/client/frame-layout.js'
import { createSource } from '../src/client/sources.js'
import { teamActions } from '../src/client/team-actions.js'

// The window, the shell sidebar's track width and what is open decide which left
// column shows and how the Bot panel sits; the chat keeps MIN_CHAT.
const at = (viewport, sidebarWidth, { pref = 'open', drawer = false, panel = null } = {}) =>
  frameLayout({ viewport, sidebarWidth, pref, drawer, panel })
const details = (yielded = false) => ({ view: 'details', yielded })
const browser = (yielded = false) => ({ view: 'browser', yielded })

test('a wide window keeps the open column and a shown panel', () => {
  const layout = at(1400, 280, { panel: details() })
  assert.deepEqual({ left: layout.left, panel: layout.panel }, { left: 'open', panel: 'shown' })
  assert.equal(layout.room, 1400 - 280)
})

test('the panel folds when column, panel and chat together do not fit', () => {
  // 280 + 320 + 420 = 1020 > 1000.
  const layout = at(1000, 280, { panel: details() })
  assert.deepEqual({ left: layout.left, panel: layout.panel }, { left: 'open', panel: 'folded' })
})

test('a yielded panel gets its room back from the rail', () => {
  // 88 + 320 + 420 = 828 <= 1000.
  const layout = at(1000, 280, { panel: details(true) })
  assert.deepEqual({ left: layout.left, panel: layout.panel }, { left: 'rail', panel: 'shown' })
  assert.equal(layout.room, 1000 - RAIL_WIDTH)
})

test('a yielded browser panel shows beside the rail, and only covers the chat below its minimum', () => {
  // 88 + 360 + 420 = 868.
  assert.equal(at(1000, 280, { panel: browser(true) }).panel, 'shown')
  const layout = at(760, 280, { panel: browser(true) })
  assert.deepEqual({ left: layout.left, panel: layout.panel }, { left: 'rail', panel: 'overlay' })
})

test('without a panel the column stays open while the chat fits, then folds to the rail', () => {
  // 280 + 520 = 800 <= 800, > 690.
  assert.equal(at(800, 280).left, 'open')
  assert.equal(at(800, 280).room, 800 - 280)
  assert.equal(at(690, 280).left, 'rail')
  assert.equal(at(690, 280).room, 690 - RAIL_WIDTH)
  assert.equal(at(690, 280, { drawer: true }).left, 'drawer')
  // A drawer floats over the rail's place: the chat keeps the room it had beside the rail.
  assert.equal(at(690, 280, { drawer: true }).room, 690 - RAIL_WIDTH)
})

// Muse: a window of half a screen gives the chat the room: the open column folds to the rail
// once the chat would have less than OPEN_CHAT beside it. Narrower than RAIL_MIN_WINDOW, the
// rail goes too and the chat takes the whole width; the column comes back only as a drawer
// over the chat, and a panel the user opens covers the chat beside nothing.
test('half a screen folds the column to the rail, and a phone-width window shows no column at all', () => {
  assert.equal(OPEN_CHAT, 520)
  assert.equal(RAIL_MIN_WINDOW, 560)
  for (const viewport of [720, 756, 640, RAIL_MIN_WINDOW]) {
    const layout = at(viewport, 280)
    assert.deepEqual({ left: layout.left, room: layout.room }, { left: 'rail', room: viewport - RAIL_WIDTH }, `${viewport}`)
  }
  for (const viewport of [RAIL_MIN_WINDOW - 1, 480, 390]) {
    for (const pref of ['open', 'rail']) {
      assert.deepEqual(at(viewport, 280, { pref }), { left: 'hidden', panel: 'none', column: 0, room: viewport }, `${viewport} ${pref}`)
      // The switch floats the column over the chat, which keeps its whole width.
      assert.deepEqual(at(viewport, 280, { pref, drawer: true }), { left: 'drawer', panel: 'none', column: 0, room: viewport }, `${viewport} ${pref} drawer`)
    }
    assert.equal(at(viewport, 280, { pref: 'hidden', drawer: true }).left, 'hidden')
    // A panel the user opens covers the chat; one that only follows the chat stays folded.
    assert.deepEqual(at(viewport, 280, { panel: details(true) }), { left: 'hidden', panel: 'overlay', column: 0, room: viewport })
    assert.deepEqual(at(viewport, 280, { drawer: true, panel: details(true) }), { left: 'hidden', panel: 'overlay', column: 0, room: viewport })
    assert.equal(at(viewport, 280, { panel: details() }).panel, 'folded')
  }
})

test('a rail preference keeps the rail beside a shown panel', () => {
  const layout = at(1400, 280, { pref: 'rail', panel: details() })
  assert.deepEqual({ left: layout.left, panel: layout.panel }, { left: 'rail', panel: 'shown' })
  assert.equal(layout.room, 1400 - RAIL_WIDTH)
})

test('a sidebar widened in Agent mode still folds the panel first', () => {
  // 420 + 320 + 420 = 1160 > 1100.
  const layout = at(1100, 420, { panel: details() })
  assert.deepEqual({ left: layout.left, panel: layout.panel }, { left: 'open', panel: 'folded' })
})

test('a folded panel in a drawer window keeps the drawer until the panel yields it', () => {
  const layout = at(690, 280, { drawer: true, panel: details() })
  assert.deepEqual({ left: layout.left, panel: layout.panel }, { left: 'drawer', panel: 'folded' })
  assert.equal(at(690, 280, { drawer: true, panel: details(true) }).left, 'rail')
})

test('an unknown panel view folds by the details minimum', () => {
  assert.equal(at(1000, 280, { panel: { view: 'mystery', yielded: false } }).panel, 'folded')
})

// The switch hides the whole column: nothing is left beside the chat.
test('a hidden column takes no room, and a panel shows or covers beside nothing', () => {
  const layout = at(1000, 280, { pref: 'hidden', panel: details() })
  assert.deepEqual({ left: layout.left, panel: layout.panel, room: layout.room }, { left: 'hidden', panel: 'shown', room: 1000 })
  assert.equal(at(600, 280, { pref: 'hidden', panel: details() }).panel, 'folded')
  assert.deepEqual(at(600, 280, { pref: 'hidden', panel: details(true) }), { left: 'hidden', panel: 'overlay', column: 0, room: 600 })
})

// Owner 12-01: the column's layout changes by dragging its edge alone, so in a window wide enough for a
// column the switch never takes it out of the window: it moves it between open and the rail.
test('in a window wide enough for a column the switch moves it between open and the rail, never hiding it', () => {
  for (const viewport of [RAIL_MIN_WINDOW, 1280]) {
    assert.deepEqual(switchColumn({ viewport, pref: 'open', shown: 'open', drawer: false }), { pref: 'rail', drawer: false })
    assert.deepEqual(switchColumn({ viewport, pref: 'rail', shown: 'rail', drawer: false }), { pref: 'open', drawer: false })
    assert.deepEqual(switchColumn({ viewport, pref: 'hidden', shown: 'rail', drawer: false }), { pref: 'rail', drawer: false })
  }
})

// Muse: in a window too narrow for any column the switch floats the drawer and puts it away,
// leaving the preference; a column hidden earlier, in a wider window, comes back as the drawer
// at the first press instead of only changing the preference while nothing shows.
test('in a phone-width window the switch floats the column, even one hidden earlier', () => {
  for (const shown of ['open', 'rail']) {
    assert.deepEqual(switchColumn({ viewport: 390, pref: shown, shown, drawer: false }), { pref: shown, drawer: true })
    assert.deepEqual(switchColumn({ viewport: 390, pref: shown, shown, drawer: true }), { pref: shown, drawer: false })
    const back = switchColumn({ viewport: 390, pref: 'hidden', shown, drawer: false })
    assert.deepEqual(back, { pref: shown, drawer: true })
    assert.equal(at(390, 280, { pref: back.pref, drawer: back.drawer }).left, 'drawer')
    // A window wide enough for a column has no drawer: the switch moves the column between open and the rail.
    assert.deepEqual(switchColumn({ viewport: RAIL_MIN_WINDOW, pref: shown, shown, drawer: true }), { pref: shown === 'open' ? 'rail' : 'open', drawer: false })
    assert.deepEqual(switchColumn({ viewport: 1280, pref: 'hidden', shown, drawer: false }), { pref: shown, drawer: false })
  }
})

// The edge drag: a width in the open range, docked while the chat keeps its
// room; short of the snap point the rail.
test('a drag short of the snap point lands on the rail', () => {
  assert.deepEqual(dragColumn(RAIL_SNAP - 1, 1400), { left: 'rail', width: RAIL_WIDTH })
  assert.deepEqual(dragColumn(30, 1400), { left: 'rail', width: RAIL_WIDTH })
})

test('a drag past the snap point opens a column within its width range', () => {
  assert.deepEqual(dragColumn(RAIL_SNAP, 1400), { left: 'open', width: SIDEBAR_MIN })
  assert.deepEqual(dragColumn(333.4, 1400), { left: 'open', width: 333 })
  assert.deepEqual(dragColumn(900, 1400), { left: 'open', width: SIDEBAR_MAX })
  // The chat keeps OPEN_CHAT beside a docked column.
  assert.deepEqual(dragColumn(400, 800), { left: 'open', width: 800 - OPEN_CHAT })
})

test('a drag past the snap point on a window too narrow to dock floats a drawer', () => {
  assert.deepEqual(dragColumn(300, 600), { left: 'drawer', width: 300 })
  assert.deepEqual(dragColumn(500, 600), { left: 'drawer', width: SIDEBAR_MAX })
})

test('the saved column reads back, and anything unknown falls back to the open default', () => {
  const store = new Map()
  const storage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) }
  assert.deepEqual(readSidebar(storage), { pref: 'open', shown: 'open', width: FALLBACK_SIDEBAR_WIDTH })
  writeSidebar({ pref: 'rail', shown: 'rail', width: 350 }, storage)
  assert.deepEqual(readSidebar(storage), { pref: 'rail', shown: 'rail', width: 350 })
  // A column saved hidden comes back as the rail: nothing hides it any more, and the rail's edge drags it open.
  writeSidebar({ pref: 'hidden', shown: 'open', width: 350 }, storage)
  assert.deepEqual(readSidebar(storage), { pref: 'rail', shown: 'open', width: 350 })
  writeSidebar({ pref: 'odd', shown: 'odd', width: 9999 }, storage)
  assert.deepEqual(readSidebar(storage), { pref: 'open', shown: 'open', width: SIDEBAR_MAX })
  store.set('ds-bot:sidebar', 'rail')
  assert.deepEqual(readSidebar(storage), { pref: 'open', shown: 'open', width: FALLBACK_SIDEBAR_WIDTH })
})

// A flip of the shell's collapsed flag is the user's switch gesture only when we
// did not request it and the window stayed on one side of the auto-collapse line.
test('a sidebar flip we requested is not a user toggle', () => {
  const before = { collapsed: false, viewport: 1400 }
  assert.equal(userSidebarToggle({ before, after: { collapsed: true, viewport: 1400 }, requested: true }), false)
})

test('a flip across the auto-collapse line is the shell rule, not a gesture', () => {
  const before = { collapsed: false, viewport: 1100 }
  assert.equal(userSidebarToggle({ before, after: { collapsed: true, viewport: 1000 } }), false)
})

test('a flip right after a width change is the shell settling, not a gesture', () => {
  const before = { collapsed: true, viewport: 1386 }
  assert.equal(userSidebarToggle({ before, after: { collapsed: false, viewport: 1386 }, sinceResize: 120 }), false)
  assert.equal(userSidebarToggle({ before, after: { collapsed: false, viewport: 1386 }, sinceResize: 800 }), true)
})

test('an unrequested flip on one side of the line is the user', () => {
  const before = { collapsed: false, viewport: 1400 }
  assert.equal(userSidebarToggle({ before, after: { collapsed: true, viewport: 1300 } }), true)
  assert.equal(userSidebarToggle({ before: { collapsed: true, viewport: 800 }, after: { collapsed: false, viewport: 700 } }), true)
})

// A folded panel is open but not shown. The panel following the chat to another
// subject is not the user asking to see it; the openers are.
const bench = (folded, panelYield = false) => {
  const ui = createSource({ details: 'chief', view: 'details', renaming: false, tab: null, side: null, panelYield, leftDrawer: false })
  const roster = createSource({ byId: { chief: { id: 'chief' }, writer: { id: 'writer' } }, roomsById: {}, sideChats: {} })
  const actions = teamActions({
    call: () => Promise.resolve(null), after: promise => promise, partFor: id => id,
    roster, ui, panelFolded: () => folded,
  })
  return { ui, actions }
}

test('the folded panel does not resurface when it follows the chat elsewhere', () => {
  const { ui, actions } = bench(true)
  actions.followPanel('writer')
  assert.equal(ui.getSnapshot().details, 'writer')
  assert.equal(ui.getSnapshot().panelYield, false)
})

test('explicit openers on the folded panel yield the column to it', () => {
  const { ui, actions } = bench(true)
  actions.showDetails('writer')
  assert.equal(ui.getSnapshot().panelYield, true)
  ui.set(state => ({ ...state, panelYield: false }))
  actions.openSideChat('chief', 'chat-1')
  assert.equal(ui.getSnapshot().panelYield, true)
})

test('openers on a panel that fits do not yield', () => {
  const { ui, actions } = bench(false)
  actions.showDetails('writer')
  assert.equal(ui.getSnapshot().panelYield, false)
})

// A panel shown because the column yielded is not folded: its opener closes it,
// and the other openers keep the yield it already has.
test('the opener closes a panel the column yielded to', () => {
  const { ui, actions } = bench(false, true)
  actions.toggleDetails('chief')
  assert.equal(ui.getSnapshot().details, null)
})

test('openers keep a yield already given', () => {
  const { ui, actions } = bench(false, true)
  actions.showDetails('writer')
  assert.equal(ui.getSnapshot().panelYield, true)
  actions.setPanelView('side')
  assert.equal(ui.getSnapshot().panelYield, true)
})

// New chat, Bot exchanges and voice mode start at the left column's edge, whichever
// form the column has; the shell's own sidebar plays no part.
test('the left column reports the edge the full-height panes start at', () => {
  assert.equal(at(809, 280).column, 280)
  assert.equal(at(600, 280, { pref: 'rail' }).column, RAIL_WIDTH)
  assert.equal(at(600, 280, { drawer: true }).column, RAIL_WIDTH)
  assert.equal(at(1400, 280, { pref: 'hidden' }).column, 0)
  assert.equal(at(1400, 340).room, 1400 - at(1400, 340).column)
})

test('a panel that takes the column\'s room moves the edge to the rail', () => {
  assert.equal(at(809, 280, { panel: details(true) }).column, RAIL_WIDTH)
})

test('opening new chat closes the floating drawer', () => {
  const { ui, actions } = bench(false)
  ui.set(state => ({ ...state, leftDrawer: true }))
  actions.openNewChat('new')
  assert.equal(ui.getSnapshot().newChat, 'new')
  assert.equal(ui.getSnapshot().leftDrawer, false)
})

test('only the part of the collapsed track inside the window counts as its room', () => {
  // Desktop icon rail, frameless window, phone-width off-canvas sidebar, one still sliding out.
  assert.equal(trackRoom({ width: 56, right: 56 }), 56)
  assert.equal(trackRoom({ width: 0, right: 0 }), 0)
  assert.equal(trackRoom({ width: 280, right: 0 }), 0)
  assert.equal(trackRoom({ width: 280, right: 40 }), 40)
  // A track offset from the window's edge still takes only its own width.
  assert.equal(trackRoom({ width: 56, right: 64 }), 56)
})

// The collapsed track is subtracted from our rail's push, so a track the frame does not
// have leaves the rail over the conversation: the narrow web shell on a phone keeps none,
// and the 56px platform guess must not stand in for it (#1084).
test('a frame with no sidebar column keeps no collapsed track', () => {
  assert.equal(nextCollapsedWidth({ measured: null, collapsed: null, last: 56 }), 0)
})

test('a collapsed shell column counts its measured width, not a platform guess', () => {
  assert.equal(nextCollapsedWidth({ measured: 56, collapsed: true, last: 56 }), 56)
  assert.equal(nextCollapsedWidth({ measured: 0, collapsed: true, last: 56 }), 0)
  // The column went away while the shell still reports itself collapsed: nothing to subtract.
  assert.equal(nextCollapsedWidth({ measured: null, collapsed: true, last: 56 }), 0)
})

test('an open shell column keeps the last collapsed track', () => {
  assert.equal(nextCollapsedWidth({ measured: 280, collapsed: false, last: 56 }), 56)
})

test('a sliding shell sidebar keeps its last settled width', () => {
  assert.equal(nextCollapsedWidth({ measured: null, collapsed: true, animating: true, last: 56 }), 56)
})
