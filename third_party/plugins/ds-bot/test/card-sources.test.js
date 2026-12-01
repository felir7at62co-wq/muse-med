// The services generated cards may read: what each one answers, and that they are offered
// to dsh-visualize's bridge.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { cardSources, failureOf, spendTotals } from '../src/host/card-sources.js'
import { fakeContext } from './fake-ctx.js'

const drama = (id, title, state, episode, total, extra = {}) => ({
  work: { id: `hongguo:${id}`, sourceId: String(id), title, tags: [], episodeCount: total }, evaluation: null, script: null,
  job: { workId: `hongguo:${id}`, state, lane: 'new', requestedBy: null, progress: episode === null ? null : { episode, totalEpisodes: total }, ...extra },
})
const summary = { stock: 130, queued: 11, active: 2, failures: 1, rejected: 4, candidates: 20, addedToday: 3 }

function station() {
  const state = { active: [drama(1, '闪婚后被大佬宠上天', 'transcribing', 17, 40), drama(2, '重生之我在片场当替身', 'downloading', null, 60)], all: [], calls: [], failure: undefined }
  return {
    state,
    async dataStock(request) {
      state.calls.push(request)
      if (state.failure !== undefined) throw state.failure
      const items = request.filter === 'active' ? state.active : state.all
      return { summary: { ...summary, active: state.active.length }, items, total: items.length, page: 1, limit: request.limit }
    },
  }
}

const zone = 'Asia/Shanghai'

// The sources over fixed services, read by name.
function sourcesOf(services = {}, usageView = async () => ({ now: '2026-11-24 09', owners: [], rows: [] }), config = {}) {
  const bots = { writer: { id: 'writer' } }
  const rt = { ctx: { get: name => services[name] }, config: { timeZone: zone, ...config }, usageView, botOf: id => bots[id], warn() {} }
  const byName = Object.fromEntries(cardSources(rt).map(source => [source.name, source]))
  return { byName, read: (name, params = {}, extra = {}) => byName[name].read({ params, signal: AbortSignal.timeout(1000), ...extra }) }
}

test('every source names itself, tells the model its fields, and bounds its rows', () => {
  const { byName } = sourcesOf()
  assert.deepEqual(Object.keys(byName), ['transcription_board', 'spending', 'generation_job', 'video_models', 'video_estimate', 'video_batch'])
  for (const source of Object.values(byName)) {
    assert.match(source.name, /^[a-z][a-z0-9_]*$/)
    assert.ok(source.label !== '' && (typeof source.freshMs === 'function' ? source.freshMs({}) : source.freshMs) > 0)
    assert.ok(source.description.includes(`${source.rows}: [{`), `${source.name} tells the model its rows`)
  }
})

test('the sources are offered to the bridge, and withdrawn with it', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-sources-'))
  const ctx = fakeContext()
  const offered = new Map()
  const undo = []
  ctx.inject = (names, attach) => {
    if (!Array.isArray(names) || names[0] !== 'visualizeBridge') return
    attach({
      visualizeBridge: { register: (source) => { offered.set(source.name, source); return () => offered.delete(source.name) } },
      effect: (run) => { undo.push(run()) },
    })
  }
  createRuntime(ctx, { home, config: {} })
  t.after(async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true }) })
  assert.deepEqual([...offered.keys()], ['transcription_board', 'spending', 'generation_job', 'video_models', 'video_estimate', 'video_batch'])
  for (const stop of undo) stop()
  assert.equal(offered.size, 0)
})

test('the board tells what is being transcribed, and keeps a drama that just ended for a while', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_764_000_000_000 })
  const data = station()
  const { read } = sourcesOf({ museAccount: data })
  const first = await read('transcription_board')
  assert.deepEqual(first.data, {
    counts: { active: 2, queued: 11, stock: 130, failed: 1, rejected: 4, today: 3 },
    rows: [{ id: 'hongguo:1', title: '闪婚后被大佬宠上天', state: 'transcribing', done: 17, total: 40 }, { id: 'hongguo:2', title: '重生之我在片场当替身', state: 'downloading', done: 0, total: 60 }],
  })
  assert.equal(first.summary, '转写：在做 2 部，排队 11，今天成稿 3，剧本储备 130，失败或待处理 1。闪婚后被大佬宠上天 17/40；重生之我在片场当替身 0/60')
  data.state.active = [drama(2, '重生之我在片场当替身', 'transcribing', 7, 60)]
  data.state.all = [drama(1, '闪婚后被大佬宠上天', 'published', 40, 40)]
  assert.deepEqual((await read('transcription_board')).data.rows.map(row => [row.id, row.state]), [['hongguo:2', 'transcribing'], ['hongguo:1', 'published']])
  assert.deepEqual(data.state.calls.at(-1), { filter: 'all', q: '闪婚后被大佬宠上天', page: 1, limit: 5 })
  t.mock.timers.tick(50_000)
  assert.deepEqual((await read('transcription_board')).data.rows.map(row => row.id), ['hongguo:2'])
})

test('a source that cannot be read says why in words for the reader, and nothing else', async () => {
  const { read } = sourcesOf()
  await assert.rejects(read('transcription_board'), { expose: true, message: '这里没有连接数据站' })
  const refused = station()
  refused.state.failure = Object.assign(new Error('x'), { code: 'muse-data/sign-in-required' })
  await assert.rejects(sourcesOf({ museAccount: refused }).read('transcription_board'), { expose: true, message: '没有登录 Muse 账号' })
  assert.equal(failureOf(Object.assign(new Error('secret'), { code: 'muse-data/timeout' })).message, '数据站暂时连不上')
  assert.equal(failureOf(Object.assign(new Error('请先登录 Muse。'), { code: 'MUSE_SIGN_IN_REQUIRED' })).message, '请先登录 Muse。')
  assert.equal(failureOf(Object.assign(new Error('/Users/someone/private'), { code: 'ENOENT' })).message, '暂时读不到')
  assert.equal(failureOf(new DOMException('x', 'TimeoutError')).code, 'card/timeout')
})

test('spending adds the ledger up by hour, weekday and day of the month, and by owner', () => {
  // Tuesday 2026-11-24, 09:00.
  const row = (hour, owner, count) => [hour, owner, 0, 0, count, 0, 0, 0, 1]
  const totals = spendTotals({ now: '2026-11-24 09', rows: [row('2026-11-24 08', 0, 100), row('2026-11-24 09', 1, 50), row('2026-11-23 23', 0, 30), row('2026-11-22 12', 0, 7), row('2026-10-31 12', 0, 999), row('2026-11-24 10', 0, 999)] })
  assert.equal(totals.bars.today[8], 100)
  assert.equal(totals.bars.today[9], 50)
  assert.deepEqual(totals.bars.week, [30, 150, 0, 0, 0, 0, 0])
  assert.equal(totals.bars.month.length, 30)
  assert.deepEqual([totals.bars.month[21], totals.bars.month[22], totals.bars.month[23]], [7, 30, 150])
  assert.deepEqual(totals.owners.get(0), { today: 100, week: 130, month: 137 })
})

test('spending adds up the Bots\' model tokens', async () => {
  const usage = async () => ({ now: '2026-11-24 09', owners: [{ kind: 'bot', id: 'writer', name: 'Writer' }, { kind: 'other' }], rows: [['2026-11-24 08', 0, 0, 0, 20_000, 0, 0, 0, 1], ['2026-11-24 08', 1, 0, 0, 10_000, 0, 0, 0, 1]] })
  const { data, summary: text } = await sourcesOf({}, usage).read('spending', {}, { timeZone: zone })
  assert.deepEqual(data.bots, [{ name: 'Writer', id: 'writer', today: 20_000, week: 20_000, month: 20_000 }, { name: '其他', today: 10_000, week: 10_000, month: 10_000 }])
  assert.equal(data.ranges.today.tokens, 30_000)
  assert.deepEqual(Object.keys(data), ['now', 'ranges', 'bots'])
  assert.equal(text, '花费：今天模型 3.0 万 token；本周模型 3.0 万 token；本月模型 3.0 万 token')
})

// ---------------------------------------------------------------- generations
const generation = (id, extra = {}) => ({
  id, kind: 'video', status: 'done', who: { account: 'u1', name: '甲' }, project: '盛夏', model: 'seedance-2', prompt_preview: '雨夜街头，女主回头',
  startedAt: '2026-11-26T10:00:00+08:00', finishedAt: '2026-11-26T10:02:00+08:00', cost: { fen: 120, state: 'estimated', records: 1 },
  outputs: Array.from({ length: 8 }, (_, n) => ({ ref: `${id}-o${n}`, type: 'video', w: 720, h: 1280, sec: 5, thumb: true, adopted: n === 0 })),
  moreOutputs: 2, error: null, ...extra,
})

function generations() {
  const state = { calls: [], failure: undefined }
  return {
    state,
    async generationJobs(request) {
      state.calls.push(['jobs', request])
      if (state.failure !== undefined) throw state.failure
      return { items: [generation('g1', { purpose: 'shot', episode: 3 }), generation('g2', { status: 'running', outputs: [], moreOutputs: 0, cost: { fen: null, state: 'unpriced', records: 0 } })], next: 'c2', window: { from: 'a', to: 'b' } }
    },
    async generationJob(id) {
      state.calls.push(['job', id])
      if (state.failure !== undefined) throw state.failure
      return { job_id: id, kind: 'video', state: 'running', progress: 0.4, outputs: [], prompt: '雨夜街头，女主回头，镜头推近', model: 'seedance-2', started_at: '2026-11-26T10:00:00+08:00' }
    },
  }
}

test('generations: a page of records with the filters given, 20 rows, and at most 6 outputs a row', async () => {
  const account = generations()
  const { byName, read } = sourcesOf({ museAccount: account })
  const answer = await read('generation_job', { state: 'done', q: '雨夜', who: 'u2', cursor: 'c1' })
  assert.deepEqual(account.state.calls, [['jobs', { state: 'done', cursor: 'c1', who: 'u2', q: '雨夜', limit: 20 }]])
  const [first, second] = answer.data.items
  assert.equal(first.outputs.length, 6)
  assert.equal(first.moreOutputs, 4)
  assert.equal(answer.data.next, 'c2')
  assert.equal(second.cost.fen, null)
  assert.deepEqual([first.purpose, first.episode, 'purpose' in second, 'episode' in second], ['shot', 3, false, false])
  assert.match(answer.summary, /这一页 2 条（在做 1，完成 1），还有下一页/)
  assert.match(answer.summary, /视频完成（镜头·第 3 集）「雨夜街头/)
  assert.match(answer.summary, /约 ¥1\.20/)
  assert.match(answer.summary, /未定价/)
  assert.equal(byName.generation_job.freshMs({}), 30_000)
  assert.equal(byName.generation_job.maxBytes, 16_384)
})

test('generations: one job by its id, read often', async () => {
  const account = generations()
  const { byName, read } = sourcesOf({ museAccount: account })
  const answer = await read('generation_job', { job_id: 'g9' })
  assert.deepEqual(account.state.calls, [['job', 'g9']])
  assert.equal(answer.data.job.progress, 40)
  assert.equal(answer.data.job.prompt, '雨夜街头，女主回头，镜头推近')
  assert.match(answer.summary, /生成任务 g9：视频在做 40%/)
  assert.equal(byName.generation_job.freshMs({ job_id: 'g9' }), 3_000)
})

test('generations: a job the gateway reports with nothing yet known keeps no project or times, and its failure keeps the gateway\'s hint', async () => {
  const account = generations()
  account.generationJob = async id => ({ job_id: id, kind: 'image', state: 'failed', outputs: [], project: null, model: null, started_at: null, finished_at: null,
    error: { kind: 'upstream', text: '渠道失败', hint: '改用 muse-image' } })
  const { read } = sourcesOf({ museAccount: account })
  const { data: { job } } = await read('generation_job', { job_id: 'g7' })
  assert.equal(job.project, undefined)
  assert.equal(job.model, undefined)
  assert.equal(job.startedAt, null)
  assert.deepEqual(job.error, { kind: 'upstream', text: '渠道失败（改用 muse-image）' })
})

test('generations: a parameter it does not know, or a bad one, is refused in words, before anything is asked', async () => {
  const account = generations()
  const { read } = sourcesOf({ museAccount: account })
  await assert.rejects(read('generation_job', { limit: 50 }), { message: '没有参数 limit' })
  await assert.rejects(read('generation_job', { state: 'lost' }), /state 只能是/)
  await assert.rejects(read('generation_job', { q: '字'.repeat(51) }), /参数 q 要是不超过 50 个字的文字/)
  await assert.rejects(read('generation_job', { job_id: 'g1', state: 'done' }), /跟一个任务时只收 job_id/)
  assert.deepEqual(account.state.calls, [])
})

test('generations: the server\'s own sentence reaches the reader; without one, a fixed one', async () => {
  const account = generations()
  const { read } = sourcesOf({ museAccount: account })
  account.state.failure = Object.assign(new Error('MUSE generations: forbidden'), { code: 'muse-gen/forbidden', details: { reason: '你没有权限看这条生成记录' } })
  await assert.rejects(read('generation_job', {}), { message: '你没有权限看这条生成记录' })
  account.state.failure = Object.assign(new Error('MUSE generations: cursor-mismatch'), { code: 'muse-gen/cursor-mismatch', details: {} })
  await assert.rejects(read('generation_job', { cursor: 'x' }), { message: '这一页和现在的筛选对不上，请从第一页重新读' })
  const { read: without } = sourcesOf({})
  await assert.rejects(without('generation_job', {}), { message: '这里没有连接生成记录' })
})

test('generations: links to outputs come from the configured storage alone, and only where it is configured', async () => {
  const account = generations()
  const asked = []
  account.generationMedia = async (refs, size) => {
    asked.push([refs, size])
    return [
      { ref: 'o1', url: 'https://muse.tos-cn-beijing.volces.com/muse-gen/out/202611/g1/1.mp4?X-Tos-Signature=s', expires_at: 1_800_000_000, kind: 'video', mime: 'video/mp4', bytes: 9, width: 720, height: 1280, duration_sec: 5 },
      { ref: 'o2', code: 'forbidden', reason: '你没有权限看这条生成记录' },
      { ref: 'o3', code: 'gone' },
    ]
  }
  const { byName } = sourcesOf({ museAccount: account }, undefined, { cardMediaHosts: ['https://muse.tos-cn-beijing.volces.com'] })
  const { media } = byName.generation_job
  assert.deepEqual(media.hosts, ['https://muse.tos-cn-beijing.volces.com'])
  const items = await media.read(['o1', 'o2', 'o3'], 'thumb', { signal: AbortSignal.timeout(1000) })
  assert.deepEqual(asked, [[['o1', 'o2', 'o3'], 'thumb']])
  assert.deepEqual(items, [
    { ref: 'o1', url: 'https://muse.tos-cn-beijing.volces.com/muse-gen/out/202611/g1/1.mp4?X-Tos-Signature=s', expiresAt: 1_800_000_000_000, kind: 'video', w: 720, h: 1280, sec: 5 },
    { ref: 'o2', failure: '你没有权限看这条生成记录' },
    { ref: 'o3', failure: '已经按保留期删除' },
  ])
  account.generationMedia = async () => { throw Object.assign(new Error('x'), { code: 'muse-gen/sign-in-required', details: {} }) }
  await assert.rejects(media.read(['o1'], 'full', { signal: AbortSignal.timeout(1000) }), { expose: true, message: '没有登录 Muse 账号' })
  assert.equal(sourcesOf({ museAccount: account }).byName.generation_job.media, undefined)
  // Only an object-storage bucket of Volcengine is taken from the configuration.
  const others = sourcesOf({ museAccount: account }, undefined, { cardMediaHosts: ['https://evil.example.com', 'http://muse.tos-cn-beijing.volces.com', 'https://muse.tos-cn-beijing.volces.com'] })
  assert.deepEqual(others.byName.generation_job.media.hosts, ['https://muse.tos-cn-beijing.volces.com'])
  assert.equal(sourcesOf({ museAccount: account }, undefined, { cardMediaHosts: ['https://evil.example.com'] }).byName.generation_job.media, undefined)
})

// ---------------------------------------------------------------- video
const batchView = (extra = {}) => ({
  batch_id: 'vb0123456789', state: 'running', project: '盛夏', params: { model: 'seedance-2', resolution: '720p', ratio: '9:16', audio: true },
  totals: { episodes: 2, shots: 30, seconds: 150, done: 12, running: 3, queued: 14, failed: 1, uncertain: 0 },
  estimate: { fen: 15000, yuan: '150.00', state: 'estimated' }, spent: { fen: 6100, yuan: '61.00', state: 'running' },
  started_at: '2026-11-27T10:00:00+08:00', finished_at: null,
  episodes: [
    { episode: '1', shots: 15, seconds: 75, done: 12, running: 3, queued: 0, failed: 0, uncertain: 0, estimate_fen: 7500, spent_fen: 6100 },
    { episode: '2', shots: 15, seconds: 75, done: 0, running: 0, queued: 14, failed: 1, uncertain: 0, estimate_fen: 7500, spent_fen: 0 },
  ],
  ...extra,
})

function videoAccount() {
  const state = { calls: [] }
  return {
    state,
    generationJobs: async () => ({ items: [], next: null }),
    videoModels: async () => [{ id: 'seedance-2', price: { unit: 'second', yuan_per_unit: 1, basis: '按秒' }, status: 'available', resolutions: ['480p', '720p'], ratios: ['9:16'] },
      { id: 'seedance-fast', price: { unit: 'second', yuan_per_unit: 0.6 }, status: 'failing' }],
    videoEstimate: async (id, edits) => { state.calls.push(['estimate', id, edits]); return batchView({ state: 'awaiting', spent: { fen: 0, yuan: '0.00', state: 'final' } }) },
    videoBatch: async (id, episode) => {
      state.calls.push(['batch', id, episode])
      return batchView({
        state: 'stopped',
        stop: { reason: 'failed', episode: '2', shot: '7', text: '供应商额度不足', alternatives: [{ id: 'seedance-2.5', price: { unit: 'second', yuan_per_unit: 1.2 }, status: 'available' }] },
        ...(episode === undefined ? {} : { shots: [{ shot: '1', seq: 1, state: 'done', seconds: 5, outputs: [{ ref: 'o1', sec: 5 }, { ref: 'o2' }, { ref: 'o3' }], cost_fen: 500 }] }),
      })
    },
  }
}

test('video: the models with their price per second, and the settings this Bot saved', async () => {
  const account = videoAccount()
  const rt = { ctx: { get: name => ({ museAccount: account })[name] }, config: {}, botSettings: { get: async (sessionId, name) => (sessionId === 'b1' && name === 'video' ? { model: 'seedance-2', resolution: '720p', ratio: '9:16', seconds: 'script', audio: true, saved_at: 'x' } : undefined) } }
  const byName = Object.fromEntries(cardSources(rt).map(source => [source.name, source]))
  const saved = await byName.video_models.read({ params: {}, sessionId: 'b1', signal: AbortSignal.timeout(1000) })
  assert.deepEqual(saved.data.models.map(m => [m.id, m.yuan_per_second, m.status]), [['seedance-2', 1, 'available'], ['seedance-fast', 0.6, 'failing']])
  assert.deepEqual(saved.data.saved, { model: 'seedance-2', resolution: '720p', ratio: '9:16', seconds: 'script', audio: true })
  assert.match(saved.summary, /seedance-fast 约 ¥0\.6\/秒（最近出错）/)
  const none = await byName.video_models.read({ params: {}, sessionId: 'other', signal: AbortSignal.timeout(1000) })
  assert.equal(none.data.saved, null)
  assert.match(none.summary, /这个 Bot 还没存视频参数/)
})

test('video: an awaiting batch priced again with the person\'s changes, and a batch\'s progress, stop and outputs', async () => {
  const account = videoAccount()
  const { read } = sourcesOf({ museAccount: account }, undefined, { cardMediaHosts: ['https://muse.tos-cn-beijing.volces.com'] })
  const quoted = await read('video_estimate', { batch_id: 'vb0123456789', from_episode: '1', to_episode: '2', audio: 'false', model: 'seedance-2' })
  assert.deepEqual(account.state.calls.at(-1), ['estimate', 'vb0123456789', { model: 'seedance-2', audio: false, from_episode: '1', to_episode: '2' }])
  assert.match(quoted.summary, /出片估价（待确认）：第 1–2 集（2 集） · 镜头 30 个 · 2 分 30 秒 · seedance-2 · 720p · 9:16 · 带声音 · 预计 约 ¥150\.00/)
  const running = await read('video_batch', { batch_id: 'vb0123456789', episode: '2' })
  assert.deepEqual(account.state.calls.at(-1), ['batch', 'vb0123456789', '2'])
  assert.deepEqual(running.data.stop.alternatives, [{ id: 'seedance-2.5', yuan_per_second: 1.2, status: 'available' }])
  assert.equal(running.data.shots[0].outputs.length, 2)
  assert.match(running.summary, /完成 12\/30 镜，在出 3，失败 1，不确定 0；已花 约 ¥61\.00／预计 约 ¥150\.00；停下：有镜头失败（第 2 集 7）/)
  assert.equal(running.data.totals.possibly_charged, 0)
  assert.equal('possibly_charged' in running.data.shots[0], false)
  await assert.rejects(read('video_batch', { batch_id: 'vb01' }), /batch_id 要是 video_generate 回的 vb 开头编号/)
  await assert.rejects(read('video_estimate', { batch_id: 'vb0123456789', count: 3 }), { message: '没有参数 count' })
})

test('video: uncertain shots that may already have been charged are counted and marked', async () => {
  const account = videoAccount()
  account.videoBatch = async () => batchView({
    state: 'stopped', totals: { episodes: 2, shots: 30, seconds: 150, done: 12, running: 0, queued: 16, failed: 0, uncertain: 2, possibly_charged: 2 },
    stop: { reason: 'uncertain', episode: '1', shot: '13' },
    shots: [{ shot: '13', seq: 13, state: 'uncertain', seconds: 5, possibly_charged: true }, { shot: '14', seq: 14, state: 'queued', seconds: 5 }],
  })
  const { read } = sourcesOf({ museAccount: account })
  const answer = await read('video_batch', { batch_id: 'vb0123456789', episode: '1' })
  assert.equal(answer.data.totals.possibly_charged, 2)
  assert.deepEqual(answer.data.shots.map(shot => shot.possibly_charged), [true, undefined])
  assert.match(answer.summary, /不确定 2（可能已扣费 2 镜）；已花/)
})
