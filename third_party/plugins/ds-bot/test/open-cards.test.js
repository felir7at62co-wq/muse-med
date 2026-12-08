// 12-08: eleven transcription chats sat on view cards nobody answered, and their timed rounds waited behind them. A view card holds a
// timed round of its chat only for the first minutes a person is likely on it; later the round runs, the Bot is told the card is still
// open, a late answer says when the card was asked, a new card replaces an old one, and cards that wait for hours reach the Main Bot.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { fakeContext } from './fake-ctx.js'

const TEAM = {
  version: 1,
  mainBotIds: ['chief'],
  bots: {
    chief: { id: 'chief', name: 'Chief', role: 'Lead', sessionId: 'chief', createdAt: 1 },
    writer: { id: 'writer', name: 'Writer', role: 'Write', sessionId: 'writer-now', createdAt: 2 },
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
const CHOICES = { type: 'options', id: 'pick', options: [{ label: 'A' }, { label: 'B' }] }
const MIN = 60_000

async function start(config = {}) {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-open-cards-'))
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
      create: async () => ({ sessionId: 's1' }),
      resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup(message) { sent.push({ sessionId, message }) } } }),
      selectModel: async () => {}, list: async () => ({ items: [] }),
    },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  let route
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = (options) => { route = options; return register(options) }
  const rt = createRuntime(ctx, { home, github: false, diagnosticsFile: false, timeZone: 'Asia/Shanghai', ...config })
  rt.ensureCapabilities ??= async () => {}
  await ctx.emitAsync('agent/created', { agent: ctx.scopeAgent('writer-now') })
  await rt.teamTools.find(def => def.name === 'list_bots').execute({}, { agent: { id: 'chief' } })
  const show = (title, callId = 'call-1', sessionId = 'writer-now') => rt.teamTools.find(def => def.name === 'show_view')
    .execute({ title, view: CHOICES }, { agent: { id: sessionId }, callId, concludeTurn() {} })
  const event = (id, type, data) => {
    for (const listener of ctx.listeners.get('session/event') ?? []) if (listener.length >= 2) listener({ id }, { type, data })
  }
  const call = async (endpoint, payload) => (await route.fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint, payload }) }))).json()
  const preStep = ctx.listeners.get('agent/pre-step').find(listener => String(listener).includes('card.movedOn'))
  const step = async (id = 'writer-now') => (await preStep({ agent: { id }, signal: AbortSignal.timeout(60_000) }, async () => ({ kind: 'enter', messages: [] }))).messages
  const stop = async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) }
  return { rt, show, event, call, step, sent, holds, stop }
}
const asked = (minutesAgo, extra = {}) => ({ id: 'v1', callId: 'c1', title: 'Pick', askedAt: Date.now() - minutesAgo * MIN, ...extra })

test('a view card holds a timed round while a person is likely on it, and releases it after 30 minutes', async (t) => {
  const { rt, holds, stop } = await start()
  t.after(stop)
  const hold = 'waiting for the user to answer a view card'
  rt.state.views['writer-now'] = asked(5)
  assert.equal(holds[0]('writer-now'), hold, 'a person still on the card changes nothing')
  rt.state.views['writer-now'] = asked(29)
  assert.equal(holds[0]('writer-now'), hold)
  rt.state.views['writer-now'] = asked(31)
  assert.equal(holds[0]('writer-now'), undefined, 'past 30 minutes the round runs with the card still open')
  assert.notEqual(rt.state.views['writer-now'], undefined)
  rt.state.views['writer-now'] = { id: 'v2', callId: 'c2', title: 'Old' }
  assert.equal(holds[0]('writer-now'), hold, 'a card without a time keeps holding')
  delete rt.state.views['writer-now']
  assert.equal(holds[0]('writer-now'), undefined)
})

test('scheduleViewHoldMinutes sets the hold, and 0 never holds', async (t) => {
  const short = await start({ scheduleViewHoldMinutes: 10 })
  t.after(short.stop)
  short.rt.state.views['writer-now'] = asked(9)
  assert.equal(typeof short.holds[0]('writer-now'), 'string')
  short.rt.state.views['writer-now'] = asked(11)
  assert.equal(short.holds[0]('writer-now'), undefined)
  const never = await start({ scheduleViewHoldMinutes: 0 })
  t.after(never.stop)
  never.rt.state.views['writer-now'] = asked(0)
  assert.equal(never.holds[0]('writer-now'), undefined)
})

test('a turn that starts while a view card is open marks it, and the answer then says when the card was asked', async (t) => {
  const { rt, show, event, call, sent, stop } = await start()
  t.after(stop)
  await show('Pick', 'call-early')
  const early = rt.state.views['writer-now']
  assert.equal(early.movedOn, undefined)
  assert.equal((await call('view-reply', { sessionId: 'writer-now', viewId: early.id, action: 'pick', values: { selected: ['A'] } })).ok, true)
  assert.equal(JSON.parse(sent[0].message.content[0].text).note, undefined, 'an answer in time carries no note')

  await show('Pick', 'call-late')
  const late = rt.state.views['writer-now']
  event('writer-now', 'turn/start', { turn: 9 })
  assert.equal(rt.state.views['writer-now'].movedOn, true)
  assert.equal((await call('view-reply', { sessionId: 'writer-now', viewId: late.id, action: 'pick', values: { selected: ['B'] } })).ok, true)
  const reply = JSON.parse(sent[1].message.content[0].text)
  const when = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .format(late.askedAt).replace(',', '')
  assert.equal(reply.note, `你 ${when} 发的卡片「Pick」没人回答之后，用户现在回答了`)
  assert.equal(reply.kind, 'answer_to_pending_view')
  assert.deepEqual(reply.answers, [{ id: late.id, action: 'pick', values: { selected: ['B'] } }])
})

test('a new view card closes the open one as replaced', async (t) => {
  const { rt, show, stop } = await start()
  t.after(stop)
  await show('First', 'call-first')
  const first = rt.state.views['writer-now']
  await show('Second', 'call-second')
  assert.notEqual(rt.state.views['writer-now'].id, first.id)
  assert.equal(rt.state.views['writer-now'].title, 'Second')
  assert.equal(rt.state.closedCards['writer-now']['call-first'], 'superseded')
})

test('the first step of a turn after the hold says the card is still open, once', async (t) => {
  const { rt, show, event, step, stop } = await start()
  t.after(stop)
  await show('Pick')
  assert.deepEqual(await step(), [], 'nothing before a later turn starts')
  event('writer-now', 'turn/start', { turn: 9 })
  rt.state.views['writer-now'].askedAt = Date.now() - 45 * MIN
  const [said, ...rest] = await step()
  assert.deepEqual(rest, [])
  assert.match(said.content[0].text, /^你 \d\d-\d\d \d\d:\d\d 发的卡片「Pick」还没有人回答（已 45 分钟），它仍开着。不要停下来等它：不依赖它的事照常做；不需要了就用 withdraw_card 收回/)
  assert.deepEqual([said.source.kind, said.source.form], ['ds-bot-open-card', 'snapshot'])
  assert.deepEqual(await step(), [], 'said once')
  assert.deepEqual(await step('chief'), [], 'a chat with no open card hears nothing')
})

test('the show_view text says what an open card does and what to do instead', async (t) => {
  const text = async config => (await start(config)).rt
  const normal = await text({})
  t.after(async () => { await normal.ctx?.dispose?.() })
  const description = normal.teamTools.find(def => def.name === 'show_view').description
  assert.match(description, /holds, for the first 30 minutes it is open, your scheduled rounds; after that the rounds run with the card still open/)
  assert.match(description, /ask in text or use ask_user with then: "continue", and take back a card you no longer need with withdraw_card/)
  assert.match(description, /goes to that Bot with message_bot, not onto a card\.$/)
  const short = await text({ scheduleViewHoldMinutes: 10 })
  assert.match(short.teamTools.find(def => def.name === 'show_view').description, /for the first 10 minutes it is open/)
  const off = await text({ scheduleViewHoldMinutes: 0 })
  assert.match(off.teamTools.find(def => def.name === 'show_view').description, /does not hold your scheduled rounds/)
})

test('cards waiting for hours reach the Main Bot once as facts, and block or close nothing', async (t) => {
  const { rt, show, stop } = await start()
  t.after(stop)
  await show('Pick')
  await show('Chief card', 'call-chief', 'chief')
  rt.state.views.writer = undefined
  delete rt.state.views.writer
  const delivered = []
  rt.deliver = async args => { delivered.push(args) }
  rt.state.views['writer-now'].askedAt = Date.now() - 3 * 60 * MIN
  rt.state.views.chief.askedAt = Date.now() - 3 * 60 * MIN
  await rt.reportLongWaits()
  assert.equal(delivered.length, 1)
  assert.deepEqual([delivered[0].toId, delivered[0].role, delivered[0].note], ['chief', 'notice', 'Cards waiting'])
  assert.match(delivered[0].text, /^1 张卡片等人回答超过 2 小时（只是通知，没有东西被拦住或关闭）：\n- Writer：选择卡「Pick」，\d\d-\d\d \d\d:\d\d 发出，已等 3 小时\n它们都还开着。/)
  assert.doesNotMatch(delivered[0].text, /Chief card/, 'a card in the Main Bot\'s own chat is left out')
  await rt.reportLongWaits()
  assert.equal(delivered.length, 1, 'reported once')
  assert.notEqual(rt.state.views['writer-now'], undefined, 'the card stays open')
})
