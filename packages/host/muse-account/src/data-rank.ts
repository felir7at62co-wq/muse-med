/**
 * 数据榜 reads shared by the data drawer, the rank card and `data_station_rank`: check a filter against the station's rank
 * options, read the list it names from the endpoint that list's kind uses, and project one {@link MuseRankView}.
 */
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { MuseDataError, type MuseDataStationClient, type MuseRankSpan } from './data-station.ts'
import type {
  MuseDataMetric, MuseDataPlatform, MuseRankColumn, MuseRankFilter, MuseRankItem, MuseRankOptions, MuseRankView,
} from './types.ts'

/** Station reads one rank read needs. */
export type MuseRankStation = Pick<MuseDataStationClient, 'rankOptions' | 'rankBoard' | 'catalog' | 'douyinGain' | 'douyinCollection'>

/** Most works one page of a rank read holds. */
export const RANK_PAGE_MAX = 50
/** Longest `q` a rank read accepts. */
export const RANK_QUERY_MAX = 200
/** Highest page number a rank read accepts. */
const PAGE_MAX = 100_000
/** Tags a rank item keeps. */
const ITEM_TAGS = 3
const DAY_MS = 86_400_000
/** Beijing is UTC+8 all year. */
const BEIJING_OFFSET_MS = 8 * 3_600_000
const BEIJING_DAY = /^(\d{4})-(\d{2})-(\d{2})$/u

/** Model-facing column names; the drawer and the card show their own localized names by key. */
const COLUMN_LABELS = {
  heat: '热度', collection: '收藏', likes: '点赞', comments: '评论', currentReaders: '在读', words: '字数', gain: '日增', views: '播放量',
}
type RankColumnKey = keyof typeof COLUMN_LABELS

/** The two metrics each platform's rankings and collection show. */
const PLATFORM_COLUMNS: Record<MuseDataPlatform, readonly RankColumnKey[]> = {
  hongguo: ['heat', 'collection'], douyin: ['heat', 'collection'], lvpaopao: ['likes', 'comments'], fanqie: ['currentReaders', 'words'], qimao: ['heat', 'words'],
}
const DOUYIN_GAIN_COLUMNS = ['gain', 'views'] as const
const DOUYIN_COLLECTED_COLUMNS = ['views', 'gain'] as const

/**
 * Day number of a Beijing date.
 * @param day - `YYYY-MM-DD`.
 * @returns Days since 1970-01-01, or undefined for text that is not a calendar date.
 */
export function rankDayNumber(day: string): number | undefined {
  const parts = BEIJING_DAY.exec(day)
  if (parts === null) return undefined
  const time = Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]))
  return new Date(time).toISOString().slice(0, 10) === day ? time / DAY_MS : undefined
}

/**
 * Today's Beijing date.
 * @param now - The current time.
 * @returns `YYYY-MM-DD`.
 */
export function beijingToday(now: Date): string {
  return new Date(now.getTime() + BEIJING_OFFSET_MS).toISOString().slice(0, 10)
}

/**
 * Inclusive calendar days from one Beijing date to another.
 * @param from - First date.
 * @param to - Last date.
 * @returns The day count; 0 when either is not a date or `to` is before `from`.
 */
export function rankSpanDays(from: string, to: string): number {
  const start = rankDayNumber(from)
  const end = rankDayNumber(to)
  return start === undefined || end === undefined || end < start ? 0 : end - start + 1
}

/**
 * The list a filter names on its platform.
 * @param options - The station's rank options.
 * @param filter - Platform and list IDs.
 * @returns The platform and the list, or undefined when the platform does not offer it.
 */
export function rankListOf(
  options: MuseRankOptions,
  filter: Pick<MuseRankFilter, 'platform' | 'list'>,
): { platform: MuseRankOptions['platforms'][number]; list: MuseRankOptions['platforms'][number]['lists'][number] } | undefined {
  const platform = options.platforms.find(entry => entry.id === filter.platform)
  const list = platform?.lists.find(entry => entry.id === filter.list)
  return platform === undefined || list === undefined ? undefined : { platform, list }
}

/**
 * Check a rank request's paging and search limits.
 * @param filter - Page number, page size and search text.
 * @returns Whether the station accepts these limits.
 */
export function validRankPage(filter: Pick<MuseRankFilter, 'page' | 'limit' | 'q'>): boolean {
  return Number.isSafeInteger(filter.page) && filter.page >= 1 && filter.page <= PAGE_MAX
    && Number.isSafeInteger(filter.limit) && filter.limit >= 1 && filter.limit <= RANK_PAGE_MAX && filter.q.length <= RANK_QUERY_MAX
}

/**
 * Why a filter does not fit the station's options, as one fixed reason.
 * @param options - The station's rank options.
 * @param filter - The filter.
 * @returns The reason, or undefined when the filter fits.
 */
export function rankFilterProblem(options: MuseRankOptions, filter: MuseRankFilter): 'list' | 'category' | 'dates' | 'range' | 'page' | undefined {
  const found = rankListOf(options, filter)
  if (found === undefined) return 'list'
  if (filter.category !== null && (!found.platform.categories || (found.list.category !== null && found.list.category !== filter.category))) return 'category'
  if ((filter.from === null) !== (filter.to === null)) return 'dates'
  if (filter.from !== null && filter.to !== null) {
    if (rankDayNumber(filter.from) === undefined || rankDayNumber(filter.to) === undefined || filter.to < filter.from) return 'dates'
    if (rankSpanDays(filter.from, filter.to) > options.maxRangeDays) return 'range'
  }
  return validRankPage(filter) ? undefined : 'page'
}

/**
 * Read one rank list as the signed-in member.
 * @param station - Station reads.
 * @param options - The station's rank options, read for this request.
 * @param filter - A filter that fits `options`.
 * @returns One page of the list with what it covers; `invalid-input` for a filter that does not fit.
 */
export async function readRank(station: MuseRankStation, options: MuseRankOptions, filter: MuseRankFilter): Promise<MuseRankView> {
  const found = rankListOf(options, filter)
  if (found === undefined || rankFilterProblem(options, filter) !== undefined) throw new MuseDataError('invalid-input')
  const span: MuseRankSpan = {
    ...(filter.from === null ? {} : { from: filter.from }), ...(filter.to === null ? {} : { to: filter.to }),
    ...(filter.category === null ? {} : { category: filter.category }),
  }
  const category = filter.category
  const labels = {
    platform: found.platform.label, list: found.list.label,
    category: category === null ? null : options.categories.find(entry => entry.id === category)?.label ?? category,
  }
  const base = { filter, kind: found.list.kind, labels, command: rankCommand({ filter, labels }) }
  switch (found.list.kind) {
    case 'collected': {
      const keys = PLATFORM_COLUMNS[filter.platform]
      const page = await station.catalog({ ...span, platform: filter.platform, q: filter.q, page: filter.page, limit: filter.limit })
      return { ...base, ...collectedDates(filter), columns: columnsOf(keys), total: page.total,
        items: page.items.map(work => item({ id: work.id, title: work.title ?? work.sourceId, category, tags: work.tags,
          values: keys.map(key => metricOf(work, key)), firstCollectedAt: work.firstCollectedAt })) }
    }
    case 'douyin-collected': {
      const page = await station.douyinCollection({ ...span, q: filter.q, page: filter.page, limit: filter.limit })
      return { ...base, ...collectedDates(filter), columns: columnsOf(DOUYIN_COLLECTED_COLUMNS), total: page.total,
        items: page.items.map(drama => item({
          id: drama.id, title: drama.title, category: drama.category ?? category, tags: drama.work?.tags ?? [],
          values: [drama.topic?.views ?? null, drama.topic?.gain ?? null], firstCollectedAt: drama.firstCollectedAt,
          rising: drama.topic?.rising ?? null,
        })) }
    }
    case 'douyin-gain': {
      const board = await station.douyinGain(span)
      const listed = board.items.filter(entry => matches(filter.q, entry.work.title ?? entry.work.sourceId, [...entry.work.tags, entry.topic.name ?? '']))
      return { ...base, period: board.from === board.to ? 'day' : 'range', from: board.from, to: board.to, days: rankSpanDays(board.from, board.to),
        covered: board.days.length, columns: columnsOf(DOUYIN_GAIN_COLUMNS), total: listed.length,
        items: pageOf(listed, filter).map(entry => item({
          position: entry.position, id: entry.work.id, title: entry.work.title ?? entry.work.sourceId, category, tags: entry.work.tags,
          values: [entry.gain, entry.views], change: board.from === board.to ? entry.rankChange : null, rising: entry.rising,
        })) }
    }
    case 'board': {
      const keys = PLATFORM_COLUMNS[filter.platform]
      const board = await station.rankBoard({ ...span, platform: filter.platform, board: filter.list })
      const day = board.period === 'day'
      const listed = board.items.filter(entry => matches(filter.q, entry.work.title ?? entry.work.sourceId, entry.work.tags))
      return { ...base, period: day ? 'day' : 'range', from: board.start, to: board.end, days: board.daysInPeriod, covered: board.days.length,
        columns: columnsOf(keys), total: listed.length,
        items: pageOf(listed, filter).map(entry => item({
          position: entry.position, id: entry.work.id, title: entry.work.title ?? entry.work.sourceId, category, tags: entry.work.tags,
          values: keys.map(key => metricOf(entry.work, key)), change: day ? entry.work.rankChange ?? null : null,
          ...(day ? {} : { daysOnBoard: entry.daysOnBoard, averageRank: entry.averageRank }),
        })) }
    }
    /* v8 ignore next -- the station schema validates the closed list kind union. */
    default: return assertNever(found.list.kind, 'rank list kind')
  }
}

/**
 * One line of a `muse rank` request for the filter, which `data_station_rank` reads as its arguments.
 * @param view - A rank read.
 * @returns The request, such as `muse rank --platform 红果 --list 综合收藏 --category AI剧 --from 2026-11-28 --to 2026-12-04`.
 */
export function rankCommand(view: Pick<MuseRankView, 'filter' | 'labels'>): string {
  const word = (value: string) => (/\s/u.test(value) ? `"${value.replaceAll('"', '')}"` : value)
  const parts = ['muse rank', '--platform', word(view.labels.platform), '--list', word(view.labels.list)]
  if (view.labels.category !== null) parts.push('--category', view.labels.category.replace(/\s+/gu, ''))
  const { from, to, q } = view.filter
  if (from !== null && to !== null) parts.push(...from === to ? ['--date', from] : ['--from', from, '--to', to])
  if (q.trim() !== '') parts.push('--q', word(q.trim()))
  return parts.join(' ')
}

/**
 * The first rows of a rank read as a Markdown table, for places that show no card.
 * @param view - A rank read.
 * @param rows - Most rows.
 * @returns A heading line and the table.
 */
export function rankTable(view: MuseRankView, rows: number): string {
  const range = view.days !== null && view.days > 1
  const head = ['#', '剧名', ...view.columns.map(column => column.label), ...range ? ['上榜', '平均名次'] : view.period === 'day' && view.kind !== 'collected' ? ['涨跌'] : []]
  const cell = (text: string) => text.replaceAll('|', '／').replace(/\s+/gu, ' ')
  const lines = view.items.slice(0, rows).map((entry, index) => [
    String(entry.position ?? (view.filter.page - 1) * view.filter.limit + index + 1), cell(entry.title),
    ...entry.values.map(value => (value === null ? '—' : String(value))),
    ...range ? [entry.daysOnBoard === null ? '—' : `${entry.daysOnBoard}/${view.days}`, entry.averageRank === null ? '—' : entry.averageRank.toFixed(1)]
      : view.period === 'day' && view.kind !== 'collected' ? [entry.change === null ? '—' : entry.change > 0 ? `↑${entry.change}` : entry.change < 0 ? `↓${-entry.change}` : '0'] : [],
  ])
  return [rankHeading(view), '', `| ${head.join(' | ')} |`, `|${head.map(() => ' --- ').join('|')}|`, ...lines.map(line => `| ${line.join(' | ')} |`)].join('\n')
}

/**
 * The one-line summary of a rank read: platform, list, category, dates, coverage and total.
 * @param view - A rank read.
 * @returns The summary.
 */
export function rankHeading(view: MuseRankView): string {
  const dates = view.from === null || view.to === null ? '不限日期' : view.from === view.to ? view.from : `${view.from} 至 ${view.to}`
  const covered = view.days !== null && view.covered !== null && view.kind !== 'collected' && view.kind !== 'douyin-collected' ? [`覆盖 ${view.covered}/${view.days} 天`] : []
  return [view.labels.platform, view.labels.list, ...view.labels.category === null ? [] : [view.labels.category], dates, ...covered, `共 ${view.total} 部`].join(' · ')
}

function collectedDates(filter: MuseRankFilter): Pick<MuseRankView, 'period' | 'from' | 'to' | 'days' | 'covered'> {
  if (filter.from === null || filter.to === null) return { period: 'all', from: null, to: null, days: null, covered: null }
  return { period: filter.from === filter.to ? 'day' : 'range', from: filter.from, to: filter.to, days: rankSpanDays(filter.from, filter.to), covered: null }
}

function columnsOf(keys: readonly RankColumnKey[]): MuseRankColumn[] {
  return keys.map(key => ({ key, label: COLUMN_LABELS[key] }))
}

function metricOf(work: { readonly metrics: readonly MuseDataMetric[]; readonly wordCount: number | null }, key: string): number | null {
  return key === 'words' ? work.wordCount : work.metrics.find(metric => metric.key === key)?.value ?? null
}

function matches(q: string, title: string, tags: readonly string[]): boolean {
  const words = q.trim().toLowerCase()
  return words === '' || title.toLowerCase().includes(words) || tags.some(tag => tag.toLowerCase().includes(words))
}

function pageOf<T>(items: readonly T[], filter: Pick<MuseRankFilter, 'page' | 'limit'>): T[] {
  return items.slice((filter.page - 1) * filter.limit, filter.page * filter.limit)
}

function item(fields: Partial<MuseRankItem> & Pick<MuseRankItem, 'id' | 'title' | 'category' | 'tags' | 'values'>): MuseRankItem {
  return {
    position: null, change: null, daysOnBoard: null, averageRank: null, firstCollectedAt: null, rising: null,
    ...fields, tags: fields.tags.slice(0, ITEM_TAGS),
  }
}
