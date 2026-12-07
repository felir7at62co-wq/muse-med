import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import { after, before, beforeEach, test } from 'node:test'

// The phone's secure store, in memory.
let hooks: ReturnType<typeof registerHooks> | undefined
const storage = new Map<string, string>()
let session: typeof import('./session.ts')
let client: typeof import('./gateway-client.ts')
let login: typeof import('./login.ts')
let devices: typeof import('./devices.ts')

interface Call { url: string; method: string; headers: Record<string, string>; body: string }
let calls: Call[] = []
let answers: ((call: Call) => Response)[] = []
const realFetch = globalThis.fetch

before(async () => {
  hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '../storage' || specifier === './storage') return { url: 'mock:muse-storage', shortCircuit: true }
      return nextResolve(specifier, context)
    },
    load(url, context, nextLoad) {
      // Metro gives muse-gateway.json named exports; plain Node needs a JSON import attribute.
      if (url.endsWith('/muse-gateway.json')) {
        const fields = JSON.parse(readFileSync(fileURLToPath(url), 'utf8')) as Record<string, unknown>
        return { format: 'module', shortCircuit: true, source: Object.entries(fields).map(([key, value]) => `export const ${key} = ${JSON.stringify(value)}`).join('\n') }
      }
      if (url === 'mock:muse-storage') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            export const WHEN_UNLOCKED_THIS_DEVICE_ONLY = 1
            export async function getItemAsync(key) { return globalThis.__museStorage.get(key) ?? null }
            export async function setItemAsync(key, value) { globalThis.__museStorage.set(key, value) }
            export async function deleteItemAsync(key) { globalThis.__museStorage.delete(key) }
          `,
        }
      }
      return nextLoad(url, context)
    },
  })
  ;(globalThis as any).__museStorage = storage
  session = await import('./session.ts')
  client = await import('./gateway-client.ts')
  login = await import('./login.ts')
  devices = await import('./devices.ts')
})

after(() => {
  hooks?.deregister()
  delete (globalThis as any).__museStorage
  globalThis.fetch = realFetch
})

beforeEach(async () => {
  storage.clear()
  await session.clearSession()
  calls = []
  answers = []
  globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
    const call = { url: String(input), method: init.method ?? 'GET', headers: { ...(init.headers as Record<string, string>) }, body: String(init.body ?? '') }
    calls.push(call)
    const answer = answers.shift()
    if (answer === undefined) throw new Error(`unexpected request ${call.method} ${call.url}`)
    return answer(call)
  }) as typeof fetch
})

const json = (value: unknown, status = 200, headers: Record<string, string> = {}) => () => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', ...headers } })
// What fetch hands back after following the gateway's 303 to its sign-in page.
const signInPage = () => () => Object.defineProperty(new Response('<!doctype html><form action="/login">', { status: 200, headers: { 'content-type': 'text/html' } }), 'url', { value: 'https://gw.test/login' })

test('the gateway is the build default and has no trailing slash', () => {
  assert.equal(session.MUSE_ORIGIN, 'https://muse.aigc-pipeline.cn')
})

test('splitEvents keeps whole events and leaves the unfinished rest', () => {
  const { events, rest } = client.splitEvents('event: hello\ndata: {"revision":3}\n\n: rotate\n\nevent: stream\ndata: {"text":"a"}\n\nevent: live\ndata: {"x"')
  assert.deepEqual(events, [{ event: 'hello', data: { revision: 3 } }, { event: 'stream', data: { text: 'a' } }])
  assert.equal(rest, 'event: live\ndata: {"x"')
})

test('splitEvents joins multi-line data and keeps text that is not JSON', () => {
  const { events } = client.splitEvents('event: note\r\ndata: one\r\ndata: two\r\n\r\n')
  assert.deepEqual(events, [{ event: 'note', data: 'one\ntwo' }])
})

test('gateway statuses name what the person can do', () => {
  assert.equal(client.gatewayFailure(401).code, 'AUTH_EXPIRED')
  assert.equal(client.gatewayFailure(404).code, 'COMPUTER_UNKNOWN')
  assert.equal(client.gatewayFailure(503).code, 'COMPUTER_OFFLINE')
  assert.equal(client.gatewayFailure(0).code, 'MUSE_UNREACHABLE')
  assert.equal(client.gatewayFailure(500).code, 'GATEWAY_FAILED')
})

test('a DS Bot call goes to the computer\'s mount with the gateway origin and the session cookie', async () => {
  await session.saveSession('__Host-muse=test-credential-1; Path=/; Secure; HttpOnly; SameSite=Strict')
  answers.push(json({ ok: true, value: { api: 1 } }))
  const link = new client.GatewayClient('device-a b', 'https://gw.test')
  const result = await link.rpc('bot', { endpoint: 'hello', payload: {} })
  assert.deepEqual(result, { ok: true, value: { api: 1 } })
  assert.equal(calls[0].url, 'https://gw.test/desktop/device-a%20b/api/bot')
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].headers.origin, 'https://muse.aigc-pipeline.cn')
  assert.equal(calls[0].headers.cookie, '__Host-muse=test-credential-1')
  assert.deepEqual(JSON.parse(calls[0].body), { endpoint: 'hello', payload: {} })
})

test('a write that asks for the team reads `state` with the same payload', async () => {
  answers.push(json({ ok: true, value: 'sent' }), json({ ok: true, value: { revision: 9 } }))
  const link = new client.GatewayClient('d1', 'https://gw.test')
  const result = await link.rpc('bot', { endpoint: 'send', payload: { text: 'hi' }, state: { revision: 8 } })
  assert.deepEqual(result, { ok: true, value: 'sent', state: { revision: 9 } })
  assert.deepEqual(JSON.parse(calls[1].body), { endpoint: 'state', payload: { revision: 8 } })
})

test('a refused session tells the app to sign in again', async () => {
  let signedOut = 0
  const stop = session.onSignedOut(() => { signedOut += 1 })
  answers.push(json({ error: 'login' }, 401))
  const link = new client.GatewayClient('d1', 'https://gw.test')
  await assert.rejects(link.rpc('bot', { endpoint: 'state', payload: {} }), { code: 'AUTH_EXPIRED' })
  assert.equal(signedOut, 1)
  stop()
})

test('an already cancelled RPC never sends the write', async () => {
  answers.push(json({ ok: true, value: true }))
  const link = new client.GatewayClient('d1')
  await assert.rejects(link.rpc('bot', { endpoint: 'send', payload: {} }, { signal: AbortSignal.abort() }), { code: 'RPC_ABORTED' })
  assert.equal(calls.length, 0)
})

test('closing a computer link stops its unfinished call without signing out the new link', async () => {
  const started = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<Response>()
  let signal: AbortSignal | null | undefined
  globalThis.fetch = async (_url, init) => { signal = init?.signal; started.resolve(); return reply.promise }
  const old = new client.GatewayClient('old')
  let refusals = 0
  const off = session.onSignedOut(() => { refusals++ })
  try {
    const read = old.rpc('bot', { endpoint: 'state' })
    await started.promise
    await old.close()
    reply.resolve(signInPage()())
    await assert.rejects(read, { code: 'CLIENT_CLOSED' })
    assert.equal(signal?.aborted, true)
    assert.equal(refusals, 0)
  } finally { off() }
})

test('the gateway sending the phone to its sign-in page counts as a refused session', async () => {
  let signedOut = 0
  const stop = session.onSignedOut(() => { signedOut += 1 })
  answers.push(signInPage())
  const link = new client.GatewayClient('d1', 'https://gw.test')
  await assert.rejects(link.rpc('bot', { endpoint: 'state', payload: {} }), { code: 'AUTH_EXPIRED' })
  assert.equal(signedOut, 1)
  answers.push(signInPage())
  await assert.rejects(devices.listMuseComputers(), { code: 'signed-out' })
  stop()
})

test('an offline computer is named, not a sign-in problem', async () => {
  answers.push(json({ error: 'desktop-offline' }, 503))
  const link = new client.GatewayClient('d1', 'https://gw.test')
  await assert.rejects(link.rpc('bot', { endpoint: 'state', payload: {} }), { code: 'COMPUTER_OFFLINE' })
})

test('sign-in starts with Feishu and refuses a page off the gateway', async () => {
  answers.push(json({ id: 'a1', secret: 's1', code: 'AB12CD34', expiresAt: 1, pollIntervalMs: 2000, authorizeUrl: 'https://muse.aigc-pipeline.cn/auth/feishu/start?desktop_login=a1' }))
  const attempt = await login.startSignIn()
  assert.equal(attempt.code, 'AB12CD34')
  assert.equal(calls[0].url, 'https://muse.aigc-pipeline.cn/api/desktop-login/start')
  assert.equal(calls[0].body, 'provider=feishu')
  assert.equal(calls[0].headers.origin, 'https://muse.aigc-pipeline.cn')
  answers.push(json({ id: 'a2', secret: 's2', code: 'X', authorizeUrl: 'https://elsewhere.test/login' }))
  await assert.rejects(login.startSignIn(), { code: 'bad-authorize-url' })
})

test('a confirmed sign-in keeps the gateway session', async () => {
  const attempt = { id: 'a1', secret: 's1', code: 'C', expiresAt: Date.now() + 60_000, pollIntervalMs: 2000, authorizeUrl: '' }
  answers.push(json({ state: 'pending' }))
  assert.equal(await login.checkSignIn(attempt), 'pending')
  assert.equal(calls[0].body, 'id=a1&secret=s1')
  answers.push(json({ state: 'signed-in' }, 200, { 'set-cookie': '__Host-muse=test-credential-2; Path=/; Secure; HttpOnly' }))
  assert.equal(await login.checkSignIn(attempt), 'signed-in')
  assert.equal(await session.hasSession(), true)
  assert.equal((await session.museHeaders()).cookie, '__Host-muse=test-credential-2')
  answers.push(json({ state: 'expired' }, 410))
  assert.equal(await login.checkSignIn(attempt), 'expired')
})

test('signing out ends the phone session at the gateway before clearing it', async () => {
  await session.saveSession(null) // React Native can hold the cookie in its own jar.
  let signedOut = 0
  const stop = session.onSignedOut(() => { signedOut += 1 })
  try {
    answers.push(json({}, 503))
    await assert.rejects(session.signOut())
    assert.equal(await session.hasSession(), true)
    assert.equal(signedOut, 0)
    answers.push(signInPage())
    await session.signOut()
    assert.deepEqual(calls.map(call => [call.method, new URL(call.url).pathname]), [['POST', '/logout'], ['POST', '/logout']])
    assert.equal(await session.hasSession(), false)
    assert.equal(signedOut, 1)
  } finally {
    stop()
  }
})

test('the computer list puts online computers first and maps them for the team link', async () => {
  answers.push(json({ devices: [
    { id: 'old', name: '外出 Mac', state: 'offline', lastSeenAt: '2026-11-29T01:00:00Z' },
    { id: 'cloud', name: '云上 Muse', state: 'online', lastSeenAt: null },
    { name: 'no id' },
  ] }))
  const computers = await devices.listMuseComputers()
  assert.deepEqual(computers.map(item => [item.id, item.online]), [['cloud', true], ['old', false]])
  const saved = devices.savedComputerOf(computers[0])
  assert.deepEqual(saved, { server: 'https://muse.aigc-pipeline.cn', hostDeviceId: 'cloud', hostKey: 'muse-gateway', name: '云上 Muse' })
  assert.equal(devices.isGatewayComputer(saved), true)
  answers.push(json({}, 401))
  await assert.rejects(devices.listMuseComputers(), { code: 'signed-out' })
})

test('restoring gateway computers follows the signed-in account and current build', async () => {
  const store = await import('../store.ts')
  const computer = (id: string) => ({ id, name: id, online: true, lastSeenAt: null })
  const oldAccount = computer('old-account')
  const current = computer('current')
  const other = computer('also-mine')
  const relay = { hostDeviceId: 'paired', server: 'wss://relay.test', hostKey: 'paired-key', name: 'paired', addedAt: 1 }
  const formerBuild = { ...devices.savedComputerOf(computer('former-build')), server: 'https://old-build.test', addedAt: 1 }
  const previous = { ...devices.savedComputerOf(oldAccount), addedAt: 1 }
  storage.set('dsbot.computers', JSON.stringify({ activeId: oldAccount.id, computers: [previous, formerBuild, relay] }))
  assert.deepEqual((await store.listComputers()).computers.map(item => item.hostDeviceId), ['paired'])
  await session.saveSession(null)
  assert.deepEqual((await store.listComputers()).computers.map(item => item.hostDeviceId), ['old-account', 'paired'])
  const attempt = { id: 'a1', secret: 's1', code: 'C', expiresAt: Date.now() + 60_000, pollIntervalMs: 2000, authorizeUrl: '' }
  answers.push(json({ state: 'signed-in' }))
  assert.equal(await login.checkSignIn(attempt), 'signed-in')
  assert.deepEqual((await store.listComputers()).computers.map(item => item.hostDeviceId), ['paired'])
  await store.rememberComputer(devices.savedComputerOf(current))
  await store.rememberComputer(devices.savedComputerOf(other))
  assert.deepEqual((await store.listComputers()).computers.map(item => item.hostDeviceId), ['paired', 'current', 'also-mine'])
  assert.equal((await store.loadComputer())?.hostDeviceId, other.id)
})

// A stand-in for React Native's XMLHttpRequest: the test plays the computer.
class FakeXhr {
  static made: FakeXhr[] = []
  readyState = 0
  status = 0
  responseText = ''
  withCredentials = false
  url = ''
  responseURL = ''
  contentType = 'text/event-stream; charset=utf-8'
  headers: Record<string, string> = {}
  onreadystatechange: (() => void) | null = null
  onprogress: (() => void) | null = null
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  onabort: (() => void) | null = null
  aborted = false
  constructor() { FakeXhr.made.push(this) }
  open(_method: string, url: string) { this.url = url; this.responseURL = url }
  getResponseHeader(name: string) { return name.toLowerCase() === 'content-type' ? this.contentType : null }
  setRequestHeader(name: string, value: string) { this.headers[name] = value }
  send() {}
  abort() { this.aborted = true; this.onabort?.() }
  answer(status: number) { this.status = status; this.readyState = 2; this.onreadystatechange?.() }
  write(text: string) { this.responseText += text; this.readyState = 3; this.onprogress?.() }
  end() { this.readyState = 4; this.onload?.() }
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0))
async function made(count: number): Promise<void> {
  for (let i = 0; i < 300 && FakeXhr.made.length < count; i += 1) await new Promise(resolve => setTimeout(resolve, 10))
}

test('the live feed opens, passes events on, reads again and asks for the team after a gap', async () => {
  const realXhr = (globalThis as any).XMLHttpRequest
  ;(globalThis as any).XMLHttpRequest = FakeXhr
  FakeXhr.made = []
  try {
    const link = new client.GatewayClient('d1', 'https://gw.test')
    const seen: string[] = []
    link.onEvent(({ event }) => { seen.push(event) })
    const opened = link.connect()
    await flush()
    const first = FakeXhr.made[0]
    assert.equal(first.url, 'https://gw.test/desktop/d1/api/bot/feed')
    assert.equal(first.headers.accept, 'text/event-stream')
    first.answer(200)
    await opened
    first.write('event: hello\ndata: {"revision":1}\n\nevent: rev')
    first.write('ision\ndata: {"revision":2}\n\n')
    first.end()
    await made(2)
    const second = FakeXhr.made[1]
    assert.ok(second !== undefined)
    second.answer(200)
    assert.deepEqual(seen, ['hello', 'revision', 'live'])
    let closed = 0
    link.onClose(() => { closed += 1 })
    await link.close()
    assert.equal(second.aborted, true)
    assert.equal(closed, 1)
  } finally {
    ;(globalThis as any).XMLHttpRequest = realXhr
  }
})

test('an error starting the first feed rejects connect', async () => {
  const realXhr = globalThis.XMLHttpRequest
  class UnavailableXhr extends FakeXhr {
    override open() { throw new Error('network unavailable') }
  }
  Object.assign(globalThis, { XMLHttpRequest: UnavailableXhr })
  try {
    const link = new client.GatewayClient('d1')
    await assert.rejects(link.connect(), /network unavailable/u)
    await assert.rejects(link.rpc('bot', { endpoint: 'state' }), { code: 'CLIENT_CLOSED' })
  } finally {
    globalThis.XMLHttpRequest = realXhr
  }
})

test('closing a link while waiting for the first feed settles connect', { timeout: 2000 }, async () => {
  const realXhr = globalThis.XMLHttpRequest
  Object.assign(globalThis, { XMLHttpRequest: FakeXhr })
  try {
    const link = new client.GatewayClient('d1')
    const opened = link.connect()
    await flush()
    await link.close()
    await assert.rejects(opened, { code: 'CLIENT_CLOSED' })
  } finally {
    globalThis.XMLHttpRequest = realXhr
  }
})

test('a feed sent to the sign-in page fails the connect as signed out', async () => {
  const realXhr = (globalThis as any).XMLHttpRequest
  ;(globalThis as any).XMLHttpRequest = FakeXhr
  FakeXhr.made = []
  try {
    const link = new client.GatewayClient('d1', 'https://gw.test')
    const opened = link.connect()
    await flush()
    const feed = FakeXhr.made[0]
    feed.responseURL = 'https://gw.test/login'
    feed.contentType = 'text/html'
    feed.answer(200)
    feed.write('<!doctype html>')
    feed.end()
    await assert.rejects(opened, { code: 'AUTH_EXPIRED' })
    await flush()
    assert.equal(FakeXhr.made.length, 1)
  } finally {
    ;(globalThis as any).XMLHttpRequest = realXhr
  }
})

test('a feed the gateway refuses fails the connect', async () => {
  const realXhr = (globalThis as any).XMLHttpRequest
  ;(globalThis as any).XMLHttpRequest = FakeXhr
  FakeXhr.made = []
  try {
    const link = new client.GatewayClient('d1', 'https://gw.test')
    const opened = link.connect()
    await flush()
    FakeXhr.made[0].answer(503)
    FakeXhr.made[0].end()
    await assert.rejects(opened, { code: 'COMPUTER_OFFLINE' })
  } finally {
    ;(globalThis as any).XMLHttpRequest = realXhr
  }
})
