/**
 * A person sends their 消耗 token in the conversation; the production account plugin stores it through a private loopback gateway,
 * hides it from every later model request, and the spend read that follows uses the stored token on the gateway. The token is a
 * fake value; the turn belongs to the signed-in person's own Muse, as DS Bot's record of who asked would say.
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
const login = 'snapshot-only-token-save-login'.padEnd(43, 'x')
const cookie = `__Host-muse=${login}`
const username = 'token-save-fixture'
// Fake: not a token of any service.
const TOKEN = 'snapshot-fake-nexus-0000-1234'
const PLACEHOLDER = '[消耗 token，尾号 1234，已从对话中隐去]'
const CHECKED = Date.parse('2026-09-22T02:00:00Z')

const row = (drama, type, [sphd, sphmp, sphgx, adq, jl]) => ({ drama, online: drama, type, total: sphd + sphmp + sphgx + adq + jl, sphd, sphmp, sphgx, adq, jl })
const DAY = [row('烟火里见真心', '自制剧', [170000, 160, 18000, 10, 330]), row('以二十年为期', '自制剧', [41000, 5100, 25400, 4050, 6900])]

/** Loader identity for the keyless token-save conversation. */
export const name = 'snapshot-muse-connector-token'
/** Profile services used by the production account plugin, its tools and transcript assertions. */
export const inject = ['llm', 'tools', 'sessions', 'sessionProjections', 'agentDefaultModel']

/**
 * Keep account, tools, masking and Session intake real; replace only the Muse gateway and DS Bot's record of who asked.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Isolated Headless Loader context.
 * @returns {Promise<void>} Completion after the account plugin and loopback gateway are ready.
 */
export async function apply(ctx) {
  const home = await mkdtemp(join(tmpdir(), 'muse-connector-token-snapshot-'))
  ctx.effect(() => () => rm(home, { recursive: true, force: true }))
  let baseUrl, rejected
  let stored = false
  const requests = []
  let requestCount = 0
  let laterRequestsHoldToken = false
  await applyLoopbackServerEffect(ctx, { label: 'snapshot-muse-connector-token', onCleanup() {},
    onListening: address => { baseUrl = `http://127.0.0.1:${address.port}` },
    requestListener: (request, response) => {
      const send = (status, value) => {
        response.writeHead(status, { 'content-type': 'application/json' })
        response.end(JSON.stringify(value))
      }
      const chunks = []
      request.on('data', chunk => { chunks.push(chunk) })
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
          if (path === '/nexus/token') {
            assert.equal(request.method, 'PUT')
            assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString('utf8')), { token: TOKEN })
            stored = true
            send(200, { id: 'nexus', state: 'ready', checked_at: CHECKED, reason: null })
            return
          }
          if (path === '/nexus/day') {
            assert.ok(stored, 'the spend read comes after the token is stored')
            const date = url.searchParams.get('date')
            assert.equal(date, '2026-09-21')
            const total = DAY.reduce((sum, item) => sum + item.total, 0)
            send(200, { date, rows: DAY, summary: { matches: true, detail_total: total, summary_total: total }, fetched_at: CHECKED, intraday: false, cached: false })
            return
          }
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
  ctx.on('llm/stream', async function* (options, next) {
    const names = options.tools.map(tool => tool.name)
    for (const tool of ['muse_connector_token', 'drama_spend_query']) assert.ok(names.includes(tool), `${tool} must reach the model`)
    const messages = JSON.stringify(options.messages)
    assert.ok(!messages.includes(login))
    requestCount += 1
    if (requestCount > 1) {
      laterRequestsHoldToken ||= messages.includes(TOKEN)
      assert.ok(messages.includes(PLACEHOLDER), 'later requests carry the placeholder')
    }
    yield* next()
  })
  ctx.on('agent/turn-stopping', async ({ agent }) => {
    if (rejected) throw rejected
    const events = agent.session.snapshotEvents()
    assert.deepEqual(events.filter(event => event.type === 'tool/call').map(event => event.data.name), ['muse_connector_token', 'drama_spend_query'])
    const masked = events.filter(event => event.type === 'muse-account/connector-token-masked').map(event => event.data.callId)
    assert.ok(!JSON.stringify(agent.session.deriveMessages()).includes(TOKEN))
    await writeFile(join(process.cwd(), 'token-proof.json'),
      JSON.stringify({ gatewayRequests: requests, maskedCalls: masked, tokenInLaterRequests: laterRequestsHoldToken }, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  })
}
