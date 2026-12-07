/** Replay the shipped video_project tool against the real loopback gateway routes and a private episode store. */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createVideoProjectsHttp } from '../../../services/muse-accounts/video-projects-http.mjs'
import { createVideoProjectStore } from '../../../services/muse-accounts/video-projects-store.mjs'
import { importSnapshotModule } from '../muse-fixture-import.mjs'

const { MuseGenerationClient } = await importSnapshotModule(
  new URL('../../../packages/host/muse-account/src/generation.ts', import.meta.url),
  new URL('../../../packages/host/muse-account/lib/types/generation.js', import.meta.url),
)
const { mountMuseVideoProjectTools } = await importSnapshotModule(
  new URL('../../../packages/host/muse-account/src/video-project-tools.ts', import.meta.url),
  new URL('../../../packages/host/muse-account/lib/types/video-project-tools.js', import.meta.url),
)

export const name = 'snapshot-video-project-shots'
export const inject = ['tools']

const account = 'snapshot-editor', cookie = '__Host-muse=snapshot-video-shots', now = 1_788_699_447_886
const project = 'pj_0000000000000001', episode = 'ep_0000000000000001'
const first = 'sh_0000000000000001', second = 'sh_0000000000000002'
const path = '/api/muse/video-projects/episodes/' + episode + '/shots'

/**
 * Provide a signed-in reader and change the episode after the second page is sent.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Shipped Headless Loader context.
 * @returns {Promise<void>} Completion after publishing the tool.
 */
export async function apply(ctx) {
  const db = new DatabaseSync(':memory:')
  const store = createVideoProjectStore(db, { now: () => now })
  const route = createVideoProjectsHttp({ store })
  const reads = []
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.headers.cookie !== cookie || new URL(req.url, 'http://localhost').pathname !== path) {
      res.writeHead(404, { 'content-type': 'application/json' }).end('{"code":"not_found","reason":"Unexpected fixture route"}')
      return
    }
    void route.handle(req, res, { path, session: { id: account } }).then(() => {
      reads.push([req.url, res.statusCode])
      if (reads.length === 2) store.updateShot(second, 1, { prompt: '灯亮后，人物走入画面。' })
    }).catch(error => res.destroy(error))
  })
  ctx.effect(() => async () => {
    try {
      if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    } finally {
      store.close()
    }
  }, 'close snapshot video project gateway')

  db.prepare('INSERT INTO projects(id,owner,name,rev,created_at,updated_at) VALUES(?,?,?,1,?,?)')
    .run(project, account, '分页示例', now, now)
  db.prepare('INSERT INTO episodes(id,project_id,number,shot_order_json,rev,created_at,updated_at) VALUES(?,?,1,?,1,?,?)')
    .run(episode, project, JSON.stringify([first, second]), now, now)
  const shot = db.prepare('INSERT INTO shots(id,project_id,episode_id,seconds,prompt,rev,created_at,updated_at) VALUES(?,?,?,2,?,1,?,?)')
  shot.run(first, project, episode, '门口，人物停步。', now, now)
  shot.run(second, project, episode, '灯亮，人物走入画面。', now, now)

  await once(server.listen(0, '127.0.0.1'), 'listening')
  const baseUrl = 'http://127.0.0.1:' + server.address().port
  const sessionFile = join(process.env.DSH_HOME, 'video-project-session.json')
  await writeFile(sessionFile, JSON.stringify({ baseUrl, cookie, revision: 'snapshot', username: account }), { flag: 'wx', mode: 0o600 })
  const client = new MuseGenerationClient({
    baseUrl, sessionFile, requestTimeoutMs: 10_000, uploadTimeoutMs: 10_000, portraitSubmitTimeoutMs: 10_000, maxReplyBytes: 1024 * 1024,
    maxImageBytes: 1024, maxVideoBytes: 1024,
  })
  ctx.effect(() => mountMuseVideoProjectTools(ctx, client), 'mount video_project for snapshot')

  ctx.on('agent/turn-stopping', () => {
    const next = path + '?cursor=' + episode + '.1.1&limit=1'
    assert.deepEqual(reads, [[path + '?limit=1', 200], [next, 200], [next, 409]])
  })
}
