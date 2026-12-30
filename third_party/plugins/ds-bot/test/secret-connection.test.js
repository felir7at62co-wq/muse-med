// The built-in Jubian editor is the sole entry point. The Bot can ask for a status check.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { connectionRequestName, KEY_CONNECTIONS, SECRET_NAME } from '../src/host/secrets.js'
import { fakeContext } from './fake-ctx.js'
import { isComputerOnlyEndpoint, isTeamEndpoint } from '../src/shared/remote-endpoints.js'
import { inboxSummary } from '../src/client/inbox-text.js'

const fresh = () => `t-${randomBytes(12).toString('hex')}`
const TEAM = {
  version: 1, mainBotIds: ['m1'], revision: 1,
  bots: {
    m1: { id: 'm1', sessionId: 'm1', name: 'Chief', role: 'Chief of Staff', lab: 'deepseek', instructions: '', createdAt: 1 },
    b2: { id: 'b2', sessionId: 'b2', name: 'Writer', role: '写作', lab: 'kimi', instructions: '', createdAt: 2 },
  },
  rooms: { r1: { id: 'r1', name: 'Team', named: true, members: ['m1', 'b2'], admin: 'm1', mode: 'everyone', notice: '', sessions: { b2: 'g-b2' }, log: [] } },
  exchanges: [], exchangeTurns: {}, questions: {},
}

// The connection as its plugin offers it to the Host: it says whether a key is there, and nothing else is asked of it.
function start({ connection = true } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-secret-connection-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  const held = { state: 'missing', owner: fresh(), asked: [] }
  const jubianToken = new Proxy({ officialStatus: async () => {
    if (held.failure) throw held.failure
    return { state: held.state, owner: held.owner, selected: held.selected }
  } }, {
    get(target, name) { held.asked.push(String(name)); return target[name] },
  })
  const shellEnv = { register: () => () => {} }
  const ctx = fakeContext({ services: { shellEnv, ...(connection ? { jubianToken } : {}) } })
  const delivered = []
  ctx.sessionController = {
    resolveAgent: async sessionId => ({ agent: { session: {}, followup: message => delivered.push({ sessionId, text: message.content[0].text, source: message.source }) } }),
  }
  ctx.sessions = { flush: async () => {} }
  ctx.workspaceRegistry = { archiveSession: async () => {} }
  let route
  ctx.connection.fetch.register = (options) => { route = options; return () => {} }
  const rt = createRuntime(ctx, { home })
  const call = async (endpoint, payload) => (await route.fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint, payload }) }))).json()
  const tool = (args, agentId) => {
    let concluded = false
    const exec = { agent: { id: agentId }, callId: `call-${agentId}`, concludeTurn: () => { concluded = true } }
    return rt.teamTools.find(d => d.name === 'request_secret').execute(args, exec).then(text => ({ text, concluded }))
  }
  const requests = async () => (await call('state', {})).value.secretRequests
  const stop = async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) }
  return { rt, home, held, call, tool, requests, delivered, stop }
}

test('the tool says which connections take a key, and a connection card can never be taken for a key of the same name', () => {
  assert.deepEqual(Object.keys(KEY_CONNECTIONS), ['jubian'])
  for (const id of Object.keys(KEY_CONNECTIONS)) assert.ok(!SECRET_NAME.test(connectionRequestName(id)))
})

test('a card points to Settings and only a saved key under the same Muse login resolves it', async (t) => {
  const bench = start()
  t.after(bench.stop)
  const definition = bench.rt.teamTools.find(d => d.name === 'request_secret')
  assert.match(definition.description, /Connections: jubian \(the Jubian API key\)\./)
  assert.ok(isComputerOnlyEndpoint('secret-connection-saved'))
  assert.ok(!isTeamEndpoint('secret-connection-saved'))
  // The tool layer holds a call to the connections listed: another name never reaches the card.
  assert.ok(JSON.stringify(definition.parameters).includes('"enum":["jubian"]'))

  const asked = await bench.tool({ connection: 'jubian', purpose: '出图要用' }, 'b2')
  assert.equal(asked.concluded, true)
  assert.match(asked.text, /card opens Settings → Jubian for the Jubian API key/)
  const [request] = (await bench.requests()).b2
  assert.deepEqual({ kind: request.kind, connection: request.connection, name: request.name, status: request.status, purpose: request.purpose },
    { kind: 'connection', connection: 'jubian', name: 'connection:jubian', status: 'pending', purpose: '出图要用' })

  // The Bot's own key store takes nothing from this card.
  const value = fresh()
  assert.match((await bench.call('secret-set', { requestId: request.id, value })).error.message, /Settings → Jubian/)
  assert.match((await bench.call('secret-allow', { requestId: request.id })).error.message, /Settings → Jubian/)
  assert.equal(inboxSummary({ kind: 'secret', text: request.name }, key => key), 'Open Jubian settings')
  assert.ok(!JSON.stringify(request).includes(bench.held.owner))
  assert.ok(!readFileSync(join(bench.home, 'state.json'), 'utf8').includes(bench.held.owner))
  assert.equal(existsSync(join(bench.home, 'secrets.json')) && readFileSync(join(bench.home, 'secrets.json'), 'utf8').includes(value), false)
  assert.ok(!readFileSync(join(bench.home, 'state.json'), 'utf8').includes(value))

  // The page says it saved the key, and the connection holds none: the Bot is told nothing, and the card stays.
  bench.held.selected = true // Cleared records are still selected.
  assert.equal((await bench.call('secret-connection-saved', { requestId: request.id })).error.code, 'bot/jubian-missing')
  assert.equal((await bench.requests()).b2[0].status, 'pending')
  assert.equal(bench.delivered.length, 0)

  bench.held.state = 'configured'
  assert.equal((await bench.call('secret-connection-saved', { requestId: request.id })).ok, true)
  const settled = (await bench.requests()).b2[0]
  assert.equal(settled.status, 'saved')
  assert.equal(settled.scope, undefined)
  const note = bench.delivered.at(-1)
  assert.equal(note.sessionId, 'b2')
  assert.equal(note.source.role, 'secret')
  assert.match(note.text, /Jubian API key is saved in Settings.*jubian_official.*neither access nor approval/)
  assert.match((await bench.call('secret-connection-saved', { requestId: request.id })).error.message, /already answered/)
  // The connection was only ever asked whether it holds a key.
  assert.deepEqual([...new Set(bench.held.asked)], ['officialStatus'])
  // Nothing the Bot reads, and nothing kept here, holds the value the page was sent.
  assert.ok(!JSON.stringify(bench.delivered).includes(value))
  assert.ok(!JSON.stringify(bench.delivered).includes(bench.held.owner))
  assert.ok(!asked.text.includes(value))
  assert.ok(!JSON.stringify(await bench.requests()).includes(value))
  assert.ok(!readFileSync(join(bench.home, 'state.json'), 'utf8').includes(value))
})

test('a connection that holds its key gets no card', async (t) => {
  const bench = start()
  t.after(bench.stop)
  bench.held.state = 'configured'
  const asked = await bench.tool({ connection: 'jubian', purpose: 'x' }, 'b2')
  assert.equal(asked.concluded, false)
  assert.match(asked.text, /The Jubian connection already holds the Jubian API key\. Only local storage was checked\./)
  bench.held.state = 'verified'
  assert.equal((await bench.tool({ connection: 'jubian', purpose: 'x' }, 'b2')).concluded, false)
  assert.deepEqual((await bench.requests()).b2 ?? [], [])
  // Where no card may be shown, nothing is said of whether the connection holds a key.
  const group = await bench.tool({ connection: 'jubian', purpose: 'x' }, 'g-b2')
  assert.doesNotMatch(group.text, /already holds/)
})

test('the Bot\'s words on the card are one short plain line', async (t) => {
  const bench = start()
  t.after(bench.stop)
  await bench.tool({ connection: 'jubian', purpose: `出图\u202e要用\n\u0007${'字'.repeat(200)}` }, 'b2')
  const [request] = (await bench.requests()).b2
  assert.equal(request.purpose, `出图 要用 ${'字'.repeat(114)}`)
})

test('an unknown connection, one this Muse is without, and a call that names neither get a line and no card', async (t) => {
  const bench = start()
  t.after(bench.stop)
  for (const connection of ['github', '__proto__']) await assert.rejects(bench.tool({ connection, purpose: 'x' }, 'b2'), /"connection" must be one of \["jubian"\]/)
  assert.match((await bench.tool({ purpose: 'x' }, 'b2')).text, /jubian \(the Jubian API key\)/)
  const without = start({ connection: false })
  t.after(without.stop)
  const asked = await without.tool({ connection: 'jubian', purpose: 'x' }, 'b2')
  assert.equal(asked.concluded, false)
  assert.match(asked.text, /official Jubian MCP is unavailable/)
  assert.deepEqual((await bench.requests()).b2 ?? [], [])
})

test('the card shows in the Bot\'s own chat only, and a new one replaces the one still open', async (t) => {
  const bench = start()
  t.after(bench.stop)
  const group = await bench.tool({ connection: 'jubian', purpose: 'x' }, 'g-b2')
  assert.equal(group.concluded, false)
  assert.match(group.text, /only work in your own chat/)
  await bench.tool({ connection: 'jubian', purpose: 'first' }, 'b2')
  await bench.tool({ connection: 'jubian', purpose: 'second' }, 'b2')
  assert.deepEqual((await bench.requests()).b2.map(request => [request.purpose, request.status]), [['first', 'canceled'], ['second', 'pending']])
})

test('closing the card tells the Bot which key, and a key the user saves under any name leaves the card as it is', async (t) => {
  const bench = start()
  t.after(bench.stop)
  await bench.tool({ connection: 'jubian', purpose: 'x' }, 'b2')
  const [request] = (await bench.requests()).b2
  for (const name of ['JUBIAN', 'CONNECTION_JUBIAN']) assert.equal((await bench.call('secret-set', { name, value: fresh(), scope: 'all' })).ok, true)
  assert.equal((await bench.requests()).b2[0].status, 'pending')
  assert.equal((await bench.call('secret-cancel', { requestId: request.id })).ok, true)
  assert.match(bench.delivered.at(-1).text, /The user canceled your request for the Jubian API key\./)
  // A key card of the Bot's own is still canceled by name alone.
  await bench.tool({ name: 'DEMO_TOKEN', purpose: 'x' }, 'b2')
  await bench.tool({ connection: 'jubian', purpose: 'again' }, 'b2')
  await bench.tool({ name: 'DEMO_TOKEN', purpose: 'y' }, 'b2')
  assert.deepEqual((await bench.requests()).b2.filter(entry => entry.status === 'pending').map(entry => entry.name).sort(), ['DEMO_TOKEN', 'connection:jubian'])
})

test('missing login, missing owner, unavailable service and server errors never offer a shell key or expose details', async (t) => {
  const bench = start()
  t.after(bench.stop)
  const ask = () => bench.tool({ connection: 'jubian', purpose: 'x' }, 'b2')
  bench.held.state = 'signed-out'
  assert.match((await ask()).text, /sign in to Muse.*Settings → Jubian/)
  bench.held.state = 'disabled'
  assert.match((await ask()).text, /MCP is unavailable/)
  bench.held.owner = ''
  for (const state of ['missing', 'configured', 'verified', 'unavailable', 'other']) {
    bench.held.state = state
    assert.match((await ask()).text, /status is unavailable/)
  }
  bench.held.failure = new Error('synthetic-private-detail')
  assert.doesNotMatch((await ask()).text, /synthetic-private-detail/)
  assert.deepEqual((await bench.requests()).b2 ?? [], [])
  assert.deepEqual([...new Set(bench.held.asked)], ['officialStatus'])
})

test('Jubian API key names and previous environment aliases stay out of the generic secret store', async (t) => {
  const bench = start()
  t.after(bench.stop)
  for (const name of ['JUBIAN_API_KEY', 'JUBIAN_TOKEN', 'JUBIANAI_ADMIN_TOKEN', 'JUBIAN_MCP_KEY', '$DSH_SECRET_JUBIAN_KEY', 'jubian-api-key', 'JUBIAN_MCP_APIKEY', 'JUBIANAI_ACCESS_TOKEN']) {
    const response = await bench.tool({ name, purpose: 'project' }, 'b2')
    assert.match(response.text, /Settings → Jubian/)
    assert.doesNotMatch(response.text, /DSH_SECRET/)
    const req = (await bench.requests()).b2.at(-1)
    assert.equal(req.kind, 'connection')
    assert.equal(req.connection, 'jubian')
  }
  assert.equal(existsSync(join(bench.home, 'secrets.json')), false)
  await bench.tool({ name: 'ANOTHER_API_KEY', purpose: 'other' }, 'b2')
  assert.equal((await bench.requests()).b2.at(-1).kind, 'fill')
})

test('changing login or replaying an old card cannot confirm a different account’s key', async (t) => {
  const bench = start()
  t.after(bench.stop)
  await bench.tool({ connection: 'jubian', purpose: 'project' }, 'b2')
  const request = bench.rt.state.secretRequests.b2[0]
  const confirm = () => bench.call('secret-connection-saved', { requestId: request.id })
  bench.held.owner = fresh()
  bench.held.state = 'configured'
  assert.equal((await confirm()).error.code, 'bot/jubian-expired')
  delete request.loginBinding
  assert.equal((await confirm()).error.code, 'bot/jubian-expired')
  bench.held.failure = new Error('synthetic-private-detail')
  const result = await confirm()
  assert.equal(result.error.code, 'bot/jubian-unavailable')
  assert.ok(!JSON.stringify(result).includes('synthetic-private-detail'))
  assert.equal(request.status, 'pending')
  assert.equal(bench.delivered.length, 0)
})

test('a failed acknowledgement save leaves the card pending and sends no completion', async (t) => {
  const bench = start()
  t.after(bench.stop)
  await bench.tool({ connection: 'jubian', purpose: 'project' }, 'b2')
  const [request] = (await bench.requests()).b2
  bench.held.state = 'configured'
  const save = bench.rt.save
  bench.rt.save = async () => { throw new Error('test-only storage failure') }
  try {
    const result = await bench.call('secret-connection-saved', { requestId: request.id })
    assert.equal(result.error.code, 'bot/jubian-unavailable')
  } finally { bench.rt.save = save }
  assert.equal((await bench.requests()).b2[0].status, 'pending')
  assert.equal(bench.delivered.length, 0)
})
