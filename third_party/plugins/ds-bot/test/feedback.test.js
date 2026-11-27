import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../src/client/feedback.js', import.meta.url))],
  bundle: true, format: 'cjs', platform: 'node', write: false,
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})
const ISSUES = 'https://github.com/Fei2411/DS-Bot/issues/new'

// Settings → Feedback in a window whose `open` is `open`, with every state change kept.
function page(window, globals = {}) {
  const notes = []
  const react = {
  createContext: (initial) => { const ctx = { value: initial }; ctx.Provider = ({ value, children }) => { ctx.value = value; return children }; return ctx },
  useContext: ctx => ctx.value,
  useMemo: make => make(),
  useCallback: fn => fn,
  useId: () => 'dv-id',
  useSyncExternalStore: (subscribe, getSnapshot) => getSnapshot(),
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
    Fragment: 'fragment',
    useState: initial => [initial, (next) => { if (typeof next === 'string') notes.push(next) }],
    useEffect: () => {},
    useRef: current => ({ current }),
    useLayoutEffect: () => {},
  }
  const module = { exports: {} }
  runInNewContext(bundle.outputFiles[0].text, {
    module, exports: module.exports, window, URL, URLSearchParams, setTimeout, clearTimeout, ...globals,
    navigator: { clipboard: { writeText: () => Promise.resolve() } },
    require: (name) => {
      if (name === 'react') return react
      if (name === 'react-dom' || name === '@deepseek-ai/dsh-client-ui-primitives') return {}
      throw new Error(`no platform module ${name}`)
    },
  })
  const actions = { diagnostics: async () => ({ markdown: '| DS Bot | 0.1.6 |', issuesUrl: ISSUES, entries: [], total: 0 }) }
  let pending
  const run = (promise) => { pending = promise; return promise }
  const tree = module.exports.FeedbackPage({ actions, run, Section: 'section', Row: 'row' })
  const find = node => (Array.isArray(node) ? node.flatMap(find) : node && typeof node === 'object' ? [...(node.props?.className === 'bt-fb-primary' ? [node] : []), ...find(node.children)] : [])
  return {
    notes,
    tree,
    report: async () => {
      find(tree)[0].props.onClick()
      await pending
    },
  }
}

// Muse: problems go to the product's own suggestion box, whose address the account plugin
// publishes on the page; the page has no GitHub issue button.
const nodes = (node, pick) => (Array.isArray(node) ? node.flatMap(one => nodes(one, pick))
  : node && typeof node === 'object' ? [...(pick(node) ? [node] : []), ...nodes(node.children, pick)] : [])

test('the suggestion box opens the published feedback address, and nothing reports on GitHub', () => {
  const address = 'https://feedback.test/box'
  const { tree } = page({ open: () => null }, { __MUSE_FEEDBACK_CONFIG__: { feedbackUrl: address } })
  const [row] = nodes(tree, node => node.props?.label === 'Suggestion box')
  const [link] = nodes(row?.children ?? [], node => node.type === 'a')
  assert.equal(link.props.href, address)
  assert.equal(link.props.rel, 'noopener noreferrer')
  assert.equal(nodes(tree, node => node.type === 'button' && /GitHub/.test(String(node.children[0]))).length, 0)
})

test('without a published https or loopback address there is no suggestion box', () => {
  for (const globals of [{}, { __MUSE_FEEDBACK_CONFIG__: { feedbackUrl: 'http://feedback.test/box' } }, { __MUSE_FEEDBACK_CONFIG__: { feedbackUrl: 'javascript:alert(1)' } }]) {
    const { tree } = page({ open: () => null }, globals)
    assert.equal(nodes(tree, node => node.props?.label === 'Suggestion box').length, 0)
  }
  const { tree } = page({ open: () => null }, { __MUSE_FEEDBACK_CONFIG__: { feedbackUrl: 'http://127.0.0.1:8080/feedback' } })
  assert.equal(nodes(tree, node => node.props?.label === 'Suggestion box').length, 1)
})

// The failure toast with React reduced to element trees.
function toastModule() {
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
    Fragment: 'fragment', useState: initial => [initial, () => {}], useEffect: () => {}, useRef: current => ({ current }), useLayoutEffect: () => {},
    useMemo: make => make(), useCallback: fn => fn, createContext: value => ({ value }), useContext: ctx => ctx.value, useId: () => 'dv-id',
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  }
  const module = { exports: {} }
  runInNewContext(bundle.outputFiles[0].text, {
    module, exports: module.exports, window: {}, URL, URLSearchParams, setTimeout, clearTimeout, navigator: {},
    require: name => (name === 'react' ? react : {}),
  })
  return module.exports
}

test('the expired sign-in toast opens the account page, and other failures open the problem report', () => {
  const { ErrorToast } = toastModule()
  const press = (toast) => {
    const opened = [], dismissed = []
    const tree = ErrorToast({ useUi: select => select({ toast }), actions: { openSettings: page => opened.push(page), dismissToast: token => dismissed.push(token) } })
    const [link] = nodes(tree, node => node.props?.className === 'bt-toast-link')
    link.props.onClick()
    return { label: link.children[0], opened, dismissed }
  }
  assert.deepEqual(press({ text: 'Your sign-in expired. Sign in again.', token: 1, target: 'account' }), { label: 'Sign in', opened: ['account'], dismissed: [1] })
  assert.deepEqual(press({ text: 'Model failed', token: 2 }), { label: 'Details', opened: ['feedback'], dismissed: [2] })
})

test('an expired Muse sign-in is announced once until a read finds it no longer expired', () => {
  const { signInExpiry: inBundle } = toastModule()
  // The bundle runs in its own realm; its objects are compared as plain data.
  const signInExpiry = (result, announced) => JSON.parse(JSON.stringify(inBundle(result, announced)))
  const expired = { ok: true, value: { state: 'signed-out', expired: true } }
  const first = signInExpiry(expired, false)
  assert.equal(first.announced, true)
  assert.deepEqual({ ...first.toast, token: 0 }, { text: 'Your sign-in expired. Sign in again.', token: 0, target: 'account' })
  assert.deepEqual(signInExpiry(expired, true), { announced: true, toast: null })
  assert.deepEqual(signInExpiry({ ok: false, error: { code: 'muse-account/gateway-unavailable' } }, true), { announced: true, toast: null })
  assert.deepEqual(signInExpiry({ ok: true, value: { state: 'signed-out' } }, true), { announced: false, toast: null })
  assert.deepEqual(signInExpiry({ ok: true, value: { state: 'signed-in', username: 'writer', verified: false } }, false), { announced: false, toast: null })
  assert.notEqual(signInExpiry(expired, false).toast, null)
})
