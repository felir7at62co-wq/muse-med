import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

// The company page bundled once and drawn with a stand-in React that keeps no state between renders.
const { outputFiles } = await build({
  stdin: { contents: "export { CompanyPage, roleChangeable, systemsView } from './src/client/company-page.js'; export { CompanyButton } from './src/client/sidebar.js'", resolveDir: fileURLToPath(new URL('..', import.meta.url)) },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent', external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})
const react = {
  Component: class {}, createElement: (type, props, ...children) => ({ type, props: { ...props, children } }), Fragment: Symbol('Fragment'),
  useEffect() {}, useLayoutEffect() {}, useCallback: fn => fn, useRef: current => ({ current }), useMemo: make => make(), useId: () => 'id',
  useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}], useSyncExternalStore: (_subscribe, get) => get(),
  createContext: value => ({ Provider: 'Provider', value }), useContext: context => context.value, memo: component => component, forwardRef: render => render,
}
const module = { exports: {} }
runInNewContext(outputFiles[0].text, { module, exports: module.exports, Intl, window: { innerWidth: 1280, matchMedia: () => ({ matches: false }), addEventListener() {} }, document: {}, navigator: {},
  requestAnimationFrame: () => 0, cancelAnimationFrame() {}, setTimeout, clearTimeout, Promise, Proxy,
  require: name => (name === 'react' ? react : name === 'react-dom' ? { createPortal: node => node } : new Proxy({}, { get: (_, key) => key })) })
const { CompanyPage, CompanyButton, roleChangeable, systemsView } = module.exports
const plain = value => JSON.parse(JSON.stringify(value))
const textOf = node => (typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(textOf).join('|') : node?.props ? textOf(node.props.children) : '')

const value = { exportedAt: 1, services: [
  { id: 'gateway', name: '账号网关', state: 'running', since: 'Tue 2026-11-24 17:20:11 CST', restarts: 0, version: 'r36' },
  { id: 'data-station', name: '数据站', state: 'running', since: null, restarts: 0, version: null },
  { id: 'console', name: '管理台', state: 'failed', since: null, restarts: 4, version: null },
], routes: [
  { provider: 'busy', requests: 100, people: 3, failed: 30, averageMs: 900 },
  { provider: 'few', requests: 5, people: 1, failed: 5, averageMs: null },
] }

test('the map puts the gateway apart, marks what does not work and never judges a route on a few requests', () => {
  const view = plain(systemsView(value))
  assert.equal(view.gateway.id, 'gateway')
  assert.deepEqual(view.services.map(item => [item.id, item.level]), [['data-station', 'ok'], ['console', 'bad']])
  assert.deepEqual(view.routes.map(item => [item.name, item.level]), [['busy', 'bad'], ['few', 'ok']])
})

test('the page and its button appear only for a confirmed administrator', () => {
  const Row = props => ({ type: 'row', props: { children: [props.label] } })
  const drawn = museAdmin => textOf(CompanyPage({ roster: {}, useUi: select => select({ museAdmin }), actions: {}, Section: 'section', Row: 'row' }))
  assert.equal(CompanyPage({ roster: {}, useUi: select => select({}), actions: {}, Section: 'section', Row }).props.className, 'bt-settings-form')
  assert.match(drawn({ systems: async () => ({ ok: true, value }) }), /Systems\|People\|Spend\|Generation records/)
  assert.equal(CompanyButton({ actions: {}, useUi: select => select({}) }), null)
  const opened = []
  CompanyButton({ actions: { openSettings: page => opened.push(page) }, useUi: select => select({ museAdmin: {} }) }).props.onClick()
  assert.deepEqual(opened, ['company'])
})

test('an administrator changes the role of other enabled people, never their own or the owner, and only where the gateway allows it', () => {
  const roles = { available: true, self: 'me', ownerId: 'owner', administrators: [] }
  const person = { id: 'li', disabled: false }
  assert.equal(roleChangeable(person, roles), true)
  assert.equal(roleChangeable({ id: 'me', disabled: false }, roles), false)
  assert.equal(roleChangeable({ id: 'owner', disabled: false }, roles), false)
  assert.equal(roleChangeable({ id: 'li', disabled: true }, roles), false)
  assert.equal(roleChangeable(person, { ...roles, available: false }), false)
  assert.equal(roleChangeable(person, null), false)
})
