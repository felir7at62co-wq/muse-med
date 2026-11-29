import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { test } from 'node:test'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/client/kept-private.js', import.meta.url))],
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})
// State survives between renders, as in a mounted component; effects never run.
let slots = []
let index = 0
const react = {
  createElement: (type, props, ...children) => ({ type, props: { ...props, children: children.flat(Infinity) } }),
  useState: (initial) => {
    const at = index
    index += 1
    slots[at] ??= { value: initial }
    return [slots[at].value, (next) => { slots[at].value = next }]
  },
  useRef: (initial) => {
    const at = `ref${index}`
    index += 1
    slots[at] ??= { value: initial }
    return slots[at]
  },
  useEffect() {},
}
// The question a press turns into takes no click for a moment: the clock is the test's.
let now = 10_000
const clock = { now: () => now }
const module = { exports: {} }
runInNewContext(outputFiles[0].text, {
  module, exports: module.exports, require: name => (name === 'react' ? react : {}),
  Date: Object.assign(class extends Date {}, { now: () => clock.now() }),
})
const { KeptPrivateSection } = module.exports

function walk(node, found = []) {
  if (Array.isArray(node)) { for (const child of node) walk(child, found); return found }
  if (node === null || node === undefined || typeof node !== 'object') return found
  found.push(node)
  walk(node.props?.children, found)
  return found
}

function mount(privateArchives) {
  slots = []
  now = 10_000
  const released = []
  const props = {
    roster: { privateArchives }, actions: { releasePrivate: (id) => { released.push(id); return Promise.resolve() } },
    run: fn => fn, Section: 'Section', Row: 'Row',
  }
  const render = () => {
    index = 0
    return KeptPrivateSection(props)
  }
  return { released, render, nodes: () => walk(render()) }
}

test('nothing is listed while no private Bot has been deleted', () => {
  assert.equal(mount([]).render(), null)
  assert.equal(mount(undefined).render(), null)
})

test('each kept place is listed and is lifted by a second click', () => {
  const { released, nodes } = mount([{ id: 'x', name: 'Diary', workDir: '/diary' }, { id: 'y', name: 'Ledger' }])
  const shown = nodes()
  assert.equal(shown.find(node => node.type === 'Section').props.title, 'Closed after deletion · 2')
  const rows = shown.filter(node => node.type === 'Row')
  assert.deepEqual(rows.map(row => [row.props.label, row.props.hint]), [['Diary', '/diary'], ['Ledger', undefined]])

  shown.filter(node => node.type === 'button')[0].props.onClick({ detail: 1 })
  assert.deepEqual(released, [])
  const asked = nodes()
  assert.match(asked.filter(node => node.type === 'Row')[0].props.hint, /Click again to remove/)
  // Asking about one entry leaves the other as it was.
  assert.equal(asked.filter(node => node.type === 'Row')[1].props.hint, undefined)

  now += 400
  asked.filter(node => node.type === 'button')[0].props.onClick({ detail: 1 })
  assert.deepEqual(released, ['x'])
  assert.equal(nodes().filter(node => node.type === 'Row')[0].props.hint, '/diary')
})

test('a click on another entry moves the question to it instead of lifting the first', () => {
  const { released, nodes } = mount([{ id: 'x', name: 'Diary' }, { id: 'y', name: 'Ledger' }])
  nodes().filter(node => node.type === 'button')[0].props.onClick({ detail: 1 })
  nodes().filter(node => node.type === 'button')[1].props.onClick({ detail: 1 })
  assert.deepEqual(released, [])
  now += 400
  nodes().filter(node => node.type === 'button')[1].props.onClick({ detail: 1 })
  assert.deepEqual(released, ['y'])
})

test('a double click on Remove protection asks without lifting the protection', () => {
  const { released, nodes } = mount([{ id: 'x', name: 'Diary' }, { id: 'y', name: 'Ledger' }])
  const button = () => nodes().filter(node => node.type === 'button')[0]
  // The first press asks; the second click of the same double-click does not answer it.
  button().props.onClick({ detail: 1 })
  button().props.onClick({ detail: 2 })
  assert.deepEqual(released, [])
  // A press that lands at once after the question appeared does not answer it either.
  button().props.onClick({ detail: 1 })
  assert.deepEqual(released, [])
  assert.match(nodes().filter(node => node.type === 'Row')[0].props.hint, /Click again to remove/)
  // The same press a moment later does answer it.
  now += 400
  button().props.onClick({ detail: 1 })
  assert.deepEqual(released, ['x'])
})

// A key held down keeps pressing the button it asked from: its repeats never answer, and only
// the key pressed again does.
test('a held Enter on Remove protection asks once and never lifts it; pressed again, it does', () => {
  const { released, nodes } = mount([{ id: 'x', name: 'Diary' }])
  const button = () => nodes().filter(node => node.type === 'button')[0]
  let cancelled = 0
  const enter = repeat => ({ key: 'Enter', repeat, preventDefault: () => { cancelled += 1 } })
  button().props.onKeyDown(enter(false))
  button().props.onClick({ detail: 0 })
  assert.match(nodes().filter(node => node.type === 'Row')[0].props.hint, /Click again to remove/)
  // Held for a second, it repeats about every 50 ms, long past the moment a press may answer.
  for (let step = 0; step < 20; step += 1) {
    now += 50
    button().props.onKeyDown(enter(true))
    // A repeat whose press still got through does not answer either.
    button().props.onClick({ detail: 0 })
  }
  assert.deepEqual(released, [])
  assert.equal(cancelled, 20, 'each repeat of Enter is cancelled')
  button().props.onKeyUp({ key: 'Enter' })
  button().props.onKeyDown(enter(false))
  button().props.onClick({ detail: 0 })
  assert.deepEqual(released, ['x'])
})

test('a held Space is not cancelled, and a key the button never saw released does not hold back a click', () => {
  const { released, nodes } = mount([{ id: 'x', name: 'Diary' }])
  const button = () => nodes().filter(node => node.type === 'button')[0]
  let cancelled = 0
  button().props.onClick({ detail: 1 })
  // Space presses on release, so its repeats are left alone; they still mark the key as held.
  button().props.onKeyDown({ key: ' ', repeat: true, preventDefault: () => { cancelled += 1 } })
  assert.equal(cancelled, 0)
  now += 400
  button().props.onClick({ detail: 0 })
  assert.deepEqual(released, [], 'a press while the key is held does not answer')
  // The release went elsewhere: a mouse click still answers.
  button().props.onClick({ detail: 1 })
  assert.deepEqual(released, ['x'])
})
