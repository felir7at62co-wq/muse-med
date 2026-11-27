// Muse: request_secret for a connection's own key. The card is the Bot's secure card; the value goes from the
// page to the connection's plugin, so nothing here ever holds one, and the Bot hears only that it was saved.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { connectionRequestName, KEY_CONNECTIONS, SECRET_NAME } from '../src/host/secrets.js'
import { fakeContext } from './fake-ctx.js'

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
  const held = { configured: false, asked: [] }
  const jubianToken = new Proxy({ describe: async () => ({ configured: held.configured, writable: true }) }, {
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

test('a card asks for a connection\'s key, the Bot hears only that it was saved, and no value is kept here', async (t) => {
  const bench = start()
  t.after(bench.stop)
  const definition = bench.rt.teamTools.find(d => d.name === 'request_secret')
  assert.match(definition.description, /Connections: jubian \(the Jubian token\)\./)
  // The tool layer holds a call to the connections listed: another name never reaches the card.
  assert.ok(JSON.stringify(definition.parameters).includes('"enum":["jubian"]'))

  const asked = await bench.tool({ connection: 'jubian', purpose: '出图要用' }, 'b2')
  assert.equal(asked.concluded, true)
  assert.match(asked.text, /card asking the user for the Jubian token is on screen/)
  const [request] = (await bench.requests()).b2
  assert.deepEqual({ kind: request.kind, connection: request.connection, name: request.name, status: request.status, purpose: request.purpose },
    { kind: 'connection', connection: 'jubian', name: 'connection:jubian', status: 'pending', purpose: '出图要用' })

  // The Bot's own key store takes nothing from this card.
  const value = fresh()
  assert.match((await bench.call('secret-set', { requestId: request.id, value })).error.message, /saves its key to the connection/)
  assert.match((await bench.call('secret-allow', { requestId: request.id })).error.message, /saves its key to the connection/)
  assert.equal(existsSync(join(bench.home, 'secrets.json')) && readFileSync(join(bench.home, 'secrets.json'), 'utf8').includes(value), false)
  assert.ok(!readFileSync(join(bench.home, 'state.json'), 'utf8').includes(value))

  // The page says it saved the key, and the connection holds none: the Bot is told nothing, and the card stays.
  assert.match((await bench.call('secret-connection-saved', { requestId: request.id })).error.message, /Jubian holds no key yet/)
  assert.equal((await bench.requests()).b2[0].status, 'pending')
  assert.equal(bench.delivered.length, 0)

  bench.held.configured = true
  assert.equal((await bench.call('secret-connection-saved', { requestId: request.id })).ok, true)
  const settled = (await bench.requests()).b2[0]
  assert.equal(settled.status, 'saved')
  assert.equal(settled.scope, undefined)
  const note = bench.delivered.at(-1)
  assert.equal(note.sessionId, 'b2')
  assert.equal(note.source.role, 'secret')
  assert.match(note.text, /The user saved the Jubian token in the card, and the Jubian connection holds it now\. You cannot see the value/)
  assert.match((await bench.call('secret-connection-saved', { requestId: request.id })).error.message, /already answered/)
  // The connection was only ever asked whether it holds a key.
  assert.deepEqual([...new Set(bench.held.asked)], ['describe'])
  // Nothing the Bot reads, and nothing kept here, holds the value the page was sent.
  assert.ok(!JSON.stringify(bench.delivered).includes(value))
  assert.ok(!asked.text.includes(value))
  assert.ok(!JSON.stringify(await bench.requests()).includes(value))
  assert.ok(!readFileSync(join(bench.home, 'state.json'), 'utf8').includes(value))
})

test('a connection that holds its key gets no card', async (t) => {
  const bench = start()
  t.after(bench.stop)
  bench.held.configured = true
  const asked = await bench.tool({ connection: 'jubian', purpose: 'x' }, 'b2')
  assert.equal(asked.concluded, false)
  assert.match(asked.text, /The Jubian connection already holds the Jubian token\. You cannot see the value\./)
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
  assert.match((await bench.tool({ purpose: 'x' }, 'b2')).text, /Give the key a `name`, or name a `connection` whose key you need \(jubian \(the Jubian token\)\)\./)
  const without = start({ connection: false })
  t.after(without.stop)
  const asked = await without.tool({ connection: 'jubian', purpose: 'x' }, 'b2')
  assert.equal(asked.concluded, false)
  assert.match(asked.text, /The Jubian connection is not part of this Muse/)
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
  assert.match(bench.delivered.at(-1).text, /The user canceled your request for the Jubian token\./)
  // A key card of the Bot's own is still canceled by name alone.
  await bench.tool({ name: 'DEMO_TOKEN', purpose: 'x' }, 'b2')
  await bench.tool({ connection: 'jubian', purpose: 'again' }, 'b2')
  await bench.tool({ name: 'DEMO_TOKEN', purpose: 'y' }, 'b2')
  assert.deepEqual((await bench.requests()).b2.filter(entry => entry.status === 'pending').map(entry => entry.name).sort(), ['DEMO_TOKEN', 'connection:jubian'])
})
