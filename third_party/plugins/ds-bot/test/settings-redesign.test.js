import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const repoRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))))

async function loadBundle(contents) {
  const { outputFiles } = await build({
    stdin: { contents, resolveDir: join(repoRoot, 'ds-bot') },
    bundle: true,
    format: 'cjs',
    platform: 'browser',
    write: false,
    logLevel: 'silent',
    external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
  })
  return outputFiles[0].text
}

function makeStatefulReact() {
  const states = new Map()
  const effects = new Map()
  const prevDeps = new Map()
  const activeCleanups = new Map()
  let activePath = ''
  let hookIdx = 0

  const nextSlot = () => {
    const key = `${activePath}#${hookIdx++}`
    return key
  }

  const depsChanged = (prev, next) => {
    if (prev === undefined || next === undefined) return true
    if (prev.length !== next.length) return true
    for (let i = 0; i < prev.length; i += 1) if (!Object.is(prev[i], next[i])) return true
    return false
  }

  const React = {
    Fragment: Symbol('Fragment'),
    Component: class {
      constructor(props) { this.props = props; this.state = {} }
      setState(patch) { Object.assign(this.state, typeof patch === 'function' ? patch(this.state) : patch) }
    },
    createElement(type, props, ...children) {
      return {
        type,
        props: props ?? {},
        children: children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false && c !== true),
      }
    },
    useState(init) {
      const key = nextSlot()
      if (!states.has(key)) states.set(key, typeof init === 'function' ? init() : init)
      const set = (next) => {
        const prev = states.get(key)
        states.set(key, typeof next === 'function' ? next(prev) : next)
      }
      return [states.get(key), set]
    },
    useRef(init) {
      const key = nextSlot()
      if (!states.has(key)) states.set(key, { current: init })
      return states.get(key)
    },
    useMemo(fn) {
      const key = nextSlot()
      const val = fn()
      states.set(key, val)
      return val
    },
    useCallback(fn) { return fn },
    useId() { return 'bt-id' },
    createContext(v) { return { Provider: ({ children }) => children, _v: v } },
    useContext(c) { return c?._v },
    useEffect(fn, deps) {
      const key = nextSlot()
      effects.set(key, { fn, deps })
    },
    useLayoutEffect(fn, deps) {
      const key = nextSlot()
      effects.set(key, { fn, deps })
    },
  }

  const expand = (node, path = 'root') => {
    if (Array.isArray(node)) return node.map((child, idx) => expand(child, `${path}[${idx}]`))
    if (!node || typeof node !== 'object') return node
    if (node.type === React.Fragment) return expand(node.children, `${path}.F`)
    if (typeof node.type === 'function') {
      const name = node.type.name || 'Fn'
      const compPath = `${path}/${name}:${node.props?.key ?? ''}`
      if (node.type.prototype && typeof node.type.prototype.render === 'function') {
        const inst = new node.type({ ...node.props, children: node.children })
        return expand(inst.render(), compPath)
      }
      activePath = compPath
      hookIdx = 0
      const out = node.type({ ...node.props, children: node.children })
      return expand(out, compPath)
    }
    return { ...node, children: expand(node.children ?? [], `${path}.${node.type}`) }
  }

  const runEffects = () => {
    for (const [key, cleanup] of [...activeCleanups.entries()]) {
      if (!effects.has(key)) {
        cleanup()
        activeCleanups.delete(key)
        prevDeps.delete(key)
      }
    }
    for (const [key, { fn, deps }] of effects.entries()) {
      if (!depsChanged(prevDeps.get(key), deps)) continue
      activeCleanups.get(key)?.()
      prevDeps.set(key, deps)
      const cleanup = fn()
      if (typeof cleanup === 'function') activeCleanups.set(key, cleanup)
      else activeCleanups.delete(key)
    }
    effects.clear()
  }

  return {
    React,
    render(el) {
      effects.clear()
      const tree = expand(el)
      runEffects()
      return tree
    },
    unmount() {
      for (const c of activeCleanups.values()) c()
      activeCleanups.clear()
      prevDeps.clear()
      states.clear()
      effects.clear()
    },
  }
}

function findAll(node, pred, out = []) {
  if (Array.isArray(node)) { for (const c of node) findAll(c, pred, out); return out }
  if (!node || typeof node !== 'object') return out
  if (pred(node)) out.push(node)
  for (const c of node.children ?? []) findAll(c, pred, out)
  return out
}

function textOf(node) {
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (!node || typeof node !== 'object') return ''
  return (node.children ?? []).map(textOf).join('')
}

const iconStub = () => null
const primitivesStub = {
  IconAgentPresetOutlineMedium: iconStub,
  IconArchiveOutlineMedium: iconStub,
  IconPersonalizationOutlineMedium: iconStub,
  IconSettingsOutlineMedium: iconStub,
  IconUserOutlineMedium: iconStub,
  MarkdownText: () => null,
  FishLogo: () => null,
  writeClipboard: async () => true,
  UserMessageContent: () => null,
}

const baseRoster = {
  bots: [{ id: 'chief', name: 'Chief' }, { id: 'writer', name: 'Writer' }],
  rooms: [{ id: 'r1', name: 'Design', members: ['chief', 'writer'], admin: 'chief' }],
  byId: { chief: { id: 'chief', name: 'Chief' }, writer: { id: 'writer', name: 'Writer' } },
  roomsById: { r1: { id: 'r1', name: 'Design', members: ['chief', 'writer'], admin: 'chief' } },
  mainBotIds: ['chief'],
  models: [{ ref: 'deepseek/deepseek-chat', name: 'DeepSeek Chat', provider: 'deepseek' }],
  prefs: { theme: 'deepseek' },
  connectors: { connectors: [], mail: { accounts: [] } },
  im: { connections: [], platforms: [] },
  imStatus: {},
  phone: { on: false, status: 'off', server: '', phones: [], pairing: null },
  computer: { enabled: false },
  secrets: [],
  secretStore: { mode: 'plaintext' },
}

const withGlobals = async (fn) => {
  const origWin = globalThis.window
  const origDoc = globalThis.document
  const origRaf = globalThis.requestAnimationFrame
  const origCancelRaf = globalThis.cancelAnimationFrame
  const listeners = new Set()
  globalThis.window = {
    addEventListener(type, listener) { if (type === 'keydown') listeners.add(listener) },
    removeEventListener(type, listener) { if (type === 'keydown') listeners.delete(listener) },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    innerWidth: 1280,
    innerHeight: 800,
  }
  globalThis.document = {
    body: { dataset: {}, hasAttribute: () => false },
    documentElement: { addEventListener() {}, removeEventListener() {} },
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  }
  globalThis.requestAnimationFrame = () => 0
  globalThis.cancelAnimationFrame = () => {}
  try {
    return await fn(listeners)
  } finally {
    globalThis.window = origWin
    globalThis.document = origDoc
    globalThis.requestAnimationFrame = origRaf
    globalThis.cancelAnimationFrame = origCancelRaf
  }
}

test('SettingsDialog opens on Overview, lists its nav groups, and switches discrete domain tabs for every deep link', async () => {
  const code = await loadBundle("export { SettingsDialog } from './src/client/settings.js'")
  await withGlobals(async () => {
    const harness = makeStatefulReact()
    const mod = { exports: {} }
    new Function('module', 'exports', 'require', code)(mod, mod.exports, id => (
      id === '@deepseek-ai/dsh-client-ui-primitives' ? primitivesStub : id === 'react-dom' ? { createPortal: el => el } : harness.React
    ))
    const { SettingsDialog } = mod.exports

    const mainCalls = []
    const opened = []
    const actions = {
      openSettings(page, id) { opened.push([page, id ?? null]) },
      closeSettings() {},
      setMain: (...args) => { mainCalls.push(args); return Promise.resolve() },
      providers: () => Promise.resolve({ available: true, providers: [], revision: 1 }),
      deepseekServices: () => Promise.resolve(null),
      folders: () => Promise.resolve({ team: '/work' }),
      schedules: () => Promise.resolve({ available: true, tasks: [] }),
      diagnostics: () => Promise.resolve({ entries: [], total: 0, markdown: '' }),
      repoStars: () => Promise.resolve(null),
      setPrefs: () => Promise.resolve(),
    }

    const renderPage = (page, id = null, extraProps = {}) => {
      harness.unmount()
      return harness.render(harness.React.createElement(SettingsDialog, {
        page, id, roster: baseRoster, actions, useUpdate: sel => sel({ available: true }), ...extraProps,
      }))
    }

    // No page (the desktop app's gear button) lands on Overview.
    const home = renderPage(undefined)
    assert.equal(textOf(findAll(home, n => n.type === 'h2')[0]), 'Overview')
    const nav = findAll(home, n => n.type === 'nav' && n.props?.className === 'bt-settings-nav')[0]
    const labels = findAll(nav, n => n.props?.className === 'bt-settings-label').map(textOf)
    assert.deepEqual(labels, ['Overview', 'General', 'Appearance', 'Models', 'Team', 'Connect', 'Tools', 'Usage', 'About Muse'])
    // The Muse account page joins the rail only when the account section is registered.
    const dshAccount = { sections: [{ id: 'muse-account', label: 'Account' }], items: [], renderSlot: () => null }
    const accountNav = findAll(renderPage(undefined, null, { dsh: dshAccount }), n => n.type === 'nav' && n.props?.className === 'bt-settings-nav')[0]
    assert.deepEqual(findAll(accountNav, n => n.props?.className === 'bt-settings-label').map(textOf).slice(0, 2), ['Overview', 'Account'])
    assert.equal(textOf(findAll(renderPage('account', null, { dsh: dshAccount }), n => n.type === 'h2')[0]), 'Account')
    // Team shows its count; About shows an update when one is out.
    assert.equal(textOf(findAll(nav, n => n.props?.className === 'bt-settings-count')[0]), '2')
    assert.equal(textOf(findAll(nav, n => n.props?.className === 'bt-settings-chip')[0]), 'Update')
    assert.equal(findAll(home, n => n.type === 'section' && n.props?.className === 'bt-ov-tiles').length, 1)
    assert.equal(findAll(home, n => n.props?.className === 'bt-ov-team').length, 1)
    // The legacy `guide` landing resolves to Overview.
    assert.equal(textOf(findAll(renderPage('guide'), n => n.type === 'h2')[0]), 'Overview')

    // Models lists its scroll-spy anchors in order providers → local agents → Bot models → DeepSeek services,
    // rendering all parts inside the shared scrolling page with clean separators and zero duplicate headings.
    const models = renderPage('models')
    const anchorsOf = tree => findAll(tree, n => n.type === 'nav' && n.props?.className === 'bt-settings-anchors')[0]
    assert.deepEqual(findAll(anchorsOf(models), n => n.type === 'button').map(textOf), ['Providers', 'Local agents'])
    assert.deepEqual(findAll(models, n => n.props?.className === 'bt-set-part').map(n => n.props['data-part']), ['models', 'local-agents'])
    // Keyboard navigation on the anchor bar jumps smoothly between parts.
    opened.length = 0
    anchorsOf(models).props.onKeyDown({ key: 'ArrowRight', preventDefault() {} })
    assert.deepEqual(opened, [['local-agents', null]])
    anchorsOf(models).props.onKeyDown({ key: 'End', preventDefault() {} })
    assert.deepEqual(opened.at(-1), ['local-agents', null])

    const routes = [
      ['models', 'Models', 'Providers'],
      ['local-agents', 'Models', 'Local agents'],
      ['bots', 'Team', 'Bots'],
      ['groups', 'Team', 'Group chats'],
      ['schedules', 'Team', 'Scheduled tasks'],
      ['connectors', 'Connect', 'Connectors'],
      ['im', 'Connect', 'IM'],
      ['computer', 'Tools', 'Computer use'],
      ['browser', 'Tools', 'Browser'],
      ['capabilities', 'Tools', 'Skills/MCP'],
      ['secrets', 'Tools', 'Secrets'],
      ['about', 'About Muse', 'About'],
      ['feedback', 'About Muse', 'Feedback'],
    ]
    for (const [page, expectedGroup, expectedPart] of routes) {
      const tree = renderPage(page)
      const currentNav = findAll(tree, n => n.type === 'button' && n.props['aria-current'] === 'page')[0]
      assert.equal(textOf(findAll(currentNav, n => n.props?.className === 'bt-settings-label')[0]), expectedGroup, `page "${page}" should highlight nav group "${expectedGroup}"`)
      const anchors = anchorsOf(tree)
      assert.ok(anchors, `page "${page}" should render the anchor bar`)
      const active = findAll(anchors, n => n.type === 'button' && n.props['aria-current'] === 'location')[0]
      assert.ok(textOf(active).startsWith(expectedPart), `page "${page}" should highlight anchor "${expectedPart}", got "${textOf(active)}"`)
      const partSections = findAll(tree, n => n.props?.className === 'bt-set-part')
      assert.ok(partSections.some(n => n.props['data-part'] === page), `page "${page}" should render its scrolling section`)
    }

    // Team renders Bots, Group chats, and Scheduled tasks stacked without duplicate outer headings on Groups/Schedules.
    const teamParts = findAll(renderPage('bots'), n => n.props?.className === 'bt-set-part')
    assert.deepEqual(teamParts.map(n => n.props['data-part']), ['bots', 'groups', 'schedules'])
    for (const part of teamParts) {
      assert.equal(findAll(part, n => n.props?.className === 'bt-part-head').length, 0, `part "${part.props['data-part']}" uses its own heading without duplicate outer title`)
    }

    // Team → Bots hands the Main Bot role over in one pick, naming the Bot it replaces.
    const botsTree = renderPage('bots')
    const mainSelect = findAll(botsTree, n => n.type === 'select' && n.props?.['aria-label'] === 'Main Bot')[0]
    assert.ok(mainSelect, 'one Main Bot dropdown')
    assert.equal(mainSelect.props.value, 'chief')
    assert.deepEqual(findAll(mainSelect, n => n.type === 'option').map(n => n.props.value), ['chief', 'writer'])
    mainSelect.props.onChange({ target: { value: 'writer' } })
    assert.deepEqual(mainCalls, [['writer', true, { replace: 'chief' }]])

    // A second Main Bot is listed with a way to move it first or drop the role.
    const multiMainTree = renderPage('bots', null, { roster: { ...baseRoster, mainBotIds: ['chief', 'writer'] } })
    assert.equal(findAll(multiMainTree, n => n.type === 'button' && textOf(n) === 'Move to first').length, 1)
    assert.equal(findAll(multiMainTree, n => n.type === 'button' && textOf(n) === 'Remove Main Bot role').length, 1)

    // A registered DSH section opens from the Engine list and forwards its sub-target; the
    // built-in plugins page stays out of the rail.
    const slotCalls = []
    const dshStub = {
      sections: [{ id: 'archived-sessions', label: 'Archived sessions' }, { id: 'plugins', label: 'Plugins' }],
      items: [],
      renderSlot: (name, props, opts) => { slotCalls.push({ name, props, opts }); return null },
    }
    const sectionTree = renderPage('dsh', 'archived-sessions:deep', { dsh: dshStub })
    assert.equal(textOf(findAll(sectionTree, n => n.type === 'h2')[0]), 'Archived sessions')
    const sectionCall = slotCalls.find(c => c.name === 'settings.section')
    assert.equal(sectionCall.opts.only, 'archived-sessions')
    assert.equal(sectionCall.props.subTarget, 'deep')
    const engineLabels = findAll(renderPage(undefined, null, { dsh: dshStub }), n => n.props?.className === 'bt-settings-label').map(textOf)
    assert.ok(engineLabels.includes('Archived sessions'), 'a registered DSH section is listed')
    assert.ok(!engineLabels.includes('Plugins'), 'the built-in plugins page stays out of the rail')

    // A Bot row opens the Bot's details page, where its settings live.
    const calls = []
    const botActions = { ...actions, closeSettings: () => calls.push('close'), openSession: id => calls.push(`open:${id}`), showDetails: id => calls.push(`details:${id}`) }
    const botRows = findAll(renderPage('bots', null, { actions: botActions }), n => n.type === 'button' && n.props?.className === 'bt-set-row')
    await botRows.find(row => textOf(row).includes('Chief')).props.onClick()
    assert.deepEqual(calls, ['close', 'open:chief', 'details:chief'])
    // `bots/new` drills into a dedicated New Bot subpage with a Back to Bots bar.
    const newBotButton = tree => findAll(tree, n => n.type === 'button' && n.props?.['data-tour'] === 'new-bot')
    assert.equal(newBotButton(renderPage('bots')).length, 1)
    const creatingTree = renderPage('bots', 'new')
    assert.equal(anchorsOf(creatingTree), undefined, 'New Bot subpage hides Team anchors')
    assert.equal(textOf(findAll(creatingTree, n => n.type === 'h2')[0]), 'New Bot')
    assert.equal(findAll(creatingTree, n => n.type === 'button' && n.props['aria-label'] === 'Back to Bots').length, 1)
    assert.equal(newBotButton(creatingTree).length, 0, 'the form replaces its button')
    harness.unmount()
  })
})

test('Settings search opens as a palette from the rail or ⌘K, finds settings, Bots and models, and Escape closes it before Settings', async () => {
  const code = await loadBundle("export { SettingsDialog } from './src/client/settings.js'")
  await withGlobals(async (listeners) => {
    const harness = makeStatefulReact()
    const mod = { exports: {} }
    new Function('module', 'exports', 'require', code)(mod, mod.exports, id => (
      id === '@deepseek-ai/dsh-client-ui-primitives' ? primitivesStub : id === 'react-dom' ? { createPortal: el => el } : harness.React
    ))
    const { SettingsDialog } = mod.exports

    let closed = 0
    const opened = []
    let currentPage = 'general'
    let currentId = null
    const actions = {
      openSettings: (page, id) => { opened.push([page, id ?? null]); currentPage = page; currentId = id ?? null },
      closeSettings: () => { closed += 1 },
      providers: () => Promise.resolve({ available: true, providers: [], revision: 1 }),
      folders: () => Promise.resolve({ team: '/work' }),
      setPrefs: () => Promise.resolve(),
    }
    const draw = () => harness.render(harness.React.createElement(SettingsDialog, {
      page: currentPage, id: currentId, roster: baseRoster, actions, useUpdate: sel => sel({}),
    }))
    const fire = event => { for (const fn of Array.from(listeners)) fn({ isComposing: false, preventDefault() {}, stopPropagation() {}, ...event }) }
    // ⌘K on a Mac, Ctrl+K elsewhere; the other one is left to the text fields.
    const mac = /mac|iphone|ipad/i.test(globalThis.navigator?.platform ?? globalThis.navigator?.userAgent ?? '')
    const primary = mac ? { metaKey: true } : { ctrlKey: true }
    const other = mac ? { ctrlKey: true } : { metaKey: true }

    let tree = draw()
    const searchInput = () => findAll(tree, n => n.type === 'input' && n.props?.className === 'bt-set-search-input')[0]
    const hits = () => findAll(tree, n => n.type === 'button' && n.props?.className === 'bt-set-search-hit')
    const type = (value) => { searchInput().props.onChange({ target: { value } }); tree = draw() }
    assert.equal(searchInput(), undefined, 'the palette stays closed until asked for')

    // The rail's search button opens the palette with immediate quick-jump suggestions.
    findAll(tree, n => n.type === 'button' && n.props?.className === 'bt-set-search')[0].props.onClick()
    tree = draw()
    assert.ok(searchInput())
    assert.ok(hits().length > 0, 'empty query should show quick-jump pages and Bots')

    // Title/group matches rank ahead of keyword-only hits ("model" ranks Default model / Bot models ahead of Providers / keywords).
    type('model')
    const modelTitles = hits().map(h => textOf(findAll(h, n => n.props?.className === 'bt-set-search-title')[0]))
    assert.ok(modelTitles.indexOf('Default model') >= 0 && modelTitles.indexOf('Providers') >= 0)
    assert.ok(modelTitles.indexOf('Default model') < modelTitles.indexOf('Providers'), 'title match must outrank group/keyword hit')

    // Searching "模型" surfaces Default model / Providers / Bot models without irrelevant General ahead of them.
    type('模型')
    const zhModelTitles = hits().map(h => textOf(findAll(h, n => n.props?.className === 'bt-set-search-title')[0]))
    assert.ok(zhModelTitles.includes('Default model') && zhModelTitles.includes('Providers'))
    assert.equal(zhModelTitles.includes('General'), false)

    // Chinese keywords reach IM.
    type('微信')
    assert.equal(hits().length, 1)
    assert.match(textOf(hits()[0]), /IM/)

    // IME composition Enter & Escape (isComposing and legacy keyCode 229) must not navigate or close.
    searchInput().props.onKeyDown({ key: 'Enter', isComposing: true, preventDefault() {}, stopPropagation() {} })
    searchInput().props.onKeyDown({ key: 'Enter', isComposing: false, keyCode: 229, preventDefault() {}, stopPropagation() {} })
    searchInput().props.onKeyDown({ key: 'Escape', isComposing: true, preventDefault() {}, stopPropagation() {} })
    assert.deepEqual(opened, [])
    tree = draw()
    assert.equal(searchInput().props.value, '微信')

    // Escape from outside the field closes the palette, not Settings; a second one closes Settings.
    fire({ key: 'Escape', keyCode: 27 })
    assert.equal(closed, 0)
    tree = draw()
    assert.equal(searchInput(), undefined)
    fire({ key: 'Escape', keyCode: 27 })
    assert.equal(closed, 1)

    // ⌘K (or Ctrl+K) opens it again from anywhere in Settings; plain K and the other
    // platform's modifier do nothing.
    fire({ key: 'k' })
    fire({ key: 'k', ...other })
    tree = draw()
    assert.equal(searchInput(), undefined)
    fire({ key: 'k', ...primary })
    tree = draw()
    assert.ok(searchInput())

    // Exact visible control labels match.
    for (const q of ['Show thinking', 'Bot animation', 'Bring up related memory', 'Background commands', 'Bubble width']) {
      type(q)
      assert.ok(hits().length >= 1, `search should match "${q}"`)
    }

    // Bots and group chats are found by name and open their own settings.
    type('writer')
    const botHit = hits().find(hit => textOf(hit).includes('Writer'))
    assert.ok(botHit)
    botHit.props.onClick()
    assert.deepEqual(opened.at(-1), ['bots', 'writer'])
    tree = draw()
    assert.equal(searchInput(), undefined, 'picking a hit closes the palette')

    // A model opens Providers; Muse changes a Bot's model on its own details page.
    fire({ key: 'k', ...primary })
    tree = draw()
    type('deepseek chat')
    const modelHit = hits().find(hit => textOf(hit).includes('DeepSeek Chat'))
    assert.ok(modelHit)
    modelHit.props.onClick()
    assert.deepEqual(opened.at(-1), ['models', null])
    tree = draw()

    // Searching "memory" opens General with Advanced expanded; a later Advanced hit re-expands it.
    fire({ key: 'k', ...primary })
    tree = draw()
    type('memory')
    hits()[0].props.onClick()
    assert.deepEqual(opened.at(-1), ['general', null])
    draw()
    tree = draw()
    let collapseBtn = findAll(tree, n => n.type === 'button' && n.props?.className === 'bt-set-row bt-set-collapse')[0]
    assert.equal(collapseBtn.props['aria-expanded'], true, 'jumping to Memory via search must auto-expand Advanced')
    collapseBtn.props.onClick()
    tree = draw()
    collapseBtn = findAll(tree, n => n.type === 'button' && n.props?.className === 'bt-set-row bt-set-collapse')[0]
    assert.equal(collapseBtn.props['aria-expanded'], false, 'manual click collapses Advanced')

    fire({ key: 'k', ...primary })
    tree = draw()
    type('Background commands')
    hits()[0].props.onClick()
    draw()
    tree = draw()
    collapseBtn = findAll(tree, n => n.type === 'button' && n.props?.className === 'bt-set-row bt-set-collapse')[0]
    assert.equal(collapseBtn.props['aria-expanded'], true, 'second Advanced search hit must re-expand Advanced')
    harness.unmount()
  })
})

// Owner 12-01: 「把更新版本后的指引删掉」. DS Bot 0.4.2's Settings walkthrough started by itself on the first open after
// the update; Muse has no walkthrough at all: nothing starts on open, no page has a Guide button, About has no replay.
test('Settings starts no walkthrough and offers none, on any page or in About', async () => {
  const code = await loadBundle("export { SettingsDialog } from './src/client/settings.js'")
  await withGlobals(async () => {
    const store = new Map()
    globalThis.window.localStorage = { getItem: key => (store.has(key) ? store.get(key) : null), setItem: (key, val) => { store.set(key, String(val)) } }
    const harness = makeStatefulReact()
    const mod = { exports: {} }
    new Function('module', 'exports', 'require', code)(mod, mod.exports, id => (
      id === '@deepseek-ai/dsh-client-ui-primitives' ? primitivesStub : id === 'react-dom' ? { createPortal: el => el } : harness.React
    ))
    const { SettingsDialog } = mod.exports
    const actions = {
      openSettings: () => {}, closeSettings: () => {},
      providers: () => Promise.resolve({ available: true, providers: [], revision: 1 }),
      deepseekServices: () => Promise.resolve(null), folders: () => Promise.resolve({ team: '/work' }),
      schedules: () => Promise.resolve({ available: true, tasks: [] }),
      diagnostics: () => Promise.resolve({ entries: [], total: 0, markdown: '' }),
      repoStars: () => Promise.resolve(null), setPrefs: () => Promise.resolve(),
    }
    for (const page of ['overview', 'general', 'models', 'bots', 'connectors', 'computer', 'about']) {
      harness.unmount()
      const tree = harness.render(harness.React.createElement(SettingsDialog, { page, id: null, roster: baseRoster, actions, useUpdate: sel => sel({}) }))
      assert.equal(findAll(tree, n => typeof n.props?.className === 'string' && n.props.className.includes('bt-tour')).length, 0, `no walkthrough on ${page}`)
      assert.equal(findAll(tree, n => n.type === 'button' && /^(Guide|Start)$/.test(textOf(n).trim())).length, 0, `no Guide or Start button on ${page}`)
    }
    assert.equal(store.size, 0, 'nothing records a walkthrough as seen')
    harness.unmount()
  })
})

test('BrowserPage collapses Allow an action form behind Allow action toggle and uses Segmented duration', async () => {
  const code = await loadBundle("export { BrowserPage } from './src/client/browser-settings.js'")
  await withGlobals(async () => {
    const harness = makeStatefulReact()
    const mod = { exports: {} }
    new Function('module', 'exports', 'require', code)(mod, mod.exports, id => (
      id === '@deepseek-ai/dsh-client-ui-primitives' ? primitivesStub : id === 'react-dom' ? { createPortal: el => el } : harness.React
    ))
    const { BrowserPage } = mod.exports

    const Section = ({ title, action, children }) => harness.React.createElement('section', null, harness.React.createElement('h3', null, title), action, children)
    const Row = ({ label, hint, children }) => harness.React.createElement('div', null, harness.React.createElement('span', null, label), hint ? harness.React.createElement('span', null, hint) : null, children)

    const draw = () => harness.render(harness.React.createElement(BrowserPage, {
      roster: baseRoster, actions: { updateBot: () => Promise.resolve() }, run: p => p, Section, Row,
    }))

    let tree = draw()
    assert.equal(findAll(tree, n => n.type === 'form').length, 0, 'form should be collapsed initially')
    const toggleBtn = () => findAll(tree, n => n.type === 'button' && textOf(n).includes('Allow action'))[0]
    assert.ok(toggleBtn())
    toggleBtn().props.onClick()
    tree = draw()
    assert.equal(findAll(tree, n => n.type === 'form').length, 1)
    assert.equal(findAll(tree, n => n.type === 'select').length, 0, 'BrowserPage must use custom SelectMenu, not raw <select>')
    assert.ok(findAll(tree, n => n.props?.className?.includes('bt-seg')).length >= 1, 'Duration should use Segmented')

    // Editing bot, site, actions, and duration then clicking Cancel must discard the draft on reopen.
    const botPicker = () => findAll(tree, n => n.type === 'button' && n.props?.['aria-haspopup'] === 'listbox' && n.props?.['aria-label'] === 'Bot')[0]
    assert.equal(botPicker().props['data-value'], 'chief')
    botPicker().props.onClick({ detail: 1 })
    tree = draw()
    findAll(tree, n => n.type === 'button' && n.props?.role === 'option' && textOf(n) === 'Writer')[0].props.onClick()
    findAll(tree, n => n.type === 'input' && n.props?.className?.includes('bt-browser-site'))[0].props.onChange({ target: { value: 'example.com' } })
    assert.equal(findAll(tree, n => n.type === 'input' && n.props?.type === 'checkbox').length, 0, 'BrowserPage must use custom aria-pressed action pills, not native checkboxes')
    const actionPills = () => findAll(tree, n => n.type === 'button' && n.props?.className === 'bt-browser-action-choice')
    assert.equal(actionPills().length, 4)
    actionPills()[1].props.onClick()
    const permBtn = findAll(tree, n => n.type === 'button' && textOf(n) === 'Permanent')[0]
    permBtn.props.onClick()
    tree = draw()
    assert.equal(botPicker().props['data-value'], 'writer')
    assert.equal(findAll(tree, n => n.type === 'input' && n.props?.className?.includes('bt-browser-site'))[0].props.value, 'example.com')
    assert.deepEqual(actionPills().map(b => b.props['aria-pressed']), [true, true, false, false])
    assert.equal(findAll(tree, n => n.type === 'button' && textOf(n) === 'Permanent')[0].props['aria-pressed'], true)

    findAll(tree, n => n.type === 'button' && textOf(n) === 'Cancel')[0].props.onClick()
    tree = draw()
    assert.equal(findAll(tree, n => n.type === 'form').length, 0)

    toggleBtn().props.onClick()
    tree = draw()
    assert.equal(botPicker().props['data-value'], 'chief')
    assert.equal(findAll(tree, n => n.type === 'input' && n.props?.className?.includes('bt-browser-site'))[0].props.value, '')
    assert.deepEqual(actionPills().map(b => b.props['aria-pressed']), [true, false, false, false])
    assert.equal(findAll(tree, n => n.type === 'button' && textOf(n) === '1 hour')[0].props['aria-pressed'], true)
    assert.equal(findAll(tree, n => n.type === 'button' && textOf(n) === 'Permanent')[0].props['aria-pressed'], false)
    harness.unmount()
  })
})

test('Overview fixes a missing API key in place, marks the Bots it stops, and sums the last 7 days', async () => {
  const code = await loadBundle("export { SettingsDialog } from './src/client/settings.js'")
  await withGlobals(async () => {
    const harness = makeStatefulReact()
    const mod = { exports: {} }
    new Function('module', 'exports', 'require', code)(mod, mod.exports, id => (
      id === '@deepseek-ai/dsh-client-ui-primitives' ? primitivesStub : id === 'react-dom' ? { createPortal: el => el } : harness.React
    ))
    const { SettingsDialog } = mod.exports
    const bots = [
      { id: 'chief', name: 'Chief', model: 'deepseek/deepseek-chat' },
      { id: 'writer', name: 'Writer', model: 'anthropic/claude-sonnet' },
    ]
    const roster = {
      ...baseRoster,
      bots,
      byId: Object.fromEntries(bots.map(bot => [bot.id, bot])),
      models: [
        { ref: 'deepseek/deepseek-chat', name: 'DeepSeek Chat', provider: 'deepseek', providerName: 'DeepSeek' },
        { ref: 'anthropic/claude-sonnet', name: 'Claude Sonnet', provider: 'anthropic', providerName: 'Anthropic', needsKey: true },
      ],
    }
    const keys = []
    const now = '2026-11-21 10'
    const actions = {
      openSettings() {},
      closeSettings() {},
      setPrefs: () => Promise.resolve(),
      providers: () => Promise.resolve({
        available: true, revision: 1, addable: [],
        providers: [
          { id: 'deepseek', name: 'DeepSeek', key: { configured: true, writable: true }, models: [{ ref: 'deepseek/deepseek-chat', name: 'DeepSeek Chat' }] },
          { id: 'anthropic', name: 'Anthropic', key: { configured: false, writable: true }, models: [{ ref: 'anthropic/claude-sonnet', name: 'Claude Sonnet' }] },
        ],
      }),
      setProviderKey: (provider, value) => { keys.push([provider, value]); return Promise.resolve({ providers: [] }) },
      // Hourly rows: [hour, owner, model, kind, input, cacheRead, cacheWrite, output, calls].
      usage: () => Promise.resolve({ now, scanning: false, rows: [[now, 'chief', 'deepseek/deepseek-chat', 'chat', 1000, 0, 0, 500, 1], ['2026-11-19 09', 'chief', 'deepseek/deepseek-chat', 'chat', 2000, 0, 0, 0, 1]] }),
      schedules: () => Promise.resolve({ available: true, tasks: [{ id: 't1', status: 'active', kind: 'daily', time: '09:00', scheduledAt: '2099-01-01T09:00:00Z' }] }),
    }
    const draw = () => harness.render(harness.React.createElement(SettingsDialog, { page: 'overview', id: null, roster, actions, useUpdate: sel => sel({}) }))
    draw()
    await new Promise(resolve => setTimeout(resolve, 0))
    draw()
    await new Promise(resolve => setTimeout(resolve, 0))
    let tree = draw()

    const alerts = findAll(tree, n => n.props?.className === 'bt-ov-alert')
    assert.equal(alerts.length, 1, 'only the provider a Bot uses and lacks a key asks for one')
    assert.match(textOf(alerts[0]), /Anthropic needs an API key/)
    assert.match(textOf(alerts[0]), /Used by Writer/)
    const field = findAll(alerts[0], n => n.type === 'input' && n.props?.className === 'bt-secret-input')[0]
    field.props.onChange({ target: { value: 'sk-test' } })
    tree = draw()
    const save = findAll(findAll(tree, n => n.props?.className === 'bt-ov-alert')[0], n => n.type === 'button' && textOf(n) === 'Save')[0]
    save.props.onClick()
    assert.deepEqual(keys, [['anthropic', 'sk-test']])

    // The Bot on the keyless model wears a warning dot; the other does not.
    const faces = findAll(tree, n => n.type === 'button' && n.props?.className === 'bt-ov-bot')
    const dotted = faces.filter(face => findAll(face, n => n.props?.className === 'bt-ov-face-dot').length > 0).map(face => textOf(findAll(face, n => n.props?.className === 'bt-ov-bot-name')[0]))
    assert.deepEqual(dotted, ['Writer'])

    // Models counts what can run now; usage sums seven days; one scheduled task is active.
    const tiles = findAll(tree, n => n.type === 'button' && n.props?.className === 'bt-ov-tile')
    const value = at => textOf(findAll(tiles[at], n => n.props?.className === 'bt-ov-value')[0])
    assert.equal(value(0), '1models')
    assert.equal(value(3), '3.5Ktokens')
    assert.equal(value(4), '1active')

    harness.unmount()
  })
})

test('General Locations shows Data location from folders() fallback when dsBotApp is absent', async () => {
  const code = await loadBundle("export { SettingsDialog } from './src/client/settings.js'")
  await withGlobals(async () => {
    const prevApp = globalThis.dsBotApp
    delete globalThis.dsBotApp
    try {
      const harness = makeStatefulReact()
      const mod = { exports: {} }
      new Function('module', 'exports', 'require', code)(mod, mod.exports, id => (
        id === '@deepseek-ai/dsh-client-ui-primitives' ? primitivesStub : id === 'react-dom' ? { createPortal: el => el } : harness.React
      ))
      const { SettingsDialog } = mod.exports
      const actions = {
        openSettings() {},
        closeSettings() {},
        folders: () => Promise.resolve({ team: '/tmp/team-ws', data: '/tmp/dsh-data' }),
        setPrefs: () => Promise.resolve(),
      }
      const draw = () => harness.render(harness.React.createElement(SettingsDialog, {
        page: 'general', id: null, roster: baseRoster, actions, useUpdate: sel => sel({}),
      }))
      draw()
      await new Promise(resolve => setTimeout(resolve, 0))
      const tree = draw()
      const text = textOf(tree)
      assert.match(text, /Data location/)
      assert.match(text, /\/tmp\/dsh-data/)
      harness.unmount()
    } finally {
      if (prevApp !== undefined) globalThis.dsBotApp = prevApp
    }
  })
})

test('a part keeps the request it opened with while the user moves between anchors of its domain', async () => {
  const code = await loadBundle("export { SettingsDialog } from './src/client/settings.js'")
  await withGlobals(async () => {
    const harness = makeStatefulReact()
    const mod = { exports: {} }
    new Function('module', 'exports', 'require', code)(mod, mod.exports, id => (
      id === '@deepseek-ai/dsh-client-ui-primitives' ? primitivesStub : id === 'react-dom' ? { createPortal: el => el } : harness.React
    ))
    const { SettingsDialog } = mod.exports
    let route = ['schedules', 'chief']
    const actions = {
      openSettings: (page, id) => { route = [page, id ?? null] },
      closeSettings() {},
      setPrefs: () => Promise.resolve(),
      providers: () => Promise.resolve({ available: true, providers: [], revision: 1 }),
      schedules: () => Promise.resolve({ available: true, tasks: [] }),
    }
    const draw = () => harness.render(harness.React.createElement(SettingsDialog, { page: route[0], id: route[1], roster: baseRoster, actions, useUpdate: sel => sel({}) }))
    const anchorBtn = (tree, label) => findAll(tree, n => n.type === 'button' && n.props?.className === 'bt-anchor' && textOf(n) === label)[0]
    const panel = (tree, key) => findAll(tree, n => n.props?.className === 'bt-set-part' && n.props?.['data-part'] === key)[0]
    const newTaskButton = tree => findAll(panel(tree, 'schedules'), n => n.type === 'button' && n.props?.['data-tour'] === 'new-task')
    draw()
    await new Promise(resolve => setTimeout(resolve, 0))
    let tree = draw()
    assert.equal(newTaskButton(tree).length, 0, 'a new-task link opens the form')
    // Moving to Bots anchor and back keeps the open request on the shared scrolling page.
    anchorBtn(tree, 'Bots').props.onClick()
    tree = draw()
    assert.ok(panel(tree, 'schedules'), 'all parts of Team stay mounted in the scrolling page')
    anchorBtn(tree, 'Scheduled tasks').props.onClick()
    tree = draw()
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = draw()
    assert.equal(newTaskButton(tree).length, 0, 'returning via anchor keeps the open request')
    // Another domain starts clean: back on Team → Scheduled tasks without a request, the form is closed.
    route = ['models', null]
    draw()
    route = ['schedules', null]
    tree = draw()
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = draw()
    assert.equal(newTaskButton(tree).length, 1)
    harness.unmount()
  })
})

test('Scheduled tasks "Show all" clears a Bot filter, while an anchor round trip keeps it', async () => {
  const code = await loadBundle("export { SettingsDialog } from './src/client/settings.js'")
  await withGlobals(async () => {
    const harness = makeStatefulReact()
    const mod = { exports: {} }
    new Function('module', 'exports', 'require', code)(mod, mod.exports, id => (
      id === '@deepseek-ai/dsh-client-ui-primitives' ? primitivesStub : id === 'react-dom' ? { createPortal: el => el } : harness.React
    ))
    const { SettingsDialog } = mod.exports
    let route = ['schedules', 'bot:chief']
    const actions = {
      openSettings: (page, id) => { route = [page, id ?? null] },
      closeSettings() {},
      setPrefs: () => Promise.resolve(),
      providers: () => Promise.resolve({ available: true, providers: [], revision: 1 }),
      schedules: () => Promise.resolve({ available: true, tasks: [] }),
    }
    const draw = () => harness.render(harness.React.createElement(SettingsDialog, { page: route[0], id: route[1], roster: baseRoster, actions, useUpdate: sel => sel({}) }))
    const part = tree => findAll(tree, n => n.props?.className === 'bt-set-part' && n.props?.['data-part'] === 'schedules')[0]
    const showAll = tree => findAll(part(tree), n => n.type === 'button' && textOf(n) === 'Show all')
    draw()
    await new Promise(resolve => setTimeout(resolve, 0))
    let tree = draw()
    assert.equal(showAll(tree).length, 1, "a Bot's link filters to that Bot")

    // Move anchor to Bots and back: still filtered.
    findAll(tree, n => n.type === 'button' && n.props?.className === 'bt-anchor' && textOf(n) === 'Bots')[0].props.onClick()
    tree = draw()
    findAll(tree, n => n.type === 'button' && n.props?.className === 'bt-anchor' && textOf(n) === 'Scheduled tasks')[0].props.onClick()
    tree = draw()
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = draw()
    assert.equal(showAll(tree).length, 1, 'an anchor round trip keeps the filter')

    // "Show all" routes to the part without an owner: every Bot's tasks.
    showAll(tree)[0].props.onClick()
    tree = draw()
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = draw()
    assert.equal(showAll(tree).length, 0, '"Show all" lifts the filter')

    // A new task after "Show all" targets a real Bot, not the filter string.
    findAll(part(tree), n => n.type === 'button' && n.props?.['data-tour'] === 'new-task')[0].props.onClick()
    tree = draw()
    const target = findAll(part(tree), n => n.type === 'select' && n.props?.className?.includes('bt-task-bot'))[0]
    assert.equal(target.props.value, 'chief', 'the form starts on a real Bot, not the filter string')
    harness.unmount()
  })
})

test('search finds a model once per provider, and Muse offers no batch switch', async () => {
  const code = await loadBundle("export { searchHits } from './src/client/settings-palette.js'")
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', code)(mod, mod.exports, () => makeStatefulReact().React)
  const { searchHits } = mod.exports
  const models = [
    { ref: 'deepseek/deepseek-chat', name: 'DeepSeek Chat', providerName: 'DeepSeek' },
    { ref: 'router/deepseek-chat', name: 'DeepSeek Chat', providerName: 'Router' },
  ]
  const bots = [{ id: 'a', name: 'A', model: 'deepseek/deepseek-chat' }]
  const hitsFor = list => searchHits('deepseek chat', { roster: { bots: list, rooms: [], models } })
  // Both providers' models are found by the name they share, each naming its provider.
  const found = hitsFor(bots).filter(hit => hit.kind === 'model')
  assert.deepEqual(found.map(hit => [hit.title, hit.meta]), [['DeepSeek Chat', 'DeepSeek'], ['DeepSeek Chat', 'Router']])
  assert.deepEqual(found.map(hit => hit.page), ['models', 'models'])
  // Muse has no Bot models page, so no batch switch is offered at all.
  const local = [{ id: 'l', name: 'L', model: 'local-codex-cli/default' }]
  assert.equal(hitsFor(bots).concat(hitsFor(local)).filter(hit => hit.kind === 'action').length, 0)
})
