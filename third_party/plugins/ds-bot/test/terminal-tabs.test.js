// Muse: a terminal opens as a tab of the Bot's panel (team-actions.js); closing the tab in
// view goes back to the terminal list. The tabs belong to the Bot, so they stay on the strip when
// its chat goes on in a new part, and each terminal keeps running in the part it started in.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { tabOwnerOf, terminalCards } from '../src/client/side-model.js'
import { createSource } from '../src/client/sources.js'
import { teamActions } from '../src/client/team-actions.js'

// React, React DOM and jsdom come from the harness that test/harness-resolve.mjs found.
const PLUGIN = dirname(dirname(fileURLToPath(import.meta.url)))
const HARNESS = process.env.DSH_HARNESS ?? join(PLUGIN, '..', 'deepseek-harness')
const { JSDOM } = createRequire(join(HARNESS, 'package.json'))('jsdom')
const requireWeb = createRequire(join(HARNESS, 'apps/web/package.json'))
const { act, createElement: h } = requireWeb('react')
const { createRoot } = requireWeb('react-dom/client')

const { outputFiles } = await build({
  stdin: { contents: "export { TerminalCards, terminalSessionKey } from './src/client/terminal-cards.js'", resolveDir: PLUGIN },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})

function mount(t) {
  const dom = new JSDOM('<!doctype html><body><main></main></body>')
  const globals = { window: dom.window, document: dom.window.document, Element: dom.window.Element, IS_REACT_ACT_ENVIRONMENT: true }
  const descriptors = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value })
  const module = { exports: {} }
  runInNewContext(outputFiles[0].text, {
    ...globals, navigator: dom.window.navigator, module, exports: module.exports, Intl, URL, setTimeout, clearTimeout,
    require: name => (name === '@deepseek-ai/dsh-client-ui-primitives' ? {} : requireWeb(name)),
  })
  const root = createRoot(dom.window.document.querySelector('main'))
  t.after(() => {
    act(() => root.unmount())
    dom.window.close()
    for (const [key, descriptor] of descriptors) {
      if (descriptor === undefined) delete globalThis[key]
      else Object.defineProperty(globalThis, key, descriptor)
    }
  })
  const render = async (element) => { await act(async () => { root.render(element) }) }
  return { client: module.exports, document: dom.window.document, render }
}

const store = (value) => {
  let state = value
  return { getSnapshot: () => state, set: (next) => { state = typeof next === 'function' ? next(state) : next } }
}
const actionsOn = ui => teamActions({ call: async () => ({}), after: promise => promise, partFor: id => id, roster: store({ byId: {}, roomsById: {} }), ui, live: {}, cards: {}, heldCards: {}, turnClock: {}, panelFolded: () => false })

test('a terminal opens in a tab of its panel and the panel goes to it', () => {
  const ui = store({ details: null, view: 'browser', tab: null })
  const actions = actionsOn(ui)
  actions.openTerminalTab('a', { key: 't1', session: 'a' })
  actions.openTerminalTab('a', { key: 't2', session: 'a', terminalId: 'host-2' })
  actions.openTerminalTab('a', { key: 't1', session: 'a' })
  const state = ui.getSnapshot()
  assert.deepEqual(state.terminalTabs, { a: [{ key: 't1', session: 'a' }, { key: 't2', session: 'a', terminalId: 'host-2' }] })
  assert.deepEqual([state.details, state.view, state.tab], ['a', 'details', 'terminal:t1'])
})

test('closing the terminal tab in view goes back to the list; closing another leaves the view', () => {
  const ui = store({ details: 'a', view: 'details', tab: 'terminal:t1', terminalTabs: { a: [{ key: 't1', session: 'a' }, { key: 't2', session: 'a' }] } })
  const actions = actionsOn(ui)
  actions.closeTerminalTab('a', 't2')
  assert.equal(ui.getSnapshot().tab, 'terminal:t1')
  actions.closeTerminalTab('a', 't1')
  assert.deepEqual([ui.getSnapshot().tab, ui.getSnapshot().terminalTabs.a], ['terminal', []])
  const before = ui.getSnapshot()
  actions.closeTerminalTab('a', 'gone')
  assert.equal(ui.getSnapshot(), before)
})

// A Bot `a` whose chat has the parts `a` and `a-p2` (current), a second Bot `b`, and a group `g`
// whose own Session went on from `g` to `g-p2`.
const BOT_A = { id: 'a', sessionId: 'a-p2', parts: ['a'] }
const ROOM = { id: 'g', sessionId: 'g-p2', ownParts: ['g'] }
const ROSTER = { byId: { a: BOT_A, 'a-p2': BOT_A, b: { id: 'b' } }, roomsById: { g: ROOM, 'g-p2': ROOM }, sideChats: {} }

test('every part of a Bot or a group finds the one that holds its panel tabs', () => {
  assert.deepEqual(['a', 'a-p2', 'b', 'g', 'g-p2', 'stranger'].map(id => tabOwnerOf(ROSTER, id)), ['a', 'a', 'b', 'g', 'g', 'stranger'])
  assert.equal(tabOwnerOf(undefined, 'a'), 'a')
})

test('a terminal tab is kept for the Bot, opened and closed through any part of its chat', () => {
  const ui = createSource({ details: null, view: 'details', tab: null })
  const actions = teamActions({ call: async () => {}, after: promise => promise, partFor: id => id, roster: createSource(ROSTER), ui })
  const first = { key: 'bot-terminal:1', session: 'a' }
  actions.openTerminalTab('a', first)
  assert.deepEqual(ui.getSnapshot().terminalTabs, { a: [first] })
  assert.equal(ui.getSnapshot().details, 'a')
  assert.equal(ui.getSnapshot().tab, 'terminal:bot-terminal:1')
  // After the chat went on, the panel follows the new part and opens the next terminal there.
  const second = { key: 'bot-terminal:2', session: 'a-p2' }
  actions.openTerminalTab('a-p2', second)
  actions.openTerminalTab('a-p2', second)
  assert.deepEqual(ui.getSnapshot().terminalTabs, { a: [first, second] })
  assert.deepEqual(actions.terminalTabsOf('a-p2'), [first, second])
  assert.deepEqual(actions.terminalTabsOf('a'), [first, second])
  assert.deepEqual(actions.terminalTabsOf('b'), [])
  // Closing the tab in view, through either part, goes back to the terminal list.
  actions.showDetails('a-p2', 'terminal:bot-terminal:1')
  actions.closeTerminalTab('a', 'bot-terminal:1')
  assert.deepEqual(ui.getSnapshot().terminalTabs.a, [second])
  assert.equal(ui.getSnapshot().tab, 'terminal')
  // A tab out of view closes without moving the drawer.
  actions.showDetails('a-p2', 'details')
  actions.closeTerminalTab('a-p2', 'bot-terminal:2')
  assert.deepEqual(ui.getSnapshot().terminalTabs.a, [])
  assert.equal(ui.getSnapshot().tab, 'details')
  const before = ui.getSnapshot()
  actions.closeTerminalTab('a', 'bot-terminal:9')
  assert.equal(ui.getSnapshot(), before)
})

test('the panel following the next part of the chat keeps the open terminal in view', () => {
  const ui = createSource({ details: 'a', view: 'details', tab: 'terminal:bot-terminal:1', side: null })
  const actions = teamActions({ call: async () => {}, after: promise => promise, partFor: id => id, roster: createSource(ROSTER), ui })
  actions.followPanel('a-p2')
  assert.equal(ui.getSnapshot().tab, 'terminal:bot-terminal:1')
  // A group's own Session going on keeps its drawer tab too.
  ui.set(state => ({ ...state, details: 'g', tab: 'details' }))
  actions.followPanel('g-p2')
  assert.equal(ui.getSnapshot().tab, 'details')
  assert.equal(ui.getSnapshot().details, 'g-p2')
  actions.followPanel('b')
  assert.equal(ui.getSnapshot().tab, null)
})

test('a tab of an earlier part takes its card from the list of the part it runs in', () => {
  const listed = [{ id: 'x2', title: 'zsh', cwd: '/w', state: 'running', control: 'user' }]
  const elsewhere = [{ id: 'x1', title: 'npm run dev', cwd: '/w/app', state: 'exited', control: 'agent' }]
  const tabs = [{ key: 't1', session: 'a', terminalId: 'x1' }, { key: 't3', session: 'a-p2' }]
  assert.deepEqual(terminalCards(listed, tabs, tab => tab.terminalId, elsewhere), [
    { id: 'x2', title: 'zsh', cwd: '/w', state: 'running', agent: false, tab: null },
    { id: 'x1', title: 'npm run dev', cwd: '/w/app', state: 'exited', agent: true, tab: 't1' },
    { id: null, title: '', cwd: '', state: 'starting', agent: false, tab: 't3' },
  ])
  // Without the earlier part's list the tab reads as starting, as before.
  assert.equal(terminalCards(listed, tabs, tab => tab.terminalId)[1].state, 'starting')
})

// A Host terminal service that lists terminals per part and records every watch.
function terminalHost(lists) {
  const watches = []
  return {
    watches,
    watchTerminals: (session, listener) => {
      const watch = { session, stopped: false }
      watches.push(watch)
      listener(lists[session] ?? [])
      return () => { watch.stopped = true }
    },
  }
}

test('the Terminal tab lists the current part\'s terminals, then open tabs of earlier parts with their own details', async (t) => {
  const { client, document, render } = mount(t)
  const host = terminalHost({
    'a-p2': [{ id: 'x2', title: 'zsh', cwd: '/w/proj', state: 'running', control: 'user' }],
    a: [{ id: 'x1', title: 'npm run dev', cwd: '/w/app', state: 'running', control: 'user' }, { id: 'x9', title: 'other', state: 'running', control: 'agent' }],
  })
  const tabs = [{ key: 't1', session: 'a', terminalId: 'x1' }]
  const props = () => ({ sessionId: 'a-p2', part: 'a-p2', tabs, actions: { ...host, terminalOf: tab => tab.terminalId, showDetails() {}, openTerminal() {}, endTerminal() {} } })
  await render(h(client.TerminalCards, props()))
  const cards = [...document.querySelectorAll('.bt-tcard')]
  assert.deepEqual(cards.map(card => card.querySelector('.bt-bcard-title').textContent), ['zsh', 'npm run dev'])
  assert.deepEqual(cards.map(card => card.hasAttribute('data-open')), [false, true])
  // An earlier part's terminal that no tab shows is not one of the cards.
  assert.equal(document.body.textContent.includes('other'), false)
  assert.deepEqual(host.watches.map(watch => watch.session), ['a-p2', 'a'])
  // The panel's fresh actions object on each render does not watch again.
  await render(h(client.TerminalCards, props()))
  assert.equal(host.watches.length, 2)
  // With the earlier part's tab closed, its watch ends.
  tabs.length = 0
  await render(h(client.TerminalCards, props()))
  assert.deepEqual(host.watches.filter(watch => !watch.stopped).map(watch => watch.session), ['a-p2'])
  assert.deepEqual([...document.querySelectorAll('.bt-bcard-title')].map(node => node.textContent), ['zsh'])
  assert.equal(client.terminalSessionKey(['a-p2', 'a', 'a-p2', undefined, '']), 'a-p2\na')
})
