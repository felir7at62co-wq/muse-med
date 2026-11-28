/** `drama_shell_upload` against the production account plugin and a private loopback gateway: one owner yes creates the drama
 * once and sends every file straight to its signed storage address. No connector token exists on this side.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyLoopbackServerEffect } from '../loopback-fixture-server.mjs'
import { importSnapshotModule } from '../muse-fixture-import.mjs'

const account = await importSnapshotModule(new URL('../../../packages/host/muse-account/src/index.ts', import.meta.url),
  new URL('../../../packages/host/muse-account/lib/index.js', import.meta.url))
const { writeMuseSession } = await importSnapshotModule(new URL('../../../packages/host/muse-account/src/session.ts', import.meta.url),
  new URL('../../../packages/host/muse-account/lib/types/session.js', import.meta.url))
const token = 'snapshot-only-shell-upload-login'.padEnd(43, 'x')
const cookie = `__Host-muse=${token}`
const username = 'shell-upload-fixture'
const DRAMA = '3001'
const FOLDER = join('成片', '雨夜')
const md5 = async file => createHash('md5').update(await readFile(file)).digest('hex')
const CREATED = { id: Number(DRAMA), title: '雨夜', episodes: 2, can_manage: false, group: null, status: 'making' }

/** Loader identity for the keyless 剧壳 upload conversation. */
export const name = 'snapshot-muse-shell-upload'
/** Profile services used by the production account plugin, its upload tool and transcript assertions. */
export const inject = ['llm', 'tools', 'sessions', 'sessionProjections', 'agentDefaultModel']

/**
 * Keep account, tools and Session intake real; replace only the Muse gateway (connector control calls), 剧壳's storage and the
 * owner's answer on the confirmation card.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Isolated Headless Loader context.
 * @returns {Promise<void>} Completion after the account plugin and loopback gateway are ready.
 */
export async function apply(ctx) {
  const home = await mkdtemp(join(tmpdir(), 'muse-shell-upload-snapshot-'))
  ctx.effect(() => () => rm(home, { recursive: true, force: true }))
  let baseUrl, rejected
  const calls = [], stored = []
  const files = []
  await applyLoopbackServerEffect(ctx, { label: 'snapshot-muse-shell-upload', onCleanup() {},
    onListening: address => { baseUrl = `http://127.0.0.1:${address.port}` },
    requestListener: (request, response) => {
      const send = (status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)) }
      const read = async () => { const chunks = []; for await (const chunk of request) chunks.push(chunk); return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined }
      void (async () => {
        try {
          const url = new URL(request.url ?? '/', baseUrl)
          if (url.pathname === '/api/desktop-models/providers') { send(200, { providers: [] }); return }
          if (url.pathname === '/api/muse.account') { send(200, { username }); return }
          if (url.pathname === '/api/muse.activity') { response.writeHead(204); response.end(); return }
          // 剧壳's storage: the signed address carries no Muse login. Every PUT is recorded by its size and body.
          if (url.pathname.startsWith('/tos/')) {
            assert.equal(request.headers.cookie, undefined)
            const body = []; for await (const chunk of request) body.push(chunk)
            stored.push({ path: url.pathname, bytes: Buffer.concat(body).byteLength })
            response.writeHead(200, { etag: `"${url.pathname.split('/').at(-1) ?? ''}"` }); response.end(); return
          }
          assert.ok(url.pathname.startsWith('/api/muse/connectors/'), `Unexpected gateway request ${request.url}`)
          assert.equal(request.headers.cookie, cookie)
          assert.equal(request.headers.origin, baseUrl)
          assert.equal(request.headers.authorization, undefined)
          const path = url.pathname.slice('/api/muse/connectors'.length), method = request.method ?? 'GET', body = await read()
          calls.push({ method, path, ...body === undefined ? {} : { body } })
          if (path === '/drama-shell/me') { send(200, { name: '王龙', role: 'leader', team: 'production' }); return }
          if (path.startsWith('/drama-shell/creates/')) {
            const request_id = path.slice('/drama-shell/creates/'.length)
            assert.match(request_id, /^[A-Za-z0-9_-]{16,64}$/u)
            if (method === 'GET') { send(200, { request_id, state: 'none', drama_id: null }); return }
            // The drama 剧壳 makes answers with can_manage false and no group: the gateway's writable is what lets the upload go on.
            send(200, { request_id, created: true, drama: { ...CREATED, writable: true } }); return
          }
          if (path === `/drama-shell/dramas/${DRAMA}`) {
            assert.equal(method, 'GET')
            send(200, { ...CREATED, group: '王龙组', episodes: 2, writable: true }); return
          }
          if (path === `/drama-shell/dramas/${DRAMA}/files` && method === 'GET') { send(200, { items: files }); return }
          if (path === `/drama-shell/dramas/${DRAMA}/files/instant`) { send(200, { hit: false, file: null }); return }
          const presign = new RegExp(`^/drama-shell/dramas/${DRAMA}/files/presign$`, 'u').exec(path)
          if (presign !== null) {
            const key = `muse-shell/${encodeURIComponent(body.file_name)}`
            send(200, { upload_url: `${baseUrl}/tos/${key}`, headers: { 'content-type': body.content_type }, object_key: key, demo: false }); return
          }
          if (path === `/drama-shell/dramas/${DRAMA}/files` && method === 'POST') {
            const registered = { id: files.length + 1, name: body.file_name, resource_type: body.resource_type, episode: body.episode_no ?? null,
              bytes: body.size, md5: body.file_md5, status: 'ready' }
            files.push(registered); send(200, registered); return
          }
          throw Error(`Unexpected gateway request: ${method} ${request.url}`)
        } catch (error) {
          rejected = error
          if (!response.headersSent) send(500, { code: 'fixture_mismatch', reason: '夹具不认识这个请求' })
          else response.end()
        }
      })()
    },
  })
  await writeMuseSession(join(home, 'session.json'), { baseUrl, username, cookie })
  await ctx.plugin(account, account.Config({ baseUrl, accountHome: home, connectors: true })).await()
  // The owner's own yes on the money card, which the upload asks for under every permission mode.
  ctx.on('approval/request', async (request, next) => request.money === true && request.toolName === 'drama_shell_upload'
    ? 'allowed-once' : next())
  ctx.on('agent/turn-stopping', async ({ agent }) => {
    if (rejected) throw rejected
    const cwd = agent.session.header.cwd
    const events = agent.session.snapshotEvents()
    const asked = events.filter(event => event.type === 'approval/asked')
    assert.equal(asked.length, 1)
    // The card names the drama as 剧壳 will hold it, and every file with its episode, before anything is created.
    const said = asked[0]?.data.reason ?? ''
    assert.match(said, /^上传到剧壳：新建《雨夜》，传 4 个文件，共 \d/u)
    assert.match(said, /《雨夜》，2 集，真人漫剧；用剧壳账号「王龙」建/u)
    assert.match(said, /成片 2 个：/u)
    assert.match(said, /第1集\.mp4 → 第 1 集/u)
    assert.match(said, /第2集\.mp4 → 第 2 集/u)
    assert.match(said, /剧本 1 个：\n· 雨夜剧本\.docx/u)
    assert.match(said, /主角 1 个：\n· 海报\/主角-林夏\.png/u)
    assert.match(said, /不传：\n· 笔记\.psd（不是能传的类型）/u)
    // One create under the request the record kept, then one registration per file, each file's bytes at its own address.
    const creates = calls.filter(call => call.method === 'PUT' && call.path.startsWith('/drama-shell/creates/'))
    assert.equal(creates.length, 1)
    const record = JSON.parse(await readFile(join(cwd, FOLDER, '.剧壳上传.json'), 'utf8'))
    assert.equal(record.dramaId, DRAMA)
    assert.equal(record.create, null)
    assert.match(creates[0]?.path ?? '', /^\/drama-shell\/creates\/[A-Za-z0-9_-]{16,64}$/u)
    const registered = calls.filter(call => call.path === `/drama-shell/dramas/${DRAMA}/files` && call.method === 'POST')
    assert.deepEqual(registered.map(call => call.body.file_name), ['第1集.mp4', '第2集.mp4', '雨夜剧本.docx', '主角-林夏.png'])
    assert.deepEqual(registered.map(call => call.body.episode_no ?? null), [1, 2, null, null])
    for (const call of registered) assert.equal(call.body.file_md5, await md5(join(cwd, FOLDER, ...call.body.file_name === '主角-林夏.png' ? ['海报', '主角-林夏.png'] : [call.body.file_name])))
    assert.deepEqual(stored.map(item => item.bytes), [7, 7, 6, 4])
    assert.deepEqual(stored.map(item => item.path), ['第1集.mp4', '第2集.mp4', '雨夜剧本.docx', '主角-林夏.png'].map(name => `/tos/muse-shell/${encodeURIComponent(name)}`))
    assert.ok(!JSON.stringify(events).includes(token))
    // The request id is chosen per run, so the proof names it by role.
    const named = call => `${call.method} ${call.path.replace(/^\/drama-shell\/creates\/[A-Za-z0-9_-]{16,64}$/u, '/drama-shell/creates/<request>')}`
    await writeFile(join(cwd, 'upload-proof.json'), `${JSON.stringify({ gatewayCalls: calls.map(named), storedBytes: stored.map(item => item.bytes),
      registeredFiles: registered.length, createdOnce: creates.length === 1, connectorTokenOnDesktop: false }, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
  })
}
