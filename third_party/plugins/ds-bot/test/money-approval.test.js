import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openHost } from './inbox-team.js'

const messages = [{ role: 'user', source: { kind: 'user', rpcId: '5b6f2a4e-8c3d-4e1a-9f70-2d6c1b0a7e11' }, content: [] }]
const agent = { id: 'chief', session: { id: 'chief', deriveMessages: () => messages } }

async function desk(t) {
  const services = {}
  const { rt, ctx, call } = openHost(t, undefined, { services })
  await rt.load()
  const [receive] = ctx.listeners.get('approval/request')
  const confirm = (fen = 100_000, callId = 'job') => rt.spend.confirm({
    exec: { agent, callId }, tool: 'video_generate', kind: 'spend', fen, reason: '逐段费用', nothing: '没有提交',
  })
  const desktop = Promise.withResolvers()
  const closed = []
  services.approval = {
    requestMoney(request) {
      const card = { ...request, money: true }
      return receive(card, () => {
        card.signal.addEventListener('abort', () => closed.push(request.callId), { once: true })
        return desktop.promise
      })
    },
  }
  const change = () => ctx.emit('muse-account/session-changed')
  const pay = id => call('approval-answer', { id, choice: 'allow' })
  return { rt, call, confirm, desktop, closed, receive, services, change, pay }
}

test('a change of login withdraws only money cards, ends both waits and keeps ordinary questions answerable', async (t) => {
  const { rt, call, confirm, closed, receive, change, pay } = await desk(t)
  const question = receive({ agent, toolName: 'bash' }, () => new Promise(() => {}))
  const first = confirm()
  const second = confirm(123_456, 'other')
  const before = (await call('state')).value
  const cards = before.work.approvals.filter(item => item.money)
  assert.deepEqual(cards.map(item => item.amount.fen).sort(), [100_000, 123_456])
  assert.ok(cards.every(card => before.inbox.items.some(item => item.ref === card.id)))
  change()
  assert.deepEqual(closed.sort(), ['job', 'other'])
  const after = (await call('state')).value
  assert.equal(after.work.approvals.some(item => item.money), false)
  assert.equal(after.inbox.items.some(item => cards.some(card => card.id === item.ref)), false)
  assert.ok(after.inbox.items.some(item => item.ref === 'q-own'))
  for (const card of cards) assert.equal((await pay(card.id)).error?.code, 'bot/stale')
  assert.deepEqual((await Promise.all([first, second])).map(answer => answer.go), [false, false])
  assert.equal(rt.moneyCosts.size, 0)
  const [ordinary] = after.work.approvals
  assert.equal(ordinary.tool, 'bash')
  rt.answerApproval(ordinary.id, 'reject')
  assert.equal(await question, 'rejected')
})

test('an owner reply queued before sign-out cannot authorize the old card after signing in again', async (t) => {
  const { rt, confirm, change, pay } = await desk(t)
  const old = confirm()
  const [card] = rt.approvalsView()
  const refresh = rt.refresh
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  rt.refresh = async () => { entered.resolve(); await release.promise }
  const reply = pay(card.id)
  await entered.promise
  change()
  change()
  rt.refresh = refresh
  const fresh = confirm(120_000)
  release.resolve()
  assert.equal((await reply).error?.code, 'bot/stale')
  assert.equal((await old).go, false)
  const [next] = rt.approvalsView()
  assert.notEqual(next.id, card.id)
  assert.equal(next.amount.fen, 120_000)
  assert.equal(rt.moneyCosts.get('job'), 120_000)
  assert.throws(() => rt.answerApproval(next.id, 'allow'), { code: 'bot/refused' })
  assert.equal((await pay(next.id)).ok, true)
  assert.deepEqual(await fresh, { go: true, asked: true })
  assert.equal(rt.moneyCosts.size, 0)
})

test('a login change before dispatch leaves no old question to announce or send to the desktop', async (t) => {
  const { rt, services, confirm, change } = await desk(t)
  const send = services.approval.requestMoney
  const announcements = []
  rt.onApproval(kind => announcements.push(kind))
  services.approval.requestMoney = request => Promise.resolve().then(() => send(request))
  const previous = confirm()
  change()
  await Promise.resolve()
  assert.deepEqual(announcements, [])
  assert.equal((await previous).go, false)
  assert.equal(rt.moneyCosts.size, 0)
})

test('a desktop yes in flight cannot outlive the login even after the approval listener has finished', async (t) => {
  const { rt, services, confirm, change, desktop } = await desk(t)
  const send = services.approval.requestMoney
  const decided = Promise.withResolvers()
  const resume = Promise.withResolvers()
  services.approval.requestMoney = async (request) => {
    const decision = await send(request)
    decided.resolve(decision)
    await resume.promise
    return decision
  }
  const previous = confirm()
  desktop.resolve('allowed-once')
  assert.equal(await decided.promise, 'allowed-once')
  assert.equal(rt.approvalsView().length, 0)
  change()
  resume.resolve()
  assert.equal((await previous).go, false)
})

test('refreshing the same login keeps the card open and the owner can decline or accept once', async (t) => {
  const { rt, call, confirm, pay } = await desk(t)
  const first = confirm()
  const [card] = rt.approvalsView()
  await rt.refresh()
  rt.quota.refresh()
  assert.equal((await call('state')).value.work.approvals[0].id, card.id)
  assert.equal((await call('approval-answer', { id: card.id, choice: 'reject' })).ok, true)
  assert.equal((await first).go, false)
  assert.equal((await pay(card.id)).error?.code, 'bot/stale')
  const second = confirm()
  assert.equal((await pay(rt.approvalsView()[0].id)).ok, true)
  assert.deepEqual(await second, { go: true, asked: true })
})

test('a fresh payment opened by a settlement listener belongs to the next login', async (t) => {
  const { rt, confirm, receive, change, pay } = await desk(t)
  const old = receive({ agent, toolName: 'image_generate', money: true }, () => new Promise(() => {}))
  let fresh
  const off = rt.onApproval((kind) => {
    if (kind === 'settled') {
      off()
      fresh = confirm()
    }
  })
  change()
  assert.equal(await old, 'cancelled')
  const [card] = rt.approvalsView()
  assert.equal(card.amount.fen, 100_000)
  assert.equal((await pay(card.id)).ok, true)
  assert.deepEqual(await fresh, { go: true, asked: true })
})

test('the spending rule cannot return an older yes after the login changes between promise continuations', async (t) => {
  const { confirm, services, change } = await desk(t)
  services.approval.requestMoney = async () => 'allowed-once'
  const result = confirm()
  queueMicrotask(change)
  assert.equal((await result).go, false)
})
