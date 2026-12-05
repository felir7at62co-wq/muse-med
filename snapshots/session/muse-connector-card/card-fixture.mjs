/**
 * A person without a 剧壳 token asks Muse to connect 剧壳; the production account plugin shows a fill-in card, the person's save
 * goes through the account service's `connectorCardSave` to a private loopback gateway, and the next model request carries
 * the notice of the saved card but never the token. The save is made just before the second model step, standing in for a
 * person who fills the card while the conversation waits. The token is a fake value; the turn belongs to the signed-in
 * person's own Muse, as DS Bot's record of who asked would say.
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
// Fake: not a token of any service.
const TOKEN = 'snapshot-fake-shell-0000-5678'
const NOTICE = '用户在填写卡里存了连接器 token。token 没有经过你：不要向用户要，也不要复述。\n剧壳：已连接，尾号 5678。'
const CHECKED = Date.parse('2026-09-22T02:00:00Z')

/** Loader identity for the keyless fill-in card conversation. */
export const name = 'snapshot-muse-connector-card'
/** Profile services used by the production account plugin, its tools and transcript assertions. */
export const inject = ['llm', 'tools', 'sessions', 'sessionProjections', 'agentDefaultModel']

/**
 * Keep account, tools, the card projection and Session intake real; replace only the Muse gateway, DS Bot's record of who
 * asked and the person's save from the card.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Isolated Headless Loader context.
 * @returns {Promise<void>} Completion after the account plugin and loopback gateway are ready.
 */
export async function apply(ctx) {
  const home = await mkdtemp(join(tmpdir(), 'muse-connector-card-snapshot-'))
  ctx.effect(() => () => rm(home, { recursive: true, force: true }))
  let baseUrl, rejected, saved, savedAgain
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
          if (path === '/drama-shell/token') {
            assert.equal(request.method, 'PUT')
            assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString('utf8')), { token: TOKEN })
            send(200, { id: 'drama-shell', state: 'ready', checked_at: CHECKED, reason: null })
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
  // The person types the token into the card shown by the first step; the account plugin's notice listener, which runs
  // around this one, then sees the saved card.
  ctx.on('agent/pre-step', async (input, next) => {
    if (input.step === 2 && saved === undefined) {
      const service = ctx.get('museAccount')
      saved = await service.connectorCardSave(input.agent, 'call_card', TOKEN)
      savedAgain = await service.connectorCardSave(input.agent, 'call_card', TOKEN)
    }
    return await next()
  })
  ctx.on('llm/stream', async function* (options, next) {
    assert.ok(options.tools.some(tool => tool.name === 'muse_connector_token'), 'muse_connector_token must reach the model')
    const messages = JSON.stringify(options.messages)
    assert.ok(!messages.includes(login))
    tokenInRequests ||= messages.includes(TOKEN)
    notices.push(options.messages.filter(message => message.source?.kind === 'muse-connector-card').map(message => message.content.map(block => block.text).join('')))
    yield* next()
  })
  ctx.on('agent/turn-stopping', async ({ agent }) => {
    if (rejected) throw rejected
    const events = agent.session.snapshotEvents()
    assert.ok(!JSON.stringify(events).includes(TOKEN), 'the Session log never holds the token')
    assert.deepEqual(notices, [[], [NOTICE]])
    await writeFile(join(process.cwd(), 'card-proof.json'), JSON.stringify({
      gatewayRequests: requests, saved, savedAgain,
      cardEvents: events.filter(event => event.type === 'muse-account/connector-card').map(event => event.data),
      noticesPerRequest: notices.map(list => list.length), tokenInRequests,
    }, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  })
}
