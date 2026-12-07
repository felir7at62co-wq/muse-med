// Who may have the services generated cards read: asked when a call makes a card, and again, with the
// conversation alone, at every later read of it.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { typedInMuse } from '../src/host/card-gate.js'
import { cardSources } from '../src/host/card-sources.js'
import { fakeContext } from './fake-ctx.js'

const PAGE = '0f8b4d3e-6c1a-4f5e-9b7d-2a1c3e4f5a6b'
const said = source => ({ role: 'user', source })
const TYPED = said({ kind: 'user', rpcId: PAGE })
const ANSWERED = { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] }
const FEISHU = said({ kind: 'user', rpcId: `im:feishu:${PAGE}` })
const OWNERS = ['generation_job', 'spending', 'video_batch', 'video_estimate', 'video_models']
const TEAM = ['transcription_board']
const ALL = [...OWNERS, ...TEAM].sort()

// A team of a Main Bot (a), another Bot (b) and a group of both, and Sessions of no Bot.
async function start({ im } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-card-gate-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify({
    version: 1, mainBotIds: ['a'], agents: {}, exchanges: [], exchangeTurns: {}, questions: {}, views: {}, prefs: {}, revision: 0,
    bots: {
      a: { id: 'a', name: 'Muse', role: 'Boss', sessionId: 'a', createdAt: 1, segments: [{ sessionId: 'a-before' }] },
      b: { id: 'b', name: 'Writer', role: 'Chat', sessionId: 'b', createdAt: 2 },
    },
    rooms: { r: { id: 'r', name: 'Group', memberIds: ['a', 'b'], sessions: { a: 'r-a' }, createdAt: 3 } },
    ...(im === undefined ? {} : { im }),
  }))
  const ctx = fakeContext()
  const open = new Map()
  Object.assign(ctx, {
    sessions: { flush: async () => {}, get: id => open.get(id) }, sessionTitle: { rename: async () => {} },
    sessionController: { resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup() {} } }) },
  })
  const rt = createRuntime(ctx, { home })
  await rt.load()
  const sources = cardSources(rt)
  // The sources that answer: to a call in this conversation, or to a later read of its card.
  const admitted = async (caller) => {
    const names = []
    for (const source of sources) if (await source.admits(caller)) names.push(source.name)
    return names.sort()
  }
  const session = (id, messages = [TYPED], header = {}) => { open.set(id, { id, header: { id, ...header }, deriveMessages: () => messages }); return id }
  return {
    rt, open, session, sources,
    call: (sessionId, ...messages) => admitted({ sessionId, messages: () => messages }),
    later: sessionId => admitted({ sessionId }),
    stop: async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) },
  }
}
const chats = (chat, fields = {}) => ({ connections: { c: { id: 'c', platform: 'feishu', botId: 'a', enabled: true, paired: [{ id: 'owner' }], chats: chat, ...fields } } })

test('every source says for the model who may have it', async (t) => {
  const { sources, stop } = await start()
  t.after(stop)
  for (const source of sources) assert.match(source.rule, /^It is only for .*in Muse.*, in a chat no (?:one else's )?chat app shares\.$/)
})

test('the owner, typing in Muse, has every source: from any Bot\'s own chat and from a Session of no Bot', async (t) => {
  const { call, later, session, stop } = await start()
  t.after(stop)
  session('plain')
  for (const id of ['a', 'b', 'plain']) {
    assert.deepEqual(await call(id, TYPED), ALL)
    assert.deepEqual(await later(id), ALL)
  }
  assert.deepEqual(await call('a', FEISHU, TYPED, { role: 'assistant' }, said({ kind: 'time-context', form: 'context' })), ALL)
  // The answer to a question card goes on with the turn that asked.
  assert.deepEqual(await call('a', TYPED, said({ kind: 'user-question-reply' })), ALL)
})

test('a message is typed in Muse only where one of its own pages sent it for the owner', () => {
  assert.equal(typedInMuse(TYPED.source), true)
  for (const source of [
    undefined, { kind: 'user' }, { kind: 'retry', rpcId: PAGE }, { kind: 'bot', rpcId: PAGE }, { kind: 'user', rpcId: PAGE, principal: { kind: 'member', id: 'u2' } },
    { kind: 'user', rpcId: `im:feishu:${PAGE}` }, { kind: 'user', rpcId: `feishu-${PAGE}` }, { kind: 'user', rpcId: `weixin-steer-${PAGE}` }, { kind: 'user', rpcId: `station:${PAGE}` }, { kind: 'user', rpcId: 7 },
  ]) assert.equal(typedInMuse(source), false, JSON.stringify(source))
})

test('a Bot a chat app shares has none, whoever asks, when the card is made and later', async (t) => {
  const shared = [
    chats({ g: { kind: 'group', target: { botId: 'b' } } }), chats({ g: { kind: 'group', target: { botId: 'b' }, auto: true } }),
    chats({ p: { kind: 'direct', personId: 'someone', target: { botId: 'b' } } }), chats({ g: { kind: 'group', manual: true, follow: true } }, { botId: 'b' }), chats({}, { botId: 'b', chatBots: false }),
  ]
  for (const im of shared) {
    const { rt, call, later, stop } = await start({ im })
    t.after(stop)
    assert.equal(rt.imSharesChat('b'), true)
    for (const message of [FEISHU, TYPED, said({ kind: 'schedule' })]) assert.deepEqual(await call('b', message), [])
    assert.deepEqual(await later('b'), [])
    assert.deepEqual(await call('a', TYPED), ALL)
  }
})

test('a Bot only the owner\'s private chat reaches has them for what the owner types in Muse', async (t) => {
  const { call, later, stop } = await start({ im: chats({ p: { kind: 'direct', personId: 'owner', target: { botId: 'b' } } }) })
  t.after(stop)
  // The owner typing while a chat app's message is being answered does not make it theirs, as for company data.
  assert.deepEqual(await call('b', FEISHU, TYPED), [])
  assert.deepEqual(await call('b', TYPED, FEISHU), [])
  assert.deepEqual(await call('b', FEISHU, ANSWERED, TYPED), ALL)
  assert.deepEqual(await later('b'), ALL)
})

test('the owner\'s own private chat in a chat app has the team\'s progress and no money', async (t) => {
  const { rt, call, later, stop } = await start()
  t.after(stop)
  const chat = personId => ({ conn: { id: 'c', paired: [{ id: 'owner' }] }, chatKey: 'p', chat: { kind: 'direct', personId } })
  rt.imOriginOf = id => (id === 'a' ? chat('owner') : undefined)
  assert.deepEqual(await call('a', FEISHU), TEAM)
  // The owner's typing while that chat is being answered, and a later read with no messages, change nothing.
  assert.deepEqual(await call('a', FEISHU, TYPED), TEAM)
  assert.deepEqual(await later('a'), [])
  // Someone else's chat, another Bot whose chat is not the owner's, and a message from a local API token get nothing.
  rt.imOriginOf = id => (id === 'a' ? chat('someone') : undefined)
  assert.deepEqual(await call('a', FEISHU), [])
  rt.imOriginOf = id => (id === 'a' ? chat('owner') : undefined)
  assert.deepEqual(await call('a', said({ kind: 'user', rpcId: `api:key:${PAGE}` })), [])
  assert.deepEqual(await call('a', FEISHU, said({ kind: 'user', principal: { kind: 'member', id: 'u2' }, rpcId: PAGE })), [])
})

test('a page left open gets nothing more once a chat app shares the Bot', async (t) => {
  const { rt, call, later, stop } = await start()
  t.after(stop)
  assert.deepEqual(await call('b', TYPED), ALL)
  assert.deepEqual(await later('b'), ALL)
  rt.state.im = chats({ g: { kind: 'group', target: { botId: 'b' } } })
  assert.deepEqual(await later('b'), [])
  rt.state.im.connections.c.enabled = false
  assert.deepEqual(await later('b'), ALL)
  delete rt.state.bots.b
  rt.refresh?.()
  rt.chatOwners.delete('b')
  assert.deepEqual(await later('b'), [])
})

test('a turn a chat app asked for gets nothing, and nothing is read while one is being answered', async (t) => {
  const { rt, call, later, stop } = await start()
  t.after(stop)
  for (const rpcId of [`im:feishu:${PAGE}`, `feishu-${PAGE}`, `dingtalk-steer-${PAGE}`]) assert.deepEqual(await call('a', TYPED, said({ kind: 'user', rpcId })), [])
  const originOf = rt.imOriginOf
  assert.equal(typeof originOf, 'function')
  rt.imOriginOf = () => ({ chatKey: 'g' })
  assert.deepEqual(await call('a', TYPED), [])
  assert.deepEqual(await later('a'), [])
  rt.imOriginOf = originOf
})

test('another person gets nothing, and neither does a chat they write in', async (t) => {
  const { call, later, session, stop } = await start()
  t.after(stop)
  const guest = said({ kind: 'user', rpcId: PAGE, principal: { kind: 'member', id: 'u2' } })
  assert.deepEqual(await call('a', TYPED, guest), [])
  for (const id of ['a', 'plain']) {
    session(id, [guest, TYPED])
    assert.deepEqual(await call(id, guest, TYPED), [])
    assert.deepEqual(await later(id), [])
  }
  // A chat app another plugin runs is not among the Bot's bindings; its messages show it.
  session('a', [said({ kind: 'user', rpcId: `weixin-${PAGE}` }), TYPED])
  assert.deepEqual(await later('a'), [])
  session('a', [said({ kind: 'user', rpcId: `station:${PAGE}` }), FEISHU, TYPED])
  assert.deepEqual(await later('a'), ALL)
})

test('a schedule has the team\'s progress, and no money and no production', async (t) => {
  const { call, stop } = await start()
  t.after(stop)
  assert.deepEqual(await call('a', TYPED, said({ kind: 'schedule' })), [...TEAM].sort())
  assert.deepEqual(await call('b', said({ kind: 'schedule' })), [...TEAM].sort())
  assert.deepEqual(await call('r-a', said({ kind: 'schedule' })), [])
})

test('another Bot\'s request, a station notice, a process and nobody get nothing', async (t) => {
  const { call, stop } = await start()
  t.after(stop)
  for (const source of [{ kind: 'bot', role: 'request' }, { kind: 'user', rpcId: `station:${PAGE}` }, { kind: 'user' }]) {
    assert.deepEqual(await call('a', TYPED, said(source)), [], JSON.stringify(source))
  }
  assert.deepEqual(await call('a'), [])
  assert.deepEqual(await call(undefined, TYPED), [])
})

test('a group, an earlier part, a subagent and a Session nobody has open get nothing', async (t) => {
  const { call, later, session, stop } = await start()
  t.after(stop)
  session('child', [TYPED], { origin: 'subagent' })
  for (const id of ['r', 'r-a', 'a-before', 'child', 'unknown', '__proto__']) {
    assert.deepEqual(await call(id, TYPED), [], id)
    assert.deepEqual(await later(id), [], id)
  }
})

test('a host that does not own the team, or cannot load it, gives nothing', async (t) => {
  const { rt, sources, call, stop } = await start()
  t.after(stop)
  const { readOnly, load } = rt
  rt.readOnly = () => 'another Host runs this team'
  assert.deepEqual(await call('a', TYPED), [])
  rt.readOnly = readOnly
  rt.load = async () => { throw new Error('unreadable') }
  // The bridge takes a rejection for a refusal.
  await assert.rejects(sources[0].admits({ sessionId: 'a', messages: () => [TYPED] }), /unreadable/)
  rt.load = load
  assert.deepEqual(await call('a', TYPED), ALL)
})
