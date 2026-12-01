// The owner, 12-01: a question a Bot asks never forces it to wait. The Bot picks whether to end its
// turn or carry on; an open question stays findable and can be withdrawn; an answer that comes after
// the Bot moved on still reaches it, saying when it was asked; a scheduled run is not held by it.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { questionReply } from '../src/host/parts.js'
import { fakeContext } from './fake-ctx.js'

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
  views: {},
  prefs: {},
  revision: 0,
}

async function start() {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-ask-pending-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  const holds = []
  const schedule = {
    catalog: async () => [], list: async () => [], create: async () => ({}), delete: async () => {}, edit: async () => ({}),
    holdDelivery(check) { holds.push(check); return () => holds.splice(holds.indexOf(check), 1) },
    recheckHeld() {},
  }
  const ctx = fakeContext({ services: { schedule } })
  const sent = []
  Object.assign(ctx, {
    workspaceRegistry: { get: () => undefined, resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {} },
    sessionController: {
      create: async () => ({ sessionId: 'new1' }),
      resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup: message => sent.push({ sessionId, message }) } }),
      list: async () => ({ items: [] }),
    },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  const rt = createRuntime(ctx, { home, github: false, diagnosticsFile: false, timeZone: 'Asia/Shanghai' })
  rt.ensureCapabilities ??= async () => {}
  const tool = name => rt.teamTools.find(def => def.name === name)
  const run = (name, args, sessionId, extra = {}) => tool(name).execute(args, { agent: { id: sessionId }, callId: `call-${name}`, ...extra })
  const event = (sessionId, type, data) => {
    for (const listener of ctx.listeners.get('session/event') ?? []) if (listener.length >= 2) listener({ id: sessionId }, { type, data })
  }
  await run('list_bots', {}, 'chief')
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { rt, tool, run, event, sent, holds, stop }
}

test('ask_user says what wait and continue do, and continue keeps the turn going', async (t) => {
  const { rt, tool, run, stop } = await start()
  t.after(stop)
  const schema = tool('ask_user').parameters
  assert.deepEqual(schema.properties.then.enum, ['wait', 'continue'])
  assert.doesNotMatch(`${tool('ask_user').description} ${schema.properties.then.description}`, /prefer|should|better|usually/i)

  let concluded = 0
  const answer = await run('ask_user', { question: '先写哪集？', options: ['第1集', '第2集'], then: 'continue' }, 'writer', { concludeTurn: () => { concluded += 1 } })
  assert.equal(concluded, 0)
  assert.match(answer, /stays open while you go on/)
  assert.deepEqual([rt.state.questions.writer.then, rt.state.questions.writer.movedOn], ['continue', true])

  // One open question per chat: another is refused until this one is withdrawn.
  assert.match(await run('ask_user', { question: '再问一个？', options: ['好'] }, 'writer', { concludeTurn() {} }), /still open in this chat: "先写哪集？"/)
  assert.equal(await run('withdraw_card', { kind: 'question' }, 'writer'), 'The card is closed.')
  await run('ask_user', { question: '再问一个？', options: ['好'] }, 'writer', { concludeTurn: () => { concluded += 1 } })
  assert.equal(concluded, 1)
  assert.equal(rt.state.questions.writer.then, undefined)
})

test('a message the user types closes a question the Bot waits on, not one it carried on past', async (t) => {
  const { rt, run, event, stop } = await start()
  t.after(stop)
  const typed = sessionId => event(sessionId, 'user/message', { content: [{ type: 'text', text: '随便聊聊' }], source: { kind: 'user' } })
  await run('ask_user', { question: '用哪版？', options: ['A', 'B'], then: 'continue' }, 'writer', { concludeTurn() {} })
  typed('writer')
  assert.equal(rt.state.questions.writer.question, '用哪版？')
  await run('withdraw_card', {}, 'writer')

  await run('ask_user', { question: '现在定吗？', options: ['定'] }, 'writer', { concludeTurn() {} })
  typed('writer')
  assert.equal(rt.state.questions.writer, undefined)
})

test('a withdrawn question closes as withdrawn, leaves the Inbox, and cannot be answered', async (t) => {
  const { rt, run, stop } = await start()
  t.after(stop)
  await run('ask_user', { question: '要配乐吗？', options: ['要', '不要'], then: 'continue' }, 'writer', { concludeTurn() {} })
  const { id, callId } = rt.state.questions.writer
  assert.ok(rt.inboxView().items.some(item => item.id === `question:${id}`))
  await run('withdraw_card', { kind: 'question' }, 'writer')
  assert.equal(rt.state.closedCards.writer[callId], 'withdrawn')
  assert.equal(rt.inboxView().items.some(item => item.kind === 'question'), false)
  await assert.rejects(rt.answerQuestion('writer', id, { selected: ['要'] }), /no longer open/)
})

test('an answer after the Bot moved on says when the question was asked; an answer in time does not', async (t) => {
  const { rt, run, event, sent, stop } = await start()
  t.after(stop)
  await run('ask_user', { question: '标题用哪个？', options: ['甲', '乙'] }, 'writer', { concludeTurn() {} })
  const first = rt.state.questions.writer
  assert.equal(first.movedOn, undefined)
  await rt.answerQuestion('writer', first.id, { selected: ['甲'] })
  assert.equal(JSON.parse(sent[0].message.content[0].text).note, undefined)

  await run('ask_user', { question: '结尾要反转吗？', options: ['要', '不要'] }, 'writer', { concludeTurn() {} })
  const second = rt.state.questions.writer
  // A scheduled run starts the next turn: the Bot has moved on, and the question is still open.
  event('writer', 'turn/start', { turn: 9 })
  assert.equal(rt.state.questions.writer.movedOn, true)
  await rt.answerQuestion('writer', second.id, { selected: ['要'], custom: '要狠一点' })
  const reply = JSON.parse(sent[1].message.content[0].text)
  const when = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(second.askedAt).replace(',', '')
  assert.equal(reply.note, `你 ${when} 问的「结尾要反转吗？」，用户回答了：要；要狠一点`)
  assert.equal(reply.kind, 'answer_to_pending_question')
  assert.deepEqual(reply.answers, [{ id: second.id, selected: ['要'], custom: '要狠一点' }])
  assert.equal(sent[1].message.source.outcome, 'answered')
})

test('questionReply adds the note only for a late answer', () => {
  const question = { id: 'q', callId: 'c', question: '哪个？', options: [{ label: 'A' }, { label: 'B' }], multiSelect: true }
  assert.equal(JSON.parse(questionReply(question, { selected: ['A'] }).text).note, undefined)
  assert.equal(JSON.parse(questionReply(question, { selected: ['A', 'B'] }, { late: '12-01 18:20' }).text).note, '你 12-01 18:20 问的「哪个？」，用户回答了：A；B')
})

test('an open question does not hold a scheduled run; a view card still does', async (t) => {
  const { rt, run, holds, stop } = await start()
  t.after(stop)
  await run('ask_user', { question: '今天发吗？', options: ['发'] }, 'writer', { concludeTurn() {} })
  assert.equal(holds[0]('writer'), undefined)
  rt.state.views.writer = { id: 'v1', callId: 'call-view', title: 'Pick', askedAt: Date.now() }
  assert.equal(holds[0]('writer'), 'waiting for the user to answer a view card')
})

test('a money approval nobody answers is never taken as a yes', async (t) => {
  const { rt, stop } = await start()
  t.after(stop)
  rt.chatOwners.set('writer', 'writer')
  const ctxListeners = rt.ctx.listeners.get('approval/request')
  const chain = (request, last, i = 0) => (i < ctxListeners.length ? ctxListeners[i](request, () => chain(request, last, i + 1)) : last())
  let settled = false
  void chain({ agent: { id: 'writer', session: { id: 'writer' } }, toolName: 'image_generate', reason: 'Spends ¥2.40', callId: 'm1', money: true, signal: new AbortController().signal }, () => new Promise(() => {}))
    .then(() => { settled = true })
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(settled, false)
  // It waits for the owner's own answer: listed as a money card, and an answer from anywhere else is refused.
  const listed = rt.approvalsView()
  assert.deepEqual(listed.map(entry => entry.money), [true])
  assert.throws(() => rt.answerApproval(listed[0].id, 'allow'), /spends money/)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(settled, false)
})
