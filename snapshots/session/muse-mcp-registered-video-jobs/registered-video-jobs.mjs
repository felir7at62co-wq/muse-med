/** Read registered video jobs before and after losing membership, on one native MCP connection. */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createAgentAccessStore } from '../../../services/muse-accounts/agent-access.mjs'
import { createGenMcp } from '../../../services/muse-accounts/gen-mcp.mjs'
import { createGenRelay } from '../../../services/muse-accounts/gen-relay.mjs'
import { openGenStore } from '../../../services/muse-accounts/gen-store.mjs'
import { createVideoProjectStore } from '../../../services/muse-accounts/video-projects-store.mjs'
import { importSnapshotPackage } from '../muse-fixture-import.mjs'

const mcp = await importSnapshotPackage('@deepseek-ai/dsh-mcp-client', new URL('../../../package.json', import.meta.url))
const at = Date.parse('2026-12-13T12:00:00Z')
const now = () => at
const job = n => 'gj_' + String(n).repeat(24)
const project = 'pj_9a673d4f96cf2f64'
const episode = 'ep_97adf6c57987d864'
const shots = ['sh_7aa6fb57d7cf9470', 'sh_25934aa2fc4a63d0', 'sh_3333333333333333']
const batch = { kind: 'video', project_id: project, ids: [1, 1, 3, 4, 2].map(job).join(',') }

// Stable references let the persisted arguments and clip targets match on every run.
function seed(db, projects, store) {
  db.prepare('INSERT INTO projects(id,owner,name,members_json,rev,created_at,updated_at) VALUES(?,?,?,?,1,?,?)')
    .run(project, 'bob', 'synthetic', '["ann"]', at, at)
  db.prepare('INSERT INTO episodes(id,project_id,number,shot_order_json,rev,created_at,updated_at) VALUES(?,?,1,?,1,?,?)')
    .run(episode, project, JSON.stringify(shots), at, at)
  const shot = db.prepare('INSERT INTO shots(id,project_id,episode_id,seconds,prompt,rev,created_at,updated_at) VALUES(?,?,?,5,?,1,?,?)')
  for (const [n, account, time, progress] of [[1, 'ann', at - 10 * 86400000, 0], [2, 'ann', at, null], [3, 'bob', at, 0.9]]) {
    shot.run(shots[n - 1], project, episode, 'Undisclosed prompt', at, at)
    assert.ok(store.insert({
      id: job(n), account_id: account, request_id: 'synthetic-' + n, params_hash: 'sample-' + n, kind: 'video',
      provider: 'jubian', model: 'synthetic-model', status: 'running', carded: 1, progress, upstream_task_id: 'private-' + n,
      project: 'synthetic', episode: 1, units_json: '{}', params_json: '{}', cost_state: 'unpriced', outputs_json: '[]',
      attempts_json: '[]', created_at: time, started_at: time, provider_observation_json: progress === null ? null
        : JSON.stringify({ phase: 'running', phase_recorded_at: time, progress_recorded_at: time, recorded_progress: progress }),
    }))
    projects.insertClip({ project_id: project, episode_id: episode, shot_ids: [shots[n - 1]], account,
      entrance: 'ours', job_id: job(n), state: 'running' })
  }
}

/** Scenario-local Loader plugin. */
export const name = 'snapshot-mcp-registered-video-jobs'
/** The native MCP client registers the server's tools. */
export const inject = ['tools']

/**
 * Connect a synthetic member to the service handler through an OS-assigned loopback port.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Shipped headless profile context.
 */
export async function apply(ctx) {
  const dir = await mkdtemp(join(tmpdir(), 'mcp-registered-'))
  ctx.effect(() => () => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'generations.sqlite')
  const store = await openGenStore(file, { now })
  const db = new DatabaseSync(':memory:')
  const projects = createVideoProjectStore(db, { now })
  ctx.effect(() => () => projects.close())
  const effects = []
  const refuse = kind => () => { effects.push(kind); throw Error('Unexpected ' + kind) }
  const relay = createGenRelay({ store, videoProjects: projects, now,
    jubian: { configured: () => true, listModels: refuse('catalog'), submitVideo: refuse('submit'), videoStatus: refuse('poll') },
    pricing: { video: refuse('quote') }, tos: { presignGet: refuse('link') },
    credit: { genHold: refuse('hold'), genSettle: refuse('settle') },
  })
  ctx.effect(() => () => relay.close())
  seed(db, projects, store)
  const reader = new DatabaseSync(file, { readOnly: true })
  ctx.effect(() => () => reader.close())
  const rows = () => reader.prepare('SELECT * FROM generations ORDER BY id').all()
  const changes = () => db.prepare('SELECT total_changes() AS n').get().n
  const original = rows()
  let projectWrites = changes()
  const access = createAgentAccessStore(new DatabaseSync(':memory:'), { now })
  ctx.effect(() => () => access.close())
  const user = { id: 'ann', revision: 1, disabled: false, feishuIdentities: [{ appId: 'cli_test', openId: 'ou_ann' }] }
  const accounts = { get: id => id === user.id ? user : undefined }
  const client = access.registerClient({ name: 'Snapshot', redirectUris: ['http://127.0.0.1/callback'] })
  const grant = access.connect(user, client.id, 'gen.read')
  const calls = []
  let lists = 0
  let handle
  const server = createServer(async (req, res) => {
    if (req.url !== '/api/muse/mcp') { res.writeHead(404).end(); return }
    let body = ''
    for await (const chunk of req) body += chunk
    const input = body ? JSON.parse(body) : undefined
    const answer = await handle({ method: req.method, headers: req.headers, body })
    if (input?.method === 'tools/list') {
      lists++
      const tools = JSON.parse(answer.body).result.tools
      assert.deepEqual(tools.map(tool => tool.name), ['gen_models', 'gen_jobs', 'gen_job', 'account_balance'])
      assert.ok(tools.every(tool => tool.annotations.readOnlyHint === true))
    }
    if (input?.method === 'tools/call') {
      assert.equal(answer.status, 200)
      assert.equal(input.params.name, 'gen_jobs')
      assert.deepEqual(input.params.arguments, batch)
      const result = JSON.parse(answer.body).result
      assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent)
      calls.push(result)
      assert.deepEqual(rows(), original)
      assert.equal(changes(), projectWrites)
      if (calls.length === 1) {
        projects.updateProject(project, projects.getProject(project).rev, { members: [] })
        projectWrites = changes()
      }
    }
    const final = answer.beforeReply?.() ?? answer
    res.writeHead(final.status, final.headers).end(final.body)
  })
  ctx.effect(() => async () => {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  handle = createGenMcp({ access, accounts, relay, publicOrigin: origin, now })
  await ctx.plugin(mcp, {
    transport: 'streamable-http', serverName: 'muse', url: origin + '/api/muse/mcp',
    headers: { Authorization: 'Bearer ' + grant.access }, failOnStartupError: true, reconnect: { enabled: false },
  })
  ctx.on('agent/turn-stopping', ({ agent }) => {
    assert.equal(lists, 1)
    assert.equal(calls.length, 2)
    const [registered, denied] = calls
    const items = registered.structuredContent.items
    assert.deepEqual(items.map(item => item.job_id), [job(1), job(2)])
    assert.equal(items[0].progress, 0)
    assert.ok(!('progress' in items[1]) && !('provider_observation' in items[1]))
    assert.equal(denied.isError, true)
    assert.deepEqual(denied.structuredContent, { code: 'not_found', reason: '没有这个项目' })
    assert.deepEqual(effects, [])
    assert.deepEqual(rows(), original)
    assert.equal(changes(), projectWrites)
    const events = agent.session.snapshotEvents()
    const results = events.filter(event => event.type === 'tool/result').map(event => event.data.message)
    assert.deepEqual(results.map(result => result.isError), [false, true])
    assert.deepEqual(results[0].content, registered.content)
    assert.deepEqual(results[1].content, [{ type: 'text', text: 'Error: ' + denied.content[0].text }])
    const log = JSON.stringify(events)
    assert.ok(!log.includes(grant.access) && !log.includes(grant.refresh) && !log.includes(shots[2]))
    assert.doesNotMatch(log, /Undisclosed prompt|private-[123]/u)
  })
}
