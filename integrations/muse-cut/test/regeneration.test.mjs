// Following the jobs that make new versions of shots. Run with: node --test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Cut } from '../src/cut.ts'
import { Regenerations } from '../src/regeneration.ts'

const span = (video, from, to) => ({ video, from, to })
const A0 = { key: 'A0', video: 'A', from: 0, to: 13900, source: 'a0', lo: 0, hi: 13900 }

/** A provider whose answers the test sets, and that counts what it was asked. */
class Studio {
  statuses = new Map()
  versions = new Map()
  costs = new Map()
  broken = new Set()
  asked = { status: 0, version: 0 }
  async status(id) {
    this.asked.status += 1
    if (this.broken.has(id)) throw new Error('the studio did not answer')
    return this.statuses.get(id) ?? { state: 'queued', progress: 0 }
  }
  async version(shot) { this.asked.version += 1; return this.versions.get(shot) }
  async cost(id) { return this.costs.get(id) ?? { state: 'unknown' } }
}
const SHOTS = [{ clipId: 'a2', shotId: 's2', span: span('A', 4100, 8667) }]

test('following a job twice follows it once', () => {
  const regen = new Regenerations(new Studio())
  const first = regen.follow('j1', SHOTS)
  assert.deepEqual([first.state, first.progress, first.cost.state], ['queued', 0, 'unknown'])
  assert.equal(regen.follow('j1', []), first)
  assert.equal(regen.jobs().length, 1)
})

test('progress is followed, and a finished job gives its versions once', async () => {
  const studio = new Studio()
  const regen = new Regenerations(studio)
  regen.follow('j1', SHOTS)
  studio.statuses.set('j1', { state: 'running', progress: 0.4 })
  await regen.refresh()
  assert.deepEqual([regen.job('j1').state, regen.job('j1').progress], ['running', 0.4])
  assert.deepEqual(regen.takes('j1'), [], 'nothing to adopt yet')
  studio.statuses.set('j1', { state: 'ready', progress: 1 })
  studio.versions.set('s2', { source: '/fw/media/generated/s2.mp4', durationMs: 4400 })
  studio.costs.set('j1', { state: 'settled', fen: 860 })
  await regen.refresh()
  assert.deepEqual(regen.takes('j1'), [{ key: 'j1', video: 'A', from: 4100, to: 8667, source: '/fw/media/generated/s2.mp4', lo: 0, hi: 4400 }])
  assert.equal(regen.job('j1').cost.fen, 860)
  const asked = { ...studio.asked }
  await regen.refresh()
  assert.deepEqual(studio.asked, asked, 'a final job with a settled price is not asked about again')
})

test('a shot split while its version is made takes it in both halves', async () => {
  const studio = new Studio()
  const regen = new Regenerations(studio)
  const cut = new Cut([{ id: 'a2', span: span('A', 4100, 8667), take: A0, shot: 's2' }])
  regen.follow('j1', [{ clipId: 'a2', shotId: 's2', span: span('A', 4100, 8667) }])
  cut.splitAt(2000)
  studio.statuses.set('j1', { state: 'ready', progress: 1 })
  studio.versions.set('s2', { source: 'new.mp4', durationMs: 4567 })
  await regen.refresh()
  const [take] = regen.takes('j1')
  assert.deepEqual(cut.clips().map(clip => cut.adopt(clip.id, take)), [true, true])
  assert.deepEqual(cut.clips().map(clip => [clip.id, clip.source, clip.take, clip.inMs, clip.outMs]), [['a2', 'new.mp4', 'j1', 0, 2000], ['a2~2', 'new.mp4', 'j1', 2000, 4567]])
})

test('a failed job gives no versions and says why', async () => {
  const studio = new Studio()
  const regen = new Regenerations(studio)
  regen.follow('j1', SHOTS)
  studio.statuses.set('j1', { state: 'failed', progress: 0.3, error: '参考图 2 被判违规' })
  studio.costs.set('j1', { state: 'refunded', fen: 860 })
  await regen.refresh()
  const job = regen.job('j1')
  assert.deepEqual([job.state, job.error, job.cost.state, studio.asked.version], ['failed', '参考图 2 被判违规', 'refunded', 0])
  assert.deepEqual(regen.takes('j1'), [])
})

test('a read that fails keeps the job as it was, and the next read clears the problem', async () => {
  const studio = new Studio()
  const regen = new Regenerations(studio)
  regen.follow('j1', SHOTS)
  regen.follow('j2', [{ clipId: 'a3', shotId: 's3', span: span('A', 8667, 13900) }])
  studio.statuses.set('j1', { state: 'running', progress: 0.2 })
  studio.statuses.set('j2', { state: 'running', progress: 0.5 })
  await regen.refresh()
  studio.broken.add('j1')
  studio.statuses.set('j2', { state: 'running', progress: 0.7 })
  await regen.refresh()
  assert.deepEqual([regen.job('j1').progress, regen.job('j1').problem], [0.2, 'the studio did not answer'])
  assert.deepEqual([regen.job('j2').progress, regen.job('j2').problem], [0.7, undefined], 'the other job still refreshed')
  studio.broken.delete('j1')
  await regen.refresh()
  assert.equal(regen.job('j1').problem, undefined)
})

test('a finished job whose shot has no video is flagged, and only the shots with a video give takes', async () => {
  const studio = new Studio()
  const regen = new Regenerations(studio)
  regen.follow('j1', [...SHOTS, { clipId: 'a3', shotId: 's3', span: span('A', 8667, 13900) }])
  studio.statuses.set('j1', { state: 'ready', progress: 1 })
  studio.versions.set('s3', { source: 's3.mp4', durationMs: 5233 })
  await regen.refresh()
  assert.match(regen.job('j1').error, /s2/u)
  assert.deepEqual(regen.takes('j1').map(take => take.source), ['s3.mp4'])
})

test('a final job is asked what it cost until the price is settled, but its state is not read again', async () => {
  const studio = new Studio()
  const regen = new Regenerations(studio)
  regen.follow('j1', SHOTS)
  studio.statuses.set('j1', { state: 'ready', progress: 1 })
  studio.versions.set('s2', { source: 's2.mp4', durationMs: 4400 })
  studio.costs.set('j1', { state: 'estimated', fen: 900 })
  await regen.refresh()
  assert.equal(regen.job('j1').cost.state, 'estimated')
  const asked = { ...studio.asked }
  studio.costs.set('j1', { state: 'settled', fen: 860 })
  await regen.refresh()
  assert.deepEqual([regen.job('j1').cost, studio.asked], [{ state: 'settled', fen: 860 }, asked], 'the price moved on; state and versions were not read again')
  assert.equal(regen.takes('j1').length, 1)
})

test('what the jobs cost is at least, until every job is final and every price settled or refunded', async () => {
  const studio = new Studio()
  const regen = new Regenerations(studio)
  assert.deepEqual(regen.spent(), { settledFen: 0, estimatedFen: 0, refundedFen: 0, unknownJobs: 0, complete: true })
  regen.follow('j1', SHOTS)
  regen.follow('j2', SHOTS)
  regen.follow('j3', SHOTS)
  regen.follow('j4', SHOTS)
  studio.statuses.set('j1', { state: 'ready', progress: 1 })
  studio.statuses.set('j2', { state: 'failed', progress: 0, error: 'x' })
  studio.statuses.set('j3', { state: 'running', progress: 0.5 })
  studio.statuses.set('j4', { state: 'ready', progress: 1 })
  studio.costs.set('j1', { state: 'settled', fen: 800 })
  studio.costs.set('j2', { state: 'refunded', fen: 500 })
  studio.costs.set('j3', { state: 'estimated', fen: 400 })
  await regen.refresh()
  assert.deepEqual(regen.spent(), { settledFen: 800, estimatedFen: 400, refundedFen: 500, unknownJobs: 1, complete: false }, 'j4 has no price: unknown, not 0')
  studio.statuses.set('j3', { state: 'ready', progress: 1 })
  studio.costs.set('j3', { state: 'settled', fen: 390 })
  studio.costs.set('j4', { state: 'settled', fen: 100 })
  await regen.refresh()
  assert.deepEqual(regen.spent(), { settledFen: 1290, estimatedFen: 0, refundedFen: 500, unknownJobs: 0, complete: true })
})
