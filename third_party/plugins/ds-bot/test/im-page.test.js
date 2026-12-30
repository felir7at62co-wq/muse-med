import assert from 'node:assert/strict'
import { test } from 'node:test'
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
const { act, createElement } = requireWeb('react')
const { createRoot } = requireWeb('react-dom/client')

const { outputFiles } = await build({
  stdin: { contents: "export { ImPage } from './src/client/im-page.js'", resolveDir: PLUGIN },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})

const bots = [{ id: 'bot-main', name: 'Muse' }, { id: 'bot-writer', name: 'Writer' }]
const rooms = [{ id: 'room-story', name: 'Story room' }]
const connection = (chats, botId = 'bot-main') => ({
  id: 'im_test', platform: 'feishu', enabled: true, botId, chatBots: false, requests: [], paired: [],
  chats,
})

// Settings → IM in jsdom, opened on its one IM bot. `imChat` records what the chats list sends.
function openConnection(t, conn) {
  const dom = new JSDOM('<!doctype html><body><main></main></body>')
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  const globals = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true }
  const descriptors = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value })
  const module = { exports: {} }
  runInNewContext(outputFiles[0].text, {
    ...globals, navigator: dom.window.navigator, module, exports: module.exports, require: requireWeb,
    setTimeout, clearTimeout, requestAnimationFrame: fn => setTimeout(fn, 0), cancelAnimationFrame: clearTimeout,
  })
  const sent = []
  // The page runs in its own realm: a clone gives its bodies this realm's prototypes.
  const actions = { imChat: (id, body) => { sent.push([id, structuredClone(body)]); return Promise.resolve(true) }, imUpdate: (id, body) => { sent.push([id, structuredClone(body)]); return Promise.resolve(true) } }
  const roster = { bots, rooms, im: { connections: [conn], platforms: ['feishu'] }, imStatus: { [conn.id]: { state: 'ready' } } }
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
  act(() => root.render(createElement(module.exports.ImPage, { roster, actions })))
  act(() => container.querySelector('.bt-im-bot').click())
  const rows = () => Object.fromEntries([...container.querySelectorAll('.bt-im-chat')].map(row => [row.querySelector('.bt-im-name').textContent, row]))
  const textIn = (node, selector) => node.querySelector(selector)?.textContent ?? null
  const shown = trigger => ({ name: textIn(trigger, '.bt-model-name'), mark: textIn(trigger, '.bt-model-provider') })
  const openMenu = (row) => {
    act(() => row.querySelector('.bt-im-target').click())
    return [...dom.window.document.querySelectorAll('.bt-im-menu:not([data-leaving]) [role=menuitemradio]')].map(item => ({
      item, name: textIn(item, '.bt-menu-label'), mark: textIn(item, '.bt-model-provider'), checked: item.getAttribute('aria-checked') === 'true',
    }))
  }
  return { rows, shown, openMenu, sent, container }
}

const chats = {
  'chat-group': { kind: 'group', title: 'Ops group', target: { botId: 'bot-writer' } },
  'chat-owner': { kind: 'direct', title: 'Owner' },
  'chat-guest': { kind: 'direct', title: 'Guest', target: { botId: 'bot-writer' } },
}

test('every chat row, group or private, has the same Bot picker', async t => {
  const page = openConnection(t, connection(chats))
  const rows = page.rows()
  assert.deepEqual(Object.keys(rows), ['Ops group', 'Owner', 'Guest'])
  for (const row of Object.values(rows)) assert.equal(row.querySelector('.bt-im-target')?.getAttribute('aria-label'), 'Bound to')
  assert.deepEqual(page.shown(rows['Ops group'].querySelector('.bt-im-target')), { name: 'Writer', mark: null })
  assert.deepEqual(page.shown(rows.Guest.querySelector('.bt-im-target')), { name: 'Writer', mark: null })
  // A group can also have no target; a private chat always has one.
  assert.deepEqual(page.openMenu(rows['Ops group']).map(({ name, mark }) => [name, mark]), [
    ['Muse', 'Default Bot'], ['Muse', null], ['Writer', null], ['Story room', null], ['Not bound', null],
  ])
})

test('a private chat without a target of its own shows the connection\'s Bot as the default', async t => {
  const page = openConnection(t, connection(chats))
  const owner = page.rows().Owner
  assert.deepEqual(page.shown(owner.querySelector('.bt-im-target')), { name: 'Muse', mark: 'Default Bot' })
  const menu = page.openMenu(owner)
  assert.deepEqual(menu.map(({ name, mark, checked }) => [name, mark, checked]), [
    ['Muse', 'Default Bot', true], ['Muse', null, false], ['Writer', null, false], ['Story room', null, false],
  ])
})

test('a private chat bound to a group chat shows that group chat', async t => {
  const page = openConnection(t, connection({ 'chat-owner': { kind: 'direct', title: 'Owner', target: { roomId: 'room-story' } } }))
  const owner = page.rows().Owner
  assert.deepEqual(page.shown(owner.querySelector('.bt-im-target')), { name: 'Story room', mark: null })
  assert.deepEqual(page.openMenu(owner).filter(entry => entry.checked).map(entry => entry.name), ['Story room'])
})

test('a private chat whose connection has no Bot is not bound', async t => {
  const page = openConnection(t, connection({ 'chat-owner': { kind: 'direct', title: 'Owner' } }, 'bot-gone'))
  const owner = page.rows().Owner
  assert.deepEqual(page.shown(owner.querySelector('.bt-im-target')), { name: 'Not bound', mark: null })
  assert.deepEqual(page.openMenu(owner)[0].name, 'Not bound')
})

test('picking a Bot binds a private chat, and picking the default Bot clears its binding', async t => {
  const page = openConnection(t, connection(chats))
  const writer = page.openMenu(page.rows().Owner).find(entry => entry.name === 'Writer' && !entry.checked)
  await act(async () => writer.item.click())
  const follow = page.openMenu(page.rows().Guest)[0]
  assert.deepEqual([follow.name, follow.mark, follow.checked], ['Muse', 'Default Bot', false])
  await act(async () => follow.item.click())
  assert.deepEqual(page.sent, [
    ['im_test', { chatKey: 'chat-owner', target: { botId: 'bot-writer' } }],
    ['im_test', { chatKey: 'chat-guest', follow: true }],
  ])
})

test('a group follows the default Bot only when it is set to, and can be set to no target', async t => {
  const page = openConnection(t, connection({
    'chat-new': { kind: 'group', title: 'New group', manual: true, follow: true },
    'chat-off': { kind: 'group', title: 'Quiet group', manual: true },
  }))
  const rows = page.rows()
  assert.deepEqual(page.shown(rows['New group'].querySelector('.bt-im-target')), { name: 'Muse', mark: 'Default Bot' })
  assert.deepEqual(page.shown(rows['Quiet group'].querySelector('.bt-im-target')), { name: 'Not bound', mark: null })
  const quiet = page.openMenu(rows['Quiet group'])
  assert.deepEqual(quiet.filter(entry => entry.checked).map(entry => entry.name), ['Not bound'])
  const follow = quiet[0]
  await act(async () => follow.item.click())
  const none = page.openMenu(page.rows()['New group']).at(-1)
  assert.equal(none.name, 'Not bound')
  await act(async () => none.item.click())
  assert.deepEqual(page.sent, [
    ['im_test', { chatKey: 'chat-off', follow: true }],
    ['im_test', { chatKey: 'chat-new', target: null }],
  ])
})

test('the page has one default Bot and one choice for new chats, and no settings of other Bots', async t => {
  const page = openConnection(t, connection(chats))
  assert.deepEqual([...page.container.querySelectorAll('.bt-set-card select')], [])
  assert.deepEqual([...page.container.querySelectorAll('.bt-im-target')].map(node => node.getAttribute('aria-label')), ['Default Bot', 'Bound to', 'Bound to', 'Bound to'])
  const choices = [...page.container.querySelectorAll('button[aria-pressed]')].filter(node => ['A Bot each', 'To the default Bot'].includes(node.textContent))
  assert.deepEqual(choices.map(node => [node.textContent, node.getAttribute('aria-pressed')]), [['A Bot each', 'false'], ['To the default Bot', 'true']])
  await act(async () => choices[0].click())
  assert.deepEqual(page.sent, [['im_test', { chatBots: true }]])
})

// The Unused Bots buttons: their text and whether each is pressed.
const IDLE_LABELS = ['Off', '7 days', '30 days', '90 days']
const idleButtons = page => [...page.container.querySelectorAll('button[aria-pressed]')].filter(node => /^(Off|\d+ days)$/.test(node.textContent))
const idlePressed = page => idleButtons(page).map(node => [node.textContent, node.getAttribute('aria-pressed')])

test('Unused Bots waits 30 days unless the connection says otherwise, and sets the days', async t => {
  const page = openConnection(t, connection(chats))
  assert.deepEqual(idlePressed(page), IDLE_LABELS.map(label => [label, String(label === '30 days')]))
  await act(async () => idleButtons(page).find(node => node.textContent === '7 days').click())
  await act(async () => idleButtons(page).find(node => node.textContent === 'Off').click())
  assert.deepEqual(page.sent, [['im_test', { idleBotDays: 7 }], ['im_test', { idleBotDays: 0 }]])
})

test('Unused Bots shows Off when the connection never deletes', async t => {
  const page = openConnection(t, { ...connection(chats), idleBotDays: 0 })
  assert.deepEqual(idlePressed(page), IDLE_LABELS.map(label => [label, String(label === 'Off')]))
})

test('a number of days set by the Muse tool gets its own button between the others', async t => {
  const page = openConnection(t, { ...connection(chats), idleBotDays: 14 })
  assert.deepEqual(idlePressed(page), [['Off', 'false'], ['7 days', 'false'], ['14 days', 'true'], ['30 days', 'false'], ['90 days', 'false']])
})

function renderList(t, props) {
  const dom = new JSDOM('<!doctype html><body><main></main></body>')
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  const globals = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true }
  const descriptors = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value })
  const module = { exports: {} }
  runInNewContext(outputFiles[0].text, {
    ...globals, navigator: dom.window.navigator, module, exports: module.exports, require: requireWeb,
    setTimeout, clearTimeout, requestAnimationFrame: fn => setTimeout(fn, 0), cancelAnimationFrame: clearTimeout,
  })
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
  const render = () => act(() => root.render(createElement(module.exports.ImPage, props)))
  render()
  return { container, dom, render }
}

test('an unsaved removal stays on the IM bot with its error and a usable remove button', async t => {
  const conn = connection(chats)
  const roster = { bots, rooms, im: { connections: [conn] } }
  const calls = []
  const actions = { imRemove: async id => {
    calls.push(id)
    throw new Error('Could not save. Try again.')
  } }
  const { container } = renderList(t, { roster, actions })
  act(() => container.querySelector('.bt-im-bot').click())
  const remove = () => container.querySelector('.bt-im-remove')
  act(() => remove().click())
  assert.deepEqual(calls, [])
  await act(async () => remove().click())
  assert.deepEqual(calls, [conn.id])
  assert.equal(container.querySelector('[role=alert]').textContent, 'Could not save. Try again.')
  assert.equal(remove().disabled, false)
})

test('pending cleanup offers one retry by connection id and stays visible until confirmed', async t => {
  const id = 'im_12345678'
  const calls = []
  const first = Promise.withResolvers()
  const roster = { bots, rooms, im: { connections: [], pendingRemovals: [{ id, platform: 'telegram' }] } }
  const actions = { imRemove: (...args) => {
    calls.push(args)
    if (calls.length === 1) return first.promise
    roster.im.pendingRemovals = []
    return Promise.resolve(true)
  } }
  const { container, render } = renderList(t, { roster, actions })
  const retry = () => container.querySelector('button[aria-describedby]')
  assert.match(container.querySelector('[role=status]').textContent, /Telegram.*Local cleanup is pending/)
  assert.equal(retry().textContent, 'Try again')
  act(() => retry().click())
  assert.ok(retry().disabled)
  await act(async () => first.reject(new Error('IM bot removed. Retry local cleanup in Settings → IM.')))
  assert.match(container.querySelector('[role=alert]').textContent, /Retry local cleanup/)
  assert.equal(retry().disabled, false)
  await act(async () => retry().click())
  render()
  assert.deepEqual(calls, [[id], [id]])
  assert.equal(retry(), null)
  assert.equal(container.querySelector('[role=alert]'), null)
})

test('dsh-im accounts that no connection takes are listed with a Bot picker that links them', async t => {
  const links = []
  let opened = 0
  const actions = { imLink: (body) => { links.push(structuredClone(body)); return Promise.resolve(true) } }
  const roster = {
    bots, rooms, im: { connections: [], platforms: ['feishu'] }, imStatus: {},
    imAvailable: [{ botId: 'wx_one', channel: 'weixin', name: 'Studio WeChat', connected: true }, { botId: 'wecomapp_one', channel: 'wecom-app', name: 'HR app', connected: false }],
  }
  const { container, dom } = renderList(t, { roster, actions, openImPlugin: () => { opened += 1 } })
  const rows = [...container.querySelectorAll('.bt-im-bot')]
  assert.deepEqual(rows.map(row => [row.querySelector('.bt-im-title').textContent, row.querySelector('.bt-im-status').textContent, row.getAttribute('data-state')]),
    [['Studio WeChat', 'WeChat', 'ready'], ['HR app', 'WeCom app', 'connecting']])
  assert.equal(rows[0].querySelector('.bt-im-target').getAttribute('aria-label'), 'Default Bot')
  act(() => rows[0].querySelector('.bt-im-target').click())
  const writer = [...dom.window.document.querySelectorAll('.bt-im-menu:not([data-leaving]) [role=menuitemradio]')].find(item => item.textContent.includes('Writer'))
  await act(async () => writer.click())
  assert.deepEqual(links, [{ dshImBotId: 'wx_one', botId: 'bot-writer' }])
  const add = [...container.querySelectorAll('button')].find(button => button.textContent === 'Add account')
  act(() => add.click())
  assert.equal(opened, 1)
})

test('a group row sets whether its Bot reads every message; a private row has no such choice', async t => {
  const page = openConnection(t, connection(chats))
  const rows = page.rows()
  const choices = row => [...row.querySelectorAll('button[aria-pressed]')].map(button => [button.textContent, button.getAttribute('aria-pressed')])
  assert.deepEqual(choices(rows['Ops group']), [['Only when @', 'true'], ['Every message', 'false']])
  assert.deepEqual(choices(rows.Owner), [])
  const always = [...rows['Ops group'].querySelectorAll('button[aria-pressed]')].find(button => button.textContent === 'Every message')
  await act(async () => always.click())
  assert.deepEqual(page.sent, [['im_test', { chatKey: 'chat-group', responseMode: 'all' }]])
})

test('access sets who can talk only for private chats; groups set only who may use commands', async t => {
  const page = openConnection(t, connection(chats))
  const labels = [...page.container.querySelectorAll('.bt-set-section')]
    .find(section => section.querySelector('h3')?.textContent === 'Access')
    .querySelectorAll('[role=group], [aria-label]')
  const names = [...labels].map(node => node.getAttribute('aria-label')).filter(Boolean)
  assert.ok(names.includes('Private chats: who can talk'))
  assert.ok(names.includes('Groups: commands and approvals'))
  assert.ok(!names.some(name => name.startsWith('Groups: who')))
})
