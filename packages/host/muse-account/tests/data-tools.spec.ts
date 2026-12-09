/** Data-station tools (全收录 search, 立即转写, Douyin curve, ADX heat board): schema, arguments, model-visible results, failures. */
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { mountMuseDataTools } from '../src/data-tools.ts'
import { MuseDataError, type MuseDataStationClient } from '../src/data-station.ts'
import type { MuseDataWorks } from '../src/types.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

type Listed = MuseDataWorks['items'][number]
const listed = (patch: Partial<Listed>): Listed => ({
  id: 'hongguo:7600000000000000001', sourceId: '7600000000000000001', platform: 'hongguo', title: '好一个乖乖女', tags: ['都市', '逆袭'],
  episodeCount: 88, wordCount: null, metrics: [{ key: 'heat', label: '热度', value: 89_580_000 }, { key: 'collection', label: '收藏', value: null }],
  board: '综合热播榜', rank: 3, author: null, observedAt: '2026-11-20T08:00:00.000Z', description: '她回家了。', ...patch,
})

async function fixture(pageSize = 10) {
  const ctx = new Context(); contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  const works = vi.fn<MuseDataStationClient['works']>()
  const rush = vi.fn<MuseDataStationClient['rush']>()
  const douyinCurve = vi.fn<MuseDataStationClient['douyinCurve']>()
  const douyinClips = vi.fn<MuseDataStationClient['douyinClips']>()
  const saveAudience = vi.fn<MuseDataStationClient['saveAudience']>()
  const adxBoard = vi.fn<MuseDataStationClient['adxBoard']>()
  const rank = { rankOptions: vi.fn<MuseDataStationClient['rankOptions']>(), rankBoard: vi.fn<MuseDataStationClient['rankBoard']>(),
    catalog: vi.fn<MuseDataStationClient['catalog']>(), douyinGain: vi.fn<MuseDataStationClient['douyinGain']>(),
    douyinCollection: vi.fn<MuseDataStationClient['douyinCollection']>() }
  const fiber = ctx.plugin({ inject: ['tools'], apply: (scope: Context) => {
    mountMuseDataTools(scope, { works, rush, douyinCurve, douyinClips, saveAudience, adxBoard, ...rank }, { pageSize, now: () => new Date('2026-12-04T04:00:00Z'), consoleDataPage: 'https://muse.example/console/data' })
  } })
  await fiber.await()
  let next = 0
  const run = async (name: string, args: object) => (await executeToolFixture(ctx, {
    name, arguments: args, callId: ToolCallId(`data-${++next}`), signal: new AbortController().signal })).value
  return { ctx, fiber, works, rush, douyinCurve, douyinClips, saveAudience, adxBoard,
    adx: async (args: object) => await run('data_station_adx_board', args),
    clips: async (args: object) => await run('data_station_douyin_clips', args),
    call: async (args: object) => await run('data_station_search', args),
    requeue: async (args: object) => await run('data_station_requeue', args),
    curve: async (args: object) => await run('data_station_douyin_curve', args) }
}

it('registers deferred Chinese search and requeue tools, presents their calls and removes them on unload', async () => {
  const f = await fixture(15)
  const schema = f.ctx.tools.schemas().find(row => row.name === 'data_station_search')
  expect(f.ctx.tools.schemas().map(row => row.name)).toEqual(['data_station_rank', 'data_station_search', 'data_station_requeue', 'data_station_douyin_curve',
    'data_station_douyin_clips', 'data_station_adx_board'])
  expect(f.ctx.tools.schemas().every(row => row.deferLoading)).toBe(true)
  expect(schema?.deferLoading).toBe(true)
  expect(schema?.description).toContain('全收录')
  expect(schema?.description).toContain('每页 15 部')
  const tool = f.ctx.tools.get('data_station_search')
  expect(tool?.presentCall?.({ query: '乖乖女' })).toEqual({ card: 'generic', title: '乖乖女', kind: 'read' })
  expect(tool?.presentCall?.({ platform: 'fanqie' })).toEqual({ card: 'generic', title: 'fanqie', kind: 'read' })
  expect(tool?.presentCall?.({})).toEqual({ card: 'generic', title: '全收录', kind: 'read' })
  expect(f.ctx.tools.get('data_station_requeue')?.presentCall?.({ id: 'hongguo:1' })).toEqual({ card: 'generic', title: 'hongguo:1', kind: 'execute' })
  expect(tool?.isConcurrencySafe?.({ query: '乖乖女' })).toBe(true)
  expect(tool?.isConcurrencySafe?.({ page: 0.5 })).toBe(false)
  expect(f.ctx.tools.get('data_station_requeue')).not.toHaveProperty('isConcurrencySafe')
  await f.fiber.dispose()
  expect(f.ctx.tools.schemas()).toEqual([])
})

it('searches one platform or all and reports each work compactly with its ID, metrics and ranking', async () => {
  const f = await fixture()
  f.works.mockResolvedValueOnce({ items: [listed({}), listed({ id: 'fanqie:1', sourceId: '1', platform: 'fanqie', title: null, tags: [], episodeCount: null,
    wordCount: 1_110_841, metrics: [{ key: 'currentReaders', label: '在读', value: 1_806_207 }, { key: 'dup', label: '在读', value: 1 }],
    rank: null, author: '某作者', description: '' })], total: 23, page: 2, limit: 10 })
  expect(await f.call({ query: ' 乖乖女 ', platform: 'hongguo', page: 2 })).toEqual({ state: 'ok', total: 23, page: 2, pages: 3, works: [
    { id: 'hongguo:7600000000000000001', platform: 'hongguo', title: '好一个乖乖女', tags: ['都市', '逆袭'], episodes: 88, metrics: { 热度: 89_580_000 },
      board: '综合热播榜', rank: 3, observedAt: '2026-11-20T08:00:00.000Z', description: '她回家了。' },
    { id: 'fanqie:1', platform: 'fanqie', title: '1', author: '某作者', words: 1_110_841, metrics: { 在读: 1_806_207 }, board: '综合热播榜', observedAt: '2026-11-20T08:00:00.000Z' },
  ] })
  expect(f.works).toHaveBeenLastCalledWith({ platform: 'hongguo', q: '乖乖女', page: 2, limit: 10 })
  f.works.mockResolvedValueOnce({ items: [], total: 0, page: 1, limit: 10 })
  const empty = await f.call({ query: '  ' })
  expect(empty).toMatchObject({ state: 'ok', total: 0, works: [] })
  expect(JSON.stringify(empty)).toContain('换个关键词')
  expect(f.works).toHaveBeenLastCalledWith({ page: 1, limit: 10 })
})

it('refuses words or pages the station would not accept, without asking it', async () => {
  const f = await fixture()
  for (const args of [{ query: '剧'.repeat(201) }, { page: 0 }, { page: 100_001 }]) {
    const refused = await f.call(args)
    expect(refused, JSON.stringify(args)).toMatchObject({ state: 'error', code: 'invalid-input' })
    expect(JSON.stringify(refused)).toContain('200')
  }
  expect(f.works).not.toHaveBeenCalled()
})

it('turns station failures into fixed codes with guidance', async () => {
  const f = await fixture()
  f.works.mockRejectedValueOnce(new MuseDataError('sign-in-required'))
  const signedOut = await f.call({ query: 'x' })
  expect(signedOut).toMatchObject({ state: 'error', code: 'sign-in-required' })
  expect(JSON.stringify(signedOut)).toContain('登录 Muse')
  f.works.mockRejectedValueOnce(new z.ZodError([]))
  expect(await f.call({ query: 'x' })).toMatchObject({ state: 'error', code: 'invalid-response' })
  f.works.mockRejectedValueOnce(new Error('socket closed'))
  expect(await f.call({ query: 'x' })).toMatchObject({ state: 'error', code: 'unavailable' })
})

it('requeues one Hongguo drama by its station ID and reports the queued job', async () => {
  const f = await fixture()
  f.rush.mockResolvedValueOnce({ workId: 'hongguo:7550544718799588376', state: 'queued', lane: 'new' })
  expect(await f.requeue({ id: ' hongguo:7550544718799588376 ' })).toEqual({ state: 'ok', id: 'hongguo:7550544718799588376', jobState: 'queued', lane: 'new' })
  expect(f.rush).toHaveBeenLastCalledWith('hongguo:7550544718799588376')
  for (const id of ['7550544718799588376', 'fanqie:1', 'hongguo:x']) {
    expect(await f.requeue({ id }), id).toMatchObject({ state: 'error', code: 'invalid-input' })
  }
  expect(f.rush).toHaveBeenCalledTimes(1)
})

it('tells the model when a drama cannot be requeued or the outcome is unknown', async () => {
  const f = await fixture()
  f.rush.mockRejectedValueOnce(new MuseDataError('not-requeueable'))
  const busy = await f.requeue({ id: 'hongguo:1' })
  expect(busy).toMatchObject({ state: 'error', code: 'not-requeueable' })
  expect(JSON.stringify(busy)).toContain('转写进度在数据站的储备看板里')
  f.rush.mockRejectedValueOnce(new MuseDataError('unconfirmed'))
  expect(await f.requeue({ id: 'hongguo:1' })).toMatchObject({ state: 'error', code: 'unconfirmed' })
})

it('reads one drama\'s daily Douyin curve with gains and gaps, says whether it is rising, and explains empty curves and refusals', async () => {
  const f = await fixture()
  const point = (day: string, viewCount: number | null, gain: number | null) => ({ day, viewCount, postCount: 9, measuredAt: `${day}T22:30:00.000Z`, gain })
  f.douyinCurve.mockResolvedValueOnce({ workId: 'hongguo:1', hashtagId: '101', topicName: '好一个乖乖女',
    points: [point('2026-12-01', 1000, null), point('2026-12-02', 1100, 100), point('2026-12-04', 1300, null), point('2026-12-05', 1400, 100), point('2026-12-06', 1500, 100)] })
  expect(await f.curve({ id: ' hongguo:1 ', days: 7 })).toEqual({ state: 'ok', id: 'hongguo:1', topic: '好一个乖乖女', hashtagId: '101', rising: false, days: [
    { day: '2026-12-01', views: 1000, gain: null }, { day: '2026-12-02', views: 1100, gain: 100 }, { day: '2026-12-04', views: 1300, gain: null },
    { day: '2026-12-05', views: 1400, gain: 100 }, { day: '2026-12-06', views: 1500, gain: 100 }] })
  expect(f.douyinCurve).toHaveBeenLastCalledWith('hongguo:1', 7)
  f.douyinCurve.mockResolvedValueOnce({ workId: 'hongguo:1', hashtagId: '101', topicName: '剧',
    points: [point('2026-12-04', 1300, 100), point('2026-12-05', 1400, 100), point('2026-12-06', 1500, 100)] })
  expect(await f.curve({ id: 'hongguo:1' })).toMatchObject({ rising: true })
  expect(f.douyinCurve).toHaveBeenLastCalledWith('hongguo:1', 14)
  f.douyinCurve.mockResolvedValueOnce({ workId: 'hongguo:2', hashtagId: null, topicName: null, points: [] })
  expect(await f.curve({ id: 'hongguo:2' })).toMatchObject({ state: 'ok', days: [], guidance: '数据站还没找到这部剧的同名抖音话题，所以没有每日读数。' })
  f.douyinCurve.mockResolvedValueOnce({ workId: 'hongguo:3', hashtagId: '103', topicName: '剧', points: [] })
  expect(await f.curve({ id: 'hongguo:3' })).toMatchObject({ guidance: '这段时间数据站没有读到这部剧的话题（可能抖音号都被暂停或额度用完），这些天留空。' })
  expect(await f.curve({ id: 'hongguo:1', days: 91 })).toMatchObject({ state: 'error', code: 'invalid-input', guidance: 'id 形如 hongguo:7550544718799588376，days 是 1 到 90 的整数。' })
  f.douyinCurve.mockRejectedValueOnce(new MuseDataError('novel-not-offered'))
  expect(await f.curve({ id: 'hongguo:1' })).toEqual({ state: 'error', code: 'novel-not-offered', guidance: '数据站还没有向 Muse 开放抖音每日曲线，要等数据站下一次发版。' })
  f.douyinCurve.mockRejectedValueOnce(new MuseDataError('not-found'))
  expect(await f.curve({ id: 'hongguo:9' })).toMatchObject({ state: 'error', code: 'not-found' })
  expect(f.ctx.tools.get('data_station_douyin_curve')?.presentCall?.({ id: 'hongguo:1' })).toEqual({ card: 'generic', title: 'hongguo:1', kind: 'read' })
})

it('reads a drama\'s Douyin clips with their gains and hot comments, saves an audience summary first, and explains empty results', async () => {
  const f = await fixture()
  const reading = (measuredAt: string, likes: number) => ({ measuredAt, likes, comments: 5, shares: 2, saves: 1 })
  const clip = { platform: 'douyin', clipId: '11', url: 'https://www.douyin.com/video/11', title: '她当场撕了婚书', authorName: '作者11',
    publishedAt: '2026-11-28T10:00:00Z', durationMs: 60_000, coverUrl: null, matchedBy: 'topic' as const, firstSeenAt: '2026-12-01T02:00:00.000Z',
    latest: reading('2026-12-08T02:00:00.000Z', 1800), history: [reading('2026-12-08T02:00:00.000Z', 1800), reading('2026-12-01T02:00:00.000Z', 1200)] }
  const audience = { text: '爽点在打脸。', writtenBy: '主编Bot', writtenAt: '2026-12-08T03:00:00.000Z', stale: false }
  f.douyinClips.mockResolvedValueOnce({ workId: 'hongguo:1', collectedAt: '2026-12-08T02:00:00.000Z', nextDueAt: '2026-12-15T02:00:00.000Z', note: null,
    clips: [clip], comments: [{ clipId: '11', text: '女主这一巴掌太爽了', likes: 80, replies: 3, postedAt: '2026-11-29T01:00:00Z', measuredAt: '2026-12-08T02:00:00.000Z' }],
    audience })
  f.saveAudience.mockResolvedValueOnce(audience)
  expect(await f.clips({ id: ' hongguo:1 ', comments: 10, audience_summary: ' 爽点在打脸。 ' })).toEqual({ state: 'ok', id: 'hongguo:1',
    collectedAt: '2026-12-08T02:00:00.000Z', nextDueAt: '2026-12-15T02:00:00.000Z',
    clips: [{ clipId: '11', url: 'https://www.douyin.com/video/11', title: '她当场撕了婚书', author: '作者11', publishedAt: '2026-11-28T10:00:00Z',
      matchedBy: 'topic', likes: 1800, comments: 5, shares: 2, saves: 1, readAt: '2026-12-08T02:00:00.000Z', likesGained: 600, since: '2026-12-01T02:00:00.000Z' }],
    comments: [{ clipId: '11', text: '女主这一巴掌太爽了', likes: 80, postedAt: '2026-11-29T01:00:00Z' }], audience })
  expect(f.saveAudience).toHaveBeenLastCalledWith('hongguo:1', '爽点在打脸。')
  expect(f.douyinClips).toHaveBeenLastCalledWith('hongguo:1', 6, 10)
  f.douyinClips.mockResolvedValueOnce({ workId: 'hongguo:2', collectedAt: null, nextDueAt: null, note: null, clips: [], comments: [], audience: null })
  expect(await f.clips({ id: 'hongguo:2' })).toMatchObject({ clips: [], guidance: '数据站还没收集这部剧的切片：只收候选和储备里的剧，新进的剧当天收。' })
  f.douyinClips.mockResolvedValueOnce({ workId: 'hongguo:3', collectedAt: '2026-12-08T02:00:00.000Z', nextDueAt: null, note: '搜索结果里没有认得出的切片',
    clips: [], comments: [], audience: null })
  expect(await f.clips({ id: 'hongguo:3' })).toMatchObject({ guidance: '搜索结果里没有认得出的切片' })
  expect(await f.clips({ id: 'hongguo:1', comments: 101 })).toMatchObject({ state: 'error', code: 'invalid-input' })
  f.douyinClips.mockRejectedValueOnce(new MuseDataError('novel-not-offered'))
  expect(await f.clips({ id: 'hongguo:1' })).toEqual({ state: 'error', code: 'novel-not-offered', guidance: '数据站还没有向 Muse 开放抖音切片，要等数据站下一次发版。' })
  expect(f.ctx.tools.get('data_station_douyin_clips')?.presentCall?.({ id: 'hongguo:1', audience_summary: 'x' })).toEqual({ card: 'generic', title: 'hongguo:1', kind: 'execute' })
})

it('retains the saved audience receipt when the following clip read times out', async () => {
  const f = await fixture(15)
  const saved = { text: '观众喜欢反转。', writtenBy: '编辑', writtenAt: '2026-12-08T03:00:00.000Z', stale: false }
  f.saveAudience.mockResolvedValueOnce(saved)
  f.douyinClips.mockRejectedValueOnce(new MuseDataError('timeout'))
  expect(await f.clips({ id: 'hongguo:1', audience_summary: saved.text })).toMatchObject({
    state: 'error', code: 'timeout', saved_audience: saved,
  })
  expect(f.saveAudience).toHaveBeenCalledTimes(1)
})

it('reports growth only when a clip has readings at distinct times', async () => {
  const f = await fixture(15)
  const latest = { measuredAt: '2026-12-08T02:00:00.000Z', likes: 5, comments: null, shares: null, saves: null }
  f.douyinClips.mockResolvedValueOnce({ workId: 'hongguo:1', collectedAt: latest.measuredAt, nextDueAt: null, note: null,
    clips: [{ platform: 'douyin', clipId: '11', url: 'https://www.douyin.com/video/11', title: '切片', authorName: '作者',
      publishedAt: null, durationMs: null, coverUrl: null, matchedBy: 'topic', firstSeenAt: latest.measuredAt,
      latest, history: [{ ...latest }] }], comments: [], audience: null })
  const result = await f.clips({ id: 'hongguo:1', readings: 1 })
  expect(result).toMatchObject({ clips: [{ clipId: '11', likes: 5 }] })
  expect(JSON.stringify(result)).not.toContain('likesGained')
})

it('handles clips without readings, blank summaries and missing collection notes', async () => {
  const f = await fixture()
  const context = { workId: 'hongguo:1', collectedAt: '2026-12-08T02:00:00.000Z', nextDueAt: null, note: null, comments: [], audience: null }
  f.douyinClips.mockResolvedValueOnce({ ...context, clips: [{
    platform: 'douyin', clipId: '21', url: 'https://www.douyin.com/video/21', title: '朱门', authorName: '作者',
    publishedAt: null, durationMs: null, coverUrl: null, matchedBy: 'topic', firstSeenAt: context.collectedAt, latest: null, history: [],
  }] }).mockResolvedValueOnce({ ...context, clips: [] })
  expect(await f.clips({ id: 'hongguo:1', audience_summary: '  ' })).toMatchObject({
    state: 'ok', clips: [{ clipId: '21', likes: null, comments: null, shares: null, saves: null, readAt: null }],
  })
  expect(f.saveAudience).not.toHaveBeenCalled()
  expect(f.ctx.tools.get('data_station_douyin_clips')?.presentCall?.({ id: 'hongguo:1' }))
    .toEqual({ card: 'generic', title: 'hongguo:1', kind: 'read' })
  expect(await f.clips({ id: 'hongguo:1' })).toMatchObject({ guidance: '上次收集没有认出这部剧的切片。' })
  f.douyinClips.mockRejectedValueOnce(new MuseDataError('timeout'))
  expect(await f.clips({ id: 'hongguo:1' })).toMatchObject({ state: 'error', code: 'timeout' })
})

const adxEntry = (rank: number, title: string, tags: string[] | null, heat: string | null, total: string | null) => ({
  rank, sourceId: String(1000 + rank), title, tags, sourceMetrics: { consumeNum: heat, totalConsumeNum: total } })
const adxData = (patch: Partial<Awaited<ReturnType<MuseDataStationClient['adxBoard']>>> = {}) => ({
  configured: true, lastAttempt: { status: 'complete' as const, reason: null, finishedAt: '2026-12-04T01:10:00.000Z' },
  latest: { boardDate: '2026-12-03', observedAt: '2026-12-04T01:00:00.000Z', coverage: { total: 3, pagesRead: 1 }, entries: [
    adxEntry(1, '好一个乖乖女', ['都市', '逆袭'], '2w', '30w'), adxEntry(2, '她回家了', null, '1.5w', null), adxEntry(3, '重生之家庭', ['家庭'], null, '9w')] },
  ...patch,
})

it('reads the ADX heat board with ADX\'s own heat text, how old it is and how the last collection went', async () => {
  const f = await fixture()
  f.adxBoard.mockResolvedValueOnce(adxData())
  expect(await f.adx({})).toEqual({ state: 'ok', board: 'ADX 短剧热力榜', date: '2026-12-03', collectedAt: '2026-12-04T01:00:00.000Z', daysOld: 1,
    covered: 3, total: 3, page: 1, pages: 1, lastCollection: { state: 'ok', at: '2026-12-04T01:10:00.000Z' }, works: [
      { rank: 1, title: '好一个乖乖女', tags: ['都市', '逆袭'], heat: '2w', totalHeat: '30w' },
      { rank: 2, title: '她回家了', heat: '1.5w' }, { rank: 3, title: '重生之家庭', tags: ['家庭'], totalHeat: '9w' }] })
  f.adxBoard.mockResolvedValueOnce(adxData())
  expect(await f.adx({ q: '家庭', limit: 1 })).toMatchObject({ total: 1, covered: 3, works: [{ rank: 3, title: '重生之家庭' }] })
  f.adxBoard.mockResolvedValueOnce(adxData())
  expect(await f.adx({ limit: 2, page: 2 })).toMatchObject({ total: 3, page: 2, pages: 2, works: [{ rank: 3 }] })
  f.adxBoard.mockResolvedValueOnce(adxData())
  expect(await f.adx({ q: '不存在' })).toMatchObject({ total: 0, works: [], guidance: '没有剧名或标签对得上 q 的作品，去掉 q 再试。' })
  expect(f.ctx.tools.get('data_station_adx_board')?.presentCall?.({ q: ' 乖乖女 ' })).toEqual({ card: 'generic', title: '乖乖女', kind: 'read' })
  expect(f.ctx.tools.get('data_station_adx_board')?.presentCall?.({ q: '  ' })).toEqual({ card: 'generic', title: 'ADX 热力榜', kind: 'read' })
  expect(f.ctx.tools.get('data_station_adx_board')?.presentCall?.({})).toEqual({ card: 'generic', title: 'ADX 热力榜', kind: 'read' })
  expect(f.ctx.tools.get('data_station_adx_board')?.isConcurrencySafe?.({})).toBe(true)
})

it('keeps giving the last complete ADX board when the latest collection failed or came back far shorter, and says so', async () => {
  const f = await fixture()
  f.adxBoard.mockResolvedValueOnce(adxData({ lastAttempt: { status: 'failed', reason: 'login-expired', finishedAt: '2026-12-04T03:00:00.000Z' } }))
  expect(await f.adx({ limit: 1 })).toMatchObject({ date: '2026-12-03',
    lastCollection: { state: 'failed', at: '2026-12-04T03:00:00.000Z', reason: expect.stringContaining('重新保存 ADX 的 Cookie') as string },
    guidance: '最近一次采集没有成功，下面是 2026-12-03 的榜单，不是最新的。' })
  f.adxBoard.mockResolvedValueOnce(adxData({ lastAttempt: { status: 'suspect', reason: 'shrunk', finishedAt: '2026-12-04T03:00:00.000Z', detail: { total: 40, previousTotal: 99 } } }))
  expect(await f.adx({ limit: 1 })).toMatchObject({ lastCollection: { state: 'suspect', read: 40, previousBoard: 99 },
    guidance: '最近一次采集读到的部数少了一半以上，没有采用，下面是 2026-12-03 的榜单，不是最新的。' })
  f.adxBoard.mockResolvedValueOnce(adxData({ lastAttempt: { status: 'failed', reason: 'something-new', finishedAt: '2026-12-04T03:00:00.000Z' } }))
  expect(await f.adx({ limit: 1 })).toMatchObject({ lastCollection: { state: 'failed', reason: '这次采集没有完成' } })
})

it('keeps the saved ADX board when older records omit collection details', async () => {
  const f = await fixture()
  const finishedAt = '2026-12-04T03:00:00.000Z'
  f.adxBoard.mockResolvedValueOnce(adxData({ lastAttempt: { status: 'suspect', reason: 'shrunk', finishedAt } }))
  expect(await f.adx({})).toMatchObject({ lastCollection: { state: 'suspect', read: null, previousBoard: null } })
  f.adxBoard.mockResolvedValueOnce(adxData({ lastAttempt: { status: 'failed', reason: null, finishedAt } }))
  expect(await f.adx({})).toMatchObject({ lastCollection: { state: 'failed', reason: '这次采集没有完成' } })

  const saved = adxData()
  if (!saved.latest) throw new Error('Fixture board missing')
  f.adxBoard.mockResolvedValueOnce(adxData({ lastAttempt: null, latest: { ...saved.latest, boardDate: '2026-02-30' } }))
  const result = await f.adx({})
  expect(result).toMatchObject({ state: 'ok', date: '2026-02-30', total: 3 })
  expect(result).not.toHaveProperty('daysOld')
  expect(result).not.toHaveProperty('lastCollection')
})

it('explains an ADX board that does not exist yet and refuses arguments the station would not accept', async () => {
  const f = await fixture()
  f.adxBoard.mockResolvedValueOnce(adxData({ configured: false, latest: null, lastAttempt: null }))
  expect(await f.adx({})).toEqual({ state: 'ok', board: 'ADX 短剧热力榜', total: 0, works: [], guidance: 'ADX 采集还没有开通，没有榜单。请用户联系管理员在管理台「连接器」里配置 ADX。' })
  f.adxBoard.mockResolvedValueOnce(adxData({ latest: null, lastAttempt: { status: 'failed', reason: 'vpn-down', finishedAt: '2026-12-04T03:00:00.000Z' } }))
  expect(await f.adx({})).toMatchObject({ total: 0, works: [], lastCollection: { state: 'failed', reason: 'ADX 的 VPN 没连上' },
    guidance: 'ADX 还没有采到完整的一版榜单；lastCollection 是最近一次采集的结果。稍后再试。' })
  f.adxBoard.mockClear()
  expect(await f.adx({ limit: 51 })).toMatchObject({ state: 'error', code: 'invalid-input', guidance: 'q 最多 200 字，limit 是 1 到 50，page 是从 1 开始的整数。' })
  expect(await f.adx({ q: 'x'.repeat(201) })).toMatchObject({ code: 'invalid-input' })
  expect(await f.adx({ page: 0 })).toMatchObject({ code: 'invalid-input' })
  expect(f.adxBoard).not.toHaveBeenCalled()
  f.adxBoard.mockRejectedValueOnce(new MuseDataError('novel-not-offered'))
  expect(await f.adx({})).toEqual({ state: 'error', code: 'novel-not-offered', guidance: '数据站还没有开放 ADX 热力榜，要等数据站下一次发版。' })
  f.adxBoard.mockRejectedValueOnce(new MuseDataError('team-access-required'))
  expect(await f.adx({})).toMatchObject({ state: 'error', code: 'team-access-required' })
})
