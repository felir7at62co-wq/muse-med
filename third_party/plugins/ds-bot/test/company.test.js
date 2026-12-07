import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { askedInMuse, ownerChatRefusal, ownerInMuse, typedInMuse, whoAsked } from '../src/host/company.js'
import { fakeContext } from './fake-ctx.js'

// Muse: company data reaches only the person at this Muse, through a Main Bot's own chat.
const UUID = '5b6f2a4e-8c3d-4e1a-9f70-2d6c1b0a7e11'
const TYPED = [{ role: 'user', source: { kind: 'user', rpcId: UUID }, content: [] }]
const members = [
  { id: 'u1', name: '林一', department: '制作部 / 一组', disabled: false, lead: ['u3'] },
  { id: 'u2', name: '林一一', department: '制作部 / 二组', disabled: false, lead: [] },
  { id: 'u3', name: '周二', department: '—', disabled: true, lead: ['gone'] },
]
const usagePerson = (account, name, department, tokens, image, video) => ({ account, name, department, tokens, calls: 2, split: { image, video }, totalFen: image + video, images: image > 0 ? 1 : 0, videos: video > 0 ? 1 : 0, unpriced: 0 })
const answers = {
  adminSystems: async () => ({ at: 1, services: [{ id: 'gateway', name: '账号网关', state: 'running', since: 'Fri', restarts: 0, version: 'r36' }], routes: [] }),
  adminPeople: async () => ({ at: 1, organizationAt: 0, members }),
  adminUsage: async request => ({ at: 1, exportedAt: 0, ...request, scope: { role: 'admin', everyone: true }, mediaConnected: true,
    totals: { tokens: { input: 9000, output: 1000, cacheRead: 4000 }, chatCalls: 6, imageFen: 150, videoFen: 1200, images: 1, videos: 1, unpriced: 1, totalFen: 1350 },
    series: [{ dayStart: 0, tokens: 10000, image: 150, video: 1200 }],
    people: [usagePerson('u2', '林一一', '制作部 / 二组', 2000, 0, 1200), usagePerson('u1', '林一', '制作部 / 一组', 5000, 150, 0), usagePerson('u3', '周二', '制作部 / 一组', 3000, 0, 0)],
    models: [{ kind: 'video', provider: 'jubian', model: 'seedance', fen: 1200, count: 1, unit: '条', unpriced: 1 }, { kind: 'language', provider: 'deepseek', model: 'deepseek-v4', tokens: 10000, count: 6, unit: '次' }] }),
  adminRecords: async request => ({ at: 1, exportedAt: 0, range: request.range, next: null, rows: [{ id: 'r1', startedAt: 0, name: '林一', department: '制作部 / 一组', provider: 'p', model: 'm', state: 'failed', httpStatus: 402, inputTokens: 1, cacheReadTokens: 0, outputTokens: 1, durationMs: 1234 }] }),
}

async function start(service = answers) {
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
  ctx.get = name => (name === 'museAccount' ? museAccount : get?.call(ctx, name))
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

test('who asked is decided from each message\'s own source, not from who runs the tool', async (t) => {
  const { rt, stop } = await start()
  t.after(stop)
  // A room member's Bot whose own chat a chat app reaches, and one whose chat stays inside this account.
  Object.assign(rt, {
    imSharesChat: id => id === 'reached',
    imOriginOf: id => id === 'answering' ? { connId: 'c1', chatKey: 'k1', at: 1 } : undefined,
  })
  // `ownKind` keeps a source's own `kind` (a Bot message, a schedule); everything else is a person's message here.
  // `origin` is the Session's own header: a child session a subagent opened marks itself there.
  const ask = (source, { id = 'a', ownKind = false, origin } = {}) => whoAsked(rt, {
    agent: { id, session: { id, header: origin === undefined ? {} : { origin },
      deriveMessages: () => [{ role: 'user', source: ownKind ? source : { kind: 'user', ...source } }] } },
  })
  const typed = { rpcId: UUID }
  // The owner typing here, in their own chat.
  assert.equal(ask(typed), 'owner')
  assert.equal(ask(typed, { id: 'b' }), 'owner')
  // Another person using this Muse, and a message nothing names the writer of.
  assert.equal(ask({ rpcId: UUID, principal: { kind: 'member', id: 'u2' } }), 'elsewhere')
  assert.equal(ask({}), 'elsewhere')
  // A data station's notice asks nothing: a turn holding one may read and never changes anything.
  assert.equal(ask({ rpcId: 'station:data' }), 'chat')
  // A message that looks like the owner's own, in a chat a chat app reaches.
  assert.equal(ask(typed, { id: 'reached' }), 'chat')
  assert.equal(ask({ kind: 'user', rpcId: 'im:feishu:1' }), 'chat')
  // Another app's message in this Session: dsh-im's own ids, whatever the platform.
  for (const rpcId of ['feishu-1', 'office-2', 'wecom-3', 'dingtalk-4']) assert.equal(ask({ rpcId }), 'chat', rpcId)
  // A Bot relaying a chat app's message, a Bot whose chat a chat app reaches, and a Bot with no sender at all.
  assert.equal(ask({ kind: 'bot', senderSessionId: 'answering' }, { ownKind: true }), 'chat')
  assert.equal(ask({ kind: 'bot', senderSessionId: 'reached' }, { ownKind: true }), 'chat')
  assert.equal(ask({ kind: 'bot' }, { ownKind: true }), 'elsewhere')
  // A schedule whose message names no task the person made is `account`, which asks the card. A Bot's turn is asked like
  // the owner's own typing, because a Bot's chat may be one that a chat app answers into.
  assert.equal(ask({ kind: 'schedule' }, { ownKind: true }), 'account')
  assert.equal(ask({ kind: 'bot', senderSessionId: 'own' }, { ownKind: true }), 'elsewhere')
  // A Bot speaking for a group, and a session a subagent opened: neither is the owner's own turn.
  rt.groupOwners.set('roomy', { botId: 'a', roomId: 'r1' })
  assert.equal(ask({ kind: 'schedule' }, { ownKind: true, id: 'roomy' }), 'chat')
  assert.equal(ask(typed, { id: 'roomy' }), 'chat')
  assert.equal(ask(typed, { origin: 'subagent' }), 'elsewhere')
  assert.equal(ask({ kind: 'schedule' }, { ownKind: true, origin: 'subagent' }), 'elsewhere')
  // One message from elsewhere decides the whole turn, and answering a card continues the turn that asked.
  const turn = (sources) => whoAsked(rt, { agent: { id: 'a', session: { id: 'a', deriveMessages: () => sources.map(source => ({ role: 'user', source })) } } })
  // The owner's own typing mixed with anything else is not the owner's own turn: a change would take a card nobody asked for.
  assert.equal(turn([{ kind: 'user', rpcId: UUID }, { kind: 'schedule' }]), 'elsewhere')
  assert.equal(turn([{ kind: 'user', rpcId: UUID }, { kind: 'user', principal: { kind: 'member', id: 'u2' } }]), 'elsewhere')
  assert.equal(turn([{ kind: 'schedule' }, { kind: 'user', rpcId: 'feishu-1' }]), 'chat')
  assert.equal(turn([{ kind: 'user', rpcId: UUID }, { kind: 'user', rpcId: 'station:data' }]), 'chat')
  // In a Bot's own chat, the owner's answer to a question card is theirs even with no message before it.
  assert.equal(turn([{ kind: 'user-question-reply' }]), 'owner')
})

test('the owner\'s answer to a question card in their Bot\'s own private chat is their own word, whichever turn put the card', async (t) => {
  const { rt, run, asked, stop } = await start()
  t.after(stop)
  Object.assign(rt, { imSharesChat: id => id === 'reached', imOriginOf: () => undefined })
  const report = { role: 'user', source: { kind: 'bot', senderSessionId: 'own' } }
  const card = { role: 'assistant', content: [{ type: 'text', text: '两件都做吗？' }] }
  const answer = (extra = {}) => ({ role: 'user', source: { kind: 'user-question-reply', callId: 'q1', outcome: 'answered', ...extra } })
  const exec = (messages, id = 'a') => ({ agent: { id, session: { id, header: {}, deriveMessages: () => messages } } })
  const who = (messages, id) => whoAsked(rt, exec(messages, id))
  // Another Bot's report put the card; the owner's answer there counts as their typing 好, and a card may follow it.
  assert.equal(who([report, card, answer()]), 'owner')
  assert.equal(ownerChatRefusal(rt, exec([report, card, answer()])), undefined)
  // A message that arrives after the answer counts by its own source.
  assert.equal(who([report, card, answer(), report]), 'elsewhere')
  assert.notEqual(ownerChatRefusal(rt, exec([report, card, answer(), report])), undefined)
  // An answer that names another person using this Muse is theirs, also on a card the owner's own typing put.
  const principal = { kind: 'member', id: 'u2' }
  assert.equal(who([report, card, answer({ principal })]), 'elsewhere')
  assert.equal(who([...TYPED, card, answer({ principal })]), 'elsewhere')
  assert.notEqual(ownerChatRefusal(rt, exec([...TYPED, card, answer({ principal })])), undefined)
  // A chat app's answer carries its request id and goes by the turn that put the card.
  assert.equal(who([report, card, answer({ rpcId: 'im:feishu:1' })]), 'elsewhere')
  assert.equal(who([...TYPED, card, answer({ rpcId: 'im:feishu:1' })]), 'owner')
  // Only in a Bot's own private chat: not one a chat app shares, not a group, not a Session that is no Bot's chat.
  assert.equal(who([report, card, answer()], 'reached'), 'chat')
  rt.groupOwners.set('roomy', { botId: 'a', roomId: 'r1' })
  assert.equal(who([report, card, answer()], 'roomy'), 'chat')
  assert.equal(who([report, card, answer()], 'plain'), 'elsewhere')
  // Company data and moving money still take a message the owner typed.
  assert.equal(askedInMuse([report, card, answer()]), false)
  assert.match(await run({ view: 'usage' }, { messages: [report, card, answer()] }), /ask in Muse/)
  assert.deepEqual(asked, [])
})

test('a member\'s turn in this account\'s own group is the room\'s, called by the owner\'s typing or by the Bots alone', async (t) => {
  const { rt, stop } = await start()
  t.after(stop)
  const rooms = { own: { id: 'own', sessionId: 'own-s', members: ['a', 'b'] }, mixed: { id: 'mixed', members: ['a', 'gone'] }, chatty: { id: 'chatty', members: ['a', 'b'] } }
  Object.assign(rt, {
    roomOf: id => rooms[id],
    botOf: id => (id === 'a' || id === 'b' ? { id } : undefined),
    sessionOfRoom: room => room.sessionId ?? room.id,
    imSharesRoom: id => id === 'chatty',
    imOriginOf: () => undefined,
  })
  rt.groupOwners.set('in-own', { botId: 'a', roomId: 'own' })
  rt.groupOwners.set('in-mixed', { botId: 'a', roomId: 'mixed' })
  rt.groupOwners.set('in-chatty', { botId: 'a', roomId: 'chatty' })
  const relay = (roomId, voices) => ({ kind: 'bot', form: 'relay', role: 'room', roomId, senderName: 'You', ...(voices ? { voices } : {}) })
  const turn = (id, ...sources) => whoAsked(rt, { agent: { id, session: { id, deriveMessages: () => sources.map(source => ({ role: 'user', source })) } } })
  assert.equal(turn('in-own', relay('own', 'owner')), 'room')
  assert.equal(turn('in-own', relay('own', 'bots')), 'room')
  assert.equal(turn('in-own', relay('own', 'owner'), relay('own', 'bots')), 'room')
  // Someone other than the owner spoke, a relay from before lines were marked, another group's relay, and anything
  // else in the turn: a group relay names no sender, so it reads nothing, as before.
  assert.equal(turn('in-own', relay('own', 'others')), 'elsewhere')
  assert.equal(turn('in-own', relay('own', 'owner'), relay('own', 'others')), 'elsewhere')
  assert.equal(turn('in-own', relay('own')), 'elsewhere')
  assert.equal(turn('in-own', relay('mixed', 'owner')), 'elsewhere')
  assert.equal(turn('in-own', relay('own', 'owner'), { kind: 'schedule' }), 'elsewhere')
  assert.equal(turn('in-own', relay('own', 'owner'), { kind: 'user', rpcId: 'feishu-1' }), 'elsewhere')
  // A member that is no Bot of this team, a group a chat app writes into, and one a chat app's turn is answering.
  assert.equal(turn('in-mixed', relay('mixed', 'owner')), 'elsewhere')
  assert.equal(turn('in-chatty', relay('chatty', 'owner')), 'elsewhere')
  rt.imOriginOf = id => (id === 'own-s' ? { connId: 'c1', chatKey: 'k1', at: 1 } : undefined)
  assert.equal(turn('in-own', relay('own', 'owner')), 'elsewhere')
  rt.imOriginOf = () => undefined
  // A subagent of a member is no member's turn.
  assert.equal(whoAsked(rt, { agent: { id: 'in-own', session: { id: 'in-own', header: { origin: 'subagent' }, deriveMessages: () => [{ role: 'user', source: relay('own', 'owner') }] } } }), 'elsewhere')
})

test('the owner\'s own private chat in a chat app is the owner\'s, and no one else\'s chat is', async (t) => {
  const { rt, run, asked, stop } = await start()
  t.after(stop)
  // DS Bot names a connection's owner as its first paired person; a direct chat of that person is the owner talking.
  const paired = [{ id: 'owner-1', name: '我' }, { id: 'friend', name: '同事' }]
  const chat = (personId, kind = 'direct') => ({ conn: { id: 'c1', paired }, chatKey: 'k1', chat: { kind, personId } })
  const said = source => ({ role: 'user', source })
  const relay = { kind: 'user', rpcId: 'im:feishu:om_1' }
  const turn = (messages, { id = 'a', origin = chat('owner-1'), shared = false } = {}) => {
    rt.imOriginOf = sessionId => (sessionId === id ? origin ?? undefined : undefined)
    rt.imSharesChat = () => shared
    return whoAsked(rt, { agent: { id, session: { id, header: {}, deriveMessages: () => messages } } })
  }
  // The owner's private chat, in the main Bot's chat and in another Bot's own chat.
  assert.equal(turn([said(relay)]), 'owner')
  assert.equal(turn([said(relay)], { id: 'b' }), 'owner')
  // What the owner typed in Muse in the same turn is theirs as well.
  assert.equal(turn([said(relay), said({ kind: 'user', rpcId: UUID })]), 'owner')
  // The first paired person only: another paired person's chat, a group the owner is in, and a chat other people's chats reach.
  assert.equal(turn([said(relay)], { origin: chat('friend') }), 'chat')
  assert.equal(turn([said(relay)], { origin: chat('owner-1', 'group') }), 'chat')
  assert.equal(turn([said(relay)], { shared: true }), 'chat')
  // A chat nothing resolved the origin of, and a connection with nobody paired.
  assert.equal(turn([said(relay)], { origin: null }), 'chat')
  assert.equal(turn([said(relay)], { origin: { conn: { id: 'c1', paired: [] }, chatKey: 'k1', chat: { kind: 'direct', personId: 'owner-1' } } }), 'chat')
  // Another person's word, a local API token's message, another Bot's request, a schedule and a data station's notice in the
  // same turn, and a subagent's session, are not the owner's.
  assert.equal(turn([said({ ...relay, principal: { kind: 'member', id: 'u2' } })]), 'elsewhere')
  assert.equal(turn([said({ kind: 'user', rpcId: 'api:key:run' })]), 'chat')
  assert.equal(turn([said(relay), said({ kind: 'bot', role: 'request', senderSessionId: 'x' })]), 'chat')
  assert.notEqual(turn([said(relay), said({ kind: 'schedule' })]), 'owner')
  assert.equal(turn([said(relay), said({ kind: 'user', rpcId: 'station:d-1' })]), 'chat')
  rt.imOriginOf = id => (id === 'a' ? chat('owner-1') : undefined)
  assert.equal(whoAsked(rt, { agent: { id: 'a', session: { id: 'a', header: { origin: 'subagent' }, deriveMessages: () => [said(relay)] } } }), 'elsewhere')
  // A group's Bot session is a room's turn, never the owner's.
  rt.groupOwners.set('roomy', { botId: 'a', roomId: 'r1' })
  assert.equal(turn([said(relay)], { id: 'roomy' }), 'chat')
  rt.groupOwners.delete('roomy')
  // What moves money, opens a card or changes who releases still takes Muse alone.
  const exec = (messages, origin) => {
    rt.imOriginOf = sessionId => (sessionId === 'a' ? origin : undefined)
    return { agent: { id: 'a', session: { id: 'a', header: {}, deriveMessages: () => messages } } }
  }
  assert.equal(ownerInMuse(rt, exec([said({ kind: 'user', rpcId: UUID })], undefined)), true)
  assert.equal(ownerInMuse(rt, exec([said(relay)], chat('owner-1'))), false)
  assert.match(ownerChatRefusal(rt, exec([said(relay)], chat('owner-1'))), /不是你在 Muse 里亲手打的字/)
  // Reads of company data follow the same line: the owner's private chat reads, anyone else's does not.
  rt.imSharesChat = () => false
  rt.imOriginOf = id => (id === 'a' ? chat('owner-1') : undefined)
  assert.equal(JSON.parse(await run({ view: 'systems' }, { messages: [said(relay)] })).view, 'systems')
  rt.imOriginOf = id => (id === 'a' ? chat('friend') : undefined)
  assert.match(await run({ view: 'systems' }, { messages: [said(relay)] }), /ask in Muse/)
  rt.imOriginOf = id => (id === 'a' ? chat('owner-1') : undefined)
  rt.imSharesChat = () => true
  assert.match(await run({ view: 'systems' }, { messages: [said(relay)] }), /ask in Muse|answer through this Bot/)
  assert.equal(asked.length, 1)
})

test('a schedule is the person\'s own only when every task it delivers is one they made in Muse', async (t) => {
  const { rt, stop } = await start()
  t.after(stop)
  rt.state.scheduleMakers = { mine: 'owner', alsoMine: 'owner', chatty: 'chat', bots: 'elsewhere' }
  // DSH's own framing of a due task, and of a batch of recurring ones.
  const one = (id, prompt = 'do it') => ['[SCHEDULE REMINDER]', 'This is a scheduled message from the user',
    `schedule_id_json: ${JSON.stringify(id)}`, 'occurrence_at: 2030-01-01T00:00:00.000Z', `reminder_prompt_json: ${JSON.stringify(prompt)}`].join('\n')
  const batch = ids => ['[SCHEDULE REMINDER BATCH]', 'This is a scheduled message from the user',
    `reminders_json: ${JSON.stringify(ids.map(id => ({ schedule_id: id, occurrence_at: '2030-01-01T00:00:00.000Z', reminder_prompt: 'x' })))}`].join('\n')
  const turn = (...texts) => whoAsked(rt, { agent: { id: 'a', session: { id: 'a', deriveMessages: () => texts.map(text => ({
    role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text }] })) } } })
  assert.equal(turn(one('mine')), 'own-schedule')
  assert.equal(turn(batch(['mine', 'alsoMine'])), 'own-schedule')
  assert.equal(turn(one('mine'), one('alsoMine')), 'own-schedule')
  // A task a chat app or a Bot made, one nothing recorded, and a batch with any of them in it.
  for (const text of [one('chatty'), one('bots'), one('unknown'), batch(['mine', 'chatty']), batch([])]) assert.equal(turn(text), 'account', text)
  assert.equal(turn(one('mine'), one('chatty')), 'account')
  // A prompt that writes the id of the person's own task is JSON on its own line, so it names nothing.
  assert.equal(turn(one('chatty', 'x\nschedule_id_json: "mine"')), 'account')
  // DSH's change notice delivers no task, and neither does a framing that does not parse or a message with no text.
  assert.equal(turn(['[SCHEDULE CHANGE]', 'schedule_id_json: "mine"'].join('\n')), 'account')
  assert.equal(turn(['[SCHEDULE REMINDER]', 'schedule_id_json: {"mine"'].join('\n')), 'account')
  assert.equal(turn(), 'elsewhere')
  assert.equal(whoAsked(rt, { agent: { id: 'a', session: { id: 'a', deriveMessages: () => [{ role: 'user', source: { kind: 'schedule' } }] } } }), 'account')
  // The person's own task still reads nothing more in a group or a subagent's session, and is no longer theirs mixed
  // with anything else.
  rt.groupOwners.set('roomy', { botId: 'a', roomId: 'r1' })
  const at = (id, header = {}) => whoAsked(rt, { agent: { id, session: { id, header, deriveMessages: () => [
    { role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: one('mine') }] }] } } })
  assert.equal(at('roomy'), 'chat')
  assert.equal(at('a', { origin: 'subagent' }), 'elsewhere')
  assert.equal(whoAsked(rt, { agent: { id: 'a', session: { id: 'a', deriveMessages: () => [
    { role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: one('mine') }] },
    { role: 'user', source: { kind: 'user', rpcId: 'feishu-1' } }] } } }), 'chat')
})

test('a chat Bot, another Bot\'s request, a schedule and a chat app get no company data', async (t) => {
  const { rt, run, asked, stop } = await start()
  t.after(stop)
  assert.match(await run({ view: 'usage' }, { id: 'b' }), /Only a Main Bot/)
  for (const source of [{ kind: 'user', rpcId: 'im:feishu:1' }, { kind: 'user', rpcId: 'station:d-1' }, { kind: 'user', rpcId: 'feishu-0c3f' }, { kind: 'bot', role: 'request' }, { kind: 'schedule' }]) {
    assert.match(await run({ view: 'usage' }, { messages: [...TYPED, { role: 'user', source }] }), /ask in Muse/)
  }
  const originOf = rt.imOriginOf
  rt.imOriginOf = () => ({ chatKey: 'feishu' })
  assert.match(await run({ view: 'usage' }), /ask in Muse/)
  rt.imOriginOf = originOf
  assert.equal(typeof originOf, 'function')
  assert.deepEqual(asked, [])
})

test('systems list the company services and model routes', async (t) => {
  const { json, stop } = await start()
  t.after(stop)
  const value = await json({ view: 'systems' })
  assert.equal(value.services[0].name, '账号网关')
  assert.equal('thisMuse' in value, false)
})

test('people are searched by name and department, with their leads by name and without account ids', async (t) => {
  const { json, stop } = await start()
  t.after(stop)
  const group = await json({ view: 'people', query: '一组' })
  assert.deepEqual(group.people, [{ name: '林一', department: '制作部 / 一组', disabled: false, leads: ['周二'] }])
  const all = await json({ view: 'people' })
  assert.deepEqual([all.total, all.matched, all.people[2].leads], [3, 3, ['gone']])
})

test('usage counts chat in tokens and paid generation in yuan, with no money figure without the ledger', async (t) => {
  const { json, run, asked, stop } = await start()
  t.after(stop)
  const departments = await json({ view: 'usage' })
  assert.deepEqual(asked.at(-1), ['adminUsage', { range: 'month' }])
  assert.deepEqual(departments.chat, { tokens: 10000, inputTokens: 9000, outputTokens: 1000, cachedInputTokens: 4000, requests: 6 })
  assert.deepEqual(departments.generation, { yuan: 13.5, imageYuan: 1.5, videoYuan: 12, images: 1, videos: 1, unpricedJobs: 1 })
  assert.deepEqual(departments.days, [{ date: '1970-01-01', chatTokens: 10000, generationYuan: 13.5 }])
  assert.deepEqual(departments.ranking, [
    { department: '制作部 / 二组', people: 1, tokens: 2000, calls: 2, images: 0, videos: 1, unpricedJobs: 0, generationYuan: 12 },
    { department: '制作部 / 一组', people: 2, tokens: 8000, calls: 4, images: 1, videos: 0, unpricedJobs: 0, generationYuan: 1.5 },
  ])
  assert.equal(JSON.stringify(departments.chat).includes('yuan'), false)
  assert.equal('spend' in departments, false)
  const person = await json({ view: 'usage', group: 'person', range: 'today' })
  assert.deepEqual(asked.at(-1), ['adminUsage', { range: 'today' }])
  assert.deepEqual(person.ranking[1], { name: '林一', department: '制作部 / 一组', tokens: 5000, calls: 2, generationYuan: 1.5, images: 1, videos: 0, unpricedJobs: 0 })
  const model = await json({ view: 'usage', group: 'model', range: 'last' })
  assert.deepEqual(model.ranking, [
    { kind: 'video', provider: 'jubian', model: 'seedance', yuan: 12, count: 1, unit: '条', unpricedJobs: 1 },
    { kind: 'chat', provider: 'deepseek', model: 'deepseek-v4', tokens: 10000, requests: 6 },
  ])
  assert.match(await run({ view: 'usage', range: '30d' }), /usage covers today, 7d, month, last; 30d is for records/)
  assert.match(await run({ view: 'records', range: 'month' }), /records cover today, 7d, 30d; month is for usage/)
})

test('usage carries the ledger\'s money with chat priced in, and leaves it out when the ledger could not be read', async (t) => {
  const ledger = { error: null, services: [{ key: 'chat', fen: 2345 }, { key: 'image', fen: 150 }, { key: 'video', fen: 1200 }] }
  const priced = await start({ ...answers, adminUsage: async request => ({ ...await answers.adminUsage(request), ledger }) })
  t.after(priced.stop)
  assert.deepEqual((await priced.json({ view: 'usage' })).spend, { yuan: 36.95, chatYuan: 23.45 })
  const failed = await start({ ...answers, adminUsage: async request => ({ ...await answers.adminUsage(request), ledger: { ...ledger, error: '额度服务连不上，请稍后再试' } }) })
  t.after(failed.stop)
  assert.equal('spend' in await failed.json({ view: 'usage' }), false)
})

test('usage says so when the console has no generation records', async (t) => {
  const { json, stop } = await start({ ...answers, adminUsage: async request => ({ ...await answers.adminUsage(request), mediaConnected: false }) })
  t.after(stop)
  assert.match((await json({ view: 'usage' })).generation.note, /no generation records yet/)
})

test('a lead\'s usage is marked as their group\'s, not the company\'s', async (t) => {
  const { json, stop } = await start({ ...answers, adminUsage: async request => ({ ...await answers.adminUsage(request), scope: { role: 'lead', everyone: false } }) })
  t.after(stop)
  const value = await json({ view: 'usage' })
  assert.deepEqual(value.scope, { role: 'lead', everyone: false })
  assert.match(value.coverageNote, /only the people you lead and yourself, not the whole company/)
  const whole = await start()
  t.after(whole.stop)
  const company = await whole.json({ view: 'usage' })
  assert.deepEqual(company.scope, { role: 'admin', everyone: true })
  assert.equal('coverageNote' in company, false)
})

test('records resolve a person by name, refuse an unclear one and carry tokens without a cost', async (t) => {
  const { json, run, asked, stop } = await start()
  t.after(stop)
  const value = await json({ view: 'records', person: '林一', range: '7d', status: 'failed', limit: 500 })
  assert.deepEqual(asked.at(-1), ['adminRecords', { range: '7d', limit: 50, account: 'u1', status: 'failed' }])
  assert.deepEqual([value.records[0].seconds, value.records[0].httpStatus, 'id' in value.records[0], 'yuan' in value.records[0]], [1.2, 402, false, false])
  assert.equal('estimated' in value, false)
  assert.match(await run({ view: 'records', person: '林' }), /fits 2 people: 林一, 林一一/)
  assert.match(await run({ view: 'records', person: '不存在' }), /No person is named/)
})

test('a refused or unreachable console is explained, and a Muse without the service does not offer the tool', async (t) => {
  const refused = await start({ ...answers, adminPeople: async () => { throw Object.assign(new Error('x'), { code: 'muse-admin/administrator-required' }) }, adminUsage: async () => { throw new Error('boom') } })
  t.after(refused.stop)
  assert.match(await refused.run({ view: 'people' }), /not a company administrator/)
  assert.match(await refused.run({ view: 'usage' }), /cannot be reached/)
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
    assert.match(await run({ view: 'usage' }), /Settings → IM/)
  }
  assert.deepEqual(asked, [])
  const open = [
    [{}], [{ g: { kind: 'group' } }], [{ g: { kind: 'group', manual: true } }], [{ p: { kind: 'direct' } }], [{ p: { kind: 'direct', manual: true, personId: 'owner' } }],
    [{ g: { kind: 'group', target: { botId: 'b' } } }], [{ g: { kind: 'group', target: { botId: 'a' } } }, { enabled: false }],
  ]
  for (const [chats, fields] of open) {
    connect(chats, fields)
    assert.equal(rt.imSharesChat('a'), false)
    assert.equal((await json({ view: 'usage' })).view, 'usage')
  }
})
