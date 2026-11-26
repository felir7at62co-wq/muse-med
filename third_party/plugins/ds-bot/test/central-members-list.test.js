import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

// The company members list, bundled once and drawn with a stand-in React: state and ref
// slots persist across renders and effects run after each one, so a test opens the list and
// receives the roster the way the sidebar does. Child components stay undrawn elements, and
// timers are kept for the test to fire.
const { outputFiles } = await build({
  stdin: { contents: "export { CentralMembers, matchMembers } from './src/client/central-members.js'", resolveDir: fileURLToPath(new URL('..', import.meta.url)) },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent', external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})
const slots = []
const effects = []
const timers = []
let cursor = 0
const react = {
  createElement: (type, props, ...children) => ({ type, props: { ...props, children } }), Fragment: Symbol('Fragment'),
  useState(initial) {
    const slot = slots[cursor++] ??= { value: typeof initial === 'function' ? initial() : initial }
    return [slot.value, (next) => { slot.value = typeof next === 'function' ? next(slot.value) : next }]
  },
  useEffect(run, deps) {
    const index = cursor++
    if (slots[index] && deps.every((dep, at) => Object.is(dep, slots[index].deps[at]))) return
    slots[index] = { deps }
    effects.push(run)
  },
  useRef: current => (slots[cursor++] ??= { current }),
  useLayoutEffect() {}, useCallback: fn => fn, useMemo: make => make(), useId: () => 'id',
  useSyncExternalStore: (_subscribe, get) => get(), createContext: value => ({ Provider: 'Provider', value }), useContext: context => context.value,
  memo: component => component, forwardRef: render => render,
}
const members = Array.from({ length: 60 }, (_, index) => ({ id: `member-${index}`, name: `Member ${index}`, revision: 1, disabled: false, own: index === 0, admin: index === 0,
  groups: index % 2 === 0 ? [{ name: 'Writers', description: '' }] : [] }))
const requests = []
const module = { exports: {} }
runInNewContext(outputFiles[0].text, { module, exports: module.exports, Intl, AbortController, Promise, Proxy,
  setTimeout: (run, ms) => timers.push({ run, ms }), clearTimeout() {},
  window: { innerWidth: 1280, matchMedia: () => ({ matches: false }), addEventListener() {} }, document: {}, navigator: {},
  requestAnimationFrame: () => 0, cancelAnimationFrame() {},
  fetch: async (path, options) => { requests.push(JSON.parse(options.body).action); return { ok: true, json: async () => ({ members }) } },
  require: name => (name === 'react' ? react : name === 'react-dom' ? { createPortal: node => node } : new Proxy({}, { get: (_, key) => key })) })
const { CentralMembers, matchMembers } = module.exports

// A fresh list in the sidebar: `ui` is the interface state it reads, `cleared` the picks it reported done.
function mount(ui = {}) {
  slots.length = 0
  effects.length = 0
  timers.length = 0
  requests.length = 0
  const cleared = []
  const props = { useUi: pick => pick(ui), actions: { clearMemberFocus: token => { cleared.push(token); if (ui.memberFocus?.token === token) ui.memberFocus = null } } }
  const render = () => { cursor = 0; return CentralMembers(props) }
  // Renders until no effect is left waiting, letting each fetch answer in between.
  const draw = async () => {
    for (let round = 0; round < 6; round += 1) {
      render()
      if (effects.length === 0) break
      for (const run of effects.splice(0)) run()
      await new Promise(resolve => setTimeout(resolve, 0))
    }
    return render()
  }
  return { draw, cleared }
}
const flat = (node, out = []) => {
  if (Array.isArray(node)) for (const child of node) flat(child, out)
  else if (node && typeof node === 'object') { out.push(node); flat(node.props?.children, out) }
  return out
}
const rowsOf = tree => flat(tree).filter(node => node.props?.className === 'bt-central-row')
const buttonOf = (tree, label) => flat(tree).find(node => node.type === 'button' && [node.props.children].flat(Infinity).includes(label))
const nameOf = row => flat(row).find(node => node.props?.className === 'bt-row-title').props.children[0]

test('the open members list shows people a page at a time and carries no search field of its own', async () => {
  const { draw } = mount()
  const closed = await draw()
  assert.equal(rowsOf(closed).length, 0)
  assert.deepEqual(requests, [])
  buttonOf(closed, 'Company members').props.onClick()
  const open = await draw()
  assert.deepEqual(requests, ['list'])
  assert.equal(rowsOf(open).length, 24)
  // The sidebar's top row already opens search; the list adds no second field.
  assert.deepEqual(flat(open).filter(node => node.type === 'input'), [])
  buttonOf(open, 'Show more members').props.onClick()
  assert.equal(rowsOf(await draw()).length, 48)
  buttonOf(await draw(), 'Show more members').props.onClick()
  const all = await draw()
  assert.equal(rowsOf(all).length, 60)
  assert.equal(buttonOf(all, 'Show more members'), undefined)
})

test('a search lists the members whose name or group holds what was typed, and nobody before that', () => {
  assert.equal(matchMembers(members, '').length, 0)
  assert.deepEqual(Array.from(matchMembers(members, 'member 17'), member => member.id), ['member-17'])
  // A group's name finds its people, up to the 30 one search lists.
  const writers = matchMembers(members, 'writers')
  assert.equal(writers.length, 30)
  assert.ok(writers.every(member => member.groups[0].name === 'Writers'))
  assert.equal(matchMembers(members, 'nobody').length, 0)
})

test('a member picked in the top search opens the list on their row and marks it for a moment', async () => {
  const token = Date.now()
  const ui = { memberFocus: { id: 'member-30', token } }
  const { draw, cleared } = mount(ui)
  const open = await draw()
  assert.equal(buttonOf(open, 'Company members').props['aria-expanded'], true)
  // The member sits on the second page, so the list pages down to them.
  assert.equal(rowsOf(open).length, 48)
  const marked = rowsOf(open).filter(row => row.props['data-found'])
  assert.deepEqual(marked.map(nameOf), ['Member 30'])
  assert.deepEqual(cleared, [token])
  assert.deepEqual(timers.map(timer => timer.ms), [2000])
  timers[0].run()
  assert.deepEqual(rowsOf(await draw()).filter(row => row.props['data-found']), [])
})

test('a picked member the roster no longer holds opens the list and marks nothing', async () => {
  const token = Date.now()
  const { draw, cleared } = mount({ memberFocus: { id: 'gone', token } })
  const open = await draw()
  assert.equal(rowsOf(open).length, 24)
  assert.deepEqual(rowsOf(open).filter(row => row.props['data-found']), [])
  assert.deepEqual(cleared, [token])
})

// The list is off screen while a panel folds the column to its rail. A pick made then
// must not open the list minutes later, when the column happens to widen again.
test('a pick the list first meets long after it was made is dropped without opening the list', async () => {
  const token = Date.now() - 60000
  const { draw, cleared } = mount({ memberFocus: { id: 'member-30', token } })
  const closed = await draw()
  assert.equal(buttonOf(closed, 'Company members').props['aria-expanded'], false)
  assert.equal(rowsOf(closed).length, 0)
  assert.deepEqual(requests, [])
  assert.deepEqual(cleared, [token])
})
