import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { quotaLine } from '../src/host/money.js'
import { fakeContext } from './fake-ctx.js'

// Muse: the person's money in the account gateway's ledger. Nothing here reaches a real gateway or a real card.
const UUID = '5b6f2a4e-8c3d-4e1a-9f70-2d6c1b0a7e11'
const TYPED = [{ role: 'user', source: { kind: 'user', rpcId: UUID }, content: [] }]
const FROM_CHAT_APP = [{ role: 'user', source: { kind: 'user', rpcId: 'feishu-om_1' }, content: [] }]
const SCHEDULED = [{ role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: '[SCHEDULE REMINDER]' }] }]
const ME = { mode: 'enforce', total_fen: 500_000, used_fen: 400_000, left_fen: 100_000, lead_name: '王五', admin: false, group: 'g:wang',
  dept: 'd:7', dept_name: '内容部', by_kind: [{ kind: 'chat', calls: 3, fen: 1200 }], week_fen: 7000, days_left: 100 }

function fakeLedger({ me = ME, transfer, booked = [] } = {}) {
  const calls = []
  return {
    calls,
    async loginIdentity() { return 'original-test-login' },
    async credit() { calls.push(['credit']); return typeof me === 'function' ? me() : me },
    async creditSummary(query) { calls.push(['summary', query]); return { by: query.by, from: query.from, to: query.to, rows: [{ key: 'chat', calls: 3, fen: 1200, held_fen: 0, estimated: 0 }] } },
    async creditWallets() { calls.push(['wallets']); return { mode: 'enforce', items: [{ id: 'g:wang', received_fen: 1000, given_fen: 0, spent_fen: 0, held_fen: 0, left_fen: 1000 }, { id: 'p:li', name: '李四', received_fen: 0, given_fen: 0, spent_fen: 0, held_fen: 0, left_fen: 0 }] } },
    async creditTransfers(wallet, _signal, expectedLogin) { calls.push(['transfers', wallet, expectedLogin]); return { wallet, items: booked.map(id => ({ request_key: `tx:wang:${id}`, from: 'g:wang', to: 'p:li', fen: 500, actor: '王五', via: 'muse', reason: null, at: 1 })) } },
    async creditTransfer(request) {
      calls.push(['transfer', request])
      if (transfer) return await transfer(request)
      return { repeated: false, legs: [{ from: request.from, to: request.to, fen: request.fen }], from: { id: request.from, received_fen: 0, given_fen: 0, spent_fen: 0, held_fen: 0, left_fen: 500 } }
    },
  }
}

async function start({ ledger = fakeLedger(), answer = async () => 'allowed-once' } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-money-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify({
    version: 1, mainBotIds: ['a'], agents: {}, exchanges: [], exchangeTurns: {}, questions: {}, views: {}, prefs: {}, revision: 0, rooms: {},
    bots: { a: { id: 'a', name: 'Muse', role: 'Boss', sessionId: 'a', createdAt: 1 }, b: { id: 'b', name: '制片 Bot', role: 'Production', sessionId: 'b', createdAt: 2 } },
  }))
  const ctx = fakeContext(), provided = {}, cards = []
  Object.assign(ctx, {
    workspaceRegistry: { get: () => undefined, resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {} },
    sessionController: { create: async () => ({ sessionId: 's1' }), resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup() {} } }), selectModel: async () => {} },
    sessionTitle: { rename: async () => {} }, sessions: { flush: async () => {} },
    provide: (name, value) => { provided[name] = value; return () => { delete provided[name] } },
  })
  const get = ctx.get
  ctx.get = name => (name === 'museAccount' ? ledger
    : name === 'approval' ? { requestMoney: async (request) => { cards.push(request); return await answer(request) } } : get?.call(ctx, name))
  const rt = createRuntime(ctx, { home })
  await rt.load()
  rt.eventsBackwards = async function* () {}
  const exec = (id = 'a', messages = TYPED, callId = 'call-1') => ({ agent: { id, session: { id, deriveMessages: () => messages } }, callId, signal: AbortSignal.timeout(60_000) })
  const tool = rt.companyTools.find(def => def.name === 'muse_quota')
  const call = async (args, ...rest) => JSON.parse(await tool.execute(args, exec(...rest)))
  const preStep = ctx.listeners.get('agent/pre-step').find(listener => String(listener).includes('quotaLevel'))
  const step = async (id = 'a') => (await preStep({ agent: { id }, signal: AbortSignal.timeout(60_000) }, async () => ({ kind: 'enter', messages: [] }))).messages
  return { rt, ctx, provided, ledger, cards, tool, exec, call, step, stop: async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) } }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0))

test('paid calls are labelled with the Bot a Session belongs to, and a Session of no Bot gets none', async (t) => {
  const { provided, stop } = await start()
  t.after(stop)
  const labels = provided.museCallLabels
  assert.ok(Object.isFrozen(labels))
  assert.deepEqual(labels.bot('a'), { id: 'a', name: 'Muse' })
  assert.deepEqual(labels.bot('b'), { id: 'b', name: '制片 Bot' })
  assert.equal(labels.bot('unknown-session'), undefined)
  assert.equal(labels.bot(undefined), undefined)
})

test('the labels service is withdrawn when the plugin unloads', async () => {
  const { provided, stop } = await start()
  assert.equal(typeof provided.museCallLabels?.bot, 'function')
  await stop()
  assert.equal(provided.museCallLabels, undefined)
})

test('the tool reads the person\'s money in yuan for the person\'s own turns, and never for a chat app', async (t) => {
  const { call, ledger, stop } = await start()
  t.after(stop)
  const me = await call({ action: 'me' })
  assert.equal(me.line, '账户额度（所有 Bot 合用，不是你这个任务的花费）：已用 80%，剩 ¥1,000.00（共 ¥5,000.00）；累计花在聊天 ¥12.00；组长 王五')
  assert.deepEqual([me.total_yuan, me.used_yuan, me.left_yuan, me.group_wallet], [5000, 4000, 1000, 'g:wang'])
  assert.deepEqual((await call({ action: 'summary', by: 'bot', who: 'group:wang', days: 7 })).rows, [{ key: 'chat', calls: 3, yuan: 12 }])
  assert.deepEqual(ledger.calls.find(([name]) => name === 'summary')[1].who, 'group:wang')
  assert.deepEqual((await call({ action: 'wallets' })).wallets.map(wallet => wallet.id), ['g:wang', 'p:li'])
  assert.equal((await call({ action: 'me' }, 'a', SCHEDULED)).state, 'done')
  const fromChat = await call({ action: 'me' }, 'a', FROM_CHAT_APP)
  assert.equal(fromChat.state, 'refused')
})

test('the line lists what the money went on, largest first, so transcription is not read as the whole of it', () => {
  const rows = [{ kind: 'asr', calls: 894, fen: 2341 }, { kind: 'chat', calls: 900, fen: 120_006 }, { kind: 'search', calls: 1, fen: 0.4 }]
  assert.equal(quotaLine({ ...ME, lead_name: '', by_kind: rows }),
    '账户额度（所有 Bot 合用，不是你这个任务的花费）：已用 80%，剩 ¥1,000.00（共 ¥5,000.00）；累计花在聊天 ¥1,200.06、转写 ¥23.41')
})

test('a turn another of the person\'s Bots started reads the person\'s own figures and nothing else', async (t) => {
  const { rt, call, ledger, stop } = await start()
  t.after(stop)
  const from = (senderSessionId, more = {}) => [{ role: 'user', source: { kind: 'bot', senderSessionId, ...more }, content: [] }]
  assert.equal((await call({ action: 'me' }, 'a', from('b'))).state, 'done')
  assert.equal((await call({ action: 'summary', by: 'bot' }, 'a', [...SCHEDULED, ...from('b')])).state, 'done')
  const others = [{ action: 'summary', who: 'all' }, { action: 'wallets' }, { action: 'transfers' }, { action: 'transfer', from: 'g:wang', to: 'p:li', yuan: 5 }]
  for (const args of others) assert.equal((await call(args, 'a', from('b'))).state, 'refused')
  assert.equal(ledger.calls.filter(([name]) => name !== 'credit' && name !== 'summary').length, 0)
  // Someone else behind the turn: another person, a sender nobody can name, a chat app's message beside it.
  for (const messages of [from('b', { principal: 'someone' }), from(undefined), [...from('b'), ...FROM_CHAT_APP]]) {
    assert.equal((await call({ action: 'me' }, 'a', messages)).state, 'refused')
  }
  // A sender that is a group's Session, and then one whose own chat a chat app reaches.
  rt.groupOwners.set('g1', { roomId: 'r1' })
  assert.equal((await call({ action: 'me' }, 'a', from('g1'))).state, 'refused')
  rt.imSharesChat = id => id === 'b'
  assert.equal((await call({ action: 'me' }, 'a', from('b'))).state, 'refused')
})

test('money moves once, as Muse, only for a message the owner typed in a Main Bot\'s own chat', async (t) => {
  const { call, ledger, stop } = await start()
  t.after(stop)
  const args = { action: 'transfer', from: 'g:wang', to: 'p:li', yuan: 5, reason: '剧本组' }
  for (const [id, messages] of [['a', SCHEDULED], ['a', FROM_CHAT_APP], ['b', TYPED]]) {
    assert.equal((await call(args, id, messages)).state, 'refused')
  }
  assert.equal(ledger.calls.filter(([name]) => name === 'transfer').length, 0)
  const done = await call(args)
  assert.equal(done.state, 'done')
  const sent = ledger.calls.filter(([name]) => name === 'transfer').map(([, request]) => request)
  assert.deepEqual(sent[0], { requestId: done.request_id, expectedLogin: 'original-test-login', from: 'g:wang', to: 'p:li', fen: 500, reason: '剧本组' })
  assert.match(done.request_id, /^mq-[0-9a-f]{40}$/u)
  // The same call gives the same request id; another call another one.
  assert.equal((await call(args)).request_id, done.request_id)
  assert.notEqual((await call(args, 'a', TYPED, 'call-2')).request_id, done.request_id)
  for (const bad of [{ yuan: 0 }, { yuan: 1.234 }, { to: 'g:wang' }, { from: 'bank' }]) {
    assert.equal((await call({ ...args, ...bad })).state, 'refused')
  }
})

test('the owner\'s own private chat in a chat app reads the person\'s money and moves none', async (t) => {
  const { rt, call, ledger, cards, stop } = await start()
  t.after(stop)
  const DM = [{ role: 'user', source: { kind: 'user', rpcId: 'im:feishu:om_9' }, content: [] }]
  const chat = personId => ({ conn: { id: 'c', paired: [{ id: 'owner-1' }] }, chatKey: 'k', chat: { kind: 'direct', personId } })
  rt.imSharesChat = () => false
  rt.imOriginOf = id => (id === 'a' ? chat('owner-1') : undefined)
  assert.equal((await call({ action: 'me' }, 'a', DM)).state, 'done')
  const args = { action: 'transfer', from: 'g:wang', to: 'p:li', yuan: 5, reason: '剧本组' }
  assert.equal((await call(args, 'a', DM)).state, 'refused')
  assert.equal((await call({ ...args, ask_owner: true }, 'a', DM)).state, 'refused')
  assert.equal(ledger.calls.filter(([name]) => name === 'transfer').length, 0)
  assert.deepEqual(cards, [])
  // Another person's chat reads nothing, whatever it is called.
  rt.imOriginOf = id => (id === 'a' ? chat('someone') : undefined)
  assert.equal((await call({ action: 'me' }, 'a', DM)).state, 'refused')
})

test('a lost answer is read back once and never sent again', async (t) => {
  const uncertain = async () => { throw Object.assign(new Error('lost'), { code: 'uncertain' }) }
  const lost = await start({ ledger: fakeLedger({ transfer: uncertain }) })
  t.after(lost.stop)
  const unknown = await lost.call({ action: 'transfer', from: 'g:wang', to: 'p:li', yuan: 5 })
  assert.equal(unknown.state, 'unknown')
  assert.match(unknown.guidance, /Do not send it again/)
  assert.deepEqual(lost.ledger.calls.map(([name]) => name), ['transfer', 'transfers'])
  assert.deepEqual(lost.ledger.calls[1], ['transfers', 'g:wang', 'original-test-login'])
  let requestId
  const ledger = fakeLedger({ transfer: async (request) => { requestId = request.requestId; ledger.booked = [request.requestId]; throw Object.assign(new Error('lost'), { code: 'uncertain' }) } })
  ledger.creditTransfers = async wallet => ({ wallet, items: [{ request_key: `tx:wang:${requestId}`, from: 'g:wang', to: 'p:li', fen: 500, actor: '王五', via: 'muse', reason: null, at: 1 }] })
  const found = await start({ ledger })
  t.after(found.stop)
  assert.equal((await found.call({ action: 'transfer', from: 'g:wang', to: 'p:li', yuan: 5 })).state, 'done')
  const refused = await start({ ledger: fakeLedger({ transfer: async () => { throw Object.assign(new Error('no'), { code: 'forbidden', reason: '你不能动这笔钱（只能分你管得着的额度）' }) } }) })
  t.after(refused.stop)
  assert.deepEqual(await refused.call({ action: 'transfer', from: 'company', to: 'p:li', yuan: 5 }), { state: 'failed', code: 'forbidden',
    reason: '你不能动这笔钱（只能分你管得着的额度）', guidance: 'The gateway refused: that money is outside what the signed-in person may read or move.' })
})

test('with ask_owner the money card decides, and nothing moves without a yes', async (t) => {
  const no = await start({ answer: async () => 'rejected' })
  t.after(no.stop)
  const answer = await no.call({ action: 'transfer', from: 'g:wang', to: 'p:li', yuan: 5, ask_owner: true })
  assert.equal(answer.state, 'not-confirmed')
  assert.match(no.cards[0].reason, /把 ¥5.00 从 g:wang 转到 p:li/)
  assert.equal(no.ledger.calls.filter(([name]) => name === 'transfer').length, 0)
  const yes = await start()
  t.after(yes.stop)
  assert.equal((await yes.call({ action: 'transfer', from: 'g:wang', to: 'p:li', yuan: 5, ask_owner: true })).state, 'done')
  assert.equal(yes.cards.length, 1)
})

test('a Bot\'s own chat hears its money when the used share passes another step, and a group never does', async (t) => {
  let me = { ...ME, used_fen: 100_000, left_fen: 400_000 }
  const { step, rt, stop } = await start({ ledger: fakeLedger({ me: () => me }) })
  t.after(stop)
  // The first step starts a read; nothing is said below the first step.
  assert.deepEqual(await step(), [])
  await settle(); await settle()
  assert.deepEqual(await step(), [])
  me = { ...ME }
  rt.quota.refresh()
  await settle(); await settle()
  const [said] = await step()
  assert.equal(said.content[0].text, '账户额度（所有 Bot 合用，不是你这个任务的花费）：已用 80%，剩 ¥1,000.00（共 ¥5,000.00）；累计花在聊天 ¥12.00；组长 王五')
  assert.deepEqual([said.source.kind, said.source.form, said.source.level], ['muse-quota', 'snapshot', 80])
  // Said once per step reached, again when money comes in.
  assert.deepEqual(await step(), [])
  me = { ...ME, total_fen: 1_000_000, left_fen: 600_000 }
  rt.quota.refresh()
  await settle(); await settle()
  assert.equal((await step())[0].source.level, 0)
  me = { ...ME, used_fen: 500_000, left_fen: 0 }
  rt.quota.refresh()
  await settle(); await settle()
  assert.equal((await step('b'))[0].content[0].text, '账户额度（所有 Bot 合用，不是你这个任务的花费）：已用 100%，剩 ¥0.00（共 ¥5,000.00）；累计花在聊天 ¥12.00；组长 王五')
  rt.groupOwners.set('room-a', { botId: 'a', roomId: 'r1' })
  assert.deepEqual(await step('room-a'), [])
})

test('changing the account clears the quota and ignores an earlier read that ends later', async (t) => {
  let me = () => ME
  const { ctx, call, rt, stop } = await start({ ledger: fakeLedger({ me: () => me() }) })
  t.after(stop)
  await call({ action: 'me' })
  assert.equal(rt.quota.current().lead_name, ME.lead_name)

  const began = Promise.withResolvers()
  const previous = Promise.withResolvers()
  me = () => { began.resolve(); return previous.promise }
  rt.quota.refresh()
  await began.promise
  const current = { ...ME, lead_name: '李四' }
  me = () => current
  await ctx.emit('muse-account/session-changed')
  const beforeRead = rt.quota.current()
  await settle()
  previous.resolve(ME)
  await settle()
  assert.equal(beforeRead, undefined)
  assert.deepEqual(rt.quota.current(), current)
})

test('a pending money confirmation cannot authorize a transfer for a different sign-in', async (t) => {
  const waiting = Promise.withResolvers()
  const answer = Promise.withResolvers()
  const { ctx, call, ledger, stop } = await start({ answer: () => { waiting.resolve(); return answer.promise } })
  t.after(stop)
  const move = call({ action: 'transfer', from: 'g:wang', to: 'p:li', yuan: 5, ask_owner: true })
  await waiting.promise
  await ctx.emit('muse-account/session-changed')
  answer.resolve('allowed-once')
  assert.equal((await move).state, 'refused')
  assert.equal(ledger.calls.some(([name]) => name === 'transfer'), false)
})

test('stopping after a transfer was sent keeps its uncertain receipt as a coded tool failure', async (t) => {
  const started = Promise.withResolvers()
  const cancelled = Promise.withResolvers()
  const aborter = new AbortController()
  const ledger = fakeLedger({ transfer: async (request) => {
    started.resolve(request)
    await cancelled.promise
    throw Object.assign(new Error('receipt interrupted'), { code: 'uncertain' })
  } })
  const { tool, exec, stop } = await start({ ledger })
  t.after(stop)
  const response = tool.execute({ action: 'transfer', from: 'g:wang', to: 'p:li', yuan: 5 }, { ...exec(), signal: aborter.signal })
  const sent = await started.promise
  aborter.abort()
  cancelled.resolve()
  await assert.rejects(response, (error) => {
    assert.equal(error.code, 'MUSE_CREDIT_TRANSFER_STOPPED')
    assert.ok(error.message.includes(`"request_id":"${sent.requestId}"`))
    assert.match(error.message, /outcome is still unknown/)
    return true
  })
  assert.deepEqual(ledger.calls.map(([name]) => name), ['transfer'])
})
