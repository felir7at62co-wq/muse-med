/** Read a single original job, its compact batch row and a later page through the shipped generation tool. */
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { generationObservation, providerObservationPatch } from '../../../services/muse-accounts/generation-observation.mjs'
import { importSnapshotModule } from '../muse-fixture-import.mjs'

const { MuseGenerationClient } = await importSnapshotModule(
  new URL('../../../packages/host/muse-account/src/generation.ts', import.meta.url),
  new URL('../../../packages/host/muse-account/lib/types/generation.js', import.meta.url),
)
const { mountMuseGenerationTools, MuseGenerationUploads } = await importSnapshotModule(
  new URL('../../../packages/host/muse-account/src/generation-tools.ts', import.meta.url),
  new URL('../../../packages/host/muse-account/lib/types/generation-tools.js', import.meta.url),
)

/** Cordis name for this scenario. */
export const name = 'snapshot-provider-observation'
/** Use the profile's tool registry. */
export const inject = ['tools']

/**
 * Route the generation client's GETs to observations made at fixed local times.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Headless profile context.
 */
export async function apply(ctx) {
  const baseUrl = 'https://generation.invalid'
  const sessionFile = join(process.env.DSH_HOME, 'generation-reader.json')
  const cookie = '__Host-muse=snapshot-generation-reader'
  await writeFile(sessionFile, JSON.stringify({ baseUrl, cookie, username: 'snapshot-reader', revision: 'snapshot' }),
    { flag: 'wx', mode: 0o600 })

  const at = Date.UTC(2026, 11, 13, 10, 22, 33)
  const row = { kind: 'video', status: 'running', upstream_task_id: 'private-sample' }
  const job = (job_id, current) => ({ job_id, kind: current.kind, state: current.status, ...generationObservation(current), outputs: [] })
  const reads = []
  const root = '/api/muse/gen/jobs'
  const fetcher = async (url, init) => {
    const path = url.pathname + url.search
    reads.push([init.method, path])
    assert.equal(url.origin, baseUrl)
    assert.equal(init.headers.cookie, cookie)
    assert.equal(init.method, 'GET')
    if (path === root + '/g-sample') {
      const first = reads.length === 1
      const report = first ? { state: 'queued' } : { state: 'running', progress: 0.451 }
      Object.assign(row, providerObservationPatch(row, report, at - (first ? 10_000 : 5000)))
      return Response.json(job('g-sample', row))
    }
    assert.equal(path, root + '?kind=video&limit=3')
    const finished = job('g-finished', { ...row, status: 'done' })
    Object.assign(row, providerObservationPatch(row, { state: 'queued' }, at))
    return Response.json({ items: [job('g-sample', row), finished, job('g-legacy', { kind: 'video', status: 'running' })], next: null })
  }
  const client = new MuseGenerationClient({ baseUrl, sessionFile, fetcher, requestTimeoutMs: 10_000, uploadTimeoutMs: 10_000,
    portraitSubmitTimeoutMs: 10_000, maxReplyBytes: 65_536, maxImageBytes: 1024, maxVideoBytes: 1024 })
  mountMuseGenerationTools(ctx, client, new MuseGenerationUploads(client), {
    imageFamily: 'gpt-image', imageWaitMs: 0, pollMs: 10, jobWaitMs: 1000, maxItems: 3, concurrency: 2,
    directory: 'source/media/generated', maxDownloadBytes: 1_048_576, downloadTimeoutMs: 20_000,
    ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe', commandTimeoutMs: 50_000, graceMs: 1000,
    maxOutputBytes: 65_536, videoGeneration: false,
  })
  ctx.on('agent/turn-stopping', () => {
    assert.deepEqual(reads, [['GET', root + '/g-sample'], ['GET', root + '/g-sample'], ['GET', root + '?kind=video&limit=3']])
  })
}
