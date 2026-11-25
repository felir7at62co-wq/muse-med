import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { askedInMuse, typedInMuse } from '../src/host/company.js'
import { fakeContext } from './fake-ctx.js'

// Muse: company data reaches only the person at this Muse, through a Main Bot's own chat.
const UUID = '5b6f2a4e-8c3d-4e1a-9f70-2d6c1b0a7e11'
const TYPED = [{ role: 'user', source: { kind: 'user', rpcId: UUID }, content: [] }]
const members = [
  { id: 'u1', name: '林一', department: '制作部 / 一组', admin: false, disabled: false, requestsToday: 4, devices: [{ name: '林一的电脑', role: 'local', platform: 'macOS', botStatus: 'running', mainBot: 'Muse', activeTasks: 1 }] },
  { id: 'u2', name: '林一一', department: '制作部 / 二组', admin: false, disabled: false, requestsToday: null, devices: [] },
  { id: 'u3', name: '周二', department: null, admin: true, disabled: false, requestsToday: 0, devices: [] },
]
const answers = {
  adminSystems: async () => ({ at: 1, exportedAt: 0, services: [{ id: 'gateway', name: '账号网关', state: 'running', since: 'Fri', restarts: 0, version: 'r36' }], routes: [] }),
  adminPeople: async () => ({ at: 1, organization: 'ready', departments: [{ id: 'd1', name: '制作部 / 一组' }, { id: 'd2', name: '制作部 / 二组' }], total: 3, online: 1, members }),
  adminSpend: async request => ({ at: 1, exportedAt: 0, ...request, totals: { requests: 1, people: 1, failed: 0, yuan: 2, unpricedRequests: 0 }, days: [{ dayStart: 0, requests: 1, yuan: 2 }], ranking: [{ key: 'k', label: '制作部', sub: '2 人', requests: 1, yuan: 2 }], ranked: 1 }),
  adminRecords: async request => ({ at: 1, exportedAt: 0, range: request.range, next: null, rows: [{ id: 'r1', startedAt: 0, name: '林一', department: '制作部 / 一组', provider: 'p', model: 'm', state: 'failed', httpStatus: 402, inputTokens: 1, cacheReadTokens: 0, outputTokens: 1, durationMs: 1234, yuan: null }] }),
}

async function start(service = answers, jingliu) {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-company-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify({
    version: 1, mainBotIds: ['a'], agents: {}, exchanges: [], exchangeTurns: {}, questions: {}, views: {}, prefs: {}, revision: 0,
    bots: { a: { id: 'a', name: 'Muse', role: 'Boss', sessionId: 'a', createdAt: 1 }, b: { id: 'b', name: 'Feishu chat', role: 'Chat', sessionId: 'b', createdAt: 2 } },
    rooms: {},
  }))
  const ctx = fakeContext(), asked = []
  Object.assign(ctx, {
    workspaceRegistry: { get: () => undefined, resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {} },
    sessionController: { create: async () => ({ sessionId: 's1' }), resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup() {} } }), selectModel: async () => {} },
    sessionTitle: { rename: async () => {} }, sessions: { flush: async () => {} },
  })
  const museAccount = service && Object.fromEntries(Object.entries(service).map(([name, run]) => [name, async request => { asked.push([name, request]); return await run(request) }]))
  const get = ctx.get
  ctx.get = name => (name === 'museAccount' ? museAccount : name === 'jingliuConnection' ? jingliu : get?.call(ctx, name))
  const rt = createRuntime(ctx, { home })
  await rt.load()
  const tool = rt.companyTools.find(def => def.name === 'company_status')
  const run = (args, { id = 'a', messages = TYPED } = {}) => tool.execute(args, { agent: { id, session: { id, deriveMessages: () => messages } } })
  return { rt, run, asked, json: async (...args) => JSON.parse(await run(...args)), stop: async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) } }
}

test('only a message typed in Muse counts as asking', () => {
  const from = source => [{ role: 'user', source }]
  assert.equal(askedInMuse(TYPED), true)
  assert.equal(askedInMuse([...TYPED, { role: 'assistant' }, { role: 'user', source: { kind: 'user-question-reply' } }]), true)
  assert.equal(askedInMuse([...TYPED, { role: 'user', source: { kind: 'time-context', form: 'context' } }]), true)
  for (const source of [{ kind: 'user', rpcId: 'im:feishu:1' }, { kind: 'user', principal: { kind: 'member', id: 'u2' } }, { kind: 'bot', role: 'request' }, { kind: 'schedule' }, { kind: 'user-question-reply' }]) assert.equal(askedInMuse(from(source)), false)
  assert.equal(askedInMuse([...TYPED, ...from({ kind: 'bot', role: 'request' })]), false)
  assert.equal(askedInMuse([]), false)
})

test('a message counts as the owner\'s only with the id the Muse page gave it', () => {
  assert.equal(typedInMuse({ kind: 'user', rpcId: UUID }), true)
  assert.equal(typedInMuse({ kind: 'user', rpcId: UUID.toUpperCase() }), true)
  const refused = [
    { kind: 'user' }, { kind: 'user', rpcId: undefined }, { kind: 'user', rpcId: `station:${UUID}` }, { kind: 'user', rpcId: 'station:d-1' },
    { kind: 'user', rpcId: `feishu-${UUID}` }, { kind: 'user', rpcId: `office-${UUID}` }, { kind: 'user', rpcId: `im-${UUID}` }, { kind: 'user', rpcId: `im:feishu:${UUID}` },
    { kind: 'user', rpcId: `${UUID}-steer` }, { kind: 'user', rpcId: ` ${UUID}` }, { kind: 'user', rpcId: 7 },
    { kind: 'user', rpcId: UUID, principal: { kind: 'member' } }, { kind: 'bot', rpcId: UUID }, { kind: 'schedule', rpcId: UUID }, undefined, null,
  ]
  for (const source of refused) assert.equal(typedInMuse(source), false, JSON.stringify(source))
})

test('data station notices and chat accounts that are not linked to a Bot never count as the owner typing', () => {
  const from = rpcId => [{ role: 'user', source: { kind: 'user', rpcId } }]
  for (const rpcId of ['station:delivery-1', 'feishu-0c3f', 'office-77', 'wecomapp-1', 'dingtalk-1', 'discord-1', 'telegram-1', 'weixin-1', 'wecom-1', 'im:telegram:1']) assert.equal(askedInMuse(from(rpcId)), false, rpcId)
})

test('every asking message of the turn must be the owner\'s own: a request through another Bot does not become theirs by their typing while it runs', () => {
  const request = { role: 'user', source: { kind: 'bot', role: 'request' } }
  const call = { role: 'assistant', content: [{ type: 'text', text: 'on it' }, { type: 'tool-call', id: 'c1', name: 'read', arguments: '{}' }] }
  const result = { role: 'tool', content: [] }
  const reply = { role: 'assistant', content: [{ type: 'text', text: 'done' }] }
  // The owner types while the Bot works on the other Bot's request: the answer still goes back to that Bot.
  assert.equal(askedInMuse([request, call, result, ...TYPED]), false)
  assert.equal(askedInMuse([...TYPED, call, result, request]), false)
  assert.equal(askedInMuse([request, ...TYPED]), false)
  // A request that was answered is over; what the owner types next is a new turn.
  assert.equal(askedInMuse([request, call, result, reply, ...TYPED]), true)
  assert.equal(askedInMuse([...TYPED, call, result, reply, request]), false)
  // A turn that was cut short carries its asker into the next one.
  assert.equal(askedInMuse([request, call, ...TYPED]), false)
  // An answer to a question card goes by the message before the question.
  const answer = { role: 'user', source: { kind: 'user-question-reply' } }
  assert.equal(askedInMuse([...TYPED, call, reply, answer]), true)
  assert.equal(askedInMuse([request, call, reply, answer]), false)
})

test('a chat Bot, another Bot\'s request, a schedule and a chat app get no company data', async (t) => {
  const { rt, run, asked, stop } = await start()
  t.after(stop)
  assert.match(await run({ view: 'spend' }, { id: 'b' }), /Only a Main Bot/)
  for (const source of [{ kind: 'user', rpcId: 'im:feishu:1' }, { kind: 'user', rpcId: 'station:d-1' }, { kind: 'user', rpcId: 'feishu-0c3f' }, { kind: 'bot', role: 'request' }, { kind: 'schedule' }]) {
    assert.match(await run({ view: 'spend' }, { messages: [...TYPED, { role: 'user', source }] }), /ask in Muse/)
  }
  const originOf = rt.imOriginOf
  rt.imOriginOf = () => ({ chatKey: 'feishu' })
  assert.match(await run({ view: 'spend' }), /ask in Muse/)
  rt.imOriginOf = originOf
  assert.equal(typeof originOf, 'function')
  assert.deepEqual(asked, [])
})

test('systems say whether this Muse reaches Jingliu', async (t) => {
  const reached = await start(answers, { balance: async () => ({ unlimited: false, available: '80.50' }) })
  t.after(reached.stop)
  const value = await reached.json({ view: 'systems' })
  assert.equal(value.services[0].name, '账号网关')
  assert.deepEqual(value.thisMuse, [{ name: '镜流', reachable: true, credit: '80.50' }])
  const refused = await start(answers, { balance: async () => { throw new Error('unauthorized') } })
  t.after(refused.stop)
  assert.equal((await refused.json({ view: 'systems' })).thisMuse[0].reachable, false)
  const without = await start()
  t.after(without.stop)
  assert.equal('thisMuse' in await without.json({ view: 'systems' }), false)
})

test('people are searched by name, department and connection, without account ids', async (t) => {
  const { json, stop } = await start()
  t.after(stop)
  const group = await json({ view: 'people', query: '一组' })
  assert.deepEqual(group.people.map(person => person.name), ['林一'])
  assert.equal('id' in group.people[0], false)
  assert.equal((await json({ view: 'people', online: true })).matched, 1)
  assert.equal((await json({ view: 'people' })).matched, 3)
})

test('records resolve a person and a department by name and refuse an unclear one', async (t) => {
  const { json, run, asked, stop } = await start()
  t.after(stop)
  const value = await json({ view: 'records', person: '林一', department: '一组', range: '7d', status: 'failed', limit: 500 })
  assert.deepEqual(asked.at(-1), ['adminRecords', { range: '7d', limit: 50, account: 'u1', department: 'd1', status: 'failed' }])
  assert.deepEqual([value.records[0].seconds, value.records[0].httpStatus, 'id' in value.records[0]], [1.2, 402, false])
  assert.match(await run({ view: 'records', person: '林' }), /fits 2 people: 林一, 林一一/)
  assert.match(await run({ view: 'records', person: '不存在' }), /No person is named/)
  assert.equal((await json({ view: 'spend', range: 'today' })).range, '7d')
  assert.equal((await json({ view: 'spend' })).ranking[0].label, '制作部')
})

test('a refused or unreachable console is explained, and a Muse without the service does not offer the tool', async (t) => {
  const refused = await start({ ...answers, adminPeople: async () => { throw Object.assign(new Error('x'), { code: 'muse-admin/administrator-required' }) }, adminSpend: async () => { throw new Error('boom') } })
  t.after(refused.stop)
  assert.match(await refused.run({ view: 'people' }), /not a company administrator/)
  assert.match(await refused.run({ view: 'spend' }), /cannot be reached/)
  assert.equal(refused.rt.companyOffered(), true)
  const absent = await start(null)
  t.after(absent.stop)
  assert.equal(absent.rt.companyOffered(), false)
  assert.match(await absent.run({ view: 'people' }), /cannot be reached/)
})

test('a Main Bot that other people reach in a chat app gives no company data', async (t) => {
  const { rt, run, json, asked, stop } = await start()
  t.after(stop)
  const connect = (chats, fields = {}) => { rt.state.im = { connections: { c: { id: 'c', platform: 'feishu', botId: 'a', enabled: true, paired: [{ id: 'owner' }], chats, ...fields } } } }
  const refused = [
    [{ g: { kind: 'group', manual: true, follow: true } }], [{ g: { kind: 'group', target: { botId: 'a' } } }], [{ p: { kind: 'direct', manual: true, personId: 'someone' } }],
    [{ p: { kind: 'direct', target: { botId: 'a' } } }], [{}, { chatBots: false }],
  ]
  for (const [chats, fields] of refused) {
    connect(chats, fields)
    assert.equal(rt.imSharesChat('a'), true)
    assert.match(await run({ view: 'spend' }), /Settings → IM/)
  }
  assert.deepEqual(asked, [])
  const open = [
    [{}], [{ g: { kind: 'group' } }], [{ g: { kind: 'group', manual: true } }], [{ p: { kind: 'direct' } }], [{ p: { kind: 'direct', manual: true, personId: 'owner' } }],
    [{ g: { kind: 'group', target: { botId: 'b' } } }], [{ g: { kind: 'group', target: { botId: 'a' } } }, { enabled: false }],
  ]
  for (const [chats, fields] of open) {
    connect(chats, fields)
    assert.equal(rt.imSharesChat('a'), false)
    assert.equal((await json({ view: 'spend' })).view, 'spend')
  }
})
