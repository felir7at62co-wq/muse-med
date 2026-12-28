import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { format } from 'node:util'
import { createRuntime } from '../index.js'
import { fakeContext } from './fake-ctx.js'
import { adapters } from '../src/host/im/platforms/index.js'

// A platform adapter that records sends/edits and lets the test feed inbound
// messages, actions and statuses. `fail` makes send throw once per call queued.
// `chats` gives the handle a chat list, as a platform that can list its groups has.
const fakeAdapter = ({ buttons = true, chats, files } = {}) => {
  const sent = []
  const edited = []
  const typed = []
  const fails = []
  const adapter = {
    id: 'fake',
    sent,
    edited,
    typed,
    handlers: null,
    async check(fields) {
      if (fields.token === 'bad-token') throw new Error('platform refused the token')
      return { account: { id: 'bot1', name: '@fakebot' } }
    },
    connect(fields, env, handlers) {
      adapter.handlers = handlers
      adapter.env = env
      adapter.connects = (adapter.connects ?? 0) + 1
      handlers.onStatus({ state: 'ready', account: { id: 'bot1', name: '@fakebot' } })
      return {
        send: async (chat, body) => {
          sent.push({ chat, ...body })
          const next = fails.shift()
          if (next !== undefined) throw next
          await files?.sendText?.(body.text)
          return { messageId: sent.length }
        },
        edit: async (chat, messageId, body) => { edited.push({ chat, messageId, ...body }) },
        typing: async (chat) => { typed.push(chat) },
        stop: () => { adapter.stopped = (adapter.stopped ?? 0) + 1 },
        ...(chats === undefined ? {} : { chats: async () => chats() }),
        ...(files === undefined ? {} : {
          fileLimit: files.limit,
          sendFile: async (chat, file) => {
            sent.push({ chat, file })
            return files.sendFile?.(file)
          },
        }),
      }
    },
  }
  adapter.fails = fails
  adapter.buttons = buttons
  return adapter
}

const TEAM = () => ({
  version: 1,
  mainBotIds: ['a'],
  bots: {
    a: { id: 'a', name: 'Chief', role: 'Boss', sessionId: 'a', createdAt: 1 },
    b: { id: 'b', name: 'Writer', role: 'Write', sessionId: 'b', createdAt: 2 },
  },
  rooms: { r1: { id: 'r1', name: 'Ops', members: ['a', 'b'], mode: 'everyone', admin: 'a', named: true, log: [], seq: 0 } },
  agents: {},
  exchanges: [],
  exchangeTurns: {},
  questions: {},
  prefs: {},
  revision: 0,
})

async function start({ platform = 'telegram', adapter, seed, services = {}, config = {} } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'dsb-im-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(seed ?? TEAM()))
  const ctx = fakeContext({ services })
  const prompts = []
  let sessionCount = 0
  const agents = new Map()
  const agentOf = id => {
    if (!agents.has(id)) agents.set(id, {
      id,
      session: { id, requestHeader: () => undefined },
      followup(message) { this.lastFollowup = message; this.followed = (this.followed ?? 0) + 1 },
      cancel() { this.cancelled = true },
      inbox: { nextStep: [], nextTurn: [], remove: () => false },
      async whenIdle() {},
    })
    return agents.get(id)
  }
  Object.assign(ctx, {
    llm: { listProviders: () => [] },
    workspaceRegistry: { get: () => undefined, resolveByPath: async () => undefined, create: async () => ({ id: 'w1' }), archiveSession: async () => {} },
    sessionController: {
      // Chat Bots made for IM chats get Sessions of their own.
      create: async () => ({ sessionId: `s${++sessionCount}` }),
      prompt: async (request) => { prompts.push(request); return { ok: true } },
      resolveAgent: async sessionId => ({ agent: agentOf(sessionId) }),
      selectModel: async () => {},
    },
    sessions: { flush: async () => {} },
    sessionTitle: { rename: async () => {} },
  })
  const fake = adapter ?? fakeAdapter()
  const real = adapters[platform]
  adapters[platform] = fake
  const rt = createRuntime(ctx, { ...config, home })
  const emitEvent = (sessionId, type, data) => {
    for (const listener of ctx.listeners.get('session/event') ?? []) {
      if (listener.length >= 2) listener({ id: sessionId }, { type, data, time: Date.now() })
    }
  }
  const fireApprovals = (request, next) => Promise.all((ctx.listeners.get('approval/request') ?? [])
    .map(listener => listener(request, next)))
  const stop = async () => {
    adapters[platform] = real
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  const flush = async () => { await delay(10) }
  // The host echoes an IM prompt as a user/message whose source carries the request it
  // came in on; the plugin takes the chat that request belongs to as the turn's origin.
  const imTurn = (sessionId = 'a') => {
    const requestId = prompts.at(-1)?.requestId
    emitEvent(sessionId, 'turn/start', { turn: prompts.length })
    emitEvent(sessionId, 'user/message', { source: { kind: 'user', rpcId: requestId }, content: [{ type: 'text', text: 'from the chat' }] })
  }
  return { ctx, rt, home, fake, prompts, agents, agentOf, emitEvent, fireApprovals, imTurn, stop, flush, platform }
}

const FIELDS = { telegram: { token: 'tok-1234' }, dingtalk: { clientId: 'cli-1', clientSecret: 'sec-1234' } }
const add = (s, fields = FIELDS[s.platform]) => s.rt.imEndpoint('im-add', { platform: s.platform, botId: 'a', fields })
const dm = (s, senderId, text, extra = {}) => s.fake.handlers.onMessage({
  chat: { key: `dm-${senderId}`, kind: 'direct', title: senderId }, sender: { id: senderId, name: `User ${senderId}` }, text, ...extra,
})
const gm = (s, senderId, text, { mentioned = true, chat = { key: 'g1', kind: 'group', title: 'Group One' }, ...extra } = {}) => s.fake.handlers.onMessage({
  chat, sender: { id: senderId, name: `User ${senderId}` }, text, mentioned, ...extra,
})

test('two concurrent syncs start exactly one adapter', async (t) => {
  const s = await start()
  t.after(s.stop)
  await add(s)
  const conn = Object.values(s.rt.state.im.connections)[0]
  s.fake.connects = 0
  s.rt.state.im.connections[conn.id].enabled = false
  await s.rt.save()
  await s.flush()
  assert.equal(s.fake.stopped, 1)
  s.rt.state.im.connections[conn.id].enabled = true
  await Promise.all([s.rt.save(), s.rt.save()])
  await s.flush()
  assert.equal(s.fake.connects, 1)
  assert.equal(s.rt.imStatusView()[conn.id].state, 'ready')
})

test('typing carries the chat key, not the chat record', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  one.paired.push({ id: 'u1', name: 'U1', at: 1 })
  await s.rt.save()
  await dm(s, 'u1', 'hi')
  s.imTurn(s.prompts.at(-1).sessionId)
  t.mock.timers.tick(4000)
  await s.flush()
  assert.ok(s.fake.typed.length > 0, 'typing is sent while the turn runs')
  assert.deepEqual(s.fake.typed[0], { key: 'dm-u1', kind: 'direct', title: 'u1' })
})

test('im-update applies only the fields it is given and keeps the rest', async (t) => {
  const s = await start({ platform: 'feishu', adapter: fakeAdapter() })
  t.after(s.stop)
  const conn = await add(s, { domain: 'lark', appId: 'app-1', appSecret: 'sec-1' })
  const one = s.rt.state.im.connections[conn.id]
  assert.deepEqual(one.settings, { domain: 'lark', appId: 'app-1' })
  await s.rt.imEndpoint('im-update', { id: conn.id, fields: { appSecret: 'sec-2' } })
  assert.deepEqual(s.rt.state.im.connections[conn.id].settings, { domain: 'lark', appId: 'app-1' }, 'untouched fields keep their values')
  const view = s.rt.imView().connections.find(entry => entry.id === conn.id)
  assert.deepEqual(view.settings, { domain: 'lark', appId: 'app-1' })
  await s.rt.imEndpoint('im-update', { id: conn.id, fields: { domain: 'feishu' } })
  assert.equal(s.rt.state.im.connections[conn.id].settings.domain, 'feishu')
  assert.equal(s.rt.state.im.connections[conn.id].settings.appId, 'app-1')
})

test('unpaired DM asks once, allow pairs it, next message prompts the Bot', async (t) => {
  const s = await start()
  t.after(s.stop)
  await add(s)
  const [one] = Object.values(s.rt.state.im.connections)
  await dm(s, 'u1', 'hello')
  assert.equal(one.requests.length, 1)
  assert.equal(s.fake.sent.length, 1)
  assert.match(s.fake.sent[0].text, /connection request/)
  assert.equal(s.prompts.length, 0)
  await dm(s, 'u1', 'hello again')
  assert.equal(one.requests.length, 1)
  assert.equal(s.fake.sent.length, 1)
  await s.rt.imEndpoint('im-pair', { id: one.id, senderId: 'u1', allow: true })
  assert.equal(one.paired.length, 1)
  // The first person approved owns the connection; their private chat still gets a Bot of its own.
  const chatBot = one.chats['dm-u1'].target.botId
  assert.equal(s.rt.botOf(chatBot).name, 'User u1')
  assert.match(s.fake.sent.at(-1).text, /talk to User u1/)
  await dm(s, 'u1', 'do a thing')
  assert.equal(s.prompts.length, 1)
  assert.equal(s.prompts[0].sessionId, chatBot)
  assert.equal(s.prompts[0].mode, 'queue')
  assert.match(s.prompts[0].requestId, /^im:telegram:/)
  assert.deepEqual(s.prompts[0].content, [{ type: 'text', text: 'do a thing' }])
})

test('a group set to not bound replies unbound to a mention; binding routes mentions', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  s.rt.state.im.connections[conn.id].paired.push({ id: 'u1', name: 'User u1', at: 1 })
  s.rt.state.im.connections[conn.id].chatBots = false
  s.rt.state.im.connections[conn.id].chats = { g1: { kind: 'group', title: 'Group One', manual: true, at: 1 } }
  await s.rt.save()
  await gm(s, 'u1', 'hi all', { mentioned: false })
  assert.equal(s.fake.sent.length, 0)
  assert.equal(s.prompts.length, 0)
  await gm(s, 'u1', '@fakebot hello group')
  assert.equal(s.rt.state.im.connections[conn.id].chats.g1?.kind, 'group')
  assert.equal(s.fake.sent.length, 1)
  assert.match(s.fake.sent[0].text, /not bound/)
  assert.equal(s.prompts.length, 0)
  await s.rt.imEndpoint('im-chat', { id: conn.id, chatKey: 'g1', target: { roomId: 'r1' } })
  // The adapter strips its own mention before the core sees the text.
  await gm(s, 'u1', 'hello group')
  assert.equal(s.prompts.length, 1)
  assert.equal(s.prompts[0].sessionId, 'r1')
  assert.deepEqual(s.prompts[0].content, [{ type: 'text', text: '[Chat app group "Group One" · User u1 · the owner]\nhello group' }])
})

test('outbound: assistant text and member lines go out; hidden turns, user and system lines do not', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  one.paired.push({ id: 'u1', name: 'U1', at: 1 })
  await s.rt.save()
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.fake.sent.length = 0
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'visible reply' }] } })
  assert.equal(s.fake.sent.length, 1)
  assert.equal(s.fake.sent[0].text, 'visible reply')
  s.rt.state.exchangeTurns.a = [7]
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'hidden' }] }, turn: 7 })
  s.emitEvent('a', 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'user typed' }] })
  assert.equal(s.fake.sent.length, 1)
  one.chats.g1 = { kind: 'group', title: 'G', target: { roomId: 'r1' }, at: 1 }
  await s.rt.save()
  // The group's turn was asked for in its IM chat, so its lines go back there.
  await gm(s, 'u1', 'hello group')
  s.imTurn('r1')
  const room = s.rt.roomOf('r1')
  s.rt.logRoom(room, { who: 'Writer', botId: 'b', text: 'member spoke' })
  s.rt.logRoom(room, { who: 'User', text: 'user spoke' })
  s.rt.logRoom(room, { who: 'DS Bot', kind: 'notice', reason: 'x', text: 'nope' })
  await s.flush()
  assert.equal(s.fake.sent.length, 2)
  assert.equal(s.fake.sent[1].text, '**Writer**: member spoke')
  assert.equal(s.fake.sent[1].chat.key, 'g1')
})

test('IM user messages are tagged by seq for the current part; a part that is no longer current drops out', async (t) => {
  const s = await start()
  t.after(s.stop)
  const fire = (sessionId, seq, rpcId) => {
    for (const listener of s.ctx.listeners.get('session/event') ?? []) {
      if (listener.length >= 2) listener({ id: sessionId }, { type: 'user/message', seq, data: { source: { kind: 'user', rpcId }, content: [{ type: 'text', text: 'x' }] }, time: Date.now() })
    }
  }
  fire('a', 5, 'im:telegram:1')
  fire('a', 6, 'web-request')
  fire('a', 7, 'im:feishu:2')
  assert.deepEqual(s.rt.imViaView(), { a: { 5: 'telegram', 7: 'feishu' } })
  s.rt.chatOwners.delete('a')
  assert.deepEqual(s.rt.imViaView(), {})
})

test('question card: buttons answer it, a stranger press is ignored, settled elsewhere edits the card', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  one.paired.push({ id: 'u1', name: 'U1', at: 1 }, { id: 'u2', name: 'U2', at: 1 })
  await s.rt.save()
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.fake.sent.length = 0
  s.rt.state.questions.a = { id: 'q1', question: 'Which?', options: [{ label: 'yes' }, { label: 'no' }] }
  await s.rt.save()
  await s.flush()
  const card = s.fake.sent.find(entry => entry.buttons !== undefined)
  assert.ok(card, 'question card with buttons')
  assert.match(card.text, /Which\?/)
  await s.fake.handlers.onAction({ chat: { key: 'dm-u2', kind: 'direct', title: 'U2' }, sender: { id: 'u9', name: 'stranger' }, data: 'q:q1:0', messageId: card.messageId ?? 1 })
  assert.ok(s.rt.state.questions.a !== undefined, 'unpaired press does not answer')
  await s.fake.handlers.onAction({ chat: { key: 'dm-u1', kind: 'direct', title: 'U1' }, sender: { id: 'u1', name: 'U1' }, data: 'q:q1:1', messageId: card.messageId ?? 1 })
  assert.ok(s.rt.state.questions.a === undefined, 'paired press answers')
  assert.equal(s.agents.get('a')?.followed, 1)
  await s.flush()
  assert.equal(s.fake.edited.length, 1)
  // Answered on the computer: the question leaves the state, the card edits shut.
  s.rt.state.questions.a = { id: 'q2', question: 'Again?', options: [{ label: 'x' }] }
  await s.rt.save()
  await s.flush()
  delete s.rt.state.questions.a
  await s.rt.save()
  await s.flush()
  assert.equal(s.fake.edited.length, 2)
})

test('a settled card leaves the runtime file once its source is gone; an open one stays', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  one.paired.push({ id: 'u1', name: 'U1', at: 1 })
  await s.rt.save()
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.rt.state.questions.a = { id: 'q1', question: 'Pick', options: [{ label: 'x' }, { label: 'y' }] }
  await s.rt.save()
  await s.flush()
  await s.fake.handlers.onAction({ chat: { key: 'dm-u1', kind: 'direct', title: 'U1' }, sender: { id: 'u1', name: 'U1' }, data: 'q:q1:0', messageId: 1 })
  s.rt.state.questions.a = { id: 'q2', question: 'Still open', options: [{ label: 'x' }] }
  await s.rt.save()
  await s.flush()
  await delay(600)
  const runtime = JSON.parse((await import('node:fs')).readFileSync(join(s.home, 'im', `${conn.id}.json`), 'utf8'))
  assert.ok(runtime.cards['q:q1'] === undefined, 'settled and edited card is dropped')
  assert.ok(runtime.cards['q:q2'] !== undefined, 'open card stays')
})

test('numbered reply answers the newest open card on a no-button platform', async (t) => {
  const s = await start({ platform: 'dingtalk', adapter: fakeAdapter({ buttons: false }) })
  t.after(s.stop)
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  one.paired.push({ id: 'u1', name: 'U1', at: 1 })
  await s.rt.save()
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.rt.state.questions.a = { id: 'q1', question: 'Pick', options: [{ label: 'x' }, { label: 'y' }] }
  await s.rt.save()
  await s.flush()
  const card = s.fake.sent.at(-1)
  assert.equal(card.buttons, undefined)
  await dm(s, 'u1', '2')
  assert.ok(s.rt.state.questions.a === undefined)
  assert.equal(s.agents.get('a')?.followed, 1)
})

test('a bare number answers the newest card, which can be an approval after a question', async (t) => {
  const s = await start({ platform: 'dingtalk', adapter: fakeAdapter({ buttons: false }) })
  t.after(s.stop)
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  one.paired.push({ id: 'u1', name: 'U1', at: 1 })
  await s.rt.save()
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.rt.state.questions.a = { id: 'q1', question: 'Pick', options: [{ label: 'x' }, { label: 'y' }] }
  await s.rt.save()
  const racing = s.fireApprovals(
    { agent: { id: 'a' }, toolName: 'bash', reason: 'run it', signal: new AbortController().signal },
    () => new Promise(() => {}),
  )
  await s.flush()
  await dm(s, 'u1', '2')
  assert.equal((await racing)[0], 'rejected', 'the newer approval card takes the number')
  assert.ok(s.rt.state.questions.a !== undefined, 'the older question stays open')
})

test('an out-of-range or stale-card number goes to the Bot as a normal message', async (t) => {
  const s = await start({ platform: 'dingtalk', adapter: fakeAdapter({ buttons: false }) })
  t.after(s.stop)
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  one.paired.push({ id: 'u1', name: 'U1', at: 1 })
  await s.rt.save()
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.rt.state.questions.a = { id: 'q1', question: 'Pick', options: [{ label: 'x' }, { label: 'y' }] }
  await s.rt.save()
  await s.flush()
  s.prompts.length = 0
  await dm(s, 'u1', '9')
  assert.ok(s.rt.state.questions.a !== undefined, 'out of range answers nothing')
  assert.equal(s.prompts.length, 1, 'the number reaches the Bot as a message')
  // Answered on the computer: the card is stale; a later number is a message too.
  delete s.rt.state.questions.a
  await s.rt.save()
  await s.flush()
  s.prompts.length = 0
  await dm(s, 'u1', '1')
  assert.equal(s.prompts.length, 1, 'the stale-card number reaches the Bot')
  assert.ok(!s.fake.sent.some(entry => /already answered/.test(entry.text ?? '')), 'no stale reply for a bare number')
})

test('own-chat approval races DSH: IM allow resolves and withdraws the card; late press gets the stale text', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  one.paired.push({ id: 'u1', name: 'U1', at: 1 })
  await s.rt.save()
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.fake.sent.length = 0
  const original = new AbortController()
  let seenSignal
  const racing = s.fireApprovals(
    { agent: { id: 'a' }, toolName: 'bash', reason: 'run it', signal: original.signal },
    () => { seenSignal = undefined; return new Promise(() => {}) },
  )
  await s.flush()
  const card = s.fake.sent.at(-1)
  assert.match(card.text, /bash/)
  assert.ok(card.buttons.some(button => button.data.endsWith(':allow')))
  const approvalId = card.buttons[0].data.split(':')[1]
  await s.fake.handlers.onAction({ chat: { key: 'dm-u1', kind: 'direct', title: 'U1' }, sender: { id: 'u1', name: 'U1' }, data: `a:${approvalId}:allow`, messageId: 1 })
  assert.equal((await racing)[0], 'allowed-once')
  await s.flush()
  assert.equal(s.fake.edited.length, 1)
  // A press after the card settled gets the stale text, not a second answer.
  await s.fake.handlers.onAction({ chat: { key: 'dm-u1', kind: 'direct', title: 'U1' }, sender: { id: 'u1', name: 'U1' }, data: `a:${approvalId}:allow`, messageId: 1 })
  assert.match(s.fake.sent.at(-1).text, /already answered/)
  void seenSignal
})

test('an approval button answers its own card, not the newest one in the chat', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  one.paired.push({ id: 'u1', name: 'U1', at: 1 })
  await s.rt.save()
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.fake.sent.length = 0
  const hang = () => new Promise(() => {})
  const first = s.fireApprovals({ agent: { id: 'a' }, toolName: 'bash', reason: 'first', signal: new AbortController().signal }, hang)
  await s.flush()
  const firstId = s.fake.sent.at(-1).buttons[0].data.split(':')[1]
  let secondOutcome
  void s.fireApprovals({ agent: { id: 'a' }, toolName: 'bash', reason: 'second', signal: new AbortController().signal }, hang)
    .then(([outcome]) => { secondOutcome = outcome })
  await s.flush()
  const secondId = s.fake.sent.at(-1).buttons[0].data.split(':')[1]
  assert.notEqual(firstId, secondId)
  await s.fake.handlers.onAction({ chat: { key: 'dm-u1', kind: 'direct', title: 'U1' }, sender: { id: 'u1', name: 'U1' }, data: `a:${firstId}:allow`, messageId: 1 })
  assert.equal((await first)[0], 'allowed-once', 'the pressed card is the one answered')
  await s.flush()
  assert.equal(secondOutcome, undefined, 'the newer card stays open')
  assert.ok(s.rt.approvalsView().some(entry => entry.id === secondId))
})

test('a button for a card this chat was never sent gets the stale text and answers nothing', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  one.paired.push({ id: 'u1', name: 'U1', at: 1 }, { id: 'u2', name: 'U2', at: 1 })
  await s.rt.save()
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.fake.sent.length = 0
  let outcome
  void s.fireApprovals({ agent: { id: 'a' }, toolName: 'bash', reason: 'r', signal: new AbortController().signal }, () => new Promise(() => {}))
    .then(([value]) => { outcome = value })
  await s.flush()
  const approvalId = s.fake.sent.at(-1).buttons[0].data.split(':')[1]
  await s.fake.handlers.onAction({ chat: { key: 'dm-u2', kind: 'direct', title: 'U2' }, sender: { id: 'u2', name: 'U2' }, data: `a:${approvalId}:allow`, messageId: 1 })
  await s.flush()
  assert.equal(outcome, undefined, 'another chat cannot answer this card')
  assert.match(s.fake.sent.at(-1).text, /already answered/)
  await s.fake.handlers.onAction({ chat: { key: 'dm-u1', kind: 'direct', title: 'U1' }, sender: { id: 'u1', name: 'U1' }, data: 'a:no-such-card:allow', messageId: 1 })
  await s.flush()
  assert.equal(outcome, undefined, 'an unknown id answers nothing')
})

test('a question from an earlier part stays in the app, and the running turn\'s card answers itself', async (t) => {
  // Bot a asks from the turn this chat started and from an earlier part of its chat.
  const seed = TEAM()
  seed.bots.a.segments = [{ sessionId: 'a-old' }]
  const s = await start({ seed })
  t.after(s.stop)
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  one.paired.push({ id: 'u1', name: 'U1', at: 1 })
  await s.rt.save()
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.rt.state.questions.a = { id: 'q1', question: 'First?', options: [{ label: 'yes' }, { label: 'no' }] }
  s.rt.state.questions['a-old'] = { id: 'q2', question: 'Second?', options: [{ label: 'yes' }, { label: 'no' }] }
  await s.rt.save()
  await s.flush()
  const cards = s.fake.sent
  assert.ok(cards.some(entry => entry.buttons?.[0]?.data.startsWith('q:q1:')), 'the running turn\'s card reached the chat')
  // An earlier part has no turn of this chat behind it (#1450): its card stays in the app.
  assert.ok(!cards.some(entry => entry.buttons?.[0]?.data.startsWith('q:q2:')), 'a card of an earlier part is not sent')
  await s.fake.handlers.onAction({ chat: { key: 'dm-u1', kind: 'direct', title: 'U1' }, sender: { id: 'u1', name: 'U1' }, data: 'q:q1:0', messageId: 1 })
  assert.ok(s.rt.state.questions.a === undefined, 'the pressed question is answered')
  assert.ok(s.rt.state.questions['a-old'] !== undefined, 'the other question is untouched')
})

test('DSH answering first settles the race; the original signal aborting cancels', async (t) => {
  const s = await start()
  t.after(s.stop)
  const request = { agent: { id: 'a' }, toolName: 'bash', reason: 'r', signal: new AbortController().signal }
  const [outcome] = await s.fireApprovals(request, () => Promise.resolve('allowed-once'))
  assert.equal(outcome, 'allowed-once')
  const control = new AbortController()
  const pending = s.fireApprovals({ agent: { id: 'a' }, toolName: 'bash', reason: 'r', signal: control.signal }, () => new Promise(() => {}))
  control.abort()
  assert.equal((await pending)[0], 'cancelled')
})

test('a pending secret request sends text without buttons', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  one.paired.push({ id: 'u1', name: 'U1', at: 1 })
  await s.rt.save()
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.fake.sent.length = 0
  s.rt.state.secretRequests = { a: [{ id: 's1', name: 'MY_KEY', purpose: 'for tests', status: 'pending', askedAt: 1 }] }
  await s.rt.save()
  await s.flush()
  const card = s.fake.sent.at(-1)
  assert.match(card.text, /MY_KEY/)
  assert.equal(card.buttons, undefined)
  s.rt.state.secretRequests.a = [{ id: 's2', name: 'connection:jubian', kind: 'connection', connection: 'jubian', status: 'pending', askedAt: 2 }]
  await s.rt.save()
  await s.flush()
  const jubian = s.fake.sent.at(-1)
  assert.match(jubian.text, /Jubian API key.*Settings → Jubian|剧变 API Key.*设置 → 剧变/)
  assert.doesNotMatch(jubian.text, /token|connection:jubian/i)
  assert.equal(jubian.buttons, undefined)
})

test('a read-only host runs no adapter; becoming writable starts it', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  assert.ok(s.fake.handlers !== null)
  const realReadOnly = s.rt.readOnly
  s.rt.readOnly = () => 'held elsewhere'
  await s.rt.imEndpoint('im-update', { id: conn.id, enabled: false })
  await s.rt.imEndpoint('im-update', { id: conn.id, enabled: true })
  assert.equal(s.fake.stopped, 1)
  s.rt.readOnly = realReadOnly
  await s.rt.imEndpoint('im-retry', { id: conn.id })
  assert.ok(s.fake.handlers !== null)
})

test('/stop calls rt.stopChat for a Bot target', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  one.paired.push({ id: 'u1', name: 'U1', at: 1 })
  await s.rt.save()
  let called = 0
  s.rt.stopChat = async () => { called += 1; return true }
  await dm(s, 'u1', '/stop')
  assert.equal(called, 1)
  assert.match(s.fake.sent.at(-1).text, /Stopped|已停/)
  await dm(s, 'u1', '/stop@fakebot')
  assert.equal(called, 2)
})

const readState = async s => JSON.parse(await readFile(join(s.home, 'state.json'), 'utf8'))
const runtimePath = (s, id) => {
  mkdirSync(join(s.home, 'im'), { recursive: true })
  return join(s.home, 'im', `${id}.json`)
}
async function reopen(s, check) {
  await s.ctx.dispose()
  const ctx = fakeContext()
  const rt = createRuntime(ctx, { home: s.home })
  try {
    await rt.load()
    await rt.loadSecrets()
    await s.flush()
    await check(rt)
  } finally {
    await ctx.dispose()
  }
}

test('im-add keeps secrets out of state, im-remove deletes them and the runtime file', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  const secretNames = Object.values(one.secrets)
  assert.equal(secretNames.length, 1)
  const saved = JSON.parse((await import('node:fs')).readFileSync(join(s.home, 'secrets.json'), 'utf8'))
  assert.equal(saved.secrets[0].name, secretNames[0])
  assert.deepEqual(saved.secrets[0].scope, [])
  const view = s.rt.imView()
  assert.equal(view.connections[0].id, conn.id)
  assert.ok(!JSON.stringify(view).includes('tok-1234'))
  const path = runtimePath(s, conn.id)
  writeFileSync(path, '{"runtime":{"offset":42}}')
  s.fake.env.runtime.set({ offset: 43 })
  const remove = () => s.rt.imEndpoint('im-remove', { id: conn.id })
  assert.deepEqual(await Promise.all([remove(), remove()]), [true, true])
  assert.equal(s.fake.stopped, 1)
  assert.equal(s.rt.state.im.connections[conn.id], undefined)
  assert.deepEqual(s.rt.imView().pendingRemovals, [])
  assert.deepEqual((await readState(s)).im, { connections: {} })
  const after = JSON.parse((await import('node:fs')).readFileSync(join(s.home, 'secrets.json'), 'utf8'))
  assert.equal(after.secrets.length, 0)
  assert.equal(existsSync(path), false)
  s.fake.env.runtime.set({ offset: 44 })
  s.fake.handlers.onStatus({ state: 'ready' })
  assert.equal(s.rt.imStatusView()[conn.id], undefined)
  await reopen(s, async rt => {
    assert.equal(existsSync(path), false)
    assert.equal(rt.secretValue(secretNames[0]), undefined)
    assert.deepEqual(rt.imView().connections, [])
    assert.equal(s.fake.connects, 1)
  })
})

test('a failed removal write preserves the live connection, credentials and file, including on restart', async (t) => {
  const s = await start()
  t.after(s.stop)
  const { id } = await add(s)
  const conn = s.rt.state.im.connections[id]
  const path = runtimePath(s, id)
  const runtime = '{"runtime":{"offset":42}}'
  writeFileSync(path, runtime)
  const blocker = join(s.home, `state.json.${process.pid}.tmp`)
  const before = await readState(s)
  mkdirSync(blocker)
  await assert.rejects(s.rt.imEndpoint('im-remove', { id }), error => {
    assert.equal(error.code, 'IM_REMOVE_SAVE_FAILED')
    assert.equal(error.message, 'Could not save. Try again.')
    assert.equal(error.cause?.code, 'EISDIR')
    return true
  })
  rmdirSync(blocker)
  assert.equal(s.rt.state.im.connections[id], conn)
  assert.equal(s.rt.imStatusView()[id].state, 'ready')
  assert.equal(s.fake.stopped, undefined)
  assert.equal(s.rt.state.revision, before.revision)
  assert.equal(s.rt.secretValue(conn.secrets.token), FIELDS.telegram.token)
  assert.equal(await readFile(path, 'utf8'), runtime)
  assert.deepEqual(await readState(s), before)
  s.fake.env.runtime.set({ offset: 43 })
  await s.rt.save()
  await reopen(s, async rt => {
    assert.ok(await until(() => rt.imStatusView()[id]?.state === 'ready'))
    assert.equal(rt.secretValue(conn.secrets.token), FIELDS.telegram.token)
    assert.equal(s.fake.env.runtime.get().offset, 43)
    assert.deepEqual(rt.imView().pendingRemovals, [])
    assert.equal(await rt.imEndpoint('im-remove', { id }), true)
  })
})

test('credential write failure preserves the key and records a retry without reconnecting on restart', async (t) => {
  const s = await start()
  t.after(s.stop)
  const { id } = await add(s)
  const name = s.rt.state.im.connections[id].secrets.token
  const path = join(s.home, 'secrets.json')
  renameSync(path, path + '.backup')
  mkdirSync(path)
  try {
    await assert.rejects(s.rt.imEndpoint('im-remove', { id }), {
      code: 'IM_REMOVE_CLEANUP_PENDING', message: 'IM bot removed. Retry local cleanup in Settings → IM.',
    })
    assert.equal(s.rt.secretValue(name), FIELDS.telegram.token)
    assert.ok(!s.rt.redactSecrets(FIELDS.telegram.token).includes(FIELDS.telegram.token))
  } finally {
    rmdirSync(path)
    renameSync(path + '.backup', path)
  }
  const saved = (await readState(s)).im
  assert.deepEqual(saved.connections, {})
  assert.deepEqual(saved.pendingRemovals[id].fields, ['token'])
  assert.ok(!JSON.stringify(saved).includes(name))
  assert.ok(!JSON.stringify(saved).includes(FIELDS.telegram.token))
  await reopen(s, async rt => {
    assert.equal(s.fake.connects, 1)
    assert.deepEqual(rt.imView().connections, [])
    assert.deepEqual(rt.imView().pendingRemovals, [{ id, platform: 'telegram' }])
    assert.equal(rt.secretValue(name), FIELDS.telegram.token)
    assert.equal(await rt.imEndpoint('im-remove', { id }), true)
    assert.equal(rt.secretValue(name), undefined)
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')).secrets, [])
    assert.deepEqual((await readState(s)).im, { connections: {} })
  })
})

test('a runtime cleanup failure can be retried without deleting a replacement key', async (t) => {
  const s = await start()
  t.after(s.stop)
  const { id } = await add(s)
  const name = s.rt.state.im.connections[id].secrets.token
  const path = runtimePath(s, id)
  mkdirSync(path)
  await assert.rejects(s.rt.imEndpoint('im-remove', { id }), { code: 'IM_REMOVE_CLEANUP_PENDING' })
  assert.equal(s.rt.secretValue(name), FIELDS.telegram.token)
  assert.deepEqual(s.rt.imView().pendingRemovals, [{ id, platform: 'telegram' }])
  rmdirSync(path)
  await s.flush()
  await s.rt.secretEndpoint('secret-set', { name, value: 'new-fixture', scope: [] })
  assert.equal(await s.rt.imEndpoint('im-remove', { id }), true)
  assert.equal(s.rt.secretValue(name), 'new-fixture')
  assert.deepEqual(s.rt.imView().pendingRemovals, [])
})

test('removal resumes after one of two keys has already been deleted', async (t) => {
  const s = await start({ platform: 'slack' })
  t.after(s.stop)
  const { id } = await add(s, { appToken: 'fake-app', botToken: 'fake-bot' })
  const { appToken, botToken } = s.rt.state.im.connections[id].secrets
  const endpoint = s.rt.secretEndpoint
  s.rt.secretEndpoint = async (action, body, cleanup) => {
    if (action === 'secret-delete' && body.name === botToken) throw new Error('synthetic failure')
    return endpoint(action, body, cleanup)
  }
  await assert.rejects(s.rt.imEndpoint('im-remove', { id }), { code: 'IM_REMOVE_CLEANUP_PENDING' })
  assert.equal(s.rt.secretValue(appToken), undefined)
  assert.equal(s.rt.secretValue(botToken), 'fake-bot')
  await assert.rejects(endpoint('secret-delete', { name: appToken, cleanup: true }), /No such key/)
  await reopen(s, async rt => {
    assert.equal(await rt.imEndpoint('im-remove', { id }), true)
    assert.equal(rt.secretValue(botToken), undefined)
    assert.deepEqual(rt.imView().pendingRemovals, [])
    assert.deepEqual((await readState(s)).im, { connections: {} })
  })
})

test('a failed final cleanup save can be retried when both key and runtime are already gone', async (t) => {
  const s = await start()
  t.after(s.stop)
  const { id } = await add(s)
  const name = s.rt.state.im.connections[id].secrets.token
  const file = runtimePath(s, id)
  writeFileSync(file, '{}')
  const blocker = join(s.home, `state.json.${process.pid}.tmp`)
  const save = s.rt.save
  s.rt.save = options => {
    if (options?.stage && !s.rt.state.im.connections[id]) mkdirSync(blocker)
    return save(options)
  }
  await assert.rejects(s.rt.imEndpoint('im-remove', { id }), { code: 'IM_REMOVE_CLEANUP_PENDING' })
  rmdirSync(blocker)
  assert.equal(s.rt.secretValue(name), undefined)
  assert.equal(existsSync(file), false)
  assert.deepEqual(s.rt.imView().pendingRemovals, [{ id, platform: 'telegram' }])
  await reopen(s, async rt => {
    assert.equal(await rt.imEndpoint('im-remove', { id }), true)
    assert.deepEqual((await readState(s)).im, { connections: {} })
    assert.equal(s.fake.connects, 1)
  })
})

test('removal retries an adapter stop failure without restarting it', async (t) => {
  const s = await start()
  t.after(s.stop)
  let stops = 0
  const connect = s.fake.connect
  s.fake.connect = (...args) => ({
    ...connect(...args),
    async stop() {
      if (++stops === 1) throw new Error('synthetic failure')
    },
  })
  const { id } = await add(s)
  const name = s.rt.state.im.connections[id].secrets.token
  await assert.rejects(s.rt.imEndpoint('im-remove', { id }), { code: 'IM_REMOVE_CLEANUP_PENDING' })
  assert.equal(s.rt.secretValue(name), FIELDS.telegram.token)
  assert.deepEqual(s.rt.imView().connections, [])
  assert.equal(await s.rt.imEndpoint('im-remove', { id }), true)
  assert.equal(s.rt.secretValue(name), undefined)
  assert.equal(stops, 2)
  assert.equal(s.fake.connects, 1)
})

test('removal leaves files to the new owner when the team lock changes during stop', async (t) => {
  const s = await start()
  t.after(s.stop)
  const connect = s.fake.connect
  s.fake.connect = (...args) => ({
    ...connect(...args),
    stop: () => writeFileSync(join(s.home, 'state.lock'), JSON.stringify({ host: 'another-host', token: 'fixture' })),
  })
  const { id } = await add(s)
  const file = runtimePath(s, id)
  writeFileSync(file, '{}')
  const name = s.rt.state.im.connections[id].secrets.token
  await assert.rejects(s.rt.imEndpoint('im-remove', { id }), { code: 'IM_REMOVE_CLEANUP_PENDING' })
  assert.equal(existsSync(file), true)
  assert.equal(s.rt.secretValue(name), FIELDS.telegram.token)
  assert.ok((await readState(s)).im.pendingRemovals[id])
})

test('removal waits for an in-flight edit and ignores arbitrary ids and other credentials', async (t) => {
  const s = await start()
  t.after(s.stop)
  const { id } = await add(s)
  const other = await add(s, { token: 'other-fixture' })
  const name = s.rt.state.im.connections[other.id].secrets.token
  const unknownId = ['im_00000000', 'im_00000001', 'im_00000002'].find(key => !s.rt.state.im.connections[key])
  for (const unknown of ['__proto__', '../state', 'constructor', unknownId]) {
    await assert.rejects(s.rt.imEndpoint('im-remove', { id: unknown }), { code: 'IM_CONNECTION_NOT_FOUND' })
  }
  const checking = Promise.withResolvers()
  const checked = Promise.withResolvers()
  s.fake.check = () => { checking.resolve(); return checked.promise }
  const update = s.rt.imEndpoint('im-update', { id, fields: { token: 'new-token' } })
  await checking.promise
  const removal = s.rt.imEndpoint('im-remove', { id, fields: ['token'], name })
  checked.resolve({ account: { id: 'bot1', name: '@fakebot' } })
  await Promise.all([update, removal])
  assert.deepEqual(s.rt.imView().connections.map(entry => entry.id), [other.id])
  assert.deepEqual(s.rt.secretsView().map(secret => secret.name), [name])
  assert.equal(s.rt.secretValue(name), 'other-fixture')
})

test('a deleted Bot target gets the unbound reply', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  one.paired.push({ id: 'u1', name: 'U1', at: 1 })
  one.botId = 'gone'
  // Without chat Bots the private chat answers to the connection's Bot, which is gone.
  one.chatBots = false
  await s.rt.save()
  s.fake.sent.length = 0
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  assert.match(s.fake.sent.at(-1).text, /not bound|还没绑定/)
  assert.equal(s.prompts.length, 0)
})

test('a permanent send error shows in the status and is not retried; a network error resends in order', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  one.paired.push({ id: 'u1', name: 'U1', at: 1 })
  await s.rt.save()
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.fake.fails.push(Object.assign(new Error('forbidden'), { status: 403, permanent: true }))
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'will fail' }] } })
  await s.flush()
  assert.equal(s.rt.imStatusView()[conn.id].state, 'error')
  assert.match(s.rt.imStatusView()[conn.id].error, /forbidden/)
  const before = s.fake.sent.length
  await s.flush()
  assert.equal(s.fake.sent.length, before, 'permanent failure is not retried')
  s.fake.fails.push(Object.assign(new Error('network down'), {}))
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'first' }] } })
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'second' }] } })
  await s.flush()
  await delay(20)
  await s.rt.imEndpoint('im-retry', { id: conn.id })
})

test('a weixin QR login creates the connection paired with the scanning owner', async (t) => {
  const s = await start({ platform: 'weixin', adapter: {
    ...fakeAdapter(),
    id: 'weixin',
    async loginStart() { return { loginId: 'l1', qr: 'weixin://qr/abc', expiresAt: Date.now() + 60_000 } },
    async loginWait() {
      this.waits = (this.waits ?? 0) + 1
      if (this.waits < 2) return { status: 'waiting' }
      return {
        status: 'done',
        connection: { settings: { baseUrl: 'http://ilink/' }, secrets: { token: 'wx-tok' }, account: { id: 'bot-9', name: 'wxbot' } },
        owner: { id: 'owner-1', name: 'Fei' },
      }
    },
  } })
  t.after(s.stop)
  const login = await s.rt.imEndpoint('im-login-start', { platform: 'weixin', botId: 'a' })
  assert.equal(login.qr, 'weixin://qr/abc')
  const waiting = await s.rt.imEndpoint('im-login-wait', { platform: 'weixin', botId: 'a', loginId: 'l1' })
  assert.deepEqual(waiting, { status: 'waiting' })
  const done = await s.rt.imEndpoint('im-login-wait', { platform: 'weixin', botId: 'a', loginId: 'l1' })
  assert.equal(done.status, 'done')
  const conn = s.rt.state.im.connections[done.id]
  assert.ok(conn, 'connection created on confirm')
  assert.equal(conn.platform, 'weixin')
  assert.deepEqual(conn.paired, [{ id: 'owner-1', name: 'Fei', at: conn.paired[0].at }])
  assert.equal(conn.chats['owner-1'].kind, 'direct')
  assert.equal(conn.secrets.token, `IM_WEIXIN_${conn.id.slice(3, 9).toUpperCase()}_TOKEN`, 'the token is stored as a secret')
  assert.equal(s.rt.secretValue(conn.secrets.token), 'wx-tok')
  assert.equal(conn.settings.baseUrl, 'http://ilink/')
})

test('a platform status error is redacted of the stored secret', async (t) => {
  const s = await start({ adapter: (() => {
    const adapter = fakeAdapter()
    const connect = adapter.connect
    adapter.connect = (fields, env, handlers) => {
      const handle = connect(fields, env, handlers)
      handlers.onStatus({ state: 'error', error: 'platform echoed the token tok-1234 back' })
      return handle
    }
    return adapter
  })() })
  t.after(s.stop)
  const conn = await add(s)
  await s.flush()
  const status = s.rt.imStatusView()[conn.id]
  assert.equal(status.state, 'error')
  assert.ok(!status.error.includes('tok-1234'), 'the token is redacted')
})

// #1450: only the turn a chat asked for answers back to it. The Web UI, a peer Bot's
// message (message_bot) and a scheduled task all start turns of their own; their replies
// stay in the app instead of landing in every paired chat.
const pairedConn = async (s) => {
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  one.paired.push({ id: 'u1', name: 'U1', at: 1 })
  await s.rt.save()
  return { conn, one }
}

// User-role context the harness and DS Bot add to an IM turn, as their producers write it.
// Memory snapshots and a compaction checkpoint can land before the chat's own message.
const CONTEXT_BEFORE_IM = [
  { kind: 'ds-bot-memory-update', form: 'snapshot', sections: [{ name: 'ds-bot-memory-update', text: 'memory' }] },
  { kind: 'ds-bot-memory-recall', form: 'snapshot', ids: ['m1'], sections: [{ name: 'ds-bot-memory-recall', text: 'recalled' }] },
  { kind: 'ds-bot-group-memory', form: 'snapshot', sections: [{ name: 'ds-bot-group-memory', text: 'group memory' }] },
  { kind: 'compact-checkpoint', compactionId: 'c1' },
]
const CONTEXT_AFTER_IM = [
  { kind: 'runtime-context', form: 'snapshot', sections: [] },
  { kind: 'skill-catalog', form: 'catalog' },
  { kind: 'time-context', form: 'snapshot', sections: [{ name: 'time-context', text: 'now' }] },
  { kind: 'ds-bot-time-context', form: 'snapshot', sections: [{ name: 'ds-bot-time-context', text: 'now' }] },
  { kind: 'repeat-tool-reminder', form: 'notice', summary: 'bash × 3' },
  { kind: 'model-selection', form: 'notice', summary: 'flash → pro' },
  { kind: 'muse-manuscript', form: 'notice', summary: '剧本文件尚无有效交付回执' },
  { kind: 'tool-jobs', form: 'notice', summary: 'job 1 done' },
  { kind: 'tool-goal', form: 'notice', summary: 'complete: ship it' },
  { kind: 'jingliu-project', form: 'notice', summary: '已关联镜流制片项目' },
  { kind: 'jubian-generation-watch', form: 'notice', summary: '剧变视频生成结果已核对' },
  { kind: 'subagent-settled', form: 'notice', summary: 'sub1 completed', senderSessionId: 'sub1', stopReason: 'completed' },
  { kind: 'skill-invocation', form: 'instructions', name: 'short-drama' },
  { kind: 'agent-instructions', form: 'instructions', changes: [] },
  { kind: 'output-continuation' },
  { kind: 'ptc-mode' },
  { kind: 'working-directory' },
  { kind: 'screenplay-project-read' },
  { kind: 'jubian-video-selection' },
  { kind: 'cordis-host-runner' },
]
// Speakers: a peer Bot's relay, another agent's relay, an approval policy change, and the
// resume note of a part switch standing in for a sub-run's reply without an IM origin.
const SPEAKERS_JOINING = [
  { kind: 'bot', form: 'relay', role: 'request', exchangeId: 'x1', senderName: 'Writer', senderSessionId: 'b' },
  { kind: 'agent-message', form: 'relay', senderSessionId: 'b' },
  { kind: 'user-approval' },
  { kind: 'bot', role: 'reply', work: 'w1', replyTo: 'run1', exchangeId: 'run1', senderSessionId: 'sub1' },
]
// Notices that can wake a turn by themselves, after the turn the chat asked for ended.
const NOTICES_WAKING = [
  { kind: 'subagent-settled', form: 'notice', summary: 'sub1 completed', senderSessionId: 'sub1', stopReason: 'completed' },
  { kind: 'tool-jobs', form: 'notice', summary: 'job 1 done' },
  { kind: 'jubian-generation-watch', form: 'notice', summary: '剧变视频生成结果已核对' },
]
const emitOwnedContext = (s, id, source) => {
  if (source.kind === 'tool-jobs') {
    s.emitEvent(id, 'job/registered', { jobId: 'job1', owner: id })
    s.emitEvent(id, 'user/message', { source, content: [{ type: 'text', text: 'background job job1 finished' }] })
    return
  }
  if (source.kind === 'subagent-settled') {
    s.emitEvent(id, 'subagent/catalog', { version: 3, mode: 'one-shot', childId: source.senderSessionId })
  }
  s.emitEvent(id, 'user/message', context(source))
}

const context = source => ({ source, content: [{ type: 'text', text: `context from ${source.kind}` }] })

test('reply origin: an IM turn answers its own chat, and only that chat', async (t) => {
  const s = await start()
  t.after(s.stop)
  const { one } = await pairedConn(s)
  // A second paired chat of the same Bot, which this turn did not come from.
  one.paired.push({ id: 'u2', name: 'U2', at: 1 })
  one.chats['dm-u2'] = { kind: 'direct', title: 'U2', at: 1 }
  await s.rt.save()
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.fake.sent.length = 0
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'only for u1' }] } })
  await s.flush()
  assert.deepEqual(s.fake.sent.map(entry => entry.chat.key), ['dm-u1'])
})

test('dsh-im Feishu keeps an existing Bot, deduplicates delivery, and replies only to the originating topic', async (t) => {
  const connId = 'im_12345678'
  const legacyBot = 'bot_existing'
  const identity = { provider: 'feishu', domain: 'feishu', appId: 'cli_example', botOpenId: 'ou_bot' }
  const fingerprint = createHash('sha256').update(JSON.stringify(identity)).digest('hex')
  const seed = TEAM()
  seed.bots.b.name = 'oc_existing'
  seed.im = { connections: { [connId]: {
    id: connId, platform: 'feishu', enabled: true, botId: 'a', account: { id: 'ou_bot' },
    settings: { domain: 'feishu', appId: identity.appId }, secrets: {},
    paired: [{ id: 'ou_actor', name: 'Member' }], requests: [],
    chats: { oc_existing: { kind: 'group', title: 'oc_existing', target: { botId: 'b' }, auto: true, at: 1 } },
  } } }
  let onEvent
  let subscriptionSignal
  let disposals = 0
  let uncertainSends = 0
  const replies = []
  const service = {
    inboundVersion: 1,
    describeBot: async () => ({ channel: 'feishu', account: { fingerprint },
      capabilities: ['exclusive-text-consumer', 'reply-text-checked'] }),
    async consumeInbound(botId, options) {
      assert.equal(botId, legacyBot)
      assert.equal(options.expectedFingerprint, fingerprint)
      onEvent = options.onEvent
      subscriptionSignal = options.signal
      return () => { disposals += 1 }
    },
    async replyChecked(botId, route, text, options) {
      assert.equal(botId, legacyBot)
      assert.equal(options.expectedFingerprint, fingerprint)
      if (text === 'Unconfirmed answer') {
        uncertainSends += 1
        throw Object.assign(new Error('reply-result-unknown'), { code: 'reply-result-unknown' })
      }
      replies.push({ route, text })
      return { sent: true, messageId: 'om_answer' }
    },
  }
  t.mock.method(globalThis, 'fetch', async (url) => {
    const path = new URL(url).pathname
    if (path === '/open-apis/auth/v3/tenant_access_token/internal') return Response.json({ code: 0, tenant_access_token: 'fixture', expire: 7200 })
    if (path.endsWith('/members')) return Response.json({ code: 0, data: { items: [{ member_id: 'ou_actor', name: 'Mei' }] } })
    return Response.json({ code: 0, data: { name: 'Studio group' } })
  })
  const s = await start({ platform: 'feishu', seed, services: { dshIm: service }, config: { feishuDshIm: { [connId]: legacyBot } } })
  t.after(s.stop)
  await s.rt.load()
  await s.flush()
  assert.equal(s.fake.handlers, null, 'the built-in Feishu adapter did not open a second connection')
  assert.equal(typeof onEvent, 'function')
  const event = (messageId, threadId) => ({
    version: 1, channel: 'feishu', botId: legacyBot, fingerprint, messageId,
    conversation: { id: 'oc_existing', kind: 'group' }, actor: { id: 'ou_actor' },
    text: '@_user_1 Make a preview', mentions: [{ key: '@_user_1' }], mentionedAccount: true,
    reply: { messageId, conversationId: 'oc_existing', actorId: 'ou_actor', threadId },
  })
  const inbound = { signal: new AbortController().signal }
  await assert.rejects(async () => onEvent({ ...event('om_untrusted', 'omt_a'), fingerprint: 'wrong' }, inbound), /sender account/)
  await Promise.all([onEvent(event('om_first', 'omt_a'), inbound), onEvent(event('om_first', 'omt_a'), inbound)])
  assert.equal(s.prompts.length, 1)
  assert.equal(s.prompts[0].sessionId, 'b')
  // A group message tells the Bot who wrote it and whether they are on the allowlist.
  assert.equal(s.prompts[0].content[0].text, '[Chat app group "Studio group" · Mei · the owner]\nMake a preview')
  assert.equal(s.rt.botOf('b').name, 'Studio group')
  s.emitEvent('b', 'turn/start', { turn: s.prompts.length })
  for (const source of CONTEXT_BEFORE_IM) s.emitEvent('b', 'user/message', context(source))
  s.emitEvent('b', 'user/message', { source: { kind: 'user', rpcId: s.prompts.at(-1).requestId }, content: [{ type: 'text', text: 'Make a preview' }] })
  for (const source of CONTEXT_AFTER_IM) emitOwnedContext(s, 'b', source)
  s.emitEvent('b', 'assistant/message', { message: { content: [{ type: 'text', text: 'Preview done' }] } })
  await s.flush()
  assert.deepEqual(replies, [{ route: event('om_first', 'omt_a').reply, text: 'Preview done' }])
  s.emitEvent('b', 'turn/end', {})
  await onEvent(event('om_second', 'omt_b'), inbound)
  assert.deepEqual(s.prompts.map(prompt => prompt.sessionId), ['b', 'b'])
  s.imTurn('b')
  s.emitEvent('b', 'assistant/message', { message: { content: [{ type: 'text', text: 'Second topic' }] } })
  await s.flush()
  assert.deepEqual(replies.at(-1), { route: event('om_second', 'omt_b').reply, text: 'Second topic' })
  s.emitEvent('b', 'turn/start', {})
  s.emitEvent('b', 'user/message', { source: { kind: 'user' } })
  s.emitEvent('b', 'assistant/message', { message: { content: [{ type: 'text', text: 'Only in Muse' }] } })
  await s.flush()
  assert.equal(replies.length, 2)
  for (const [index, source] of SPEAKERS_JOINING.entries()) {
    await onEvent(event(`om_joined_${index}`, `omt_joined_${index}`), inbound)
    s.imTurn('b')
    s.emitEvent('b', 'user/message', context(source))
    s.emitEvent('b', 'assistant/message', { message: { content: [{ type: 'text', text: `Joined by ${source.kind}` }] } })
    await s.flush()
    assert.equal(replies.length, 2, `${source.kind} withdraws the topic's claim`)
    s.emitEvent('b', 'turn/end', {})
  }
  await onEvent(event('om_third', 'omt_c'), inbound)
  s.imTurn('b')
  s.emitEvent('b', 'assistant/message', { message: { content: [{ type: 'text', text: 'Unconfirmed answer' }] } })
  await s.flush()
  await s.rt.imEndpoint('im-retry', { id: connId })
  await s.flush()
  assert.equal(uncertainSends, 1)
  const direct = { ...event('om_direct', undefined), mentions: [], mentionedAccount: false,
    conversation: { id: 'oc_private', kind: 'dm' }, reply: { messageId: 'om_direct', conversationId: 'oc_private', actorId: 'ou_actor' } }
  await onEvent(direct, inbound)
  // The owner's private chat gets a Bot of its own, named after the owner.
  const ownChat = s.rt.state.im.connections[connId].chats.oc_private
  assert.equal(ownChat.title, 'Mei')
  assert.equal(ownChat.auto, true)
  const mine = ownChat.target.botId
  assert.equal(s.rt.botOf(mine).name, 'Mei')
  assert.equal(s.prompts.at(-1).sessionId, mine)
  s.imTurn(mine)
  s.emitEvent(mine, 'assistant/message', { message: { content: [{ type: 'text', text: 'Private answer' }] } })
  await s.flush()
  assert.deepEqual(replies.at(-1), { route: direct.reply, text: 'Private answer' })
  assert.deepEqual(await s.rt.imSend('b', 'Studio group', 'Unsolicited text'), { error: 'reply-only', chats: ['Studio group', 'Mei'] }, 'a Bot reaches every chat registered on the connection, those it does not answer too')
  assert.deepEqual(await s.rt.imSend('a', 'Mei', 'Report'), { error: 'reply-only', chats: ['Studio group', 'Mei'] }, 'the connection Bot reaches every chat on it, the owner\'s private chat included')
  await s.rt.imEndpoint('im-update', { id: connId, enabled: false })
  assert.equal(subscriptionSignal.aborted, true)
  assert.equal(disposals, 1)
  await assert.rejects(async () => onEvent(event('om_late', 'omt_c'), inbound), { name: 'AbortError' })
})

test('reply origin: a Web turn does not reach IM', async (t) => {
  const s = await start()
  t.after(s.stop)
  await pairedConn(s)
  s.emitEvent('a', 'user/message', { source: { kind: 'web' }, content: [{ type: 'text', text: 'typed in the browser' }] })
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'answer to the browser' }] } })
  await s.flush()
  assert.equal(s.fake.sent.length, 0)
})

test('reply origin: a peer Bot message and a scheduled task do not reach IM', async (t) => {
  const s = await start()
  t.after(s.stop)
  await pairedConn(s)
  for (const source of [{ kind: 'peer', from: 'b' }, { kind: 'schedule', taskId: 't1' }]) {
    s.emitEvent('a', 'user/message', { source, content: [{ type: 'text', text: 'work for you' }] })
    s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'internal reply' }] } })
    await s.flush()
  }
  assert.equal(s.fake.sent.length, 0)
})

test('reply origin: another source in the same turn withdraws the IM origin', async (t) => {
  const s = await start()
  t.after(s.stop)
  await pairedConn(s)
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.emitEvent('a', 'user/message', { source: { kind: 'peer', from: 'b' }, content: [{ type: 'text', text: 'also this' }] })
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'reply' }] } })
  await s.flush()
  assert.equal(s.fake.sent.length, 0, 'a mixed turn sends nothing')
})

test('reply origin: model context before and after the IM message keeps the turn its chat\'s to answer', async (t) => {
  const s = await start()
  t.after(s.stop)
  await pairedConn(s)
  await dm(s, 'u1', 'hi')
  const id = s.prompts.at(-1).sessionId
  s.emitEvent(id, 'turn/start', { turn: s.prompts.length })
  for (const source of CONTEXT_BEFORE_IM) s.emitEvent(id, 'user/message', context(source))
  s.emitEvent(id, 'user/message', { source: { kind: 'user', rpcId: s.prompts.at(-1).requestId }, content: [{ type: 'text', text: 'from the chat' }] })
  for (const source of CONTEXT_AFTER_IM) emitOwnedContext(s, id, source)
  s.fake.sent.length = 0
  s.emitEvent(id, 'assistant/message', { message: { content: [{ type: 'text', text: 'the answer' }] } })
  await s.flush()
  assert.deepEqual(s.fake.sent.map(entry => entry.chat.key), ['dm-u1'])
})

test('reply origin: a peer Bot, another agent or an approval joining the turn still withdraws it', async (t) => {
  const s = await start()
  t.after(s.stop)
  await pairedConn(s)
  for (const source of SPEAKERS_JOINING) {
    await dm(s, 'u1', 'hi')
    s.imTurn('a')
    s.fake.sent.length = 0
    s.emitEvent('a', 'user/message', context(source))
    s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'reply' }] } })
    await s.flush()
    assert.equal(s.fake.sent.length, 0, `${source.kind} makes a mixed turn`)
    s.emitEvent('a', 'turn/end', {})
  }
})

test('reply origin: a notice that wakes a Bot turn of its own gives that turn no chat', async (t) => {
  const s = await start()
  t.after(s.stop)
  await pairedConn(s)
  for (const source of NOTICES_WAKING) {
    await dm(s, 'u1', 'hi')
    s.imTurn('a')
    s.emitEvent('a', 'turn/end', {})
    s.fake.sent.length = 0
    s.emitEvent('a', 'turn/start', { turn: s.prompts.length + 1 })
    s.emitEvent('a', 'user/message', context(source))
    s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: `woken by ${source.kind}` }] } })
    await s.flush()
    assert.equal(s.fake.sent.length, 0, `a turn ${source.kind} woke stays in Muse`)
    s.emitEvent('a', 'turn/end', {})
  }
})

test('reply origin: a notice that wakes the group after its relay turn ends the chat\'s claim; a memory snapshot does not', async (t) => {
  const s = await start()
  t.after(s.stop)
  const { one } = await pairedConn(s)
  one.chats.g1 = { kind: 'group', title: 'G', target: { roomId: 'r1' }, at: 1 }
  await s.rt.save()
  const room = s.rt.roomOf('r1')
  const lateResult = { kind: 'bot', form: 'relay', role: 'post', exchangeId: 'e2', senderName: 'Writer', senderSessionId: 'b', roomId: 'r1' }
  await gm(s, 'u1', 'hello group')
  s.imTurn('r1')
  s.emitEvent('r1', 'turn/end', {})
  s.fake.sent.length = 0
  s.emitEvent('r1', 'turn/start', { turn: 2 })
  s.emitEvent('r1', 'user/message', context(CONTEXT_BEFORE_IM.find(source => source.kind === 'ds-bot-group-memory')))
  s.emitEvent('r1', 'user/message', { source: lateResult, content: [{ type: 'text', text: '[Group post from Writer]\nlast result' }] })
  s.rt.logRoom(room, { who: 'Writer', botId: 'b', text: 'last result' })
  await s.flush()
  assert.deepEqual(s.fake.sent.map(entry => [entry.chat.key, entry.text]), [['g1', '**Writer**: last result']])
  s.emitEvent('r1', 'turn/end', {})
  for (const source of NOTICES_WAKING) {
    await gm(s, 'u1', `again for ${source.kind}`)
    s.imTurn('r1')
    s.emitEvent('r1', 'turn/end', {})
    s.fake.sent.length = 0
    s.emitEvent('r1', 'turn/start', { turn: s.prompts.length + 1 })
    s.emitEvent('r1', 'user/message', context(source))
    s.rt.logRoom(room, { who: 'Writer', botId: 'b', text: `after ${source.kind}` })
    await s.flush()
    assert.equal(s.fake.sent.length, 0, `a group turn ${source.kind} woke stays in Muse`)
    s.emitEvent('r1', 'turn/end', {})
  }
})

test('reply origin: the turn ending stops later output from going out', async (t) => {
  const s = await start()
  t.after(s.stop)
  await pairedConn(s)
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.emitEvent('a', 'turn/end', {})
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'late' }] } })
  await s.flush()
  assert.equal(s.fake.sent.length, 0)
})

test('reply origin: an IM message this process never registered sends nothing', async (t) => {
  const s = await start()
  t.after(s.stop)
  await pairedConn(s)
  // As after a restart, or a redelivery: the id looks like IM's but no chat is known.
  s.emitEvent('a', 'user/message', { source: { kind: 'user', rpcId: 'im:telegram:from-another-run' }, content: [{ type: 'text', text: 'hi' }] })
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'reply' }] } })
  await s.flush()
  assert.equal(s.fake.sent.length, 0)
})

test('reply origin: the group line follows the turn that started it', async (t) => {
  const s = await start()
  t.after(s.stop)
  const { one } = await pairedConn(s)
  one.chats.g1 = { kind: 'group', title: 'G', target: { roomId: 'r1' }, at: 1 }
  await s.rt.save()
  const room = s.rt.roomOf('r1')
  // A group turn nobody asked for in IM: its member lines stay in the app.
  s.emitEvent('r1', 'user/message', { source: { kind: 'web' }, content: [{ type: 'text', text: 'from the browser' }] })
  s.rt.logRoom(room, { who: 'Writer', botId: 'b', text: 'member spoke' })
  await s.flush()
  assert.equal(s.fake.sent.length, 0)
  // Asked for in the group's IM chat: the same line goes back there.
  await gm(s, 'u1', 'hello group')
  s.imTurn('r1')
  s.rt.logRoom(room, { who: 'Writer', botId: 'b', text: 'member spoke' })
  await s.flush()
  assert.deepEqual(s.fake.sent.map(entry => [entry.chat.key, entry.text]), [['g1', '**Writer**: member spoke']])
})

test('reply origin: a question card follows its turn, and a Web turn gets none', async (t) => {
  const s = await start()
  t.after(s.stop)
  await pairedConn(s)
  // A turn from the Web asks a question: the card stays in the app.
  s.emitEvent('a', 'user/message', { source: { kind: 'web' }, content: [{ type: 'text', text: 'from the browser' }] })
  s.rt.state.questions.a = { id: 'qw', question: 'From the Web?', options: [{ label: 'yes' }] }
  await s.rt.save()
  await s.flush()
  assert.equal(s.fake.sent.length, 0)
  // The IM turn asks one: it goes to the chat that asked.
  delete s.rt.state.questions.a
  await s.rt.save()
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.rt.state.questions.a = { id: 'qi', question: 'From IM?', options: [{ label: 'yes' }] }
  await s.rt.save()
  await s.flush()
  const cards = s.fake.sent.filter(entry => entry.buttons !== undefined)
  assert.equal(cards.length, 1)
  assert.equal(cards[0].chat.key, 'dm-u1')
  assert.match(cards[0].text, /From IM\?/)
})

test('reply origin: a turn that runs past any window still answers its chat', async (t) => {
  const s = await start()
  t.after(s.stop)
  await pairedConn(s)
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  // A turn that runs for hours is still the turn this chat asked for.
  const later = Date.now() + 3 * 60 * 60 * 1000
  t.mock.timers.enable({ apis: ['Date'], now: later })
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'long answer' }] } })
  await s.flush()
  assert.deepEqual(s.fake.sent.map(entry => entry.text), ['long answer'])
})

test('reply origin: a message that waited in the queue past any window still names its chat', async (t) => {
  const s = await start()
  t.after(s.stop)
  await pairedConn(s)
  await dm(s, 'u1', 'hi')
  const requestId = s.prompts.at(-1).requestId
  // The Bot was busy: this message waits hours before its turn starts.
  const later = Date.now() + 3 * 60 * 60 * 1000
  t.mock.timers.enable({ apis: ['Date'], now: later })
  s.emitEvent('a', 'user/message', { source: { kind: 'user', rpcId: requestId }, content: [{ type: 'text', text: 'from the chat' }] })
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'answers the queue' }] } })
  await s.flush()
  assert.deepEqual(s.fake.sent.map(entry => entry.text), ['answers the queue'])
})

// The four gaps found on the first head of #1450: a card must follow its own
// connection, answering one keeps the chat for the turn the answer continues, a
// group keeps its chat while its members still work after the relay turn, and
// unpairing stops a running turn from replying.

test('reply origin: cards and approvals leave only on the connection whose chat asked', async (t) => {
  const s = await start()
  t.after(s.stop)
  const telegram = s.fake
  const dingtalk = fakeAdapter()
  const original = adapters.dingtalk
  adapters.dingtalk = dingtalk
  t.after(() => { adapters.dingtalk = original })
  const connA = await add(s)
  const connB = await s.rt.imEndpoint('im-add', { platform: 'dingtalk', botId: 'a', fields: FIELDS.dingtalk })
  for (const id of [connA.id, connB.id]) {
    const one = s.rt.state.im.connections[id]
    one.paired.push({ id: 'u1', name: 'U1', at: 1 })
    one.chats['dm-u1'] = { kind: 'direct', title: 'U1', at: 1 }
  }
  await s.rt.save()
  await s.flush()
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  telegram.sent.length = 0
  dingtalk.sent.length = 0

  s.rt.state.questions.a = { id: 'q1', question: 'Which?', options: [{ label: 'yes' }, { label: 'no' }] }
  await s.rt.save()
  await s.flush()
  assert.equal(telegram.sent.filter(entry => entry.buttons?.[0]?.data.startsWith('q:')).length, 1, 'the asking chat got its question card')
  assert.equal(dingtalk.sent.filter(entry => entry.buttons?.[0]?.data.startsWith('q:')).length, 0, 'the other connection got no question card')
  delete s.rt.state.questions.a

  s.rt.state.secretRequests = { a: [{ id: 's1', name: 'MY_KEY', purpose: 'for tests', status: 'pending', askedAt: 1 }] }
  await s.rt.save()
  await s.flush()
  assert.equal(telegram.sent.filter(entry => entry.text.includes('MY_KEY')).length, 1, 'the asking chat got the secret request')
  assert.equal(dingtalk.sent.filter(entry => entry.text.includes('MY_KEY')).length, 0, 'the other connection got no secret request')
  s.rt.state.secretRequests = {}

  s.rt.state.views.a = { id: 'v1', title: 'Pick', view: { type: 'text', text: 'Answer me' } }
  await s.rt.save()
  await s.flush()
  assert.equal(telegram.sent.filter(entry => entry.text.includes('Pick')).length, 1, 'the asking chat got the view card')
  assert.equal(dingtalk.sent.filter(entry => entry.text.includes('Pick')).length, 0, 'the other connection got no view card')
  delete s.rt.state.views.a

  telegram.sent.length = 0
  dingtalk.sent.length = 0
  void s.fireApprovals({ agent: { id: 'a' }, toolName: 'bash', reason: 'run it', signal: new AbortController().signal }, () => new Promise(() => {}))
  await s.flush()
  assert.equal(telegram.sent.filter(entry => entry.buttons?.[0]?.data.startsWith('a:')).length, 1, 'the asking chat got the approval card')
  assert.equal(dingtalk.sent.filter(entry => entry.buttons?.[0]?.data.startsWith('a:')).length, 0, 'the other connection got no approval card')

  // Muse: a money card is answered only in the owner's own Muse, so no chat gets one, not even on a resend pass.
  telegram.sent.length = 0
  void s.fireApprovals({ agent: { id: 'a' }, toolName: 'image_generate', reason: 'Spends ¥2,400', money: true, signal: new AbortController().signal }, () => new Promise(() => {}))
  await s.flush()
  assert.equal(s.rt.approvalsView().filter(entry => entry.money === true).length, 1, 'the money card is open')
  await s.rt.save()
  await s.flush()
  assert.equal(telegram.sent.some(entry => entry.text.includes('2,400')), false, 'no chat got the money card')
})

test('reply origin: an answer from IM keeps its chat for the turn the answer continues', async (t) => {
  const s = await start()
  t.after(s.stop)
  await pairedConn(s)
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.rt.state.questions.a = { id: 'q1', question: 'Which?', options: [{ label: 'yes' }, { label: 'no' }] }
  await s.rt.save()
  await s.flush()
  s.fake.sent.length = 0
  // The chat answers its own card; the host queues the answer as the next message.
  await s.fake.handlers.onAction({ chat: { key: 'dm-u1', kind: 'direct', title: 'U1' }, sender: { id: 'u1', name: 'U1' }, data: 'q:q1:0', messageId: 1 })
  s.emitEvent('a', 'turn/start', { turn: 2 })
  s.emitEvent('a', 'user/message', s.agentOf('a').lastFollowup)
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'after the answer' }] } })
  await s.flush()
  assert.deepEqual(s.fake.sent.map(entry => [entry.chat.key, entry.text]), [['dm-u1', 'after the answer']])
})

test('reply origin: a group keeps its chat while members work after the relay turn', async (t) => {
  const s = await start()
  t.after(s.stop)
  const { one } = await pairedConn(s)
  one.chats.g1 = { kind: 'group', title: 'G', target: { roomId: 'r1' }, at: 1 }
  await s.rt.save()
  const room = s.rt.roomOf('r1')
  await gm(s, 'u1', 'hello group')
  s.imTurn('r1')
  s.fake.sent.length = 0
  // The group's relay turn ends at once; a member keeps working.
  s.emitEvent('r1', 'turn/end', {})
  s.emitEvent('r1', 'user/message', {
    source: { kind: 'bot', form: 'relay', role: 'post', exchangeId: 'e1', senderName: 'Writer', senderSessionId: 'b', roomId: 'r1' },
    content: [{ type: 'text', text: '[Group post from Writer]\nlate result' }],
  })
  s.rt.logRoom(room, { who: 'Writer', botId: 'b', text: 'late result' })
  await s.flush()
  assert.deepEqual(s.fake.sent.map(entry => [entry.chat.key, entry.text]), [['g1', '**Writer**: late result']])
})

test('reply origin: unbinding or rebinding the chat stops a running group turn from replying', async (t) => {
  const s = await start()
  t.after(s.stop)
  const { one } = await pairedConn(s)
  one.chats.g1 = { kind: 'group', title: 'G', target: { roomId: 'r1' }, at: 1 }
  await s.rt.save()
  const room = s.rt.roomOf('r1')
  await gm(s, 'u1', 'hello group')
  s.imTurn('r1')
  s.fake.sent.length = 0
  s.emitEvent('r1', 'turn/end', {})
  // While the chat still follows the group, its lines go out.
  s.rt.logRoom(room, { who: 'Writer', botId: 'b', text: 'first result' })
  await s.flush()
  assert.deepEqual(s.fake.sent.map(entry => entry.text), ['**Writer**: first result'])
  s.fake.sent.length = 0
  // The app unbinds the chat while the group keeps working: late lines must not follow
  // the old origin into a chat that no longer points at the group.
  await s.rt.imEndpoint('im-chat', { id: one.id, chatKey: 'g1', target: null })
  s.rt.logRoom(room, { who: 'Writer', botId: 'b', text: 'late result' })
  await s.flush()
  assert.equal(s.fake.sent.length, 0, 'an unbound chat gets no late lines')
  // Pointing the same chat at another Bot stops the old group's lines too.
  await s.rt.imEndpoint('im-chat', { id: one.id, chatKey: 'g1', target: { botId: 'b' } })
  s.rt.logRoom(room, { who: 'Writer', botId: 'b', text: 'later result' })
  await s.flush()
  assert.equal(s.fake.sent.length, 0, 'a rebound chat gets no lines from the old target')
})

// Feedback 0d48af1e: a Bot reading a group could not tell which chat-app chat was bound to it.
test('read_group_chat names the chat-app chats bound to the group, with their chat keys', async (t) => {
  const s = await start()
  t.after(s.stop)
  const { one } = await pairedConn(s)
  one.chats.g1 = { kind: 'group', title: 'G', target: { roomId: 'r1' }, at: 1 }
  await s.rt.save()
  assert.deepEqual(s.rt.imChatsOfRoom('r1').map(({ kind, title, chatKey, on }) => ({ kind, title, chatKey, on })), [{ kind: 'group', title: 'G', chatKey: 'g1', on: true }])
  assert.deepEqual(s.rt.imChatsOfRoom('elsewhere'), [])
  const read = await s.rt.teamTools.find(tool => tool.name === 'read_group_chat').execute({ group: s.rt.roomOf('r1').name }, { agent: { id: 'a' } })
  assert.match(read, /^Linked chat-app chats: \S+ group "G", chat key g1\n/)
})

test('reply origin: a member result that wakes the group after its relay turn still reaches the chat', async (t) => {
  const s = await start()
  t.after(s.stop)
  const { one } = await pairedConn(s)
  one.chats.g1 = { kind: 'group', title: 'G', target: { roomId: 'r1' }, at: 1 }
  await s.rt.save()
  const room = s.rt.roomOf('r1')
  await gm(s, 'u1', 'hello group')
  s.imTurn('r1')
  s.emitEvent('r1', 'turn/end', {})
  s.fake.sent.length = 0
  // The last member finishes after the relay turn ended: the host posts its result into
  // the group's own Session and starts a turn for it. The turn starts (and looks idle)
  // before its user/message arrives, which must not clear the chat that asked.
  s.emitEvent('r1', 'turn/start', { turn: 2 })
  s.emitEvent('r1', 'user/message', {
    source: { kind: 'bot', form: 'relay', role: 'post', exchangeId: 'e2', senderName: 'Writer', senderSessionId: 'b', roomId: 'r1' },
    content: [{ type: 'text', text: '[Group post from Writer]\nlast result' }],
  })
  s.rt.logRoom(room, { who: 'Writer', botId: 'b', text: 'last result' })
  await s.flush()
  assert.deepEqual(s.fake.sent.map(entry => [entry.chat.key, entry.text]), [['g1', '**Writer**: last result']])
})

test('reply origin: unpairing the chat stops a running turn from replying', async (t) => {
  const s = await start()
  t.after(s.stop)
  const { one } = await pairedConn(s)
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.fake.sent.length = 0
  await s.rt.imEndpoint('im-unpair', { id: one.id, senderId: 'u1' })
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'still there?' }] } })
  await s.flush()
  assert.equal(s.fake.sent.length, 0)
})

test('reply origin: a stale card answered in a race does not claim the chat for a later turn', async (t) => {
  const s = await start()
  t.after(s.stop)
  await pairedConn(s)
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.rt.state.questions.a = { id: 'q1', question: 'Which?', options: [{ label: 'yes' }] }
  await s.rt.save()
  await s.flush()
  s.fake.sent.length = 0
  s.emitEvent('a', 'turn/end', {})
  // The card is still on the phone, but the app settled it first: answering races it.
  s.rt.answerQuestion = async () => { throw Object.assign(new Error('This question is no longer open'), { code: 'bot/stale' }) }
  await s.fake.handlers.onAction({ chat: { key: 'dm-u1', kind: 'direct', title: 'U1' }, sender: { id: 'u1', name: 'U1' }, data: 'q:q1:0', messageId: 1 })
  await s.flush()
  const stale = s.fake.sent.length
  assert.ok(stale >= 1, 'the stale answer is told')
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'a later, unrelated turn' }] } })
  await s.flush()
  assert.equal(s.fake.sent.length, stale, 'the stale answer did not claim the chat')
})


test('mixed IM chats cannot reclaim the same turn, and the next turn starts clean', async t => {
  const s = await start()
  t.after(s.stop)
  const { conn } = await pairedConn(s)
  s.rt.state.im.connections[conn.id].paired.push({ id: 'u2', name: 'U2', at: 1 })
  await dm(s, 'u1', 'first')
  s.imTurn('a')
  await dm(s, 'u2', 'second')
  s.emitEvent('a', 'user/message', { source: { kind: 'user', rpcId: s.prompts.at(-1).requestId } })
  await dm(s, 'u1', 'third')
  s.emitEvent('a', 'user/message', { source: { kind: 'user', rpcId: s.prompts.at(-1).requestId } })
  s.fake.sent.length = 0
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'mixed' }] } })
  await s.flush()
  assert.equal(s.fake.sent.length, 0)
  await dm(s, 'u1', 'fresh')
  s.imTurn('a')
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'clean' }] } })
  await s.flush()
  assert.deepEqual(s.fake.sent.map(x => [x.chat.key, x.text]), [['dm-u1', 'clean']])
})

test('a Web question answer cannot inherit a previous IM destination', async t => {
  const s = await start()
  t.after(s.stop)
  await pairedConn(s)
  await dm(s, 'u1', 'first')
  s.imTurn('a')
  s.emitEvent('a', 'user/message', { source: { kind: 'user-question-reply', callId: 'c1', outcome: 'answered' } })
  s.fake.sent.length = 0
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'private answer' }] } })
  await s.flush()
  assert.equal(s.fake.sent.length, 0)
})

// #1417: a 5xx was retryable with no limit, so one message held its chat's queue
// forever while the status still said ready. The retry budget is now bounded, the
// status says what happened, and the messages behind the failed one still go out.
test('a send that keeps answering 5xx keeps an exhausted send for manual retry while the queue moves on', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  one.paired.push({ id: 'u1', name: 'U1', at: 1 })
  await s.rt.save()
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.fake.sent.length = 0
  const fail = () => Object.assign(new Error('Feishu answered 502'), { status: 502, retryAfter: 0.005 })
  s.fake.fails.push(fail(), fail(), fail(), fail())
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'first' }] } })
  await delay(120)
  assert.equal(s.fake.sent.filter(job => job.text === 'first').length, 4, 'the first message pauses after four attempts')
  const status = s.rt.imStatusView()[conn.id]
  assert.equal(status.state, 'error')
  assert.match(status.error, /Send failed after 4 attempts: Feishu answered 502/)
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'second' }] } })
  await delay(40)
  assert.equal(s.fake.sent.filter(job => job.text === 'second').length, 1, 'the next message is not held behind the failed one')
  assert.equal(s.rt.imStatusView()[conn.id].state, 'error', 'a later success cannot hide an undelivered message')
  await s.rt.imEndpoint('im-retry', { id: conn.id })
  await delay(40)
  assert.equal(s.fake.sent.filter(job => job.text === 'first').length, 5)
  assert.equal(s.rt.imStatusView()[conn.id].state, 'ready')
})

test('a retrying send shows a retrying status before the budget runs out', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  one.paired.push({ id: 'u1', name: 'U1', at: 1 })
  await s.rt.save()
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.fake.sent.length = 0
  s.fake.fails.push(Object.assign(new Error('Feishu answered 502'), { status: 502, retryAfter: 0.2 }))
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'slow' }] } })
  await delay(60)
  const status = s.rt.imStatusView()[conn.id]
  assert.equal(status.state, 'retrying')
  assert.match(status.error, /502/)
  await delay(220)
  assert.equal(s.fake.sent.filter(job => job.text === 'slow').length, 2)
  assert.equal(s.rt.imStatusView()[conn.id].state, 'ready')
})

test('send recovery restores the adapter state, isolates chats, and keeps adapter errors visible', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  one.paired.push({ id: 'u1', name: 'U1', at: 1 }, { id: 'u2', name: 'U2', at: 2 })
  await s.rt.save()
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  await dm(s, 'u2', 'hi')
  s.fake.sent.length = 0

  // Transient failure while reconnecting restores 'reconnecting' instead of assuming 'ready'.
  s.fake.handlers.onStatus({ state: 'reconnecting' })
  s.fake.fails.push(Object.assign(new Error('502'), { status: 502, retryAfter: 0.005 }))
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'during-reconnect' }] } })
  await delay(60)
  assert.equal(s.rt.imStatusView()[conn.id].state, 'reconnecting')

  // Chat A's dropped send error survives when Chat B succeeds, and an adapter error is never hidden by send retrying.
  s.fake.handlers.onStatus({ state: 'ready' })
  s.rt.state.im.connections[conn.id].chats['dm-u2'].target = { botId: 'b' }
  await s.rt.save()
  s.fake.fails.push(Object.assign(new Error('chat-a-down'), { status: 403, permanent: true }))
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'fails-u1' }] } })
  await delay(40)
  assert.equal(s.rt.imStatusView()[conn.id].state, 'error')
  s.emitEvent('b', 'assistant/message', { message: { content: [{ type: 'text', text: 'ok-u2' }] } })
  await delay(40)
  assert.equal(s.rt.imStatusView()[conn.id].state, 'error')
  assert.match(s.rt.imStatusView()[conn.id].error, /chat-a-down/)

  s.fake.handlers.onStatus({ state: 'error', error: 'handshake refused' })
  s.fake.fails.push(Object.assign(new Error('502'), { status: 502, retryAfter: 0.2 }))
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'retry-under-err' }] } })
  await delay(40)
  assert.equal(s.rt.imStatusView()[conn.id].state, 'error')
  assert.equal(s.rt.imStatusView()[conn.id].error, 'handshake refused')
})

test('an approval card whose send exhausts retries is retained and re-delivered by Try again', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  one.paired.push({ id: 'u1', name: 'U1', at: 1 })
  await s.rt.save()
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.fake.sent.length = 0

  const fail = () => Object.assign(new Error('Feishu answered 502'), { status: 502, retryAfter: 0.005 })
  s.fake.fails.push(fail(), fail(), fail(), fail())
  const original = new AbortController()
  const racing = s.fireApprovals(
    { agent: { id: 'a' }, toolName: 'bash', reason: 'run it', signal: original.signal },
    () => new Promise(() => {}),
  )
  await delay(140)
  assert.equal(s.fake.sent.filter(job => /bash/.test(job.text)).length, 4)

  // Try again resumes the original card and its pending delivery callback.
  await s.rt.imEndpoint('im-retry', { id: conn.id })
  await delay(60)
  const card = s.fake.sent.at(-1)
  assert.match(card.text, /bash/)
  assert.equal(s.fake.sent.filter(job => /bash/.test(job.text)).length, 5)
  const approvalId = card.buttons[0].data.split(':')[1]
  await s.fake.handlers.onAction({ chat: { key: 'dm-u1', kind: 'direct', title: 'U1' }, sender: { id: 'u1', name: 'U1' }, data: `a:${approvalId}:allow`, messageId: card.messageId ?? 1 })
  assert.equal((await racing)[0], 'allowed-once')
})

async function startSwitchHarness(t, { tokens = new Map([['a', 1_000]]), cwd = () => undefined } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'dsb-im-switch-'))
  const work = join(home, 'work')
  mkdirSync(work, { recursive: true })
  writeFileSync(join(home, 'state.json'), JSON.stringify({ ...TEAM(), workspace: work }))
  let created = 0
  let failCreate = false
  let idleGate
  let createGate
  const fake = fakeAdapter()
  const real = adapters.telegram
  adapters.telegram = fake
  const ctx = fakeContext({
    services: {
      tokenMeter: {
        measure: session => ({ totalTokens: tokens.get(session.id) ?? 0 }),
        estimateMessage: () => 50,
      },
    },
  })
  const prompts = []
  let sessionCount = 0
  const agents = new Map()
  const agentOf = (id) => {
    if (!agents.has(id)) {
      const nextStep = []
      const nextTurn = []
      const calls = []
      agents.set(id, {
        id,
        calls,
        status: 'idle',
        session: {
          id,
          seq: 1,
          header: { cwd: cwd(id) ?? work },
          requestHeader: () => ({ config: { provider: 'deepseek', model: 'chat' } }),
          deriveMessages: () => [],
          toolHistory: () => [],
        },
        followup(message) {
          this.lastFollowup = message
          this.followed = (this.followed ?? 0) + 1
          calls.push(['followup', message])
          nextTurn.push(message)
        },
        steer(message) { calls.push(['steer', message]); nextStep.push(message) },
        inject(message) { calls.push(['inject', message]); nextStep.push(message) },
        send(message, target) { (target === 'next-turn' ? nextTurn : nextStep).push(message); calls.push(['send', message]) },
        cancel() {},
        whenIdle() { return idleGate ?? Promise.resolve() },
        async runMaintenance(fn) { return fn(AbortSignal.timeout(60_000)) },
        inbox: {
          nextStep,
          nextTurn,
          prepend(target, message) { (target === 'next-turn' ? nextTurn : nextStep).unshift(message) },
          remove(msgId) {
            for (const list of [nextStep, nextTurn]) {
              const at = list.findIndex(entry => entry.id === msgId)
              if (at !== -1) return list.splice(at, 1).length === 1
            }
            return false
          },
        },
      })
    }
    return agents.get(id)
  }
  Object.assign(ctx, {
    llm: {
      listProviders: () => [],
      listModels: async () => [],
      resolveModelInfo: async () => ({ context: { contextWindow: 200_000 }, defaultMaxTokens: 0 }),
    },
    workspaceRegistry: {
      get: () => ({ id: 'w1', path: work }),
      resolveByPath: async () => ({ id: 'w1', path: work }),
      create: async () => ({ id: 'w1', path: work }),
      archiveSession: async () => {},
    },
    sessionController: {
      // Chat Bots made for IM chats get Sessions of their own.
      create: async () => ({ sessionId: `s${++sessionCount}` }),
      prompt: async (request) => { prompts.push(request); return { ok: true } },
      create: async () => {
        if (createGate) await createGate()
        if (failCreate) throw new Error('create failed')
        return { sessionId: `s${++created}` }
      },
      resolveAgent: async sessionId => ({ agent: agentOf(sessionId) }),
      selectModel: async () => {},
      page: async () => ({ records: [], hasMore: false }),
    },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
    sessionTitle: { rename: async () => {} },
  })
  const rt = createRuntime(ctx, { home })
  t.after(async () => {
    adapters.telegram = real
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  })
  let seq = 0
  const emitEvent = (sessionId, type, data) => {
    for (const listener of ctx.listeners.get('session/event') ?? []) {
      if (listener.length >= 2) listener({ id: sessionId }, { type, seq: ++seq, data, time: Date.now() })
    }
  }
  const runChain = async (eventName, payload) => {
    const chain = [...(ctx.listeners.get(eventName) ?? [])]
    const run = index => (index >= chain.length ? undefined : chain[index](payload, () => run(index + 1)))
    return run(0)
  }
  const preStep = async (sessionId, messages, step) => {
    const agent = agentOf(sessionId)
    const chain = [...(ctx.listeners.get('agent/pre-step') ?? [])]
    const run = index => (index >= chain.length
      ? Promise.resolve({ kind: 'enter', messages })
      : chain[index]({ agent, messages, turn: 1, step, signal: AbortSignal.timeout(60_000), modelSelection: {} }, () => run(index + 1)))
    return run(0)
  }
  const fireRequestError = (sessionId, code) => runChain('agent/request-error', {
    agent: agentOf(sessionId),
    failure: { code },
    signal: AbortSignal.timeout(60_000),
  })
  const fireApprovals = (request, next) => Promise.all((ctx.listeners.get('approval/request') ?? []).map(listener => listener(request, next)))

  const conn = await rt.imEndpoint('im-add', { platform: 'telegram', botId: 'a', fields: { token: 'tok-1234' } })
  rt.state.im.connections[conn.id].paired.push({ id: 'u1', name: 'U1', at: 1 })
  // The private chat stays with the connection's Bot 'a', whose parts these tests switch.
  rt.state.im.connections[conn.id].chatBots = false
  await rt.save()

  const waitHandoff = async (sessionIdOf) => {
    for (let i = 0; i < 300; i += 1) {
      const sid = sessionIdOf()
      if (sid !== undefined && agentOf(sid).inbox.nextTurn.length > 0) return sid
      await delay(10)
    }
    throw new Error('timed out waiting for switch handoff message')
  }

  return {
    rt, fake, prompts, tokens, agentOf, emitEvent, preStep, fireRequestError, fireApprovals, waitHandoff, conn, work,
    setFailCreate: (value) => { failCreate = value },
    setIdleGate: (gate) => { idleGate = gate },
    setCreateGate: (gate) => { createGate = gate },
  }
}

test('reply origin: a mid-turn part switch keeps delivering the resumed turn back to its IM chat', async (t) => {
  const s = await startSwitchHarness(t)
  const { rt, fake, prompts, tokens, agentOf, emitEvent, preStep, fireApprovals, waitHandoff, setFailCreate } = s

  await fake.handlers.onMessage({ chat: { key: 'dm-u1', kind: 'direct', title: 'U1' }, sender: { id: 'u1', name: 'U1' }, text: 'run long task' })
  const requestId = prompts.at(-1)?.requestId
  assert.ok(requestId)
  fake.sent.length = 0

  // Step 1 on part 1 ('a'): user/message is admitted and runs a tool call.
  emitEvent('a', 'turn/start', { turn: 1 })
  const step1 = await preStep('a', [{ content: [{ type: 'text', text: 'run long task' }], source: { kind: 'user', rpcId: requestId } }], 1)
  assert.equal(step1.kind, 'enter')
  emitEvent('a', 'user/message', { source: { kind: 'user', rpcId: requestId }, content: [{ type: 'text', text: 'run long task' }] })
  emitEvent('a', 'assistant/message', { turn: 1, message: { content: [{ type: 'tool-call', id: 'tc1', name: 'bash', arguments: '{}' }] } })

  // Step 2 hits the hard context limit mid-turn and triggers a resumed switch to part 2 ('s1').
  tokens.set('a', 195_000)
  const step2 = await preStep('a', [], 2)
  assert.equal(step2.kind, 'reject')
  emitEvent('a', 'turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'hook', reason: 'pre-step' } } })

  const part2 = await waitHandoff(() => (rt.botOf('a').sessionId === 'a' ? undefined : rt.botOf('a').sessionId))
  assert.equal(part2, 's1')
  const handoffMsg = agentOf(part2).inbox.nextTurn.shift()
  assert.ok(handoffMsg)

  // Part 2 runs the resumed turn, opens an approval card, and answers the user.
  emitEvent(part2, 'turn/start', { turn: 1 })
  const p2Step1 = await preStep(part2, [handoffMsg], 1)
  assert.equal(p2Step1.kind, 'enter')
  emitEvent(part2, 'user/message', { source: handoffMsg.source, content: handoffMsg.content })
  const approval = fireApprovals({ agent: agentOf(part2), toolName: 'bash', reason: 'run part 2 command', signal: new AbortController().signal }, () => new Promise(() => {}))
  await delay(30)
  const card = fake.sent.find(job => /run part 2 command/.test(job.text))
  assert.ok(card)
  const approvalId = card.buttons[0].data.split(':')[1]
  await fake.handlers.onAction({ chat: { key: 'dm-u1', kind: 'direct', title: 'U1' }, sender: { id: 'u1', name: 'U1' }, data: `a:${approvalId}:allow`, messageId: card.messageId ?? 1 })
  assert.equal((await approval)[0], 'allowed-once')
  fake.sent.length = 0

  emitEvent(part2, 'assistant/message', { turn: 1, message: { content: [{ type: 'text', text: 'finished in part 2' }] } })
  emitEvent(part2, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await delay(30)

  assert.deepEqual(fake.sent.map(job => [job.chat.key, job.text]), [['dm-u1', 'finished in part 2']])

  // Switch failure fallback (`PAUSE_NOTE` on the same part) also keeps delivering to the originating IM chat.
  await fake.handlers.onMessage({ chat: { key: 'dm-u1', kind: 'direct', title: 'U1' }, sender: { id: 'u1', name: 'U1' }, text: 'another long task' })
  const req2 = prompts.at(-1)?.requestId
  fake.sent.length = 0
  setFailCreate(true)
  tokens.set(part2, 1_000)
  emitEvent(part2, 'turn/start', { turn: 2 })
  await preStep(part2, [{ content: [{ type: 'text', text: 'another long task' }], source: { kind: 'user', rpcId: req2 } }], 1)
  emitEvent(part2, 'user/message', { source: { kind: 'user', rpcId: req2 }, content: [{ type: 'text', text: 'another long task' }] })
  emitEvent(part2, 'assistant/message', { turn: 2, message: { content: [{ type: 'tool-call', id: 'tc2', name: 'bash', arguments: '{}' }] } })
  tokens.set(part2, 195_000)
  const failStep2 = await preStep(part2, [], 2)
  assert.equal(failStep2.kind, 'reject')
  emitEvent(part2, 'turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'hook', reason: 'pre-step' } } })

  await waitHandoff(() => part2)
  const pauseMsg = agentOf(part2).inbox.nextTurn.shift()
  assert.ok(pauseMsg)
  emitEvent(part2, 'turn/start', { turn: 3 })
  emitEvent(part2, 'user/message', { source: pauseMsg.source, content: pauseMsg.content })
  emitEvent(part2, 'assistant/message', { turn: 3, message: { content: [{ type: 'text', text: 'finished after pause fallback' }] } })
  emitEvent(part2, 'turn/end', { turn: 3, reason: { kind: 'completed' } })
  await delay(30)

  assert.deepEqual(fake.sent.map(job => [job.chat.key, job.text]), [['dm-u1', 'finished after pause fallback']])
})

test('reply origin: overflow switch keeps IM origin, mixed turns stay isolated, and group folder switch keeps delivering room lines', async (t) => {
  const s = await startSwitchHarness(t, { cwd: id => (id === 'r1' ? '/tmp/stale-group-dir' : undefined) })
  const { rt, fake, prompts, agentOf, emitEvent, preStep, fireRequestError, waitHandoff, setIdleGate, setCreateGate, conn } = s

  // 1. Overflow request-error mid-turn switches part and preserves the IM origin.
  await fake.handlers.onMessage({ chat: { key: 'dm-u1', kind: 'direct', title: 'U1' }, sender: { id: 'u1', name: 'U1' }, text: 'overflow task' })
  const req1 = prompts.at(-1)?.requestId
  fake.sent.length = 0
  emitEvent('a', 'turn/start', { turn: 1 })
  await preStep('a', [{ content: [{ type: 'text', text: 'overflow task' }], source: { kind: 'user', rpcId: req1 } }], 1)
  emitEvent('a', 'user/message', { source: { kind: 'user', rpcId: req1 }, content: [{ type: 'text', text: 'overflow task' }] })
  await fireRequestError('a', 'CONTEXT_WINDOW_EXCEEDED')
  emitEvent('a', 'turn/end', { turn: 1, reason: { kind: 'error' } })

  const part2 = await waitHandoff(() => (rt.botOf('a').sessionId === 'a' ? undefined : rt.botOf('a').sessionId))
  assert.equal(part2, 's1')
  const handoff2 = agentOf(part2).inbox.nextTurn.shift()
  assert.ok(handoff2)
  emitEvent(part2, 'turn/start', { turn: 1 })
  emitEvent(part2, 'user/message', { source: handoff2.source, content: handoff2.content })
  emitEvent(part2, 'assistant/message', { turn: 1, message: { content: [{ type: 'text', text: 'recovered after overflow' }] } })
  emitEvent(part2, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await delay(30)
  assert.deepEqual(fake.sent.map(job => [job.chat.key, job.text]), [['dm-u1', 'recovered after overflow']])

  // 2. A turn already joined by Web UI input before switching does NOT carry the IM origin across parts.
  await fake.handlers.onMessage({ chat: { key: 'dm-u1', kind: 'direct', title: 'U1' }, sender: { id: 'u1', name: 'U1' }, text: 'mixed task' })
  const req2 = prompts.at(-1)?.requestId
  fake.sent.length = 0
  emitEvent(part2, 'turn/start', { turn: 2 })
  await preStep(part2, [{ content: [{ type: 'text', text: 'mixed task' }], source: { kind: 'user', rpcId: req2 } }], 1)
  emitEvent(part2, 'user/message', { source: { kind: 'user', rpcId: req2 }, content: [{ type: 'text', text: 'mixed task' }] })
  emitEvent(part2, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'web steer' }] })
  await fireRequestError(part2, 'CONTEXT_WINDOW_EXCEEDED')
  emitEvent(part2, 'turn/end', { turn: 2, reason: { kind: 'error' } })

  const part3 = await waitHandoff(() => (rt.botOf('a').sessionId === part2 ? undefined : rt.botOf('a').sessionId))
  assert.equal(part3, 's2')
  const handoff3 = agentOf(part3).inbox.nextTurn.shift()
  assert.ok(handoff3)
  emitEvent(part3, 'turn/start', { turn: 1 })
  emitEvent(part3, 'user/message', { source: handoff3.source, content: handoff3.content })
  emitEvent(part3, 'assistant/message', { turn: 1, message: { content: [{ type: 'text', text: 'must stay internal' }] } })
  emitEvent(part3, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await delay(30)
  assert.deepEqual(fake.sent, [])

  // 3. A turn that turns mixed after startSwitch held the origin does not leak it to the fresh part either.
  await fake.handlers.onMessage({ chat: { key: 'dm-u1', kind: 'direct', title: 'U1' }, sender: { id: 'u1', name: 'U1' }, text: 'late mixed task' })
  const req3 = prompts.at(-1)?.requestId
  fake.sent.length = 0
  let releaseIdle
  setIdleGate(new Promise((resolve) => { releaseIdle = resolve }))
  emitEvent(part3, 'turn/start', { turn: 2 })
  await preStep(part3, [{ content: [{ type: 'text', text: 'late mixed task' }], source: { kind: 'user', rpcId: req3 } }], 1)
  emitEvent(part3, 'user/message', { source: { kind: 'user', rpcId: req3 }, content: [{ type: 'text', text: 'late mixed task' }] })
  await fireRequestError(part3, 'CONTEXT_WINDOW_EXCEEDED')
  emitEvent(part3, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'late web steer' }] })
  emitEvent(part3, 'turn/end', { turn: 2, reason: { kind: 'error' } })
  releaseIdle()
  setIdleGate(undefined)

  const part4 = await waitHandoff(() => (rt.botOf('a').sessionId === part3 ? undefined : rt.botOf('a').sessionId))
  assert.equal(part4, 's3')
  const handoff4 = agentOf(part4).inbox.nextTurn.shift()
  assert.ok(handoff4)
  emitEvent(part4, 'turn/start', { turn: 1 })
  emitEvent(part4, 'user/message', { source: handoff4.source, content: handoff4.content })
  emitEvent(part4, 'assistant/message', { turn: 1, message: { content: [{ type: 'text', text: 'late mixed stays internal' }] } })
  emitEvent(part4, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await delay(30)
  assert.deepEqual(fake.sent, [])

  // 4. A group's own Session moving to its folder keeps delivering member room lines to the IM group chat.
  rt.state.im.connections[conn.id].chats.g1 = { kind: 'group', title: 'Group One', target: { roomId: 'r1' }, at: 1 }
  await rt.save()
  await fake.handlers.onMessage({ chat: { key: 'g1', kind: 'group', title: 'Group One' }, sender: { id: 'u1', name: 'U1' }, text: 'start group work', mentioned: true })
  const gReq = prompts.at(-1)?.requestId
  const room = rt.roomOf('r1')
  emitEvent('r1', 'turn/start', { turn: 1 })
  emitEvent('r1', 'user/message', { source: { kind: 'user', rpcId: gReq }, content: [{ type: 'text', text: 'start group work' }] })
  emitEvent('r1', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  fake.sent.length = 0

  await rt.followFolder({ roomId: 'r1' })
  const roomPart2 = await waitHandoff(() => room.sessionId)
  assert.equal(roomPart2, 's4')
  const roomHandoff = agentOf(roomPart2).inbox.nextTurn.shift()
  assert.ok(roomHandoff)
  emitEvent(roomPart2, 'turn/start', { turn: 1 })
  emitEvent(roomPart2, 'user/message', { source: roomHandoff.source, content: roomHandoff.content })
  emitEvent(roomPart2, 'turn/end', { turn: 1, reason: { kind: 'completed' } })

  emitEvent(roomPart2, 'turn/start', { turn: 2 })
  emitEvent(roomPart2, 'user/message', {
    source: { kind: 'bot', form: 'relay', role: 'post', exchangeId: 'e-room', senderName: 'Writer', senderSessionId: 'b', roomId: 'r1' },
    content: [{ type: 'text', text: 'member finished after switch' }],
  })
  rt.logRoom(room, { who: 'Writer', botId: 'b', text: 'member finished after switch' })
  emitEvent(roomPart2, 'turn/end', { turn: 2, reason: { kind: 'completed' } })
  await delay(30)
  assert.deepEqual(fake.sent.map(job => [job.chat.key, job.text]), [['g1', '**Writer**: member finished after switch']])

  // 5. Group folder switch invalidated by a Web UI message while switching does not re-attach the old IM origin.
  fake.sent.length = 0
  agentOf(roomPart2).session.header.cwd = '/tmp/stale-group-dir-2'
  let onCreateEntered
  const enteredCreate1 = new Promise((resolve) => { onCreateEntered = resolve })
  let releaseCreate1
  const waitCreate1 = new Promise((resolve) => { releaseCreate1 = resolve })
  setCreateGate(async () => { onCreateEntered(); await waitCreate1 })
  const folderSwitch1 = rt.followFolder({ roomId: 'r1' })
  await enteredCreate1
  emitEvent(roomPart2, 'turn/start', { turn: 3 })
  emitEvent(roomPart2, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'web takeover while switching' }] })
  emitEvent(roomPart2, 'turn/end', { turn: 3, reason: { kind: 'completed' } })
  releaseCreate1()
  setCreateGate(undefined)
  await folderSwitch1

  const roomPart3 = await waitHandoff(() => (room.sessionId === roomPart2 ? undefined : room.sessionId))
  assert.equal(roomPart3, 's5')
  const roomHandoff3 = agentOf(roomPart3).inbox.nextTurn.shift()
  assert.ok(roomHandoff3)
  emitEvent(roomPart3, 'turn/start', { turn: 1 })
  emitEvent(roomPart3, 'user/message', { source: roomHandoff3.source, content: roomHandoff3.content })
  emitEvent(roomPart3, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  emitEvent(roomPart3, 'turn/start', { turn: 2 })
  emitEvent(roomPart3, 'user/message', {
    source: { kind: 'bot', form: 'relay', role: 'post', exchangeId: 'e-room-web', senderName: 'Writer', senderSessionId: 'b', roomId: 'r1' },
    content: [{ type: 'text', text: 'must not leak after web takeover' }],
  })
  rt.logRoom(room, { who: 'Writer', botId: 'b', text: 'must not leak after web takeover' })
  emitEvent(roomPart3, 'turn/end', { turn: 2, reason: { kind: 'completed' } })
  await delay(30)
  assert.deepEqual(fake.sent, [])

  // 6. Group folder switch invalidated by another IM chat while switching does not leak to the old IM chat.
  rt.state.im.connections[conn.id].chats.g2 = { kind: 'group', title: 'Group Two', target: { roomId: 'r1' }, at: 1 }
  await rt.save()
  await fake.handlers.onMessage({ chat: { key: 'g1', kind: 'group', title: 'Group One' }, sender: { id: 'u1', name: 'U1' }, text: 'start second group work', mentioned: true })
  const gReq2 = prompts.at(-1)?.requestId
  emitEvent(roomPart3, 'turn/start', { turn: 3 })
  emitEvent(roomPart3, 'user/message', { source: { kind: 'user', rpcId: gReq2 }, content: [{ type: 'text', text: 'start second group work' }] })
  emitEvent(roomPart3, 'turn/end', { turn: 3, reason: { kind: 'completed' } })
  fake.sent.length = 0

  agentOf(roomPart3).session.header.cwd = '/tmp/stale-group-dir-3'
  let onCreateEntered2
  const enteredCreate2 = new Promise((resolve) => { onCreateEntered2 = resolve })
  let releaseCreate2
  const waitCreate2 = new Promise((resolve) => { releaseCreate2 = resolve })
  setCreateGate(async () => { onCreateEntered2(); await waitCreate2 })
  const folderSwitch2 = rt.followFolder({ roomId: 'r1' })
  await enteredCreate2
  await fake.handlers.onMessage({ chat: { key: 'g2', kind: 'group', title: 'Group Two' }, sender: { id: 'u1', name: 'U1' }, text: 'takeover from g2', mentioned: true })
  const g2Req = prompts.at(-1)?.requestId
  emitEvent(roomPart3, 'turn/start', { turn: 4 })
  emitEvent(roomPart3, 'user/message', { source: { kind: 'user', rpcId: g2Req }, content: [{ type: 'text', text: 'takeover from g2' }] })
  emitEvent(roomPart3, 'turn/end', { turn: 4, reason: { kind: 'completed' } })
  releaseCreate2()
  setCreateGate(undefined)
  await folderSwitch2

  const roomPart4 = await waitHandoff(() => (room.sessionId === roomPart3 ? undefined : room.sessionId))
  assert.equal(roomPart4, 's6')
  const roomHandoff4 = agentOf(roomPart4).inbox.nextTurn.shift()
  assert.ok(roomHandoff4)
  emitEvent(roomPart4, 'turn/start', { turn: 1 })
  emitEvent(roomPart4, 'user/message', { source: roomHandoff4.source, content: roomHandoff4.content })
  emitEvent(roomPart4, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  emitEvent(roomPart4, 'turn/start', { turn: 2 })
  emitEvent(roomPart4, 'user/message', {
    source: { kind: 'bot', form: 'relay', role: 'post', exchangeId: 'e-room-g2', senderName: 'Writer', senderSessionId: 'b', roomId: 'r1' },
    content: [{ type: 'text', text: 'must not leak to g1 after g2 takeover' }],
  })
  rt.logRoom(room, { who: 'Writer', botId: 'b', text: 'must not leak to g1 after g2 takeover' })
  emitEvent(roomPart4, 'turn/end', { turn: 2, reason: { kind: 'completed' } })
  await delay(30)
  assert.deepEqual(fake.sent.filter(job => job.chat.key === 'g1'), [])

  // 7. Group `!working` pendingReset window after moveOn (before handoff opens) invalidates the held token on Web UI takeover.
  await fake.handlers.onMessage({ chat: { key: 'g1', kind: 'group', title: 'Group One' }, sender: { id: 'u1', name: 'U1' }, text: 'start third group work', mentioned: true })
  const gReq3 = prompts.at(-1)?.requestId
  emitEvent(roomPart4, 'turn/start', { turn: 3 })
  emitEvent(roomPart4, 'user/message', { source: { kind: 'user', rpcId: gReq3 }, content: [{ type: 'text', text: 'start third group work' }] })
  emitEvent(roomPart4, 'turn/end', { turn: 3, reason: { kind: 'completed' } })
  fake.sent.length = 0

  agentOf(roomPart4).session.header.cwd = '/tmp/stale-group-dir-4'
  await rt.followFolder({ roomId: 'r1' })
  const roomPart5 = await waitHandoff(() => (room.sessionId !== roomPart4 && [...rt.switchJobs()].length === 0 ? room.sessionId : undefined))
  assert.equal(roomPart5, 's7')
  const roomHandoff5 = agentOf(roomPart5).inbox.nextTurn.shift()
  assert.ok(roomHandoff5)
  emitEvent(roomPart5, 'turn/start', { turn: 1 })
  emitEvent(roomPart5, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'web takeover before handoff' }] })
  emitEvent(roomPart5, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  emitEvent(roomPart5, 'turn/start', { turn: 2 })
  emitEvent(roomPart5, 'turn/end', { turn: 2, reason: { kind: 'aborted' } })
  emitEvent(roomPart5, 'turn/start', { turn: 3 })
  emitEvent(roomPart5, 'user/message', { source: roomHandoff5.source, content: roomHandoff5.content })
  rt.logRoom(room, { who: 'Writer', botId: 'b', text: 'must not leak after pendingReset web takeover' })
  emitEvent(roomPart5, 'turn/end', { turn: 3, reason: { kind: 'completed' } })
  await delay(30)
  assert.deepEqual(fake.sent, [])

  // 8. Group `!working` pendingReset window after moveOn (before handoff opens) invalidates the held token when another IM chat claims the part.
  await fake.handlers.onMessage({ chat: { key: 'g1', kind: 'group', title: 'Group One' }, sender: { id: 'u1', name: 'U1' }, text: 'start fourth group work', mentioned: true })
  const gReq4 = prompts.at(-1)?.requestId
  emitEvent(roomPart5, 'turn/start', { turn: 4 })
  emitEvent(roomPart5, 'user/message', { source: { kind: 'user', rpcId: gReq4 }, content: [{ type: 'text', text: 'start fourth group work' }] })
  emitEvent(roomPart5, 'turn/end', { turn: 4, reason: { kind: 'completed' } })
  fake.sent.length = 0

  agentOf(roomPart5).session.header.cwd = '/tmp/stale-group-dir-5'
  await rt.followFolder({ roomId: 'r1' })
  const roomPart6 = await waitHandoff(() => (room.sessionId !== roomPart5 && [...rt.switchJobs()].length === 0 ? room.sessionId : undefined))
  assert.equal(roomPart6, 's8')
  const roomHandoff6 = agentOf(roomPart6).inbox.nextTurn.shift()
  assert.ok(roomHandoff6)
  await fake.handlers.onMessage({ chat: { key: 'g2', kind: 'group', title: 'Group Two' }, sender: { id: 'u1', name: 'U1' }, text: 'claim s8 from g2', mentioned: true })
  const g2Req2 = prompts.at(-1)?.requestId
  emitEvent(roomPart6, 'turn/start', { turn: 1 })
  emitEvent(roomPart6, 'user/message', { source: { kind: 'user', rpcId: g2Req2 }, content: [{ type: 'text', text: 'claim s8 from g2' }] })
  emitEvent(roomPart6, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  emitEvent(roomPart6, 'turn/start', { turn: 2 })
  emitEvent(roomPart6, 'turn/end', { turn: 2, reason: { kind: 'aborted' } })
  emitEvent(roomPart6, 'turn/start', { turn: 3 })
  emitEvent(roomPart6, 'user/message', { source: roomHandoff6.source, content: roomHandoff6.content })
  rt.logRoom(room, { who: 'Writer', botId: 'b', text: 'must not leak to g1 after pendingReset g2 claim' })
  emitEvent(roomPart6, 'turn/end', { turn: 3, reason: { kind: 'completed' } })
  await delay(30)
  assert.deepEqual(fake.sent.filter(job => job.chat.key === 'g1'), [])
})

test('im-retry while reconnecting preserves retrying sends and reserved cards instead of dropping runner queues', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  one.paired.push({ id: 'u1', name: 'U1', at: 1 })
  await s.rt.save()
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.fake.sent.length = 0

  // First attempt fails transiently with a long backoff while the adapter reconnects; a follow-up waits behind it.
  s.fake.fails.push(Object.assign(new Error('502'), { status: 502, retryAfter: 30 }))
  const original = new AbortController()
  const racing = s.fireApprovals(
    { agent: { id: 'a' }, toolName: 'bash', reason: 'queued-card', signal: original.signal },
    () => new Promise(() => {}),
  )
  await delay(20)
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'after-card' }] } })
  s.fake.handlers.onStatus({ state: 'reconnecting' })
  await delay(20)

  assert.equal(s.fake.sent.filter(job => /queued-card/.test(job.text)).length, 1)
  assert.equal(s.fake.sent.filter(job => job.text === 'after-card').length, 0)
  s.fake.sent.length = 0
  await s.rt.imEndpoint('im-retry', { id: conn.id })
  await delay(40)
  const deliveredCard = s.fake.sent.findLast(job => /queued-card/.test(job.text))
  const deliveredFollowUp = s.fake.sent.findLast(job => job.text === 'after-card')
  assert.ok(deliveredCard, 'card queued in runner.queues must survive stop() during im-retry')
  assert.ok(deliveredFollowUp, 'queued message behind card must survive stop() during im-retry')
  assert.equal(s.rt.imStatusView()[conn.id].state, 'ready')

  const approvalId = deliveredCard.buttons[0].data.split(':')[1]
  await s.fake.handlers.onAction({ chat: { key: 'dm-u1', kind: 'direct', title: 'U1' }, sender: { id: 'u1', name: 'U1' }, data: `a:${approvalId}:allow`, messageId: deliveredCard.messageId ?? 1 })
  assert.equal((await racing)[0], 'allowed-once')
})

test('im-retry keeps retained failed sends and card reservations when reconnect fails before a later retry succeeds', async (t) => {
  let rejectConnect = false
  const fake = fakeAdapter()
  const realConnect = fake.connect.bind(fake)
  fake.connect = (fields, env, handlers) => {
    if (rejectConnect) throw new Error('handshake refused')
    return realConnect(fields, env, handlers)
  }
  const s = await start({ adapter: fake })
  t.after(s.stop)
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  one.paired.push({ id: 'u1', name: 'U1', at: 1 })
  await s.rt.save()
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.fake.sent.length = 0

  s.fake.fails.push(Object.assign(new Error('forbidden'), { status: 403, permanent: true }))
  const original = new AbortController()
  const racing = s.fireApprovals(
    { agent: { id: 'a' }, toolName: 'bash', reason: 'retry-survives', signal: original.signal },
    () => new Promise(() => {}),
  )
  await delay(30)
  assert.equal(s.rt.imStatusView()[conn.id].state, 'error')

  // Adapter drops to error and the first manual retry cannot connect yet.
  s.fake.handlers.onStatus({ state: 'error', error: 'socket closed' })
  rejectConnect = true
  await s.rt.imEndpoint('im-retry', { id: conn.id })
  assert.equal(s.rt.imStatusView()[conn.id].state, 'error')
  assert.match(s.rt.imStatusView()[conn.id].error, /handshake refused/)

  // Once the connection can open again, a second retry still finds and delivers the retained card.
  rejectConnect = false
  s.fake.sent.length = 0
  await s.rt.imEndpoint('im-retry', { id: conn.id })
  await delay(40)
  const card = s.fake.sent.findLast(job => /retry-survives/.test(job.text))
  assert.ok(card, 'failed approval card must not be deleted when an earlier im-retry fails to start a runner')
  const approvalId = card.buttons[0].data.split(':')[1]
  await s.fake.handlers.onAction({ chat: { key: 'dm-u1', kind: 'direct', title: 'U1' }, sender: { id: 'u1', name: 'U1' }, data: `a:${approvalId}:allow`, messageId: card.messageId ?? 1 })
  assert.equal((await racing)[0], 'allowed-once')
})

test('stopping a runner mid-send retains the interrupted send and does not resurrect retry timers on the dead runner', async (t) => {
  let releaseSend
  let stopRejected = false
  const fake = fakeAdapter()
  const realConnect = fake.connect.bind(fake)
  fake.connect = (fields, env, handlers) => {
    const handle = realConnect(fields, env, handlers)
    const origSend = handle.send
    let stopped = false
    let holdNext = false
    fake.holdNextSend = () => { holdNext = true }
    return {
      ...handle,
      send: async (chat, body) => {
        if (holdNext) {
          holdNext = false
          fake.sent.push({ chat, ...body })
          await new Promise((_, reject) => {
            releaseSend = () => reject(Object.assign(new Error('502 during stop'), { status: 502, retryAfter: 0.01 }))
          })
        }
        if (stopped) stopRejected = true
        return origSend(chat, body)
      },
      stop: () => { stopped = true; handle.stop() },
    }
  }
  const s = await start({ adapter: fake })
  t.after(s.stop)
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  one.paired.push({ id: 'u1', name: 'U1', at: 1 })
  await s.rt.save()
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.fake.sent.length = 0

  fake.holdNextSend()
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'in-flight' }] } })
  await delay(20)
  await s.rt.imEndpoint('im-update', { id: conn.id, enabled: false })
  releaseSend()
  await delay(40)
  assert.equal(stopRejected, false, 'stopped runner must not schedule another retry send')

  await s.rt.imEndpoint('im-update', { id: conn.id, enabled: true })
  assert.equal(s.rt.imStatusView()[conn.id].state, 'error')
  s.fake.sent.length = 0
  await s.rt.imEndpoint('im-retry', { id: conn.id })
  await delay(40)
  assert.equal(s.fake.sent.filter(job => job.text === 'in-flight').length, 1)
  assert.equal(s.rt.imStatusView()[conn.id].state, 'ready')
})

test('im-retry keeps an interrupted in-flight send ahead of queued followers when it rejects after reconnect', async (t) => {
  let releaseSend
  const fake = fakeAdapter()
  const realConnect = fake.connect.bind(fake)
  let holdNext = false
  fake.holdNextSend = () => { holdNext = true }
  fake.connect = (fields, env, handlers) => {
    const handle = realConnect(fields, env, handlers)
    const origSend = handle.send
    return {
      ...handle,
      send: async (chat, body) => {
        if (holdNext) {
          holdNext = false
          await new Promise((_, reject) => {
            releaseSend = () => reject(Object.assign(new Error('502 after reconnect'), { status: 502, retryAfter: 0.01 }))
          })
        }
        return origSend(chat, body)
      },
    }
  }
  const s = await start({ adapter: fake })
  t.after(s.stop)
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  one.paired.push({ id: 'u1', name: 'U1', at: 1 })
  await s.rt.save()
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.fake.sent.length = 0

  fake.holdNextSend()
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'first-A' }] } })
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'second-B' }] } })
  await delay(20)
  s.fake.handlers.onStatus({ state: 'reconnecting' })
  await s.rt.imEndpoint('im-retry', { id: conn.id })
  await delay(30)
  assert.deepEqual(s.fake.sent.map(job => job.text), [], 'queued follower must wait until interrupted in-flight send settles')

  releaseSend()
  await delay(40)
  assert.deepEqual(s.fake.sent.map(job => job.text), ['first-A', 'second-B'])
  assert.equal(s.rt.imStatusView()[conn.id].state, 'ready')
})

test('im-retry clears retrying status when an interrupted single send drops after reconnect', async (t) => {
  let releaseSend
  const fake = fakeAdapter()
  const realConnect = fake.connect.bind(fake)
  let holdNext = false
  fake.holdNextSend = () => { holdNext = true }
  fake.connect = (fields, env, handlers) => {
    const handle = realConnect(fields, env, handlers)
    const origSend = handle.send
    return {
      ...handle,
      send: async (chat, body) => {
        if (holdNext) {
          holdNext = false
          await new Promise((_, reject) => {
            releaseSend = () => reject(Object.assign(new Error('stopped mid-send'), { stopped: true }))
          })
        }
        return origSend(chat, body)
      },
    }
  }
  const s = await start({ adapter: fake })
  t.after(s.stop)
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  one.paired.push({ id: 'u1', name: 'U1', at: 1 })
  await s.rt.save()
  await dm(s, 'u1', 'hi')
  s.imTurn('a')
  s.fake.sent.length = 0

  fake.holdNextSend()
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'cancelled-on-stop' }] } })
  await delay(20)
  s.fake.handlers.onStatus({ state: 'reconnecting' })
  await s.rt.imEndpoint('im-retry', { id: conn.id })
  assert.equal(s.rt.imStatusView()[conn.id].state, 'retrying')

  releaseSend()
  await delay(30)
  assert.equal(s.rt.imStatusView()[conn.id].state, 'ready')
})

test('a group attachment uploads under the group current Session, not the id it started with', async (t) => {
  // A group's own Session moves on to a fresh part when its folder changes:
  // `room.id` stays the first Session's id and `room.sessionId` the current one.
  const seed = TEAM()
  seed.rooms.r1.sessionId = 'r1-part2'
  const uploads = []
  const s = await start({
    seed,
    services: {
      fileUploads: {
        uploadStream: async ({ sessionId, name }) => {
          uploads.push({ sessionId, name })
          return { receiptId: `receipt-${name}` }
        },
      },
    },
  })
  t.after(s.stop)
  const conn = await add(s)
  s.rt.state.im.connections[conn.id].paired.push({ id: 'u1', name: 'User u1', at: 1 })
  s.rt.state.im.connections[conn.id].chatBots = false
  await s.rt.save()
  s.rt.state.im.connections[conn.id].chats = { g1: { kind: 'group', title: 'Group One', manual: true, at: 1 } }
  await s.rt.imEndpoint('im-chat', { id: conn.id, chatKey: 'g1', target: { roomId: 'r1' } })
  await gm(s, 'u1', 'see the plan', { files: [{ name: 'plan.txt', data: Buffer.from('plan') }] })
  assert.deepEqual(uploads, [{ sessionId: 'r1-part2', name: 'plan.txt' }], 'the receipt goes to the Session that takes the message')
  assert.equal(s.prompts.length, 1)
  assert.equal(s.prompts[0].sessionId, 'r1-part2', 'the message itself goes to the current part')
  assert.deepEqual(s.prompts[0].content.at(-1), { type: 'file', receiptId: 'receipt-plan.txt' })
})

test('a picture a person sends is kept in the Bot\u2019s folder and the message names the file (feedback e326b849)', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  await pairAll(s, conn, 'u1')
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
  await dm(s, 'u1', 'redo this one', { images: [{ mediaType: 'image/png', data: png.toString('base64') }, { mediaType: 'image/jpeg', data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9]).toString('base64') }] })
  const prompt = s.prompts.at(-1)
  assert.deepEqual(prompt.content.map(block => block.type), ['text', 'image', 'image', 'text'])
  const paths = prompt.content[3].text.replace(/^[^:]*: /u, '').split(', ')
  assert.match(prompt.content[3].text, /^The pictures are also saved in your folder, where a file tool can open them: /u)
  assert.equal(paths.length, 2)
  assert.match(paths[0], /收到的图片[\\/]\d{8}-\d{6}-[0-9a-f]{8}\.png$/u)
  assert.match(paths[1], /\.jpg$/u)
  assert.deepEqual(await readFile(paths[0]), png)
  // Messages without a picture carry no note.
  await dm(s, 'u1', 'thanks')
  assert.deepEqual(s.prompts.at(-1).content.map(block => block.type), ['text'])
})

test('a message the adapter could not read gets one reply saying so, and a log line with only the platform, chat kind and type', async (t) => {
  const s = await start()
  t.after(s.stop)
  const warnings = []
  s.ctx.logger.warn = (...args) => warnings.push(format(...args))
  const conn = await add(s)
  // Someone not yet allowed to talk gets the pairing flow, not this reply.
  await dm(s, 'u2', '', { unsupported: 'sticker' })
  assert.equal(s.fake.sent.length, 1)
  assert.match(s.fake.sent[0].text, /connection request/)
  await pairAll(s, conn, 'u1')
  await dm(s, 'u1', '', { unsupported: 'sticker' })
  assert.equal(s.fake.sent.length, 2)
  assert.equal(s.fake.sent[1].text, 'I cannot read this kind of message yet; send text, an image or a file.')
  assert.equal(s.fake.sent[1].chat.key, 'dm-u1')
  assert.equal(s.prompts.length, 0)
  assert.deepEqual(warnings.filter(line => line.includes('not read')), ['ds-bot: im telegram direct message not read: sticker'])
  // A group message that does not mention the bot stays ignored, whatever it carried.
  await gm(s, 'u1', '', { mentioned: false, unsupported: 'sticker' })
  // An adapter that names nothing keeps the silent drop of an empty message.
  await dm(s, 'u1', '')
  assert.equal(s.fake.sent.length, 2)
  assert.equal(s.prompts.length, 0)
  // Whatever could be read is delivered, with no reply of this kind.
  await dm(s, 'u1', 'the words that were read', { unsupported: 'post' })
  assert.equal(s.fake.sent.length, 2)
  assert.deepEqual(s.prompts.at(-1).content, [{ type: 'text', text: 'the words that were read' }])
})

test('the reply to an unreadable message is written in each interface language', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  await pairAll(s, conn, 'u1')
  const replies = []
  for (const language of ['English', 'Chinese (简体中文)', 'Traditional Chinese (繁體中文)', 'Japanese (日本語)', 'Korean (한국어)', 'Spanish (Español)', 'French (Français)', 'German (Deutsch)']) {
    s.rt.uiLanguage = () => language
    await dm(s, 'u1', '', { unsupported: 'sticker' })
    replies.push(s.fake.sent.at(-1).text)
  }
  assert.equal(replies[1], '这种消息我还读不了，请发文字、图片或文件。')
  assert.equal(new Set(replies).size, 8, 'every language has its own sentence')
  assert.ok(replies.every(reply => reply !== 'unreadable'), 'no language falls back to the key')
})

test('a failed add keeps the network reason under "fetch failed"', async (t) => {
  // #1120: the outlet printed only error.message, so a DNS failure read as
  // "im-add: fetch failed" and the user could not tell it from a bad token.
  const adapter = fakeAdapter()
  adapter.check = async () => {
    throw Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('getaddrinfo ENOTFOUND api.telegram.org'), { code: 'ENOTFOUND' }),
    })
  }
  const s = await start({ adapter })
  t.after(s.stop)
  await assert.rejects(() => add(s), error => {
    assert.match(error.message, /fetch failed: getaddrinfo ENOTFOUND api\.telegram\.org/)
    return true
  })
})

test('a failed add does not echo the token back', async (t) => {
  const adapter = fakeAdapter()
  adapter.check = async () => {
    throw Object.assign(new TypeError('fetch failed'), {
      cause: new Error('connect ECONNREFUSED https://api.telegram.org/bottok-1234/getMe'),
    })
  }
  const s = await start({ adapter })
  t.after(s.stop)
  await assert.rejects(() => add(s), error => {
    assert.match(error.message, /ECONNREFUSED/)
    assert.ok(!error.message.includes('tok-1234'), 'the token is redacted')
    return true
  })
})

test('a failed update keeps the network reason and redacts a secret as it appears in a URL', async (t) => {
  const adapter = fakeAdapter()
  const s = await start({ adapter })
  t.after(s.stop)
  const conn = await add(s)
  adapter.check = async () => {
    throw Object.assign(new TypeError('fetch failed'), {
      cause: new Error('connect ECONNREFUSED https://api.telegram.org/botnew%2Btok%2F1/getMe'),
    })
  }
  await assert.rejects(() => s.rt.imEndpoint('im-update', { id: conn.id, fields: { token: 'new+tok/1' } }), error => {
    assert.match(error.message, /fetch failed: connect ECONNREFUSED/)
    assert.ok(!error.message.includes('new%2Btok%2F1'), 'the encoded token is redacted')
    return true
  })
})

// ------------------------------------------------------------------ chat Bots

const pairAll = async (s, conn, ...ids) => {
  for (const id of ids) s.rt.state.im.connections[conn.id].paired.push({ id, name: `User ${id}`, at: 1 })
  await s.rt.save()
}
const botNamed = (s, name) => Object.values(s.rt.state.bots).find(bot => bot.name === name)

test('a group mention gives the group a Bot of its own in the platform section, silent until the chat writes', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  await pairAll(s, conn, 'u1')
  await Promise.all([gm(s, 'u1', 'first'), gm(s, 'u1', 'second')])
  const bot = botNamed(s, 'Group One')
  assert.ok(bot, 'the group got a Bot named after it')
  assert.equal(Object.values(s.rt.state.bots).filter(each => each.name.startsWith('Group One')).length, 1)
  assert.equal(bot.role, 'Telegram group')
  assert.equal(s.rt.state.sections.find(sec => sec.id === bot.sectionId)?.name, 'Telegram')
  assert.equal(bot.kickoff, undefined)
  assert.match(bot.instructions, /^You answer one Telegram group chat;/)
  const chat = s.rt.state.im.connections[conn.id].chats.g1
  assert.deepEqual(chat.target, { botId: bot.id })
  assert.equal(chat.auto, true)
  assert.deepEqual(s.prompts.map(prompt => prompt.sessionId), [bot.id, bot.id])
  await gm(s, 'u1', 'third')
  assert.equal(s.prompts.at(-1).sessionId, bot.id)
})

test('the owner\'s private chat gets a Bot of its own on its first message, like anyone else\'s', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  await dm(s, 'u1', 'hello')
  await s.rt.imEndpoint('im-pair', { id: conn.id, senderId: 'u1', allow: true })
  const owners = botNamed(s, 'User u1')
  assert.ok(owners, 'the owner got a Bot named after them when approved')
  assert.equal(s.rt.state.sections.find(sec => sec.id === owners.sectionId)?.name, 'Telegram')
  assert.match(s.fake.sent.at(-1).text, /talk to User u1/)
  const chat = s.rt.state.im.connections[conn.id].chats['dm-u1']
  assert.deepEqual(chat.target, { botId: owners.id })
  assert.equal(chat.auto, true)
  await dm(s, 'u1', 'for the boss')
  assert.equal(s.prompts.at(-1).sessionId, owners.id)
  await dm(s, 'u2', 'hi')
  await s.rt.imEndpoint('im-pair', { id: conn.id, senderId: 'u2', allow: true })
  const mine = botNamed(s, 'User u2')
  assert.ok(mine, 'the second person got a Bot named after them')
  assert.match(s.fake.sent.at(-1).text, /talk to User u2/)
  await dm(s, 'u2', 'my own work')
  assert.equal(s.prompts.at(-1).sessionId, mine.id)
  assert.equal(mine.role, 'Telegram chat')
})

test('a paired owner\'s first private message makes the chat Bot before the message goes in', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  await pairAll(s, conn, 'u1')
  await dm(s, 'u1', 'first')
  const owners = botNamed(s, 'u1')
  assert.ok(owners, 'the private chat Bot is named after the person in it')
  assert.equal(owners.role, 'Telegram chat')
  assert.deepEqual(s.prompts.map(prompt => prompt.sessionId), [owners.id])
  assert.equal(s.rt.state.im.connections[conn.id].chats['dm-u1'].personId, 'u1')
})

test('an owner\'s private chat that used the connection Bot without a binding gets its own Bot on its next message', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  await pairAll(s, conn, 'u1')
  // Recorded before chat Bots covered the owner: no target, no person.
  s.rt.state.im.connections[conn.id].chats = { 'dm-u1': { kind: 'direct', title: 'u1', at: 1 } }
  await s.rt.save()
  await dm(s, 'u1', 'next')
  const chat = s.rt.state.im.connections[conn.id].chats['dm-u1']
  const owners = botNamed(s, 'u1')
  assert.ok(owners)
  assert.deepEqual(chat.target, { botId: owners.id })
  assert.equal(chat.auto, true)
  assert.equal(s.prompts.at(-1).sessionId, owners.id)
})

test('an owner\'s private chat bound by hand keeps its binding', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  await pairAll(s, conn, 'u1', 'u2')
  s.rt.state.im.connections[conn.id].chats = {
    'dm-u1': { kind: 'direct', title: 'u1', target: { botId: 'a' }, at: 1 },
    'dm-u2': { kind: 'direct', title: 'u2', target: { botId: 'b' }, at: 1 },
  }
  await s.rt.save()
  const before = Object.keys(s.rt.state.bots).length
  await dm(s, 'u1', 'to the chief')
  assert.equal(s.prompts.at(-1).sessionId, 'a')
  await dm(s, 'u2', 'to the writer')
  assert.equal(s.prompts.at(-1).sessionId, 'b')
  assert.equal(Object.keys(s.rt.state.bots).length, before, 'no Bot was made')
  assert.deepEqual(s.rt.state.im.connections[conn.id].chats['dm-u1'].target, { botId: 'a' })
  assert.equal(s.rt.state.im.connections[conn.id].chats['dm-u1'].auto, undefined)
})

test('a private chat set to follow the connection Bot keeps following on its next message', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  await pairAll(s, conn, 'u1')
  await dm(s, 'u1', 'first')
  assert.ok(botNamed(s, 'u1'), 'the chat had a Bot of its own')
  await s.rt.imEndpoint('im-chat', { id: conn.id, chatKey: 'dm-u1', target: null })
  const chat = () => s.rt.state.im.connections[conn.id].chats['dm-u1']
  assert.equal(chat().manual, true)
  assert.equal(chat().botName, undefined)
  const before = Object.keys(s.rt.state.bots).length
  await dm(s, 'u1', 'to the connection Bot')
  assert.equal(s.prompts.at(-1).sessionId, 'a')
  assert.equal(Object.keys(s.rt.state.bots).length, before, 'no Bot was made')
  assert.equal(chat().target, undefined)
  assert.equal(chat().manual, true)
})

test('a group set to not bound stays unbound, while a new group still gets a Bot of its own', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  await pairAll(s, conn, 'u1')
  await gm(s, 'u1', 'hi')
  assert.ok(botNamed(s, 'Group One'))
  await s.rt.imEndpoint('im-chat', { id: conn.id, chatKey: 'g1', target: null })
  const before = Object.keys(s.rt.state.bots).length
  const prompts = s.prompts.length
  await gm(s, 'u1', 'again')
  assert.equal(Object.keys(s.rt.state.bots).length, before, 'no Bot was made')
  assert.equal(s.prompts.length, prompts)
  assert.match(s.fake.sent.at(-1).text, /not bound/)
  assert.equal(s.rt.state.im.connections[conn.id].chats.g1.target, undefined)
  await gm(s, 'u1', 'hello', { chat: { key: 'g2', kind: 'group', title: 'Group Two' } })
  const second = botNamed(s, 'Group Two')
  assert.ok(second, 'a chat seen for the first time gets a Bot of its own')
  assert.deepEqual(s.rt.state.im.connections[conn.id].chats.g2.target, { botId: second.id })
  assert.equal(s.prompts.at(-1).sessionId, second.id)
})

test('binding a chat set to no target clears that choice', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  await pairAll(s, conn, 'u1')
  s.rt.state.im.connections[conn.id].chats = {
    'dm-u1': { kind: 'direct', title: 'u1', manual: true, at: 1 },
    g1: { kind: 'group', title: 'Group One', manual: true, at: 1 },
  }
  await s.rt.save()
  await s.rt.imEndpoint('im-chat', { id: conn.id, chatKey: 'dm-u1', target: { botId: 'b' } })
  await s.rt.imEndpoint('im-chat', { id: conn.id, chatKey: 'g1', target: { roomId: 'r1' } })
  const { chats } = s.rt.state.im.connections[conn.id]
  assert.deepEqual([chats['dm-u1'].target, chats['dm-u1'].manual], [{ botId: 'b' }, undefined])
  assert.deepEqual([chats.g1.target, chats.g1.manual], [{ roomId: 'r1' }, undefined])
  await dm(s, 'u1', 'to the writer')
  assert.equal(s.prompts.at(-1).sessionId, 'b')
})

test('new groups follow the connection Bot when new chats go to it, and later changes leave them there', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  await pairAll(s, conn, 'u1')
  await s.rt.imEndpoint('im-update', { id: conn.id, chatBots: false })
  const before = Object.keys(s.rt.state.bots).length
  await gm(s, 'u1', 'first')
  assert.equal(s.prompts.at(-1).sessionId, 'a')
  const chat = () => s.rt.state.im.connections[conn.id].chats.g1
  assert.deepEqual([chat().target, chat().manual, chat().follow], [undefined, true, true])
  // Another default Bot answers from then on.
  await s.rt.imEndpoint('im-update', { id: conn.id, botId: 'b' })
  await gm(s, 'u1', 'second')
  assert.equal(s.prompts.at(-1).sessionId, 'b')
  // A Bot for each new chat does not take over a group that follows.
  await s.rt.imEndpoint('im-update', { id: conn.id, chatBots: true })
  await gm(s, 'u1', 'third')
  assert.equal(s.prompts.at(-1).sessionId, 'b')
  assert.equal(Object.keys(s.rt.state.bots).length, before, 'no Bot was made')
})

test('a group follows the connection Bot by choice, and binding or not bound ends it', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  await pairAll(s, conn, 'u1')
  await gm(s, 'u1', 'hi')
  assert.ok(botNamed(s, 'Group One'))
  const chat = () => s.rt.state.im.connections[conn.id].chats.g1
  await s.rt.imEndpoint('im-chat', { id: conn.id, chatKey: 'g1', follow: true })
  await gm(s, 'u1', 'to the connection Bot')
  assert.equal(s.prompts.at(-1).sessionId, 'a')
  await s.rt.imEndpoint('im-chat', { id: conn.id, chatKey: 'g1', target: { botId: 'b' } })
  assert.deepEqual([chat().target, chat().manual, chat().follow], [{ botId: 'b' }, undefined, undefined])
  await s.rt.imEndpoint('im-chat', { id: conn.id, chatKey: 'g1', follow: true })
  await s.rt.imEndpoint('im-chat', { id: conn.id, chatKey: 'g1', target: null })
  assert.deepEqual([chat().target, chat().manual, chat().follow], [undefined, true, undefined])
  await gm(s, 'u1', 'anyone')
  assert.match(s.fake.sent.at(-1).text, /not bound/)
})

test('groups recorded before without a target stay unbound, and following private chats stay when each new chat gets a Bot', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  await pairAll(s, conn, 'u1')
  const one = s.rt.state.im.connections[conn.id]
  one.chatBots = false
  one.chats = { g1: { kind: 'group', title: 'Group One', at: 1 }, 'dm-u1': { kind: 'direct', title: 'u1', at: 1 } }
  await s.rt.save()
  await gm(s, 'u1', 'anyone')
  assert.match(s.fake.sent.at(-1).text, /not bound/)
  await s.rt.imEndpoint('im-update', { id: conn.id, chatBots: true })
  const before = Object.keys(s.rt.state.bots).length
  await dm(s, 'u1', 'still the same Bot')
  assert.equal(s.prompts.at(-1).sessionId, 'a')
  assert.equal(Object.keys(s.rt.state.bots).length, before, 'no Bot was made')
})

test('with chat Bots off, private chats stay with the connection Bot', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  await pairAll(s, conn, 'u1', 'u2')
  await s.rt.imEndpoint('im-update', { id: conn.id, chatBots: false })
  const before = Object.keys(s.rt.state.bots).length
  await dm(s, 'u1', 'owner')
  await dm(s, 'u2', 'someone else')
  assert.deepEqual(s.prompts.map(prompt => prompt.sessionId), ['a', 'a'])
  assert.equal(Object.keys(s.rt.state.bots).length, before)
  assert.equal(s.rt.state.im.connections[conn.id].chats['dm-u1'].target, undefined)
})

test('the connection Bot can still im_send to the owner\'s private chat once it has a Bot of its own', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  await pairAll(s, conn, 'u1', 'u2')
  const send = (args, sessionId) => s.rt.teamTools.find(def => def.name === 'im_send').execute(args, { agent: { id: sessionId } })
  await dm(s, 'u1', 'hello')
  await dm(s, 'u2', 'hello too')
  const owners = botNamed(s, 'u1')
  assert.ok(owners)
  s.fake.sent.length = 0
  assert.equal(await send({ text: 'daily report' }, 'a'), 'Sent to u1.', 'with no chat named, the owner\'s private chat, not u2\'s')
  await s.flush()
  assert.equal(s.fake.sent.at(-1).text, 'daily report')
  assert.equal(s.fake.sent.at(-1).chat.key, 'dm-u1')
  // Named, the connection's Bot reaches the other chats on its connection too.
  assert.equal(await send({ text: 'for u2', chat: 'u2' }, 'a'), 'Sent to u2.')
  await s.flush()
  assert.equal(s.fake.sent.at(-1).chat.key, 'dm-u2')
  assert.equal(await send({ text: 'from the chat Bot' }, owners.id), 'Sent to u1.')
  // An owner's chat recorded before chat Bots covered it is reachable before its next message too.
  s.rt.state.im.connections[conn.id].chats['dm-u1'] = { kind: 'direct', title: 'u1', at: 1 }
  assert.equal(await send({ text: 'still there' }, 'a'), 'Sent to u1.')
})

test('a chat Bot deleted later is made again; a renamed group keeps its new title', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  await pairAll(s, conn, 'u1')
  await gm(s, 'u1', 'hi')
  const first = botNamed(s, 'Group One')
  await s.rt.deleteBot(first.id)
  await gm(s, 'u1', 'again', { chat: { key: 'g1', kind: 'group', title: 'Group Renamed' } })
  const chat = s.rt.state.im.connections[conn.id].chats.g1
  assert.equal(chat.title, 'Group Renamed')
  const second = botNamed(s, 'Group Renamed')
  assert.ok(second && second.id !== first.id)
  assert.equal(s.prompts.at(-1).sessionId, second.id)
})

test('a chat name that is taken, empty or not a valid Bot name still makes a usable Bot name', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  await pairAll(s, conn, 'u1')
  await gm(s, 'u1', 'one', { chat: { key: 'g-chief', kind: 'group', title: 'Chief' } })
  await gm(s, 'u1', 'two', { chat: { key: 'g-at', kind: 'group', title: '@all `team`' } })
  await gm(s, 'u1', 'three', { chat: { key: 'g-none-1234', kind: 'group', title: '' } })
  assert.ok(botNamed(s, 'Chief 2'))
  assert.ok(botNamed(s, 'all team'))
  assert.ok(botNamed(s, 'Telegram 1234'))
})

test('/new starts a fresh part of the chat\'s Bot; a busy Bot or a group binding says why not', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  await pairAll(s, conn, 'u1')
  const parts = []
  s.rt.newPart = async (sessionId) => { parts.push(sessionId); if (parts.length > 1) throw new Error('busy'); return true }
  await dm(s, 'u1', '/new')
  assert.deepEqual(parts, [botNamed(s, 'u1').id])
  assert.match(s.fake.sent.at(-1).text, /new conversation/)
  await dm(s, 'u1', '/new')
  assert.match(s.fake.sent.at(-1).text, /Still working/)
  s.rt.state.im.connections[conn.id].chats.g1 = { kind: 'group', title: 'Group One', target: { roomId: 'r1' }, at: 1 }
  await gm(s, 'u1', '/new')
  assert.match(s.fake.sent.at(-1).text, /Bot group/)
  assert.equal(s.prompts.length, 0)
})

// Owner's 12-07 choice: a Bot may write to any chat registered on a connection, so it needs no chat of its own.
test('im_send says what is missing when no chat exists and a Bot without a chat of its own names the one it writes to', async (t) => {
  const s = await start()
  t.after(s.stop)
  const send = (args, sessionId) => s.rt.teamTools.find(def => def.name === 'im_send').execute(args, { agent: { id: sessionId } })
  await assert.rejects(send({ text: 'hi' }, 'b'), /no chat app connection yet.*Muse Settings → IM/)
  const conn = await add(s)
  await pairAll(s, conn, 'u1')
  await assert.rejects(send({ text: 'hi' }, 'b'), /No chat has written to a chat app connection yet, so there is nowhere to send this.*Tell the user in Muse/)
  await dm(s, 'u1', 'hello')
  // Unnamed, a Bot without a chat of its own does not pick one of the others.
  await assert.rejects(send({ text: 'hi' }, 'b'), /Name the chat to send to\. Chats: u1/)
  s.fake.sent.length = 0
  assert.equal(await send({ text: 'a note for u1', chat: 'u1' }, 'b'), 'Sent to u1.')
  await s.flush()
  assert.deepEqual(s.fake.sent.map(entry => [entry.chat.key, entry.text]), [['dm-u1', 'a note for u1']])
  // Reading stays with the chats a Bot answers.
  assert.deepEqual(await s.rt.imHistory('b', 'u1', 5), { error: 'none', chats: [] })
  assert.deepEqual(s.rt.imChatsOf('b'), [])
})

test('im_send names the chats when it must choose', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  await pairAll(s, conn, 'u1')
  const send = (args, sessionId) => s.rt.teamTools.find(def => def.name === 'im_send').execute(args, { agent: { id: sessionId } })
  await assert.rejects(send({ text: 'hi' }, 'b'), /nowhere to send/)
  await dm(s, 'u1', 'hello')
  s.fake.sent.length = 0
  assert.equal(await send({ text: 'daily report' }, 'a'), 'Sent to u1.')
  await s.flush()
  assert.equal(s.fake.sent.at(-1).text, 'daily report')
  assert.equal(s.fake.sent.at(-1).chat.key, 'dm-u1')
  s.rt.state.im.connections[conn.id].chats.g1 = { kind: 'group', title: 'Group One', target: { botId: 'a' }, at: 1 }
  await assert.rejects(send({ text: 'x' }, 'a'), /Name the chat to send to\. Chats: u1, Group One/)
  await assert.rejects(send({ text: 'x', chat: 'Nope' }, 'a'), /No chat by that name/)
  assert.equal(await send({ text: 'to the group', chat: 'Group One' }, 'a'), 'Sent to Group One.')
  await assert.rejects(send({ text: '' }, 'a'), /empty/)
  await assert.rejects(send({ text: 'x'.repeat(4001) }, 'a'), /4001 characters/)
})

test('im_send reports the text and each allowed workspace file in order', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dsb-send-'))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }))
  mkdirSync(join(root, 'scripts'))
  writeFileSync(join(root, 'scripts', 'draft.txt'), 'draft')
  writeFileSync(join(root, 'scripts', 'final.txt'), 'final')
  writeFileSync(join(root, 'scripts', 'large.txt'), 'x'.repeat(11))
  const s = await start({ adapter: fakeAdapter({ files: { limit: 10 } }) })
  t.after(s.stop)
  const conn = await add(s)
  await pairAll(s, conn, 'u1')
  await dm(s, 'u1', 'hello')
  s.rt.state.bots.a.workDir = root
  s.fake.sent.length = 0
  const exec = { agent: { id: 'a', session: { header: { cwd: join(root, 'scripts') } } } }
  const send = s.rt.teamTools.find(def => def.name === 'im_send')
  const receipt = await send.execute({ text: 'Finished', files: ['draft.txt', join(s.home, 'state.json'), 'final.txt'] }, exec)
  assert.match(receipt, /message sent\. draft.txt sent\. final.txt sent\./)
  assert.match(receipt, /outside your working folder/)
  assert.deepEqual(s.fake.sent.map(({ text, file }) => file === undefined ? text : [file.name, file.data.toString()]),
    ['Finished', ['draft.txt', 'draft'], ['final.txt', 'final']])
  assert.ok(s.fake.sent.every(({ chat }) => chat.key === 'dm-u1'))
  await assert.rejects(send.execute({ files: ['large.txt'] }, exec),
    { code: 'IM_FILE_DELIVERY_FAILED', message: /large\.txt skipped \(file exceeds/ })
  assert.equal(s.fake.sent.length, 3)
})

async function refusesQueuedReplacement(t, replacement) {
  const root = mkdtempSync(join(tmpdir(), 'dsb-send-'))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }))
  const path = join(root, 'draft.txt')
  writeFileSync(path, 'draft')
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  t.after(release.resolve)
  const adapter = fakeAdapter({ files: {
    limit: 10,
    sendText(body) {
      if (body !== 'Finished') return
      started.resolve()
      return release.promise
    },
  } })
  const s = await start({ adapter })
  t.after(s.stop)
  const conn = await add(s)
  await pairAll(s, conn, 'u1')
  await dm(s, 'u1', 'hello')
  s.rt.state.bots.a.workDir = root
  s.fake.sent.length = 0
  const send = s.rt.teamTools.find(def => def.name === 'im_send')
  const result = send.execute({ text: 'Finished', files: [path] }, { agent: { id: 'a' } })
  await Promise.race([started.promise, result])
  rmSync(path)
  if (replacement === 'outside symlink') symlinkSync(join(s.home, 'state.json'), path)
  else writeFileSync(path, 'other')
  release.resolve()
  const reason = replacement === 'outside symlink' ? 'outside your working folder' : 'file changed after it was queued'
  assert.equal(await result, `u1: message sent. draft.txt skipped (${reason}).`)
  assert.deepEqual(s.fake.sent.map(({ text }) => text), ['Finished'])
}

test('im_send refuses to upload a queued file replaced by an outside symlink', {
  skip: process.platform === 'win32' && 'File symlinks require elevated privileges on Windows',
}, async (t) => {
  await refusesQueuedReplacement(t, 'outside symlink')
})

test('im_send refuses to upload a queued file replaced by a regular file at the same path', async (t) => {
  await refusesQueuedReplacement(t, 'regular file')
})

// --------------------------------------------------------------- chat list

// Waits for work the plugin starts on its own, with no promise to await.
const until = async (check, tries = 200) => {
  for (let at = 0; at < tries; at += 1) {
    if (check()) return true
    await delay(10)
  }
  return false
}
const CHAT_SYNC_MS = 10 * 60_000
// Fakes the intervals a connection starts from here on, so a test can let the chat
// list's next reading come due; the runtime's own timers, started before, stay real.
const fakeIntervals = (t, s) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  t.after(async () => {
    t.mock.timers.reset()
    await s.stop()
  })
}
const GROUPS = [
  { key: 'oc_a', kind: 'group', title: 'Writers' },
  { key: 'oc_b', kind: 'group', title: 'Editors' },
  { key: 'oc_c', kind: 'group', title: 'Producers' },
]

test('the groups a platform lists are registered once the connection is ready, each with its own Bot, one after another', async (t) => {
  let listed = 0
  const s = await start({ adapter: fakeAdapter({ chats: () => { listed += 1; return GROUPS } }) })
  fakeIntervals(t, s)
  // A creation that starts while another runs would show here.
  let running = 0
  let most = 0
  const create = s.ctx.sessionController.create
  s.ctx.sessionController.create = async (...args) => {
    running += 1
    most = Math.max(most, running)
    await delay(5)
    running -= 1
    return create(...args)
  }
  const conn = await add(s)
  assert.ok(await until(() => GROUPS.every(group => s.rt.state.im.connections[conn.id].chats?.[group.key]?.target !== undefined)), 'every group got a Bot')
  const chats = s.rt.state.im.connections[conn.id].chats
  assert.deepEqual(Object.keys(chats), ['oc_a', 'oc_b', 'oc_c'])
  // Nobody is paired and nobody wrote: the list alone registered them.
  assert.equal(s.prompts.length, 0)
  assert.equal(s.fake.sent.length, 0)
  assert.equal(most, 1)
  assert.deepEqual(Object.values(s.rt.state.bots).slice(2).map(bot => bot.name), ['Writers', 'Editors', 'Producers'])
  for (const group of GROUPS) {
    const bot = botNamed(s, group.title)
    assert.deepEqual(chats[group.key].target, { botId: bot.id })
    assert.equal(chats[group.key].kind, 'group')
    assert.equal(chats[group.key].title, group.title)
    assert.equal(chats[group.key].auto, true)
    assert.equal(chats[group.key].botName, group.title)
    assert.equal(bot.role, 'Telegram group')
    assert.equal(s.rt.state.sections.find(sec => sec.id === bot.sectionId)?.name, 'Telegram')
  }
  // The list is read again while the connection stays ready, and makes nothing twice.
  const bots = Object.keys(s.rt.state.bots).length
  assert.equal(listed, 1)
  t.mock.timers.tick(CHAT_SYNC_MS)
  assert.ok(await until(() => listed === 2))
  await s.flush()
  assert.equal(Object.keys(s.rt.state.bots).length, bots)
  // A message from a registered group goes to the Bot it already has.
  await pairAll(s, conn, 'u1')
  await gm(s, 'u1', 'hello', { chat: { key: 'oc_b', kind: 'group', title: 'Editors' } })
  assert.equal(s.prompts.at(-1).sessionId, botNamed(s, 'Editors').id)
  assert.equal(Object.keys(s.rt.state.bots).length, bots)
})

test('a listed group that is already known follows its new name and gets no second Bot, also after its Bot was deleted', async (t) => {
  let groups = [GROUPS[0]]
  const s = await start({ adapter: fakeAdapter({ chats: () => groups }) })
  t.after(s.stop)
  const conn = await add(s)
  assert.ok(await until(() => botNamed(s, 'Writers') !== undefined))
  const bot = botNamed(s, 'Writers')
  groups = [{ ...GROUPS[0], title: 'Screenwriters' }]
  s.fake.handlers.onStatus({ state: 'ready' })
  assert.ok(await until(() => s.rt.botOf(bot.id).name === 'Screenwriters'))
  assert.equal(s.rt.state.im.connections[conn.id].chats.oc_a.title, 'Screenwriters')
  // A Bot the user deleted is not made again by the list; the chat's next message makes one.
  await s.rt.deleteBot(bot.id)
  const bots = Object.keys(s.rt.state.bots).length
  s.fake.handlers.onStatus({ state: 'ready' })
  await s.flush()
  await s.flush()
  assert.equal(Object.keys(s.rt.state.bots).length, bots)
})

test('with a Bot for each chat off, listed groups are recorded and get no Bot', async (t) => {
  let groups = []
  const s = await start({ adapter: fakeAdapter({ chats: () => groups }) })
  t.after(s.stop)
  const conn = await add(s)
  await s.rt.imEndpoint('im-update', { id: conn.id, chatBots: false })
  groups = GROUPS
  s.fake.handlers.onStatus({ state: 'ready' })
  assert.ok(await until(() => Object.keys(s.rt.state.im.connections[conn.id].chats ?? {}).length === 3))
  await s.flush()
  const chats = s.rt.state.im.connections[conn.id].chats
  assert.deepEqual(Object.values(chats).map(chat => [chat.kind, chat.title, chat.target]), GROUPS.map(group => ['group', group.title, undefined]))
  assert.deepEqual(Object.keys(s.rt.state.bots), ['a', 'b'])
})

test('a chat list that cannot be read is logged once per connect and leaves the connection ready', async (t) => {
  let listed = 0
  const s = await start({ adapter: fakeAdapter({ chats: () => { listed += 1; throw new Error('Access denied') } }) })
  fakeIntervals(t, s)
  const warnings = []
  s.ctx.logger.warn = (...args) => warnings.push(format(...args))
  const conn = await add(s)
  assert.ok(await until(() => listed === 1))
  t.mock.timers.tick(CHAT_SYNC_MS)
  assert.ok(await until(() => listed === 2))
  await s.flush()
  assert.deepEqual(warnings.filter(line => line.includes('chat list')), ['ds-bot: im telegram chat list could not be read: Access denied'])
  assert.equal(s.rt.imStatusView()[conn.id].state, 'ready')
  assert.deepEqual(s.rt.state.im.connections[conn.id].chats ?? {}, {})
  // The connection still takes messages, and a chat that writes is registered as before.
  await pairAll(s, conn, 'u1')
  await gm(s, 'u1', 'hello')
  assert.equal(s.prompts.length, 1)
  // A new connect may say it once more.
  s.fake.handlers.onStatus({ state: 'ready' })
  assert.ok(await until(() => listed === 3))
  await s.flush()
  assert.equal(warnings.filter(line => line.includes('chat list')).length, 2)
})

test('a chat the platform reports the bot joined is registered with its Bot, once', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  await s.fake.handlers.onChat({ key: 'oc_new', kind: 'group', title: 'Launch' })
  const bot = botNamed(s, 'Launch')
  assert.ok(bot, 'the group got a Bot named after it')
  assert.deepEqual(s.rt.state.im.connections[conn.id].chats.oc_new.target, { botId: bot.id })
  const bots = Object.keys(s.rt.state.bots).length
  await s.fake.handlers.onChat({ key: 'oc_new', kind: 'group', title: 'Launch' })
  assert.equal(Object.keys(s.rt.state.bots).length, bots)
})

test('im_send from the Bot a connection belongs to reaches every chat on it, and other Bots reach them by name', async (t) => {
  const s = await start()
  t.after(s.stop)
  await add(s)
  const send = (args, sessionId) => s.rt.teamTools.find(def => def.name === 'im_send').execute(args, { agent: { id: sessionId } })
  await s.fake.handlers.onChat({ key: 'oc_w', kind: 'group', title: 'Writers' })
  const group = botNamed(s, 'Writers')
  // By title and by key, although the group's messages go to the group's own Bot.
  assert.equal(await send({ text: 'call at three', chat: 'Writers' }, 'a'), 'Sent to Writers.')
  assert.equal(await send({ text: 'and by key', chat: 'oc_w' }, 'a'), 'Sent to Writers.')
  await s.flush()
  assert.deepEqual(s.fake.sent.map(entry => [entry.chat.key, entry.text]), [['oc_w', 'call at three'], ['oc_w', 'and by key']])
  // What was sent is not passed to the group's Bot.
  assert.equal(s.prompts.length, 0)
  assert.equal(await send({ text: 'from the group Bot' }, group.id), 'Sent to Writers.')
  // Another Bot reaches the group by name, not by guessing.
  assert.equal(await send({ text: 'from another Bot', chat: 'Writers' }, 'b'), 'Sent to Writers.')
  await assert.rejects(send({ text: 'x' }, 'b'), /Name the chat to send to\. Chats: Writers/)
  // Two chats with one title are listed with their keys, and either form picks one.
  await s.fake.handlers.onChat({ key: 'oc_w2', kind: 'group', title: 'Writers' })
  await assert.rejects(send({ text: 'x', chat: 'Writers' }, 'a'), /Name the chat to send to\. Chats: Writers \(oc_w\), Writers \(oc_w2\)/)
  assert.equal(await send({ text: 'to the second', chat: 'Writers (oc_w2)' }, 'a'), 'Sent to Writers (oc_w2).')
  await s.flush()
  assert.equal(s.fake.sent.at(-1).chat.key, 'oc_w2')
})

// ------------------------------------------------------------------ access

test('access: everyone may talk without approval where it is open; a group still needs a mention', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  await pairAll(s, conn, 'owner')
  await s.rt.imEndpoint('im-update', { id: conn.id, access: { group: { who: 'everyone' } } })
  await gm(s, 'stranger', 'not to the bot', { mentioned: false })
  assert.equal(s.prompts.length, 0)
  await gm(s, 'stranger', 'hello group')
  assert.equal(s.prompts.length, 1)
  assert.equal(s.rt.state.im.connections[conn.id].requests?.length ?? 0, 0)
  await dm(s, 'stranger', 'and in private')
  assert.equal(s.prompts.length, 1, 'private chats still ask for approval')
  assert.equal(s.rt.state.im.connections[conn.id].requests.length, 1)
  await assert.rejects(s.rt.imEndpoint('im-update', { id: conn.id, access: { direct: { who: 'anyone' } } }), /who may talk/)
  const view = s.rt.imView().connections.find(each => each.id === conn.id)
  assert.deepEqual(view.access, { direct: { who: 'paired', commands: 'all' }, group: { who: 'everyone', commands: 'all' } })
  assert.equal(view.chatBots, true)
})

test('commands: only the owner when so set; a person\'s own setting overrides the chat kind\'s', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  await pairAll(s, conn, 'owner', 'u2', 'u3')
  const stops = []
  s.rt.stopChat = async (botId) => { stops.push(botId); return true }
  await s.rt.imEndpoint('im-update', { id: conn.id, chatBots: false, access: { direct: { commands: 'owner' } } })
  s.rt.state.im.connections[conn.id].botId = 'a'
  await dm(s, 'u2', '/stop')
  assert.match(s.fake.sent.at(-1).text, /allowed to use commands/)
  assert.deepEqual(stops, [])
  await dm(s, 'owner', '/stop')
  assert.deepEqual(stops, ['a'])
  await s.rt.imEndpoint('im-person', { id: conn.id, senderId: 'u3', commands: true })
  await dm(s, 'u3', '/stop')
  assert.deepEqual(stops, ['a', 'a'])
  await s.rt.imEndpoint('im-person', { id: conn.id, senderId: 'u3', commands: null })
  await dm(s, 'u3', '/stop')
  assert.deepEqual(stops, ['a', 'a'])
  await assert.rejects(s.rt.imEndpoint('im-person', { id: conn.id, senderId: 'nobody', commands: true }), /No such account/)
  await s.rt.imEndpoint('im-update', { id: conn.id, chatBots: true })
  assert.equal(s.rt.state.im.connections[conn.id].chatBots, true)
})

test('a chat Bot named after an id takes the chat\'s real name once it can be read, until renamed by hand', async (t) => {
  const s = await start()
  t.after(s.stop)
  const conn = await add(s)
  await pairAll(s, conn, 'u1')
  await gm(s, 'u1', 'hi', { chat: { key: 'oc_abc', kind: 'group', title: 'oc_abc' } })
  const bot = botNamed(s, 'oc_abc')
  assert.ok(bot)
  await gm(s, 'u1', 'hi again', { chat: { key: 'oc_abc', kind: 'group', title: '短剧剧组' } })
  assert.equal(s.rt.botOf(bot.id).name, '短剧剧组')
  await gm(s, 'u1', 'group info unavailable', { chat: { key: 'oc_abc', kind: 'group', title: 'oc_abc' } })
  assert.equal(s.rt.state.im.connections[conn.id].chats.oc_abc.title, '短剧剧组')
  assert.equal(s.rt.botOf(bot.id).name, '短剧剧组')
  await s.rt.updateBot(bot.id, { name: 'Ops desk' })
  await gm(s, 'u1', 'renamed', { chat: { key: 'oc_abc', kind: 'group', title: '剧组二' } })
  assert.equal(s.rt.botOf(bot.id).name, 'Ops desk')
  assert.equal(s.rt.state.im.connections[conn.id].chats.oc_abc.title, '剧组二')
})

// A dsh-im service with one DingTalk account any connection may take.
const dshImService = () => {
  const fingerprint = createHash('sha256').update(JSON.stringify({ provider: 'dingtalk', botId: 'dt_one' })).digest('hex')
  const service = {
    fingerprint,
    inboundVersion: 1,
    replies: [],
    pushes: [],
    disposals: 0,
    connected: true,
    listBots: async () => [{ botId: 'dt_one', channel: 'dingtalk' }, { botId: 'tg_one', channel: 'telegram' }],
    async describeBot(botId) {
      if (botId !== 'dt_one') throw Object.assign(new Error('capability-unavailable'), { code: 'capability-unavailable' })
      return { version: 1, botId, channel: 'dingtalk', account: { fingerprint, name: 'Studio bot' }, connected: service.connected, formats: ['plain', 'markdown'],
        capabilities: ['exclusive-text-consumer', 'reply-text-checked', 'proactive-text-checked', 'history-text-checked', 'channel-neutral-consumer'] }
    },
    async historyChecked(botId, route, query, options) {
      service.reads = [...(service.reads ?? []), { botId, route, query, fingerprint: options.expectedFingerprint }]
      return { version: 1, coverage: 'seen-since-connect', events: [
        { direction: 'outbound', text: 'Report', at: '2026-11-24T01:00:01.000Z' },
        { direction: 'inbound', actor: { id: 'staff-1', name: '小梅' }, text: 'look at this', attachments: [{ kind: 'image', name: 'image' }], at: '2026-11-24T01:00:00.000Z' },
      ] }
    },
    async consumeInbound(botId, options) {
      service.onEvent = options.onEvent
      service.signal = options.signal
      return () => { service.disposals += 1 }
    },
    async replyChecked(botId, route, text, options) {
      service.replies.push({ route, text, format: options.format })
      return { sent: true }
    },
    async pushChecked(botId, target, text) {
      service.pushes.push({ target, text })
      return { sent: true }
    },
  }
  return service
}

const dingtalkEvent = (service, messageId, overrides = {}) => ({
  version: 1, channel: 'dingtalk', botId: 'dt_one', fingerprint: service.fingerprint, eventId: `dingtalk:${messageId}`, messageId,
  actor: { kind: 'user', id: 'staff-1', name: '小梅' }, conversation: { kind: 'dm', id: 'staff-1', title: '小梅' },
  mentions: [], mentionedAccount: true, at: new Date(0).toISOString(), text: 'hello', attachments: [],
  reply: { kind: 'dm', senderId: 'staff-1', messageId, conversationId: 'staff-1' },
  target: { kind: 'user', route: { userId: 'staff-1' } },
  ...overrides,
})

test('dsh-im: Settings → IM lists an account of any channel, a Bot picks it up, and replies go back to the chat that asked', async (t) => {
  const service = dshImService()
  const s = await start({ services: { dshIm: service } })
  t.after(s.stop)
  await s.rt.load()
  await s.flush()
  assert.deepEqual(s.rt.imAvailableView(), [{ botId: 'dt_one', channel: 'dingtalk', name: 'Studio bot', connected: true }])
  const view = await s.rt.imEndpoint('im-link', { dshImBotId: 'dt_one', botId: 'a' })
  await s.flush()
  assert.equal(view.platform, 'dingtalk')
  assert.equal(view.dshImBotId, 'dt_one')
  assert.equal(typeof service.onEvent, 'function')
  assert.deepEqual(s.rt.imAvailableView(), [], 'a linked account leaves the list')
  assert.equal(s.rt.imStatusView()[view.id].state, 'ready')
  await assert.rejects(s.rt.imEndpoint('im-link', { dshImBotId: 'dt_one', botId: 'a' }), /already connected/)
  const conn = s.rt.state.im.connections[view.id]
  assert.equal(conn.dshIm.fingerprint, service.fingerprint)
  const inbound = { signal: new AbortController().signal }

  // A stranger asks first; the answer goes to their own message.
  await service.onEvent(dingtalkEvent(service, 'msg-1'), inbound)
  assert.equal(conn.requests.length, 1)
  await s.flush()
  assert.match(service.replies.at(-1).text, /connection request/)
  assert.deepEqual(service.replies.at(-1).route, dingtalkEvent(service, 'msg-1').reply)
  await s.rt.imEndpoint('im-pair', { id: view.id, senderId: 'staff-1', allow: true })
  await s.flush()
  // The welcome is written first, through the chat's saved route.
  assert.deepEqual(service.pushes.at(-1).target, { kind: 'user', route: { userId: 'staff-1' } })
  const chat = s.rt.state.im.connections[view.id].chats['staff-1']
  const chatBot = chat.target.botId
  assert.equal(s.rt.botOf(chatBot).name, '小梅')

  await service.onEvent(dingtalkEvent(service, 'msg-2', { text: 'look at this', attachments: [{ kind: 'image', name: 'image' }] }), {
    ...inbound,
    loadAttachment: async () => ({ kind: 'image', data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) }),
  })
  const prompt = s.prompts.at(-1)
  assert.equal(prompt.sessionId, s.rt.chatOf(chatBot))
  // The picture is also kept in the Bot's folder, and the message says where (feedback e326b849).
  assert.deepEqual(prompt.content.map(block => block.type), ['text', 'image', 'text'])
  assert.equal(prompt.content[1].mediaType, 'image/png')
  assert.match(prompt.content[2].text, /^The picture is also saved in your folder, where a file tool can open it: .*收到的图片.*\.png$/u)
  s.emitEvent(prompt.sessionId, 'turn/start', { turn: s.prompts.length })
  for (const source of CONTEXT_BEFORE_IM) s.emitEvent(prompt.sessionId, 'user/message', context(source))
  s.emitEvent(prompt.sessionId, 'user/message', { source: { kind: 'user', rpcId: prompt.requestId }, content: [{ type: 'text', text: 'look at this' }] })
  for (const source of CONTEXT_AFTER_IM) emitOwnedContext(s, prompt.sessionId, source)
  s.emitEvent(prompt.sessionId, 'assistant/message', { message: { content: [{ type: 'text', text: '**Seen** it' }] } })
  await s.flush()
  assert.deepEqual(service.replies.at(-1), { route: dingtalkEvent(service, 'msg-2').reply, text: '**Seen** it', format: 'markdown' })
  // A turn the Web UI starts stays in Muse.
  s.emitEvent(prompt.sessionId, 'turn/end', {})
  s.emitEvent(prompt.sessionId, 'turn/start', {})
  s.emitEvent(prompt.sessionId, 'user/message', { source: { kind: 'user' } })
  s.emitEvent(prompt.sessionId, 'assistant/message', { message: { content: [{ type: 'text', text: 'Only in Muse' }] } })
  await s.flush()
  assert.notEqual(service.replies.at(-1).text, 'Only in Muse')
  // The chat's Bot can report unprompted through the saved route.
  assert.deepEqual(await s.rt.imSend(chatBot, undefined, 'Report'), { sent: '小梅' })
  await s.flush()
  assert.deepEqual(service.pushes.at(-1), { target: { kind: 'user', route: { userId: 'staff-1' } }, text: 'Report' })
  // The chat's Bot reads the chat back through dsh-im.
  const readChat = s.rt.teamTools.find(def => def.name === 'im_history')
  const read = await readChat.execute({ limit: 5 }, { agent: { id: s.rt.chatOf(chatBot) } })
  assert.deepEqual(service.reads, [{ botId: 'dt_one', route: { conversationId: 'staff-1' }, query: { scope: 'group', limit: 5 }, fingerprint: service.fingerprint }])
  assert.equal(String(read?.content?.[0]?.text ?? read), '小梅 (since its connection started):\n[2026-11-24T01:00:01.000Z] sent here: Report\n[2026-11-24T01:00:00.000Z] 小梅: look at this (image)')
  await assert.rejects(readChat.execute({ limit: 99 }, { agent: { id: s.rt.chatOf(chatBot) } }), /1 to 50/)

  service.connected = false
  await s.rt.imEndpoint('im-update', { id: view.id, enabled: false })
  assert.equal(service.signal.aborted, true)
  assert.equal(service.disposals, 1)
  await assert.rejects(s.rt.imEndpoint('im-update', { id: view.id, fields: { clientId: 'x' } }), /set up in the IM plugin/)
})

test('dsh-im: the channel-neutral dshIm config links an existing connection, and a changed account is refused', async (t) => {
  const service = dshImService()
  const seed = TEAM()
  seed.im = { connections: {
    im_0000000a: { id: 'im_0000000a', platform: 'dingtalk', enabled: true, botId: 'a', settings: {}, secrets: {}, paired: [], requests: [], chats: {} },
    im_0000000b: { id: 'im_0000000b', platform: 'dingtalk', enabled: true, botId: 'a', settings: {}, secrets: {}, paired: [], requests: [], chats: {},
      dshIm: { botId: 'dt_two', fingerprint: 'e'.repeat(64) } },
  } }
  const two = { ...service, describeBot: async botId => ({ ...(await service.describeBot('dt_one')), botId }) }
  const s = await start({ seed, services: { dshIm: two }, config: { dshIm: { im_0000000a: 'dt_one' } } })
  t.after(s.stop)
  await s.rt.load()
  await s.flush()
  assert.equal(s.rt.imStatusView().im_0000000a.state, 'ready')
  assert.equal(s.rt.imView().connections.find(conn => conn.id === 'im_0000000a').dshImBotId, 'dt_one')
  assert.equal(s.rt.imStatusView().im_0000000b.state, 'error')
  assert.match(s.rt.imStatusView().im_0000000b.error, /changed/)
})

test('dsh-im Feishu with the rich consumer: groups register on connect, posts, files and voice are read, what cannot be read is answered, Markdown replies are cards on the source message', async (t) => {
  const connId = 'im_87654321'
  const legacyBot = 'bot_rich'
  const identity = { provider: 'feishu', domain: 'feishu', appId: 'cli_rich', botOpenId: 'ou_bot' }
  const fingerprint = createHash('sha256').update(JSON.stringify(identity)).digest('hex')
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2])
  const seed = TEAM()
  seed.im = { connections: { [connId]: {
    id: connId, platform: 'feishu', enabled: true, botId: 'a', account: { id: 'ou_bot' },
    settings: { domain: 'feishu', appId: identity.appId }, secrets: {},
    paired: [{ id: 'ou_actor', name: 'Mei' }], requests: [], chats: {},
  } } }
  let onEvent
  const replies = []
  const service = {
    inboundVersion: 1,
    describeBot: async () => ({ channel: 'feishu', account: { fingerprint },
      capabilities: ['exclusive-text-consumer', 'reply-text-checked', 'muse-rich-consumer'] }),
    async consumeInbound(botId, options) {
      assert.equal(options.rich, true)
      onEvent = options.onEvent
      return () => {}
    },
    async replyChecked(botId, route, text) {
      replies.push({ route, text })
      return { sent: true, messageId: `om_text_${replies.length}` }
    },
  }
  const rest = []
  const outgoingFiles = []
  let refuseCards = false
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const { pathname, search } = new URL(url)
    if (pathname === '/open-apis/im/v1/files') {
      assert.equal(init.headers.authorization, 'Bearer fixture')
      const file = init.body.get('file')
      outgoingFiles.push([file.name, await file.text()])
      return Response.json({ code: 0, data: { file_key: 'file_sent' } })
    }
    rest.push({ method: init.method ?? 'GET', path: `${pathname}${search}`, body: init.body === undefined ? undefined : JSON.parse(init.body) })
    if (pathname === '/open-apis/auth/v3/tenant_access_token/internal') return Response.json({ code: 0, tenant_access_token: 'fixture', expire: 7200 })
    if (pathname === '/open-apis/im/v1/chats') return Response.json({ code: 0, data: { items: [{ chat_id: 'oc_joined', name: 'Joined group' }], has_more: false } })
    if (pathname.includes('/resources/')) return new Response(search.includes('type=image') ? png : Buffer.from(`bytes of ${pathname.split('/').at(-1)}`))
    if (pathname.endsWith('/reply')) {
      return refuseCards
        ? Response.json({ code: 230099, msg: 'Failed to create card content' }, { status: 400 })
        : Response.json({ code: 0, data: { message_id: 'om_card' } })
    }
    if (pathname.endsWith('/members')) return Response.json({ code: 0, data: { items: [{ member_id: 'ou_actor', name: 'Mei' }] } })
    if (pathname === '/open-apis/im/v1/messages') return Response.json({ code: 0, data: { message_id: 'om_sent' } })
    return Response.json({ code: 0, data: { name: 'Studio group' } })
  })
  const uploads = []
  const s = await start({
    platform: 'feishu', seed, config: { feishuDshIm: { [connId]: legacyBot } },
    services: { dshIm: service, fileUploads: { uploadStream: async ({ name }) => { uploads.push(name); return { receiptId: `receipt-${name}` } } } },
  })
  t.after(s.stop)
  await s.rt.load()
  await s.flush()
  const conn = () => s.rt.state.im.connections[connId]
  // The bot's groups are registered with Bots of their own before anyone writes.
  assert.ok(await until(() => conn().chats?.oc_joined?.target !== undefined))
  assert.equal(conn().chats.oc_joined.target.botId, botNamed(s, 'Joined group').id)
  const event = (messageId, messageType, extra = {}) => ({
    version: 1, channel: 'feishu', botId: legacyBot, fingerprint, messageId, messageType,
    conversation: { id: 'oc_dm', kind: 'dm' }, actor: { id: 'ou_actor' }, text: '', mentions: [], mentionedAccount: false,
    reply: { messageId, conversationId: 'oc_dm', actorId: 'ou_actor' }, ...extra,
  })
  const inbound = { signal: new AbortController().signal }
  const resources = () => rest.filter(call => call.path.includes('/resources/')).map(call => call.path)

  // A post flattens to its title and paragraphs; the bot's own mention goes, its picture is read.
  await onEvent(event('om_post', 'post', {
    mentions: [{ key: '@_user_1', id: 'ou_bot', name: 'bot' }],
    post: { title: 'Episode 3', content: [[{ tag: 'at', user_id: '@_user_1' }, { tag: 'text', text: ' see ' }, { tag: 'a', href: 'https://example.com/o', text: 'outline' }], [{ tag: 'img', image_key: 'img_1' }]] },
  }), inbound)
  assert.deepEqual(s.prompts.at(-1).content.map(block => block.type), ['text', 'image', 'text'])
  assert.equal(s.prompts.at(-1).content[0].text, 'Episode 3\nsee [outline](https://example.com/o)')
  assert.equal(s.prompts.at(-1).content[1].mediaType, 'image/png')
  // A file, and a voice message where dsh-im turns no speech into text, reach the Bot as files.
  await onEvent(event('om_file', 'file', { fileKey: 'file_1', fileName: 'plan.txt' }), inbound)
  await onEvent(event('om_voice', 'audio', { audioKey: 'file_2' }), inbound)
  assert.deepEqual(uploads, ['plan.txt', 'audio.opus'])
  assert.deepEqual(s.prompts.at(-1).content, [{ type: 'file', receiptId: 'receipt-audio.opus' }])
  assert.deepEqual(resources(), [
    '/open-apis/im/v1/messages/om_post/resources/img_1?type=image',
    '/open-apis/im/v1/messages/om_file/resources/file_1?type=file',
    '/open-apis/im/v1/messages/om_voice/resources/file_2?type=file',
  ])
  // A group message that does not mention the bot fetches nothing.
  await onEvent({ ...event('om_quiet', 'image', { imageKey: 'img_2' }), conversation: { id: 'oc_joined', kind: 'group' },
    reply: { messageId: 'om_quiet', conversationId: 'oc_joined', actorId: 'ou_actor' } }, inbound)
  assert.equal(resources().length, 3)
  // A sticker is answered once, on its own message, and starts no turn.
  const prompts = s.prompts.length
  await onEvent(event('om_sticker', 'sticker'), inbound)
  await s.flush()
  assert.equal(s.prompts.length, prompts)
  assert.deepEqual(replies.at(-1), { route: event('om_sticker', 'sticker').reply, text: 'I cannot read this kind of message yet; send text, an image or a file.' })

  // The Bot's Markdown answer is a card replying to the voice message; plain text stays a dsh-im reply.
  const asked = s.prompts.at(-1)
  s.emitEvent(asked.sessionId, 'turn/start', {})
  s.emitEvent(asked.sessionId, 'user/message', { source: { kind: 'user', rpcId: asked.requestId }, content: [] })
  s.emitEvent(asked.sessionId, 'assistant/message', { message: { content: [{ type: 'text', text: '## Done\n\n- **plan** read' }] } })
  await s.flush()
  const card = rest.filter(call => call.path.endsWith('/reply')).at(-1)
  assert.equal(card.path, '/open-apis/im/v1/messages/om_voice/reply')
  assert.equal(card.body.msg_type, 'interactive')
  assert.equal(JSON.parse(card.body.content).body.elements[0].content, '## Done\n\n- **plan** read')
  s.emitEvent(asked.sessionId, 'assistant/message', { message: { content: [{ type: 'text', text: 'all good' }] } })
  await s.flush()
  assert.deepEqual(replies.at(-1), { route: event('om_voice', 'audio').reply, text: 'all good' })
  // A card Feishu refuses for its content goes out as text through dsh-im.
  refuseCards = true
  s.emitEvent(asked.sessionId, 'assistant/message', { message: { content: [{ type: 'text', text: '**Bold** answer' }] } })
  await s.flush()
  assert.match(replies.at(-1).text, /^Bold answer$/)
  // The connection's Bot writes to the registered group by name.
  assert.deepEqual(await s.rt.imSend('a', 'Joined group', 'Call at three'), { sent: 'Joined group' })
  const workspace = mkdtempSync(join(tmpdir(), 'dsb-feishu-send-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true, maxRetries: 5 }))
  const path = join(workspace, 'script.txt')
  writeFileSync(path, 'script')
  s.rt.state.bots.a.workDir = workspace
  const send = s.rt.teamTools.find(def => def.name === 'im_send')
  for (const chat of ['Joined group', 'oc_dm']) {
    const receipt = await send.execute({ chat, files: [path] }, { agent: { id: 'a' } })
    assert.match(receipt, /script\.txt sent/)
  }
  assert.deepEqual(outgoingFiles, [['script.txt', 'script'], ['script.txt', 'script']])
  assert.deepEqual(rest.filter(call => call.body?.msg_type === 'file').map(call => call.body.receive_id), ['oc_joined', 'oc_dm'])
})

// ---------------------------------------------------------------- unused chat Bots
const IDLE_DAY = 86_400_000
const IDLE_BOTS_FIRST_MS = 10 * 60_000
const idleTool = (s, args, sessionId = 'a') => s.rt.teamTools.find(def => def.name === 'im_idle_bots').execute(args, { agent: { id: sessionId } })
// Groups registered by the platform's list, each with the Bot made for it and silent since; the
// Session list says every Bot's Session is blank, and no scheduled task exists.
async function idleStart(t, { groups = GROUPS, tasks = [] } = {}) {
  const s = await start({ adapter: fakeAdapter({ chats: () => groups }) })
  t.after(s.stop)
  const conn = await add(s)
  assert.ok(await until(() => groups.every(group => s.rt.state.im.connections[conn.id].chats?.[group.key]?.target !== undefined)), 'every group got a Bot')
  const one = () => s.rt.state.im.connections[conn.id]
  const rows = { used: new Set(), running: new Set() }
  s.ctx.sessionController.list = async () => ({
    items: Object.values(s.rt.state.bots).map(bot => ({
      sessionId: bot.id,
      updatedAt: bot.createdAt,
      blank: !rows.used.has(bot.id),
      running: rows.running.has(bot.id),
      agentAvailable: false,
    })),
  })
  const schedule = { available: true, tasks }
  s.rt.scheduleEndpoint = async () => schedule
  // Made `days` ago and not heard from since.
  const age = (key, days) => {
    const chat = one().chats[key]
    const bot = s.rt.state.bots[chat.target.botId]
    bot.createdAt = chat.at = Date.now() - days * IDLE_DAY
    delete chat.seenAt
    return bot
  }
  const botOfChat = key => s.rt.state.bots[one().chats[key]?.target?.botId]
  return { s, conn, one, rows, schedule, age, botOfChat }
}

test('a chat Bot nobody used for the whole limit is deleted, logged, and its chat gets a new Bot when it writes again', async (t) => {
  const { s, conn, one, age } = await idleStart(t)
  await pairAll(s, conn, 'u1')
  const old = age('oc_b', 45)
  age('oc_a', 10)
  const before = Object.keys(s.rt.state.bots).length
  const report = await s.rt.imIdleBotReport()
  assert.deepEqual(report.delete.map(row => [row.bot, row.chat, row.idleDays]), [['Editors', 'Editors', 45]])
  assert.equal(Object.keys(s.rt.state.bots).length, before, 'looking deletes nothing')
  const done = await s.rt.imCleanIdleBots()
  assert.deepEqual(done.deleted.map(line => line.bot), ['Editors'])
  assert.equal(s.rt.state.bots[old.id], undefined)
  assert.equal(botNamed(s, 'Writers') !== undefined, true, 'a chat inside the limit keeps its Bot')
  // The chat stays registered with no binding and no automatic Bot.
  const chat = one().chats.oc_b
  assert.equal(chat.title, 'Editors')
  assert.equal(chat.target, undefined)
  assert.equal(chat.botName, undefined)
  assert.equal(chat.auto, undefined)
  // The name, the chat and the reason were written down before the Bot went.
  const log = (await readFile(join(s.home, 'im-idle-bots.log'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.equal(log.length, 1)
  assert.equal(log[0].bot, 'Editors')
  assert.equal(log[0].chat, 'Editors')
  assert.equal(log[0].botId, old.id)
  assert.match(log[0].reason, /no conversation.*45 days \(limit 30\)/)
  // A Main Bot can read what went, newest first.
  assert.match(await idleTool(s, {}), /Deleted most recently:\n- Editors \(telegram chat "Editors", \d{4}-\d\d-\d\d\)/)
  // The platform's next chat list does not bring it back; the chat's next message does.
  await gm(s, 'u1', 'hello again', { chat: { key: 'oc_b', kind: 'group', title: 'Editors' } })
  const fresh = botNamed(s, 'Editors')
  assert.ok(fresh && fresh.id !== old.id)
  assert.equal(s.prompts.at(-1).sessionId, fresh.id)
  assert.equal(one().chats.oc_b.auto, true)
  assert.deepEqual((await s.rt.imCleanIdleBots()).deleted, [], 'the new Bot is new')
})

test('the platform\'s chat list does not make a Bot again for a chat whose unused Bot was deleted', async (t) => {
  let listed = 0
  const groups = [GROUPS[0]]
  const s = await start({ adapter: fakeAdapter({ chats: () => { listed += 1; return groups } }) })
  fakeIntervals(t, s)
  const conn = await add(s)
  assert.ok(await until(() => s.rt.state.im.connections[conn.id].chats?.oc_a?.target !== undefined))
  s.ctx.sessionController.list = async () => ({ items: Object.values(s.rt.state.bots).map(bot => ({ sessionId: bot.id, updatedAt: bot.createdAt, blank: true })) })
  s.rt.scheduleEndpoint = async () => ({ available: true, tasks: [] })
  const chat = s.rt.state.im.connections[conn.id].chats.oc_a
  const bot = s.rt.state.bots[chat.target.botId]
  bot.createdAt = chat.at = Date.now() - 40 * IDLE_DAY
  assert.equal((await s.rt.imCleanIdleBots()).deleted.length, 1)
  const bots = Object.keys(s.rt.state.bots).length
  t.mock.timers.tick(CHAT_SYNC_MS)
  assert.ok(await until(() => listed === 2))
  await s.flush()
  assert.equal(Object.keys(s.rt.state.bots).length, bots, 'no new Bot until the chat writes')
  assert.equal(s.rt.state.im.connections[conn.id].chats.oc_a.target, undefined)
})

test('a Bot that was used, renamed, hand-made, shared or a Main Bot stays; the used ones past the limit are listed', async (t) => {
  const groups = ['Young', 'Used', 'Renamed', 'Handmade', 'Shared', 'Pinned', 'InRoom', 'Idle'].map(title => ({ key: `oc_${title}`, kind: 'group', title }))
  const { s, one, rows, age, botOfChat } = await idleStart(t, { groups })
  for (const group of groups) age(group.key, 40)
  age('oc_Young', 29)
  rows.used.add(botOfChat('oc_Used').id)
  botOfChat('oc_Renamed').name = 'Named by hand'
  // A Bot someone bound by hand: no automatic mark on the chat.
  delete one().chats.oc_Handmade.auto
  // The same Bot behind a second chat.
  one().chats.second = { kind: 'group', title: 'Second', target: { botId: botOfChat('oc_Shared').id }, at: 1 }
  botOfChat('oc_Pinned').pinned = true
  s.rt.state.rooms.r1.members.push(botOfChat('oc_InRoom').id)
  // A chat whose automatic mark points at a Main Bot, and at the connection's own Bot.
  one().chats.main = { kind: 'group', title: 'Main chat', target: { botId: 'a' }, auto: true, botName: 'Chief', at: 1 }
  await s.rt.save()
  const report = await s.rt.imIdleBotReport()
  assert.deepEqual(report.delete.map(row => row.bot), ['Idle'])
  assert.deepEqual(report.history.map(row => [row.bot, row.idleDays]), [['Used', 40]])
  assert.deepEqual(report.waiting, [])
  const done = await s.rt.imCleanIdleBots()
  assert.deepEqual(done.deleted.map(line => line.bot), ['Idle'])
  for (const name of ['Young', 'Used', 'Named by hand', 'Handmade', 'Shared', 'Pinned', 'InRoom', 'Chief']) {
    assert.ok(botNamed(s, name), `${name} is still there`)
  }
  assert.equal(botNamed(s, 'Idle'), undefined)
  assert.equal(one().chats.main.target.botId, 'a')
})

test('a scheduled task, an unreadable schedule list, a running turn or a connection that is down keep the Bot', async (t) => {
  const { s, conn, one, rows, schedule, age } = await idleStart(t, { groups: [GROUPS[0]] })
  const bot = age('oc_a', 40)
  const quiet = async () => (await s.rt.imCleanIdleBots()).deleted.length
  schedule.available = false
  assert.equal(await quiet(), 0, 'the schedule list cannot be read')
  assert.deepEqual((await s.rt.imIdleBotReport()).waiting.map(row => row.reason), ['schedule-unknown'])
  schedule.available = true
  schedule.tasks = [{ botId: bot.id, state: 'scheduled' }, { botId: 'someone-else', state: 'scheduled' }]
  assert.equal(await quiet(), 0, 'the Bot has a task waiting')
  assert.deepEqual((await s.rt.imIdleBotReport()).waiting.map(row => row.reason), ['scheduled'])
  schedule.tasks = [{ botId: bot.id, state: 'finished' }, { botId: 'someone-else', state: 'scheduled' }]
  rows.running.add(bot.id)
  assert.equal(await quiet(), 0, 'a turn is running')
  rows.running.clear()
  s.rt.state.im.connections[conn.id].enabled = false
  await s.rt.save()
  await s.flush()
  assert.equal(await quiet(), 0, 'the connection is off')
  assert.deepEqual((await s.rt.imIdleBotReport()).waiting.map(row => row.reason), ['connection-not-ready'])
  one().enabled = true
  await s.rt.save()
  assert.ok(await until(() => s.rt.imStatusView()[conn.id].state === 'ready'))
  assert.equal(await quiet(), 1, 'nothing holds it any more')
  assert.equal(s.rt.state.bots[bot.id], undefined)
})

test('a Bot used during the pass is kept: the Session list is read again before each deletion', async (t) => {
  const groups = [GROUPS[0], GROUPS[1]]
  const { s, one, rows, age, botOfChat } = await idleStart(t, { groups })
  const first = age('oc_a', 45)
  const second = age('oc_b', 45)
  // Deleting the first takes a while; meanwhile the second Bot is used from the Web, by a Bot or by a group:
  // its Session has run a turn, and no message came through its chat.
  const deleteBot = s.rt.deleteBot
  s.rt.deleteBot = async (id) => {
    await deleteBot(id)
    rows.used.add(second.id)
  }
  const done = await s.rt.imCleanIdleBots()
  assert.deepEqual(done.deleted.map(line => line.bot), ['Writers'])
  assert.equal(s.rt.state.bots[first.id], undefined)
  assert.ok(s.rt.state.bots[second.id], 'the Bot that was used meanwhile stays')
  assert.equal(botOfChat('oc_b').id, second.id)
  assert.equal(one().chats.oc_b.auto, true)
})

test('a Bot that gets a message or an earlier part while the pass runs is kept too', async (t) => {
  const groups = [GROUPS[0], GROUPS[1], GROUPS[2]]
  const { s, one, age } = await idleStart(t, { groups })
  age('oc_a', 45)
  const heard = age('oc_b', 45)
  const parted = age('oc_c', 45)
  const deleteBot = s.rt.deleteBot
  s.rt.deleteBot = async (id) => {
    await deleteBot(id)
    one().chats.oc_b.seenAt = Date.now()
    parted.segments = [{ sessionId: 'old', endedAt: Date.now() }]
  }
  const done = await s.rt.imCleanIdleBots()
  assert.deepEqual(done.deleted.map(line => line.bot), ['Writers'])
  assert.ok(s.rt.state.bots[heard.id])
  assert.ok(s.rt.state.bots[parted.id])
})

test('the chat lets go of its Bot before the Bot is deleted, so a message that comes then gets a new Bot', async (t) => {
  const { s, conn, one, age } = await idleStart(t, { groups: [GROUPS[0]] })
  await pairAll(s, conn, 'u1')
  const old = age('oc_a', 45)
  const deleteBot = s.rt.deleteBot
  let seen
  s.rt.deleteBot = async (id) => {
    seen = { ...one().chats.oc_a }
    // A message arrives while the old Bot is being archived.
    await gm(s, 'u1', 'anyone there?', { chat: { key: 'oc_a', kind: 'group', title: 'Writers' } })
    return deleteBot(id)
  }
  const done = await s.rt.imCleanIdleBots()
  assert.equal(seen.target, undefined)
  assert.equal(seen.auto, undefined)
  assert.equal(done.deleted.length, 1)
  assert.equal(s.rt.state.bots[old.id], undefined)
  // The message went to a Bot made for it, not into the one on its way out, and that Bot is the chat's now.
  const fresh = one().chats.oc_a.target.botId
  assert.notEqual(fresh, old.id)
  assert.equal(s.prompts.at(-1).sessionId, fresh)
  assert.ok(s.rt.state.bots[fresh])
  assert.equal(one().chats.oc_a.auto, true)
})

test('a deletion that fails gives the chat its Bot back and is not listed as deleted', async (t) => {
  const { s, one, age } = await idleStart(t, { groups: [GROUPS[0]] })
  const bot = age('oc_a', 45)
  const deleteBot = s.rt.deleteBot
  s.rt.deleteBot = async () => { throw new Error('the archive is full') }
  const done = await s.rt.imCleanIdleBots()
  assert.deepEqual(done.deleted, [])
  assert.ok(s.rt.state.bots[bot.id])
  assert.deepEqual(one().chats.oc_a.target, { botId: bot.id })
  assert.equal(one().chats.oc_a.botName, 'Writers')
  assert.equal(one().chats.oc_a.auto, true)
  assert.deepEqual(await s.rt.imIdleBotLog(5), [], 'what failed is not listed as deleted')
  // Next time it works.
  s.rt.deleteBot = deleteBot
  assert.equal((await s.rt.imCleanIdleBots()).deleted.length, 1)
  assert.deepEqual((await s.rt.imIdleBotLog(5)).map(row => row.bot), ['Writers'])
})

test('the Session list failing leaves everything alone', async (t) => {
  const { s, age } = await idleStart(t, { groups: [GROUPS[0]] })
  const bot = age('oc_a', 40)
  s.ctx.sessionController.list = async () => { throw new Error('the list is down') }
  const done = await s.rt.imCleanIdleBots()
  assert.deepEqual(done.deleted, [])
  assert.match(done.problem, /list is down/)
  assert.ok(s.rt.state.bots[bot.id])
})

test('a message from someone the chat does not accept yet still counts as the chat being used', async (t) => {
  const { s, one, age } = await idleStart(t, { groups: [GROUPS[0]] })
  const bot = age('oc_a', 40)
  await gm(s, 'stranger', 'hello?', { chat: { key: 'oc_a', kind: 'group', title: 'Writers' } })
  assert.equal(one().requests.length, 1)
  assert.ok(Date.now() - one().chats.oc_a.seenAt < 5_000)
  assert.deepEqual((await s.rt.imCleanIdleBots()).deleted, [])
  assert.ok(s.rt.state.bots[bot.id])
})

test('a group message that is no mention is ignored by the chat and does not count as use', async (t) => {
  const { s, age } = await idleStart(t, { groups: [GROUPS[0]] })
  const bot = age('oc_a', 40)
  await gm(s, 'stranger', 'chatter', { mentioned: false, chat: { key: 'oc_a', kind: 'group', title: 'Writers' } })
  assert.equal((await s.rt.imCleanIdleBots()).deleted.length, 1)
  assert.equal(s.rt.state.bots[bot.id], undefined)
})

test('an approved message sets when the chat was last heard from', async (t) => {
  const { s, conn, one, age } = await idleStart(t, { groups: [GROUPS[0]] })
  await pairAll(s, conn, 'u1')
  age('oc_a', 40)
  await gm(s, 'u1', 'hi', { chat: { key: 'oc_a', kind: 'group', title: 'Writers' } })
  assert.ok(Date.now() - one().chats.oc_a.seenAt < 5_000)
  assert.deepEqual((await s.rt.imIdleBotReport()).delete, [])
})

test('the days are a per connection setting: Settings and a Main Bot change them, 0 turns the cleanup off', async (t) => {
  const { s, conn, age } = await idleStart(t, { groups: [GROUPS[0]] })
  const view = () => s.rt.imView().connections.find(entry => entry.id === conn.id)
  assert.equal(view().idleBotDays, 30)
  const bot = age('oc_a', 20)
  assert.deepEqual((await s.rt.imIdleBotReport()).delete, [])
  await s.rt.imEndpoint('im-update', { id: conn.id, idleBotDays: 14 })
  assert.equal(view().idleBotDays, 14)
  assert.equal((await s.rt.imIdleBotReport()).delete.length, 1)
  await s.rt.imEndpoint('im-update', { id: conn.id, idleBotDays: 0 })
  assert.equal(view().idleBotDays, 0)
  assert.deepEqual((await s.rt.imCleanIdleBots()).deleted, [])
  assert.ok(s.rt.state.bots[bot.id])
  for (const bad of [-1, 3, 366, 2.5, 'soon']) await assert.rejects(s.rt.imEndpoint('im-update', { id: conn.id, idleBotDays: bad }), /0 \(never\), or 7 to 365/)
  assert.equal(view().idleBotDays, 0, 'a refused value changes nothing')
  // The Muse tool: only a Main Bot, for all connections or one platform.
  await assert.rejects(idleTool(s, {}, 'b'), /Only a Main Bot/)
  assert.match(await idleTool(s, {}), /never deleted/)
  const set = await idleTool(s, { days: 20 })
  assert.match(set, /deleted after 20 days/)
  assert.match(set, /Would be deleted at the next check:\n- Writers \(telegram chat "Writers", quiet 20 days\)/)
  assert.equal(view().idleBotDays, 20)
  await assert.rejects(idleTool(s, { days: 500 }), /0 \(never\), or 7 to 365/)
  await assert.rejects(idleTool(s, { days: 10, platform: 'feishu' }), /no feishu connection/)
  assert.equal(view().idleBotDays, 20)
  assert.match(await idleTool(s, { days: 0, platform: 'Telegram' }), /never deleted/)
  assert.equal(view().idleBotDays, 0)
  assert.match(await idleTool(s, { days: 60 }), /No Bot is past the limit right now/)
})

test('the tool lists the used Bots whose chats went quiet and says when scheduled tasks cannot be read', async (t) => {
  const groups = [GROUPS[0], GROUPS[1]]
  const { s, rows, schedule, age, botOfChat } = await idleStart(t, { groups })
  age('oc_a', 40)
  age('oc_b', 50)
  rows.used.add(botOfChat('oc_b').id)
  const text = await idleTool(s, {})
  assert.match(text, /Would be deleted at the next check:\n- Writers/)
  assert.match(text, /Used Bots whose chats went quiet \(never deleted automatically\):\n- Editors \(telegram chat "Editors", quiet 50 days\)/)
  schedule.available = false
  assert.match(await idleTool(s, {}), /Scheduled tasks cannot be listed here, so nothing is deleted until they can/)
})

test('one pass deletes at most ten Bots and the next pass the rest', async (t) => {
  const groups = Array.from({ length: 12 }, (_, index) => ({ key: `oc_${index}`, kind: 'group', title: `Team ${index}` }))
  const { s, age } = await idleStart(t, { groups })
  for (const group of groups) age(group.key, 60)
  const first = await s.rt.imCleanIdleBots()
  assert.equal(first.deleted.length, 10)
  const second = await s.rt.imCleanIdleBots()
  assert.equal(second.deleted.length, 2)
  assert.equal(new Set([...first.deleted, ...second.deleted].map(line => line.bot)).size, 12)
  assert.deepEqual((await s.rt.imCleanIdleBots()).deleted, [])
})

test('the first check runs ten minutes after the host starts, and nothing runs once it is stopped', async (t) => {
  const real = globalThis.setTimeout
  const first = []
  globalThis.setTimeout = (fn, ms, ...rest) => {
    const handle = real(fn, ms, ...rest)
    if (ms === IDLE_BOTS_FIRST_MS) first.push({ fn, handle })
    return handle
  }
  let s
  try {
    s = await start({ adapter: fakeAdapter({ chats: () => [GROUPS[0]] }) })
  } finally {
    globalThis.setTimeout = real
  }
  t.after(s.stop)
  assert.equal(first.length, 1, 'one timer for the first check')
  const conn = await add(s)
  assert.ok(await until(() => s.rt.state.im.connections[conn.id].chats?.oc_a?.target !== undefined))
  s.ctx.sessionController.list = async () => ({ items: Object.values(s.rt.state.bots).map(bot => ({ sessionId: bot.id, updatedAt: bot.createdAt, blank: true })) })
  s.rt.scheduleEndpoint = async () => ({ available: true, tasks: [] })
  const chat = s.rt.state.im.connections[conn.id].chats.oc_a
  const bot = s.rt.state.bots[chat.target.botId]
  bot.createdAt = chat.at = Date.now() - 40 * IDLE_DAY
  first[0].fn()
  assert.ok(await until(() => s.rt.state.bots[bot.id] === undefined), 'the check deleted the unused Bot')
})

// A Feishu connection through dsh-im's rich consumer, with the REST calls recorded. `reactions`
// answers each call on a message's reactions; the default creates one numbered reaction.
async function reactionFixture(t, { reactions } = {}) {
  const connId = 'im_55667788'
  const legacyBot = 'bot_react'
  const identity = { provider: 'feishu', domain: 'feishu', appId: 'cli_react', botOpenId: 'ou_bot' }
  const fingerprint = createHash('sha256').update(JSON.stringify(identity)).digest('hex')
  const seed = TEAM()
  seed.im = { connections: { [connId]: {
    id: connId, platform: 'feishu', enabled: true, botId: 'a', account: { id: 'ou_bot' },
    settings: { domain: 'feishu', appId: identity.appId }, secrets: {},
    paired: [{ id: 'ou_actor', name: 'Mei' }], requests: [], chats: {},
  } } }
  let onEvent
  const replies = []
  const service = {
    inboundVersion: 1,
    describeBot: async () => ({ channel: 'feishu', account: { fingerprint },
      capabilities: ['exclusive-text-consumer', 'reply-text-checked', 'muse-rich-consumer'] }),
    async consumeInbound(botId, options) {
      onEvent = options.onEvent
      return () => {}
    },
    async replyChecked(botId, route, text) {
      replies.push({ route, text })
      return { sent: true, messageId: `om_text_${replies.length}` }
    },
  }
  const rest = []
  let created = 0
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const { pathname } = new URL(url)
    if (pathname === '/open-apis/auth/v3/tenant_access_token/internal') return Response.json({ code: 0, tenant_access_token: 'fixture', expire: 7200 })
    const call = { method: init.method ?? 'GET', path: pathname, body: init.body === undefined ? undefined : JSON.parse(init.body) }
    rest.push(call)
    if (pathname.includes('/reactions')) {
      if (reactions !== undefined) return reactions(call)
      return call.method === 'DELETE' ? Response.json({ code: 0 }) : Response.json({ code: 0, data: { reaction_id: `reaction_${++created}` } })
    }
    if (pathname === '/open-apis/im/v1/chats') return Response.json({ code: 0, data: { items: [], has_more: false } })
    if (pathname.endsWith('/members')) return Response.json({ code: 0, data: { items: [{ member_id: 'ou_actor', name: 'Mei' }] } })
    return Response.json({ code: 0, data: { name: 'Studio group' } })
  })
  const s = await start({ platform: 'feishu', seed, config: { feishuDshIm: { [connId]: legacyBot } }, services: { dshIm: service } })
  t.after(s.stop)
  const warnings = []
  s.ctx.logger.warn = (...args) => warnings.push(format(...args))
  await s.rt.load()
  await s.flush()
  const event = (messageId, messageType = 'text', extra = {}) => ({
    version: 1, channel: 'feishu', botId: legacyBot, fingerprint, messageId, messageType,
    conversation: { id: 'oc_dm', kind: 'dm' }, actor: { id: 'ou_actor' }, text: 'hello', mentions: [], mentionedAccount: false,
    reply: { messageId, conversationId: 'oc_dm', actorId: 'ou_actor' }, ...extra,
  })
  const inbound = { signal: new AbortController().signal }
  const receive = async (...args) => { await onEvent(event(...args), inbound) }
  const marks = method => rest.filter(call => call.method === method && call.path.includes('/reactions')).map(call => call.path)
  // What the host does for the prompt the last message made: it starts the turn and echoes the message.
  const startTurn = () => {
    const asked = s.prompts.at(-1)
    s.emitEvent(asked.sessionId, 'turn/start', {})
    s.emitEvent(asked.sessionId, 'user/message', { source: { kind: 'user', rpcId: asked.requestId }, content: [] })
    return asked.sessionId
  }
  return { s, rest, replies, warnings, receive, marks, startTurn }
}

test('Feishu marks the message its Bot works on with the OnIt reaction and takes it off when the turn ends, completed, stopped or failed', async (t) => {
  const { s, rest, replies, marks, receive, startTurn } = await reactionFixture(t)
  for (const [index, kind] of ['completed', 'aborted', 'error'].entries()) {
    const messageId = `om_${kind}`
    await receive(messageId)
    // The reaction goes on as the message is admitted; the Bot has not answered yet.
    assert.ok(await until(() => marks('POST').length === index + 1))
    const added = rest.filter(call => call.method === 'POST' && call.path.includes('/reactions')).at(-1)
    assert.equal(added.path, `/open-apis/im/v1/messages/${messageId}/reactions`)
    assert.deepEqual(added.body, { reaction_type: { emoji_type: 'OnIt' } })
    const sessionId = startTurn()
    await s.flush()
    assert.equal(marks('DELETE').length, index, 'the mark stays while the turn runs')
    s.emitEvent(sessionId, 'assistant/message', { message: { content: [{ type: 'text', text: `answer ${index}` }] } })
    s.emitEvent(sessionId, 'turn/end', { reason: { kind } })
    assert.ok(await until(() => marks('DELETE').length === index + 1))
    assert.equal(marks('DELETE').at(-1), `/open-apis/im/v1/messages/${messageId}/reactions/reaction_${index + 1}`)
  }
  assert.deepEqual(replies.map(reply => reply.text), ['answer 0', 'answer 1', 'answer 2'])
  // Two messages that join one turn lose their marks together, each its own.
  await receive('om_first', 'text', { text: 'one' })
  await receive('om_second', 'text', { text: 'two' })
  assert.ok(await until(() => marks('POST').length === 5))
  const [first, second] = s.prompts.slice(-2)
  for (const asked of [first, second]) s.emitEvent(asked.sessionId, 'user/message', { source: { kind: 'user', rpcId: asked.requestId }, content: [] })
  await s.flush()
  assert.equal(marks('DELETE').length, 3)
  s.emitEvent(first.sessionId, 'turn/end', { reason: { kind: 'completed' } })
  assert.ok(await until(() => marks('DELETE').length === 5))
  assert.deepEqual(marks('DELETE').slice(3).sort(), [
    '/open-apis/im/v1/messages/om_first/reactions/reaction_4',
    '/open-apis/im/v1/messages/om_second/reactions/reaction_5',
  ])
  // A turn ending once more has nothing left to take off.
  s.emitEvent(first.sessionId, 'turn/end', { reason: { kind: 'completed' } })
  await s.flush()
  assert.equal(marks('DELETE').length, 5)
})

test('a Feishu message that never reaches the Bot does not keep the working reaction', async (t) => {
  const { s, replies, marks, receive } = await reactionFixture(t)
  const prompts = s.prompts.length
  // A sticker is answered once and starts no turn, so nothing would end its reaction later.
  await receive('om_sticker', 'sticker', { text: '' })
  assert.ok(await until(() => marks('DELETE').length === 1))
  assert.equal(marks('POST').length, 1)
  assert.equal(marks('DELETE')[0], '/open-apis/im/v1/messages/om_sticker/reactions/reaction_1')
  assert.equal(s.prompts.length, prompts)
  assert.equal(replies.length, 1)
  // A message the Bot could not be given comes off too.
  s.rt.sendUser = async () => { throw new Error('the Bot is gone') }
  await receive('om_lost').catch(() => {})
  assert.ok(await until(() => marks('DELETE').length === 2))
  assert.equal(marks('DELETE')[1], '/open-apis/im/v1/messages/om_lost/reactions/reaction_2')
})

test('a refused Feishu reaction is logged once and never holds back or loses the answer', async (t) => {
  const refusal = () => Response.json({ code: 99991672, msg: 'Access denied: the app lacks im:message.reactions:write_only' }, { status: 403 })
  const { s, rest, replies, warnings, marks, receive, startTurn } = await reactionFixture(t, { reactions: refusal })
  for (const [index, messageId] of ['om_one', 'om_two'].entries()) {
    await receive(messageId)
    assert.ok(await until(() => marks('POST').length === index + 1))
    assert.equal(s.prompts.length, index + 1, 'the message reached the Bot')
    const sessionId = startTurn()
    s.emitEvent(sessionId, 'assistant/message', { message: { content: [{ type: 'text', text: `answer ${index}` }] } })
    s.emitEvent(sessionId, 'turn/end', { reason: { kind: 'completed' } })
  }
  await s.flush()
  assert.deepEqual(replies.map(reply => reply.text), ['answer 0', 'answer 1'])
  // No reaction was made, so none is taken off, and the refusal is told once.
  assert.equal(marks('DELETE').length, 0)
  assert.equal(rest.filter(call => call.path.includes('/reactions')).length, 2)
  const told = warnings.filter(line => line.includes('working reaction'))
  assert.equal(told.length, 1)
  assert.match(told[0], /feishu working reaction add failed \(HTTP 403, code 99991672\): Access denied/)
})

test('a Feishu reaction that never answers does not hold back the reply or the end of the turn', async (t) => {
  const { s, replies, marks, receive, startTurn } = await reactionFixture(t, { reactions: () => new Promise(() => {}) })
  await receive('om_slow')
  assert.ok(await until(() => marks('POST').length === 1))
  assert.equal(s.prompts.length, 1, 'the message reached the Bot while the reaction call hangs')
  const sessionId = startTurn()
  s.emitEvent(sessionId, 'assistant/message', { message: { content: [{ type: 'text', text: 'answered anyway' }] } })
  s.emitEvent(sessionId, 'turn/end', { reason: { kind: 'completed' } })
  await s.flush()
  assert.deepEqual(replies.map(reply => reply.text), ['answered anyway'])
  assert.equal(marks('DELETE').length, 0)
})

// A group whose chat record follows the connection's Bot "a", so its messages prompt "a".
const groupOnA = async (s, ...paired) => {
  const conn = await add(s)
  const one = s.rt.state.im.connections[conn.id]
  for (const id of paired) one.paired.push({ id, name: `User ${id}`, at: 1 })
  one.chatBots = false
  await s.rt.save()
  return { conn, one }
}

test('a group set to always on hands every message to its Bot with who wrote it; other groups still need a mention', async (t) => {
  const s = await start()
  t.after(s.stop)
  const { conn, one } = await groupOnA(s, 'owner', 'u2')
  await gm(s, 'u2', 'first mention')
  assert.equal(s.prompts.length, 1)
  assert.equal(s.prompts[0].sessionId, 'a')
  await gm(s, 'u2', 'chatter', { mentioned: false })
  assert.equal(s.prompts.length, 1, 'a group reads only @ mentions until it is set otherwise')
  await s.rt.imEndpoint('im-chat', { id: conn.id, chatKey: 'g1', responseMode: 'all' })
  const said = s.fake.sent.length
  await gm(s, 'stranger', 'anyone know the cut?', { mentioned: false })
  assert.equal(s.prompts.length, 2)
  assert.deepEqual(s.prompts[1].content, [{ type: 'text', text: '[Chat app group "Group One" · User stranger · not on the allowlist · did not @ you]\nanyone know the cut?' }])
  await gm(s, 'u2', 'me too', { mentioned: false })
  assert.match(s.prompts[2].content[0].text, /^\[Chat app group "Group One" · User u2 · on the allowlist · did not @ you\]\nme too$/)
  assert.equal(s.fake.sent.length, said, 'nothing is said back on the Bot\'s behalf')
  assert.equal(one.requests?.length ?? 0, 0, 'a message without a mention lists nobody for approval')
  await gm(s, 'u2', 'elsewhere', { mentioned: false, chat: { key: 'g2', kind: 'group', title: 'Group Two' } })
  assert.equal(s.prompts.length, 3, 'a group with no record of its own stays @ only')
  await s.rt.imEndpoint('im-chat', { id: conn.id, chatKey: 'g1', responseMode: 'mention' })
  await gm(s, 'u2', 'quiet again', { mentioned: false })
  assert.equal(s.prompts.length, 3)
  assert.equal(s.rt.imView().connections.find(each => each.id === conn.id).chats.g1.responseMode, 'mention')
  await assert.rejects(s.rt.imEndpoint('im-chat', { id: conn.id, chatKey: 'g1', responseMode: 'sometimes' }), /every message or only @/)
  await dm(s, 'u2', 'hi')
  await assert.rejects(s.rt.imEndpoint('im-chat', { id: conn.id, chatKey: 'dm-u2', responseMode: 'all' }), /Only a group/)
})

test('an always-on group with no Bot says nothing to a message that did not @ it', async (t) => {
  const s = await start()
  t.after(s.stop)
  const { conn } = await groupOnA(s, 'u1')
  await gm(s, 'u1', 'hello')
  await s.rt.imEndpoint('im-chat', { id: conn.id, chatKey: 'g1', target: null })
  await s.rt.imEndpoint('im-chat', { id: conn.id, chatKey: 'g1', responseMode: 'all' })
  const said = s.fake.sent.length
  await gm(s, 'u1', 'just chatting', { mentioned: false })
  assert.equal(s.fake.sent.length, said)
  await gm(s, 'u1', 'are you there?')
  assert.match(s.fake.sent.at(-1).text, /not bound/)
})

test('in a group, someone off the allowlist is answered by the Bot, listed for approval, and kept from commands', async (t) => {
  const s = await start()
  t.after(s.stop)
  const { one } = await groupOnA(s, 'owner')
  const stops = []
  s.rt.stopChat = async (botId) => { stops.push(botId); return true }
  await gm(s, 'stranger', 'make the trailer')
  assert.equal(s.prompts.length, 1)
  assert.deepEqual(s.prompts[0].content, [{ type: 'text', text: '[Chat app group "Group One" · User stranger · not on the allowlist]\nmake the trailer' }])
  assert.equal(s.fake.sent.length, 0, 'no request notice goes to the group')
  assert.deepEqual(one.requests.map(entry => entry.id), ['stranger'])
  s.imTurn('a')
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'On it' }] } })
  await s.flush()
  assert.equal(s.fake.sent.at(-1).text, 'On it')
  await gm(s, 'stranger', '/stop')
  assert.match(s.fake.sent.at(-1).text, /allowed to use commands/)
  assert.deepEqual(stops, [])
  await gm(s, 'owner', '/stop')
  assert.deepEqual(stops, ['a'])
})

test('a bare number from someone off a group\'s allowlist reaches the Bot instead of answering the open card', async (t) => {
  const s = await start({ platform: 'dingtalk', adapter: fakeAdapter({ buttons: false }) })
  t.after(s.stop)
  await groupOnA(s, 'u1')
  await gm(s, 'u1', 'hi')
  s.imTurn('a')
  s.rt.state.questions.a = { id: 'q1', question: 'Pick', options: [{ label: 'x' }, { label: 'y' }] }
  await s.rt.save()
  await s.flush()
  s.prompts.length = 0
  await gm(s, 'stranger', '2')
  assert.ok(s.rt.state.questions.a !== undefined, 'the card stays open')
  assert.equal(s.prompts.length, 1)
  assert.match(s.prompts[0].content[0].text, /not on the allowlist\]\n2$/)
  await gm(s, 'u1', '2')
  assert.ok(s.rt.state.questions.a === undefined, 'someone on the allowlist answers it')
})

test('a Bot that replies [PASS] posts nothing to the chat; its other replies go out', async (t) => {
  const s = await start()
  t.after(s.stop)
  const { conn } = await groupOnA(s, 'u1')
  await gm(s, 'u1', 'hello')
  await s.rt.imEndpoint('im-chat', { id: conn.id, chatKey: 'g1', responseMode: 'all' })
  await gm(s, 'u2', 'lunch, anyone?', { mentioned: false })
  s.imTurn('a')
  s.fake.sent.length = 0
  for (const text of ['[PASS]', '（静默。）', 'pass']) {
    s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text }] } })
  }
  await s.flush()
  assert.equal(s.fake.sent.length, 0)
  s.emitEvent('a', 'assistant/message', { message: { content: [{ type: 'text', text: 'The cut is in the shared folder.' }] } })
  await s.flush()
  assert.deepEqual(s.fake.sent.map(entry => entry.text), ['The cut is in the shared folder.'])
})

test('a group with no reply mode of its own follows the dsh-im account\'s all-message mode; its own setting wins', async (t) => {
  const s = await start()
  t.after(s.stop)
  const { conn } = await groupOnA(s, 'u1')
  await gm(s, 'u1', 'hello')
  await gm(s, 'u1', 'no mention', { mentioned: false, allowKnownGroup: true })
  assert.equal(s.prompts.length, 2)
  assert.match(s.prompts[1].content[0].text, /did not @ you\]\nno mention$/)
  await s.rt.imEndpoint('im-chat', { id: conn.id, chatKey: 'g1', responseMode: 'mention' })
  await gm(s, 'u1', 'still no mention', { mentioned: false, allowKnownGroup: true })
  assert.equal(s.prompts.length, 2)
})
