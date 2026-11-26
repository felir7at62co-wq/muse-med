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
function sourcesOf(services = {}, usageView = async () => ({ now: '2026-11-24 09', owners: [], rows: [] })) {
  const bots = { writer: { id: 'writer' } }
  const rt = { ctx: { get: name => services[name] }, config: { timeZone: zone }, usageView, botOf: id => bots[id], warn() {} }
  const byName = Object.fromEntries(cardSources(rt).map(source => [source.name, source]))
  return { byName, read: (name, params = {}, extra = {}) => byName[name].read({ params, signal: AbortSignal.timeout(1000), ...extra }) }
}

test('every source names itself, tells the model its fields, and bounds its rows', () => {
  const { byName } = sourcesOf()
  assert.deepEqual(Object.keys(byName), ['transcription_board', 'spending'])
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
  assert.deepEqual([...offered.keys()], ['transcription_board', 'spending'])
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
