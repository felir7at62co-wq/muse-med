/** Exercise video model discovery and cancellation before submitting with an in-memory model table. */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { importSnapshotModule } from '../muse-fixture-import.mjs'

const { MuseVideoBatches } = await importSnapshotModule(
  new URL('../../../packages/host/muse-account/src/video-batch.ts', import.meta.url),
  new URL('../../../packages/host/muse-account/lib/types/video-batch.js', import.meta.url),
)
const { mountMuseVideoTools } = await importSnapshotModule(
  new URL('../../../packages/host/muse-account/src/video-tools.ts', import.meta.url),
  new URL('../../../packages/host/muse-account/lib/types/video-tools.js', import.meta.url),
)

export const name = 'snapshot-video-shot-seconds'
export const inject = ['tools']

/**
 * Supply one continuous and one sparse list. Only the final, valid choice can reach the synthetic price and approval.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Headless tool registry and lifecycle.
 * @returns {Promise<void>} Completion after loading the empty batch store and mounting the tools.
 */
export async function apply(ctx) {
  const limits = { maxEpisodes: 2, maxShots: 10 }
  const models = [
    { id: 'range-video', status: 'available', durations: Array.from({ length: 12 }, (_, index) => index + 4) },
    { id: 'listed-video', status: 'available', durations: [4, 8, 12, 15] },
  ]
  let estimates = 0, confirmations = 0, changes = 0, submissions = 0
  const unexpected = () => {
    submissions++
    assert.fail('No submission may follow a change of login')
  }
  const client = {
    models: async () => {
      if (confirmations > changes) {
        changes++
        ctx.emit('muse-account/session-changed')
      }
      return { video: { models } }
    },
    videoEstimate: async (items) => {
      estimates++
      assert.deepEqual(items.map(item => [item.model, item.duration_sec, item.shots]), [['range-video', 7, 1]])
      return { fen: 700, basis: 'fixture', items: [{ fen: 700, basis: 'fixture' }] }
    },
    submit: unexpected,
    job: unexpected,
    videoProject: unexpected,
  }
  const batches = new MuseVideoBatches({
    ...limits, client, folder: join(process.env.DSH_HOME, 'video-batches'),
    concurrency: 1, pollMs: 1000, capFallbackPercent: 6, stoppedShownMs: 60_000,
    upload: unexpected, notify: unexpected, detach: unexpected, warn: unexpected,
  })
  ctx.effect(() => () => batches.dispose(), 'close the snapshot video batch store')
  await batches.load()
  ctx.provide('museSpend', { ask: async () => {
    confirmations++
    return { go: true }
  } })
  mountMuseVideoTools(ctx, batches, limits, undefined)
  ctx.on('agent/turn-stopping', () => {
    assert.deepEqual({ estimates, confirmations, changes, submissions }, { estimates: 1, confirmations: 1, changes: 1, submissions: 0 })
  })
}
