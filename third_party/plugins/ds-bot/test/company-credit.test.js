import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { fenOf, transferNumber } from '../src/host/company-credit.js'
import { fakeContext } from './fake-ctx.js'

// Muse: giving and taking back credit. A stand-in studio keeps balances and applied numbers; nothing here
// reaches a real one.
const TYPED = [{ role: 'user', source: { kind: 'user', rpcId: '5b6f2a4e-8c3d-4e1a-9f70-2d6c1b0a7e11' }, content: [] }]
const httpError = (status, message = 'x') => Object.assign(new Error(message), { status, code: 'JINGLIU_HTTP_ERROR' })

function studio({ unlimited = true, availableFen = 0 } = {}) {
  const people = [
    { userId: 1, name: '林岸', role: '管理员', group: '', balanceFen: 0, account: true, active: true, self: true },
    { userId: 2, name: '周砚', role: '大组长', group: '林岸', balanceFen: 5000, account: true, active: true, self: false },
    { userId: 3, name: '吴桐', role: '生成师', group: '周砚', balanceFen: 0, account: true, active: true, self: false },
    { userId: 4, name: '吴桐', role: '生成师', group: '林岸', balanceFen: 0, account: true, active: true, self: false },
    { userId: 5, name: '离岗', role: '生成师', group: '林岸', balanceFen: 100, account: true, active: false, self: false },
    { userId: 1_000_001, name: '新人', role: '', group: '', balanceFen: 0, account: false, active: true, self: false },
  ]
  const applied = new Map(), log = []
  const apply = (request) => {
    if (applied.has(request.requestId)) return applied.get(request.requestId)
    const person = people.find(entry => entry.userId === request.userId)
    person.balanceFen += request.kind === 'grant' ? request.amountFen : -request.amountFen
    const transfer = { ...request, availableFen: person.balanceFen }
    applied.set(request.requestId, transfer)
    return transfer
  }
  const desk = {
    read: async () => { log.push('read'); return structuredClone({ role: unlimited ? '管理员' : '大组长', unlimited, availableFen, enforced: false, people }) },
    find: async (number) => { log.push('find'); return applied.get(number) ?? null },
    send: async (request) => { log.push('send'); return apply(request) },
    unchanged: async () => true,
  }
  return { people, applied, log, apply, desk, sends: () => log.filter(entry => entry === 'send').length, balance: id => people.find(entry => entry.userId === id).balanceFen }
}

// `limit` 0 asks for every transfer, the way the rest of these tests expect; the limit tests set their own.
async function start({ side = studio(), answer = async () => 'allowed-once', service = true, approval = true, policy, override, limit = 0, spend } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-credit-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify({
    version: 1, mainBotIds: ['a'], agents: {}, exchanges: [], exchangeTurns: {}, questions: {}, views: {}, prefs: { spend: { limitYuan: limit, ...spend } }, revision: 0, rooms: {},
    bots: { a: { id: 'a', name: 'Muse', role: 'Boss', sessionId: 'a', createdAt: 1 }, b: { id: 'b', name: 'Feishu chat', role: 'Chat', sessionId: 'b', createdAt: 2 } },
  }))
  const ctx = fakeContext(), questions = [], listeners = []
  Object.assign(ctx, {
    workspaceRegistry: { get: () => undefined, resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {} },
    sessionController: { create: async () => ({ sessionId: 's1' }), resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup() {} } }), selectModel: async () => {} },
    sessionTitle: { rename: async () => {} }, sessions: { flush: async () => {} },
  })
  const on = ctx.on
  ctx.on = (name, listener, options) => { if (name === 'approval/request') listeners.push(listener); return on.call(ctx, name, listener, options) }
  const get = ctx.get
  ctx.get = name => (name === 'jingliuConnection' && service ? { creditDesk: async () => side.desk }
    : name === 'approval' ? (approval ? { config: { policy }, overrideOf: () => override,
      // Money is asked through requestMoney, under every policy; the ordinary request is never used for it.
      request: async () => { throw new Error('credit must be asked through requestMoney') },
      requestMoney: async (request) => { questions.push(request); return await answer(request) } } : undefined) : get?.call(ctx, name))
  const rt = createRuntime(ctx, { home })
  rt.creditRecheckMs = 0
  await rt.load()
  const tool = rt.companyTools.find(def => def.name === 'company_credit')
  let calls = 0
  const run = (args, { id = 'a', messages = TYPED, callId = `call-${calls += 1}`, signal } = {}) =>
    tool.execute(args, { agent: { id, session: { id, deriveMessages: () => messages } }, callId, ...(signal ? { signal } : {}) })
  return { rt, side, run, questions, listeners, json: async (...args) => JSON.parse(await run(...args)), stop: async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) } }
}

test('amounts are whole fen in range, and a call always has the same number', () => {
  assert.deepEqual([2000, 0.01, 12.34, 1_000_000].map(fenOf), [200_000, 1, 1234, 100_000_000])
  for (const bad of [0, -1, 0.001, 12.345, 1_000_000.01, Number.NaN, Infinity, '5', undefined]) assert.equal(fenOf(bad), null)
  assert.equal(transferNumber('s', 'c'), transferNumber('s', 'c'))
  assert.notEqual(transferNumber('s', 'c'), transferNumber('s', 'd'))
  assert.notEqual(transferNumber('ab', 'c'), transferNumber('a', 'bc'))
  assert.match(transferNumber('s', 'c'), /^[a-f0-9]{48}$/)
})

test('a grant asks with the person, amount and balance, then moves once', async (t) => {
  const { side, json, questions, stop } = await start()
  t.after(stop)
  assert.deepEqual(await json({ action: 'grant', person: '周砚', amount: 2000 }), { state: 'done', action: 'grant', person: '周砚', user_id: 2, amount: '2,000.00 积分', balance: '2,050.00 积分' })
  assert.equal(side.balance(2), 205_000)
  assert.equal(questions.length, 1)
  assert.equal(questions[0].toolName, 'company_credit')
  assert.equal(questions[0].reason, '给 周砚（大组长 · 林岸，编号 2）分配 2,000.00 积分。\n余额 50.00 积分 → 2,050.00 积分。\n管理员分配，不扣你的积分，记为未审批')
})

test('nothing moves without the owner\'s own yes', async (t) => {
  for (const outcome of ['rejected', 'cancelled', 'unavailable']) {
    const { side, json, stop } = await start({ answer: async () => outcome })
    t.after(stop)
    assert.equal((await json({ action: 'grant', person: '周砚', amount: 1 })).state, 'not-confirmed')
    assert.equal((await json({ action: 'revoke', person: '周砚', amount: 1 })).state, 'not-confirmed')
    assert.equal(side.sends(), 0)
  }
  const { side, json, stop } = await start({ approval: false })
  t.after(stop)
  assert.equal((await json({ action: 'grant', person: '周砚', amount: 1 })).state, 'refused')
  const broken = await start({ answer: async () => { throw new Error('outside an open turn') } })
  t.after(broken.stop)
  assert.equal((await broken.json({ action: 'grant', person: '周砚', amount: 1 })).state, 'refused')
  assert.equal(side.sends() + broken.side.sends(), 0)
})

test('the card is asked under every permission mode, 完全权限 included, and never moves without a yes', async (t) => {
  for (const settings of [{ policy: 'never' }, { policy: 'ask', override: 'never' }, { policy: 'never', override: 'ask' }, {}]) {
    const asked = await start(settings)
    t.after(asked.stop)
    assert.equal((await asked.json({ action: 'grant', person: '周砚', amount: 1 })).state, 'done')
    assert.deepEqual([asked.questions.length, asked.side.sends()], [1, 1])
    const refused = await start({ ...settings, answer: async () => 'rejected' })
    t.after(refused.stop)
    assert.equal((await refused.json({ action: 'grant', person: '周砚', amount: 1 })).state, 'not-confirmed')
    assert.deepEqual([refused.questions.length, refused.side.sends()], [1, 0])
  }
})

test('below the owner\'s limit a transfer goes ahead without a card, from the limit up it is asked', async (t) => {
  const { side, json, questions, stop } = await start({ limit: 1000 })
  t.after(stop)
  assert.equal((await json({ action: 'grant', person: '周砚', amount: 999.99 })).state, 'done')
  assert.deepEqual([questions.length, side.sends()], [0, 1])
  assert.equal((await json({ action: 'grant', person: '周砚', amount: 1000 })).state, 'done')
  assert.deepEqual([questions.length, side.sends()], [1, 2])
  assert.match(questions[0].reason, /分配 1,000\.00 积分/)
})

test('credit follows the spending limit until it has its own', async (t) => {
  const own = await start({ limit: 100_000, spend: { creditLimitYuan: 10 } })
  t.after(own.stop)
  await own.json({ action: 'grant', person: '周砚', amount: 9 })
  assert.equal(own.questions.length, 0)
  await own.json({ action: 'grant', person: '周砚', amount: 10 })
  assert.equal(own.questions.length, 1)
  const follows = await start({ limit: 50 })
  t.after(follows.stop)
  await follows.json({ action: 'grant', person: '周砚', amount: 49 })
  assert.equal(follows.questions.length, 0)
})

test('small transfers that add up to the limit within the window are asked, and a window of 0 lets each stand alone', async (t) => {
  let now = 1_000_000
  const first = await start({ limit: 1000 })
  t.after(first.stop)
  first.rt.spendNow = () => now
  for (let index = 0; index < 2; index += 1) assert.equal((await first.json({ action: 'grant', person: '周砚', amount: 400 })).state, 'done')
  assert.equal(first.questions.length, 0)
  await first.json({ action: 'grant', person: '周砚', amount: 400 })
  assert.equal(first.questions.length, 1)
  assert.match(first.questions[0].reason, /分配 400\.00 积分/)
  // An hour later the unasked 800 no longer counts.
  now += 61 * 60_000
  await first.json({ action: 'grant', person: '周砚', amount: 400 })
  assert.equal(first.questions.length, 1)
  const alone = await start({ limit: 1000, spend: { windowMinutes: 0 } })
  t.after(alone.stop)
  for (let index = 0; index < 5; index += 1) await alone.json({ action: 'grant', person: '周砚', amount: 400 })
  assert.equal(alone.questions.length, 0)
})

test('every call asks again: a yes is never remembered', async (t) => {
  const { side, json, questions, stop } = await start()
  t.after(stop)
  await json({ action: 'grant', person: '周砚', amount: 1 })
  await json({ action: 'grant', person: '周砚', amount: 1 })
  assert.deepEqual([questions.length, side.sends()], [2, 2])
})

test('chat apps, other people, other Bots, schedules and other chats are refused before anything is read', async (t) => {
  const { rt, side, run, questions, stop } = await start()
  t.after(stop)
  for (const action of ['list', 'grant', 'revoke']) {
    assert.match(await run({ action, person: '周砚', amount: 1 }, { id: 'b' }), /Only a Main Bot/)
    for (const source of [{ kind: 'user', rpcId: 'im:feishu:1' }, { kind: 'user', principal: { kind: 'member' } }, { kind: 'bot', role: 'request' }, { kind: 'schedule' }]) {
      assert.match(await run({ action, person: '周砚', amount: 1 }, { messages: [...TYPED, { role: 'user', source }] }), /ask in Muse/)
    }
  }
  const originOf = rt.imOriginOf
  rt.imOriginOf = () => ({ chatKey: 'feishu' })
  assert.match(await run({ action: 'grant', person: '周砚', amount: 1 }), /ask in Muse/)
  rt.imOriginOf = originOf
  rt.imSharesChat = () => true
  for (const action of ['list', 'grant', 'revoke']) assert.match(await run({ action, person: '周砚', amount: 1 }), /Settings → IM/)
  assert.deepEqual([side.log, questions], [[], []])
})

test('the team\'s own approval answers, which chat apps and the phone use, never see this tool', async (t) => {
  const { rt, listeners, stop } = await start()
  t.after(stop)
  assert.ok(listeners.length > 0)
  const opened = []
  rt.onApproval((kind, data) => opened.push([kind, data.tool]))
  const request = (toolName, extra) => ({ agent: { id: 'a', session: { id: 'a' } }, toolName, reason: 'x', ...extra })
  for (const listener of listeners) assert.equal(await listener(request('company_credit'), async () => 'rejected'), 'rejected')
  // Any request that spends money is kept from them too, whatever tool names it.
  for (const listener of listeners) assert.equal(await listener(request('jingliu_run', { money: true }), async () => 'rejected'), 'rejected')
  assert.deepEqual([rt.approvalsView(), opened], [[], []])
  const other = listeners.map(listener => listener(request('shell'), async () => 'rejected'))
  assert.deepEqual(opened, [['open', 'shell']])
  await Promise.all(other)
})

test('a confirmation that no longer holds moves nothing', async (t) => {
  const cases = {
    balance: side => { side.people[1].balanceFen += 1 },
    name: side => { side.people[1].name = '别人' },
    gone: side => { side.people.splice(1, 1) },
    role: side => { const read = side.desk.read; side.desk.read = async () => ({ ...await read(), unlimited: false }) },
    login: side => { side.desk.unchanged = async () => false },
    chat: (_side, rt) => { rt.imSharesChat = () => true },
  }
  for (const [name, change] of Object.entries(cases)) {
    const side = studio()
    let live
    const { rt, json, stop } = await start({ side, answer: async () => { change(side, live); return 'allowed-once' } })
    live = rt
    t.after(stop)
    assert.equal((await json({ action: 'grant', person: '周砚', amount: 1 })).state, 'refused', name)
    assert.equal(side.sends(), 0, name)
  }
  const side = studio(), controller = new AbortController()
  const stopped = await start({ side, answer: async () => { controller.abort(); return 'allowed-once' } })
  t.after(stopped.stop)
  assert.equal((await stopped.json({ action: 'grant', person: '周砚', amount: 1 }, { signal: controller.signal })).state, 'refused')
  const messages = [...TYPED]
  const steered = await start({ side, answer: async () => { messages.push({ role: 'user', source: { kind: 'bot', role: 'request' } }); return 'allowed-once' } })
  t.after(steered.stop)
  assert.equal((await steered.json({ action: 'grant', person: '周砚', amount: 1 }, { messages })).state, 'refused')
  assert.equal(side.sends(), 0)
})

test('a lost answer is looked up, never sent again', async (t) => {
  const side = studio(), send = side.desk.send
  side.desk.send = async (request) => { await send(request); throw new Error('timeout') }
  const { json, stop } = await start({ side })
  t.after(stop)
  assert.equal((await json({ action: 'grant', person: '周砚', amount: 2000 })).state, 'done')
  assert.deepEqual([side.sends(), side.balance(2)], [1, 205_000])
})

test('an unknown outcome says so, warns on the next question and stops once it turns out to have arrived', async (t) => {
  const side = studio()
  let late
  side.desk.send = async (request) => { side.log.push('send'); late = request; throw httpError(502) }
  const { json, questions, stop } = await start({ side, answer: async () => (questions.length === 1 ? 'allowed-once' : 'rejected') })
  t.after(stop)
  const unknown = await json({ action: 'grant', person: '周砚', amount: 2000 })
  assert.equal(unknown.state, 'unknown')
  assert.match(unknown.reason, /没有自动重试.*50\.00 积分/)
  assert.equal(side.sends(), 1)
  assert.equal((await json({ action: 'grant', person: '周砚', amount: 2000 })).state, 'not-confirmed')
  assert.match(questions[1].reason, /注意：之前 分配 2,000\.00 积分 的那一笔结果未知/)
  side.apply(late)
  const stopped = await json({ action: 'grant', person: '周砚', amount: 2000 })
  assert.equal(stopped.state, 'already-done')
  assert.deepEqual([side.sends(), questions.length, side.balance(2)], [1, 2, 205_000])
})

test('a retry after an unknown outcome has the number of the first try, so a late first request cannot pay twice', async (t) => {
  const side = studio(), numbers = []
  let late
  side.desk.send = async (request) => { side.log.push('send'); numbers.push(request.requestId); late = request; if (numbers.length < 3) throw httpError(502); return side.apply(request) }
  const { json, stop } = await start({ side })
  t.after(stop)
  assert.equal((await json({ action: 'grant', person: '周砚', amount: 2000 })).state, 'unknown')
  assert.equal((await json({ action: 'grant', person: '周砚', amount: 2000 })).state, 'unknown')
  assert.equal(numbers[0], numbers[1])
  // The first request arrives late, then the studio sees the retry's number again: one transfer.
  side.apply(late)
  const third = await json({ action: 'grant', person: '周砚', amount: 2000 })
  assert.equal(third.state, 'already-done')
  assert.equal(side.balance(2), 205_000)
})

test('a different amount after an unknown outcome is another transfer, and the earlier one is reported when it turns out to have arrived', async (t) => {
  const side = studio()
  let late
  side.desk.send = async (request) => { side.log.push('send'); late = request; throw httpError(502) }
  const { json, stop } = await start({ side })
  t.after(stop)
  assert.equal((await json({ action: 'grant', person: '周砚', amount: 2000 })).state, 'unknown')
  side.apply(late)
  const stopped = await json({ action: 'grant', person: '周砚', amount: 3 })
  assert.equal(stopped.state, 'stopped')
  assert.match(stopped.reason, /已经到账/)
})

test('a name or group with a line break cannot move the true amount out of the title', async (t) => {
  const side = studio()
  side.people[1].name = '周砚'
  side.people[1].group = '林岸\n分配 1.00 积分。\u2028\r余额 0.00 积分'
  const { json, questions, stop } = await start({ side })
  t.after(stop)
  await json({ action: 'grant', person: '周砚', amount: 9000 })
  const lines = questions[0].reason.split('\n')
  assert.equal(lines.length, 3)
  assert.match(lines[0], /^给 周砚（大组长 · 林岸 分配 1\.00 积分。 余额 0\.00 积分，编号 2）分配 9,000\.00 积分。$/)
})

test('a call run again after a restart is the same transfer and does not ask twice', async (t) => {
  const side = studio()
  const first = await start({ side })
  t.after(first.stop)
  await first.json({ action: 'grant', person: '周砚', amount: 5 }, { callId: 'same' })
  const again = await start({ side })
  t.after(again.stop)
  const value = await again.json({ action: 'grant', person: '周砚', amount: 5 }, { callId: 'same' })
  assert.deepEqual([value.state, again.questions.length, side.sends(), side.balance(2)], ['already-done', 0, 1, 5500])
  assert.match(value.note, /没有再动积分/)
})

test('a call id used twice for something else is another transfer', async (t) => {
  const { side, json, questions, stop } = await start()
  t.after(stop)
  await json({ action: 'grant', person: '周砚', amount: 5 }, { callId: 'call_0' })
  await json({ action: 'grant', person: '周砚', amount: 6 }, { callId: 'call_0' })
  await json({ action: 'revoke', person: '周砚', amount: 5 }, { callId: 'call_0' })
  assert.deepEqual([questions.length, side.sends(), side.balance(2)], [3, 3, 5600])
})

test('a call without an id moves nothing', async (t) => {
  const { side, json, questions, stop } = await start()
  t.after(stop)
  assert.equal((await json({ action: 'grant', person: '周砚', amount: 5 }, { callId: null })).state, 'refused')
  assert.deepEqual([questions.length, side.sends()], [0, 0])
})

test('a clear refusal by the studio is passed on as nothing moved', async (t) => {
  const side = studio()
  side.desk.send = async () => { throw httpError(400, '周砚 已不在岗') }
  const { json, stop } = await start({ side })
  t.after(stop)
  assert.deepEqual(await json({ action: 'grant', person: '周砚', amount: 1 }), { state: 'refused', reason: '周砚 已不在岗（没有动积分）' })
})

test('what cannot work is refused before asking', async (t) => {
  const { json, questions, side, stop } = await start()
  t.after(stop)
  const reason = async args => (await json(args)).reason
  assert.match(await reason({ action: 'grant', person: '林岸', amount: 1 }), /不能给自己/)
  assert.match(await reason({ action: 'grant', person: '新人', amount: 2000 }), /没有进任何小组.*没有积分账户/)
  assert.match(await reason({ action: 'grant', person: '离岗', amount: 1 }), /不在岗/)
  assert.match(await reason({ action: 'revoke', person: '周砚', amount: 51 }), /不够收回/)
  assert.match(await reason({ action: 'grant', person: '周', amount: 1 }), /完整姓名/)
  assert.match(await reason({ action: 'grant', amount: 1 }), /给谁/)
  assert.match(await reason({ action: 'grant', person: '吴桐', amount: 1 }), /2 个人.*3（生成师 · 周砚）、4（生成师 · 林岸）/)
  assert.match(await reason({ action: 'grant', person: '周砚', user_id: 3, amount: 1 }), /编号 3 是 吴桐/)
  assert.match(await reason({ action: 'grant', user_id: 99, amount: 1 }), /没有编号 99/)
  assert.match(await reason({ action: 'grant', person: '周砚', amount: 0.001 }), /两位小数/)
  assert.deepEqual([questions.length, side.sends()], [0, 0])
  assert.equal((await json({ action: 'grant', person: '吴桐', user_id: 4, amount: 1 })).user_id, 4)
  assert.equal((await json({ action: 'revoke', person: '周砚', amount: 50 })).balance, '0.00 积分')
  assert.match(questions.at(-1).reason, /^从 周砚.*收回 50\.00 积分。\n余额 50\.00 积分 → 0\.00 积分。\n收回后不进任何人的账户$/)
})

test('a lead spends their own credit', async (t) => {
  const { json, questions, stop } = await start({ side: studio({ unlimited: false, availableFen: 10_000 }) })
  t.after(stop)
  assert.match((await json({ action: 'grant', person: '周砚', amount: 101 })).reason, /你的余额 100\.00 积分，不够/)
  await json({ action: 'grant', person: '周砚', amount: 30 })
  assert.match(questions[0].reason, /从你的余额扣，你还剩 70\.00 积分$/)
})

test('list shows balances, roles, missing accounts and that charging is off', async (t) => {
  const { json, stop } = await start()
  t.after(stop)
  const all = await json({ action: 'list' })
  assert.deepEqual([all.my_role, all.my_balance, all.charging, all.matched], ['管理员', '不限', '关（余额为 0 也能生成）', 6])
  assert.deepEqual(all.people.at(-1), { name: '新人', user_id: 1_000_001, role: '未进组', balance: '0.00 积分', account: '没有积分账户' })
  assert.equal((await json({ action: 'list', person: '大组长' })).matched, 1)
})

test('a caller without a role, an old studio and a missing connection are explained', async (t) => {
  const member = studio()
  member.desk.read = async () => { throw Object.assign(new Error('当前账号在镜流不是管理员或组长，不能查看和分配积分。'), { code: 'JINGLIU_CREDIT_NOT_MANAGER' }) }
  const a = await start({ side: member })
  t.after(a.stop)
  assert.match((await a.json({ action: 'list' })).reason, /不是管理员或组长/)
  const old = studio()
  old.desk.find = async () => { throw Object.assign(new Error('镜流还没有更新到支持在 Muse 里分配积分的版本。'), { code: 'JINGLIU_CREDIT_UNSUPPORTED' }) }
  const b = await start({ side: old })
  t.after(b.stop)
  assert.match((await b.json({ action: 'grant', person: '周砚', amount: 1 })).reason, /还没有更新/)
  assert.deepEqual([b.questions.length, old.sends()], [0, 0])
  const c = await start({ service: false })
  t.after(c.stop)
  assert.match(await c.run({ action: 'list' }), /not connected/)
})
