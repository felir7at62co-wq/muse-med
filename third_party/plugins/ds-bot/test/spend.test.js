import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { OWNER_ONLY_TOOLS } from '../src/host/constants.js'
import { SPEND_DEFAULTS, spendLimits } from '../src/shared/spend-limit.js'
import { fakeContext } from './fake-ctx.js'

// Muse: when spending money needs the owner's own yes. Nothing here reaches a real studio or a real card.
const UUID = '5b6f2a4e-8c3d-4e1a-9f70-2d6c1b0a7e11'
const TYPED = [{ role: 'user', source: { kind: 'user', rpcId: UUID }, content: [] }]

async function start({ answer = async () => 'allowed-once', prefs = {}, approval = true } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-spend-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify({
    version: 1, mainBotIds: ['a'], agents: {}, exchanges: [], exchangeTurns: {}, questions: {}, views: {}, prefs, revision: 0, rooms: {},
    bots: { a: { id: 'a', name: 'Muse', role: 'Boss', sessionId: 'a', createdAt: 1 }, b: { id: 'b', name: '制片 Bot', role: 'Production', sessionId: 'b', createdAt: 2 } },
  }))
  const ctx = fakeContext(), questions = [], provided = {}
  Object.assign(ctx, {
    workspaceRegistry: { get: () => undefined, resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {} },
    sessionController: { create: async () => ({ sessionId: 's1' }), resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup() {} } }), selectModel: async () => {} },
    sessionTitle: { rename: async () => {} }, sessions: { flush: async () => {} },
    provide: (name, value) => { provided[name] = value; return () => { delete provided[name] } },
  })
  const get = ctx.get
  ctx.get = name => (name === 'approval' ? (approval ? { requestMoney: async (request) => { questions.push(request); return await answer(request) }, request: async () => { throw new Error('money is asked through requestMoney') } } : undefined) : get?.call(ctx, name))
  const rt = createRuntime(ctx, { home })
  await rt.load()
  const exec = (id = 'a', messages = TYPED, extra = {}) => ({ agent: { id, session: { id, deriveMessages: () => messages } }, callId: 'call-1', toolName: 'paid_render', ...extra })
  const confirm = (fen, { id, messages, tool = 'paid_render', ...extra } = {}) => rt.spend.confirm({ exec: exec(id, messages, extra), kind: 'spend', tool, fen, reason: '出片\n预计 ¥12.00', nothing: '没有提交' })
  const limit = rt.companyTools.find(def => def.name === 'spend_limit')
  const setLimit = (args, id = 'a', messages = TYPED) => limit.execute(args, exec(id, messages))
  return { rt, ctx, questions, provided, exec, confirm, setLimit, json: async (...args) => JSON.parse(await setLimit(...args)), stop: async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) } }
}

test('the limit and the window have defaults, and unusable saved values fall back to them', () => {
  assert.deepEqual(spendLimits(undefined), { limitYuan: 1000, windowMinutes: 0 })
  assert.deepEqual(spendLimits({ spend: { limitYuan: 300 } }), { limitYuan: 300, windowMinutes: 0 })
  assert.deepEqual(spendLimits({ spend: { limitYuan: 300, windowMinutes: 0 } }), { limitYuan: 300, windowMinutes: 0 })
  assert.deepEqual(spendLimits({ spend: { limitYuan: -1, windowMinutes: 99_999 } }), { limitYuan: 1000, windowMinutes: 0 })
  assert.deepEqual(SPEND_DEFAULTS, { limitYuan: 1000, windowMinutes: 0 })
})

test('below the limit a spend goes ahead without a card, from the limit up the owner is asked', async (t) => {
  const { confirm, questions, stop } = await start()
  t.after(stop)
  assert.deepEqual(await confirm(99_999), { go: true, asked: false })
  assert.equal(questions.length, 0)
  assert.deepEqual(await confirm(100_000), { go: true, asked: true })
  assert.equal(questions.length, 1)
  assert.deepEqual([questions[0].toolName, questions[0].callId, questions[0].reason], ['paid_render', 'call-1', '出片\n预计 ¥12.00'])
})

test('the money card carries what the spend costs while it is asked: fen, or null when unpriced', async (t) => {
  const seen = []
  const box = {}
  const { rt, confirm, stop } = await start({ answer: async (request) => { seen.push(box.rt.moneyCosts.get(request.callId)); return 'allowed-once' } })
  box.rt = rt
  t.after(stop)
  await confirm(100_000)
  await confirm(undefined)
  assert.deepEqual(seen, [100_000, null])
  assert.equal(rt.moneyCosts.size, 0, 'nothing stays once the card is answered')
})

test('a refused, lost or unanswered card means nothing is done, and each says which', async (t) => {
  for (const [outcome, state, text] of [['rejected', 'not-confirmed', /没有得到确认，没有提交/], ['cancelled', 'not-confirmed', /没有得到确认/], ['unavailable', 'not-confirmed', /没有能确认的窗口，没有提交/]]) {
    const { confirm, stop } = await start({ answer: async () => outcome })
    t.after(stop)
    const answer = await confirm(500_000)
    assert.deepEqual([answer.go, answer.state], [false, state])
    assert.match(answer.reason, text)
  }
  const thrown = await start({ answer: async () => { throw new Error('approval.requestMoney(): tool "x" was not named to allowMoneyAsks().') } })
  t.after(thrown.stop)
  assert.match((await thrown.confirm(500_000)).reason, /确认窗口暂时不可用/)
  const absent = await start({ approval: false })
  t.after(absent.stop)
  assert.match((await absent.confirm(500_000)).reason, /这里不能弹出确认/)
})

test('a cost that could not be worked out counts as big', async (t) => {
  const { confirm, questions, stop } = await start()
  t.after(stop)
  assert.deepEqual(await confirm(undefined), { go: true, asked: true })
  assert.equal(questions.length, 1)
  const away = await confirm(undefined, { messages: [{ role: 'user', source: { kind: 'schedule' } }] })
  assert.equal(away.go, false)
  assert.match(away.reason, /价格没有算出来，按大额处理/)
})

test('a limit of 0 asks for every spend, a free one included', async (t) => {
  const { confirm, questions, stop } = await start({ prefs: { spend: { limitYuan: 0 } } })
  t.after(stop)
  await confirm(0)
  await confirm(1)
  assert.equal(questions.length, 2)
})

test('the window is off by default: each spend stands alone, however many go ahead', async (t) => {
  const { confirm, questions, stop } = await start()
  t.after(stop)
  for (let index = 0; index < 5; index += 1) assert.equal((await confirm(90_000)).asked, false)
  assert.equal(questions.length, 0)
})

test('with a window set, what went ahead unasked counts toward the limit, so many small calls cannot add up unseen', async (t) => {
  let now = 5_000_000
  const { rt, confirm, questions, stop } = await start({ prefs: { spend: { windowMinutes: 60 } } })
  t.after(stop)
  rt.spendNow = () => now
  assert.equal((await confirm(40_000)).asked, false)
  assert.equal((await confirm(40_000)).asked, false)
  // 800 yuan already went ahead: this 300 makes 1,100.
  const third = await confirm(30_000)
  assert.deepEqual([third.go, third.asked], [true, true])
  assert.equal(questions.length, 1)
  // A spend that was asked and confirmed is the owner's own decision and does not count toward the next one.
  assert.equal((await confirm(15_000)).asked, false)
  assert.equal(questions.length, 1)
  now += 60 * 60_000 + 1
  assert.equal((await confirm(15_000)).asked, false)
  assert.equal((await confirm(80_000)).asked, false)
  assert.equal((await confirm(10_000)).asked, true)
})

test('where nobody is watching, a spend that would be asked is refused at once and nothing waits for a card', async (t) => {
  const { rt, confirm, questions, stop } = await start()
  t.after(stop)
  const big = 500_000
  const asking = { schedule: [{ role: 'user', source: { kind: 'schedule' } }], 'another Bot': [...TYPED, { role: 'user', source: { kind: 'bot', role: 'request' } }],
    'a chat app': [{ role: 'user', source: { kind: 'user', rpcId: 'im:feishu:1' } }], 'a connected chat account': [{ role: 'user', source: { kind: 'user', rpcId: `feishu-${UUID}` } }],
    'a data station notice': [{ role: 'user', source: { kind: 'user', rpcId: 'station:d-1' } }], 'another person': [{ role: 'user', source: { kind: 'user', rpcId: UUID, principal: { kind: 'member' } } }] }
  for (const [name, messages] of Object.entries(asking)) {
    const answer = await confirm(big, { messages })
    assert.equal(answer.go, false, name)
    assert.match(answer.reason, /需要你本人确认.*没有人能确认.*请在 Muse 里直接对这个 Bot 说/, name)
  }
  // A sub-task, a group member's hidden chat and an unknown session have no owner at a window.
  assert.equal((await confirm(big, { id: 'child' })).go, false)
  rt.groupOwners.set('g1', { botId: 'b', roomId: 'r' })
  assert.equal((await confirm(big, { id: 'g1' })).go, false)
  rt.imOriginOf = () => ({ chatKey: 'feishu' })
  assert.equal((await confirm(big, { id: 'b' })).go, false)
  assert.equal(questions.length, 0)
  // The owner's own typing in a Bot's own chat is asked, and a small spend needs nobody.
  rt.imOriginOf = () => undefined
  assert.equal((await confirm(big, { id: 'b' })).asked, true)
  assert.equal((await confirm(100, { messages: asking.schedule })).go, true)
})

test('the other plugins reach the rule through one service that only ever asks about paid work', async (t) => {
  const { provided, questions, exec, stop } = await start()
  t.after(stop)
  const museSpend = provided.museSpend
  assert.ok(museSpend)
  assert.equal(Object.isFrozen(museSpend), true)
  // whoAsked answers which turn asked; muse-account's console tools read it from this service.
  assert.deepEqual(Object.keys(museSpend), ['confirm', 'ask', 'preview', 'whoAsked'])
  const answer = await museSpend.confirm({ exec: exec('b'), kind: 'other', tool: 'paid_image', fen: 500_000, reason: 'r', nothing: 'n' })
  assert.deepEqual(answer, { go: true, asked: true })
  assert.equal(questions.length, 1)
})

test('ask puts every request on the money card, whatever the cost, and refuses at once where nobody can answer', async (t) => {
  const outcome = { value: 'allowed-once' }
  const { provided, questions, exec, stop } = await start({ answer: async () => outcome.value })
  t.after(stop)
  const ask = request => provided.museSpend.ask({ tool: 'video_generate', reason: '出片确认 · 剧\n预计 ¥0.00', nothing: '没有提交', ...request })
  assert.deepEqual(await ask({ exec: exec('b'), fen: 0, kind: 'other' }), { go: true })
  assert.equal(questions.length, 1)
  assert.deepEqual([questions[0].toolName, questions[0].reason], ['video_generate', '出片确认 · 剧\n预计 ¥0.00'])
  outcome.value = 'rejected'
  assert.deepEqual(await ask({ exec: exec('b') }), { go: false, state: 'not-confirmed', reason: '没有得到确认，没有提交。' })
  const away = await ask({ exec: exec('b', [{ role: 'user', source: { kind: 'schedule' } }]) })
  assert.equal(away.go, false)
  assert.equal(away.state, 'refused')
  assert.match(away.reason, /^需要你本人确认.*没有人能确认，没有提交/)
  assert.equal((await ask({ exec: exec('child') })).state, 'refused')
  assert.equal(questions.length, 2)
})

test('both lists of owner-only confirmations name the same tools, and the limit tool is one of them', async () => {
  const { OWNER_ONLY_TOOLS: chatSide } = await import('../../dsh-im/plugin-src/host/modern-harness-api.mjs')
  assert.deepEqual([...OWNER_ONLY_TOOLS].sort(), [...chatSide].sort())
  assert.ok(OWNER_ONLY_TOOLS.has('spend_limit'))
})

test('the limit tool reads at once, lowers at once and raises only on the owner\'s card', async (t) => {
  const { rt, json, questions, answer, stop } = await (async () => {
    const run = { answer: 'allowed-once' }
    const started = await start({ answer: async () => run.answer, prefs: { spend: { windowMinutes: 60 } } })
    return { ...started, answer: run }
  })()
  t.after(stop)
  assert.deepEqual(await json({ action: 'get' }), { state: 'done', limit_yuan: 1000, window_minutes: 60 })
  assert.deepEqual(await json({ action: 'set', limit_yuan: 300 }), { state: 'done', limit_yuan: 300, window_minutes: 60 })
  assert.equal(questions.length, 0)
  assert.deepEqual(rt.state.prefs.spend, { windowMinutes: 60, limitYuan: 300 })
  // Raising asks, with before and after on the card.
  assert.equal((await json({ action: 'set', limit_yuan: 5000 })).limit_yuan, 5000)
  assert.equal(questions.length, 1)
  assert.equal(questions[0].toolName, 'spend_limit')
  assert.match(questions[0].reason, /付费工作 ¥300\.00 → ¥5,000\.00。/)
  assert.doesNotMatch(questions[0].reason, /累计窗口/)
  assert.match(questions[0].reason, /低于新门槛的花费不再问你/)
  // A shorter window loosens too; a no-op does not.
  await json({ action: 'set', window_minutes: 10 })
  assert.equal(questions.length, 2)
  await json({ action: 'set', limit_yuan: 5000 })
  assert.equal(questions.length, 2)
  await json({ action: 'set', limit_yuan: 100 })
  assert.equal(questions.length, 2)
})

test('a refused card leaves the limit as it was, and a bad value or a bare set changes nothing', async (t) => {
  const { rt, json, questions, stop } = await start({ answer: async () => 'rejected', prefs: { spend: { limitYuan: 200 } } })
  t.after(stop)
  const refused = await json({ action: 'set', limit_yuan: 9000 })
  assert.equal(refused.state, 'not-confirmed')
  assert.deepEqual(rt.state.prefs.spend, { limitYuan: 200 })
  for (const args of [{ action: 'set' }, { action: 'set', limit_yuan: -1 }, { action: 'set', limit_yuan: 1e9 }, { action: 'set', window_minutes: 5000 }]) {
    assert.equal((await json(args)).state, 'refused', JSON.stringify(args))
  }
  assert.equal(questions.length, 1)
  assert.deepEqual(rt.state.prefs.spend, { limitYuan: 200 })
})

test('only a Main Bot\'s own chat, for what the owner typed, can read or change the limit', async (t) => {
  const { rt, setLimit, questions, stop } = await start()
  t.after(stop)
  assert.match(await setLimit({ action: 'get' }, 'b'), /Only a Main Bot/)
  for (const source of [{ kind: 'schedule' }, { kind: 'bot', role: 'request' }, { kind: 'user', rpcId: 'im:feishu:1' }, { kind: 'user', rpcId: 'station:d-1' }]) {
    assert.match(await setLimit({ action: 'set', limit_yuan: 100_000 }, 'a', [{ role: 'user', source }]), /ask in Muse/)
  }
  rt.imSharesChat = () => true
  assert.match(await setLimit({ action: 'set', limit_yuan: 100_000 }), /Settings → IM/)
  assert.deepEqual([questions.length, rt.state.prefs.spend], [0, undefined])
})

test('the settings page saves the limit, and null returns to the defaults', async (t) => {
  const { rt, stop } = await start()
  t.after(stop)
  assert.deepEqual(await rt.spend.setLimits({ limitYuan: 250 }), { limitYuan: 250, windowMinutes: 0 })
  assert.deepEqual(await rt.spend.setLimits({ windowMinutes: 30 }), { limitYuan: 250, windowMinutes: 30 })
  await assert.rejects(rt.spend.setLimits({ limitYuan: -5 }), { code: 'bot/invalid' })
  await assert.rejects(rt.spend.setLimits({ windowMinutes: 'x' }), { code: 'bot/invalid' })
  assert.deepEqual(rt.state.prefs.spend, { limitYuan: 250, windowMinutes: 30 })
  assert.deepEqual(await rt.spend.setLimits({ limitYuan: null, windowMinutes: null }), { limitYuan: 1000, windowMinutes: 0 })
  assert.equal(rt.state.prefs.spend, undefined)
})

test('preview says beforehand whether a spend would be asked and why, without asking or counting it', async (t) => {
  const { provided, exec, questions, stop } = await start({ prefs: { spend: { limitYuan: 300 } } })
  t.after(stop)
  const preview = fen => provided.museSpend.preview({ exec: exec(), fen })
  assert.deepEqual(preview(29_999), { card: false, why: '低于确认门槛 ¥300.00，不问主人直接提交。' })
  assert.deepEqual(preview(30_000), { card: true, why: '这一笔 ¥300.00 达到了确认门槛 ¥300.00，会在花钱卡上问主人。' })
  assert.deepEqual(preview(undefined), { card: true, why: '价格没有算出来，按大额处理，会在花钱卡上问主人。' })
  const away = provided.museSpend.preview({ exec: exec('a', [{ role: 'user', source: { kind: 'schedule' } }]), fen: undefined })
  assert.equal(away.card, true)
  assert.match(away.why, /没有人能确认，会被拒绝。$/u)
  assert.equal(questions.length, 0)
})

test('preview says a spend would be refused where no money card can be shown', async (t) => {
  const { provided, exec, stop } = await start({ approval: false })
  t.after(stop)
  assert.deepEqual(provided.museSpend.preview({ exec: exec(), fen: undefined }),
    { card: true, why: '价格没有算出来，按大额处理，要主人确认，但这里不能弹出确认，会被拒绝。' })
})
