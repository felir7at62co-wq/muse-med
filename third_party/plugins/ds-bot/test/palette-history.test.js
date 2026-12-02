import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { indexRoster } from '../src/client/sources.js'

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../src/client/palette.js', import.meta.url))],
  bundle: true, format: 'cjs', platform: 'node', write: false,
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})
let stateSlots = []
let nextSlot = 0
const react = {
  createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
  Fragment: Symbol('Fragment'),
  useState: value => {
    const slots = stateSlots
    const index = nextSlot++
    if (!(index in slots)) slots[index] = value
    return [slots[index], next => { slots[index] = next }]
  },
  useRef: current => ({ current }),
  useEffect() {},
  useLayoutEffect() {},
}
const module = { exports: {} }
runInNewContext(bundle.outputFiles[0].text, {
  module, exports: module.exports, setTimeout: callback => { callback() },
  require: name => name === 'react' ? react : {},
})
const { CommandPalette } = module.exports
const find = (node, filter) => {
  if (Array.isArray(node)) return node.flatMap(child => find(child, filter))
  if (node === null || typeof node !== 'object') return []
  const nested = find(node.props?.children, filter)
  return filter(node) ? [node, ...nested] : nested
}

const roster = indexRoster({
  bots: [{ id: 'chief', name: 'Muse', parts: ['bot-part'] }],
  rooms: [{ id: 'room', name: 'Writers', members: ['chief'], parts: ['member-part'] }],
  agents: [{ id: 'legacy-agent', sessions: ['previous'] }],
  exchangeTurns: {},
})
const byId = Object.fromEntries([
  { id: 'previous', displayTitle: '旧剧 第一集', updatedAt: 1 },
  { id: 'older-workspace', title: '旧剧 补拍', updatedAt: 10 },
  { id: 'untitled', updatedAt: 2 },
  { id: 'archived', title: '旧剧 已归档' },
  { id: 'hidden', title: '旧剧 隐藏' },
  { id: 'bot-part', title: '旧剧 Bot 历史' },
  { id: 'member-part', title: '旧剧 群聊历史' },
  { id: 'subagent', title: '旧剧 子 Agent', origin: 'subagent' },
  { id: 'blank', title: '旧剧 空对话', blank: true },
].map(row => [row.id, row]))

function render(query, museDesktop, initialPhase = 'ready', entries = byId) {
  const calls = []
  const slots = []
  const redraw = (phase = initialPhase) => {
    stateSlots = slots
    nextSlot = 0
    const tree = CommandPalette({
      start: query, token: 1, roster,
      actions: {
        museDesktop,
        closePalette: token => calls.push(['close', token]),
        openAgentSession: id => calls.push(['open', id]),
        openAgent: id => calls.push(['agent', id]),
        openNewChat: mode => calls.push(['new', mode]),
      },
      useSessions: select => select({ ids: Object.keys(entries), byId: entries }),
      useWorkspaces: select => select({ phase, archivedSessionIds: ['archived'] }),
      useHiddenSessionIds: select => select(['hidden']),
    })
    const rows = find(tree, node => node.props?.role === 'option')
    const scopes = find(tree, node => node.type === 'button' && node.props['aria-pressed'] !== undefined)
    const [input] = find(tree, node => node.type === 'input')
    const [status] = find(tree, node => node.props?.role === 'status')
    return { tree, calls, rows, scopes, input, status, redraw }
  }
  return redraw()
}

test('desktop palette reopens existing conversations by title without creating or adopting', () => {
  const { tree, calls, rows } = render(' 旧 ', true)
  assert.deepEqual(rows.map(row => row.props['data-flip']), ['older-workspace', 'previous'])
  assert.equal(find(tree, node => node.props?.['data-flip'] === 'section:Conversation history').length, 1)
  rows[0].props.onClick()
  assert.deepEqual(calls, [['open', 'older-workspace'], ['close', 1]])
})

test('desktop palette starts a production conversation and defers history until the archive catalog is ready', () => {
  const { rows, calls } = render('', true)
  assert.ok(rows.every(row => !Object.hasOwn(byId, row.props['data-flip']) && row.props['data-flip'] !== 'legacy-agent'))
  rows.find(row => row.props['data-flip'] === 'cmd:new').props.onClick()
  assert.deepEqual(calls, [['new', 'production'], ['close', 1]])
  assert.deepEqual(render('旧', true, 'pending').rows, [])
})

test('desktop search can browse recent standalone conversations before entering a title', () => {
  const all = render('', true)
  assert.deepEqual(all.scopes.map(button => button.props.children[0]), ['All', 'Conversation history'])
  assert.deepEqual(all.scopes.map(button => button.props['aria-pressed']), [true, false])
  all.scopes[1].props.onClick()
  const recent = all.redraw()
  assert.deepEqual(recent.calls, [])
  assert.deepEqual(recent.scopes.map(button => button.props['aria-pressed']), [false, true])
  assert.deepEqual(recent.rows.map(row => row.props['data-flip']), ['older-workspace', 'untitled', 'previous'])
  assert.equal(recent.input.props['aria-activedescendant'], recent.rows[0].props.id)
  recent.input.props.onChange({ target: { value: '第一集' } })
  const filtered = recent.redraw()
  assert.deepEqual(filtered.rows.map(row => row.props['data-flip']), ['previous'])
  filtered.input.props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: false }, preventDefault() {} })
  assert.deepEqual(filtered.calls, [['open', 'previous'], ['close', 1]])
})

test('history distinguishes loading, an empty archive, and an unmatched title', () => {
  const all = render('', true, 'pending')
  all.scopes[1].props.onClick()
  const loading = all.redraw()
  assert.equal(loading.status.props.children[0], 'Loading…')
  assert.equal(loading.rows.length, 0)
  loading.input.props.onKeyDown({ key: 'ArrowDown', nativeEvent: { isComposing: false }, preventDefault() {} })
  const recent = loading.redraw('ready')
  assert.equal(recent.input.props['aria-activedescendant'], recent.rows[0].props.id)
  recent.input.props.onChange({ target: { value: 'no matching title' } })
  assert.equal(recent.redraw('ready').status.props.children[0], 'No results')
  const empty = render('', true, 'ready', {})
  empty.scopes[1].props.onClick()
  assert.equal(empty.redraw().status.props.children[0], 'No conversation history')
})

test('web palette keeps the Muse sessions entry', () => {
  const { rows, calls, scopes } = render('Muse sessions', false)
  assert.equal(scopes.length, 0)
  assert.deepEqual(rows.map(row => row.props['data-flip']), ['legacy-agent'])
  rows[0].props.onClick()
  assert.deepEqual(calls, [['agent', 'legacy-agent'], ['close', 1]])
})
