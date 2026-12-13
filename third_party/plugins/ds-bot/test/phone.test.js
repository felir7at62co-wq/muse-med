import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { apply } from '../index.js'
import { RelayTransport, RpcClient, SecureTransport, deviceIdFor, generateKeyPair, parsePairingUri, randomToken } from '../link.js'
// Muse vendors the plugin only. An integration run may point to upstream's local relay fixture.
const relaySource = process.env.DS_BOT_TEST_RELAY
const relay = relaySource === undefined
  ? await import('../../link/server/server.ts').catch(() => null)
  : await import(pathToFileURL(relaySource).href)
const NO_RELAY = relay === null && 'upstream relay server sources are not vendored'
import { fakeContext } from './fake-ctx.js'
import { remoteState } from '../src/host/phone.js'
import { DEFAULT_SERVER } from '../src/host/phone.js'

const TEAM = {
  version: 1,
  mainBotIds: ['m1'],
  revision: 1,
  bots: { m1: { id: 'm1', sessionId: 'm1', name: 'Chief', role: 'Chief of Staff', instructions: '', createdAt: 1 } },
  rooms: {},
  exchanges: [],
  exchangeTurns: {},
  questions: {},
}

const server = relay === null ? null : await relay.startRelayServer()
after(() => server?.close())

function open(home) {
  const ctx = fakeContext()
  ctx.workspaceRegistry = { get: () => undefined }
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = (route) => { ctx.route = route; return register(route) }
  apply(ctx, { home, github: false })
  const call = async (endpoint, payload) => (await (await ctx.route.fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint, payload }) }))).json())
  return { ctx, call }
}

async function until(read, check) {
  for (let tries = 0; tries < 200; tries += 1) {
    const value = await read()
    if (check(value)) return value
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error('timed out')
}

function phone(offer, hello, keys = generateKeyPair(), token = randomToken()) {
  const self = { deviceId: deviceIdFor(keys.publicKey), ...keys }
  const relay = new RelayTransport(offer.server, { deviceId: self.deviceId, identityKey: self.publicKey, accessToken: token, targetDeviceId: offer.hostDeviceId })
  const secure = new SecureTransport(relay, self, { deviceId: offer.hostDeviceId, identityKey: offer.hostKey }, { hello })
  const client = new RpcClient(secure, 5_000)
  after(() => client.close())
  return { client, keys, token }
}

test('a phone pairs with the QR code and calls the same endpoints as the window', { skip: NO_RELAY }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'dsb-phone-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  let desk = open(home)
  t.after(async () => { await desk.ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) })

  const first = await desk.call('state', {})
  assert.deepEqual(first.value.phone, { server: DEFAULT_SERVER, on: false, status: 'off', phones: [], pairing: null })
  assert.equal((await desk.call('phone-set', { server: 'http://relay.test' })).error.code, 'bot/invalid')
  assert.equal((await desk.call('phone-pair', {})).ok, false)

  await desk.call('phone-set', { server: server.url, on: true })
  await until(() => desk.call('state', {}), state => state.value.phone.status === 'online')
  if (process.platform !== 'win32') assert.equal(statSync(join(home, 'phone.json')).mode & 0o777, 0o600)

  const paired = await desk.call('phone-pair', {})
  const offer = parsePairingUri(paired.value.pairing.uri)
  const link = phone(offer, { pairingCode: offer.code, name: 'Pixel' })
  await link.client.connect()
  const state = await link.client.rpc('bot', { endpoint: 'state', payload: {} })
  assert.equal(state.ok, true)
  assert.deepEqual(state.value.bots.map(bot => bot.name), ['Chief'])
  const [requestApproval] = desk.ctx.listeners.get('approval/request')
  const charge = requestApproval({
    agent: desk.ctx.scopeAgent('m1'), toolName: 'image_generate', reason: 'Generate an image',
    money: true, signal: new AbortController().signal,
  }, () => new Promise(() => {}))
  const owner = await desk.call('state', {})
  const money = owner.value.work.approvals.find(approval => approval.money === true)
  assert.ok(money)
  assert.ok(owner.value.inbox.items.some(item => item.ref === money.id))
  const pairedState = await link.client.rpc('bot', { endpoint: 'state', payload: {} })
  assert.ok(!pairedState.value.work.approvals.some(approval => approval.id === money.id))
  assert.ok(!pairedState.value.inbox.items.some(item => item.ref === money.id))
  assert.equal((await link.client.rpc('bot', {
    endpoint: 'approval-answer', payload: { id: money.id, choice: 'allow' },
  })).error.code, 'bot/refused')
  assert.equal((await desk.call('approval-answer', { id: money.id, choice: 'reject' })).ok, true)
  assert.equal(await charge, 'rejected')

  const refused = await link.client.rpc('bot', { endpoint: 'phone-pair', payload: {} })
  assert.equal(refused.error.code, 'bot/refused')

  const listed = (await desk.call('state', {})).value.phone
  assert.equal(listed.pairing, null)
  assert.deepEqual(listed.phones.map(entry => [entry.name, entry.connected]), [['Pixel', true]])
  await link.client.close()

  // The computer keeps its identity across restarts, so the phone comes back without a code.
  await desk.ctx.dispose()
  desk = open(home)
  await until(() => desk.call('state', {}), next => next.value.phone.status === 'online')
  const again = phone(offer, {}, link.keys, link.token)
  await again.client.connect()
  assert.equal((await again.client.rpc('bot', { endpoint: 'state', payload: {} })).ok, true)

  const closed = new Promise(resolve => again.client.onClose(resolve))
  const removed = await desk.call('phone-remove', { id: listed.phones[0].id })
  assert.deepEqual(removed.value.phones, [])
  await closed
  await assert.rejects(phone(offer, {}, link.keys, link.token).client.connect(), { code: 'NOT_PAIRED' })

  await desk.call('phone-set', { on: false })
  assert.equal((await desk.call('state', {})).value.phone.status, 'off')
})

test('a phone write that moved the team carries the new state in its reply', { skip: NO_RELAY }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'dsb-phone-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  const desk = open(home)
  t.after(async () => { await desk.ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) })

  await desk.call('phone-set', { server: server.url, on: true })
  await until(() => desk.call('state', {}), state => state.value.phone.status === 'online')
  const paired = await desk.call('phone-pair', {})
  const offer = parsePairingUri(paired.value.pairing.uri)
  const link = phone(offer, { pairingCode: offer.code, name: 'Pixel' })
  await link.client.connect()

  const before = (await link.client.rpc('bot', { endpoint: 'state', payload: {} })).value.revision

  // The write reply doubles as the `state` answer the phone would have asked for.
  const written = await link.client.rpc('bot', { endpoint: 'update-bot', payload: { id: 'm1', color: '#112233' }, state: { since: before, avatars: 'ref' } })
  assert.equal(written.ok, true)
  assert.equal(written.state.revision, before + 1)
  assert.equal(written.state.bots.find(bot => bot.id === 'm1').color, '#112233')

  // A read with `state` attached carries none: the revision never moved.
  const read = await link.client.rpc('bot', { endpoint: 'models', payload: {}, state: { since: before } })
  assert.equal(read.ok, true)
  assert.equal(read.state, undefined)

  // A rejected write stays a failure and carries no state.
  const failed = await link.client.rpc('bot', { endpoint: 'update-bot', payload: { id: 'ghost', color: '#112233' }, state: { since: before } })
  assert.equal(failed.ok, false)
  assert.equal(failed.state, undefined)

  await link.client.close()
})

test('a bare Server host means the link path; a dead Server shows why', { skip: NO_RELAY }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'dsb-phone-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  const desk = open(home)
  t.after(async () => { await desk.ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) })

  // Bare host: the link path is implied.
  const bare = server.url.replace(/\/v1\/link$/, '')
  await desk.call('phone-set', { server: bare, on: true })
  assert.equal((await desk.call('state', {})).value.phone.server, server.url)
  await until(() => desk.call('state', {}), state => state.value.phone.status === 'online')

  // An explicit path is kept as typed. The dead Server is a closed local port, so the
  // refusal is immediate wherever the test runs (a public name may hang on DNS or TCP).
  await desk.call('phone-set', { server: 'ws://127.0.0.1:1/some-path' })
  assert.equal((await desk.call('state', {})).value.phone.server, 'ws://127.0.0.1:1/some-path')
  const state = await until(() => desk.call('state', {}), next => next.value.phone.status === 'offline')
  assert.equal(typeof state.value.phone.error, 'string')

  // Turned off and cleared, the address falls back to the DS Bot relay (off, so nothing dials it).
  await desk.call('phone-set', { on: false })
  await desk.call('phone-set', { server: '' })
  assert.equal((await desk.call('state', {})).value.phone.server, DEFAULT_SERVER)
})

// Muse: a money card is answered only in the owner's own Muse (approvals.js), never from a paired phone or browser.
test('a paired device never gets a money card', () => {
  const state = { work: { approvals: [{ id: 'ask', botId: 'b1' }, { id: 'pay', botId: 'b1', money: true }] } }
  assert.deepEqual(remoteState(state).work.approvals.map(entry => entry.id), ['ask'])
  assert.deepEqual(remoteState(state, { browser: true }).work.approvals.map(entry => entry.id), ['ask'])
})

test('paired phones and browsers cannot opt into IM-only Antigravity artifacts (#2405)', { skip: NO_RELAY }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dsb-phone-artifacts-'))
  const home = join(root, 'data')
  const artifactDir = join(root, '.gemini', 'antigravity-cli', 'brain', 'turn')
  mkdirSync(home)
  mkdirSync(artifactDir, { recursive: true })
  writeFileSync(join(artifactDir, 'plot.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  writeFileSync(join(home, 'state.json'), JSON.stringify({
    ...TEAM,
    bots: { m1: { ...TEAM.bots.m1, model: 'local-antigravity/default' } },
  }))
  const desk = open(home)
  const homeKey = process.platform === 'win32' ? 'USERPROFILE' : 'HOME'
  const previousHome = process.env[homeKey]
  process.env[homeKey] = root
  t.after(async () => {
    if (previousHome === undefined) delete process.env[homeKey]
    else process.env[homeKey] = previousHome
    await desk.ctx.dispose()
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  })

  await desk.call('phone-set', { server: server.url, on: true })
  await until(() => desk.call('state', {}), state => state.value.phone.status === 'online')
  for (const key of ['uri', 'browserUri']) {
    const paired = await desk.call('phone-pair', {})
    const offer = parsePairingUri(paired.value.pairing[key])
    const { client } = phone(offer, { pairingCode: offer.code })
    await client.connect()
    const result = await client.rpc('bot', {
      endpoint: 'markdown-image',
      payload: { sessionId: 'm1', path: '~/.gemini/antigravity-cli/brain/turn/plot.png', allowAgentArtifacts: true },
    })
    assert.equal(result.error?.code, 'bot/forbidden', `${key}: ${result.error?.message}`)
    assert.equal(result.error?.message, 'Image outside workspace', key)
    await client.close()
  }
})
