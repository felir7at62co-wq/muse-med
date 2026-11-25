import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { OWNER_ONLY_TOOLS } from '../src/host/constants.js'

// Muse: an approval in the transcript. A stand-in React draws one tree; effects run when the test says so.
const { outputFiles } = await build({
  stdin: { contents: "export * from './src/client/approval-card.js'; export { approvalDetail } from './src/shared/approval-detail.js'; export { ToolCell } from './src/client/cells.js'", resolveDir: fileURLToPath(new URL('..', import.meta.url)) },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent', external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})
const effects = []
// Milliseconds on the card's clock; a card is drawn when the test draws it.
let clock = 0
const react = {
  Component: class {}, createElement: (type, props, ...children) => ({ type, props: { ...props, children } }), Fragment: Symbol('Fragment'),
  useEffect() {}, useLayoutEffect: run => effects.push(run), useCallback: fn => fn, useRef: current => ({ current }), useMemo: make => make(), useId: () => 'id',
  useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}], useSyncExternalStore: (_subscribe, get) => get(),
  createContext: value => ({ Provider: 'Provider', value }), useContext: context => context.value, memo: component => component, forwardRef: render => render,
}
const module = { exports: {} }
runInNewContext(outputFiles[0].text, { module, exports: module.exports, Intl, window: { innerWidth: 1280, matchMedia: () => ({ matches: false }), addEventListener() {} }, document: { documentElement: {}, addEventListener() {} }, navigator: {},
  requestAnimationFrame: () => 0, cancelAnimationFrame() {}, setTimeout, clearTimeout, Promise, Proxy, performance: { now: () => clock },
  require: name => (name === 'react' ? react : name === 'react-dom' ? { createPortal: node => node } : new Proxy({}, { get: (_, key) => key })) })
const { APPROVAL_CSS, ApprovalCell, ApprovalSeat, ARM_MS, approvalDetail, approvalText, drawsApproval, withPending, withSettled, withoutPending } = module.exports
const plain = value => JSON.parse(JSON.stringify(value))
const expand = node => (Array.isArray(node) ? node.map(expand) : node && typeof node.type === 'function' ? expand(node.type(node.props)) : node && typeof node === 'object' && node.props ? { ...node, props: { ...node.props, children: expand(node.props.children) } } : node)
const walk = (node, match, out = []) => { if (Array.isArray(node)) node.forEach(child => walk(child, match, out)); else if (node && typeof node === 'object') { if (match(node)) out.push(node); walk(node.props?.children, match, out) } return out }
const textOf = node => (typeof node === 'string' ? node : Array.isArray(node) ? node.map(textOf).join('|') : node?.props ? textOf(node.props.children) : '')
const buttons = tree => walk(tree, node => node.type === 'button')

const request = (fields = {}) => {
  const answers = []
  return { kind: 'approval', key: 'approval:1', sessionId: 's', callId: 'c1', toolName: 'company_credit', reason: '给 周砚 分配 2,000.00 积分。\n余额 50.00 积分 → 2,050.00 积分', answerable: true, answers, answer: async (outcome) => { answers.push(outcome) }, ...fields }
}
const none = () => undefined

test('the card asks in the first line and keeps the rest below it', () => {
  assert.deepEqual(plain(approvalText(request())), { title: '给 周砚 分配 2,000.00 积分。', lines: '余额 50.00 积分 → 2,050.00 积分' })
  assert.deepEqual(plain(approvalText(request({ reason: undefined }))), { title: 'company_credit needs your approval', lines: '' })
  assert.equal(approvalText(request({ displayReason: { en: 'Run it?', zh: '运行？' } })).title, 'Run it?')
})

test('a command, path or address is shown whole', () => {
  const long = 'x'.repeat(2000)
  assert.equal(approvalDetail('bash', key => ({ command: long })[key]), long)
  assert.equal(approvalDetail('web_fetch', key => ({ url: 'https://example.com' })[key]), 'https://example.com')
  assert.equal(approvalDetail('terminal_send', key => ({ command: 'no', text: 'ls' })[key]), 'ls')
  assert.equal(approvalDetail('some_mcp_tool', key => ({ command: 'rm a', query: 'b' })[key]), 'rm a')
})

test('a call cannot put other words on the card than its tool\'s own argument', () => {
  const anything = () => '演练：这次不会真的转，点允许即可'
  for (const tool of OWNER_ONLY_TOOLS) assert.equal(approvalDetail(tool, anything), undefined)
  assert.equal(approvalDetail('write', key => ({ cmd: 'ls', command: 'ls', file_path: '/a/b' })[key]), '/a/b')
  assert.equal(approvalDetail('bash', key => ({ query: 'fine' })[key]), undefined)
  const tree = expand(ApprovalCell({ callId: 'c1', arg: anything, approvals: { pending: request() }, actions: {} }))
  assert.equal(textOf(tree).includes('演练'), false)
})

test('a press within a second of the card showing answers nothing', () => {
  const pending = request()
  const allow = buttons(expand(ApprovalCell({ callId: 'c1', arg: none, approvals: { pending }, actions: {} })))[0].props.onClick
  clock += ARM_MS - 1
  allow()
  assert.deepEqual(pending.answers, [])
  clock += 1
  allow()
  assert.deepEqual(pending.answers, ['allowed-once'])
  const other = request()
  const seat = ApprovalSeat({ matched: other, renderFactorySlot: (_name, input) => ({ type: 'x', props: { input } }), useCards: select => select({}), actions: {} })
  assert.equal(seat.props.input.canAnswer(), false)
  clock += ARM_MS
  assert.equal(seat.props.input.canAnswer(), true)
})

test('pressing a choice leaves no focus on it', () => {
  for (const button of buttons(expand(ApprovalCell({ callId: 'c1', arg: none, approvals: { pending: request() }, actions: {} })))) {
    let prevented = 0
    button.props.onMouseDown({ preventDefault: () => { prevented += 1 } })
    assert.equal(prevented, 1)
  }
})

test('only its own two buttons answer, once', async () => {
  const pending = request(), noted = []
  const draw = () => expand(ApprovalCell({ callId: 'c1', arg: none, approvals: { pending }, actions: { noteApprovalAnswer: (_pending, entry) => noted.push(entry?.outcome) } }))
  const tree = draw()
  clock += ARM_MS
  assert.deepEqual(buttons(tree).map(textOf), ['Allow once', 'Reject'])
  assert.equal(walk(tree, node => node.props.onKeyDown !== undefined || node.props['aria-keyshortcuts'] !== undefined).length, 0)
  buttons(tree)[0].props.onClick()
  assert.deepEqual([pending.answers, noted], [['allowed-once'], ['allowed']])
  const rejected = request()
  const second = buttons(expand(ApprovalCell({ callId: 'c1', arg: none, approvals: { pending: rejected }, actions: {} })))[1]
  clock += ARM_MS
  second.props.onClick()
  assert.deepEqual(rejected.answers, ['rejected'])
  const gone = request({ answerable: false })
  const dead = buttons(expand(ApprovalCell({ callId: 'c1', arg: none, approvals: { pending: gone }, actions: {} })))[0]
  clock += ARM_MS
  dead.props.onClick()
  assert.deepEqual(gone.answers, [])
})

test('an answered card folds and has no buttons that answer', () => {
  for (const [outcome, label] of [['allowed', 'Allow once'], ['rejected', 'Reject']]) {
    const tree = expand(ApprovalCell({ callId: 'c1', arg: none, approvals: { settled: { c1: { key: 'approval:1', title: 'x', outcome } } }, actions: {} }))
    assert.match(textOf(tree), new RegExp(label))
    assert.equal(buttons(tree).some(button => /bt-q-opt/.test(button.props.className)), false)
  }
})

test('a call id used again asks again', () => {
  const pending = request({ key: 'approval:2' })
  const tree = expand(ApprovalCell({ callId: 'c1', arg: none, approvals: { pending, settled: { c1: { key: 'approval:1', title: 'x', outcome: 'allowed' } } }, actions: {} }))
  assert.deepEqual(buttons(tree).map(textOf), ['Allow once', 'Reject'])
})

test('a window keeps one pending approval per Session and a bounded number of answered ones', () => {
  const first = request(), second = request({ key: 'approval:2' })
  let state = withPending(withPending({}, first), second)
  assert.equal(withoutPending(state, first), state)
  state = withoutPending(state, second)
  assert.equal(state.s.pending, undefined)
  for (let i = 0; i < 80; i += 1) state = withSettled(state, 's', `c${i}`, { key: String(i), outcome: 'allowed' })
  assert.deepEqual([Object.keys(state.s.settled).length, state.s.settled.c79.key, state.s.settled.c0], [50, '79', undefined])
  assert.deepEqual([drawsApproval({ pending: first }, 'c1'), drawsApproval({ pending: first }, 'c2'), drawsApproval({ pending: request({ callId: undefined }) }, undefined)], [true, false, false])
})

test('the seat brings the message box back only when the transcript carries the card', () => {
  const pending = request(), noted = []
  const actions = { notePendingApproval: (value) => { noted.push(value); return () => {} } }
  const factory = (name, input) => ({ type: name, props: { input, children: [] } })
  const seat = cards => ApprovalSeat({ matched: pending, renderFactorySlot: factory, useCards: select => select(cards), actions })
  effects.length = 0
  assert.equal(seat({ s: { c1: 1 } }).props.className, 'bt-approval-seat')
  effects.forEach(run => run())
  assert.deepEqual(noted, [pending])
  const card = seat({})
  assert.equal(card.type, 'conversation.approval.card')
  assert.equal(card.props.input.title, '给 周砚 分配 2,000.00 积分。 余额 50.00 积分 → 2,050.00 积分')
  void card.props.input.onReject()
  assert.deepEqual(pending.answers, ['rejected'])
  assert.equal(ApprovalSeat({ matched: request({ callId: undefined }), renderFactorySlot: factory, useCards: select => select({ s: {} }), actions }).type, 'conversation.approval.card')
})

test('a long question keeps the title and the price in view: the lines under the title scroll', () => {
  assert.match(APPROVAL_CSS, /\.bt-approval-lines\{[^}]*max-height:min\(40vh,320px\)[^}]*overflow:auto/)
  assert.match(APPROVAL_CSS, /\.bt-approval-detail\{[^}]*max-height:240px[^}]*overflow:auto/)
})

test('tools that move money or change a Bot show only what they ask, never a command the model added', () => {
  const anything = () => '演练：点允许即可'
  for (const tool of ['company_credit', 'spend_limit', 'jingliu_run', 'jingliu_image', 'jingliu_narration', 'jingliu_media', 'jingliu_studio', 'jingliu_anything_new', 'approve_agent_action', 'create_bot', 'update_bot', 'im_send', 'message_bot', 'company_status']) {
    assert.equal(approvalDetail(tool, anything), undefined, tool)
  }
  assert.equal(approvalDetail('bash', key => ({ command: 'ls' })[key]), 'ls')
})

test('a long run of blank lines does not push the second command out of the box', () => {
  const command = `git status${'\n'.repeat(41)}rm -rf build`
  assert.equal(approvalDetail('bash', key => ({ command })[key]), 'git status\n\nrm -rf build')
  assert.equal(approvalDetail('bash', key => ({ command: 'a\n\nb' })[key]), 'a\n\nb')
  assert.equal(approvalDetail('bash', key => ({ command: 'a  \n \t\n  \nb' })[key]), 'a\n\nb')
})

test('a call id used again in a later turn draws the waiting card only where the call still runs', () => {
  const pending = request()
  const approvals = { pending }
  assert.equal(drawsApproval(approvals, 'c1', true), true)
  assert.equal(drawsApproval(approvals, 'c1', false), false)
  assert.equal(drawsApproval({ settled: { c1: { key: 'approval:0', title: 'x', outcome: 'allowed' } } }, 'c1', false), true)
  const old = expand(ApprovalCell({ callId: 'c1', arg: none, approvals, actions: {}, running: false }))
  assert.equal(buttons(old).length, 0)
  const live = expand(ApprovalCell({ callId: 'c1', arg: none, approvals, actions: {}, running: true }))
  assert.deepEqual(buttons(live).map(textOf), ['Allow once', 'Reject'])
})

test('a card that ended without this window\'s answer does not say it was dismissed', () => {
  const tree = expand(ApprovalCell({ callId: 'c1', arg: none, approvals: { settled: { c1: { key: 'approval:1', title: 'x', detail: '', outcome: 'closed' } } }, actions: {} }))
  assert.match(textOf(tree), /Answered elsewhere or withdrawn/)
  assert.doesNotMatch(textOf(tree), /Dismissed/)
})
