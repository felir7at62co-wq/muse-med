// The studio as a provider: what it reads, and what it refuses to guess. Run with: node --test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { jingliuProvider } from '../src/jingliu-provider.ts'

/** A studio that answers each read workflow from a table, and remembers what it was asked. */
function studio(answers) {
  const asked = []
  const read = async (workflow, args) => { asked.push([workflow, args]); return answers[workflow](args) }
  return { read, asked }
}

test('a job is read by its id, and its states and progress are mapped', async () => {
  const states = { pending: 'queued', running: 'running', done: 'ready', failed: 'failed', cancelled: 'cancelled' }
  for (const [studioState, state] of Object.entries(states)) {
    const { read, asked } = studio({ get_job: () => ({ ok: true, job_id: 'j1', status: studioState, progress: 40, error: studioState === 'failed' ? '参考图被判违规' : null, result: {} }) })
    assert.deepEqual(await jingliuProvider(read).status('j1'), studioState === 'failed' ? { state, progress: 0.4, error: '参考图被判违规' } : { state, progress: 0.4 })
    assert.deepEqual(asked, [['get_job', { job_id: 'j1' }]])
  }
})

test('progress stays between 0 and 1', async () => {
  const at = value => jingliuProvider(studio({ get_job: () => ({ ok: true, status: 'running', progress: value }) }).read).status('j1')
  assert.equal((await at(150)).progress, 1)
  assert.equal((await at(-5)).progress, 0)
})

test('a state or a progress that is not known is refused, not guessed', async () => {
  await assert.rejects(jingliuProvider(studio({ get_job: () => ({ ok: true, status: 'paused', progress: 1 }) }).read).status('j1'), /not known: paused/u)
  await assert.rejects(jingliuProvider(studio({ get_job: () => ({ ok: true, status: 'running' }) }).read).status('j1'), /no job progress/u)
})

test('a refusal or a bad answer from the studio is an error with its own words', async () => {
  await assert.rejects(jingliuProvider(studio({ get_job: () => ({ ok: false, error: '任务不存在: j9' }) }).read).status('j9'), /任务不存在: j9/u)
  await assert.rejects(jingliuProvider(studio({ get_job: () => 'oops' }).read).status('j1'), /no job/u)
  await assert.rejects(jingliuProvider(studio({ get_shot: () => null }).read).version('s1'), /no shot/u)
})

test('the video of a shot is its address and its length in milliseconds, or nothing', async () => {
  const shot = fields => jingliuProvider(studio({ get_shot: () => ({ ok: true, id: 's1', ...fields }) }).read).version('s1')
  assert.deepEqual(await shot({ video_url: '/fw/media/generated/a.mp4', duration_sec: 4.4 }), { source: '/fw/media/generated/a.mp4', durationMs: 4400 })
  assert.equal(await shot({ video_url: null, duration_sec: 4.4 }), undefined)
  assert.equal(await shot({ video_url: '', duration_sec: 4.4 }), undefined)
  assert.equal(await shot({ video_url: '/fw/media/generated/a.mp4', duration_sec: null }), undefined)
  assert.equal(await shot({ video_url: '/fw/media/generated/a.mp4', duration_sec: 0 }), undefined)
})

test('without a way to read the ledger the cost of a job is unknown, never 0', async () => {
  assert.deepEqual(await jingliuProvider(studio({}).read).cost('j1'), { state: 'unknown' })
  assert.deepEqual(await jingliuProvider(studio({}).read, async () => ({ state: 'settled', fen: 860 })).cost('j1'), { state: 'settled', fen: 860 })
})
