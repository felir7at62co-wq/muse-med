// Feedback c1267d1c: subagent runs ended 「without a complete result」 and about 50 piled up unread. A failed run now
// says why, its last step and the files it wrote; list_bots counts a Bot's failed runs; and a Bot reads every result
// that came back at once with read_subagent_results.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { install as installHandoffs } from '../src/host/handoffs.js'
import { diagnosisLine, install as installTurns } from '../src/host/turns.js'

test('the diagnosis line names why, the last step and the files written', () => {
  assert.equal(diagnosisLine({ reason: 'max-turns', last: { tool: 'write', target: 'episodes/第3集.md' }, files: ['episodes/第3集.md'], steps: true }),
    'Diagnosis: max-turns; last step: write episodes/第3集.md; files written: episodes/第3集.md.')
  assert.equal(diagnosisLine({ reason: 'ended without a closing message', files: [], steps: true }),
    'Diagnosis: ended without a closing message; last step: none; files written: none confirmed.')
  assert.equal(diagnosisLine({ reason: 'error', files: [], steps: false }),
    'Diagnosis: error; last step: unavailable; files written: unavailable.')
})

function turnsHost() {
  const listeners = new Map()
  const settled = []
  const bots = { b: { id: 'b', name: 'Writer' } }
  const rt = {
    ctx: {
      on: (name, fn) => { listeners.set(name, [...(listeners.get(name) ?? []), fn]) },
    },
    state: { exchangeTurns: {}, questions: {}, mainBotIds: ['a'] },
    isBotSession: () => true,
    roomOf: () => undefined,
    groupOwners: new Map(),
    chatOwners: new Map([['b', 'b']]),
    botOf: id => bots[id],
    selfOf: id => id,
    save: async () => {},
    deliver: async () => {},
    noteFailure() {},
    warn() {},
    switchJobs: () => [],
    userWrote() {},
    settleSubWork: (id, text, child, incomplete) => { settled.push({ id, text, child, incomplete }) },
  }
  installTurns(rt)
  const emit = (name, ...args) => (listeners.get(name) ?? []).forEach(fn => fn.call({}, ...args))
  return { rt, bots, settled, start: info => emit('subagent/start', info), end: info => emit('subagent/end', info),
    event: (id, event) => emit('session/event', { id }, event) }
}

const call = (name, args) => ({ type: 'tool-call', id: `c-${name}`, name, arguments: JSON.stringify(args) })
const assistant = (...content) => ({ role: 'assistant', content })
const assistantEvent = message => ({ type: 'assistant/message', data: { message } })
const resultEvent = (toolCallId, isError = false) => ({ type: 'tool/result', data: { message: { toolCallId, isError } } })

test('a continued run lists only the writes its results confirmed during that run', () => {
  const first = { id: 'child-1', runId: 'first', parentSessionId: 'b', local: true }
  const second = { ...first, runId: 'second' }
  const oldCall = { ...call('write', { file_path: 'previous.md' }), id: 'old' }
  const savedCall = { ...call('write', { file_path: 'saved.md' }), id: 'saved' }
  const failedCall = { ...call('write', { file_path: 'denied.md' }), id: 'denied' }
  const pendingCall = { ...call('write', { file_path: 'pending.md' }), id: 'pending' }
  const view = call('str_replace_editor', { command: 'view', path: 'reference.md' })
  const previous = assistant(oldCall)
  const current = assistant(savedCall, failedCall, view, pendingCall)
  const { start, event, end, settled } = turnsHost()

  start(first)
  event(first.id, assistantEvent(previous))
  event(first.id, resultEvent(oldCall.id))
  end({ ...first, stopReason: 'completed', lastAssistantMessage: [{ type: 'text', text: 'done' }] })
  start(second)
  event(second.id, assistantEvent(current))
  event(second.id, resultEvent(savedCall.id))
  event(second.id, resultEvent(failedCall.id, true))
  event(second.id, resultEvent(view.id))
  end({ ...second, stopReason: 'cancelled', lastAssistantMessage: [] })

  assert.match(settled[1].text, /last step: write pending\.md; files written: saved\.md\.$/)
})

test('a run that ends without a complete result carries its diagnosis and counts against its Bot', () => {
  const { bots, settled, start, event, end } = turnsHost()
  const run = { id: 'child-1', runId: 'run-1', parentSessionId: 'b', local: true }
  const write = call('write', { file_path: 'episodes/第3集.md' })
  start(run)
  event(run.id, assistantEvent(assistant(call('read', { file_path: 'raw/3.json' }))))
  event(run.id, assistantEvent(assistant(write, call('bash', { command: 'python check.py   --ep 4' }))))
  event(run.id, resultEvent(write.id))
  end({ ...run, stopReason: 'max-turns', lastAssistantMessage: [] })
  assert.equal(settled.length, 1)
  assert.equal(settled[0].incomplete, true)
  assert.match(settled[0].text, /^subagent ended \(max-turns\) without a closing message\.\nDiagnosis: max-turns; last step: bash python check\.py --ep 4; files written: episodes\/第3集\.md\.$/)
  assert.equal(bots.b.subagentFailures.count, 1)
  assert.equal(bots.b.subagentFailures.reason, 'max-turns')
  // An external run has no local steps, and a complete run needs no diagnosis.
  end({ id: 'child-2', runId: 'run-2', parentSessionId: 'b', stopReason: 'error', lastAssistantMessage: [] })
  assert.match(settled[1].text, /Diagnosis: error; last step: unavailable; files written: unavailable\.$/)
  assert.equal(bots.b.subagentFailures.count, 2)
  end({ id: 'child-1', runId: 'run-3', parentSessionId: 'b', stopReason: 'completed', lastAssistantMessage: [{ type: 'text', text: 'done: 第3集' }] })
  assert.equal(settled[2].text, 'done: 第3集')
  assert.equal(settled[2].incomplete, false)
  assert.equal(bots.b.subagentFailures.count, 2)
})

test('read_subagent_results\'s source reads every unread run result of the Bot\'s work at once and marks them read', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-c1267d1c-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const rt = { home, state: { works: {} }, botOf: () => undefined, readOnly: () => undefined, warn() {}, save: async () => {} }
  installHandoffs(rt)
  rt.openWork('work', { from: 'a', to: 'b' })
  for (const n of [1, 2, 3]) rt.openWork(`run-${n}`, { from: 'b', parent: 'work', name: `subagent ep${n}`, child: `child-${n}`, session: 'b' })
  rt.settleSubWork('run-1', 'episode 1 done', 'child-1')
  rt.settleSubWork('run-2', 'subagent ended (max-turns) without a closing message.\nDiagnosis: max-turns; last step: none; files written: none.', 'child-2', true)
  // A hand-off to another Bot is not a run result, and another Bot's work is not this one's.
  rt.openWork('to-c', { from: 'b', to: 'c', parent: 'work' })
  rt.closeWork('to-c', 'Tester', 'tested')
  rt.openWork('other', { from: 'a', to: 'c' })
  rt.openWork('run-x', { from: 'c', parent: 'other', child: 'child-x', session: 'c' })
  rt.settleSubWork('run-x', 'not mine', 'child-x')

  const first = rt.unreadSubResults('b', { limit: 1 })
  assert.deepEqual(first.results.map(result => [result.name, result.text, result.incomplete]), [['subagent ep1', 'episode 1 done', false]])
  assert.equal(first.more, 1)
  const rest = rt.unreadSubResults('b')
  assert.deepEqual(rest.results.map(result => [result.name, result.incomplete]), [['subagent ep2', true]])
  assert.match(rest.results[0].text, /Diagnosis: max-turns/)
  assert.deepEqual(rt.unreadSubResults('b'), { results: [], more: 0 })
  // The run still out and the other Bot's hand-off stay open on the work.
  assert.deepEqual(rt.state.works.work.open, ['run-3', 'to-c'])
})
