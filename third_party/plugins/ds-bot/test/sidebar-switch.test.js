import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { createSource } from '../src/client/sources.js'

// jsdom comes from the harness that test/harness-resolve.mjs found, like the dsh packages.
const PLUGIN = dirname(dirname(fileURLToPath(import.meta.url)))
const { JSDOM } = createRequire(join(process.env.DSH_HARNESS ?? join(PLUGIN, '..', 'deepseek-harness'), 'package.json'))('jsdom')

// The sidebar and its style sheets import the browser's React; bundle them with a minimal
// stand-in, as the tool-cell tests do: components run as plain functions. Navigation
// fixtures retain refs across commits and run their layout effects after each render.
const { outputFiles } = await build({
  stdin: {
    contents: [
      "export { SHELL_CSS } from './src/client/styles.js'",
      "export { SIDEBAR_CSS, TeamSidebar, PluginsButton, QuotaBar, UserCapsule } from './src/client/sidebar.js'",
      "export { dshCollapsed, installFrameWatch } from './src/client/frame-watch.js'",
      "export { noteClientError, startFailures } from './src/client/diagnostics.js'",
      "export { installLocale } from './src/client/i18n.js'",
    ].join('\n'),
    resolveDir: PLUGIN,
  },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})
let renderRefs
let refIndex = 0
let renderStates
let stateIndex = 0
let scheduleStateRender
let layoutEffects
const react = {
  createContext: (initial) => { const ctx = { value: initial }; ctx.Provider = ({ value, children }) => { ctx.value = value; return children }; return ctx },
  useContext: ctx => ctx.value,
  useCallback: fn => fn,
  useSyncExternalStore: (subscribe, getSnapshot) => getSnapshot(),
  createElement: (type, props, ...children) => ({ type, props: { ...props, children } }), Fragment: Symbol('Fragment'),
  useEffect() {}, useLayoutEffect: effect => layoutEffects?.push(effect),
  useState: (initial) => {
    if (!renderStates) return [initial, () => {}]
    const states = renderStates
    const schedule = scheduleStateRender
    const index = stateIndex++
    if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial
    return [states[index], (next) => {
      const value = typeof next === 'function' ? next(states[index]) : next
      if (!Object.is(states[index], value)) {
        states[index] = value
        schedule?.()
      }
    }]
  },
  useMemo: make => make(), useRef: current => renderRefs ? renderRefs[refIndex++] ??= { current } : { current }, useId: () => 'id',
}
const module = { exports: {} }
const viewport = { innerWidth: 1280 }
// The hint keeps the report of a failed start in the window's session storage; local storage,
// where it would outlive the failure, holds none.
const storageOf = map => ({ getItem: key => (map.has(key) ? map.get(key) : null), setItem: (key, value) => map.set(key, String(value)), removeItem: key => map.delete(key) })
const memory = new Map()
viewport.sessionStorage = storageOf(memory)
const localMemory = new Map()
viewport.localStorage = storageOf(localMemory)
const sandbox = {
  module, exports: module.exports,
  require: name => (name === 'react' ? react : name === 'react-dom' ? { createPortal: node => node } : {}),
  window: viewport,
}
runInNewContext(outputFiles[0].text, sandbox)
const { SHELL_CSS, SIDEBAR_CSS, TeamSidebar, PluginsButton, QuotaBar, UserCapsule, dshCollapsed, installFrameWatch, noteClientError, startFailures, installLocale } = module.exports

function navigationSidebar(wide, { leftDrawer = false } = {}) {
  const calls = []
  const refs = []
  const bot = { id: 'writer', name: 'Writer', createdAt: 1 }
  const room = { id: 'room', name: 'Team', members: [], createdAt: 2 }
  // The former 「Muse 会话」 record stays in the roster and draws no row.
  const agent = { id: 'agent', sessions: ['session'], createdAt: 3 }
  const roster = { bots: [bot], rooms: [room], agents: [agent], byId: { writer: bot }, ready: true }
  const actions = { openSession: (id) => { calls.push(['openSession', id]); return id } }
  actions.toggleSidebar = () => { calls.push(['toggleSidebar']) }
  actions.setLeftDrawer = (on) => { calls.push(['setLeftDrawer', on]) }
  const rows = []
  const walk = (node) => {
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (!node || typeof node !== 'object') return
    if (/Row$/.test(node.type?.name ?? '')) rows.push(node)
    walk(node.props?.children)
  }
  const render = (nextWide = wide) => {
    wide = nextWide
    renderRefs = refs
    refIndex = 0
    layoutEffects = []
    const tree = TeamSidebar({
      wide, actions,
      useRoster: pick => pick(roster), useUi: pick => pick({ unread: {}, leftDrawer }), useRegistry: pick => pick({}),
      useSessions: pick => pick({ ids: [], byId: {} }), useUpdate: () => ({}),
    })
    renderRefs = undefined
    const effects = layoutEffects
    layoutEffects = undefined
    effects.forEach(effect => effect())
    rows.length = 0
    walk(tree)
  }
  render()
  return { calls, rows, actions, render }
}

for (const width of [640, 1023, 1024, 1280]) {
  for (const wide of [false, true]) {
    test(`sidebar navigation at ${width}px with ${wide ? 'expanded content' : 'our own column'} just navigates`, () => {
      viewport.innerWidth = width
      const initial = navigationSidebar(wide)
      assert.deepEqual(initial.rows.map(row => row.type.name), ['RoomRow', 'BotRow'])
      for (const index of initial.rows.keys()) {
        const { rows, calls } = navigationSidebar(wide)
        assert.equal(rows[index].props.actions.openSession('selected'), 'selected')
        assert.deepEqual(calls, [['openSession', 'selected']])
      }
    })
  }
}

test('a row picked from the floating drawer closes it', () => {
  viewport.innerWidth = 390
  const side = navigationSidebar(false, { leftDrawer: true })
  side.rows[0].props.actions.openSession('picked')
  assert.deepEqual(side.calls, [['openSession', 'picked'], ['setLeftDrawer', false]])
})

test('a row picked outside the drawer leaves it alone', () => {
  viewport.innerWidth = 640
  const side = navigationSidebar(false)
  side.rows[0].props.actions.openSession('picked')
  assert.deepEqual(side.calls, [['openSession', 'picked']])
})

// Muse: a phone-width window gives the chat its whole width; the column, rail included,
// shows only as the drawer its switch floats over the chat.
test('a phone-width window draws no column until its switch brings the drawer', () => {
  viewport.innerWidth = 390
  assert.equal(navigationSidebar(false).rows.length, 0)
  assert.equal(navigationSidebar(false, { leftDrawer: true }).rows.length, 2)
})

// A Bot working in its own chat previews what it is doing, the way a group row does
// for members at work; an idle Bot keeps the last message preview.
test('a running Bot\'s sidebar row shows what it is doing', () => {
  viewport.innerWidth = 1280
  const bot = { id: 'writer', name: 'Writer', createdAt: 1 }
  const roster = { bots: [bot], rooms: [], agents: [], byId: { writer: bot }, ready: true, exchangeTurns: {} }
  const rows = []
  const walk = (node) => {
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (!node || typeof node !== 'object') return
    if (node.type?.name === 'BotRow') rows.push(node)
    walk(node.props?.children)
  }
  const tree = TeamSidebar({
    wide: true,
    actions: Object.fromEntries(['openSession', 'openAgent', 'openAgentSession', 'newAgentSession', 'openMenu', 'openPalette', 'openNewChat', 'toggleSidebar', 'clearUnread'].map(name => [name, () => {}])),
    useRoster: pick => pick(roster), useUi: pick => pick({ unread: {} }), useRegistry: pick => pick({}),
    useSessions: pick => pick({ ids: [], byId: {} }), useUpdate: () => ({}),
    useSessionStatus: pick => pick(new Map([['writer', { running: true }]])),
    useSessionRetainInfo: () => null,
    useActivity: pick => pick({ writer: 'working' }),
    useWork: pick => pick({ waiting: {}, rooms: {}, approvals: [] }),
  })
  walk(tree)
  assert.equal(rows.length, 1)
  // BotRow renders as a function component: run it, then flatten Shimmer and the
  // other function children to read the preview line's text.
  const expand = (node) => {
    if (Array.isArray(node)) return node.map(expand)
    if (!node || typeof node !== 'object') return node
    if (typeof node.type === 'function') return expand(node.type(node.props))
    return { ...node, props: { ...node.props, children: expand(node.props.children) } }
  }
  const previews = []
  const collect = (node) => {
    if (Array.isArray(node)) { node.forEach(collect); return }
    if (!node || typeof node !== 'object') return
    if (node.props?.className === 'bt-row-preview') previews.push(node)
    collect(node.props?.children)
  }
  const textOf = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(textOf).join('')
    return textOf(node.props?.children)
  }
  collect(expand(rows[0].type(rows[0].props)))
  assert.equal(previews.length, 1)
  // The row already says Writer, so the preview is the doing phrase alone.
  assert.match(textOf(previews[0]), /^.+…$/)
  assert.doesNotMatch(textOf(previews[0]), /^Writer ·/)
})

test('an idle Bot\'s sidebar row keeps the message preview', () => {
  viewport.innerWidth = 1280
  const bot = { id: 'writer', name: 'Writer', createdAt: 1 }
  const roster = { bots: [bot], rooms: [], agents: [], byId: { writer: bot }, ready: true, exchangeTurns: {} }
  const rows = []
  const walk = (node) => {
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (!node || typeof node !== 'object') return
    if (node.type?.name === 'BotRow') rows.push(node)
    walk(node.props?.children)
  }
  const tree = TeamSidebar({
    wide: true,
    actions: Object.fromEntries(['openSession', 'openAgent', 'openAgentSession', 'newAgentSession', 'openMenu', 'openPalette', 'openNewChat', 'toggleSidebar', 'clearUnread'].map(name => [name, () => {}])),
    useRoster: pick => pick(roster), useUi: pick => pick({ unread: {} }), useRegistry: pick => pick({}),
    useSessions: pick => pick({ ids: [], byId: {} }), useUpdate: () => ({}),
    useSessionStatus: pick => pick(new Map()),
    useSessionRetainInfo: () => null,
    useActivity: pick => pick({}),
    useWork: pick => pick({ waiting: {}, rooms: {}, approvals: [] }),
  })
  walk(tree)
  const expand = (node) => {
    if (Array.isArray(node)) return node.map(expand)
    if (!node || typeof node !== 'object') return node
    if (typeof node.type === 'function') return expand(node.type(node.props))
    return { ...node, props: { ...node.props, children: expand(node.props.children) } }
  }
  const previews = []
  const collect = (node) => {
    if (Array.isArray(node)) { node.forEach(collect); return }
    if (!node || typeof node !== 'object') return
    if (node.props?.className === 'bt-row-preview') previews.push(node)
    collect(node.props?.children)
  }
  collect(expand(rows[0].type(rows[0].props)))
  assert.equal(previews.length, 0)
})

// The rail shows avatars only, and a group's name can be 60 characters long: a row whose
// name is not on screen in full shows it on hover.
test('a sidebar row shows its name on hover when the name is hidden or cut', () => {
  viewport.innerWidth = 1280
  const bot = { id: 'writer', name: 'Writer', createdAt: 1 }
  const room = { id: 'room', name: 'Launch plan for the spring release', members: ['writer'], createdAt: 2 }
  const roster = { bots: [bot], rooms: [room], agents: [], byId: { writer: bot }, roomsById: { room }, ready: true, exchangeTurns: {} }
  const rowsOf = (pref) => {
    const rows = []
    const walk = (node) => {
      if (Array.isArray(node)) { node.forEach(walk); return }
      if (!node || typeof node !== 'object') return
      if (['BotRow', 'RoomRow'].includes(node.type?.name)) rows.push(node)
      walk(node.props?.children)
    }
    walk(TeamSidebar({
      useSidebarPref: pick => pick(pref),
      actions: Object.fromEntries(['openSession', 'openMenu', 'openPalette', 'openNewChat', 'toggleSidebar', 'clearUnread'].map(name => [name, () => {}])),
      useRoster: pick => pick(roster), useUi: pick => pick({ unread: {} }), useRegistry: pick => pick({}),
      useSessions: pick => pick({ ids: [], byId: {} }), useUpdate: () => ({}),
      useSessionStatus: pick => pick(new Map()), useSessionRetainInfo: () => null,
      useActivity: pick => pick({}), useWork: pick => pick({ waiting: {}, rooms: {}, approvals: [] }),
    }))
    return Object.fromEntries(rows.map(row => [row.type.name, row.type(row.props)]))
  }
  const rail = rowsOf('rail')
  assert.equal(rail.BotRow.props.title, 'Writer')
  assert.equal(rail.RoomRow.props.title, 'Launch plan for the spring release')
  const wide = rowsOf('open')
  assert.equal(wide.RoomRow.props.title, undefined)
  // jsdom lays nothing out, so the name's widths are set by hand.
  const { document } = new JSDOM('<button title="stale"><span class="bt-row-title">Launch plan for the spring release</span></button>').window
  const button = document.querySelector('button')
  const name = button.firstChild
  Object.defineProperty(name, 'clientWidth', { value: 120 })
  Object.defineProperty(name, 'scrollWidth', { value: 120, configurable: true })
  wide.RoomRow.props.onMouseEnter({ currentTarget: button })
  assert.equal(button.hasAttribute('title'), false)
  Object.defineProperty(name, 'scrollWidth', { value: 260 })
  wide.RoomRow.props.onMouseEnter({ currentTarget: button })
  assert.equal(button.title, 'Launch plan for the spring release')
  assert.equal(wide.BotRow.props.onMouseEnter, wide.RoomRow.props.onMouseEnter)
})

test('preparing sidebar navigation leaves actions elsewhere unchanged', () => {
  viewport.innerWidth = 390
  const { actions, calls } = navigationSidebar(true)
  assert.deepEqual(calls, [])
  actions.openSession('from-another-surface')
  assert.deepEqual(calls, [['openSession', 'from-another-surface']])
})

function rulesOf(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = []
  for (let at = 0; ;) {
    const open = text.indexOf('{', at)
    if (open === -1) return rules
    let end = open + 1
    for (let depth = 1; depth > 0; end += 1) depth += text[end] === '{' ? 1 : text[end] === '}' ? -1 : 0
    const selector = text.slice(at, open).trim()
    if (!selector.startsWith('@')) rules.push({ selector, body: text.slice(open + 1, end - 1).replace(/\s+/g, '') })
    at = end
  }
}
const SHELL_PARTS = /_logoRow|_brand|_toggle|_newSession|_footArea|_collapsed|_topStrip|bt-side-collapse|bt-title-toggle/
const rules = [...rulesOf(SHELL_CSS), ...rulesOf(SIDEBAR_CSS)].filter(rule => SHELL_PARTS.test(rule.selector))
const hiding = rules.filter(rule => /display:none/.test(rule.body))
const showing = rules.filter(rule => /display:inline-flex/.test(rule.body))

// The shell sidebar's own markup (dsh-client-ui-sidebar SidebarRoot), reduced to what the
// team view reshapes: the switch is in the logo row, except in a macOS desktop window,
// where it sits in the strip by the window buttons. `mac` is DSH Desktop with the system
// title bar; `mac-frameless` is the packaged app, whose window has no system title bar and
// so carries the title-bar attribute as well.
function shell({ platform, collapsed }) {
  const darwin = platform === 'mac' || platform === 'mac-frameless'
  const titlebar = platform === 'windows' || platform === 'mac-frameless'
  const toggle = '<button class="x_iconButton x_toggle" aria-label="Toggle sidebar"></button>'
  const html = `<!doctype html><html${titlebar ? ' data-windows-titlebar' : ''}${darwin ? ' data-platform="darwin"' : ''}><body>
    <div${collapsed ? ' data-sidebar-collapsed="true"' : ''}>
      <div class="x_root${collapsed ? ' x_collapsed' : ''}">
        ${darwin ? `<div class="x_topStrip">${toggle}</div>` : ''}
        <div class="x_logoRow">${collapsed ? '' : '<button class="x_brand x_wide"></button>'}${darwin ? '' : toggle}</div>
      <button class="bt-title-toggle"></button>
        <div class="x_newSession"></div>
        <div class="team">${collapsed ? '' : '<div class="bt-side-top"></div>'}</div>
        <div class="x_footArea"><span class="bt-foot-account"></span></div>
      </div>
    </div></body></html>`
  const { document } = new JSDOM(html).window
  const hidden = (node) => {
    for (let at = node; at && at.nodeType === 1; at = at.parentElement) {
      if (hiding.some(rule => at.matches(rule.selector)) && !showing.some(rule => at.matches(rule.selector))) return true
    }
    return false
  }
  const switches = [...document.querySelectorAll('.x_toggle, .bt-title-toggle')].filter(node => !hidden(node))
  return { document, hidden, switches }
}

// The switch is always ours. Under a Windows title bar it is the title-band
// button and the shell's own is hidden (left to the shell, it would expand the
// shell's sidebar before we pull it back, a flash); elsewhere it is the column's
// top-row button, or the floating one while the column is hidden.
for (const collapsed of [false, true]) {
  test(`${collapsed ? 'a collapsed' : 'an open'} shell sidebar under a Windows title bar shows only our switch`, () => {
    const { switches } = shell({ platform: 'windows', collapsed })
    assert.deepEqual(switches.map(node => node.className), ['bt-title-toggle'])
  })
}

// #1430: the shell's own switch drew a tooltip shadow across the rail's edge. It lives in the
// logo row, or in the top strip in a macOS desktop window, and none of the team view's
// switches may share the screen with it.
const PLATFORMS = ['web', 'windows', 'mac', 'mac-frameless']
for (const platform of PLATFORMS) {
  for (const collapsed of [false, true]) {
    test(`the shell's own sidebar switch is hidden: ${platform}, ${collapsed ? 'collapsed' : 'open'}`, () => {
      const { document, hidden } = shell({ platform, collapsed })
      const own = [...document.querySelectorAll('.x_toggle')]
      assert.equal(own.length, 1)
      assert.equal(hidden(own[0]), true)
    })
  }
}

test('the top strip stays as the window\'s drag area while its switch is hidden', () => {
  for (const platform of ['mac', 'mac-frameless']) {
    for (const collapsed of [false, true]) {
      const { document, hidden } = shell({ platform, collapsed })
      const strip = document.querySelector('.x_topStrip')
      assert.ok(strip !== null, platform)
      assert.equal(hidden(strip), false, `${platform} ${collapsed ? 'collapsed' : 'open'}`)
      assert.equal(hidden(strip.querySelector('.x_toggle')), true)
    }
  }
})

test('the team view\'s own switches keep the places they had on every platform', () => {
  for (const platform of PLATFORMS) {
    const titlebar = platform === 'windows' || platform === 'mac-frameless'
    for (const collapsed of [false, true]) {
      const { document, hidden } = shell({ platform, collapsed })
      const title = document.querySelector('.bt-title-toggle')
      assert.equal(hidden(title), false, `${platform} title-band switch, ${titlebar ? 'title bar' : 'no title bar'}`)
    }
  }
})

test('off a Windows title bar the floating switch is never hidden by style', () => {
  for (const platform of ['web', 'mac']) {
    const { document, hidden } = shell({ platform, collapsed: false })
    assert.equal(hidden(document.querySelector('.bt-title-toggle')), false, platform)
  }
})

// Owner 12-01: 「去掉侧边栏和会话的这两个ui」. In a macOS window the shell's title-row seat by the traffic lights held
// its sidebar opener and New conversation once the column was collapsed. Wide enough for a column the seat does not
// show; narrower, only its opener stays, the way the column comes out as a drawer.
test('the shell\'s title-row controls show only in a window too narrow for a column, and then only the opener', () => {
  const css = `${SHELL_CSS}\n${SIDEBAR_CSS}`
  assert.match(css, /@media \(min-width:560px\)\{\[data-shell-leading\]\{display:none!important\}\}/)
  const { document } = new JSDOM(`<!doctype html><html data-platform="darwin"><body><div data-shell-leading><span><button data-sidebar-opener></button></span><span><button class="x_newchat"></button></span></div></body></html>`).window
  const plain = rulesOf(css).filter(rule => /display:none/.test(rule.body))
  const gone = node => plain.some(rule => { try { return node.matches(rule.selector) } catch { return false } })
  assert.equal(gone(document.querySelector('.x_newchat')), true)
  assert.equal(gone(document.querySelector('[data-sidebar-opener]')), false)
})

test('what the team view replaces in the shell sidebar stays out of sight', () => {
  for (const platform of ['web', 'windows', 'mac']) {
    for (const collapsed of [false, true]) {
      const { document, hidden } = shell({ platform, collapsed })
      assert.equal(hidden(document.querySelector('.x_newSession')), true)
      const brand = document.querySelector('.x_brand')
      if (brand) assert.equal(hidden(brand), true)
    }
  }
})

function frameGridRules() {
  const { document } = new JSDOM('<style></style>').window
  document.querySelector('style').textContent = `${SHELL_CSS}\n${SIDEBAR_CSS}`
  const grids = []
  const visit = (rules) => {
    for (const rule of rules) {
      if (rule.selectorText?.includes('_frame') && rule.style?.getPropertyValue('grid-template-columns')) grids.push(rule.selectorText)
      if (rule.cssRules?.length) visit(rule.cssRules)
    }
  }
  visit(document.styleSheets[0].cssRules)
  return grids
}

// Our own column takes the collapsed shell sidebar's place, so the Bot view asks the
// shell for no rail at all, at every width and on every platform, and leaves the frame's
// columns to the shell. A grid override only covered a wide window with the right column
// closed; the web rail stayed beside an open right column and below 1024px.
test('the Bot view hides the shell\'s collapsed rail instead of overriding the frame\'s grid', () => {
  const source = readFileSync(new URL('../src/client/index.js', import.meta.url), 'utf8')
  const shell = /const installShell = \(\) => \[([\s\S]*?)\n  \]\n/.exec(source)?.[1]
  assert.ok(shell, 'the shell group is found')
  assert.match(shell, /\(\) => ctx\.layout\.hideSidebarRail\(\),/)
  assert.deepEqual(frameGridRules(), [])
})

// Owner 12-01: 「把左侧边栏的这个ui入口删掉吧，就靠拖动改动左侧边栏的布局好了」. The column has no switch of its own:
// its edge drags it between open widths and the rail, and a column the shell's shortcut hid keeps that edge.
test('the column has no switch, its edge is a drag grip, and a hidden column keeps its edge in a wide window', () => {
  const roster = { bots: [], rooms: [], agents: [], byId: {}, ready: true }
  const props = pref => ({
    wide: false,
    useRoster: pick => pick(roster), useUi: pick => pick({ unread: {} }), useRegistry: pick => pick({}),
    useSessions: pick => pick({ ids: [], byId: {} }), useUpdate: () => ({}),
    useSidebarPref: pick => pick(pref),
    actions: { toggleLeftHidden: () => {}, toggleSidebar: () => {} },
  })
  const find = (node, match) => {
    if (Array.isArray(node)) return node.map(child => find(child, match)).find(Boolean)
    if (!node || typeof node !== 'object') return undefined
    return match(node) ? node : find(node.props?.children, match)
  }
  const switchButton = node => node.type === 'button' && /^(Collapse|Expand) sidebar$/.test(node.props['aria-label'] ?? '')
  viewport.innerWidth = 1280
  for (const pref of ['open', 'rail']) {
    const tree = TeamSidebar(props(pref))
    assert.equal(find(tree, switchButton), undefined, pref)
    const column = find(tree, node => node.type?.name === 'LeftColumn')
    assert.equal(column.props.mode, pref)
    assert.equal(typeof column.props.onGrip, 'function')
    assert.equal(find(tree, node => node.type?.name === 'TitleToggle').props.narrow, false)
  }
  const hidden = TeamSidebar(props('hidden'))
  const edge = find(hidden, node => node.type?.name === 'LeftColumn')
  assert.deepEqual([edge.props.mode, edge.props.width, typeof edge.props.onGrip], ['hidden', 0, 'function'])
  assert.equal(find(hidden, node => node.type?.name === 'TitleToggle').props.narrow, false)
  assert.match(SHELL_CSS, /\.bt-leftcol\[data-left=hidden\]>\.bt-leftcol-grip\{right:-8px;width:8px\}/)
  // Too narrow for a column: no column, and the top-left switch brings it out as a drawer.
  viewport.innerWidth = 400
  const narrow = TeamSidebar(props('hidden'))
  assert.equal(find(narrow, node => node.type?.name === 'LeftColumn'), undefined)
  const toggle = find(narrow, node => node.type?.name === 'TitleToggle')
  assert.deepEqual([toggle.props.hidden, toggle.props.narrow], [true, true])
  viewport.innerWidth = 1280
  // Reduced motion disables both the column slide and the conversation margin transition.
  assert.match(SHELL_CSS, /@media\s*\(prefers-reduced-motion:reduce\)\{\.bt-leftcol\{animation:none\}\.bt-leftcol\[data-leaving\],\[class\*="_centerCol"\]\{transition:none\}\}/)
})

// Muse: the asset library and the company page (管理) live in the web console; the column's
// foot keeps the user's capsule.
test('the column\'s foot holds the user\'s capsule, and the inbox entry when narrowed: no asset library, no company page', () => {
  viewport.innerWidth = 1280
  const roster = { bots: [], rooms: [], agents: [], byId: {}, ready: true }
  const find = (node, match) => {
    if (Array.isArray(node)) return node.map(child => find(child, match)).find(Boolean)
    if (!node || typeof node !== 'object') return undefined
    return match(node) ? node : find(node.props?.children, match)
  }
  for (const [pref, names] of [['open', ['UserCapsule']], ['rail', ['InboxEntry', 'button', 'UserCapsule']]]) {
    const tree = TeamSidebar({
      wide: false,
      useRoster: pick => pick(roster), useUi: pick => pick({ unread: {} }), useRegistry: pick => pick({}),
      useSessions: pick => pick({ ids: [], byId: {} }), useUpdate: () => ({}),
      useSidebarPref: pick => pick(pref),
      actions: { toggleLeftHidden: () => {}, toggleSidebar: () => {} },
    })
    const foot = find(tree, node => String(node.props?.className ?? '').split(' ').includes('bt-leftcol-foot'))
    assert.deepEqual([foot.props.children].flat().filter(Boolean).map(child => child.type?.name ?? child.type), names, pref)
  }
})

test('the logo row takes no room in an open sidebar under a Windows title bar', () => {
  const { document } = shell({ platform: 'windows', collapsed: false })
  const row = document.querySelector('.x_logoRow')
  const flat = rules.filter(rule => row.matches(rule.selector) && /height:0!important/.test(rule.body))
  assert.equal(flat.length, 1)
  assert.equal(shell({ platform: 'windows', collapsed: true }).document.querySelector('.x_logoRow').matches(flat[0].selector), false)
})

// The shell hides the footer of a collapsed sidebar under a Windows title bar, whose width
// is zero; a forced display put the account button off the screen.
test('the team view lays out the shell footer but never decides whether it shows', () => {
  const { document } = shell({ platform: 'windows', collapsed: true })
  const foot = document.querySelector('.x_footArea')
  const deciding = rules.filter(rule => foot.matches(rule.selector) && /(^|;)display:/.test(rule.body))
  assert.deepEqual(deciding.map(rule => rule.selector), [])
})

// 公开#164: the footer's grid gives other plugins' entries rows of their own; it holds
// wherever the shell shows the footer, and stays out of the one place it hides it.
test('the shell footer is a grid wherever the shell shows it', () => {
  for (const platform of ['web', 'windows', 'mac']) {
    for (const collapsed of [false, true]) {
      const foot = shell({ platform, collapsed }).document.querySelector('.x_footArea')
      const grid = rules.some(rule => foot.matches(rule.selector) && /(^|;)display:grid/.test(rule.body))
      assert.equal(grid, !(platform === 'windows' && collapsed), `${platform} ${collapsed ? 'collapsed' : 'open'}`)
    }
  }
})

// #452: the footer lost its Connect plugins button; the account menu and the
// entries other plugins add keep the places they had.
test('the Bot footer lays out the account, another plugin\'s entry and the settings trigger', () => {
  const html = `<!doctype html><html><body><div class="x_root"><div class="x_footArea">
    <div class="x_footerActions">
      <div><span class="bt-foot-account"></span></div>
      <div><span class="x_other-plugin"></span></div>
    </div>
    <div class="x_settingsArea"><button class="x_trigger"><span class="x_label">Settings</span></button></div>
  </div></div></body></html>`
  const { document } = new JSDOM(html).window
  // The last rule that places a node is the one that counts, as in the cascade.
  const columnOf = node => {
    const placed = rules.filter(rule => node.matches(rule.selector) && /grid-column:/.test(rule.body))
    assert.ok(placed.length > 0, `no grid placement for ${node.className}`)
    return placed[placed.length - 1].body.match(/grid-column:([^;]+)/)[1]
  }
  // The account menu keeps the left of the row.
  assert.equal(columnOf(document.querySelector('.bt-foot-account')), '1')
  // Another plugin's entry takes a row of its own, above the Bot row.
  assert.equal(columnOf(document.querySelector('.x_other-plugin')), '1/-1')
  // The settings trigger keeps the right of the row.
  assert.equal(columnOf(document.querySelector('.x_settingsArea')), '3')
})

// 公开#502: the rail's icons keep the open column's rhythm — its row gap puts
// the same ~20px between avatar edges that the open list's padding and gap do,
// and the stacks and sections breathe on the same 6–8px steps.
test('the rail spaces its icons on the open column\'s rhythm', () => {
  const all = [...rulesOf(SHELL_CSS), ...rulesOf(SIDEBAR_CSS)]
  const bodyOf = selector => all.filter(rule => rule.selector === selector).map(rule => rule.body).pop() ?? ''
  assert.match(bodyOf('.bt-rail .bt-list'), /(^|;)gap:8px/)
  assert.match(bodyOf('.bt-rail-top'), /(^|;)gap:8px/)
  assert.match(bodyOf('.bt-leftcol-foot-rail'), /(^|;)gap:8px/)
  assert.match(bodyOf('.bt-rail'), /(^|;)gap:6px/)
})

// The open column's top row seats four buttons beside the brand. Left to shrink, the
// narrowest column squeezed them into ovals: each keeps one square box under the round
// corner, sized so the brand and all four fit that column (SIDEBAR_MIN).
test('the open column\'s top-row buttons stay circles at every column width', () => {
  const all = [...rulesOf(SHELL_CSS), ...rulesOf(SIDEBAR_CSS)]
  const bodyOf = selector => all.filter(rule => rule.selector === selector).map(rule => rule.body).pop() ?? ''
  const box = bodyOf('.bt-side-top>.bt-round')
  assert.match(box, /(^|;)flex:none/)
  const side = /(^|;)width:(\d+px)/.exec(box)?.[2]
  assert.ok(side, 'the top-row button has its own width')
  assert.equal(/(^|;)height:(\d+px)/.exec(box)?.[2], side)
  assert.match(bodyOf('.bt-round'), /(^|;)border-radius:50%/)
})

// The Plugins shortcut calls DSH's plugin page; a host without that navigation
// face has no page to open, so the button stays out of the foot entirely.
test('the Plugins shortcut stays out where the host has no plugin navigation', () => {
  assert.equal(PluginsButton({ actions: {} }), null)
  assert.equal(PluginsButton({ actions: { hasPlugins: () => false, openPlugins: () => { throw new Error('must not open') } } }), null)
})

test('the Plugins shortcut opens the plugin manager and names itself', () => {
  const calls = []
  const button = PluginsButton({ actions: { hasPlugins: () => true, openPlugins: () => calls.push('open') } })
  assert.equal(button.type, 'button')
  assert.equal(button.props['aria-label'], 'Plugins')
  assert.equal(button.props.title, 'Plugins')
  button.props.onClick()
  assert.deepEqual(calls, ['open'])
})

// The foot of the team column is the sidebar's own `.bt-leftcol-foot`, not the
// shell's footArea: only the account menu goes through the shell's action slot.
test('the shell footer action slot holds the account only', () => {
  const source = readFileSync(new URL('../src/client/index.js', import.meta.url), 'utf8')
  const ids = [...source.matchAll(/shadow\('sidebar\.footer\.action',\s*\{[^}]*?id:\s*['"]([^'"]+)['"]/g)].map(match => match[1])
  assert.deepEqual(ids.sort(), ['bot-account'])
})

// The edge drag writes the column and the chat's margins straight into the page, so these
// run it on a jsdom page with real timers. The sandbox gets the page and the timers only
// while a drag runs; the release then re-renders the sidebar at the state it stored.
async function edgeDrag({ start, reduced = false }, run) {
  const dom = new JSDOM('<!doctype html><body><div class="x_centerCol"></div><div class="bt-leftcol"><div class="bt-leftcol-grip"></div></div></body>')
  const { document } = dom.window
  const column = document.querySelector('.bt-leftcol')
  const grip = column.querySelector('.bt-leftcol-grip')
  const center = document.querySelector('.x_centerCol')
  const frame = { viewport: 1280, sidebarWidth: start.width, collapsedWidth: 0, collapsed: false }
  const stored = { pref: start.pref }
  const roster = { bots: [], rooms: [], agents: [], byId: {}, ready: true }
  const actions = {
    setPanelYield() {}, setLeftDrawer() {}, toggleSidebar() {}, toggleLeftHidden() {},
    setSidebarWidth: (width) => { frame.sidebarWidth = width },
    setSidebarPref: (pref) => { stored.pref = pref },
  }
  const render = () => TeamSidebar({
    wide: false, actions,
    useRoster: pick => pick(roster), useUi: pick => pick({ unread: {} }), useRegistry: pick => pick({}),
    useSessions: pick => pick({ ids: [], byId: {} }), useUpdate: () => ({}),
    useFrame: pick => pick(frame), useSidebarPref: pick => pick(stored.pref),
  })
  const leftColumn = () => {
    const find = (node) => {
      if (Array.isArray(node)) return node.map(find).find(Boolean)
      if (!node || typeof node !== 'object') return undefined
      return node.type?.name === 'LeftColumn' ? node : find(node.props?.children)
    }
    return find(render()).props
  }
  const globals = { document, performance, setTimeout, clearTimeout, requestAnimationFrame: next => setTimeout(next, 0), cancelAnimationFrame: clearTimeout, CSS: { escape: value => value } }
  Object.assign(sandbox, globals)
  viewport.innerWidth = 1280
  if (reduced) viewport.matchMedia = () => ({ matches: true })
  const pointer = (type, clientX) => grip.dispatchEvent(new dom.window.MouseEvent(type, { clientX }))
  try {
    return await run({
      column, center, leftColumn,
      press: () => leftColumn().onGrip({ button: 0, pointerId: 1, currentTarget: grip, preventDefault() {} }),
      move: clientX => pointer('pointermove', clientX),
      release: clientX => pointer('pointerup', clientX),
      settle: ms => new Promise(resolve => setTimeout(resolve, ms)),
    })
  } finally {
    for (const name of Object.keys(globals)) delete sandbox[name]
    delete viewport.matchMedia
  }
}

// After the drag ends the column's own width must be the one the sidebar renders for the
// state it stored, or the edge sits at the CSS fallback (57px on the rail).
test('a drag that ends on the rail leaves the column at the rail width', async () => {
  await edgeDrag({ start: { pref: 'open', width: 350 } }, async ({ column, leftColumn, press, move, release, settle }) => {
    press()
    for (const x of [300, 250, 200, 150, 100]) move(x)
    release(100)
    await settle(800)
    assert.equal(leftColumn().mode, 'rail')
    assert.equal(leftColumn().width, 88)
    assert.equal(column.style.width, '88px')
    assert.equal(column.hasAttribute('data-folding'), false)
  })
})

test('a reduced-motion drag that unfolds the rail lands at the dragged width', async () => {
  await edgeDrag({ start: { pref: 'rail', width: 280 }, reduced: true }, async ({ column, leftColumn, press, move, release }) => {
    press()
    for (const x of [120, 160, 200, 260, 330]) move(x)
    release(330)
    assert.equal(leftColumn().mode, 'open')
    assert.equal(leftColumn().width, 330)
    assert.equal(column.style.width, '330px')
    assert.equal(column.hasAttribute('data-folding'), false)
  })
})

// The spring rides the snap switch only: after it settles the same drag follows the cursor
// frame by frame, and the chat's margin takes no transition of its own.
test('after a snap the spring stops and the drag follows the cursor', async () => {
  await edgeDrag({ start: { pref: 'rail', width: 280 } }, async ({ column, center, leftColumn, press, move, release, settle }) => {
    press()
    move(200)
    assert.equal(column.dataset.folding, '')
    await settle(800)
    assert.equal(column.hasAttribute('data-folding'), false)
    assert.equal(center.style.getPropertyValue('transition'), 'none')
    for (const x of [280, 300, 330]) {
      move(x)
      assert.equal(column.style.width, `${x}px`)
    }
    release(330)
    await settle(800)
    assert.equal(leftColumn().width, 330)
    assert.equal(column.style.width, '330px')
  })
})

test('TeamSidebar subscribes to specific ui slices rather than the whole ui object', () => {
  const selectors = []
  const base = { unread: {}, leftDrawer: false, details: null, view: 'details', panelYield: false, bootFailed: false }
  TeamSidebar({
    wide: true,
    useRoster: pick => pick({ bots: [], rooms: [], agents: [], byId: {}, ready: true }),
    useUi: (pick) => { selectors.push(pick); return pick(base) },
    useRegistry: pick => pick({}),
    useSessions: pick => pick({ ids: [], byId: {} }),
    useUpdate: () => ({}),
    actions: { toggleSidebar() {} },
  })
  assert.ok(selectors.length > 0)
  for (const pick of selectors) {
    const before = pick(base)
    const after = pick({ ...base, palette: { query: 'test', token: 1 }, settings: { page: 'general' }, menu: { kind: 'bot', id: 'b1' }, toast: { text: 'err' } })
    assert.equal(Object.is(before, after), true)
  }
})


for (const [width, display] of [[1280, 'open column'], [690, 'rail'], [390, 'hidden column']]) {
  test(`a Bot team that could not start offers to try again (${display})`, async () => withDom('<!doctype html><body></body>', () => {
    viewport.innerWidth = width
    const calls = []
    const tree = TeamSidebar({
      wide: width === 1280,
      useRoster: pick => pick({ bots: [], rooms: [], agents: [], byId: {}, ready: false }),
      useUi: pick => pick({ unread: {}, leftDrawer: false, bootFailed: true }),
      useRegistry: pick => pick({}),
      useSessions: pick => pick({ ids: [], byId: {} }),
      useUpdate: () => ({}),
      actions: { toggleSidebar() {}, retryStart: () => calls.push('retry'), setSurface: mode => calls.push(mode) },
    })
    const find = (node, match) => {
      if (Array.isArray(node)) { for (const child of node) { const hit = find(child, match); if (hit) return hit } return undefined }
      if (!node || typeof node !== 'object') return undefined
      if (match(node)) return node
      return find(node.props?.children, match)
    }
    const hint = find(tree, node => node.type?.name === 'BootFailed')
    assert.ok(hint, 'the could-not-start hint renders')
    const drawn = hint.type(hint.props)
    const button = find(drawn, node => node.type === 'button')
    assert.equal(button.props.children.join(''), 'Try again')
    assert.match(JSON.stringify(drawn), /The Bot team could not start/)
    assert.doesNotMatch(JSON.stringify(drawn), /classic|Agent mode/)
    button.props.onClick()
    assert.deepEqual(calls, ['retry'])
  }))
}

// Muse: the hint also sends this window's log to the administrator's feedback inbox, once, where
// the account plugin can take it; the button then says it was sent.
// The hint as one mount of it renders: `states` holds its state, so a fresh object is a fresh
// mount (another layout, or the window reloaded) over the same storage.
function bootHint(actions, states) {
  renderStates = {}
  stateIndex = 0
  renderRefs = {}
  refIndex = 0
  const tree = TeamSidebar({
    wide: true,
    useRoster: pick => pick({ bots: [], rooms: [], agents: [], byId: {}, ready: false }),
    useUi: pick => pick({ unread: {}, leftDrawer: false, bootFailed: true }),
    useRegistry: pick => pick({}),
    useSessions: pick => pick({ ids: [], byId: {} }),
    useUpdate: () => ({}),
    actions: { toggleSidebar() {}, retryStart() {}, ...actions },
  })
  const findAll = (node, match, out = []) => {
    if (Array.isArray(node)) { for (const child of node) findAll(child, match, out); return out }
    if (!node || typeof node !== 'object') return out
    if (match(node)) out.push(node)
    findAll(node.props?.children, match, out)
    return out
  }
  const [hint] = findAll(tree, node => node.type?.name === 'BootFailed')
  renderStates = states
  stateIndex = 0
  renderRefs = {}
  refIndex = 0
  const body = hint.type(hint.props)
  renderStates = undefined
  const buttons = findAll(body, node => node.type === 'button')
  return {
    body, buttons,
    labels: buttons.map(button => [button.props.children].flat().join('')),
    status: findAll(body, node => node.props?.role === 'status').map(node => [node.props.children].flat().join('')),
  }
}
const settled = () => new Promise(resolve => setTimeout(resolve, 0))
const keptReport = () => JSON.parse(memory.get('ds-bot:start-report') ?? 'null')

test('a Bot team that could not start sends its log to the administrator', async () => withDom('<!doctype html><body></body>', async () => {
  viewport.innerWidth = 1280
  memory.clear()
  localMemory.clear()
  const sent = []
  const states = {}
  assert.deepEqual(bootHint({}, states).labels, ['Try again'], 'without the account plugin there is no send')
  // Signed out, the button says what it needs and cannot be pressed.
  const out = bootHint({ canSendStartLog: () => true, museSignedIn: () => false }, states)
  assert.deepEqual(out.labels, ['Try again', 'Send the log to the administrator'])
  assert.equal(out.buttons[1].props.disabled, true)
  // Signed in, the first press freezes one request; a second press waits for it.
  const signedIn = {
    canSendStartLog: () => true, museSignedIn: () => true, startLogSession: () => 's1',
    sendStartLog: (request) => { sent.push(request); return Promise.resolve() },
  }
  let drawn = bootHint(signedIn, states)
  assert.deepEqual(drawn.labels, ['Try again', 'Send the log to the administrator'])
  assert.equal(drawn.buttons[1].props.disabled, false)
  drawn.buttons[1].props.onClick()
  assert.equal(sent.length, 1)
  assert.match(sent[0].report, /The Bot team could not start/)
  assert.match(sent[0].requestId, /^ds-bot-start-[a-z0-9]+$/)
  assert.equal(sent[0].sessionId, 's1')
  assert.equal(bootHint(signedIn, states).buttons[1].props.disabled, true, 'a second press waits for the first')
  // The inbox takes it: the button says so, and the window keeps the request it sent.
  await settled()
  drawn = bootHint(signedIn, states)
  assert.deepEqual(drawn.labels, ['Try again', 'Sent'])
  assert.equal(drawn.buttons[1].props.disabled, true, 'a sent report is not sent again')
  assert.deepEqual(keptReport(), { requestId: sent[0].requestId, text: sent[0].report, sessionId: 's1', sent: true })
  assert.equal(localMemory.has('ds-bot:start-report'), false, 'local storage would keep it past the failure')
  // Another mount of the hint, as another layout or a reload draws it, reads the mark from
  // storage and offers no second send.
  drawn = bootHint(signedIn, {})
  assert.deepEqual(drawn.labels, ['Try again', 'Sent'])
  assert.equal(drawn.buttons[1].props.disabled, true)
  assert.equal(sent.length, 1)
}))

test('every press of one failed start sends the request its first press froze', async () => withDom('<!doctype html><body></body>', async () => {
  viewport.innerWidth = 1280
  memory.clear()
  const sent = []
  const states = {}
  let view = 's1'
  let answer = () => Promise.reject(Object.assign(new Error('muse-feedback/unconfirmed'), { code: 'unconfirmed' }))
  const actions = {
    canSendStartLog: () => true, museSignedIn: () => true, startLogSession: () => view,
    sendStartLog: (request) => { sent.push(request); return answer() },
  }
  bootHint(actions, states).buttons[1].props.onClick()
  await settled()
  // The inbox answers with a code the reader can act on, never with the raw code.
  const asked = bootHint(actions, states)
  assert.equal(asked.status.length, 1)
  assert.match(asked.status[0], /suggestion box/)
  assert.doesNotMatch(asked.status[0], /unconfirmed/)
  // Between the presses the window logs another error and the main view moves to another
  // conversation: the next press, from a fresh mount, still sends the first request as it was.
  noteClientError('state', new Error('the Bot API answered 404 again'))
  view = 's2'
  answer = () => Promise.resolve()
  bootHint(actions, {}).buttons[1].props.onClick()
  await settled()
  assert.equal(sent.length, 2)
  assert.deepEqual(sent[1], sent[0], 'the retry repeats the id, the text and the conversation')
  assert.equal(sent[1].sessionId, 's1')
  assert.doesNotMatch(sent[1].report, /404 again/)
  assert.equal(keptReport().sent, true)
}))

test('a start that works ends the report, and the next failure sends one of its own', async () => withDom('<!doctype html><body></body>', async () => {
  viewport.innerWidth = 1280
  memory.clear()
  const sent = []
  const actions = {
    canSendStartLog: () => true, museSignedIn: () => true, startLogSession: () => 's1',
    sendStartLog: (request) => { sent.push(request); return Promise.resolve() },
  }
  // A window starts as failing: a report left by a failure before a reload ends at the first answer.
  const start = startFailures(viewport.sessionStorage)
  bootHint(actions, {}).buttons[1].props.onClick()
  await settled()
  assert.equal(keptReport().sent, true)
  start.answered()
  assert.equal(keptReport(), null)
  // While nothing failed, the team's answers leave what the storage holds alone.
  viewport.sessionStorage.setItem('ds-bot:start-report', JSON.stringify({ requestId: 'ds-bot-start-x', text: 'x', sessionId: 's1', sent: true }))
  start.answered()
  assert.equal(keptReport().requestId, 'ds-bot-start-x')
  memory.clear()
  // The start fails again: a fresh hint offers to send, under a new id, and the team's next
  // answer ends that report too.
  start.failed()
  const again = bootHint(actions, {})
  assert.deepEqual(again.labels, ['Try again', 'Send the log to the administrator'])
  assert.equal(again.buttons[1].props.disabled, false)
  // The request id is a time in base 36; let the clock move past the first one.
  await new Promise(resolve => setTimeout(resolve, 2))
  again.buttons[1].props.onClick()
  await settled()
  assert.equal(sent.length, 2)
  assert.notEqual(sent[1].requestId, sent[0].requestId)
  start.answered()
  assert.equal(keptReport(), null)
}))

test('a failed press says why in the reader\'s language', async () => withDom('<!doctype html><body></body>', async () => {
  viewport.innerWidth = 1280
  memory.clear()
  const dicts = new Map()
  const off = installLocale({
    register: (ns, locale, dict) => { dicts.set(`${ns}:${locale}`, dict); return () => {} },
    bind: ns => (key, params) => {
      const text = dicts.get(`${ns}:zh`)?.[key] ?? key
      return params ? text.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match)) : text
    },
    getLocale: () => ({ active: 'zh', locales: [{ id: 'zh' }, { id: 'en' }] }),
  })
  try {
    const states = {}
    let code = 'unconfirmed'
    const actions = {
      canSendStartLog: () => true, museSignedIn: () => true, startLogSession: () => 's1',
      sendStartLog: () => Promise.reject(Object.assign(new Error(`muse-feedback/${code}`), { code })),
    }
    bootHint(actions, states).buttons[1].props.onClick()
    await settled()
    assert.deepEqual(bootHint(actions, states).status, ['收件箱没有确认收到。请先去意见箱看一眼，再决定要不要重发。'])
    code = 'request-conflict'
    bootHint(actions, states).buttons[1].props.onClick()
    await settled()
    const [line] = bootHint(actions, states).status
    assert.doesNotMatch(line, /[A-Za-z]{4}/, 'a mapped code reads in Chinese')
  } finally { off() }
}))

async function withDom(html, run) {
  const dom = new JSDOM(html)
  const { document, MutationObserver } = dom.window
  const globals = {
    document, MutationObserver, performance, setTimeout, clearTimeout, navigator: { userAgent: 'jsdom' },
    requestAnimationFrame: next => setTimeout(next, 0), cancelAnimationFrame: clearTimeout,
    CSS: { escape: value => value },
  }
  Object.assign(sandbox, globals)
  Object.assign(viewport, { addEventListener: dom.window.addEventListener.bind(dom.window), removeEventListener: dom.window.removeEventListener.bind(dom.window) })
  try { return await run(dom.window) }
  finally {
    for (const name of Object.keys(globals)) delete sandbox[name]
    delete viewport.addEventListener
    delete viewport.removeEventListener
  }
}

test('the floating sidebar keeps the chat margin settled at phone and rail widths', async () => {
  await withDom('<!doctype html><body><div class="x_centerCol"></div></body>', ({ document }) => {
    const fixture = { exports: {} }
    runInNewContext(outputFiles[0].text, { ...sandbox, module: fixture, exports: fixture.exports })
    const { TeamSidebar: Sidebar } = fixture.exports
    const roster = { bots: [], rooms: [], agents: [], byId: {}, ready: true }
    for (const [width, margin] of [[390, '0px'], [690, '88px']]) {
      viewport.innerWidth = width
      for (const leftDrawer of [false, true]) {
        layoutEffects = []
        Sidebar({
          wide: false, actions: {},
          useRoster: pick => pick(roster), useUi: pick => pick({ unread: {}, leftDrawer }), useRegistry: pick => pick({}),
          useSessions: pick => pick({ ids: [], byId: {} }), useUpdate: () => ({}),
        })
        const effects = layoutEffects
        layoutEffects = undefined
        effects.forEach(effect => effect())
        const style = [...document.querySelectorAll('style[data-dsh-bot="chat-room"]')].at(-1)
        assert.equal(style.sheet.cssRules[0].style.getPropertyValue('margin-left'), margin, `${width}px ${leftDrawer ? 'drawer' : 'closed'}`)
      }
    }
  })
})

// 公开#1618: DSH Desktop wraps _sidebarCol in <aside class="dshDesktopSidebarSurface">
// inside <div class="dshDesktopFrame" data-sidebar-collapsed>, whereas DSH Web puts
// _sidebarCol directly under the frame. Both structures must report collapsed accurately.
test('dshCollapsed detects collapsed ancestors in both DSH Web and DSH Desktop layouts', async () => {
  await withDom('<!doctype html><body><div class="unrelated" data-sidebar-collapsed></div></body>', () => {
    assert.equal(dshCollapsed(), null)
  })
  for (const [name, makeHtml] of [
    ['web direct parent', collapsed => `<!doctype html><body><div class="x_frame"${collapsed ? ' data-sidebar-collapsed="true"' : ''}><div class="x_sidebarCol"></div></div></body>`],
    ['desktop nested aside', collapsed => `<!doctype html><body><div class="dshDesktopFrame"${collapsed ? ' data-sidebar-collapsed' : ''}><aside class="dshDesktopSidebarSurface"><div class="dshDesktopUpstreamSidebar dshDesktop_sidebarCol"></div></aside></div></body>`],
  ]) {
    await withDom(makeHtml(true), () => {
      assert.equal(dshCollapsed(), true, `${name} collapsed`)
    })
    await withDom(`${makeHtml(false).replace('</body>', '<div class="other" data-sidebar-collapsed></div></body>')}`, () => {
      assert.equal(dshCollapsed(), false, `${name} expanded`)
    })
  }
})

test('installFrameWatch tracks data-sidebar-collapsed on DSH Desktop ancestor frame', async () => {
  await withDom('<!doctype html><body><div class="dshDesktopFrame"><aside class="dshDesktopSidebarSurface"><div class="dshDesktopUpstreamSidebar dshDesktop_sidebarCol"></div></aside></div></body>', async ({ document }) => {
    viewport.innerWidth = 1280
    const frame = createSource({ viewport: 1280, sidebarWidth: 280, collapsedWidth: 0, collapsed: false })
    const stop = installFrameWatch(frame)
    try {
      assert.equal(frame.getSnapshot().collapsed, false)
      document.querySelector('.dshDesktopFrame').setAttribute('data-sidebar-collapsed', '')
      await new Promise(resolve => setTimeout(resolve, 30))
      assert.equal(frame.getSnapshot().collapsed, true)
      document.querySelector('.dshDesktopFrame').removeAttribute('data-sidebar-collapsed')
      await new Promise(resolve => setTimeout(resolve, 30))
      assert.equal(frame.getSnapshot().collapsed, false)
    } finally { stop() }
  })
})

// The Bot view hides the shell's rail on the web too: before the shell reports its sidebar
// collapsed, the chat is not pulled 56px under a rail that is not there.
test('installFrameWatch counts no collapsed track on the web before the shell sidebar collapses', async () => {
  await withDom('<!doctype html><body><div class="x_frame"><div class="x_sidebarCol"></div><div class="x_centerCol"></div></div></body>', async () => {
    viewport.innerWidth = 1280
    const frame = createSource({ viewport: 1280, sidebarWidth: 280, collapsedWidth: 56, collapsed: false })
    const stop = installFrameWatch(frame)
    try {
      const { viewport: width, collapsedWidth, collapsed } = frame.getSnapshot()
      assert.deepEqual({ width, collapsedWidth, collapsed }, { width: 1280, collapsedWidth: 0, collapsed: false })
    } finally { stop() }
  })
})

test('TeamSidebar collapses DSH Desktop sidebar once without entering a 300ms toggle loop', async () => {
  await withDom('<!doctype html><body><div class="dshDesktopFrame"><aside class="dshDesktopSidebarSurface"><div class="dshDesktopUpstreamSidebar dshDesktop_sidebarCol"></div></aside><div class="dshDesktop_centerCol"></div></div></body>', async ({ document }) => {
    viewport.innerWidth = 1280
    const frameEl = document.querySelector('.dshDesktopFrame')
    const refs = []
    const states = []
    const cleanups = []
    let toggles = 0
    let scheduled = false
    const frame = createSource({ viewport: 1280, sidebarWidth: 280, collapsedWidth: 0, collapsed: false })
    const stopWatch = installFrameWatch(frame)
    const roster = { bots: [], rooms: [], agents: [], byId: {}, ready: true }
    const actions = {
      toggleSidebar() {
        toggles += 1
        if (frameEl.hasAttribute('data-sidebar-collapsed')) frameEl.removeAttribute('data-sidebar-collapsed')
        else frameEl.setAttribute('data-sidebar-collapsed', '')
      },
    }
    let disposed = false
    const render = () => {
      if (disposed) return
      renderRefs = refs
      refIndex = 0
      renderStates = states
      stateIndex = 0
      layoutEffects = []
      scheduleStateRender = () => {
        if (scheduled || disposed) return
        scheduled = true
        queueMicrotask(() => { scheduled = false; render() })
      }
      const snap = frame.getSnapshot()
      TeamSidebar({
        wide: !snap.collapsed, actions,
        useRoster: pick => pick(roster), useUi: pick => pick({ unread: {} }), useRegistry: pick => pick({}),
        useSessions: pick => pick({ ids: [], byId: {} }), useUpdate: () => ({}),
        useFrame: pick => pick(snap),
      })
      renderRefs = undefined
      renderStates = undefined
      scheduleStateRender = undefined
      const effects = layoutEffects
      layoutEffects = undefined
      for (const effect of effects) {
        const off = effect()
        if (typeof off === 'function') cleanups.push(off)
      }
    }
    const offFrame = frame.subscribe(() => queueMicrotask(render))
    try {
      render()
      await new Promise(resolve => setTimeout(resolve, 750))
      assert.equal(toggles, 1)
      assert.equal(frameEl.hasAttribute('data-sidebar-collapsed'), true)
      assert.equal(document.documentElement.hasAttribute('data-bt-collapsing'), false)
    } finally {
      disposed = true
      offFrame()
      stopWatch()
      for (const off of cleanups) off()
      document.documentElement.removeAttribute('data-bt-collapsing')
    }
  })
})

test('TeamSidebar leaves an already-collapsed DSH Desktop sidebar alone', async () => {
  await withDom('<!doctype html><body><div class="dshDesktopFrame" data-sidebar-collapsed><aside class="dshDesktopSidebarSurface"><div class="dshDesktopUpstreamSidebar dshDesktop_sidebarCol"></div></aside></div></body>', async ({ document }) => {
    viewport.innerWidth = 1280
    const refs = []
    const states = []
    let toggles = 0
    renderRefs = refs
    refIndex = 0
    renderStates = states
    stateIndex = 0
    layoutEffects = []
    try {
      TeamSidebar({
        wide: false,
        actions: { toggleSidebar() { toggles += 1 } },
        useRoster: pick => pick({ bots: [], rooms: [], agents: [], byId: {}, ready: true }),
        useUi: pick => pick({ unread: {} }), useRegistry: pick => pick({}),
        useSessions: pick => pick({ ids: [], byId: {} }), useUpdate: () => ({}),
      })
      const effects = layoutEffects
      layoutEffects = undefined
      for (const effect of effects) effect()
      await new Promise(resolve => setTimeout(resolve, 350))
      assert.equal(toggles, 0)
      assert.equal(document.documentElement.hasAttribute('data-bt-collapsing'), false)
    } finally {
      renderRefs = undefined
      renderStates = undefined
      layoutEffects = undefined
      document.documentElement.removeAttribute('data-bt-collapsing')
    }
  })
})

test('the account quota shows what is left beside the capsule, red with the lead\'s name once it is used up, its sentence on hover', () => {
  const textOf = node => (node === null || node === undefined || typeof node === 'boolean' ? ''
    : typeof node === 'string' || typeof node === 'number' ? String(node)
      : Array.isArray(node) ? node.map(textOf).join('') : textOf(node.props?.children))
  const me = { mode: 'enforce', total_fen: 500_000, used_fen: 400_000, left_fen: 100_000, lead_name: '王五' }
  const bar = QuotaBar({ credit: me })
  assert.equal(bar.props.role, 'meter')
  assert.equal(bar.props['aria-valuenow'], 80)
  assert.equal(bar.props['data-out'], undefined)
  assert.equal(textOf(bar), '¥1,000.00 left')
  assert.equal(bar.props.title, '¥1,000.00 left of ¥5,000.00')
  assert.match(bar.props['aria-valuetext'], /Used ¥4,000.00 · left ¥1,000.00 · total ¥5,000.00/)
  const out = QuotaBar({ credit: { ...me, used_fen: 500_000, left_fen: 0 } })
  assert.equal(out.props['data-out'], '')
  assert.equal(textOf(out), 'Quota used up · ask 王五')
  assert.equal(out.props.title, 'Quota used up · ask 王五')
  assert.equal(textOf(QuotaBar({ credit: { ...me, total_fen: 0, used_fen: 0, left_fen: 0, lead_name: null } })), 'No quota yet')
  for (const hidden of [null, undefined, { ...me, mode: 'off' }]) assert.equal(QuotaBar({ credit: hidden }), null)
})

test('the Muse avatar opens Account only when the host supplies it', () => {
  const routes = []
  const actions = { canOpenAccount: () => true, openSettings: page => routes.push(page) }
  for (const wide of [true, false]) UserCapsule({ actions, wide, user: 'Test', look: {} }).props.onClick()
  assert.deepEqual(routes, ['account', 'account'])
  const fallback = UserCapsule({ actions: { ...actions, canOpenAccount: () => false }, look: {} })
  assert.equal(fallback.type.name, 'AccountLauncher')
})

test('the quota is a ring round the avatar: the used share, red when used up, none when the money cannot be read', () => {
  const find = (node, match) => {
    if (Array.isArray(node)) return node.map(child => find(child, match)).find(Boolean)
    if (!node || typeof node !== 'object') return undefined
    return match(node) ? node : find(node.props?.children, match)
  }
  const me = { mode: 'enforce', total_fen: 500_000, used_fen: 400_000, left_fen: 100_000, lead_name: null }
  const actions = { canOpenAccount: () => true, openSettings: () => {} }
  const capsule = credit => UserCapsule({ actions, user: 'ylk', look: {}, wide: true, credit })
  const ring = tree => find(tree, node => node.type?.name === 'QuotaRing')
  const fillOf = tree => find(ring(tree).type(ring(tree).props), node => String(node.props?.className) === 'bt-quota-ring-fill')
  const dash = tree => fillOf(tree).props.strokeDasharray.split(' ').map(Number)
  const [filled, whole] = dash(capsule(me))
  assert.ok(Math.abs(filled / whole - 0.8) < 0.01)
  assert.equal(ring(capsule(me)).props.quota.out, false)
  assert.equal(ring(capsule({ ...me, used_fen: 500_000, left_fen: 0 })).props.quota.out, true)
  assert.equal(dash(capsule({ ...me, used_fen: 500_000, left_fen: 0 }))[0], dash(capsule({ ...me, used_fen: 500_000, left_fen: 0 }))[1])
  for (const hidden of [null, undefined, { ...me, mode: 'off' }]) assert.equal(ring(capsule(hidden)), undefined)
  // Wide, the capsule's own title stays the name; the rail has no room for the amounts, so its title carries them.
  assert.equal(capsule(me).props.title, 'ylk')
  const rail = UserCapsule({ actions, user: 'ylk', look: {}, credit: me })
  assert.match(rail.props.title, /^ylk\n¥1,000.00 left of ¥5,000.00\nUsed ¥4,000.00/)
  assert.equal(UserCapsule({ actions, user: 'ylk', look: {}, credit: null }).props.title, 'ylk')
})

test('the quota ring keeps the bar\'s colours, does not animate for reduced motion and adds no purple or gradient', () => {
  const rules = SIDEBAR_CSS.split('\n').filter(line => /bt-quota/.test(line))
  assert.ok(rules.some(line => /\.bt-quota-ring-fill\{stroke:var\(--bt-accent\)/.test(line)))
  assert.ok(rules.some(line => /\.bt-quota-ring\[data-out\] \.bt-quota-ring-fill\{stroke:var\(--bt-danger\)/.test(line)))
  assert.ok(rules.some(line => /prefers-reduced-motion:reduce\)\{\.bt-quota-ring-fill\{transition:none/.test(line)))
  assert.equal(rules.some(line => /gradient|#[0-9a-f]{3,6}\b|purple|violet/i.test(line)), false)
  assert.equal(/bt-quota-track|bt-quota-fill/.test(SIDEBAR_CSS), false)
})
