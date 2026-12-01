// Muse: a file of a Bot's working folder opens as a tab of the Bot's panel.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { drawerTabOf, fileOfTab, listTabOf, terminalOfTab } from '../src/client/side-model.js'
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
  stdin: {
    contents: [
      "export { FileStripTab, FileTabView, fileName, headingLevel, openFullPreview, workFileAddress } from './src/client/file-view.js'",
      "export { FilesTree } from './src/client/files-tree.js'",
    ].join('\n'),
    resolveDir: PLUGIN,
  },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})

// DSH's primitives as plain elements, so a test reads what they were given.
const primitives = {
  MarkdownText: ({ text }) => h('div', { 'data-markdown': true }, text),
  FileTypeIcon: ({ path, size }) => h('i', { 'data-file-icon': path, 'data-size': size }),
  PathLabel: ({ path }) => h('span', { 'data-path': path }, path),
  IconPanelLeftOutlineMedium: () => h('i', { 'data-icon': 'panel' }),
  IconPaperclipOutlineMedium: () => h('i', { 'data-icon': 'paperclip' }),
}

function mount(t) {
  const dom = new JSDOM('<!doctype html><body><main></main></body>')
  const globals = { window: dom.window, document: dom.window.document, Element: dom.window.Element, IS_REACT_ACT_ENVIRONMENT: true }
  const descriptors = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value })
  const module = { exports: {} }
  runInNewContext(outputFiles[0].text, {
    ...globals, navigator: dom.window.navigator, module, exports: module.exports, Intl, URL,
    require: name => (name === '@deepseek-ai/dsh-client-ui-primitives' ? primitives : requireWeb(name)),
    setTimeout, clearTimeout,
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
  const settle = () => act(async () => { await new Promise(done => setTimeout(done, 0)) })
  const click = async (node) => { await act(async () => { node.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })) }) }
  return { client: module.exports, document: dom.window.document, render, settle, click }
}

test('a file tab key names its open file, and the Bot tab goes back to the file tree', () => {
  assert.equal(drawerTabOf('file:bot-file:1'), 'file:bot-file:1')
  assert.equal(fileOfTab('file:bot-file:1'), 'bot-file:1')
  assert.equal(fileOfTab('files'), null)
  assert.equal(fileOfTab('terminal:t1'), null)
  assert.equal(terminalOfTab('file:bot-file:1'), null)
  assert.equal(listTabOf('file:bot-file:1'), 'files')
  assert.equal(listTabOf('files'), 'files')
})

// A Bot `a` whose chat has the parts `a` and `a-p2` (current), and a second Bot `b`.
const BOT_A = { id: 'a', sessionId: 'a-p2', parts: ['a'] }
const tabRoster = () => createSource({ byId: { a: BOT_A, 'a-p2': BOT_A, b: { id: 'b' } }, roomsById: {}, sideChats: {} })

test('opening a file adds its tab and shows it; the same file again shows that tab, and closing it goes back to the tree', () => {
  const ui = createSource({ details: null, view: 'details', tab: null })
  const actions = teamActions({ call: async () => {}, after: promise => promise, partFor: id => id, roster: tabRoster(), ui })
  actions.openFileTab('a-p2', { path: '剧本库/剧壳/1539/烟火里见真心.docx', root: '/work' })
  const first = ui.getSnapshot()
  assert.equal(first.details, 'a-p2')
  assert.equal(first.view, 'details')
  assert.deepEqual(first.fileTabs, { a: [{ key: 'bot-file:1', path: '剧本库/剧壳/1539/烟火里见真心.docx', root: '/work' }] })
  assert.equal(first.tab, 'file:bot-file:1')
  actions.openFileTab('a-p2', { path: '剧本库/剧壳/1539/简介.docx', root: '/work' })
  // The panel may follow any part of the Bot, or the Bot's id: the same file is the same tab.
  actions.openFileTab('a', { path: '剧本库/剧壳/1539/烟火里见真心.docx', root: '/work' })
  assert.deepEqual(ui.getSnapshot().fileTabs.a.map(entry => entry.key), ['bot-file:1', 'bot-file:2'])
  assert.equal(ui.getSnapshot().details, 'a')
  assert.equal(ui.getSnapshot().tab, 'file:bot-file:1')
  // The same path in another working folder is another file.
  actions.openFileTab('a', { path: '剧本库/剧壳/1539/烟火里见真心.docx', root: '/elsewhere' })
  assert.deepEqual(ui.getSnapshot().fileTabs.a.map(entry => entry.key), ['bot-file:1', 'bot-file:2', 'bot-file:3'])
  actions.closeFileTab('a-p2', 'bot-file:2')
  actions.closeFileTab('a', 'bot-file:3')
  assert.equal(ui.getSnapshot().tab, 'files')
  actions.closeFileTab('a', 'bot-file:1')
  assert.deepEqual(ui.getSnapshot().fileTabs.a, [])
  const before = ui.getSnapshot()
  actions.closeFileTab('a', 'bot-file:9')
  assert.equal(ui.getSnapshot(), before)
  // Another Bot has tabs of its own.
  actions.openFileTab('b', { path: 'notes.txt', root: '/work' })
  assert.deepEqual(Object.keys(ui.getSnapshot().fileTabs).sort(), ['a', 'b'])
})

test('the panel following another part of the same Bot keeps its tab; another conversation starts on Details', () => {
  const ui = createSource({ details: 'a', view: 'details', tab: 'file:bot-file:1', side: null })
  const actions = teamActions({ call: async () => {}, after: promise => promise, partFor: id => id, roster: tabRoster(), ui })
  actions.followPanel('a-p2')
  assert.equal(ui.getSnapshot().details, 'a-p2')
  assert.equal(ui.getSnapshot().tab, 'file:bot-file:1')
  actions.followPanel('b')
  assert.equal(ui.getSnapshot().details, 'b')
  assert.equal(ui.getSnapshot().tab, null)
})

test('a file reads through files-read with the folder it was opened in', async () => {
  const calls = []
  const actions = teamActions({ call: async (...args) => { calls.push(args); return { kind: 'text' } }, after: promise => promise, partFor: id => id, roster: createSource({}), ui: createSource({}) })
  await actions.workFile('a-p2', 'notes.txt', '/work')
  assert.deepEqual(calls, [['files-read', { sessionId: 'a-p2', path: 'notes.txt', expectedRoot: '/work' }]])
})

test('the full preview opens DSH\'s address of the file, with each segment encoded', (t) => {
  const { client } = mount(t)
  assert.equal(client.workFileAddress('s-1', '剧本库/a b#1.md'), `dsh-resource://file/session/s-1/${encodeURIComponent('剧本库')}/a%20b%231.md`)
  assert.equal(client.workFileAddress('C:x', 'a:b.txt'), 'dsh-resource://file/session/C:x/a:b.txt')
  assert.equal(client.fileName('剧本库/剧壳/简介.docx'), '简介.docx')
  assert.deepEqual(['Title', 'Heading1', 'heading 2', '标题 3', '2', 'Normal', undefined].map(client.headingLevel), [1, 1, 2, 3, 2, 0, 0])
})

test('a file row of the tree opens the file in a tab of the panel, with the folder it is in', async (t) => {
  const { client, document, render, settle, click } = mount(t)
  const opened = []
  const listings = {
    '': { name: 'workspace', root: '/work', entries: [{ name: '剧本库', dir: true }] },
    剧本库: { root: '/work', entries: [{ name: '简介.docx', dir: false }] },
  }
  const actions = { workFiles: async (_session, path) => ({ path, truncated: false, ...listings[path] }), openFileTab: (...args) => opened.push(args) }
  await render(h(client.FilesTree, { sessionId: 'a-part', owner: 'bot-tree-1', panel: 'a', actions }))
  await settle()
  await click([...document.querySelectorAll('.bt-ft-row')].find(node => node.textContent === '剧本库'))
  await settle()
  const row = [...document.querySelectorAll('.bt-ft-row')].find(node => node.textContent === '简介.docx')
  assert.equal(row.getAttribute('title'), '简介.docx')
  await click(row)
  assert.deepEqual(JSON.parse(JSON.stringify(opened)), [['a', { path: '剧本库/简介.docx', root: '/work' }]])
})

test('the tree keeps the folders a Bot had open when it is shown again, in a new part too', async (t) => {
  const { client, document, render, settle, click } = mount(t)
  const listings = {
    '': { name: 'workspace', entries: [{ name: '剧本库', dir: true }] },
    剧本库: { entries: [{ name: '剧壳', dir: true }] },
  }
  const asked = []
  const actions = { workFiles: async (session, path) => { asked.push(session); return { path, truncated: false, ...listings[path] } }, openFileTab() {} }
  await render(h(client.FilesTree, { sessionId: 'a-part', owner: 'bot-tree-2', panel: 'a', actions }))
  await settle()
  await click([...document.querySelectorAll('.bt-ft-row')].find(node => node.textContent === '剧本库'))
  await settle()
  assert.equal(document.querySelectorAll('.bt-ft-row').length, 3)
  // The drawer draws the tree afresh when the reader returns to it, here after the Bot's chat
  // went on in a new part.
  await render(h('div', null))
  await render(h(client.FilesTree, { sessionId: 'a-part2', owner: 'bot-tree-2', panel: 'a', actions }))
  await settle()
  const folder = [...document.querySelectorAll('.bt-ft-row')].find(node => node.textContent === '剧本库')
  assert.equal(folder.getAttribute('aria-expanded'), 'true')
  assert.ok([...document.querySelectorAll('.bt-ft-row')].some(node => node.textContent === '剧壳'))
  assert.ok(asked.slice(2).every(session => session === 'a-part2'))
})

test('the strip tab names the file, shows it on a click and closes on × or a middle click', async (t) => {
  const { client, document, render, click } = mount(t)
  const calls = []
  const entry = { key: 'bot-file:1', path: '剧本库/简介.docx', root: '/work' }
  await render(h(client.FileStripTab, { entry, shown: true, onShow: () => calls.push('show'), onClose: () => calls.push('close') }))
  const tab = document.querySelector('[data-file="bot-file:1"]')
  assert.equal(tab.getAttribute('aria-selected'), 'true')
  assert.equal(tab.getAttribute('title'), '剧本库/简介.docx')
  assert.equal(tab.querySelector('.bt-ptab-title').textContent, '简介.docx')
  assert.equal(tab.querySelector('[data-file-icon]').getAttribute('data-file-icon'), '简介.docx')
  await click(tab)
  await click(tab.querySelector('.bt-ptab-x'))
  await act(async () => { tab.dispatchEvent(new document.defaultView.MouseEvent('auxclick', { bubbles: true, button: 1 })) })
  assert.deepEqual(calls, ['show', 'close', 'close'])
})

// One file tab's view on a mounted page (a fresh one unless `mounted` is given), read through
// the Bot `a`'s current part `a-part`; `calls` records what it asked of the actions, as plain values.
const view = async (t, file, more = {}, mounted = mount(t)) => {
  const log = []
  const actions = {
    workFile: async (...args) => { log.push(['read', ...args]); return file },
    quote: (...args) => log.push(['quote', ...args]),
    openSession: (...args) => log.push(['open', ...args]),
    canFullPreview: () => true,
    openFullPreview: (...args) => log.push(['preview', ...args]),
    ...more,
  }
  const entry = { key: `bot-file:${file.name}`, path: `剧本库/${file.name}`, root: '/work' }
  await mounted.render(h(mounted.client.FileTabView, { key: entry.key, entry, session: 'a-part', owner: 'a', actions }))
  await mounted.settle()
  return { ...mounted, calls: () => JSON.parse(JSON.stringify(log)), entry, actions }
}

test('a Markdown file shows as the chat draws Markdown, under its path, with the paperclip putting it into the message box', async (t) => {
  const { document, calls, click } = await view(t, { kind: 'markdown', name: 'cast.md', path: '剧本库/cast.md', size: 9, text: '# 人物', truncated: false })
  assert.equal(document.querySelector('[data-markdown]').textContent, '# 人物')
  assert.equal(document.querySelector('[data-path]').getAttribute('data-path'), '剧本库/cast.md')
  await click(document.querySelector('[aria-label="Put this file into the message box"]'))
  await click(document.querySelector('[aria-label="Full preview"]'))
  assert.deepEqual(calls(), [['read', 'a-part', '剧本库/cast.md', '/work'], ['open', 'a'], ['quote', 'a-part', '剧本库/cast.md', { plain: true }], ['preview', 'a-part', '剧本库/cast.md']])
})

test('text keeps its lines, and a cut text says only its beginning shows, with the full preview beside it', async (t) => {
  const { document, calls, click } = await view(t, { kind: 'text', name: 'notes.txt', path: '剧本库/notes.txt', size: 9, text: '第一场\n第二场', truncated: true })
  assert.equal(document.querySelector('pre.bt-fv-text').textContent, '第一场\n第二场')
  const cut = document.querySelector('.bt-fv-cut')
  assert.match(cut.textContent, /Only the beginning of this file is shown here\./)
  await click(cut.querySelector('button'))
  assert.deepEqual(calls().at(-1), ['preview', 'a-part', '剧本库/notes.txt'])
})

test('a Word file shows its headings, paragraphs and tables', async (t) => {
  const blocks = [
    { type: 'paragraph', style: 'Title', text: '烟火里见真心' },
    { type: 'paragraph', text: '1-1 日 内 林家客厅' },
    { type: 'paragraph', text: '' },
    { type: 'table', rows: [[{ text: '角色', span: 2 }], [{ text: '林晚' }, { text: '', merged: true }]] },
  ]
  const { document } = await view(t, { kind: 'docx', name: '烟火里见真心.docx', path: '剧本库/烟火里见真心.docx', size: 9, blocks, truncated: false })
  const doc = document.querySelector('.bt-fv-doc')
  assert.equal(doc.querySelector('h2').textContent, '烟火里见真心')
  assert.deepEqual([...doc.querySelectorAll('p')].map(node => node.textContent), ['1-1 日 内 林家客厅', ''])
  const cells = [...doc.querySelectorAll('td')]
  assert.deepEqual(cells.map(cell => [cell.textContent, cell.colSpan]), [['角色', 2], ['林晚', 1], ['', 1]])
})

test('an image shows its bytes', async (t) => {
  const { document } = await view(t, { kind: 'image', name: 'still.png', path: '剧本库/still.png', size: 4, mime: 'image/png', base64: 'iVBORw==' })
  const image = document.querySelector('.bt-fv-image img')
  assert.equal(image.getAttribute('src'), 'data:image/png;base64,iVBORw==')
  assert.equal(image.getAttribute('alt'), 'still.png')
})

test('a document the panel does not draw offers the full preview; a binary file offers none', async (t) => {
  const page = mount(t)
  // `spreadsheet` stands for a kind a later host may add.
  for (const [kind, line] of [['preview', 'This kind of file opens in the full preview.'], ['too-large', 'This file is too large to show here.'], ['office-unavailable', 'This Word file could not be read here.'], ['spreadsheet', 'This kind of file opens in the full preview.']]) {
    const { document, calls, click } = await view(t, { kind, name: `${kind}.pptx`, path: `剧本库/${kind}.pptx`, size: 9 }, {}, page)
    assert.equal(document.querySelector('.bt-fv-why').textContent, line, kind)
    await click([...document.querySelectorAll('.bt-fv-center button')].find(node => node.textContent === 'Full preview'))
    assert.deepEqual(calls().at(-1), ['preview', 'a-part', `剧本库/${kind}.pptx`], kind)
  }
  const { document } = await view(t, { kind: 'binary', name: 'blob.dat', path: '剧本库/blob.dat', size: 4 }, {}, page)
  assert.equal(document.querySelector('.bt-fv-why').textContent, 'This file cannot be shown here.')
  assert.equal(document.querySelector('.bt-fv-center button'), null)
  assert.equal(document.querySelector('[aria-label="Full preview"]'), null)
})

test('without DSH\'s right column the tab offers no full preview', async (t) => {
  const { document } = await view(t, { kind: 'preview', name: 'deck.pdf', path: '剧本库/deck.pdf', size: 9 }, { canFullPreview: () => false })
  assert.equal(document.querySelector('[aria-label="Full preview"]'), null)
  assert.equal(document.querySelector('.bt-fv-center button'), null)
})

test('a read that fails says why and tries again on request', async (t) => {
  let fail = true
  const mounted = mount(t)
  const file = { kind: 'text', name: 'notes.txt', path: '剧本库/notes.txt', size: 2, text: 'ok', truncated: false }
  const actions = { workFile: async () => { if (fail) throw new Error('That file is not there anymore'); return file }, quote() {}, canFullPreview: () => true, openFullPreview() {} }
  await mounted.render(h(mounted.client.FileTabView, { entry: { key: 'bot-file:1', path: '剧本库/notes.txt', root: '/work' }, session: 'a-part', owner: 'a', actions }))
  await mounted.settle()
  const alert = mounted.document.querySelector('[role="alert"]')
  assert.equal(alert.textContent, 'That file is not there anymore')
  fail = false
  await mounted.click(mounted.document.querySelector('.bt-fv-center button'))
  await mounted.settle()
  assert.equal(mounted.document.querySelector('pre.bt-fv-text').textContent, 'ok')
})

// The drawer, bundled with a React stand-in whose elements stay vnodes (as in right-panel.test.js).
const drawerBundle = await build({
  entryPoints: [fileURLToPath(new URL('../src/client/details-drawer.js', import.meta.url))],
  bundle: true, format: 'cjs', platform: 'node', write: false,
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})
const drawerModule = { exports: {} }
const element = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) })
runInNewContext(drawerBundle.outputFiles[0].text, {
  module: drawerModule, exports: drawerModule.exports, URL, URLSearchParams, setTimeout, clearTimeout,
  require: (name) => {
    if (name === 'react') {
      return {
        createElement: element, Fragment: 'fragment', createContext: value => ({ value, Provider: ({ children }) => children }), useContext: context => context.value,
        useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}], useEffect() {}, useLayoutEffect() {},
        useRef: current => ({ current }), useMemo: make => make(), useCallback: fn => fn, useId: () => 'id',
        useSyncExternalStore: (subscribe, get) => get(),
      }
    }
    if (name === 'react-dom') return { createPortal: node => node }
    return {}
  },
})
const find = (node, pick, out = []) => {
  if (Array.isArray(node)) { for (const child of node) find(child, pick, out); return out }
  if (node === null || typeof node !== 'object') return out
  if (pick(node)) out.push(node)
  for (const child of node.children ?? []) find(child, pick, out)
  return out
}

test('an open file takes the whole drawer: no top row, name or tab row, and the file view in a filled body', () => {
  // The Bot's chat went on in the part `a-p2`; the panel follows its first part `a`.
  const bot = { id: 'a', name: 'Chief', sessionId: 'a-p2' }
  const hook = value => select => select(value)
  const files = [{ key: 'bot-file:1', path: '剧本库/简介.docx', root: '/work' }]
  const tree = drawerModule.exports.DetailsDrawer({
    sessionId: 'a', startTab: 'file:bot-file:1', files,
    roster: { byId: { a: bot }, roomsById: {}, bots: [], exchangeTurns: {}, questions: {}, memory: false }, actions: {},
    useSessions: hook({ byId: {} }), useSessionStatus: hook(new Map()), useActivity: hook({}), useWork: hook({ bots: {}, approvals: [] }),
    useBrowserTabs: hook({}), useBrowserPages: hook({}),
  })
  assert.equal(find(tree, node => node.props?.className === 'bt-drawer-top').length, 0)
  assert.equal(find(tree, node => node.props?.className === 'bt-drawer-id')[0].props.hidden, true)
  assert.equal(find(tree, node => node.props?.role === 'tablist').length, 0)
  const [body] = find(tree, node => node.props?.className === 'bt-drawer-body')
  assert.equal(body.props['data-fill'], true)
  const [shown] = find(body, node => typeof node.type === 'function' && node.type.name === 'FileTabView')
  assert.equal(shown.props.entry, files[0])
  // The file reads, previews and quotes through the Bot's current part.
  assert.equal(shown.props.session, 'a-p2')
  assert.equal(shown.props.owner, 'a')
  // The tree, opened from the Files tool, opens files in this panel's tabs.
  const list = drawerModule.exports.DetailsDrawer({
    sessionId: 'a', startTab: 'files', files,
    roster: { byId: { a: bot }, roomsById: {}, bots: [], exchangeTurns: {}, questions: {}, memory: false }, actions: {},
    useSessions: hook({ byId: {} }), useSessionStatus: hook(new Map()), useActivity: hook({}), useWork: hook({ bots: {}, approvals: [] }),
    useBrowserTabs: hook({}), useBrowserPages: hook({}),
  })
  const [tree2] = find(list, node => typeof node.type === 'function' && node.type.name === 'FilesTree')
  assert.equal(tree2.props.panel, 'a')
  assert.equal(tree2.props.sessionId, 'a-p2')
  assert.equal(tree2.props.owner, 'a')
  assert.equal(find(list, node => typeof node.type === 'function' && node.type.name === 'FileTabView').length, 0)
})

test('a tab reads again through the Bot\'s new part when its chat moves on', async (t) => {
  const mounted = mount(t)
  const reads = []
  const actions = { workFile: async (...args) => { reads.push(args); return { kind: 'text', name: 'notes.txt', path: 'notes.txt', size: 2, text: 'ok', truncated: false } }, quote() {}, canFullPreview: () => false }
  const entry = { key: 'bot-file:1', path: 'notes.txt', root: '/work' }
  await mounted.render(h(mounted.client.FileTabView, { key: entry.key, entry, session: 'a', owner: 'a', actions }))
  await mounted.settle()
  await mounted.render(h(mounted.client.FileTabView, { key: entry.key, entry, session: 'a-p2', owner: 'a', actions }))
  await mounted.settle()
  assert.deepEqual(JSON.parse(JSON.stringify(reads)), [['a', 'notes.txt', '/work'], ['a-p2', 'notes.txt', '/work']])
  assert.equal(mounted.document.querySelector('[role="alert"]'), null)
})

test('a tab of a folder the Bot no longer works in says so, with nothing to preview or quote', async (t) => {
  const { document } = await view(t, { kind: 'moved', name: 'cast.md', path: '剧本库/cast.md' })
  assert.equal(document.querySelector('.bt-fv-why').textContent, 'The working folder has changed since this file was opened. Open it again from the file tree.')
  assert.equal(document.querySelector('.bt-fv-center button'), null)
  assert.equal(document.querySelector('[aria-label="Full preview"]'), null)
  assert.equal(document.querySelector('[aria-label="Put this file into the message box"]'), null)
})

test('a full preview that cannot open says why in the tab', async (t) => {
  const { document, click } = await view(t, { kind: 'preview', name: 'deck.pdf', path: '剧本库/deck.pdf', size: 9 }, { openFullPreview: () => { throw new Error('This window cannot open the full preview.') } })
  await click(document.querySelector('.bt-fv-center button'))
  assert.equal(document.querySelector('[role="alert"] span').textContent, 'This window cannot open the full preview.')
})

// DSH's right Sidebar and the main view for `openFullPreview`, with a hand-run timer.
function previewBench({ onScreen, mounts = 0 }) {
  const log = []
  let screen = onScreen
  let refusals = mounts
  let tick
  const sidebar = { openResource: (address) => { if (refusals > 0) { refusals -= 1; throw new Error('not mounted') } log.push(['open', address]) } }
  const deps = {
    sidebar, mainView: () => screen,
    openSession: (id) => { log.push(['session', id]); screen = id },
    closePanel: () => log.push(['close']), notice: text => log.push(['notice', text]),
    every: (run) => { tick = run; return 'timer' }, stop: (timer) => { log.push(['stop', timer]); tick = undefined },
  }
  return { log, deps, step: () => tick?.(), ticking: () => tick !== undefined, away: () => { screen = 'other' } }
}

test('the full preview opens the file\'s Session when another is on screen, and waits for its column', (t) => {
  const { client } = mount(t)
  const address = client.workFileAddress('a-p2', '素材/拍摄计划.pdf')
  const shown = previewBench({ onScreen: 'a-p2' })
  client.openFullPreview({ session: 'a-p2', path: '素材/拍摄计划.pdf', ...shown.deps })
  assert.deepEqual(shown.log, [['close'], ['open', address]])
  assert.equal(shown.ticking(), false)
  const elsewhere = previewBench({ onScreen: 'b', mounts: 2 })
  client.openFullPreview({ session: 'a-p2', path: '素材/拍摄计划.pdf', ...elsewhere.deps })
  assert.deepEqual(elsewhere.log, [['close'], ['session', 'a-p2']])
  // The column refuses twice while it mounts; the second retry opens the preview and stops.
  elsewhere.step()
  assert.deepEqual(elsewhere.log.at(-1), ['session', 'a-p2'])
  elsewhere.step()
  assert.deepEqual(elsewhere.log.slice(-2), [['open', address], ['stop', 'timer']])
  assert.equal(elsewhere.ticking(), false)
})

test('the full preview gives up with a notice when the column never takes it', (t) => {
  const { client } = mount(t)
  const bench = previewBench({ onScreen: 'a-p2', mounts: Infinity })
  client.openFullPreview({ session: 'a-p2', path: 'deck.pdf', ...bench.deps })
  for (let step = 0; step < 60 && bench.ticking(); step += 1) bench.step()
  assert.deepEqual(bench.log.slice(-2), [['stop', 'timer'], ['notice', 'This window cannot open the full preview.']])
  assert.throws(() => client.openFullPreview({ session: 'a-p2', path: 'deck.pdf', ...bench.deps, sidebar: undefined }), /cannot open the full preview/)
})
