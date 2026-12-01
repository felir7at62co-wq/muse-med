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
    'Diagnosis: ended without a closing message; last step: none; files written: none.')
  assert.equal(diagnosisLine({ reason: 'error', files: [], steps: false }),
    'Diagnosis: error; last step: not available (its Session was already closed); files written: none.')
})

function turnsHost(childMessages) {
  const listeners = new Map()
  const settled = []
  const bots = { b: { id: 'b', name: 'Writer' } }
  const rt = {
    ctx: {
      on: (name, fn) => { listeners.set(name, [...(listeners.get(name) ?? []), fn]) },
      get: name => (name === 'agents' ? { get: id => (id === 'child-1' ? { session: { deriveMessages: () => childMessages } } : undefined) } : undefined),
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
  const end = info => (listeners.get('subagent/end') ?? []).forEach(fn => fn.call({}, info))
  return { rt, bots, settled, end }
}

const call = (name, args) => ({ type: 'tool-call', id: `c-${name}`, name, arguments: JSON.stringify(args) })

test('a run that ends without a complete result carries its diagnosis and counts against its Bot', () => {
  const { bots, settled, end } = turnsHost([
    { role: 'user', content: [{ type: 'text', text: 'transcribe episodes 3-4' }] },
    { role: 'assistant', content: [call('read', { file_path: 'raw/3.json' })] },
    { role: 'assistant', content: [call('write', { file_path: 'episodes/第3集.md' }), call('bash', { command: 'python check.py   --ep 4' })] },
  ])
  end({ id: 'child-1', runId: 'run-1', parentSessionId: 'b', stopReason: 'max-turns', lastAssistantMessage: [] })
  assert.equal(settled.length, 1)
  assert.equal(settled[0].incomplete, true)
  assert.match(settled[0].text, /^subagent ended \(max-turns\) without a closing message\.\nDiagnosis: max-turns; last step: bash python check\.py --ep 4; files written: episodes\/第3集\.md\.$/)
  assert.equal(bots.b.subagentFailures.count, 1)
  assert.equal(bots.b.subagentFailures.reason, 'max-turns')
  // A child whose Session is gone still gets a diagnosis, and a complete run gets none.
  end({ id: 'child-2', runId: 'run-2', parentSessionId: 'b', stopReason: 'error', lastAssistantMessage: [] })
  assert.match(settled[1].text, /Diagnosis: error; last step: not available \(its Session was already closed\); files written: none\.$/)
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
