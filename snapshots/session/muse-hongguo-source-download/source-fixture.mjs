/**
 * Hongguo downloads through the Muse source service use the production account plugin and the production Hongguo
 * plugin; only the Muse gateway, the source service and the storage host are replaced, and the local engine never runs.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { applyLoopbackServerEffect } from '../loopback-fixture-server.mjs'
import { importSnapshotModule, importSnapshotPackage } from '../muse-fixture-import.mjs'
import { installHongguoTaskIdentity } from '../muse-hongguo-task-controls/identity-fixture.mjs'

const owner = new URL('../../../apps/desktop-host/package.json', import.meta.url)
const { LlmAdapter, ToolCallId } = await importSnapshotPackage('@deepseek-ai/dsh-llm', owner)
const account = await importSnapshotModule(new URL('../../../packages/host/muse-account/src/index.ts', import.meta.url),
  new URL('../../../packages/host/muse-account/lib/index.js', import.meta.url))
const { writeMuseSession } = await importSnapshotModule(new URL('../../../packages/host/muse-account/src/session.ts', import.meta.url),
  new URL('../../../packages/host/muse-account/lib/types/session.js', import.meta.url))
const clientURL = new URL('../../../third_party/plugins/muse-hongguo-download/src/client.js', import.meta.url)
const pluginURL = new URL('./index.js', clientURL)

const provider = 'hongguo-source-download-fixture', outputDir = 'source-media'
const token = 'snapshot-only-source-login'.padEnd(43, 'x')
const username = 'source-fixture'
const prefix = '/api/muse-client/source'
const storage = 'https://muse.tos-cn-beijing.volces.com'
const seriesId = '1000000000000000002', requestId = '6f1c2d3e-4b5a-4c6d-8e7f-90a1b2c3d4e5'
const stamp = Date.parse('2026-11-28T09:00:00Z')
const media = episode => Buffer.from(`muse-source fixture episode ${episode}`)
const sha256 = episode => createHash('sha256').update(media(episode)).digest('hex')
const steps = [
  { id: 'source-first', tool: 'hongguo_download', args: { seriesIds: [seriesId], episodes: [1, 2], outputDir } },
  { id: 'source-again', tool: 'hongguo_download', args: { seriesIds: [seriesId], episodes: [1, 2], outputDir } },
  { id: 'source-limit', tool: 'hongguo_download', args: { seriesIds: [seriesId], episodes: [3], outputDir } },
]

function ready(episode) {
  return { episode, state: 'ready', bytes: media(episode).length, sha256: sha256(episode), width: 720, height: 1280, durationMs: 61_000,
    codec: 'h264', url: `${storage}/muse-source/hongguo/${seriesId}/${String(episode).padStart(4, '0')}-720p.mp4?X-Tos-Signature=fixture`,
    expiresAt: stamp + 3_600_000 }
}
const describe = (episodes, state) => ({ id: requestId, platform: 'hongguo', workId: seriesId, title: '统一下载测试剧', episodeCount: 3,
  quality: 'auto', purpose: 'view', createdAt: stamp, state, total: episodes.length, ready: episodes.filter(e => e.state === 'ready').length,
  preparing: episodes.filter(e => e.state === 'queued' || e.state === 'running').length, failed: 0,
  skipped: episodes.filter(e => e.state === 'skipped').length, episodes })

function* response(step) {
  if (step === undefined) {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text',
      text: '第1、2集已由 Muse 下载服务取得并放进 source-media，再次下载直接复用了这两集；第3集因今天的统一下载额度用完没有下载。' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
    return
  }
  const args = JSON.stringify(step.args)
  yield { type: 'block-start', index: 0, blockType: 'tool-call' }
  yield { type: 'tool-call-delta', index: 0, id: ToolCallId(step.id), name: step.tool, argumentsDelta: args }
  yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: ToolCallId(step.id), name: step.tool, arguments: args } }
  yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
  yield { type: 'finish', reason: { kind: 'tool-calls' } }
}
class SourceAdapter extends LlmAdapter {
  constructor(state) { super(); this.state = state }
  async *stream() { yield* response(steps[this.state.results.length]) }
}

/** Loader identity for downloads through the Muse source service. */
export const name = 'snapshot-hongguo-source-download'
/** Profile services used by the production account plugin, the Hongguo tools and transcript assertions. */
export const inject = ['llm', 'tools', 'agents', 'sessions', 'sessionProjections', 'agentDefaultModel', 'subprocess']

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx - Isolated Headless Loader context.
 * @returns {Promise<void>} Readiness after the controlled services and both real plugins are mounted.
 */
export async function apply(ctx) {
  const state = { results: [], posts: [], reads: 0, files: [], rejected: undefined }
  const home = await mkdtemp(join(tmpdir(), 'muse-source-snapshot-'))
  ctx.effect(() => () => rm(home, { recursive: true, force: true }))
  installHongguoTaskIdentity(ctx, clientURL, { identity: 'muse-hongguo-source-download', stamp })
  const transport = globalThis.fetch
  ctx.effect(() => {
    // Storage is the only external host; any other non-loopback request would mean the local engine ran.
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.hostname === '127.0.0.1') return await transport(input, init)
      try {
        assert.equal(url.origin, storage, `Unexpected request to ${url.origin}`)
        assert.equal(init?.redirect, 'error')
        const headers = new Headers(init?.headers)
        for (const header of ['x-muse-account-token', 'cookie', 'authorization']) assert.equal(headers.has(header), false, header)
        const episode = Number(/\/(\d{4})-720p\.mp4$/u.exec(url.pathname)?.[1])
        assert.ok(episode >= 1 && episode <= 2, url.pathname)
        state.files.push(episode)
        return new Response(media(episode))
      } catch (error) {
        state.rejected ??= error
        return new Response('fixture mismatch', { status: 500 })
      }
    }
    return () => { globalThis.fetch = transport }
  }, 'snapshot: source storage host')
  let baseUrl
  await applyLoopbackServerEffect(ctx, { label: 'snapshot-hongguo-source-download', onCleanup() {},
    onListening: address => { baseUrl = `http://127.0.0.1:${address.port}` },
    requestListener: (request, reply) => {
      let body = ''
      request.on('data', chunk => { body += chunk.toString('utf8') })
      request.once('end', () => {
        const send = (status, value) => {
          reply.writeHead(status, { 'content-type': 'application/json' })
          reply.end(JSON.stringify(value))
        }
        try {
          if (request.url === '/api/desktop-models/providers') { send(200, { providers: [] }); return }
          if (request.url === '/api/muse.account') { send(200, { username }); return }
          if (request.url === '/api/muse.activity') { reply.writeHead(204); reply.end(); return }
          assert.ok(request.url?.startsWith(`${prefix}/`), `Unexpected request ${request.url}`)
          assert.equal(request.headers['x-muse-account-token'], token)
          assert.equal(request.headers['x-muse-client'], 'desktop')
          for (const header of ['origin', 'cookie', 'authorization']) assert.equal(request.headers[header], undefined, header)
          const path = request.url.slice(prefix.length)
          if (request.method === 'GET' && path === '/status') {
            send(200, { enabled: true, platforms: ['hongguo'], dailyLimit: 200, usedToday: 199, remainingToday: 1, bot: false, retentionDays: 30 })
            return
          }
          if (request.method === 'POST' && path === '/downloads') {
            const input = JSON.parse(body)
            state.posts.push(input)
            if (input.episodes?.[0] === 3) { send(200, describe([{ episode: 3, state: 'skipped' }], 'skipped')); return }
            assert.deepEqual(input, { platform: 'hongguo', workId: seriesId, quality: 'auto', purpose: 'view', episodes: [1, 2] })
            if (state.posts.length === 1) { send(202, describe([ready(1), { episode: 2, state: 'running' }], 'preparing')); return }
            send(200, describe([ready(1), ready(2)], 'done'))
            return
          }
          if (request.method === 'GET' && path === `/downloads/${requestId}`) {
            state.reads++
            send(200, describe([ready(1), ready(2)], 'done'))
            return
          }
          throw Error(`Unexpected source request: ${request.method} ${request.url}`)
        } catch (error) {
          state.rejected ??= error
          if (!reply.headersSent) send(500, { error: 'internal', message: 'fixture mismatch' })
          else reply.end()
        }
      })
    },
  })
  await writeMuseSession(join(home, 'session.json'), { baseUrl, username, cookie: `__Host-muse=${token}` })
  await ctx.plugin(account, account.Config({ baseUrl, accountHome: home, sourceService: true, sourcePollIntervalMs: 1000 })).await()
  const plugin = await import(pluginURL.href)
  await ctx.plugin(plugin, { remoteMode: 'prefer' })
  ctx.on('llm/stream', async function* (options, next) {
    if (options.provider !== provider || options.purpose !== undefined) { yield* next(); return }
    assert.ok(options.tools.some(tool => tool.name === 'hongguo_download'))
    assert.ok(!JSON.stringify(options.messages).includes(token), 'The account token must not reach the model')
    const result = options.messages.findLast(message => message.role === 'tool')
    if (result && result.toolCallId !== state.results.at(-1)) {
      assert.ok(steps[state.results.length], 'No extra tool result is expected')
      state.results.push(result.toolCallId)
    }
    yield* next()
  })
  ctx.on('agent/turn-stopping', async ({ agent }) => {
    if (state.rejected) throw state.rejected
    assert.deepEqual(state.results, steps.map(step => step.id))
    const events = agent.session.snapshotEvents()
    assert.deepEqual(events.filter(event => event.type === 'tool/call').map(event => event.data.name), steps.map(step => step.tool))
    const serialized = JSON.stringify(events)
    assert.ok(!serialized.includes(token), 'The account token must not enter the Session')
    assert.ok(!serialized.includes('X-Tos-Signature'), 'Storage links must not enter the Session')
    const root = await realpath(process.cwd()), output = join(root, outputDir)
    const paths = await readdir(output, { recursive: true })
    assert.ok(!paths.some(path => path.endsWith('.part')), 'No partial file may remain')
    const videos = paths.filter(path => path.endsWith('.mp4')).sort()
    assert.deepEqual(videos.map(path => basename(path)), ['0001.mp4', '0002.mp4'])
    for (const [index, path] of videos.entries()) assert.deepEqual(await readFile(join(output, path)), media(index + 1))
    const proof = { serviceRequests: state.posts.length, requestReads: state.reads, storageFetches: state.files.length,
      episodesPlaced: videos.length, localEngineUsed: false, tokenHeaderOnly: true, signedLinksLogged: false }
    // The fixture checks the placed bytes before removing its private download and task artifacts.
    await rm(output, { recursive: true, force: true })
    await rm(join(root, '.muse-downloads'), { recursive: true, force: true })
    await writeFile(join(root, 'source-download-proof.json'), JSON.stringify(proof, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  })
  if (!process.env.DSH_SNAPSHOT || process.env.DSH_SNAPSHOT === 'record') {
    ctx.effect(() => ctx.llm.registerAdapter([provider], new SourceAdapter(state)))
  }
}
