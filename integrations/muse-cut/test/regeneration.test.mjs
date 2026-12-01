// Following the jobs that make new versions of shots. Runs in the repository's vitest suite.
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { Cut } from '../src/cut.ts'
import { Regenerations } from '../src/regeneration.ts'

const span = (video, from, to) => ({ video, from, to })
const A0 = { key: 'A0', video: 'A', from: 0, to: 13900, source: 'a0', lo: 0, hi: 13900 }

/** A gateway whose jobs the test sets, and that counts the reads. */
class Gateway {
  jobs = new Map()
  broken = new Set()
  reads = 0
  async read(id) {
    this.reads += 1
    if (this.broken.has(id)) throw new Error('the gateway did not answer')
    return this.jobs.get(id) ?? job(id, {})
  }
  set(id, fields) { this.jobs.set(id, job(id, fields)) }
}
const job = (id, fields) => ({ job_id: id, request_id: `req-${id}`, kind: 'video', state: 'queued', outputs: [], cost: { fen: null, state: 'unpriced' }, ...fields })
const video = (ref, sec) => ({ ref, type: 'video', ...(sec === undefined ? {} : { sec }) })
const exact = fen => ({ fen, state: 'exact' })
const SHOTS = [{ clipId: 'a2', shotId: 's2', span: span('A', 4100, 8667) }]
const SHOT3 = { clipId: 'a3', shotId: 's3', span: span('A', 8667, 13900) }

test('following a job twice follows it once', () => {
  const regen = new Regenerations(new Gateway())
  const first = regen.follow('j1', SHOTS)
  assert.deepEqual([first.state, first.progress, first.cost.state], ['queued', 0, 'unknown'])
  assert.equal(regen.follow('j1', []), first)
  assert.equal(regen.jobs().length, 1)
})

test('progress is followed, and a finished job gives its versions once', async () => {
  const gateway = new Gateway()
  const regen = new Regenerations(gateway)
  regen.follow('j1', SHOTS)
  gateway.set('j1', { state: 'running', progress: 0.4 })
  await regen.refresh()
  assert.deepEqual([regen.job('j1').state, regen.job('j1').progress], ['running', 0.4])
  assert.deepEqual(regen.takes('j1'), [], 'nothing to adopt yet')
  gateway.set('j1', { state: 'done', outputs: [video('ref-s2', 4.4)], cost: exact(860) })
  await regen.refresh()
  assert.deepEqual(regen.takes('j1'), [{ key: 'j1', video: 'A', from: 4100, to: 8667, source: 'ref-s2', lo: 0, hi: 4400 }])
  assert.equal(regen.job('j1').cost.fen, 860)
  const reads = gateway.reads
  await regen.refresh()
  assert.equal(gateway.reads, reads, 'a final job with a settled price is not read again')
})

test('progress is only what the supplier reports: 0 until ready, 1 when ready', async () => {
  const gateway = new Gateway()
  const regen = new Regenerations(gateway)
  regen.follow('j1', SHOTS)
  gateway.set('j1', { state: 'running' })
  await regen.refresh()
  assert.equal(regen.job('j1').progress, 0)
  gateway.set('j1', { state: 'done', outputs: [video('r', 4)] })
  await regen.refresh()
  assert.equal(regen.job('j1').progress, 1)
})

test('a shot split while its version is made takes it in both halves', async () => {
  const gateway = new Gateway()
  const regen = new Regenerations(gateway)
  const cut = new Cut([{ id: 'a2', span: span('A', 4100, 8667), take: A0, shot: 's2' }])
  regen.follow('j1', SHOTS)
  cut.splitAt(2000)
  gateway.set('j1', { state: 'done', outputs: [video('new.mp4', 4.567)] })
  await regen.refresh()
  const [take] = regen.takes('j1')
  assert.deepEqual(cut.clips().map(clip => cut.adopt(clip.id, take)), [true, true])
  assert.deepEqual(cut.clips().map(clip => [clip.id, clip.source, clip.take, clip.inMs, clip.outMs]), [['a2', 'new.mp4', 'j1', 0, 2000], ['a2~2', 'new.mp4', 'j1', 2000, 4567]])
})

test('a failed job gives no versions and says why; an exact 0 price stays settled 0', async () => {
  const gateway = new Gateway()
  const regen = new Regenerations(gateway)
  regen.follow('j1', SHOTS)
  gateway.set('j1', { state: 'failed', progress: 0.3, error: { kind: 'policy', text: 'reference image 2 was rejected' }, cost: exact(0) })
  await regen.refresh()
  const j = regen.job('j1')
  assert.deepEqual([j.state, j.error, j.cost, j.versions], ['failed', 'reference image 2 was rejected', { state: 'settled', fen: 0 }, {}])
  assert.deepEqual(regen.takes('j1'), [])
  assert.deepEqual(regen.spent(), { settledFen: 0, estimatedFen: 0, refundedFen: 0, unknownJobs: 0, complete: true })
})

test('a canceled job is cancelled and final', async () => {
  const gateway = new Gateway()
  const regen = new Regenerations(gateway)
  regen.follow('j1', SHOTS)
  gateway.set('j1', { state: 'canceled', cost: exact(0) })
  await regen.refresh()
  assert.equal(regen.job('j1').state, 'cancelled')
  assert.equal(regen.spent().complete, true)
})

test('an uncertain job stays non-final and names its request id; it is never failed or ready', async () => {
  const gateway = new Gateway()
  const regen = new Regenerations(gateway)
  regen.follow('j1', SHOTS)
  gateway.set('j1', { state: 'uncertain', outputs: [video('x', 4)] })
  await regen.refresh()
  const j = regen.job('j1')
  assert.deepEqual([j.state, j.versions], ['queued', {}])
  assert.match(j.problem, /unknown/u)
  assert.match(j.problem, /req-j1/u)
  assert.deepEqual(regen.takes('j1'), [])
  assert.equal(regen.spent().complete, false)
  gateway.set('j1', { state: 'done', outputs: [video('v', 4)] })
  await regen.refresh()
  assert.deepEqual([regen.job('j1').state, regen.job('j1').problem], ['ready', undefined], 'the next read settles it')
})

test('a read that fails keeps the job as it was, and the next read clears the problem', async () => {
  const gateway = new Gateway()
  const regen = new Regenerations(gateway)
  regen.follow('j1', SHOTS)
  regen.follow('j2', [SHOT3])
  gateway.set('j1', { state: 'running', progress: 0.2 })
  gateway.set('j2', { state: 'running', progress: 0.5 })
  await regen.refresh()
  gateway.broken.add('j1')
  gateway.set('j2', { state: 'running', progress: 0.7 })
  await regen.refresh()
  assert.deepEqual([regen.job('j1').progress, regen.job('j1').problem], [0.2, 'the gateway did not answer'])
  assert.deepEqual([regen.job('j2').progress, regen.job('j2').problem], [0.7, undefined], 'the other job still refreshed')
  gateway.broken.delete('j1')
  await regen.refresh()
  assert.equal(regen.job('j1').problem, undefined)
})

test('video outputs go to the shots in order; images are skipped; a missing one is flagged', async () => {
  const gateway = new Gateway()
  const regen = new Regenerations(gateway)
  regen.follow('j1', [...SHOTS, SHOT3])
  gateway.set('j1', { state: 'done', outputs: [{ ref: 'cover', type: 'image' }, video('first', 4.4), video('second', 5.2335)] })
  await regen.refresh()
  assert.deepEqual(regen.job('j1').versions, { s2: { source: 'first', durationMs: 4400 }, s3: { source: 'second', durationMs: 5234 } })
  assert.equal(regen.job('j1').error, undefined)
  regen.follow('j2', [...SHOTS, SHOT3])
  gateway.set('j2', { state: 'done', outputs: [video('only', 4)] })
  await regen.refresh()
  assert.match(regen.job('j2').error, /s3/u)
  assert.deepEqual(regen.takes('j2').map(take => take.source), ['only'])
})

test('an output without a length covers the stretch that was asked for', async () => {
  const gateway = new Gateway()
  const regen = new Regenerations(gateway)
  regen.follow('j1', SHOTS)
  gateway.set('j1', { state: 'done', outputs: [video('r')] })
  await regen.refresh()
  assert.deepEqual(regen.takes('j1').map(take => [take.lo, take.hi]), [[0, 4567]])
})

test('a final job is read for its price until it is settled', async () => {
  const gateway = new Gateway()
  const regen = new Regenerations(gateway)
  regen.follow('j1', SHOTS)
  gateway.set('j1', { state: 'done', outputs: [video('s2.mp4', 4.4)], cost: { fen: 900, state: 'estimated' } })
  await regen.refresh()
  assert.deepEqual(regen.job('j1').cost, { state: 'estimated', fen: 900 })
  gateway.set('j1', { state: 'running', outputs: [], cost: exact(860) })
  await regen.refresh()
  assert.deepEqual([regen.job('j1').cost, regen.job('j1').state, regen.takes('j1').length], [{ state: 'settled', fen: 860 }, 'ready', 1], 'only the price moved on')
  const reads = gateway.reads
  await regen.refresh()
  assert.equal(gateway.reads, reads)
})

test('an unpriced job, or one with no amount, is unknown and not 0', async () => {
  const gateway = new Gateway()
  const regen = new Regenerations(gateway)
  regen.follow('j1', SHOTS)
  regen.follow('j2', SHOTS)
  gateway.set('j1', { state: 'done', outputs: [video('a', 4)], cost: { fen: 0, state: 'unpriced' } })
  gateway.set('j2', { state: 'done', outputs: [video('b', 4)], cost: { fen: null, state: 'exact' } })
  await regen.refresh()
  assert.deepEqual([regen.job('j1').cost, regen.job('j2').cost], [{ state: 'unknown' }, { state: 'unknown' }])
  assert.deepEqual(regen.spent(), { settledFen: 0, estimatedFen: 0, refundedFen: 0, unknownJobs: 2, complete: false })
})

test('what the jobs cost is at least, until every job is final and every price settled', async () => {
  const gateway = new Gateway()
  const regen = new Regenerations(gateway)
  assert.deepEqual(regen.spent(), { settledFen: 0, estimatedFen: 0, refundedFen: 0, unknownJobs: 0, complete: true })
  for (const id of ['j1', 'j2', 'j3', 'j4']) regen.follow(id, SHOTS)
  gateway.set('j1', { state: 'done', outputs: [video('a', 4)], cost: exact(800) })
  gateway.set('j2', { state: 'failed', error: { kind: 'x', text: 'x' }, cost: exact(0) })
  gateway.set('j3', { state: 'running', progress: 0.5, cost: { fen: 400, state: 'estimated' } })
  gateway.set('j4', { state: 'done', outputs: [video('d', 4)] })
  await regen.refresh()
  assert.deepEqual(regen.spent(), { settledFen: 800, estimatedFen: 400, refundedFen: 0, unknownJobs: 1, complete: false }, 'j4 has no price: unknown, not 0')
  gateway.set('j3', { state: 'done', outputs: [video('c', 4)], cost: exact(390) })
  gateway.set('j4', { state: 'done', outputs: [video('d', 4)], cost: exact(100) })
  await regen.refresh()
  assert.deepEqual(regen.spent(), { settledFen: 1290, estimatedFen: 0, refundedFen: 0, unknownJobs: 0, complete: true })
})
