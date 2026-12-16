/** A read-only MediaKit capacity sample through the actual desktop generation tool. */
import { importSnapshotModule } from '../muse-fixture-import.mjs'

const { mountMuseGenerationTools, MuseGenerationUploads } = await importSnapshotModule(
  new URL('../../../packages/host/muse-account/src/generation-tools.ts', import.meta.url),
  new URL('../../../packages/host/muse-account/lib/types/generation-tools.js', import.meta.url),
)

export const name = 'snapshot-media-capacity'
export const inject = ['tools']

/** @param {import('@deepseek-ai/cordis').Context} ctx - Snapshot Loader context. */
export function apply(ctx) {
  const unavailable = () => { throw new Error('A capacity read must not send any other request') }
  const client = {
    quote: unavailable, submit: unavailable, job: unavailable, list: unavailable, media: unavailable, models: unavailable,
    quota: unavailable, upload: unavailable,
    async mediaCapacity() {
      return { limit: 20, occupied: 20, confirmed: 20, available: 0, waiting: 3, own_waiting: 1,
        state: 'full', sampled_at: '2026-12-02T00:00:00.000Z' }
    },
  }
  mountMuseGenerationTools(ctx, client, new MuseGenerationUploads(client), { imageFamily: 'gpt-image', imageWaitMs: 0, jobWaitMs: 1000,
    pollMs: 10, maxItems: 3, concurrency: 2, directory: 'source/media/generated', maxDownloadBytes: 1024,
    downloadTimeoutMs: 1000, ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe', commandTimeoutMs: 1000,
    graceMs: 100, maxOutputBytes: 1024, videoGeneration: true })
}
