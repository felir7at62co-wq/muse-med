import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

// The company members list, bundled once and drawn with a stand-in React: state slots persist
// across renders and effects run after each one, so a test opens the list and receives the
// roster the way the sidebar does. Child components stay undrawn elements.
const { outputFiles } = await build({
  stdin: { contents: "export { CentralMembers } from './src/client/central-members.js'", resolveDir: fileURLToPath(new URL('..', import.meta.url)) },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent', external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})
const slots = []
const effects = []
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
  useLayoutEffect() {}, useRef: current => ({ current }), useCallback: fn => fn, useMemo: make => make(), useId: () => 'id',
  useSyncExternalStore: (_subscribe, get) => get(), createContext: value => ({ Provider: 'Provider', value }), useContext: context => context.value,
  memo: component => component, forwardRef: render => render,
}
const members = Array.from({ length: 30 }, (_, index) => ({ id: `member-${index}`, name: `Member ${index}`, revision: 1, disabled: false, own: index === 0, admin: index === 0, groups: [] }))
const requests = []
const module = { exports: {} }
runInNewContext(outputFiles[0].text, { module, exports: module.exports, Intl, AbortController, Promise, Proxy, setTimeout, clearTimeout,
  window: { innerWidth: 1280, matchMedia: () => ({ matches: false }), addEventListener() {} }, document: {}, navigator: {},
  requestAnimationFrame: () => 0, cancelAnimationFrame() {},
  fetch: async (path, options) => { requests.push(JSON.parse(options.body).action); return { ok: true, json: async () => ({ members }) } },
  require: name => (name === 'react' ? react : name === 'react-dom' ? { createPortal: node => node } : new Proxy({}, { get: (_, key) => key })) })
const { CentralMembers } = module.exports

// One render, its effects, and the render that follows what they fetched.
async function draw() {
  cursor = 0
  CentralMembers()
  for (const run of effects.splice(0)) run()
  await new Promise(resolve => setTimeout(resolve, 0))
  cursor = 0
  return CentralMembers()
}
const flat = (node, out = []) => {
  if (Array.isArray(node)) for (const child of node) flat(child, out)
  else if (node && typeof node === 'object') { out.push(node); flat(node.props?.children, out) }
  return out
}
const rowsOf = tree => flat(tree).filter(node => node.props?.className === 'bt-central-row')
const buttonOf = (tree, label) => flat(tree).find(node => node.type === 'button' && [node.props.children].flat(Infinity).includes(label))

test('the open members list shows people a page at a time and carries no search field of its own', async () => {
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
  const all = await draw()
  assert.equal(rowsOf(all).length, 30)
  assert.equal(buttonOf(all, 'Show more members'), undefined)
})
