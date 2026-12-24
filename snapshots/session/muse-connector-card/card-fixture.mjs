/**
 * Replay the retired connector-card action against an authenticated, save-enabled host.
 * The historical model script still claims success. Verify the actual refusal, Session
 * and empty gateway log independently of that recorded prose.
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyLoopbackServerEffect } from '../loopback-fixture-server.mjs'
import { importSnapshotModule } from '../muse-fixture-import.mjs'

const account = await importSnapshotModule(new URL('../../../packages/host/muse-account/src/index.ts', import.meta.url),
  new URL('../../../packages/host/muse-account/lib/index.js', import.meta.url))
const { writeMuseSession } = await importSnapshotModule(new URL('../../../packages/host/muse-account/src/session.ts', import.meta.url),
  new URL('../../../packages/host/muse-account/lib/types/session.js', import.meta.url))
const login = 'snapshot-only-card-save-login'.padEnd(43, 'x')
const cookie = `__Host-muse=${login}`
const username = 'card-save-fixture'
const historicalToken = 'snapshot-fake-shell-0000-5678'

/** Preserve the historical owner name so the same input exercises the refusal. */
export const name = 'snapshot-muse-connector-card'
/** Profile services used by the production account plugin, its tools and transcript assertions. */
export const inject = ['llm', 'tools', 'sessions', 'sessionProjections', 'agentDefaultModel']

/**
 * Keep the account and tool services real. The isolated gateway rejects all connector
 * requests, even when the requesting person is the authenticated owner.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Isolated Headless Loader context.
 * @returns {Promise<void>} Completion after the account plugin and loopback gateway are ready.
 */
export async function apply(ctx) {
  const home = await mkdtemp(join(tmpdir(), 'muse-connector-card-snapshot-'))
  ctx.effect(() => () => rm(home, { recursive: true, force: true }))
  let baseUrl, rejected
  const requests = []
  const notices = []
  let tokenInRequests = false
  await applyLoopbackServerEffect(ctx, { label: 'snapshot-muse-connector-card', onCleanup() {},
    onListening: address => { baseUrl = `http://127.0.0.1:${address.port}` },
    requestListener: (request, response) => {
      const send = (status, value) => {
        response.writeHead(status, { 'content-type': 'application/json' })
        response.end(JSON.stringify(value))
      }
      request.resume()
      request.on('end', () => {
        try {
          const url = new URL(request.url ?? '/', baseUrl)
          if (url.pathname === '/api/desktop-models/providers') { send(200, { providers: [] }); return }
          if (url.pathname === '/api/muse.account') { send(200, { username }); return }
          if (url.pathname === '/api/muse.activity') { response.writeHead(204); response.end(); return }
          assert.ok(url.pathname.startsWith('/api/muse/connectors/'), `Unexpected gateway request ${request.url}`)
          assert.equal(request.headers.cookie, cookie)
          assert.equal(request.headers.origin, baseUrl)
          assert.equal(request.headers.authorization, undefined)
          const path = url.pathname.slice('/api/muse/connectors'.length)
          requests.push(`${request.method} ${path}`)
          throw Error(`Unexpected gateway request: ${request.method} ${request.url}`)
        } catch (error) {
          rejected = error
          if (!response.headersSent) send(500, { code: 'fixture_mismatch', reason: '夹具不认识这个请求' })
          else response.end()
        }
      })
    },
  })
  await writeMuseSession(join(home, 'session.json'), { baseUrl, username, cookie })
  // DS Bot's record of who asked: every turn here is the signed-in person's own typing in this Muse.
  ctx.provide('museSpend', { ask: async () => ({ go: true }), whoAsked: exec => exec.agent === undefined ? 'elsewhere' : 'owner' })
  await ctx.plugin(account, account.Config({ baseUrl, accountHome: home, connectors: true, connectorTokenSave: 'own-session' })).await()
  const service = ctx.get('museAccount')
  assert.ok(service)
  assert.equal(service.connectorCardSave, undefined)
  ctx.on('llm/stream', async function* (options, next) {
    const tool = options.tools.find(tool => tool.name === 'muse_connector_token')
    assert.ok(tool, 'The save-enabled host must still offer its credential tool')
    assert.deepEqual(tool.parameters.properties.action.enum, ['save'])
    const messages = JSON.stringify(options.messages)
    assert.ok(!messages.includes(login))
    tokenInRequests ||= messages.includes(historicalToken)
    notices.push(options.messages.filter(message => message.source?.kind === 'muse-connector-card').map(message => message.content.map(block => block.text).join('')))
    yield* next()
  })
  ctx.on('agent/turn-stopping', async ({ agent }) => {
    if (rejected) throw rejected
    const events = agent.session.snapshotEvents()
    const calls = events.filter(event => event.type === 'tool/call')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].data.name, 'muse_connector_token')
    assert.deepEqual(JSON.parse(calls[0].data.arguments), { action: 'card', connector: 'drama-shell' })
    const results = events.filter(event => event.type === 'tool/result')
    assert.equal(results.length, 1)
    const { message, meta, error } = results[0].data
    assert.equal(message.toolCallId, 'call_card')
    assert.equal(message.isError, true)
    assert.equal(error?.code, 'INVALID_ARGS')
    assert.match(message.content[0].text, /"action".*"save"/)
    assert.equal(meta, undefined)
    const cardEvents = events.filter(event => event.type === 'muse-account/connector-card').map(event => event.data)
    assert.deepEqual(cardEvents, [])
    assert.deepEqual(requests, [])
    assert.deepEqual(notices, [[], []])
    assert.equal(tokenInRequests, false)
    const logged = JSON.stringify(events)
    assert.ok(!logged.includes(historicalToken) && !logged.includes(login))
    await writeFile(join(process.cwd(), 'card-proof.json'), JSON.stringify({
      gatewayRequests: requests, rejected: message.isError, cardEvents,
      noticesPerRequest: notices.map(list => list.length), tokenInRequests,
    }, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  })
}
