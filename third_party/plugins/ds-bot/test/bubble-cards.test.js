// A card another plugin draws for a tool call is part of the bubble of the words it goes with.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

// React, React DOM and jsdom come from the harness that test/harness-resolve.mjs found.
const PLUGIN = dirname(dirname(fileURLToPath(import.meta.url)))
const HARNESS = process.env.DSH_HARNESS ?? join(PLUGIN, '..', 'deepseek-harness')
const { JSDOM } = createRequire(join(HARNESS, 'package.json'))('jsdom')
const requireWeb = createRequire(join(HARNESS, 'apps/web/package.json'))
const { act, createElement: h, useEffect, useLayoutEffect, useSyncExternalStore } = requireWeb('react')
const { createRoot } = requireWeb('react-dom/client')

const { outputFiles } = await build({
  stdin: {
    contents: [
      "export { AssistantCell, ToolCell } from './src/client/cells.js'",
      "export { CARD_SLOT, EMPTY_CARDS, cardActions, cardsOf, hostOf } from './src/client/bubble-cards.js'",
      "export { createSource, indexRoster, EMPTY_ROSTER } from './src/client/sources.js'",
    ].join('\n'),
    resolveDir: PLUGIN,
  },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})

const NOW = Date.now()
const BOT = { id: 'bot1', sessionId: 'bot1', name: '剧本管理', color: 'blue', shape: 'star', parts: [] }

// The plugin's card, as the Bot's conversation sees it.
function Card({ owner, draws, log }) {
  useLayoutEffect(() => {
    owner.hold(draws)
    return () => owner.hold(false)
  }, [owner.hold, draws])
  useEffect(() => { log.push(`mounted ${owner.callId}`) }, [])
  return draws ? h('div', { className: 'card' }, owner.callId) : null
}

function chat(t) {
  const dom = new JSDOM('<!doctype html><body><main></main></body>')
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  const globals = { window: dom.window, document: dom.window.document, Element: dom.window.Element, getComputedStyle: dom.window.getComputedStyle, IS_REACT_ACT_ENVIRONMENT: true }
  const descriptors = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value })
  const module = { exports: {} }
  runInNewContext(outputFiles[0].text, {
    ...globals, navigator: dom.window.navigator, module, exports: module.exports, Intl, Blob, TextEncoder, URL,
    require: name => (name === '@deepseek-ai/dsh-client-ui-primitives' ? { MarkdownText: ({ text }) => h('p', null, text), FishLogo: () => null, writeClipboard: async () => true } : requireWeb(name)),
    setTimeout, clearTimeout, requestAnimationFrame: fn => setTimeout(fn, 0), cancelAnimationFrame: clearTimeout,
  })
  const client = module.exports
  const roster0 = { ...client.EMPTY_ROSTER, ...client.indexRoster({ bots: [BOT], rooms: [], agents: [] }), bots: [BOT], rooms: [], ready: true, prefs: {} }
  const sources = { roster: client.createSource(roster0), ui: client.createSource({ reactions: {}, visits: {} }), cards: client.createSource(client.EMPTY_CARDS), empty: client.createSource({}) }
  const bind = source => selector => useSyncExternalStore(source.subscribe, () => selector(source.getSnapshot()))
  const toggled = []
  const actions = {
    ...client.cardActions(sources.cards), drawsCard: tool => tool === 'visualize',
    toggleReaction: (...args) => { toggled.push(args) }, reportError: (error) => { throw error }, noteLive() {}, noteCards() {}, openSession() {},
  }
  const hooks = { useRoster: bind(sources.roster), useUi: bind(sources.ui), useBubbleCards: bind(sources.cards), useWork: bind(sources.empty), useHeldCards: bind(sources.empty), useBrowserHolds: bind(sources.empty), useBrowserTabs: bind(sources.empty), useBrowserPages: bind(sources.empty), useComputer: bind(sources.empty), useTurnSteps: () => [], useTurnContext: () => [], useTurnData: () => undefined }
  const container = dom.window.document.querySelector('main')
  const root = createRoot(container)
  t.after(() => {
    act(() => root.unmount())
    dom.window.close()
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })
  const log = []
  return {
    client, container, sources, actions, log, toggled,
    draw: (...nodes) => act(() => root.render(nodes)),
    words: (turn, step, ...texts) => h(client.AssistantCell, { key: `a${turn}.${step}`, sessionId: 'bot1', ...hooks, actions, node: { key: `a${turn}.${step}`, data: { turn, step, seq: turn * 10 + step, time: NOW, status: 'settled', blocks: texts.map(text => ({ kind: 'text', text })), finalNode: { messageId: `m${turn}.${step}` } } } }),
    call: (turn, step, { tool = 'visualize', kind = 'tool-result', isError = false, draws = true, id = `c${turn}.${step}`, seq = turn * 10 + step } = {}) => h(client.ToolCell, {
      key: id, sessionId: 'bot1', ...hooks, actions,
      renderSlot: (name, owner, options) => (name === client.CARD_SLOT && options.entryKey === 'visualize' ? h(Card, { owner, draws, log }) : null),
      node: { key: id, location: { kind: 'step', turn: { turn }, step: { step } }, data: { root: { kind, name: tool, callId: id, isError, call: { name: tool, argsRaw: '{}' }, content: [], meta: {}, subCalls: [], seq } } },
    }),
    bubbles: () => [...container.querySelectorAll('.bt-bubble')],
    cards: () => [...container.querySelectorAll('.card')],
  }
}

test('the words of a step and the card it made are one bubble', (t) => {
  const page = chat(t)
  page.draw(page.words(1, 1, '做好了。', '看下面。'), page.call(1, 1))
  assert.equal(page.bubbles().length, 1, 'several text blocks and their card join one bubble')
  const [bubble] = page.bubbles()
  assert.match(bubble.textContent, /做好了。.*看下面。.*c1\.1/s)
  assert.equal(page.container.querySelectorAll('.bt-q-inline').length, 0, 'the call itself draws nothing')
  assert.equal(bubble.querySelector('.bt-card-box').hasAttribute('data-text-interaction-exclude'), true, 'a text selection does not quote the card')
  assert.deepEqual(page.log, ['mounted c1.1'])
})

test('a card without words of its own step joins the next words of its turn, and stays there', (t) => {
  const page = chat(t)
  page.draw(page.call(1, 1))
  assert.equal(page.bubbles().length, 1, 'a bubble of its own while there are no words')
  assert.equal(page.cards().length, 1)
  page.draw(page.call(1, 1), page.words(1, 2, '这是现在的进度。'))
  assert.equal(page.bubbles().length, 1)
  assert.match(page.bubbles()[0].textContent, /这是现在的进度。.*c1\.1/s)
  page.draw(page.call(1, 1), page.words(1, 2, '这是现在的进度。'), page.words(1, 3, '还有一句。'), page.words(2, 1, '下一轮。'))
  assert.equal(page.bubbles().length, 3)
  assert.equal(page.bubbles()[0].querySelectorAll('.card').length, 1)
  assert.deepEqual(page.log, ['mounted c1.1'], 'the card is built once')
})

test('several cards of a turn keep their order in the bubble', (t) => {
  const page = chat(t)
  page.draw(page.call(1, 2, { id: 'late', seq: 9 }), page.call(1, 1, { id: 'early', seq: 3 }), page.call(1, 2, { id: 'first', seq: 5 }), page.words(1, 2, '都在这。'))
  assert.deepEqual(page.cards().map(card => card.textContent), ['early', 'first', 'late'])
  assert.equal(page.bubbles().length, 1)
})

test('a card that draws nothing, failed, is still running, or is of another tool leaves the words as they are', (t) => {
  const page = chat(t)
  for (const call of [page.call(1, 1, { draws: false }), page.call(1, 1, { isError: true }), page.call(1, 1, { kind: 'tool-call' }), page.call(1, 1, { tool: 'bash' })]) {
    page.draw(page.words(1, 1, '第一段。', '第二段。'), call)
    assert.equal(page.bubbles().length, 2)
    assert.equal(page.cards().length, 0)
    assert.equal(page.container.querySelector('.bt-card-box'), null)
    page.draw()
  }
  assert.equal(JSON.stringify(page.sources.cards.getSnapshot()), '{"calls":{},"words":{"bot1":{}},"boxes":{}}')
})

test('a reaction on a bubble with a card counts for the last of its words', (t) => {
  const page = chat(t)
  page.sources.ui.set({ reactions: { 'bot1:1:a1.1': { 0: ['👍'], 1: ['👍', '❤️'] } }, visits: {} })
  page.draw(page.words(1, 1, '一。', '二。'), page.call(1, 1))
  assert.deepEqual([...page.container.querySelectorAll('.bt-react')].map(button => button.textContent), ['👍', '❤️'])
  act(() => page.container.querySelector('.bt-react').click())
  assert.deepEqual(page.toggled, [['bot1:1:a1.1', 1, '👍']])
})

test('which bubble a card joins', (t) => {
  const { client: { cardActions, cardsOf, createSource, EMPTY_CARDS, hostOf } } = chat(t)
  const words = { '1:1': { turn: 1, step: 1 }, '1:3': { turn: 1, step: 3 }, '1:4': { turn: 1, step: 4 }, '2:1': { turn: 2, step: 1 } }
  assert.equal(hostOf({ turn: 1, step: 1 }, words), '1:1')
  assert.equal(hostOf({ turn: 1, step: 2 }, words), '1:3')
  assert.equal(hostOf({ turn: 1, step: 5 }, words), undefined)
  assert.equal(hostOf({ turn: 3, step: 1 }, words), undefined)
  assert.equal(hostOf({ turn: 1, step: 1 }, undefined), undefined)
  const source = createSource(EMPTY_CARDS)
  const actions = cardActions(source)
  actions.noteWords('s', '1:3', { turn: 1, step: 3 })
  actions.noteCard('s', 'b', { turn: 1, step: 3, order: 2 })
  actions.noteCard('s', 'a', { turn: 1, step: 2, order: 9 })
  assert.deepEqual([...cardsOf(source.getSnapshot(), 's', '1:3')], ['a', 'b'])
  const before = source.getSnapshot()
  actions.noteCard('s', 'a', { turn: 1, step: 2, order: 9 })
  actions.noteCard('s', 'missing', null)
  assert.equal(source.getSnapshot(), before, 'the same note changes nothing')
  const box = {}
  actions.noteCardBox('s', 'a', box)
  const held = source.getSnapshot()
  actions.noteCardBox('s', 'a', box)
  assert.equal(source.getSnapshot(), held)
  actions.noteCardBox('s', 'a', {})
  assert.notEqual(source.getSnapshot(), held, 'another element is another box, however alike')
  actions.noteWords('s', '1:3', null)
  assert.deepEqual([...cardsOf(source.getSnapshot(), 's', '1:3')], [])
})

// Electron builds the window's drag region from the page's boxes in document order and ignores what is drawn on top,
// so a card filling the window has to clear the drag rows under it, or its top controls move the window.
test('a card in full screen takes clicks over the window drag rows, and keeps the window movable and its buttons free', () => {
  const source = readFileSync(join(PLUGIN, 'src/client/bubble-cards.js'), 'utf8')
  const css = /export const CARD_CSS = `([\s\S]*?)`/.exec(source)[1].replace(/\/\*[\s\S]*?\*\//g, ' ')
  const rule = (selector) => new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\{([^}]*)\\}`).exec(css)?.[1] ?? ''
  assert.match(rule('.bt-card-block.full'), /-webkit-app-region:no-drag/)
  assert.match(rule('.bt-card-block.full .bt-card-full'), /-webkit-app-region:no-drag/)
  assert.match(rule('body[data-bt-card-full] :is([data-window-drag],[data-window-drag] *,.bt-head,.bt-head *)'), /-webkit-app-region:initial!important/)
  assert.match(rule('html[data-platform=darwin]:not([data-fullscreen]) .bt-card-block.full::before'), /-webkit-app-region:drag/)
  assert.match(rule('html[data-windows-titlebar]:not([data-fullscreen]) .bt-card-block.full'), /top:var\(--dsh-windows-titlebar-height/)
})
