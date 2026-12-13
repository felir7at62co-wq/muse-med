/** Read an upgraded export as its ordinary account through the shipped console tool and HTTP handler. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openGenStore } from '../../../services/muse-accounts/gen-store.mjs'
import { providerObservationPatch } from '../../../services/muse-accounts/generation-observation.mjs'
import { openExport } from '../../../services/muse-console/export.mjs'
import { exportGenerations } from '../../../services/muse-console/generations.mjs'
import { createOrganizationStore } from '../../../services/muse-console/org.mjs'
import { createPrices } from '../../../services/muse-console/prices.mjs'
import { openRecords } from '../../../services/muse-console/records.mjs'
import { createConsole, STATE_SCHEMAS } from '../../../services/muse-console/server.mjs'
import { formSecret, openState } from '../../../services/muse-console/state.mjs'
import { importSnapshotModule } from '../muse-fixture-import.mjs'

const { MuseConsoleClient } = await importSnapshotModule(
  new URL('../../../packages/host/muse-account/src/console.ts', import.meta.url),
  new URL('../../../packages/host/muse-account/lib/types/console.js', import.meta.url),
)
const { mountMuseConsoleTools } = await importSnapshotModule(
  new URL('../../../packages/host/muse-account/src/console-tools.ts', import.meta.url),
  new URL('../../../packages/host/muse-account/lib/types/console-tools.js', import.meta.url),
)

/** Cordis name for this scenario's local account and export. */
export const name = 'snapshot-console-generation-export'
/** The shipped registry owns all tools in this recording. */
export const inject = ['tools']

const at = 1_700_000_000_000
const exported = at + 521_002
const mine = 'gj_' + '1'.repeat(24)
const foreign = 'gj_' + '2'.repeat(24)
const retentionMs = 86_400_000

// The previous exporter updated the shared columns and the cursor, leaving the newer columns untouched.
function copyPrevious(source, target) {
  const columns = target.prepare("SELECT name FROM pragma_table_info('generations')").all()
    .map(row => row.name).filter(column => !['progress', 'submission', 'provider_observation_json'].includes(column))
  const put = target.prepare('INSERT INTO generations(' + columns.join(',') + ') VALUES(' + columns.map(() => '?').join(',')
    + ') ON CONFLICT(id) DO UPDATE SET ' + columns.filter(column => column !== 'id').map(column => column + '=excluded.' + column).join(','))
  for (const row of source.prepare('SELECT * FROM generations').all()) put.run(...columns.map(column => row[column]))
  const cursor = source.prepare('SELECT max(updated_at) AS stamp FROM generations').get().stamp
  target.prepare("UPDATE meta SET value = ? WHERE key = 'generations.synced_until'").run(String(cursor))
}

async function makeExport(directory) {
  const file = join(directory, 'source.sqlite')
  const destination = join(directory, 'export.sqlite')
  let clock = at
  const store = await openGenStore(file, { now: () => clock })
  const source = new DatabaseSync(file, { readOnly: true })
  const target = openExport(destination)
  try {
    const job = {
      id: mine, account_id: 'u3', kind: 'video', provider: 'synthetic', model: 'sample',
      request_id: 'first', params_hash: 'first', status: 'running', upstream_task_id: 'private-receipt',
      started_at: at, created_at: at, project: '样片', episode: 1, carded: 1, cost_fen: 37, cost_state: 'estimated',
      units_json: '{}', params_json: '{}', outputs_json: '[]', attempts_json: '[]',
    }
    assert.ok(store.insert({ ...job, ...providerObservationPatch(job, { state: 'running', progress: 0.42 }, at) }))
    exportGenerations(source, target, { now: at + 1, retentionMs })
    clock += 1000
    assert.ok(store.update(mine, { progress: 0.77 }))
    clock += 120_002
    assert.ok(store.insert({ ...job, id: foreign, account_id: 'u4', request_id: 'other', params_hash: 'other',
      status: 'done', progress: 0.91, prompt_preview: 'foreign-only', cost_fen: 913, finished_at: clock }))
    copyPrevious(source, target)
    const saved = () => target.prepare('SELECT * FROM generations WHERE id = ?').get(mine)
    const cursor = Number(target.prepare("SELECT value FROM meta WHERE key = 'generations.synced_until'").get().value)
    assert.equal(cursor - saved().updated_at, 120_002)
    assert.equal(saved().progress, 0.42)
    assert.equal(JSON.parse(saved().provider_observation_json).progress_recorded_at, at)
    assert.equal(store.get(mine).progress, 0.77)
    const before = source.prepare('SELECT * FROM generations ORDER BY id').all()
    const result = exportGenerations(source, target, { now: exported, retentionMs })
    assert.equal(result.syncedUntil, cursor)
    assert.equal(saved().progress, 0.77)
    assert.equal(saved().updated_at, at + 1000)
    assert.deepEqual(JSON.parse(saved().provider_observation_json), { phase: 'running', phase_recorded_at: at })
    assert.deepEqual(source.prepare('SELECT * FROM generations ORDER BY id').all(), before)
    assert.equal(target.prepare('SELECT count(*) AS n FROM generations WHERE project = ?').get(job.project).n, 2)
    assert.equal(target.prepare('SELECT progress FROM generations WHERE id = ?').get(foreign).progress, 0.91)
  } finally {
    target.close()
    source.close()
    store.close()
  }
  return openRecords(destination)
}

/**
 * Give a single local user turn the regular account's console. No request outside the two read paths reaches a handler.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Shipped headless composition.
 */
export async function apply(ctx) {
  const directory = await mkdtemp(join(tmpdir(), 'console-export-'))
  ctx.effect(() => () => rm(directory, { recursive: true, force: true }))
  const records = await makeExport(directory)
  ctx.effect(() => () => records.close())
  const rows = () => records.prepare('SELECT * FROM generations ORDER BY id').all()
  const original = rows()
  const state = openState(join(directory, 'state.sqlite'), { schemas: STATE_SCHEMAS })
  ctx.effect(() => () => state.close())
  const account = { id: 'u3', name: '阿青' }
  const org = createOrganizationStore({ path: join(directory, 'org.json') })
  org.update({ administrator: true, organization: { departments: [] }, members: [
    { ...account, departmentPaths: [] }, { id: 'u4', name: '另一位成员', departmentPaths: [] },
    { id: 'u0', name: '负责人', departmentPaths: [] },
  ] }, at)
  const token = randomUUID()
  const cookie = '__Host-muse=' + token
  const gateway = { viewer: async value => value === cookie
    ? { state: 'signed-in', account, gatewayAdmin: false, session: token }
    : { state: 'anonymous', reason: 'session_rejected' } }
  const config = { basePath: '/console', loginPath: '/account', signIn: 'feishu', services: [],
    publicOrigin: 'https://console.invalid', roles: { owner: 'u0', admins: [] }, cookieName: '__Host-muse',
    stopListFile: null, viewersFile: null, scriptsDepartments: null, defaultCategory: null }
  const handle = createConsole({ config, prices: createPrices({ version: 'demo', currency: 'CNY', rows: [] }),
    gateway, records: () => records, state, org, secret: formSecret(state), now: () => exported + 5000 })
  const window = { from: new Date(at - 1).toISOString(), to: new Date(at + 500_000).toISOString() }
  const query = new URLSearchParams({ kind: 'video', ...window })
  const paths = ['/console/api/muse/abilities', '/console/api/muse/abilities/generations.list?' + query]
  const requests = []
  const server = createServer((req, res) => {
    const index = requests.push([req.method, req.url]) - 1
    if (req.method !== 'GET' || req.url !== paths[index] || req.socket.remoteAddress !== '127.0.0.1'
      || req.headers['x-muse-account-token'] !== token) {
      res.destroy()
      return
    }
    void handle(req, res).catch(() => res.destroy())
  })
  ctx.effect(() => async () => {
    server.closeAllConnections()
    if (server.listening) await new Promise(resolve => server.close(resolve))
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const baseUrl = 'http://127.0.0.1:' + server.address().port
  const sessionFile = join(directory, 'session.json')
  await writeFile(sessionFile, JSON.stringify({ baseUrl, cookie, username: account.id, revision: 'fixture' }), { flag: 'wx', mode: 0o600 })
  const client = new MuseConsoleClient({ baseUrl, sessionFile, consolePath: '/console/api', requestTimeoutMs: 10_000 })
  ctx.effect(() => () => client.dispose())
  ctx.provide('museSpend', {
    whoAsked({ agent }) {
      const messages = agent?.session?.deriveMessages().filter(message => message.role === 'user' && message.source?.kind === 'user') ?? []
      return agent?.session?.header?.origin !== 'subagent' && messages.length === 1 ? 'owner' : 'elsewhere'
    },
  })
  mountMuseConsoleTools(ctx, client)
  ctx.on('agent/turn-stopping', ({ agent }) => {
    assert.deepEqual(requests, paths.map(path => ['GET', path]))
    assert.deepEqual(rows(), original)
    const events = agent.session.snapshotEvents()
    const log = JSON.stringify(events)
    assert.ok(!log.includes(token) && !log.includes(foreign))
    assert.doesNotMatch(log, /foreign-only|private-receipt|recorded_progress|progress_recorded_at|upstream_task_id/u)
    const calls = events.filter(event => event.type === 'tool/call')
    assert.deepEqual(calls.map(event => event.data.name), ['muse_console_read'])
    const results = events.filter(event => event.type === 'tool/result')
    assert.equal(results.length, 1)
    const text = results[0].data.message.content[0].text
    assert.equal(results[0].data.message.isError, false)
    const output = JSON.parse(text)
    assert.equal(output.state, 'done')
    assert.equal(output.do, 'generations.list')
    const page = output.result.result
    assert.deepEqual(page.window, window)
    assert.equal(page.syncedAt, new Date(exported).toISOString())
    assert.deepEqual(page.items.map(item => item.id), [mine])
    const row = page.items[0]
    assert.equal(row.who.account, account.id)
    assert.equal(row.status, 'running')
    assert.equal(row.progress, 0.77)
    assert.deepEqual(row.provider_observation, { phase: 'running', phase_recorded_at: at })
    assert.equal(row.cost.fen, 37)
  })
}
