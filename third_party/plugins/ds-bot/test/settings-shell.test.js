import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import './harness-resolve.mjs'

const plugin = fileURLToPath(new URL('..', import.meta.url))
const bundle = async (contents) => (await build({
  stdin: { contents, resolveDir: plugin },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})).outputFiles[0].text

// A stand-in React that draws one tree with effects left out.
const react = {
  Component: class {}, createElement: (type, props, ...children) => ({ type, props: { ...props, children } }), Fragment: Symbol('Fragment'),
  useEffect() {}, useLayoutEffect() {}, useCallback: fn => fn, useRef: current => ({ current }), useMemo: make => make(), useId: () => 'id',
  useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
  createContext: value => ({ Provider: 'Provider', value }), useContext: context => context.value,
}
const load = (text, globals = {}, renderer = react) => {
  const module = { exports: {} }
  runInNewContext(text, {
    ...globals, module, exports: module.exports,
    window: { innerWidth: 1280, matchMedia: () => ({ matches: false }) },
    requestAnimationFrame: () => 0, cancelAnimationFrame() {}, setTimeout, clearTimeout, Promise,
    require: name => (name === 'react' ? renderer : name === 'react-dom' ? { createPortal: node => node } : new Proxy({}, { get: (_, key) => key })),
  })
  return module.exports
}
const shell = load(await bundle("export * from './src/client/settings-shell.js'"))
const { SettingsDialog } = load(await bundle("export { SettingsDialog } from './src/client/settings.js'"))
const { searchHits } = load(await bundle("export { searchHits } from './src/client/settings-palette.js'"))
const usagePage = await bundle("export { SpendLimit, UsagePage } from './src/client/usage-page.js'")
const { SpendLimit } = load(usagePage)

const walk = (node, match, out = []) => {
  if (Array.isArray(node)) { node.forEach(child => walk(child, match, out)); return out }
  if (!node || typeof node !== 'object') return out
  if (match(node)) out.push(node)
  walk(node.props?.children, match, out)
  return out
}
const textOf = node => (typeof node === 'string' ? node : Array.isArray(node) ? node.map(textOf).join('') : node?.props ? textOf(node.props.children) : '')
const roster = { byId: {}, roomsById: {}, bots: [], rooms: [], models: [], prefs: {} }
const harnessRequire = createRequire(join(process.env.DSH_HARNESS, 'package.json'))
// The patch files are YAML; DSH's own parser reads them as a profile would.
const { parse } = harnessRequire('yaml')
const packageFile = (name, file) => new URL(file, import.meta.resolve(`${name}/package.json`))

// DSH's own settings shell, run as its browser module would: the child slots its
// `sidebar.settings` entry and its General section declare are the ones DS Bot's seat
// must declare in its place.
function dshShellDeclarations() {
  const source = readFileSync(packageFile('@deepseek-ai/dsh-client-ui-settings-general', 'lib/client.js'), 'utf8')
  let factory
  runInNewContext(source, { window: { __ModuleLoader__: { load: (row) => { factory = row.factory } } } })
  const stub = () => new Proxy(function () {}, { get: (_, key) => (key === 'then' ? undefined : key === Symbol.toPrimitive ? () => '' : stub()), apply: () => stub(), construct: () => stub() })
  const module = factory(name => (name === 'react' || name === 'react/jsx-runtime' ? react : stub()))
  const children = {}
  const ctx = new Proxy({
    slots: { inject: (_, fn) => fn(), register: (options) => { Object.assign(children, options.children ?? {}); return () => {} } },
    effect: fn => fn(),
    remote: { $host: { isLoopback: false } },
    remoteAccess: { whenAccess: (_, fn) => fn() },
    get: () => undefined,
  }, { get: (target, key) => (key in target ? target[key] : stub()) })
  module.apply(ctx)
  return children
}

// Slots a newer DSH's shell declares than the oldest DSH DS Bot runs on. Declaring one
// an older shell lacks is harmless: nothing registers into it there.
const NEWER_SLOTS = new Set(['settings.section.icon'])

test('the seat declares every child slot DSH\'s own settings shell declares, alike', () => {
  // Both sides come from their own realms, so the comparison goes through plain data.
  const plain = value => JSON.parse(JSON.stringify(value))
  const ours = plain(shell.SETTINGS_CHILDREN)
  const dsh = plain(dshShellDeclarations())
  for (const [name, spec] of Object.entries(dsh)) assert.deepEqual(ours[name], spec, name)
  assert.deepEqual(Object.keys(ours).filter(name => !(name in dsh) && !NEWER_SLOTS.has(name)), [])
})

test('the bundle patch turns off the DSH settings shell row that dsh-web-app mounts', () => {
  const rows = JSON.stringify(parse(readFileSync(packageFile('@deepseek-ai/dsh-web-app', 'cordis.patch.yml'), 'utf8')))
  assert.match(rows, /"id":"ui-settings-general","name":"@deepseek-ai\/dsh-client-ui-settings-general"/)
  const ours = parse(readFileSync(`${plugin}/cordis.patch.yml`, 'utf8'))
  assert.ok(ours.some(row => row.id === 'ui-settings-general' && row.disabled === true))
  // Muse: the Agent Notes page and its service are off wherever Muse runs.
  for (const id of ['agent-notes', 'ui-settings-agent-notes']) {
    assert.match(rows, new RegExp(`"id":"${id}"`))
    assert.ok(ours.some(row => row.id === id && row.disabled === true), id)
  }
})

// The public slot contract: child declarations have one owner, duplicate entry
// ids fail, and an injected iterable rolls back and disposes in reverse order.
function settingsInstall({ dsh = false, ready = true } = {}) {
  const declared = new Map(ready ? [['sidebar.settings', {}]] : [])
  const entries = new Map()
  const waits = new Set()
  const held = []
  const activate = (wait) => {
    if (wait.stopped || wait.active || !declared.has(wait.name)) return
    wait.active = true
    const offs = []
    try {
      const effect = wait.setup()
      if (typeof effect === 'function') offs.push(effect)
      else if (effect) for (const off of effect) offs.push(off)
    } catch (error) {
      for (const off of offs.reverse()) off()
      throw error
    }
    wait.off = () => { for (const off of offs.reverse()) off() }
  }
  const declare = (name, spec) => {
    declared.set(name, spec)
    for (const wait of waits) activate(wait)
  }
  const slots = {
    register(options, component) {
      const { name, children = {} } = options
      if (!declared.has(name)) throw new Error(`undeclared slot: ${name}`)
      const id = `${name}:${options.id ?? ''}`
      if (entries.has(id)) throw new Error(`duplicate entry: ${id}`)
      for (const child of Object.keys(children)) {
        if (declared.has(child)) throw new Error(`duplicate declaration: ${child}`)
      }
      entries.set(id, component)
      for (const [child, spec] of Object.entries(children)) declare(child, spec)
      return () => {
        entries.delete(id)
        for (const child of Object.keys(children)) declared.delete(child)
      }
    },
    inject(name, setup) {
      const wait = { name, setup }
      waits.add(wait)
      activate(wait)
      return () => { wait.stopped = true; wait.off?.(); waits.delete(wait) }
    },
  }
  const dshTrigger = () => null
  const dshSeat = () => null
  const commands = new Map()
  const calls = []
  const ui = shell.snapshotStore({ settings: null })
  const actions = {
    openSettings: page => { calls.push(page); ui.set({ settings: { page } }) },
    closeSettings: () => { calls.push('close'); ui.set({ settings: null }) },
  }
  const shortcuts = {
    register(command) {
      if (commands.has(command.id)) throw new Error('duplicate shortcut')
      commands.set(command.id, command)
      return () => { commands.delete(command.id) }
    },
  }
  if (dsh) {
    slots.register({ name: 'sidebar.settings', children: shell.SETTINGS_CHILDREN }, dshSeat)
    slots.register({ name: 'settings.trigger' }, dshTrigger)
    shortcuts.register({ id: 'settings.open', resolve: () => ({ status: 'handled', run: () => calls.push('native') }) })
  }
  const ctx = {
    slots, get: () => undefined, effect: fn => ({ dispose: fn() }),
    inject: ([service], mount) => {
      const offs = []
      if (service === 'shortcuts') mount({ shortcuts, effect: fn => offs.push(fn()) })
      return { dispose: () => { for (const off of offs) off() } }
    },
  }
  const install = () => shell.installSettingsShell(ctx, {
    face: () => ({}), actions, ui, held: { set: value => held.push(value) },
  })
  return { entries, declared, held, dshTrigger, dshSeat, install, declare, commands, calls }
}

test('an enabled DSH settings shell keeps its trigger and DS Bot installs without a collision (#1245)', () => {
  const rig = settingsInstall({ dsh: true })
  const installed = rig.install()
  assert.equal(rig.entries.get('settings.trigger:'), rig.dshTrigger)
  assert.equal(rig.entries.get('sidebar.settings:'), rig.dshSeat)
  assert.ok(!rig.held.includes(true))
  assert.equal(rig.commands.size, 1)
  rig.commands.get('settings.open').resolve({ modal: null }).run()
  assert.deepEqual(rig.calls, ['native'])
  installed.dispose()
  assert.equal(rig.commands.size, 1)
  assert.equal(rig.entries.get('sidebar.settings:'), rig.dshSeat)
  assert.equal(rig.entries.get('settings.trigger:'), rig.dshTrigger)
  for (const name of Object.keys(shell.SETTINGS_CHILDREN)) assert.ok(rig.declared.has(name))
})

test('DS Bot owns its default settings trigger only for its settings seat lifetime', () => {
  const rig = settingsInstall()
  for (let attempt = 0; attempt < 2; attempt++) {
    const installed = rig.install()
    assert.ok(rig.entries.has('sidebar.settings:'))
    assert.ok(rig.entries.has('settings.trigger:'))
    assert.equal(rig.commands.size, 1)
    const command = rig.commands.get('settings.open')
    command.resolve({ modal: null }).run()
    assert.deepEqual(rig.calls, ['overview'])
    assert.equal(command.resolve({ modal: 'confirm' }).status, 'blocked')
    command.resolve({ modal: 'settings' }).run()
    assert.deepEqual(rig.calls.splice(0), ['overview', 'close'])
    installed.dispose()
    assert.equal(rig.commands.size, 0)
    assert.equal(rig.entries.size, 0)
    assert.ok(!rig.declared.has('settings.trigger'))
  }
})

test('the settings trigger waits for the seat and a disposed pending install stays inactive', () => {
  const rig = settingsInstall({ ready: false })
  const first = rig.install()
  assert.equal(rig.commands.size, 0)
  first.dispose()
  rig.declare('sidebar.settings', {})
  assert.equal(rig.commands.size, 0)
  assert.equal(rig.entries.size, 0)
  const second = rig.install()
  assert.ok(rig.entries.has('settings.trigger:'))
  assert.equal(rig.commands.size, 1)
  second.dispose()
  assert.equal(rig.entries.size, 0)
})

test('onboarding skips DSH\'s preview notice and keeps the ledger order', () => {
  const entries = [
    { options: { id: 'deepseek-official', order: 0 } },
    { options: { id: 'welcome-notice', order: -100 } },
    { options: { id: 'late', order: 5 } },
  ]
  assert.deepEqual(shell.stepRows(entries).map(row => row.id), ['deepseek-official', 'late'])
})

test('the coordinator runs first-run steps on a blank main view, and a requested step at any time', () => {
  const steps = [{ id: 'a' }, { id: 'b' }]
  const blank = { phase: 'ready', byId: { s: { retainedBy: { mainView: 1 }, blank: true } } }
  const busy = { phase: 'ready', byId: { s: { retainedBy: { mainView: 1 }, blank: false } } }
  assert.equal(shell.onboardingActive(blank), true)
  assert.equal(shell.onboardingActive(busy), false)
  assert.equal(shell.onboardingActive({ phase: 'loading', byId: {} }), false)
  assert.equal(shell.pickStep({ steps, active: true, completed: new Set(['a']) }).id, 'b')
  assert.equal(shell.pickStep({ steps, active: false, completed: new Set() }), undefined)
  assert.equal(shell.pickStep({ steps, requested: 'a', active: false, completed: new Set(['a']) }).id, 'a')
})

test('a step\'s openSection lands on DS Bot\'s page for that section', () => {
  assert.deepEqual([...shell.settingsPlace('models')], ['models'])
  assert.deepEqual([...shell.settingsPlace('muse-account')], ['account'])
  assert.deepEqual([...shell.settingsPlace('general')], ['general'])
  assert.deepEqual([...shell.settingsPlace('plugins')], ['dsh', 'plugins'])
})

test('the Desktop update carrier feeds the status, and one action runs at a time', async () => {
  let push
  let opened = 0
  const source = shell.desktopUpdateSource({
    subscribe: (fn) => { push = fn; return () => {} },
    status: () => Promise.resolve({ phase: 'available', version: '0.3.0' }),
    open: () => { opened += 1; return new Promise(() => {}) },
  })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(source.store.getSnapshot().presentation.phase, 'available')
  assert.equal(shell.updateCopy(source.store.getSnapshot()).label, 'New version')
  source.open()
  source.open()
  assert.equal(opened, 1)
  push({ phase: 'downloading', percent: 40, version: '0.3.0' })
  assert.equal(shell.updateCopy(source.store.getSnapshot()).label, '40%')
  source.dispose()
  assert.equal(shell.desktopUpdateSource(undefined).store.getSnapshot().presentation, undefined)
})

test('the settings file action shows only when the Host has a document to open', async () => {
  let view = { view: { hasDocument: true }, error: null }
  const describe = { getSnapshot: () => view, subscribe: () => () => {}, ensure: async () => {} }
  const ready = shell.documentSource(describe, async () => ({ ok: false, error: { message: 'no editor' } }))
  await ready.load()
  assert.equal(ready.store.getSnapshot().status, 'ready')
  await ready.open()
  assert.equal(ready.store.getSnapshot().error, 'no editor')
  view = { view: { hasDocument: false }, error: null }
  const none = shell.documentSource(describe, async () => ({ ok: true }))
  await none.load()
  assert.equal(none.store.getSnapshot().status, 'unavailable')
})

// The dialog with DSH's ledger: renderSlot answers with a marker naming what it drew.
function dialog({ page = 'general', id = null, sections, items = [], actions = {}, connections } = {}) {
  const calls = []
  const drawn = []
  const dsh = {
    sections: sections ?? [{ id: 'account', order: -10, label: 'Account' }, { id: 'general', order: 0, label: 'General' }, { id: 'models', order: 10, label: 'Models' }, { id: 'plugins', order: 15, label: 'Plugins' }, { id: 'agent-presets', order: 20, label: 'Agent presets' }],
    items,
    renderSlot: (name, owner, opts) => { drawn.push([name, opts?.only ?? null]); return { type: 'slot', props: { name, owner, only: opts?.only ?? null } } },
  }
  const all = { closeSettings: () => calls.push('close'), openSettings: (...args) => calls.push(args), providers: () => {}, ...actions }
  const team = connections === undefined ? roster : { ...roster, im: { connections } }
  const tree = SettingsDialog({ page, id, roster: team, actions: all, useUpdate: pick => pick({}), dsh })
  return { tree, calls, drawn }
}
const navLabels = tree => walk(walk(tree, node => node.type === 'nav')[0], node => node.type === 'button').map(textOf)
const imPageOf = tree => walk(tree, node => typeof node.type === 'function' && node.type.name === 'ImPage')[0]

test('one Settings: DS Bot\'s pages, then DSH\'s, then Feedback and About; no Harness settings', () => {
  const labels = navLabels(dialog().tree)
  assert.ok(!labels.includes('Harness settings'))
  assert.ok(labels.includes('Usage'))
  assert.ok(!labels.includes('Balance and costs'))
  // 0.4.2's shell ends with the account and About; Feedback sits inside About's page, not the rail.
  assert.deepEqual(labels.slice(-2), ['Account', 'About Muse'])
  for (const gone of ['Plugins', 'Agent presets', 'Agent Notes']) assert.ok(!labels.includes(gone), gone)
  assert.equal(labels.filter(label => label === 'General').length, 1)
  assert.equal(labels.filter(label => label === 'Models').length, 1)
})

// Muse: a Bot's settings are its details page. Settings keeps the list of Bots, hidden ones
// too, and a row opens the Bot there, un-hiding it; the Bot models page is gone. Bot animation
// follows the Main Bot section and the Bots kept private close the page; General has neither.
// 0.4's grouped rail shows Bots as the first part of Team; a page that is gone opens Overview.
test('Settings lists every Bot and opens a hidden Bot after restoring it', async () => {
  const labels = navLabels(dialog().tree)
  assert.ok(labels.includes('Team'))
  assert.ok(!labels.includes('Bot models'))
  // Muse: 管理 (Company) is the web console's; Settings has no page for it.
  assert.ok(!labels.includes('Company'))
  const { tree: company } = dialog({ page: 'company' })
  assert.equal(walk(company, node => typeof node.type === 'function' && node.type.name === 'CompanyPage').length, 0)
  for (const page of ['company', 'bot-models']) {
    assert.equal(textOf(walk(dialog({ page }).tree, node => node.type === 'h2')[0]), 'Overview', page)
  }
  const [general] = walk(dialog({ page: 'general' }).tree, node => typeof node.type === 'function' && node.type.name === 'GeneralPage')
  const kinds = walk(general.type({ ...general.props, openAdvanced: 1 }), node => typeof node.type === 'function').map(node => node.type.name)
  for (const name of ['MotionSection', 'KeptPrivateSection']) assert.ok(!kinds.includes(name), name)
  const hidden = { id: 'b2', name: 'Editor', hidden: true }
  const team = { ...roster, bots: [{ id: 'b1', name: 'Writer' }, hidden], byId: { b1: { id: 'b1', name: 'Writer' }, b2: hidden }, mainBotIds: [] }
  const calls = []
  const retry = Promise.withResolvers()
  const refused = Promise.withResolvers()
  let attempts = 0
  const actions = {
    closeSettings: () => calls.push('close'), openSettings() {}, providers: () => {},
    setFlags: (id, flags) => {
      calls.push(['flags', id, flags])
      return ++attempts === 1 ? refused.promise : retry.promise
    },
    openSession: id => calls.push(['open', id]), showDetails: id => calls.push(['details', id]),
  }
  const tree = SettingsDialog({ page: 'bots', id: 'b2', roster: team, actions, useUpdate: pick => pick({}), dsh: { sections: [], items: [], renderSlot: () => null } })
  const [page] = walk(tree, node => typeof node.type === 'function' && node.type.name === 'BotsPage')
  const drawn = page.type(page.props)
  assert.deepEqual([...drawn.map(node => node.type.name)], ['MainBotsSection', 'MotionSection', 'SetSection', 'KeptPrivateSection'])
  const rows = walk(drawn[2], node => node.type === 'button')
  assert.deepEqual(rows.map(row => textOf(row)), ['Writer', 'EditorHidden'])
  const steps = () => JSON.parse(JSON.stringify(calls))
  const restore = ['flags', 'b2', { hidden: false }]
  void rows[0].props.onClick()
  assert.deepEqual(steps(), ['close', ['open', 'b1'], ['details', 'b1']])
  calls.length = 0
  const first = rows[1].props.onClick()
  refused.reject(new Error('Could not save the sidebar'))
  await first
  assert.deepEqual(steps(), [restore], 'a failed save stays in Settings')
  const second = rows[1].props.onClick()
  await rows[0].props.onClick()
  assert.deepEqual(steps(), [restore, restore], 'a pending save does not open details yet')
  retry.resolve()
  await second
  assert.deepEqual(steps(), [restore, restore, 'close', ['open', 'b2'], ['details', 'b2']])
})

// The Main Bot section stays as it was on the Bots page: the first Main Bot's picker, which
// hands it the role, and the row that adds another Main Bot.
test('the Bots page keeps its Main Bot section: the Main Bot picker and Add a Main Bot', () => {
  const bots = [{ id: 'b1', name: 'Writer' }, { id: 'b2', name: 'Editor' }, { id: 'b3', name: 'Private', private: true }]
  const team = { ...roster, bots, byId: Object.fromEntries(bots.map(bot => [bot.id, bot])), mainBotIds: ['b1'] }
  const calls = []
  const actions = { closeSettings() {}, openSettings() {}, providers: () => {}, setMain: (...args) => { calls.push(args); return Promise.resolve() } }
  const tree = SettingsDialog({ page: 'bots', id: null, roster: team, actions, useUpdate: pick => pick({}), dsh: { sections: [], items: [], renderSlot: () => null } })
  const [page] = walk(tree, node => typeof node.type === 'function' && node.type.name === 'BotsPage')
  const section = page.type(page.props)[0]
  const rows = walk(section.type(section.props), node => node.props?.label !== undefined && typeof node.type === 'function')
  assert.deepEqual(rows.map(row => row.props.label), ['Main Bot', 'Add a Main Bot'])
  const [pick, add] = walk(section.type(section.props), node => node.type === 'select')
  const values = select => walk(select, node => node.type === 'option').map(option => option.props.value)
  assert.deepEqual(values(pick), ['b1', 'b2'])
  assert.deepEqual(values(add), ['', 'b2'])
  pick.props.onChange({ target: { value: 'b2' } })
  add.props.onChange({ target: { value: 'b2' } })
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [['b2', true, { replace: 'b1' }], ['b2', true]])
})

// Muse: the visualize plugin's 「可视化」 page is not in the client; its cards still draw in chats.
test('Settings lists no 可视化 page, and a way in that names it opens General', () => {
  const sections = [{ id: 'general', order: 0, label: 'General' }, { id: 'models', order: 10, label: 'Models' }, { id: 'dsh-visualize', order: 50, label: '可视化' }, { id: 'plugins', order: 15, label: 'Plugins' }]
  assert.ok(!navLabels(dialog({ sections }).tree).includes('可视化'))
  const { drawn } = dialog({ page: 'dsh', id: 'dsh-visualize', sections })
  assert.ok(!drawn.some(([, only]) => only === 'dsh-visualize'))
})

// Muse: balance, costs and usage are one page, Usage; its overview holds the spending rule.
test('Usage is the one page for spending: a way in that names Balance and costs opens it', () => {
  for (const page of ['usage', 'balance']) {
    const { tree } = dialog({ page })
    const usage = walk(tree, node => typeof node.type === 'function' && node.type.name === 'UsagePage')[0]
    assert.ok(usage, page)
    assert.equal(usage.props.focusId, null)
    assert.equal(typeof usage.props.run, 'function')
    assert.equal(walk(tree, node => typeof node.type === 'function' && node.type.name === 'BalancePage').length, 0)
  }
})

test('the spending rule on Usage shows the saved limit and saves a new one', () => {
  const saved = []
  const actions = { setPrefs: prefs => { saved.push(prefs); return Promise.resolve() } }
  const tree = SpendLimit({ roster: { prefs: { spend: { limitYuan: 300 } } }, actions, run: promise => promise })
  const input = walk(tree, node => node.type === 'input')[0]
  assert.equal(input.props.value, '300')
  // The limit binds this computer only; the note says the account's total quota lives on the gateway.
  assert.equal(textOf(tree), "Ask me before spending more than (CNY)Only on this computer; the account's total quota is on the gateway")
  input.props.onBlur()
  assert.deepEqual(saved, [], 'an unchanged value saves nothing')
})

test('Usage keeps the spending rule available while its ledger is loading or unavailable', async () => {
  const state = []
  const effects = []
  let next = 0
  const renderer = {
    ...react,
    useEffect(effect) { effects.push(effect) },
    useState(initial) {
      const at = next++
      if (!(at in state)) state[at] = typeof initial === 'function' ? initial() : initial
      return [state[at], value => { state[at] = value }]
    },
  }
  const { UsagePage, SpendLimit } = load(usagePage, {}, renderer)
  const actions = { usage: () => Promise.reject(new Error('Ledger unavailable')) }
  const usage = focusId => {
    next = 0
    effects.length = 0
    return UsagePage({ roster, actions, focusId })
  }
  const pending = usage(null)
  const stop = effects[0]()
  try {
    assert.equal(walk(pending, node => node.type === SpendLimit).length, 1)
    await new Promise(resolve => setImmediate(resolve))
    const failed = usage(null)
    assert.equal(textOf(walk(failed, node => node.props?.role === 'alert')[0]), 'Ledger unavailable')
    assert.equal(walk(failed, node => node.type === SpendLimit).length, 1)
    assert.equal(walk(usage('owner:b1'), node => node.type === SpendLimit).length, 0)
  } finally {
    stop()
  }
})

test('a DSH page opens in the dialog and draws that section', () => {
  const sections = [{ id: 'general', order: 0, label: 'General' }, { id: 'models', order: 10, label: 'Models' }, { id: 'archived-sessions', order: 15, label: 'Archived sessions' }]
  const nav = dialog({ sections })
  walk(nav.tree, node => node.type === 'button' && textOf(node) === 'Archived sessions')[0].props.onClick()
  assert.deepEqual(nav.calls, [['dsh', 'archived-sessions']])
  const page = dialog({ page: 'dsh', id: 'archived-sessions', sections })
  assert.ok(page.drawn.some(([name, only]) => name === 'settings.section' && only === 'archived-sessions'))
  assert.equal(textOf(walk(page.tree, node => node.type === 'h2')[0]), 'Archived sessions')
})

test('the official Jubian section is a direct destination in Bot settings and search', () => {
  const sections = [{ id: 'jubian', order: 13, label: '剧变' }]
  const nav = dialog({ sections })
  const buttons = walk(nav.tree, node => node.type === 'button' && textOf(node) === '剧变')
  assert.equal(buttons.length, 1)
  buttons[0].props.onClick()
  assert.deepEqual(nav.calls, [['dsh', 'jubian']])
  const page = dialog({ page: 'dsh', id: 'jubian', sections })
  assert.equal(page.drawn.filter(([name, only]) => name === 'settings.section' && only === 'jubian').length, 1)
  for (const query of ['剧变', '剧变 API Key', 'Jubian MCP', '剧变密钥']) {
    const result = searchHits(query, { roster, extra: sections }).find(hit => hit.dshId === 'jubian')
    assert.equal(result?.page, 'dsh')
  }
  assert.equal(searchHits('Jubian', { roster }).length, 0)
})

const feishuSection = { id: 'xmanrui-dsh-im', order: 21, label: 'IM bots' }
const mappedConnection = { id: 'im_a12bc345', platform: 'feishu', dshImBotId: 'legacy_feishu' }

test('a mapped Feishu connection gets its own settings inside the IM page', () => {
  const { tree, drawn } = dialog({ page: 'im', sections: [feishuSection], connections: [mappedConnection] })
  const labels = navLabels(tree)
  // IM is a part of the Connect group.
  assert.equal(labels.filter(label => label === 'Connect').length, 1)
  assert.ok(!labels.includes(feishuSection.label))

  const settings = imPageOf(tree).props.renderFeishuSettings(mappedConnection.dshImBotId)
  assert.deepEqual(drawn.at(-1), ['settings.section', feishuSection.id])
  assert.equal(settings.props.owner.museFeishuBotId, 'legacy_feishu')
})

test('IM preserves standalone settings unless the provider and mapping are both present', () => {
  const separate = dialog({ page: 'im', sections: [feishuSection], connections: [{ id: 'im_b12bc345', platform: 'feishu' }] })
  assert.ok(navLabels(separate.tree).includes(feishuSection.label))
  assert.equal(imPageOf(separate.tree).props.renderFeishuSettings, undefined)

  const withoutProvider = dialog({ page: 'im', sections: [], connections: [mappedConnection] })
  assert.equal(imPageOf(withoutProvider.tree).props.renderFeishuSettings, undefined)
})

test('a DSH page that left the ledger falls back to Overview', () => {
  const { tree, drawn } = dialog({ page: 'dsh', id: 'gone' })
  assert.equal(textOf(walk(tree, node => node.type === 'h2')[0]), 'Overview')
  assert.ok(!drawn.some(([name]) => name === 'settings.section'))
})

test('DSH\'s Models page is Models → Advanced settings, with a way back', () => {
  const page = dialog({ page: 'models', id: 'advanced' })
  assert.ok(page.drawn.some(([name, only]) => name === 'settings.section' && only === 'models'))
  const [back] = walk(page.tree, node => node.type === 'button' && node.props['aria-label'] === 'Back to models')
  back.props.onClick()
  assert.deepEqual(page.calls, [['models']])
  const providersOf = tree => walk(tree, node => typeof node.type === 'function' && node.type.name === 'ProvidersPage')[0]
  assert.equal(typeof providersOf(dialog({ page: 'models' }).tree).props.advanced, 'function')
  assert.equal(providersOf(dialog({ page: 'models', sections: [] }).tree).props.advanced, null)
})

test('the host model editor stays reachable without a provider reply or a Bot provider API', () => {
  const pending = dialog({ page: 'models' })
  const [providers] = walk(pending.tree, node => node.type?.name === 'ProvidersPage')
  const [more] = walk(providers.type(providers.props), node => node.type === 'button' && textOf(node) === 'Advanced settings')
  more.props.onClick()
  assert.deepEqual(pending.calls, [['models', 'advanced']])
  const native = dialog({ page: 'models', actions: { providers: undefined } })
  assert.ok(native.drawn.some(([name, only]) => name === 'settings.section' && only === 'models'))
})

test('account navigation reaches the installed Muse section on the rail and the narrow settings list', () => {
  const sections = [{ id: 'muse-account', label: 'Muse' }]
  const home = dialog({ sections, page: 'overview' })
  assert.equal(navLabels(home.tree).filter(label => label === 'Account').length, 1)
  const [overview] = walk(home.tree, node => node.type?.name === 'OverviewPage')
  const links = overview.props.homeGroups.flatMap(group => group.items).filter(link => link.page === 'account')
  assert.equal(links.length, 1)
  overview.props.onHomeOpen(links[0])
  assert.deepEqual(home.calls, [['account']])
  const account = dialog({ sections, page: 'account' })
  const [page] = walk(account.tree, node => node.type?.name === 'AccountPage')
  page.type(page.props)
  assert.equal(account.drawn.filter(([name, only]) => name === 'settings.section' && only === 'muse-account').length, 1)
  assert.ok(!navLabels(dialog({ sections: [], page: 'overview' }).tree).includes('Account'))
})

test('DSH\'s General rows join Appearance (look), General Basics (language), and Advanced (rest)', () => {
  const items = [{ id: 'permission', order: -20 }, { id: 'language', order: 0 }, { id: 'appearance', order: 10 }, { id: 'font-size', order: 11 }, { id: 'developer-tools', order: 15 }]
  const [appearance] = walk(dialog({ page: 'appearance', items }).tree, node => typeof node.type === 'function' && node.type.name === 'AppearancePage')
  const only = node => walk(node, item => item.type === 'slot').map(item => item.props.only)
  // In DSH, light or dark and the font size stay DSH's own rows, on the Appearance page.
  assert.equal(appearance.props.ownWindow, false)
  assert.equal(appearance.props.dshRows.map(row => row.props['data-item']).join(), 'appearance,font-size')
  const [general] = walk(dialog({ items }).tree, node => typeof node.type === 'function' && node.type.name === 'GeneralPage')
  const sections = general.type({ ...general.props, openAdvanced: 1 }).filter(Boolean)
  assert.deepEqual(only(sections.find(node => node.props.key === 'basics')), ['language'])
  assert.deepEqual(only(sections.find(node => node.props.key === 'more')), ['permission', 'developer-tools'])
})

test('header actions from DSH and plugins sit beside the title', () => {
  assert.ok(dialog().drawn.some(([name]) => name === 'settings.action'))
})

// Muse has one product surface: General settings offers no way into classic Agent mode,
// even where the surface could switch.
test('General settings offers no Classic Agent mode switch', () => {
  const calls = []
  const tree = SettingsDialog({
    page: 'general', id: null, roster, useUpdate: pick => pick({}),
    actions: { closeSettings() {}, openSettings() {}, setSurface: mode => calls.push(mode) },
  })
  const [general] = walk(tree, node => typeof node.type === 'function' && node.type.name === 'GeneralPage')
  assert.equal(walk(general.type(general.props), node => node.props?.label === 'Classic Agent mode').length, 0)
  assert.deepEqual(calls, [])
})

// The seat is `single`: DSH draws only the lowest-priority entry, and an entry whose
// component crashed is set aside. A registration that succeeds is not a shell on screen.
const fakeSlots = () => {
  const registered = []
  return {
    registered,
    inject: (_, fn) => { const off = fn(); return () => off?.() },
    register: (options, component) => { const row = { options, component }; registered.push(row); return () => registered.splice(registered.indexOf(row), 1) },
    entries: () => [], getVersion: () => 0, subscribe: () => () => {},
  }
}
const installShell = (held) => {
  const slots = fakeSlots()
  const ctx = { slots, get: () => undefined, inject: () => ({ dispose() {} }), effect: (fn) => { const off = fn(); return { dispose: off } } }
  const ui = { getSnapshot: () => ({}) }
  const installed = shell.installSettingsShell(ctx, { face: () => ({ actions: {}, hooks: {} }), actions: { closeSettings() {} }, ui, held })
  return { slots, installed }
}
const heldSource = () => {
  let value = false
  return { getSnapshot: () => value, set: (next) => { value = next } }
}

test('a seat registration that DSH does not draw leaves DS Bot\'s own Settings dialog on', () => {
  const held = heldSource()
  const { slots, installed } = installShell(held)
  assert.ok(slots.registered.some(row => row.options.name === 'sidebar.settings'))
  // Another entry holds the seat at a lower priority, so SettingsShell never mounts.
  assert.equal(held.getSnapshot(), false)
  installed.dispose()
  assert.equal(held.getSnapshot(), false)
})

// SettingsShell drawn with its layout effects run, as React runs them on mount and
// unmount.
const mounted = async () => {
  const effects = []
  const recording = { ...react, useLayoutEffect: (fn) => effects.push(fn), useEffect() {} }
  const module = { exports: {} }
  runInNewContext(await bundle("export * from './src/client/settings-shell.js'"), {
    module, exports: module.exports,
    window: { innerWidth: 1280, matchMedia: () => ({ matches: false }) },
    requestAnimationFrame: () => 0, cancelAnimationFrame() {}, setTimeout, clearTimeout, Promise,
    require: name => (name === 'react' ? recording : name === 'react-dom' ? { createPortal: node => node } : new Proxy({}, { get: (_, key) => key })),
  })
  const shellModule = module.exports
  const pick = value => fn => fn(value)
  const props = (holdSeat) => ({
    wide: true, renderSlot: () => null, actions: { closeSettings() {}, openSettings() {} },
    useUi: pick({ settings: null }), useRoster: pick(roster), useUpdate: pick({}), useSessions: pick({}),
    useSections: pick([]), useGeneralItems: pick([]), useOnboardingSteps: pick([]), useOnboardingRequest: pick(undefined),
    useConnectionState: pick('connected'), useDesktopUpdate: pick({}), useSettingsShortcut: pick(undefined), useSkillPanelLabel: pick(null),
    reconnect() {}, openDesktopUpdate() {}, openOnboarding() {}, finishOnboarding() {}, holdSeat,
  })
  // Each render returns the cleanups of the layout effects it ran, like one mount.
  const mount = (holdSeat) => {
    effects.length = 0
    shellModule.SettingsShell(props(holdSeat))
    return effects.splice(0).map(fn => fn()).filter(cleanup => typeof cleanup === 'function')
  }
  return { shellModule, mount }
}

test('DS Bot holds the seat only while SettingsShell is on screen', async () => {
  const { shellModule, mount } = await mounted()
  const held = heldSource()
  const seat = shellModule.seatHold(held)
  const cleanups = mount(seat.hold)
  assert.equal(held.getSnapshot(), true)
  for (const cleanup of cleanups) cleanup()
  assert.equal(held.getSnapshot(), false)
})

test('a remount that overlaps the old shell keeps the seat held until the last one leaves', async () => {
  const { shellModule, mount } = await mounted()
  const held = heldSource()
  const seat = shellModule.seatHold(held)
  const first = mount(seat.hold)
  const second = mount(seat.hold)
  for (const cleanup of first) cleanup()
  assert.equal(held.getSnapshot(), true)
  for (const cleanup of second) cleanup()
  assert.equal(held.getSnapshot(), false)
  // A release that runs twice does not take another mount's hold with it.
  const third = mount(seat.hold)
  for (const cleanup of first) cleanup()
  assert.equal(held.getSnapshot(), true)
  for (const cleanup of third) cleanup()
  assert.equal(held.getSnapshot(), false)
})

test('the installer hands SettingsShell the hold through the seat\'s face', () => {
  const held = heldSource()
  const { slots, installed } = installShell(held)
  const seat = slots.registered.find(row => row.options.name === 'sidebar.settings')
  const release = seat.options.inject().holdSeat()
  assert.equal(held.getSnapshot(), true)
  release()
  assert.equal(held.getSnapshot(), false)
  installed.dispose()
})

test('a live host Skills/MCP panel and the native account launcher remain reachable under the Bot shell', async () => {
  const withBody = load(await bundle("export * from './src/client/settings-shell.js'"), { document: { body: {} } })
  const slots = fakeSlots()
  const entries = new Map()
  const subscriptions = new Map()
  slots.entriesOfSlot = name => entries.get(name) ?? []
  slots.subscribe = (name, fn) => { subscriptions.set(name, fn); return () => subscriptions.delete(name) }
  const ctx = { slots, get: () => undefined, inject: () => ({ dispose() {} }), effect: fn => fn() }
  const calls = []
  const actions = {
    openSettings: (...target) => calls.push(target),
    selectPanel: id => calls.push(id), closeSettings: () => calls.push('close'),
  }
  const ui = shell.snapshotStore({ settings: { page: 'capabilities', id: null } })
  const installed = withBody.installSettingsShell(ctx, { face: () => ({ actions, hooks: {} }), actions, ui })
  const face = slots.registered.find(row => row.options.name === 'sidebar.settings').options.inject()
  const source = face.hooks.skillPanelLabel
  const updates = []
  const off = source.subscribe(() => updates.push(source.getSnapshot()))
  const pick = value => fn => fn(value)
  let launcher
  const button = () => {
    const tree = withBody.SettingsShell({
      ...face, wide: true, useUi: pick(ui.getSnapshot()), useRoster: pick(roster), useUpdate: pick({}), useSessions: pick({}),
      useSections: pick([]), useGeneralItems: pick([]), useOnboardingSteps: pick([]), useOnboardingRequest: pick(undefined),
      useConnectionState: pick('connected'), useDesktopUpdate: pick({}), useSettingsShortcut: pick(undefined),
      useSkillPanelLabel: pick(source.getSnapshot()),
      renderSlot: (name, props) => { if (name === 'settings.launcher') launcher = props; return null },
    })
    const [settings] = walk(tree, node => node.type?.name === 'SettingsDialog')
    const [part] = walk(settings.type(settings.props), node => node.type?.name === 'CapabilitiesPage')
    const page = part.type(part.props)
    assert.ok(textOf(page).includes('Shared capabilities'))
    return walk(page, node => node.type === 'button' && textOf(node) === 'Open Skill / MCP')[0]
  }
  try {
    assert.equal(button(), undefined)
    launcher.openSection('muse-account')
    launcher.openSettings('models')
    launcher.openSettings()
    assert.deepEqual(calls.splice(0), [['account'], ['models'], ['overview']])
    entries.set('sidebar.panellist', [{ options: { id: 'skill-mcp', label: () => 'Skill / MCP' } }])
    subscriptions.get('sidebar.panellist')()
    assert.equal(button(), undefined)
    entries.set('main', [{ options: { key: 'skill-mcp' } }])
    subscriptions.get('main')()
    const entry = button()
    entry.props.onClick()
    face.afterDialog(false, true)
    assert.deepEqual(calls.splice(0), ['close'])
    face.afterDialog(false, false)
    face.afterDialog(false, false)
    assert.deepEqual(calls.splice(0), ['skill-mcp'])
    // A reopened dialog or a panel removed during exit cancels the request.
    entry.props.onClick()
    face.afterDialog(true, true)
    face.afterDialog(false, false)
    assert.deepEqual(calls.splice(0), ['close'])
    entry.props.onClick()
    entries.delete('main')
    subscriptions.get('main')()
    face.afterDialog(false, false)
    assert.deepEqual(calls.splice(0), ['close'])
    entry.props.onClick()
    assert.deepEqual(calls, [])
    assert.equal(button(), undefined)
    assert.deepEqual(updates, [null, 'Skill / MCP', null])
  } finally {
    off()
    installed.dispose()
  }
  assert.equal(subscriptions.size, 0)
})

test('Settings hands off to Skills only after its portal closes, in every Bot locale', async () => {
  // Use the host's React and the Bot's actual actions. A panel switch remounts the
  // sidebar here so a stale dialog or a second launcher click becomes observable.
  const { JSDOM } = harnessRequire('jsdom')
  const renderer = createRequire(packageFile('@deepseek-ai/dsh-client-ui-settings-general', 'package.json'))
  const { window } = new JSDOM('<!doctype html><body><div id="root"></div></body>', { url: 'https://muse.invalid/' })
  const { document, Element, HTMLElement, Node, navigator } = window
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  const timers = new Set()
  let root, installed, stopLocale, act
  try {
    Object.assign(globalThis, globals)
    window.matchMedia = () => ({ matches: false })
    const React = renderer('react')
    const { createElement: h, useSyncExternalStore } = React
    act = React.act ?? renderer('react-dom/test-utils').act
    const { createRoot } = renderer('react-dom/client')
    const module = { exports: {} }
    const primitives = new Proxy({}, { get: () => ({ children }) => children ?? null })
    runInNewContext(await bundle([
      "export { installSettingsShell, SettingsShell, snapshotStore } from './src/client/settings-shell.js'",
      "export { teamActions } from './src/client/team-actions.js'",
      "export { installLocale, DICTIONARY } from './src/client/i18n.js'",
    ].join('\n')), {
      module, exports: module.exports, window, document, Element, HTMLElement, Node, navigator, performance, Promise, console,
      requestAnimationFrame: () => 0, cancelAnimationFrame() {}, getComputedStyle: window.getComputedStyle.bind(window),
      setTimeout: fn => { timers.add(fn); return fn }, clearTimeout: fn => timers.delete(fn),
      require: name => name === 'react' ? React : name === 'react-dom' ? renderer(name) : primitives,
    })
    const { installSettingsShell, SettingsShell, snapshotStore, teamActions, installLocale, DICTIONARY } = module.exports
    let language
    const t = (key, params) => (DICTIONARY[language]?.[key] ?? key).replace(/\{(\w+)\}/g, (match, name) => params?.[name] ?? match)
    stopLocale = installLocale({ register() {}, bind: () => t })
    const panel = snapshotStore(null)
    const ui = snapshotStore({ settings: null })
    const team = snapshotStore(roster)
    const actions = {
      ...teamActions({ ui, roster: team, call: async () => ({}) }),
      selectPanel: id => { assert.equal(document.querySelector('.bt-settings-layer'), null); panel.set(id) },
    }
    const slots = fakeSlots()
    slots.entries = name => ({
      'settings.section': [{ options: { id: 'muse-account' } }, { options: { id: 'models' } }],
      'sidebar.panellist': [{ options: { id: 'skill-mcp', label: () => 'Skill / MCP' } }],
      main: [{ options: { key: 'skill-mcp' } }],
    })[name] ?? []
    let command
    const ctx = {
      slots, get: () => undefined, effect: fn => fn(),
      inject: ([name], fn) => {
        if (name === 'shortcuts') fn({ shortcuts: { register: next => { command = next } }, effect: setup => setup() })
      },
    }
    const hooks = { ui, roster: team, update: snapshotStore({}), sessions: snapshotStore({ phase: 'ready', byId: {} }) }
    installed = installSettingsShell(ctx, { face: () => ({ actions, hooks }), actions, ui })
    const face = slots.registered.find(row => row.options.name === 'sidebar.settings').options.inject()
    const injected = Object.fromEntries(Object.entries(face.hooks).map(([key, source]) => [
      'use' + key[0].toUpperCase() + key.slice(1), pick => pick(useSyncExternalStore(source.subscribe, source.getSnapshot)),
    ]))
    const renderSlot = (name, _props, opts) => name === 'settings.section' ? h('div', null, opts.only) : null
    function Host() {
      const selected = useSyncExternalStore(panel.subscribe, panel.getSnapshot)
      return h('main', null, selected, h(SettingsShell, { ...face, ...injected, renderSlot, wide: true, key: selected ?? 'chat' }))
    }
    const click = async (selector, label) => {
      const matches = [...document.querySelectorAll(selector)].filter(button => button.textContent === label)
      assert.equal(matches.length, 1, language + ' ' + label)
      await act(async () => matches[0].click())
    }
    root = createRoot(document.getElementById('root'))
    await act(async () => root.render(h(Host)))
    for (language of ['en', ...Object.keys(DICTIONARY)]) {
      await act(async () => command.resolve({ modal: null }).run())
      assert.equal(document.querySelectorAll('.bt-settings-layer').length, 1)
      await click('.bt-settings-label', t('Account'))
      assert.ok(document.body.textContent.includes('muse-account'))
      await click('.bt-settings-label', t('Models'))
      await click('button', t('Advanced settings'))
      assert.equal(document.querySelector('.bt-dsh-section')?.textContent, 'models')
      await click('.bt-settings-label', t('Tools'))
      assert.ok([...document.querySelectorAll('.bt-anchor')].some(anchor => anchor.textContent === t('Shared capabilities')))
      assert.ok(![...document.querySelectorAll('button')].some(button => button.textContent === t('Skills/MCP')))
      await click('button', t('Open {title}', { title: 'Skill / MCP' }))
      assert.equal(ui.getSnapshot().settings, null)
      assert.equal(panel.getSnapshot(), null)
      // Advance this render's scheduled callbacks without wall-clock sleeps.
      await act(async () => {
        const tasks = [...timers]
        timers.clear()
        for (const task of tasks) task()
      })
      assert.equal(panel.getSnapshot(), 'skill-mcp')
      assert.equal(document.querySelectorAll('.bt-settings-layer').length, 0)
      await act(async () => panel.set(null))
    }
  } finally {
    if (root) await act(async () => root.unmount())
    installed?.dispose()
    stopLocale?.()
    window.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  }
})

// Settings in Agent mode carries DS Bot's own rules only: the DSH page around it keeps its look.
const styles = load(await bundle("export { botOwnCss, SHELL_CSS } from './src/client/styles.js'"))

test('the Agent-mode sheet keeps DS Bot\'s own rules and drops the shell overrides', () => {
  const css = `body{--bt-ink:#111;-webkit-tap-highlight-color:transparent}
[class*="_footArea"]{display:grid}
.bt-row,[class*="_trigger"] span{color:red}
@media (max-width:600px){.bt-a{gap:2px}[class*="_x"]{gap:0}}
@keyframes bt-spin{to{rotate:1turn}}
body[data-bt-motion=lively] .bt-mark{animation:none}`
  const own = styles.botOwnCss(css)
  assert.match(own, /^body\{--bt-ink:#111\}$/m)
  assert.doesNotMatch(own, /class\*=|tap-highlight/)
  assert.match(own, /^\.bt-row\{color:red\}$/m)
  assert.match(own, /@media \(max-width:600px\)\{\.bt-a\{gap:2px\}\n\}/)
  assert.match(own, /@keyframes bt-spin/)
  assert.match(own, /body\[data-bt-motion=lively\] \.bt-mark\{animation:none\}/)
  const shellOwn = styles.botOwnCss(styles.SHELL_CSS)
  assert.doesNotMatch(shellOwn, /class\*=/)
  assert.match(shellOwn, /\.bt-settings-nav\{/)
  assert.match(shellOwn, /body\[data-ds-dark-theme\]\{[^}]*--bt-im-telegram:/)
})

test('an onboarding step receives a closer that shuts an open Settings dialog once its own dialog shows', async () => {
  // An open Settings dialog is portaled to the document body.
  const withBody = load(await bundle("export * from './src/client/settings-shell.js'"), { document: { body: {} } })
  const draw = (settings) => {
    const owners = [], closed = []
    const pick = value => fn => fn(value)
    withBody.SettingsShell({
      wide: true, renderSlot: (name, owner) => { if (name === 'settings.onboarding') owners.push(owner); return null },
      actions: { closeSettings() { closed.push(true) }, openSettings() {} },
      useUi: pick({ settings }), useRoster: pick(roster), useUpdate: pick({}), useSessions: pick({}),
      useSections: pick([]), useGeneralItems: pick([]), useOnboardingSteps: pick([{ id: 'muse-account' }]), useOnboardingRequest: pick('muse-account'),
      useConnectionState: pick('connected'), useDesktopUpdate: pick({}), useSettingsShortcut: pick(undefined), useSkillPanelLabel: pick(null),
      reconnect() {}, openDesktopUpdate() {}, openOnboarding() {}, finishOnboarding() {}, holdSeat() {},
    })
    assert.equal(owners.length, 1)
    assert.equal(typeof owners[0].onVisible, 'function')
    owners[0].onVisible()
    return closed.length
  }
  assert.equal(draw({ page: 'general', id: null }), 1)
  assert.equal(draw(null), 0)
})
