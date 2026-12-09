/** 数据榜 reads and `data_station_rank`: names to IDs, the endpoint each list kind reads, the view, the card and failures. */
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, vi } from 'vitest'
import { mountMuseDataTools, RANK_CARD_KIND } from '../src/data-tools.ts'
import { MuseDataError, type MuseDataStationClient, type MuseRankBoard } from '../src/data-station.ts'
import { beijingToday, rankCommand, rankFilterProblem, rankSpanDays, rankTable, readRank } from '../src/data-rank.ts'
import type { MuseRankFilter, MuseRankOptions, MuseRankView } from '../src/types.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

const options: MuseRankOptions = {
  categories: [{ id: 'manju', label: '漫剧', hint: '3D 漫剧' }, { id: 'ai', label: 'AI 剧', hint: 'AI 真人短剧' }, { id: 'real', label: '真人剧', hint: null }],
  platforms: [
    { id: 'hongguo', label: '红果', categories: true, defaultList: 'all', lists: [
      { id: 'all', label: '全部收录', kind: 'collected', category: null },
      { id: '漫剧热播榜', label: '漫剧热播', kind: 'board', category: 'manju' },
      { id: 'AI 热播榜', label: 'AI 热播', kind: 'board', category: 'ai' },
      { id: '综合收藏榜', label: '综合收藏', kind: 'board', category: null },
    ] },
    { id: 'douyin', label: '抖音', categories: true, defaultList: 'all', lists: [
      { id: 'all', label: '全部收录', kind: 'douyin-collected', category: null },
      { id: 'douyin-gain', label: '抖音日增榜', kind: 'douyin-gain', category: null },
    ] },
    { id: 'fanqie', label: '番茄', categories: false, defaultList: 'all', lists: [
      { id: 'all', label: '全部收录', kind: 'collected', category: null },
      { id: '男频 · 阅读榜', label: '男频 · 阅读榜', kind: 'board', category: null },
    ] },
  ],
  defaults: { platform: 'hongguo', list: 'all' },
  maxRangeDays: 92,
}
const work = (id: number, title: string, heat: number) => ({
  id: `hongguo:${id}`, sourceId: String(id), platform: 'hongguo' as const, title, tags: ['都市', '逆袭', '甜宠', '多余'],
  episodeCount: 80, wordCount: null, metrics: [{ key: 'heat', label: '热度', value: heat }, { key: 'collection', label: '收藏', value: heat / 10 }],
})
const board = (patch: Partial<MuseRankBoard> = {}): MuseRankBoard => ({
  platform: 'hongguo', board: '综合收藏榜', period: 'range', start: '2026-11-28', end: '2026-12-04', daysInPeriod: 7,
  days: ['28', '29', '30'].map(day => ({ date: `2026-11-${day}` })).concat(['01', '02', '03'].map(day => ({ date: `2026-12-${day}` }))), category: 'ai',
  items: [
    { position: 1, daysOnBoard: 6, averageRank: 2.14, bestRank: 1, work: { ...work(1, 'AI 替身老公', 3_120_000), rankChange: null } },
    { position: 2, daysOnBoard: 6, averageRank: 3.4, bestRank: 2, work: { ...work(2, '镜中的她', 2_680_000), rankChange: null } },
    { position: 3, daysOnBoard: 5, averageRank: 4, bestRank: 3, work: { ...work(3, '星港来信', 2_010_000), rankChange: null } },
  ],
  ...patch,
})

async function fixture() {
  const ctx = new Context(); contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  const station = {
    rankOptions: vi.fn<MuseDataStationClient['rankOptions']>().mockResolvedValue(options),
    rankBoard: vi.fn<MuseDataStationClient['rankBoard']>(), catalog: vi.fn<MuseDataStationClient['catalog']>(),
    douyinGain: vi.fn<MuseDataStationClient['douyinGain']>(), douyinCollection: vi.fn<MuseDataStationClient['douyinCollection']>(),
  }
  const unused = { works: vi.fn(), rush: vi.fn(), douyinCurve: vi.fn(), douyinClips: vi.fn(), saveAudience: vi.fn(), adxBoard: vi.fn() }
  const fiber = ctx.plugin({ inject: ['tools'], apply: (scope: Context) => {
    mountMuseDataTools(scope, { ...unused, ...station }, { pageSize: 10, now: () => new Date('2026-12-04T03:00:00Z'), consoleDataPage: 'https://muse.example/console/data' })
  } })
  await fiber.await()
  let next = 0
  const rank = async (args: object) => await executeToolFixture(ctx, {
    name: 'data_station_rank', arguments: args, callId: ToolCallId(`rank-${++next}`), signal: new AbortController().signal })
  return { ctx, fiber, station, rank }
}

it('reads a ranking by Chinese names over a range and gives the model the list without the card', async () => {
  const f = await fixture()
  f.station.rankBoard.mockResolvedValueOnce(board())
  const result = await f.rank({ platform: '红果短剧', list: '综合收藏榜', category: 'AI剧', from: '11-28', to: '12-04', limit: 2 })
  expect(f.station.rankBoard).toHaveBeenCalledWith({ platform: 'hongguo', board: '综合收藏榜', from: '2026-11-28', to: '2026-12-04', category: 'ai' })
  const text = result.content.map(block => (block.type === 'text' ? block.text : '')).join('')
  expect(JSON.parse(text)).toEqual({
    state: 'ok', summary: '红果 · 综合收藏 · AI 剧 · 2026-11-28 至 2026-12-04 · 覆盖 6/7 天 · 共 3 部',
    command: 'muse rank --platform 红果 --list 综合收藏 --category AI剧 --from 2026-11-28 --to 2026-12-04', total: 3, page: 1, pages: 2,
    works: [
      { rank: 1, id: 'hongguo:1', title: 'AI 替身老公', category: 'AI 剧', tags: ['都市', '逆袭', '甜宠'], 热度: 3_120_000, 收藏: 312_000, daysOnBoard: '6/7', averageRank: 2.1 },
      { rank: 2, id: 'hongguo:2', title: '镜中的她', category: 'AI 剧', tags: ['都市', '逆袭', '甜宠'], 热度: 2_680_000, 收藏: 268_000, daysOnBoard: '6/7', averageRank: 3.4 },
    ],
  })
  expect(result.meta).toMatchObject({ kind: 'muse_rank_card', consolePage: 'https://muse.example/console/data', view: {
    command: 'muse rank --platform 红果 --list 综合收藏 --category AI剧 --from 2026-11-28 --to 2026-12-04', kind: 'board', period: 'range', from: '2026-11-28', to: '2026-12-04', days: 7, covered: 6, total: 3,
    filter: { platform: 'hongguo', list: '综合收藏榜', category: 'ai', from: '2026-11-28', to: '2026-12-04', q: '', page: 1, limit: 2 },
    columns: [{ key: 'heat', label: '热度' }, { key: 'collection', label: '收藏' }] } })
  const presented = f.ctx.tools.get('data_station_rank')?.presentResult?.({}, { content: result.content, isError: false, ...(result.meta === undefined ? {} : { meta: result.meta }) })
  expect(presented).toEqual({ card: 'generic', title: '红果 · 综合收藏 · AI 剧 · 2026-11-28 至 2026-12-04 · 覆盖 6/7 天 · 共 3 部', content: [{ type: 'text', text: [
    '红果 · 综合收藏 · AI 剧 · 2026-11-28 至 2026-12-04 · 覆盖 6/7 天 · 共 3 部', '',
    '| # | 剧名 | 热度 | 收藏 | 上榜 | 平均名次 |', '| --- | --- | --- | --- | --- | --- |',
    '| 1 | AI 替身老公 | 3120000 | 312000 | 6/7 | 2.1 |', '| 2 | 镜中的她 | 2680000 | 268000 | 6/7 | 3.4 |',
  ].join('\n') }] })
})

it('defaults to the whole Hongguo collection by heat over every date, and pages it on the station', async () => {
  const f = await fixture()
  f.station.catalog.mockResolvedValueOnce({ items: [{ ...work(9, '新剧', 50), board: '', rank: null, author: null, observedAt: '2026-12-03T00:00:00Z',
    firstCollectedAt: '2026-12-01T02:00:00Z' }], total: 41, page: 3, limit: 20 })
  const result = await f.rank({ page: 3 })
  expect(f.station.catalog).toHaveBeenCalledWith({ platform: 'hongguo', q: '', page: 3, limit: 20 })
  expect(result.value).toMatchObject({ summary: '红果 · 全部收录 · 不限日期 · 共 41 部', command: 'muse rank --platform 红果 --list 全部收录', pages: 3,
    works: [{ rank: 41, id: 'hongguo:9', title: '新剧', 热度: 50, 收藏: 5, firstCollectedAt: '2026-12-01T02:00:00Z' }] })
  expect(result.meta).toMatchObject({ view: { kind: 'collected', period: 'all', from: null, days: null, covered: null } })
})

it('reads the Douyin daily-gain list for one day, finds by title or topic and pages it itself', async () => {
  const f = await fixture()
  const entry = (position: number, title: string, gain: number) => ({ position, work: work(position, title, 0), topic: { hashtagId: String(position), name: `#${title}` },
    gain, gainDays: 1, views: gain * 30, rising: position === 1, rankChange: position === 1 ? 2 : null })
  f.station.douyinGain.mockResolvedValueOnce({ from: '2026-12-03', to: '2026-12-03', days: ['2026-12-03'], category: null,
    items: [entry(1, '重生后我把反派养成了', 900), entry(2, '灵剑尊归来', 500), entry(3, '反派今天也在装', 100)] })
  const result = await f.rank({ platform: 'douyin', list: '抖音日增', date: '2026-12-03', q: '反派', limit: 1, page: 2 })
  expect(f.station.douyinGain).toHaveBeenCalledWith({ from: '2026-12-03', to: '2026-12-03' })
  expect(result.value).toMatchObject({ summary: '抖音 · 抖音日增榜 · 2026-12-03 · 覆盖 1/1 天 · 共 2 部', total: 2, pages: 2,
    command: 'muse rank --platform 抖音 --list 抖音日增榜 --date 2026-12-03 --q 反派', works: [{ rank: 3, title: '反派今天也在装', 日增: 100, 播放量: 3000 }] })
  f.station.douyinGain.mockResolvedValueOnce({ from: '2026-12-03', to: '2026-12-03', days: ['2026-12-03'], category: null, items: [entry(1, '重生后我把反派养成了', 900)] })
  expect((await f.rank({ platform: '抖音', list: 'douyin-gain' })).value).toMatchObject({ works: [{ rank: 1, change: 2, rising: true }] })
})

it('reads Douyin\'s whole collection on the station with its dates and category', async () => {
  const f = await fixture()
  f.station.douyinCollection.mockResolvedValueOnce({ total: 1, page: 1, limit: 20, items: [{ id: 'douyin-mix:77', title: '合集剧', category: null,
    firstCollectedAt: '2026-11-30T00:00:00Z', work: null, topic: { views: 1200, gain: 30, rising: false } }] })
  const result = await f.rank({ platform: '抖音', from: '2026-11-30' })
  expect(f.station.douyinCollection).toHaveBeenCalledWith({ from: '2026-11-30', to: '2026-12-04', q: '', page: 1, limit: 20 })
  expect(result.value).toMatchObject({ summary: '抖音 · 全部收录 · 2026-11-30 至 2026-12-04 · 共 1 部',
    works: [{ rank: 1, id: 'douyin-mix:77', title: '合集剧', 播放量: 1200, 日增: 30, firstCollectedAt: '2026-11-30T00:00:00Z' }] })
})

it('keeps collected works without a title or published metrics readable', async () => {
  const f = await fixture()
  f.station.catalog.mockResolvedValueOnce({ items: [{ ...work(1, '', 0), title: null, platform: 'fanqie', wordCount: 180_000,
    metrics: [], board: '', rank: null, author: null, observedAt: '2026-12-01T00:00:00Z', firstCollectedAt: '2026-12-01T00:00:00Z' }],
  total: 1, page: 1, limit: 20 })
  const result = await f.rank({ platform: '番茄', date: '2026-12-01' })
  expect(result.value).toMatchObject({ works: [{ rank: 1, title: '1', 字数: 180_000 }] })
  expect(result.meta).toMatchObject({ view: { period: 'day', items: [{ values: [null, 180_000] }] } })
  f.station.douyinCollection.mockResolvedValueOnce({ total: 1, page: 1, limit: 20, items: [{ id: 'douyin-mix:2', title: '新合集',
    category: 'real', firstCollectedAt: '2026-12-01T00:00:00Z', work: work(2, '新合集', 10), topic: null }] })
  const collected = await f.rank({ platform: '抖音', date: '2026-12-01' })
  expect(collected.meta).toMatchObject({ view: { period: 'day', days: 1, items: [{ title: '新合集', values: [null, null],
    category: 'real', tags: ['都市', '逆袭', '甜宠'], rising: null }] } })
})

it('searches a multi-day Douyin rank by work alias and keeps a missing topic or title readable', async () => {
  const f = await fixture()
  f.station.douyinGain.mockResolvedValueOnce({ from: '2026-12-01', to: '2026-12-03', days: ['2026-12-01', '2026-12-03'], category: 'ai',
    items: [{ position: 1, work: { ...work(6, '', 0), title: null, tags: ['CITY', '恋爱'] },
      topic: { hashtagId: '77', name: null }, gain: 17, gainDays: 2, views: 1300, rising: false, rankChange: 4 }] })
  const filter: MuseRankFilter = { platform: 'douyin', list: 'douyin-gain', category: 'ai', from: '2026-12-01',
    to: '2026-12-03', q: ' City ', page: 1, limit: 20 }
  const result = await readRank(f.station, { ...options, categories: [] }, filter)
  expect(result).toMatchObject({ period: 'range', days: 3, covered: 2, labels: { category: 'ai' },
    items: [{ position: 1, title: '6', values: [17, 1300], change: null }] })
  expect(rankTable(result, 2)).toContain('| 1 | 6 | 17 | 1300 | — | — |')
})

it('answers arguments that do not fit the station\'s choices with what does, without reading a list', async () => {
  const f = await fixture()
  const guidance = async (args: object) => {
    const value = (await f.rank(args)).value
    expect(value).toMatchObject({ state: 'error', code: 'invalid-input' })
    return (value as { guidance: string }).guidance
  }
  expect(await guidance({ platform: '快手' })).toBe('platform 只能是：红果、抖音、番茄。')
  expect(await guidance({ list: '综合必看' })).toBe('红果能看的榜单：全部收录、漫剧热播、AI 热播、综合收藏。')
  expect(await guidance({ list: 'AI 热播', category: '漫剧' })).toBe('红果的漫剧能看的榜单：全部收录、漫剧热播、综合收藏。')
  expect(await guidance({ platform: '番茄', category: '3D 漫剧' })).toBe('番茄没有大类，去掉 category 再试。')
  expect(await guidance({ category: '短剧' })).toBe('category 只能是：漫剧、AI 剧、真人剧，不填就是全部。')
  expect(await guidance({ date: '12-01', from: '11-01' })).toContain('只能用一种')
  expect(await guidance({ date: '2026-02-30' })).toContain('YYYY-MM-DD')
  expect(await guidance({ date: '2026-12-05' })).toContain('不能晚于今天')
  expect(await guidance({ to: '12-01' })).toContain('只给 to 不行')
  for (const dates of [{ from: '12/01' }, { from: '12-01', to: 'next week' }, { from: '12-02', to: '12-01' }]) {
    expect(await guidance(dates)).toContain('from 不晚于 to')
  }
  expect(await guidance({ from: '2026-08-01', to: '2026-12-01' })).toBe('起止最多 92 天，现在是 123 天。')
  expect(await guidance({ limit: 51 })).toContain('limit 是 1 到 50')
  for (const read of [f.station.rankBoard, f.station.catalog, f.station.douyinGain, f.station.douyinCollection]) {
    expect(read).not.toHaveBeenCalled()
  }
})

it('refuses a category when the station offers conflicting entries for a list ID', async () => {
  const f = await fixture()
  f.station.rankOptions.mockResolvedValueOnce({ ...options, platforms: options.platforms.map(platform => platform.id !== 'hongguo'
    ? platform
    : { ...platform, lists: [
      { id: '综合收藏榜', label: '真人收藏', category: 'real', kind: 'board' },
      ...platform.lists,
    ] }) })

  expect((await f.rank({ category: 'AI剧', list: '综合收藏' })).value).toMatchObject({
    code: 'invalid-input', guidance: '平台、榜单、大类或日期对不上数据站的选项，换一个再试。',
  })
  expect(f.station.rankBoard).not.toHaveBeenCalled()
})

it('refuses a list from a second platform entry when the same platform ID does not offer it', async () => {
  const f = await fixture()
  f.station.rankOptions.mockResolvedValueOnce({ ...options, defaults: { platform: 'hongguo', list: 'all' },
    platforms: [...options.platforms, { id: 'hongguo', label: '红果专版', categories: true, defaultList: 'exclusive',
      lists: [{ id: 'exclusive', label: '专版榜单', category: null, kind: 'board' }] }] })

  expect((await f.rank({ platform: '红果专版', list: '专版榜单' })).value).toMatchObject({
    code: 'invalid-input', guidance: '平台、榜单、大类或日期对不上数据站的选项，换一个再试。',
  })
  expect(f.station.rankBoard).not.toHaveBeenCalled()
})

it('counts an incomplete date range as zero days', () => {
  expect(rankSpanDays(null, '2026-11-30')).toBe(0)
  expect(rankSpanDays('2026-11-30', null)).toBe(0)
})

it('reads a day without a year as the latest such day, and tells the model what each station failure means', async () => {
  const f = await fixture()
  f.station.rankBoard.mockResolvedValueOnce(board({ period: 'day', start: '2025-12-31', end: '2025-12-31', daysInPeriod: 1,
    days: [{ date: '2025-12-31' }], items: [{ position: 1, daysOnBoard: 1, averageRank: 1, bestRank: 1,
      work: { ...work(3, '', 50), title: null, rankChange: null } }] }))
  expect((await f.rank({ list: '综合收藏', date: '12-31' })).value).toMatchObject({ works: [{ rank: 1, title: '3' }] })
  expect(f.station.rankBoard).toHaveBeenLastCalledWith({ platform: 'hongguo', board: '综合收藏榜', from: '2025-12-31', to: '2025-12-31' })
  f.station.rankOptions.mockRejectedValueOnce(new MuseDataError('novel-not-offered'))
  const offered = (await f.rank({})).value
  expect(offered).toMatchObject({ state: 'error', code: 'novel-not-offered' })
  expect(JSON.stringify(offered)).toContain('hongguo_rankings')
  f.station.rankBoard.mockRejectedValueOnce(new MuseDataError('not-found'))
  const missing = (await f.rank({ list: '综合收藏' })).value
  expect(missing).toMatchObject({ code: 'not-found' })
  expect(JSON.stringify(missing)).toContain('还没有采到')
  f.station.catalog.mockRejectedValueOnce(new MuseDataError('sign-in-required'))
  const signedOut = await f.rank({})
  expect(signedOut.value).toMatchObject({ state: 'error', code: 'sign-in-required' })
  expect(signedOut.meta).toBeUndefined()
})

it('registers a deferred tool that presents its call by filter and goes away on unload', async () => {
  const f = await fixture()
  const tool = f.ctx.tools.get('data_station_rank')
  expect(f.ctx.tools.schemas().find(row => row.name === 'data_station_rank')?.deferLoading).toBe(true)
  expect(tool?.presentCall?.({ list: '综合收藏', category: 'AI剧' })).toEqual({ card: 'generic', title: '红果 · 综合收藏 · AI剧', kind: 'read' })
  expect(tool?.presentCall?.({ platform: '抖音' })).toEqual({ card: 'generic', title: '抖音 · 全部收录', kind: 'read' })
  expect(tool?.presentResult?.({}, { content: [], isError: true })).toBeUndefined()
  expect(tool?.presentResult?.({}, { content: [], isError: false, meta: { kind: RANK_CARD_KIND, view: { items: null } } })).toBeUndefined()
  await f.fiber.dispose()
  expect(f.ctx.tools.get('data_station_rank')).toBeUndefined()
})

it('uses the first offered list when the station default disappears and explains empty results', async () => {
  const f = await fixture()
  f.station.rankOptions.mockResolvedValue({ ...options,
    platforms: options.platforms.map(platform => platform.id === 'hongguo' ? { ...platform, defaultList: 'retired' } : platform) })
  f.station.catalog.mockResolvedValue({ items: [], total: 0, page: 1, limit: 20 })
  expect((await f.rank({})).value).toMatchObject({ total: 0, works: [], guidance: '这组筛选下没有作品。换个日期或榜单再试。' })
  expect((await f.rank({ q: '无关' })).value).toMatchObject({ total: 0, works: [], guidance: '没有剧名或标签对得上 q 的作品，去掉 q 再试。' })
  expect(f.station.catalog).toHaveBeenLastCalledWith({ platform: 'hongguo', q: '无关', page: 1, limit: 20 })
})

it('retains station category ids without labels and rejects an invalid ranking receipt', async () => {
  const f = await fixture()
  f.station.rankOptions.mockResolvedValueOnce({ ...options, categories: [] })
  f.station.douyinCollection.mockResolvedValueOnce({ total: 1, page: 1, limit: 20, items: [{ id: 'douyin:1', title: '剧情',
    category: 'real', work: null, topic: null, firstCollectedAt: '2026-12-01T00:00:00Z' }] })
  expect((await f.rank({ platform: '抖音' })).value).toMatchObject({ works: [{ category: 'real' }] })
  f.station.rankBoard.mockResolvedValueOnce(board({ daysInPeriod: Number.POSITIVE_INFINITY }))
  expect((await f.rank({ list: '综合收藏' })).value).toMatchObject({ code: 'invalid-response' })
  f.station.rankBoard.mockRejectedValueOnce(new MuseDataError('invalid-input'))
  expect((await f.rank({ list: '综合收藏' })).value).toMatchObject({ code: 'invalid-input', guidance: '数据站不接受这组筛选。换个榜单或日期再试。' })
})

it('checks filters, counts days and writes the request and table for a read', async () => {
  const filter: MuseRankFilter = { platform: 'fanqie', list: '男频 · 阅读榜', category: null, from: '2026-12-01', to: '2026-12-01', q: '都市', page: 1, limit: 20 }
  expect(rankFilterProblem(options, filter)).toBeUndefined()
  expect(rankFilterProblem(options, { ...filter, list: '综合收藏榜' })).toBe('list')
  expect(rankFilterProblem(options, { ...filter, category: 'ai' })).toBe('category')
  expect(rankFilterProblem(options, { ...filter, to: null })).toBe('dates')
  expect(rankFilterProblem(options, { ...filter, from: '2026-12-02' })).toBe('dates')
  expect(rankFilterProblem(options, { ...filter, from: '2026-01-01', to: '2026-12-01' })).toBe('range')
  expect(rankFilterProblem(options, { ...filter, limit: 0 })).toBe('page')
  expect(rankSpanDays('2026-02-27', '2026-03-01')).toBe(3)
  expect(rankSpanDays('2026-03-01', '2026-02-27')).toBe(0)
  expect(rankSpanDays('bad', '2026-12-01')).toBe(0)
  expect(rankSpanDays('2026-12-01', 'bad')).toBe(0)
  expect(beijingToday(new Date('2026-12-04T16:30:00Z'))).toBe('2026-12-05')
  await expect(readRank({ rankOptions: vi.fn(), rankBoard: vi.fn(), catalog: vi.fn(), douyinGain: vi.fn(), douyinCollection: vi.fn() }, options, { ...filter, list: 'x' }))
    .rejects.toEqual(new MuseDataError('invalid-input'))
  const view: MuseRankView = { filter, kind: 'board', labels: { platform: '番茄', list: '男频 · 阅读榜', category: null }, command: '', period: 'day',
    from: '2026-12-01', to: '2026-12-01', days: 1, covered: 1, columns: [{ key: 'currentReaders', label: '在读' }], total: 1,
    items: [{ position: 4, id: 'fanqie:1', title: '长夜 | 将明', category: null, tags: [], values: [null], change: -2, daysOnBoard: null, averageRank: null,
      firstCollectedAt: null, rising: null }] }
  expect(rankCommand(view)).toBe('muse rank --platform 番茄 --list "男频 · 阅读榜" --date 2026-12-01 --q 都市')
  expect(rankTable(view, 10).split('\n').slice(2)).toEqual(['| # | 剧名 | 在读 | 涨跌 |', '| --- | --- | --- | --- |', '| 4 | 长夜 ／ 将明 | — | ↓2 |'])
  const entry = view.items[0]
  if (entry === undefined) throw new Error('Expected a ranked work')
  expect(rankTable({ ...view, items: [{ ...entry, change: 0 }, { ...entry, change: 3 }] }, 2))
    .toContain('| 4 | 长夜 ／ 将明 | — | 0 |\n| 4 | 长夜 ／ 将明 | — | ↑3 |')
  expect(rankTable({ ...view, items: [{ ...entry, change: null }] }, 1)).toContain('| 4 | 长夜 ／ 将明 | — | — |')
  expect(rankTable({ ...view, kind: 'collected', filter: { ...filter, page: 2 }, items: [{ ...entry, position: null }] }, 1).split('\n').slice(2))
    .toEqual(['| # | 剧名 | 在读 |', '| --- | --- | --- |', '| 21 | 长夜 ／ 将明 | — |'])
  expect(rankCommand({ ...view, filter: { ...filter, q: '都市 "甜 宠"' } })).toContain('--q "都市 甜 宠"')
})

it.each([
  { patch: { platform: 'qimao' }, problem: 'list' },
  { patch: { list: 'AI 热播榜', category: 'manju' }, problem: 'category' },
  { patch: { from: '2026-02-30' }, problem: 'dates' },
  { patch: { to: 'next week' }, problem: 'dates' },
  { patch: { page: 0 }, problem: 'page' },
  { patch: { page: 1.5 }, problem: 'page' },
  { patch: { page: 100_001 }, problem: 'page' },
  { patch: { limit: 50.5 }, problem: 'page' },
  { patch: { limit: 51 }, problem: 'page' },
  { patch: { q: '短'.repeat(201) }, problem: 'page' },
] satisfies Array<{ patch: Partial<MuseRankFilter>; problem: string }>)('rejects invalid rank filters for $patch', async ({ patch, problem }) => {
  const f = await fixture()
  const filter: MuseRankFilter = { platform: 'hongguo', list: 'all', category: null, from: '2026-12-01',
    to: '2026-12-04', q: '', page: 1, limit: 20, ...patch }
  expect(rankFilterProblem(options, filter)).toBe(problem)
  await expect(readRank(f.station, options, filter)).rejects.toMatchObject({ code: 'invalid-input' })
  expect(f.station.catalog).not.toHaveBeenCalled()
})
