/** Replay a historical ranking request as ordinary tool output with no embedded business card. */
import assert from 'node:assert/strict'
import { importSnapshotModule } from '../muse-fixture-import.mjs'

const { mountMuseDataTools } = await importSnapshotModule(
  new URL('../../../packages/host/muse-account/src/data-tools.ts', import.meta.url),
  new URL('../../../packages/host/muse-account/lib/types/data-tools.js', import.meta.url),
)

/** Loader name retained by the historical ranking recording. */
export const name = 'snapshot-data-rank-card'
/** The tool registry the shipped data tools register into. */
export const inject = ['tools']

/** The station's rank filter choices, as its options route states them. */
const options = {
  categories: [{ id: 'manju', label: '漫剧', hint: '3D 漫剧' }, { id: 'ai', label: 'AI 剧', hint: 'AI 真人短剧' }, { id: 'real', label: '真人剧', hint: null }],
  platforms: [
    { id: 'hongguo', label: '红果', categories: true, defaultList: 'all', lists: [
      { id: 'all', label: '全部收录', kind: 'collected', category: null },
      { id: 'AI 热播榜', label: 'AI 热播', kind: 'board', category: 'ai' },
      { id: '综合收藏榜', label: '综合收藏', kind: 'board', category: null },
    ] },
    { id: 'douyin', label: '抖音', categories: true, defaultList: 'all', lists: [
      { id: 'all', label: '全部收录', kind: 'douyin-collected', category: null },
      { id: 'douyin-gain', label: '抖音日增榜', kind: 'douyin-gain', category: null },
    ] },
  ],
  defaults: { platform: 'hongguo', list: 'all' },
  maxRangeDays: 92,
}

const work = (id, title, heat) => ({
  id: `hongguo:${id}`, sourceId: String(id), platform: 'hongguo', title, tags: ['都市', '逆袭'], episodeCount: 80, wordCount: null,
  metrics: [{ key: 'heat', label: '热度', value: heat }, { key: 'collection', label: '收藏', value: heat / 10 }], rankChange: null,
})

/** The 综合收藏榜 over the last 7 Beijing days with 6 collected days, AI dramas only. */
const board = {
  platform: 'hongguo', board: '综合收藏榜', period: 'range', start: '2026-11-28', end: '2026-12-04', daysInPeriod: 7, category: 'ai',
  days: ['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03'].map(date => ({ date })),
  items: [
    { position: 1, daysOnBoard: 6, averageRank: 2.14, bestRank: 1, work: work(1, 'AI 替身老公', 3_120_000) },
    { position: 2, daysOnBoard: 6, averageRank: 3.4, bestRank: 2, work: work(2, '镜中的她', 2_680_000) },
    { position: 3, daysOnBoard: 5, averageRank: 4, bestRank: 3, work: work(3, '星港来信', 2_010_000) },
  ],
}

/**
 * Mount the shipped data tools with a station stand-in that answers one ranking.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Shipped Headless profile context.
 * @returns {void} Completion after registration.
 */
export function apply(ctx) {
  const unread = async () => { throw new Error('not read in this recording') }
  mountMuseDataTools(ctx, {
    rankOptions: async () => options,
    rankBoard: async () => board,
    catalog: unread, douyinGain: unread, douyinCollection: unread, works: unread, rush: unread, douyinCurve: unread, douyinClips: unread,
    saveAudience: unread,
  }, { pageSize: 10, now: () => new Date('2026-12-04T03:00:00Z') })
  ctx.on('agent/turn-stopping', ({ agent }) => {
    const results = agent.session.snapshotEvents().filter(event => event.type === 'tool/result')
    assert.equal(results.length, 1)
    const { message, meta } = results[0].data
    assert.equal(message.isError, false)
    const answer = JSON.parse(message.content[0].text)
    assert.equal(answer.state, 'ok')
    assert.deepEqual(answer.works.map(work => work.id), board.items.map(row => row.work.id))
    assert.ok(!Object.hasOwn(answer, 'card'))
    assert.notEqual(meta?.kind, 'muse_rank_card')
  })
}
