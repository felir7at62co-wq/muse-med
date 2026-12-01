import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { fakeContext } from './fake-ctx.js'

let rt

const TEAM = {
  version: 1,
  mainBotIds: ['chief'],
  bots: {
    chief: { id: 'chief', name: 'Chief', role: 'Lead', sessionId: 'chief', createdAt: 1 },
    writer: { id: 'writer', name: 'Writer', role: 'Write', sessionId: 'writer', createdAt: 2 },
  },
  rooms: {},
  agents: {},
  exchanges: [],
  exchangeTurns: {},
  questions: {},
  prefs: {},
  revision: 0,
}

async function start({ config = {}, team = TEAM } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-questions-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(team))
  const ctx = fakeContext()
  const sent = []
  Object.assign(ctx, {
    workspaceRegistry: { get: () => undefined, resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {} },
    sessionController: { create: async () => ({ sessionId: 's1' }), resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup: message => sent.push({ sessionId, message }) } }), selectModel: async () => {} },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  let route
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = (options) => {
    route = options
    return register(options)
  }
  rt = createRuntime(ctx, { home, ...config })
  let seq = 0
  const emit = (id, type, data) => {
    for (const listener of ctx.listeners.get('session/event') ?? []) {
      if (listener.length >= 2) listener({ id }, { type, seq: ++seq, data })
    }
  }
  const ask = (sessionId, callId) => rt.teamTools.find(d => d.name === 'ask_user').execute(
    { question: 'Which name?', options: [{ label: 'Lookout' }, { label: 'Scout' }] },
    { agent: { id: sessionId }, callId, concludeTurn() {} },
  )
  const call = async (endpoint, payload = {}) => (await route.fetch(new Request('http://localhost/api/bot', {
    method: 'POST', body: JSON.stringify({ endpoint, payload }),
  }))).json()
  const snapshot = async () => (await call('state')).value
  const questions = async () => (await snapshot()).questions
  // Loading once fills the Session-owner indexes turns.js filters events by.
  await rt.teamTools.find(d => d.name === 'list_bots').execute({}, { agent: { id: 'chief' } })
  return { rt, emit, ask, call, snapshot, questions, sent, home, stop: async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) } }
}

const text = value => [{ type: 'text', text: value }]

test('the roster distinguishes a waiting question from work in another conversation', async (t) => {
  const team = { ...TEAM, bots: { ...TEAM.bots, writer: { ...TEAM.bots.writer, openParts: [{ sessionId: 'writer-bg' }] } } }
  const { emit, ask, snapshot, stop } = await start({ team })
  t.after(stop)
  emit('writer', 'turn/start', { turn: 1 })
  await ask('writer', 'call-1')
  emit('writer', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  emit('writer-bg', 'turn/start', { turn: 1 })
  const current = await snapshot()
  assert.equal(current.partsRunning['writer-bg'], true)
  assert.equal(current.partsRunning.writer, undefined)
  const { id, askedAt } = current.questions.writer
  assert.deepEqual(current.work.userWaits, { writer: [{ id, sessionId: 'writer', kind: 'question', askedAt, overdue: false }] })
})

test('an overdue question reminds once and still takes a late answer in its original conversation', { timeout: 5000 }, async (t) => {
  const now = Date.now()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const { ask, call, snapshot, sent, home, stop } = await start({ config: { userReplyReminderMs: 1_000 } })
  t.after(stop)
  const late = Promise.withResolvers()
  const notices = []
  t.after(rt.feedTap((event, data) => {
    if (event !== 'notice' || data.reminder !== true) return
    notices.push(data)
    late.resolve()
  }))

  await ask('writer', 'open-question')
  const { id } = (await snapshot()).questions.writer
  t.mock.timers.tick(999)
  assert.equal((await snapshot()).work.userWaits.writer[0].overdue, false)
  assert.deepEqual(notices, [])

  t.mock.timers.tick(1)
  await late.promise
  assert.deepEqual(notices.map(({ sessionId, kind }) => [sessionId, kind]), [['writer', 'question']])
  assert.deepEqual((await snapshot()).work.userWaits.writer, [{ id, sessionId: 'writer', kind: 'question', askedAt: now, overdue: true }])
  assert.equal(JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')).questions.writer.remindedAt, now + 1_000)
  assert.deepEqual(sent, [])

  t.mock.timers.tick(10_000)
  await rt.save()
  assert.equal(notices.length, 1)
  assert.equal((await call('answer-question', { sessionId: 'writer', questionId: id, answer: { selected: ['Scout'] } })).ok, true)
  assert.equal((await snapshot()).work.userWaits.writer, undefined)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].sessionId, 'writer')
  assert.deepEqual(JSON.parse(sent[0].message.content[0].text).answers, [{ id, selected: ['Scout'] }])
})

test('a restored question keeps its overdue state without resending its reminder', { timeout: 5000 }, async (t) => {
  const now = Date.now()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const askedAt = now - 2_000
  const question = { id: 'old-question', question: 'Which name?', askedAt }
  const team = {
    ...TEAM,
    questions: {
      orphan: { ...question, id: 'orphaned-question' },
      writer: { ...question, remindedAt: now - 1_000 },
    },
    views: { writer: { id: 'old-view', title: 'Name the Bot', askedAt } },
  }
  const { snapshot, stop } = await start({ config: { userReplyReminderMs: 1_000 }, team })
  t.after(stop)
  const notified = Promise.withResolvers()
  const notices = []
  t.after(rt.feedTap((event, data) => {
    if (event !== 'notice' || data.reminder !== true) return
    notices.push(data)
    notified.resolve()
  }))

  t.mock.timers.tick(1)
  await notified.promise
  assert.deepEqual(notices.map(({ sessionId, kind }) => [sessionId, kind]), [['writer', 'view']])
  assert.deepEqual((await snapshot()).work.userWaits, {
    writer: [
      { id: 'old-question', sessionId: 'writer', kind: 'question', askedAt, overdue: true },
      { id: 'old-view', sessionId: 'writer', kind: 'view', askedAt, overdue: true },
    ],
  })
})

test('a card asked in a hidden Bot-to-Bot turn keeps its call id, and closing it records at that call', async (t) => {
  const { emit, ask, questions, stop } = await start()
  t.after(stop)
  emit('writer', 'turn/start', { turn: 1 })
  emit('writer', 'user/message', { content: text('[Message from Chief]\nThe user wants a new Bot; ask them for its name'), source: { kind: 'bot', role: 'request', senderSessionId: 'chief', senderName: 'Chief', exchangeId: 'x1', hop: 0 } })
  await ask('writer', 'call-1')
  const asked = (await questions()).writer
  assert.equal(asked.question, 'Which name?')
  assert.equal(asked.callId, 'call-1')
  emit('writer', 'user/message', { content: text('Call it Scout'), source: { kind: 'user' } })
  assert.equal((await questions()).writer, undefined)
  assert.deepEqual(rt.state.closedCards, { writer: { 'call-1': 'replied' } })
})

test('a card asked in a visible turn stays at its call', async (t) => {
  const { rt, emit, ask, questions, stop } = await start()
  t.after(stop)
  emit('writer', 'turn/start', { turn: 1 })
  emit('writer', 'user/message', { content: text('Help me name a Bot'), source: { kind: 'user' } })
  await ask('writer', 'call-2')
  assert.equal((await questions()).writer.callId, 'call-2')

  // A message that asks for an answer in the recipient's own chat is visible too.
  emit('writer', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  emit('writer', 'turn/start', { turn: 2 })
  emit('writer', 'user/message', { content: text('[Message from Chief · the user sees your reply here]\nIntroduce yourself'), source: { kind: 'bot', role: 'request', audience: 'user', senderSessionId: 'chief', senderName: 'Chief', exchangeId: 'x2', hop: 0 } })
  // The first card is still open: a second waits until the Bot takes the first back.
  assert.match(await ask('writer', 'call-3'), /still open in this chat/)
  await rt.teamTools.find(d => d.name === 'withdraw_card').execute({ kind: 'question' }, { agent: { id: 'writer' } })
  await ask('writer', 'call-3')
  assert.equal((await questions()).writer.callId, 'call-3')
})
