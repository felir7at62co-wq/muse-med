/** Exercise the real MCP client with a read-only download tool and a synthetic, partial job. */
import assert from 'node:assert/strict'
import { importSnapshotModule, importSnapshotPackage } from '../muse-fixture-import.mjs'

const { installDevelopmentDataDirectory } = await importSnapshotModule(
  new URL('../../../apps/desktop-host/src/development-data.ts', import.meta.url),
  new URL('../../../apps/desktop-host/lib/types/development-data.js', import.meta.url),
)
const mcp = await importSnapshotPackage('@deepseek-ai/dsh-mcp-client', new URL('../../../package.json', import.meta.url))
const endpoint = 'https://dev.muse.aigc-pipeline.cn/api/muse/mcp'
const job = {
  ok: true, job_id: 'dl-000000000000000000000001', state: 'partial', code: 'public_preview_only',
  series: { id: '9007199254740993', title: '测试短剧', episode_count: 83, accessible_episode_count: 3 },
  requested: 83, requested_episodes: '1–83', done: 3, done_episodes: '1–3', reused: 2, fetched: 1,
  failed: [], episodes: [1, 2, 3].map(episode => ({ episode, preview_suspected: false })),
}

/** Loader identity for the isolated replay. */
export const name = 'snapshot-dev-hongguo-receipt'
/** Both the development directory and the native MCP registration use the Host tool registry. */
export const inject = ['tools']

/**
 * Intercept the transport before loading the client. No traffic leaves the replay process.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Session profile context.
 */
export async function apply(ctx) {
  const calls = []
  ctx.effect(() => {
    const original = globalThis.fetch
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init)
      assert.equal(request.url, endpoint)
      assert.equal(request.headers.has('authorization'), false)
      if (request.method === 'GET') return new Response(null, { status: 405 })
      assert.equal(request.method, 'POST')
      const { method, id, params } = await request.json()
      assert.equal(request.headers.get('mcp-method'), method)
      const reply = data => Response.json({ jsonrpc: '2.0', id, result: { resultType: 'complete', ...data } })
      const cache = { ttlMs: 0, cacheScope: 'private' }
      if (method === 'server/discover') return reply({
        ...cache, supportedVersions: ['2026-07-28'], capabilities: { tools: {} },
        _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'fixture', version: '1' } },
      })
      if (method === 'tools/list') return reply({ ...cache, tools: [{
        name: 'dl_job', description: '查看自己的红果下载任务。',
        inputSchema: { type: 'object', properties: { job_id: { type: 'string' } }, required: ['job_id'] },
      }] })
      assert.equal(method, 'tools/call')
      calls.push([params.name, params.arguments])
      assert.deepEqual(calls, [['dl_job', { job_id: job.job_id }]])
      return reply({ structuredContent: job, content: [{ type: 'text', text: JSON.stringify(job) }] })
    }
    return () => { globalThis.fetch = original }
  })
  installDevelopmentDataDirectory(ctx)
  await ctx.plugin(mcp, {
    transport: 'streamable-http', serverName: 'dev', url: endpoint, failOnStartupError: true, reconnect: { enabled: false },
  }).await()
  ctx.on('agent/turn-stopping', ({ agent }) => {
    assert.deepEqual(calls, [['dl_job', { job_id: job.job_id }]])
    const results = agent.session.snapshotEvents().filter(event => event.type === 'tool/result')
    assert.equal(results.length, 2)
    const directory = JSON.parse(results[0].data.message.content[0].text)
    assert.deepEqual(directory.connections, [{ server: 'dev', tools: { dl_job: 'mcp__dev__dl_job' } }])
    assert.ok(!directory.missing.includes('download'))
    assert.ok(directory.guidance.some(line => line.includes('不能发起新下载')))
    const [summary, raw] = results[1].data.message.content
    assert.match(summary.text, /全剧 83 集，平台标注开放 3 集，本次请求 83 集，服务器现存 3 集（第 1–3 集）/u)
    assert.deepEqual(JSON.parse(raw.text), job)
  })
}
