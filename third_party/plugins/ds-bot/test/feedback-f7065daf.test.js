// Feedback f7065daf: a Bot whose model call failed read as idle in list_bots, so a stopped line went
// unnoticed for 21 minutes. list_bots now shows each Bot's last failure, its status reads "stopped after
// an error" until a later turn completes, and the Main Bot is told once so it can hand the work on.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { fakeContext } from './fake-ctx.js'
import { install as installTurns } from '../src/host/turns.js'
import { SOURCE_KIND } from '../src/host/constants.js'

function turnsHost() {
  let listener
  const delivered = []
  const rt = {
    ctx: { on: (name, fn) => { if (name === 'session/event') listener = fn } },
    state: { exchangeTurns: {}, questions: {}, mainBotIds: ['a'] },
    bots: { a: { id: 'a', name: 'Chief' }, b: { id: 'b', name: 'Writer' }, c: { id: 'c', name: 'Editor' } },
    isBotSession: () => true,
    roomOf: () => undefined,
    groupOwners: new Map(),
    chatOwners: new Map(),
    botOf: id => rt.bots[id],
    selfOf: id => id,
    save: async () => {},
    deliver: async (args) => { delivered.push(args) },
    noteFailure() {},
    warn() {},
    switchJobs: () => [],
    userWrote() {},
  }
  installTurns(rt)
  let seq = 0
  const emit = (id, type, data) => listener({ id }, { type, seq: ++seq, data })
  return { rt, emit, delivered }
}
const textBlock = content => [{ type: 'text', text: content }]
const request = (from, name) => ({ kind: SOURCE_KIND, role: 'request', senderSessionId: from, senderName: name, exchangeId: `x-${from}` })
const PI_AI = { kind: 'error', error: { code: 'PI_AI_ERROR', status: 400, message: 'Bad request: sk-should-not-show' } }
const turn = (emit, id, n, source, reason) => {
  emit(id, 'turn/start', { turn: n })
  emit(id, 'user/message', { content: textBlock('write it'), source })
  emit(id, 'turn/end', { turn: n, reason })
}
const tick = () => new Promise(resolve => setImmediate(resolve))

test('a failed turn records the Bot\'s last failure and tells the Main Bot once, after the sender\'s own notice', async () => {
  const { rt, emit, delivered } = turnsHost()
  turn(emit, 'b', 1, request('c', 'Editor'), PI_AI)
  await tick()
  assert.deepEqual(delivered.map(job => [job.toId, job.role]), [['c', 'reply'], ['a', 'notice']])
  assert.match(delivered[1].text, /^Writer stopped: its model call failed \(PI_AI_ERROR 400\) at \d{4}-\d\d-\d\d \d\d:\d\d \(UTC[+-]\d\d:\d\d\) in its own chat, and nothing runs there now\. .*Hand that work to another Bot, or send it to Writer again once the cause is fixed\./)
  assert.doesNotMatch(delivered[1].text, /sk-should-not-show/)
  assert.equal(delivered[1].note, 'Bot failed')
  const { code, status, sessionId, answeredSince } = rt.bots.b.lastFailure
  assert.deepEqual({ code, status, sessionId, answeredSince }, { code: 'PI_AI_ERROR', status: 400, sessionId: 'b', answeredSince: undefined })
  assert.equal('message' in rt.bots.b.lastFailure, false)

  // Failing again before any turn completes tells the Main Bot nothing new.
  turn(emit, 'b', 2, { kind: 'user' }, PI_AI)
  await tick()
  assert.equal(delivered.filter(job => job.role === 'notice').length, 1)

  // A completed turn marks the failure answered; the next failure is news again.
  turn(emit, 'b', 3, { kind: 'user' }, { kind: 'completed' })
  assert.equal(rt.bots.b.lastFailure.answeredSince, true)
  turn(emit, 'b', 4, { kind: 'user' }, PI_AI)
  await tick()
  assert.equal(delivered.filter(job => job.role === 'notice').length, 2)
})

test('the Main Bot is not told when it failed itself or sent what failed', async () => {
  const { rt, emit, delivered } = turnsHost()
  turn(emit, 'b', 1, request('a', 'Chief'), PI_AI)
  turn(emit, 'a', 1, { kind: 'user' }, PI_AI)
  await tick()
  assert.deepEqual(delivered.map(job => [job.toId, job.role]), [['a', 'reply']])
  assert.equal(rt.bots.a.lastFailure.code, 'PI_AI_ERROR')
})

test('list_bots shows the last failure and tells a Bot stopped after an error apart from an idle one', async (t) => {
  const failedAt = Date.now() - 21 * 60_000
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-f7065daf-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify({
    version: 1,
    mainBotIds: ['chief'],
    bots: {
      chief: { id: 'chief', name: 'Chief', role: 'Lead', sessionId: 'chief', createdAt: 1 },
      writer: { id: 'writer', name: 'Writer', role: 'Write', sessionId: 'writer', createdAt: 2, lastFailure: { code: 'PI_AI_ERROR', status: 400, at: failedAt, sessionId: 'writer' } },
      editor: { id: 'editor', name: 'Editor', role: 'Edit', sessionId: 'editor', createdAt: 3, lastFailure: { code: 'SERVER', at: failedAt, sessionId: 'editor', answeredSince: true } },
      idle: { id: 'idle', name: 'Idle', role: 'Wait', sessionId: 'idle', createdAt: 4 },
    },
    rooms: {}, agents: {}, exchanges: [], exchangeTurns: {}, questions: {}, views: {}, prefs: {}, revision: 0,
  }))
  const ctx = fakeContext()
  Object.assign(ctx, {
    workspaceRegistry: { get: () => undefined, resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {} },
    sessionController: { create: async () => ({ sessionId: 'new' }), resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup: () => {} } }), list: async () => ({ items: [] }) },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  const rt = createRuntime(ctx, { home, github: false, diagnosticsFile: false })
  t.after(async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) })
  const out = await rt.teamTools.find(def => def.name === 'list_bots').execute({}, { agent: { id: 'chief' }, callId: 'c1', concludeTurn() {} })
  assert.match(out, /- Writer \(Write\)\n {2}now: stopped after an error: its last turn failed \(PI_AI_ERROR 400\) for 21 min, and nothing has run since\n {2}last_error: PI_AI_ERROR 400 @ \d{4}-\d\d-\d\d \d\d:\d\d \(UTC[+-]\d\d:\d\d\)\n/)
  assert.match(out, /- Editor \(Edit\)\n {2}now: idle\n {2}last_error: SERVER @ [^\n]+, answered again since\n/)
  assert.match(out, /- Idle \(Wait\)\n {2}now: idle\n/)
  assert.doesNotMatch(out.split('- Idle')[1], /last_error/)
})
