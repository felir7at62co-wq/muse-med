/** Rank options and station answers for the rank card tests. */
import type { MuseDataPlatform, MuseRankCategory, MuseRankFilter, MuseRankOptions, MuseRankView } from '@deepseek-ai/dsh-muse-account/types'

/** The station's rank options: four platforms, three categories. */
export const OPTIONS: MuseRankOptions = {
  categories: [{ id: 'manju', label: 'Comic', hint: null }, { id: 'ai', label: 'AI', hint: 'Made with AI' }, { id: 'real', label: 'Live action', hint: null }],
  platforms: [
    { id: 'hongguo', label: '红果', categories: true, defaultList: 'all', lists: [
      { id: 'all', label: 'All collected', kind: 'collected', category: null },
      { id: '综合热播榜', label: 'Hot', kind: 'board', category: null },
      { id: 'AI剧榜', label: 'AI chart', kind: 'board', category: 'ai' },
      { id: '漫剧榜', label: 'Comic chart', kind: 'board', category: 'manju' }] },
    { id: 'douyin', label: '抖音', categories: true, defaultList: 'douyin-gain', lists: [
      { id: 'douyin-gain', label: 'Daily gain', kind: 'douyin-gain', category: null },
      { id: 'all', label: 'All collected', kind: 'douyin-collected', category: null }] },
    { id: 'lvpaopao', label: '绿泡泡', categories: false, defaultList: 'all', lists: [{ id: 'all', label: 'All collected', kind: 'collected', category: null }] },
    { id: 'fanqie', label: '番茄', categories: false, defaultList: 'all', lists: [
      { id: 'all', label: 'All collected', kind: 'collected', category: null }, { id: '男频阅读榜', label: 'Men reading', kind: 'board', category: null }] },
  ],
  defaults: { platform: 'hongguo', list: 'all' },
  maxRangeDays: 92,
}
type Row = {
  id: string
  title: string
  category: MuseRankCategory | null
  tags: string[]
  values: (number | null)[]
  change: number | null
}
const ROWS: Partial<Record<MuseDataPlatform, Row[]>> = {
  hongguo: [{ id: 'hongguo:1', title: 'Spoiled Daughter', category: 'ai', tags: ['Urban', 'Family'], values: [89_580_000, 1_427_000], change: 2 },
    { id: 'hongguo:2', title: 'Quiet Home', category: null, tags: ['Family'], values: [null, null], change: -1 }],
  douyin: [{ id: 'douyin-mix:1', title: 'Office Swap', category: null, tags: [], values: [1_200_000, 12_954_957], change: 0 }],
  fanqie: [{ id: 'fanqie:1', title: 'Handed to the State', category: null, tags: ['Urban'], values: [1_110_841, 9.1], change: null }],
}
const COLUMNS: Partial<Record<MuseDataPlatform, MuseRankView['columns']>> = {
  douyin: [{ key: 'gain', label: '日增' }, { key: 'views', label: '播放量' }],
  fanqie: [{ key: 'words', label: '字数' }, { key: 'rating', label: '评分' }],
}

/**
 * The rank view the station would answer for a rank address.
 * @param url - The rank address.
 * @param found - Works in all, when not the rows shown.
 * @returns The view.
 */
export function viewOf(url: URL, found: number | undefined): MuseRankView {
  const p = (name: string) => url.searchParams.get(name) ?? ''
  const platform = p('platform') as MuseDataPlatform
  const list = OPTIONS.platforms.find(entry => entry.id === platform)?.lists.find(entry => entry.id === p('list'))
  const kind = list?.kind ?? 'collected'
  const from = p('from') || null
  const to = p('to') || null
  const filter: MuseRankFilter = { platform, list: p('list'), category: (p('category') || null) as MuseRankCategory | null, from, to, q: p('q'), page: Number(p('page')), limit: Number(p('limit')) }
  const ranked = kind === 'board' || kind === 'douyin-gain'
  const range = from !== null && from !== to
  const items = (p('q') === 'x' ? [] : ROWS[platform] ?? []).map((row, index) => ({
    position: ranked ? index + 1 : null, id: row.id, title: row.title, category: row.category, tags: row.tags, values: row.values,
    change: ranked && !range ? row.change : null, daysOnBoard: ranked && range ? 5 : null, averageRank: ranked && range ? 2.4 : null,
    firstCollectedAt: ranked ? null : '2026-11-20T08:00:00.000Z', rising: null,
  }))
  return { filter, kind, labels: { platform, list: list?.label ?? filter.list, category: null }, command: `muse rank --platform ${platform}`, period: ranked ? (range ? 'range' : 'day') : 'all', from, to,
    days: ranked ? (range ? 7 : 1) : null, covered: ranked ? (range ? 6 : 1) : null, columns: COLUMNS[platform] ?? [{ key: 'heat', label: '热度' }, { key: 'collection', label: '收藏' }],
    total: found ?? items.length, items }
}
