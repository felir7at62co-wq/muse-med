/** Discover and read a version-pinned company method through native MCP, then observe two distinct revocations. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createAgentAccessStore } from '../../../services/muse-accounts/agent-access.mjs'
import { createCompanyKnowledgeTools } from '../../../services/muse-accounts/company-knowledge-tools.mjs'
import { createGenMcp } from '../../../services/muse-accounts/gen-mcp.mjs'
import { openExport } from '../../../services/muse-console/export.mjs'
import { createKnowledgePages, docId, parseKnowledgeSources } from '../../../services/muse-console/knowledge-pages.mjs'
import { createOrganizationStore } from '../../../services/muse-console/org.mjs'
import { createPrices } from '../../../services/muse-console/prices.mjs'
import { contextOf, createConsole, STATE_SCHEMAS } from '../../../services/muse-console/server.mjs'
import { openState } from '../../../services/muse-console/state.mjs'
import { importSnapshotPackage } from '../muse-fixture-import.mjs'

const mcp = await importSnapshotPackage('@deepseek-ai/dsh-mcp-client', new URL('../../../package.json', import.meta.url))
const at = Date.parse('2026-12-13T12:00:00Z')
const methodBody = 'ACTION_METHOD_SENTINEL：先核场次人物，再把动作落实到可拍画面。\n'
const document = '---\ntitle: 离线分场复核\nsummary: 仅用于离线回放的分场复核方法。\nprivacy: company\nskill: scene-review-example\nupdated: 2026-12-13\n---\n' + methodBody
const version = createHash('sha256').update(document).digest('hex')
const selected = { page: docId('company', 'methods/scene-review.md'), expected_skill: 'scene-review-example', expected_sha256: version }
const hiddenMarkers = ['OWNER_BODY_SENTINEL', 'UNSELECTED_BODY_SENTINEL', 'PRIVATE_NAME_SENTINEL', 'userfixture7', 'ownerfixture7']

/** Scenario-local Loader plugin. */
export const name = 'snapshot-mcp-company-methods'
/** The native MCP client contributes model-facing tools. */
export const inject = ['tools']

/**
 * Expose only synthetic company pages through the native private bridge and MCP client.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Shipped headless profile context.
 */
export async function apply(ctx) {
  const dir = await mkdtemp(join(tmpdir(), 'km-'))
  let state, records, listener, access, accessDb, server, clientFork, cleanup
  const pending = new Set()
  let requestFailure
  ctx.effect(() => () => cleanup ??= (async () => {
    const errors = []
    const close = async work => {
      try { await work() } catch (error) { errors.push(error) }
    }
    await close(() => clientFork?.dispose())
    await close(async () => {
      if (!server?.listening) return
      const ended = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
      server.closeAllConnections()
      await ended
    })
    await close(async () => {
      const settled = await Promise.allSettled([...pending])
      for (const result of settled) if (result.status === 'rejected') throw result.reason
      assert.equal(pending.size, 0)
    })
    await close(() => listener?.close())
    await close(() => access?.close())
    await close(() => { if (accessDb?.isOpen) accessDb.close() })
    await close(() => records?.close())
    await close(() => state?.close())
    await close(() => {
      assert.ok(!server?.listening && !accessDb?.isOpen && !records?.isOpen && !state?.isOpen)
    })
    await close(() => rm(dir, { recursive: true }))
    await close(() => assert.rejects(stat(dir), { code: 'ENOENT' }))
    if (errors.length) throw new AggregateError(errors, 'Company methods fixture cleanup failed')
  })(), 'company-methods.resources')

  assert.equal((await stat(dir)).mode & 0o077, 0)
  const company = join(dir, 'company')
  await mkdir(join(company, 'methods'), { recursive: true })
  await writeFile(join(company, 'methods/scene-review.md'), document)
  await writeFile(join(company, 'methods/private.md'), '---\nprivacy: owner\n---\nOWNER_BODY_SENTINEL\n')
  await writeFile(join(company, 'reference.md'), '---\nprivacy: company\n---\nUNSELECTED_BODY_SENTINEL\n')
  state = openState(join(dir, 'state.sqlite'), { schemas: STATE_SCHEMAS })
  records = openExport(join(dir, 'export.sqlite'))
  const org = createOrganizationStore({ path: join(dir, 'organization.json') })
  const owner = { id: 'ownerfixture7', name: 'PRIVATE_NAME_SENTINEL', departmentPaths: [] }
  const member = { id: 'userfixture7', name: 'PRIVATE_NAME_SENTINEL', departmentPaths: [] }
  org.update({ organization: { status: 'ok', departments: [] }, members: [owner, member] }, at)
  const knowledgePages = createKnowledgePages({ sources: parseKnowledgeSources({ version: 1, sources: [
    { id: 'company', title: '离线公司库', path: company, default: 'company', skillDirectories: ['methods'] },
  ] }), now: () => at })
  const socket = join(dir, 's')
  assert.ok(Buffer.byteLength(socket) <= 100)
  const config = { basePath: '/console', companyKnowledgeSocket: socket, cookieName: 'fixture', publicOrigin: 'https://fixture.invalid',
    services: [], candidates: false, roles: { owner: owner.id, admins: [] }, knowledgeReadsDays: 180 }
  const deps = { config, state, records: () => records, org, knowledgePages, sources: {}, now: () => at }
  const app = createConsole({ ...deps, gateway: { viewer: async () => ({ state: 'anonymous', reason: 'fixture' }) },
    prices: createPrices({ version: 'offline', currency: 'CNY', rows: [] }), secret: Buffer.alloc(32, 7), segments: [], audit: { unauthorized() {} } })
  listener = await app.openCompanyKnowledge()
  const localContext = () => contextOf({ state: 'signed-in', account: { id: member.id, name: member.name }, session: null }, deps)
  assert.equal(localContext().me.id, member.id)
  accessDb = new DatabaseSync(':memory:')
  access = createAgentAccessStore(accessDb, { now: () => at })
  const account = { id: member.id, revision: 1, disabled: false, feishuIdentities: [{ appId: 'fixture', openId: 'fixture-member' }] }
  const accounts = { get: id => id === member.id ? account : undefined }
  const client = access.registerClient({ name: 'Company methods snapshot', redirectUris: ['http://127.0.0.1/callback'] })
  const grant = access.connect(account, client.id, 'knowledge.read')
  const calls = []
  let lists = 0, modelsAfterRead = 0, handle
  const effects = []
  const relay = { read() { effects.push('generation-read'); throw Error('Unexpected generation read') } }
  server = createServer((req, res) => {
    const work = (async () => {
      assert.equal(req.url, '/api/muse/mcp')
      let body = ''
      for await (const part of req) body += part
      const input = body ? JSON.parse(body) : undefined
      const prepared = await handle({ method: req.method, headers: req.headers, body })
      const answer = prepared.beforeReply?.() ?? prepared
      // Finish this response before changing membership or the grant for the next request.
      res.writeHead(answer.status, answer.headers).end(answer.body)
      if (input?.method === 'tools/list') {
        lists++
        const tools = JSON.parse(answer.body).result.tools
        assert.deepEqual(tools.map(tool => tool.name), ['company_knowledge_search', 'company_knowledge_read'])
        assert.ok(tools.every(tool => tool.annotations.readOnlyHint === true))
      }
      if (input?.method === 'tools/call') {
        const result = JSON.parse(answer.body)
        calls.push({ status: answer.status, result, beforeReply: prepared.beforeReply })
        if (calls.length === 1) {
          assert.equal(input.params.name, 'company_knowledge_search')
          assert.deepEqual(input.params.arguments, { skills: true })
          const catalog = result.result.structuredContent
          assert.equal(catalog.skillCatalog, true)
          assert.equal(catalog.docs.length, 1)
          const [page] = catalog.docs
          assert.equal(page.body, undefined)
          assert.deepEqual({ page: page.id, expected_skill: page.skill, expected_sha256: page.sha256 }, selected)
          assert.equal(page.summary, '仅用于离线回放的分场复核方法。')
          assert.ok(!JSON.stringify(result).includes(methodBody))
        } else {
          assert.equal(input.params.name, 'company_knowledge_read')
          assert.deepEqual(input.params.arguments, selected)
          if (calls.length === 2) {
            const read = result.result.structuredContent
            assert.equal(answer.status, 200)
            assert.equal(read.sha256, version)
            assert.equal(read.body, methodBody)
            assert.equal(read.more, null)
            const originalCopy = org.current()
            org.update({ organization: { status: 'ok', departments: [] }, members: [owner] }, at)
            assert.notEqual(org.current(), originalCopy)
            assert.ok(!org.current().members.some(person => person.id === member.id))
            assert.ok(originalCopy.members.some(person => person.id === member.id))
          } else if (calls.length === 3) {
            assert.equal(answer.status, 200)
            assert.equal(result.result.isError, true)
            assert.equal(result.result.structuredContent.code, 'identity_unavailable')
            assert.ok(!JSON.stringify(result).includes(methodBody))
            access.revokeCredential(grant.access)
            assert.equal(access.verify(grant.access, accounts), null)
            // Simulate a delayed write of the successful read without making another request.
            const blocked = calls[1].beforeReply()
            assert.equal(blocked.status, 401)
            assert.equal(JSON.parse(blocked.body).code, 'unauthorized')
            assert.ok(!blocked.body.includes(methodBody.trim()))
          } else {
            assert.equal(calls.length, 4)
            assert.equal(answer.status, 401)
            assert.equal(result.code, 'unauthorized')
            assert.ok(!JSON.stringify(result).includes(methodBody))
          }
        }
      }
    })()
    pending.add(work)
    void work.catch(error => { requestFailure ??= error; res.destroy(error) }).finally(() => pending.delete(work))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  handle = createGenMcp({ access, accounts, relay, contributions: [createCompanyKnowledgeTools({ socket })], publicOrigin: origin, now: () => at })
  clientFork = ctx.plugin(mcp, { transport: 'streamable-http', serverName: 'muse', url: origin + '/api/muse/mcp',
    headers: { Authorization: 'Bearer ' + grant.access }, failOnStartupError: true, reconnect: { enabled: false } })
  await clientFork
  ctx.on('llm/stream', async function* (options, next) {
    if (options.purpose === undefined) {
      const messages = JSON.stringify(options.messages)
      for (const marker of hiddenMarkers) assert.ok(!messages.includes(marker))
      if (calls.length < 2) assert.ok(!messages.includes(methodBody.trim()))
      else { assert.ok(messages.includes(methodBody.trim())); modelsAfterRead++ }
    }
    yield* next()
  })
  ctx.on('agent/turn-stopping', ({ agent }) => {
    assert.equal(requestFailure, undefined)
    assert.equal(lists, 1)
    assert.equal(calls.length, 4)
    assert.ok(modelsAfterRead >= 1)
    assert.deepEqual(calls.map(call => call.status), [200, 200, 200, 401])
    const events = agent.session.snapshotEvents()
    const results = events.filter(event => event.type === 'tool/result').map(event => event.data.message)
    assert.deepEqual(results.map(result => result.isError), [false, false, true, true])
    assert.deepEqual(results[0].content, calls[0].result.result.content)
    assert.deepEqual(results[1].content, calls[1].result.result.content)
    assert.match(JSON.stringify(results[2].content), /identity_unavailable/u)
    assert.match(JSON.stringify(results[3].content), /401|Unauthorized|invalid_token/iu)
    assert.ok(!JSON.stringify(results.slice(2)).includes(methodBody.trim()))
    const reads = state.prepare('SELECT version,outcome FROM knowledge_reads WHERE account=? AND page=?').all(member.id, selected.page)
    assert.deepEqual(reads.map(row => ({ ...row })), [{ version, outcome: 'ok' }])
    assert.deepEqual(effects, [])
    const log = JSON.stringify(events)
    for (const hidden of [...hiddenMarkers, grant.access, grant.refresh]) assert.ok(!log.includes(hidden))
  })
}
