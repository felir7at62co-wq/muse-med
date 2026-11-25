// The services generated cards may read: what each one answers, and that they are offered
// to dsh-visualize's bridge.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { cardSources, failureOf, spendTotals, spentSince } from '../src/host/card-sources.js'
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

const SHOTS = [
  { id: 's1', order: 1, episode: 1, index: 1, durationSec: 5, locked: true, hasVideo: true, failReason: '', stale: false, task: null },
  { id: 's2', order: 2, episode: 1, index: 2, durationSec: 6, locked: true, hasVideo: true, failReason: '', stale: true, task: { state: 'running', progress: 40 } },
  { id: 's3', order: 3, episode: 2, index: 1, durationSec: 4, locked: true, hasVideo: false, failReason: '', stale: false, task: { state: 'queued', progress: null } },
  { id: 's4', order: 4, episode: 2, index: 2, durationSec: null, locked: false, hasVideo: false, failReason: '内容审核未通过', stale: false, task: null },
  { id: 's5', order: 5, episode: 2, index: 3, durationSec: 5, locked: false, hasVideo: false, failReason: '', stale: false, task: null },
]
function studio({ selected = { id: 'p1', title: '渡口' }, shots = SHOTS } = {}) {
  return {
    calls: 0,
    async connection() { return { identity: 'owner' } },
    async selected(session, identity) { return session === 'writer' && identity === 'owner' ? selected : null },
    async productionProgress(projectId) {
      this.calls += 1
      return { projectId, title: '渡口', aspect: '9:16', episodes: [{ number: 1, title: '', hasShots: true }, { number: 2, title: '', hasShots: true }], shots, assets: { total: 18, ready: 16 }, activeTasks: 2 }
    },
    async billingDetails() {
      const at = hours => new Date(Date.now() - hours * 3_600_000).toISOString()
      return { balance: { unlimited: false, available: '87.40', usedFen: 1260, heldFen: 320, enforced: true }, ledger: [{ time: at(0), kind: 'hold', amountFen: -320 }, { time: at(0), kind: 'refund', amountFen: 20 }, { time: at(0), kind: 'grant', amountFen: 5000 }] }
    },
  }
}
const workshop = {
  async scripts(request) {
    const item = (id, title, status) => ({ id, title, owner: { id: 1, name: '林岸' }, rights: 'licensed', originWorkId: null, originTitle: null, kind: 'drama', style: 'realistic', episodes: 30, words: 93_000, status, latestVersion: 2, picked: null, project: status === 'in_production' ? { id: 'p1', title: '渡口' } : null, createdAt: null, updatedAt: '2026-11-24T03:20:11Z' })
    const all = [item(7, '盛夏芬德拉', 'waiting'), item(8, '云上的她', 'picked'), item(9, '渡口', 'in_production')]
    const items = all.filter(row => (request.status === undefined || row.status === request.status) && (request.q === undefined || row.title.includes(request.q)))
    return { items, total: items.length, page: 1, limit: request.limit, counts: { waiting: 1, picked: 1, inProduction: 1, all: 3 }, canPick: true }
  },
}

const zone = 'Asia/Shanghai'

// The sources over fixed services, read by name.
function sourcesOf(services = {}, usageView = async () => ({ now: '2026-11-24 09', owners: [], rows: [] })) {
  const bots = { writer: { id: 'writer' } }
  const rt = { ctx: { get: name => services[name] }, config: { timeZone: zone }, usageView, botOf: id => bots[id], warn() {} }
  const byName = Object.fromEntries(cardSources(rt).map(source => [source.name, source]))
  return { byName, read: (name, params = {}, extra = {}) => byName[name].read({ params, signal: AbortSignal.timeout(1000), ...extra }) }
}

test('every source names itself, tells the model its fields, and bounds its rows', () => {
  const { byName } = sourcesOf()
  assert.deepEqual(Object.keys(byName), ['transcription_board', 'spending', 'script_library', 'jingliu_project', 'jingliu_shots'])
  for (const source of Object.values(byName)) {
    assert.match(source.name, /^[a-z][a-z0-9_]*$/)
    assert.ok(source.label !== '' && source.freshMs > 0)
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
  assert.deepEqual([...offered.keys()], ['transcription_board', 'spending', 'script_library', 'jingliu_project', 'jingliu_shots'])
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
  await assert.rejects(read('script_library'), { expose: true, message: '这里没有连接剧本工坊' })
  await assert.rejects(read('jingliu_project'), { expose: true, message: '这里没有连接镜流' })
  const refused = station()
  refused.state.failure = Object.assign(new Error('x'), { code: 'muse-data/sign-in-required' })
  await assert.rejects(sourcesOf({ museAccount: refused }).read('transcription_board'), { expose: true, message: '没有登录 Muse 账号' })
  assert.equal(failureOf(Object.assign(new Error('secret'), { code: 'muse-data/timeout' })).message, '数据站暂时连不上')
  assert.equal(failureOf(Object.assign(new Error('镜流项目不可用。'), { code: 'JINGLIU_INVALID_PROJECT' })).message, '镜流项目不可用。')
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
  assert.deepEqual(totals.starts, { today: '2026-11-24 00', week: '2026-11-23 00', month: '2026-11-01 00' })
})

test('credit spent is told only where the ledger reaches back far enough', () => {
  const at = hour => Date.UTC(2026, 10, 24, hour)
  const ledger = [{ time: new Date(at(9)).toISOString(), kind: 'hold', amountFen: -500 }, { time: new Date(at(8)).toISOString(), kind: 'settle', amountFen: 120 }, { time: new Date(at(7)).toISOString(), kind: 'grant', amountFen: 9_000 }]
  const starts = { today: at(8), week: at(0) }
  assert.deepEqual(spentSince(ledger, starts, false), { today: 380, week: null })
  assert.deepEqual(spentSince(ledger, starts, true), { today: 380, week: 380 })
  assert.deepEqual(spentSince(null, { today: 0, week: 0, month: 0 }, true), { today: null, week: null, month: null })
  assert.deepEqual(spentSince([], starts, false), { today: 0, week: 0 })
})

test('spending takes tokens from the ledger and credit from Jingliu', async () => {
  const usage = async () => ({ now: '2026-11-24 09', owners: [{ kind: 'bot', id: 'writer', name: 'Writer' }, { kind: 'other' }], rows: [['2026-11-24 08', 0, 0, 0, 20_000, 0, 0, 0, 1], ['2026-11-24 08', 1, 0, 0, 10_000, 0, 0, 0, 1]] })
  const { data, summary: text } = await sourcesOf({ jingliuConnection: studio() }, usage).read('spending', {}, { timeZone: zone })
  assert.deepEqual(data.bots, [{ name: 'Writer', id: 'writer', today: 20_000, week: 20_000, month: 20_000 }, { name: '其他', today: 10_000, week: 10_000, month: 10_000 }])
  assert.deepEqual(data.credit, { available: '87.40', used: 1260, held: 320, unlimited: false })
  assert.equal(data.ranges.today.tokens, 30_000)
  assert.match(text, /^花费：今天模型 3\.0 万 token/)
  assert.match(text, /镜流余额 87\.40 积分$/)
  assert.equal((await sourcesOf().read('spending')).data.credit, null)
})

test('the script library lists the newest scripts, and narrows by stage and words', async () => {
  const { read } = sourcesOf({ workshopConnection: workshop })
  const { data, summary: text } = await read('script_library')
  assert.deepEqual(data.counts, { all: 3, waiting: 1, picked: 1, making: 1 })
  assert.deepEqual(data.rows[2], { id: 9, title: '渡口', episodes: 30, words: 93_000, status: 'in_production', version: 2, by: '林岸', at: Date.UTC(2026, 10, 24, 3, 20, 11), project: '渡口' })
  assert.match(text, /^剧本库：共 3 部，待选 1，已选 1，制作中 1。最近：盛夏芬德拉（编号 7，30 集）/)
  assert.deepEqual((await read('script_library', { status: 'picked' })).data.rows.map(row => row.id), [8])
  assert.deepEqual((await read('script_library', { q: '盛夏' })).data.rows.map(row => row.id), [7])
  assert.equal((await read('script_library', { status: 'anything' })).data.rows.length, 3)
})

test('a production is the one named, else the one the conversation works on', async () => {
  const { read } = sourcesOf({ jingliuConnection: studio() })
  const { data, summary: text } = await read('jingliu_project', { project: 'p1' })
  assert.deepEqual(data, {
    project: { id: 'p1', title: '渡口', aspect: '9:16' }, steps: { assets: [16, 18], script: [3, 5], video: [2, 5] },
    making: 2, failed: 1, tasks: 2, episodes: [{ n: 1, shots: 2, locked: 2, video: 2 }, { n: 2, shots: 3, locked: 1, video: 0 }],
  })
  assert.match(text, /^镜流项目「渡口」（p1）：2 集，资产有图 16\/18/)
  assert.equal((await read('jingliu_project', {}, { sessionId: 'writer' })).data.project.id, 'p1')
  await assert.rejects(read('jingliu_project', {}, { sessionId: 'chief' }), { message: '这段对话还没有关联镜流项目，project 里写明项目编号' })
  await assert.rejects(read('jingliu_project', {}), { message: /还没有关联/ })
  for (const id of ['../secret', 'a b', 7]) await assert.rejects(read('jingliu_project', { project: id }), { message: '镜流项目编号无效' })
})

test('shots are those of the named episode, else of the one being made', async () => {
  const { read } = sourcesOf({ jingliuConnection: studio() })
  const made = await read('jingliu_shots', { project: 'p1', episode: 2 })
  assert.deepEqual(made.data.shots, [
    { id: 's3', n: 1, sec: 4, state: 'queued' },
    { id: 's4', n: 2, sec: null, state: 'failed', fail: '内容审核未通过', unlocked: true },
    { id: 's5', n: 3, sec: 5, state: 'none', unlocked: true },
  ])
  assert.match(made.summary, /^「渡口」第 2 集（项目 p1）共 3 镜：排队 1，失败 1，还没出 1。失败：第 2 镜 内容审核未通过$/)
  const now = await read('jingliu_shots', { project: 'p1' })
  assert.equal(now.data.episode, 1)
  assert.deepEqual(now.data.shots[1], { id: 's2', n: 2, sec: 6, state: 'making', video: true, progress: 40, stale: true })
  await assert.rejects(read('jingliu_shots', { project: 'p1', episode: 9 }), { message: '第 9 集还没有镜头' })
  for (const episode of [0, 1.5, '3']) await assert.rejects(read('jingliu_shots', { project: 'p1', episode }), { message: '集号无效' })
  await assert.rejects(sourcesOf({ jingliuConnection: studio({ shots: [] }) }).read('jingliu_shots', { project: 'p1' }), { message: '这个项目还没有镜头' })
})
