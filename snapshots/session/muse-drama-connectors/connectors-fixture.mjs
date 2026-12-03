/**
 * Gateway connectors (消耗, 剧壳) use the production account plugin against a private loopback gateway; no connector token exists on
 * this side. The second drama is on the console's 对照考试名单, so the gateway's search marks it and the download stops there.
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
const token = 'snapshot-only-connectors-login'.padEnd(43, 'x')
const cookie = `__Host-muse=${token}`
const username = 'connectors-fixture'
const FETCHED = Date.parse('2026-09-22T02:00:00Z')

const row = (drama, type, [sphd, sphmp, sphgx, adq, jl]) => ({ drama, online: drama, type, total: sphd + sphmp + sphgx + adq + jl, sphd, sphmp, sphgx, adq, jl })
const DAYS = {
  '2026-09-20': [row('烟火里见真心', '自制剧', [160000, 100, 20000, 10, 300]), row('以二十年为期', '自制剧', [40000, 5000, 25000, 4000, 7000]),
    row('十年送粮路，一朝恩情断', '外采', [1900, 0, 14000, 190, 40800])],
  '2026-09-21': [row('烟火里见真心', '自制剧', [170000, 160, 18000, 10, 330]), row('以二十年为期', '自制剧', [41000, 5100, 25400, 4050, 6900]),
    row('十年送粮路，一朝恩情断', '外采', [1900, 0, 14100, 190, 40850])],
}
const SCRIPT = '第1集\n\n烟火里见真心 剧本正文。\n'
const EXAM = '这部剧在做对照考试，考完再开放。现在请只根据成片来写。'

/** Loader identity for the keyless connector conversation. */
export const name = 'snapshot-muse-drama-connectors'
/** Profile services used by the production account plugin, its connector tools and transcript assertions. */
export const inject = ['llm', 'tools', 'sessions', 'sessionProjections', 'agentDefaultModel']

/**
 * Keep account, tools and Session intake real; replace only the Muse gateway with its connector proxy and the script file host.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Isolated Headless Loader context.
 * @returns {Promise<void>} Completion after the account plugin and loopback gateway are ready.
 */
export async function apply(ctx) {
  const home = await mkdtemp(join(tmpdir(), 'muse-connectors-snapshot-'))
  ctx.effect(() => () => rm(home, { recursive: true, force: true }))
  let baseUrl, rejected
  const reads = []
  const visible = new Map()
  await applyLoopbackServerEffect(ctx, { label: 'snapshot-muse-drama-connectors', onCleanup() {},
    onListening: address => { baseUrl = `http://127.0.0.1:${address.port}` },
    requestListener: (request, response) => {
      const send = (status, value) => {
        response.writeHead(status, { 'content-type': 'application/json' })
        response.end(JSON.stringify(value))
      }
      try {
        const url = new URL(request.url ?? '/', baseUrl)
        if (url.pathname === '/api/desktop-models/providers') { send(200, { providers: [] }); return }
        if (url.pathname === '/api/muse.account') { send(200, { username }); return }
        if (url.pathname === '/api/muse.activity') { response.writeHead(204); response.end(); return }
        if (url.pathname === '/storage/scripts/7001') {
          // The signed storage link carries no Muse login.
          assert.equal(request.headers.cookie, undefined)
          reads.push('file')
          response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
          response.end(SCRIPT)
          return
        }
        assert.ok(url.pathname.startsWith('/api/muse/connectors/'), `Unexpected gateway request ${request.url}`)
        assert.equal(request.headers.cookie, cookie)
        assert.equal(request.headers.origin, baseUrl)
        assert.equal(request.headers.authorization, undefined)
        const path = url.pathname.slice('/api/muse/connectors'.length)
        reads.push(path)
        if (path === '/nexus/day') {
          const date = url.searchParams.get('date') ?? ''
          assert.ok(Object.hasOwn(DAYS, date), `Unexpected day ${date}`)
          const total = DAYS[date].reduce((sum, item) => sum + item.total, 0)
          send(200, { date, rows: DAYS[date], summary: { matches: true, detail_total: total, summary_total: total }, fetched_at: FETCHED, intraday: false, cached: false })
          return
        }
        if (path === '/drama-shell/search') {
          const keyword = url.searchParams.get('keyword')
          if (keyword === '以二十年为期') {
            send(200, { items: [{ id: 2015, name: '以二十年为期', episodes: 60, status: 'online', market: 'domestic', group: '制作二组', summary: null, exam: EXAM }], page: 1, has_more: false })
            return
          }
          assert.equal(keyword, '烟火里见真心')
          send(200, { items: [{ id: 2014, name: '烟火里见真心', episodes: 80, status: 'online', market: 'domestic', group: '制作一组', summary: '烟火人间。' }], page: 1, has_more: false })
          return
        }
        if (path === '/drama-shell/dramas/2014/scripts') { send(200, { items: [{ id: 7001, name: '第1集.txt', bytes: Buffer.byteLength(SCRIPT), episode: 1 }] }); return }
        if (path === '/drama-shell/files/7001/url') { send(200, { url: `${baseUrl}/storage/scripts/7001`, expires_at: FETCHED + 600_000 }); return }
        throw Error(`Unexpected gateway request: ${request.method} ${request.url}`)
      } catch (error) {
        rejected = error
        if (!response.headersSent) send(500, { code: 'fixture_mismatch', reason: '夹具不认识这个请求' })
        else response.end()
      }
    },
  })
  await writeMuseSession(join(home, 'session.json'), { baseUrl, username, cookie })
  await ctx.plugin(account, account.Config({ baseUrl, accountHome: home, connectors: true })).await()
  ctx.on('llm/stream', async function* (options, next) {
    const names = options.tools.map(tool => tool.name)
    for (const tool of ['drama_spend_query', 'drama_script_search', 'drama_script_download']) assert.ok(names.includes(tool), `${tool} must reach the model`)
    assert.ok(!JSON.stringify(options.messages).includes(token))
    for (const message of options.messages) {
      if (message.role !== 'tool') continue
      visible.set(message.toolCallId, message.content.filter(block => block.type === 'text').map(block => block.text).join('\n'))
    }
    yield* next()
  })
  ctx.on('agent/turn-stopping', async ({ agent }) => {
    if (rejected) throw rejected
    const events = agent.session.snapshotEvents()
    assert.deepEqual(events.filter(event => event.type === 'tool/call').map(event => event.data.name), ['drama_spend_query', 'drama_script_download', 'drama_script_download'])
    const report = id => {
      const text = visible.get(id)
      assert.ok(text, `Missing model-visible tool result ${id}`)
      return JSON.parse(text)
    }
    const spend = report('call_spend')
    assert.equal(spend.dramas[0].drama, '烟火里见真心')
    assert.deepEqual(spend.groups.map(item => item.audience), ['下沉熟龄男女', '全年龄段'])
    assert.equal(report('call_script').files[0].path, join('剧本库', '剧壳', '烟火里见真心', '第1集.txt'))
    assert.deepEqual(report('call_exam'), { state: 'exam', id: '2015', name: '以二十年为期', guidance: EXAM })
    assert.ok(!JSON.stringify(events).includes(token))
    assert.ok(!JSON.stringify(events).includes('/storage/scripts/'), 'the signed link stays inside the tool')
    await writeFile(join(process.cwd(), 'connectors-proof.json'), JSON.stringify({ gatewayReads: reads, loginCookieOnly: true, connectorTokenOnDesktop: false }, null, 2) + '\n',
      { flag: 'wx', mode: 0o600 })
  })
}
