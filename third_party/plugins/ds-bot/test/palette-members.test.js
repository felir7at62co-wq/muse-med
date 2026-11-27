import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

// The top search, bundled once and drawn with a stand-in React: state and ref slots persist
// across renders and passive effects run after each one, so a test types a query and the
// company roster answers the way it does in the palette. Layout effects need a page and stay out.
const { outputFiles } = await build({
  stdin: { contents: "export { CommandPalette } from './src/client/palette.js'", resolveDir: fileURLToPath(new URL('..', import.meta.url)) },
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
    if (slots[index] && deps && deps.every((dep, at) => Object.is(dep, slots[index].deps?.[at]))) return
    slots[index] = { deps }
    effects.push(run)
  },
  useRef: current => (slots[cursor++] ??= { current }),
  useLayoutEffect() {}, useCallback: fn => fn, useMemo: make => make(), useId: () => 'id',
  useSyncExternalStore: (_subscribe, get) => get(), createContext: value => ({ Provider: 'Provider', value }), useContext: context => context.value,
  memo: component => component, forwardRef: render => render,
}
const members = [
  { id: 'a', name: 'Zhou Yan', revision: 1, disabled: false, own: true, admin: true, groups: [{ name: 'Writers', description: '' }] },
  { id: 'b', name: 'Lin Xiao', revision: 1, disabled: true, own: false, admin: false, groups: [{ name: 'Writers', description: '' }, { name: 'Editors', description: '' }] },
  { id: 'c', name: 'Chen Mo', revision: 1, disabled: false, own: false, admin: false, groups: [] },
]
const requests = []
let answer = async () => ({ ok: true, json: async () => ({ members }) })
const module = { exports: {} }
runInNewContext(outputFiles[0].text, { module, exports: module.exports, Intl, AbortController, Promise, Proxy, setTimeout() { return 0 }, clearTimeout() {},
  window: { innerWidth: 1280, matchMedia: () => ({ matches: false }), addEventListener() {}, removeEventListener() {} }, document: { addEventListener() {}, removeEventListener() {} }, navigator: {},
  requestAnimationFrame: () => 0, cancelAnimationFrame() {},
  fetch: (path, options) => { requests.push(JSON.parse(options.body).action); return answer() },
  require: name => (name === 'react' ? react : name === 'react-dom' ? { createPortal: node => node } : new Proxy({}, { get: (_, key) => key })) })
const { CommandPalette } = module.exports

// A palette just opened with `start` typed, in a Muse whose roster is `roster`.
function mount(start, roster) {
  slots.length = 0
  effects.length = 0
  requests.length = 0
  const revealed = []
  const props = {
    start, token: 1, useSessions: pick => pick({ ids: [], byId: {} }),
    roster: { bots: [{ id: 'writer', name: 'Writer', role: 'Zhou drafts', createdAt: 1 }], rooms: [], agents: [], byId: {}, roomsById: {}, exchangeTurns: {}, mainBotIds: [], ...roster },
    actions: { revealMember: id => revealed.push(id), closePalette() {}, reportError(error) { throw error } },
  }
  const render = () => { cursor = 0; return CommandPalette(props) }
  const draw = async () => {
    for (let round = 0; round < 6; round += 1) {
      render()
      if (effects.length === 0) break
      for (const run of effects.splice(0)) run()
      await new Promise(resolve => setTimeout(resolve, 0))
    }
    return render()
  }
  return { draw, revealed }
}
const flat = (node, out = []) => {
  if (Array.isArray(node)) for (const child of node) flat(child, out)
  else if (node && typeof node === 'object') { out.push(node); flat(node.props?.children, out) }
  return out
}
const textOf = node => flat(node).flatMap(part => [part.props?.children].flat(Infinity)).filter(child => typeof child === 'string').join(' | ')
const sectionsOf = tree => flat(tree).filter(node => node.props?.className === 'bt-palette-section').map(node => node.props.children[0])
const rowsOf = tree => flat(tree).filter(node => node.props?.className === 'bt-palette-row')
const inputOf = tree => flat(tree).find(node => node.type === 'input')
const central = { centralMembers: 'https://muse.example' }

test('the top search lists company members by name beside Bots, and a picked one shows in the sidebar', async () => {
  const { draw, revealed } = mount('zhou', central)
  const tree = await draw()
  assert.deepEqual(requests, ['list'])
  assert.deepEqual(sectionsOf(tree), ['Bots', 'Company members'])
  const member = rowsOf(tree)[1]
  assert.equal(textOf(member), 'Zhou Yan | Writers')
  member.props.onClick()
  assert.deepEqual(revealed, ['a'])
})

// Muse: Bots are the only conversations; the former 「Muse 会话」 row has no search result.
test('a search for the former Muse sessions row finds nothing', async () => {
  const agent = { id: 'a1', name: 'DSH Agent', sessions: ['s1'], createdAt: 1 }
  const tree = await mount('Muse sessions', { agents: [agent], agentsById: { a1: agent }, agentOf: { s1: 'a1' } }).draw()
  assert.deepEqual(sectionsOf(tree), [])
  assert.doesNotMatch(textOf(tree), /Muse sessions|Plain dsh session/)
})

test('a group name finds its members, with a disabled account marked', async () => {
  const tree = await mount('writers', central).draw()
  assert.deepEqual(sectionsOf(tree), ['Company members'])
  assert.deepEqual(rowsOf(tree).map(textOf), ['Zhou Yan | Writers', 'Lin Xiao | Writers · Editors | Account disabled'])
})

test('the roster is read once, when something is typed, and not while the palette only stands open', async () => {
  const opened = mount('', central)
  const tree = await opened.draw()
  assert.deepEqual(requests, [])
  assert.deepEqual(sectionsOf(tree), ['Bots', 'Commands'])
  assert.equal(inputOf(tree).props.placeholder, 'Search Bots, members, chats and messages')
  inputOf(tree).props.onChange({ target: { value: 'chen' } })
  assert.deepEqual(rowsOf(await opened.draw()).map(textOf), ['Chen Mo'])
  inputOf(await opened.draw()).props.onChange({ target: { value: 'lin' } })
  assert.deepEqual(rowsOf(await opened.draw()).map(textOf), ['Lin Xiao | Writers · Editors | Account disabled'])
  assert.deepEqual(requests, ['list'])
})

test('a Muse without the company roster searches as before and asks for no members', async () => {
  const tree = await mount('zhou', {}).draw()
  assert.deepEqual(requests, [])
  assert.deepEqual(sectionsOf(tree), ['Bots'])
  assert.equal(inputOf(tree).props.placeholder, 'Search Bots, chats and messages')
})

test('a roster that cannot be read leaves the other results in place', async () => {
  answer = async () => ({ ok: false, json: async () => ({ code: 'forbidden' }) })
  try {
    const tree = await mount('zhou', central).draw()
    assert.deepEqual(requests, ['list'])
    assert.deepEqual(sectionsOf(tree), ['Bots'])
  } finally { answer = async () => ({ ok: true, json: async () => ({ members }) }) }
})
