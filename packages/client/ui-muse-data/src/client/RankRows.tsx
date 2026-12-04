/** Rows of one rank read (数据榜) and the words around them: platform and column names, dates, the summary line and 引用. */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MuseDataPlatform, MuseRankFilter, MuseRankItem, MuseRankOptions, MuseRankView } from '@deepseek-ai/dsh-muse-account/types'
import type { Text } from './resources.ts'
import css from './DrawerData.module.css'

type Key = Parameters<Text>[0]

/** Each platform's name, in the tab's own words. */
export const PLATFORM_NAMES: Record<MuseDataPlatform, Key> = {
  hongguo: 'platformHongguo', douyin: 'platformDouyin', lvpaopao: 'platformLvpaopao', fanqie: 'platformFanqie', qimao: 'platformQimao',
}
/** Column names by the rank view's column keys. */
const COLUMN_NAMES: Record<string, Key> = {
  heat: 'metricHeat', collection: 'metricCollection', likes: 'metricLikes', comments: 'metricComments', currentReaders: 'metricReaders', words: 'metricWords',
  gain: 'metricGain', views: 'metricPlays',
}

function shortDay(day: string, today: string): string {
  return day.slice(0, 4) === today.slice(0, 4) ? day.slice(5) : day
}

/**
 * The dates a filter reads, as its date button shows them.
 * @param filter - The filter's dates.
 * @param collected - Whether the list is a whole collection, whose default dates are every collection date.
 * @param today - Today's Beijing date.
 * @param t - Copy.
 * @returns One day, a range, or the list's default dates in words.
 */
export function dateLabel(filter: Pick<MuseRankFilter, 'from' | 'to'>, collected: boolean, today: string, t: Text): string {
  if (filter.from === null || filter.to === null) return t(collected ? 'dateAll' : 'dateLatest')
  return filter.from === filter.to ? shortDay(filter.from, today) : t('dateRange', { from: shortDay(filter.from, today), to: shortDay(filter.to, today) })
}

function short(value: number | null, t: Text): string {
  if (value === null) return '—'
  return new Intl.NumberFormat(t('numberLocale'), { notation: 'compact', maximumFractionDigits: 1 }).format(value)
}

function columnName(column: MuseRankView['columns'][number], t: Text): string {
  const key = COLUMN_NAMES[column.key]
  return key === undefined ? column.label : t(key)
}

/**
 * The line under a rank list's filters: the days the station read and the works in all.
 * @param view - The rank read.
 * @param t - Copy.
 * @returns The line.
 */
export function rankSummary(view: MuseRankView, t: Text): string {
  return (view.kind === 'board' || view.kind === 'douyin-gain') && view.days !== null && view.covered !== null
    ? t('rankCovered', { covered: String(view.covered), days: String(view.days), total: String(view.total) })
    : t('rankTotal', { total: String(view.total) })
}

/** The small line under a work: its category, days listed and mean rank over a range, or rank change on one day, else its tags. */
function rankItemLine(item: MuseRankItem, view: MuseRankView, categories: MuseRankOptions['categories'], t: Text): string {
  const parts = [
    item.category === null ? '' : categories.find(entry => entry.id === item.category)?.label ?? '',
    item.daysOnBoard === null || view.days === null ? '' : t('rankDays', { days: String(item.daysOnBoard), total: String(view.days) }),
    item.averageRank === null ? '' : t('rankAverage', { rank: item.averageRank.toFixed(1) }),
    item.change === null || item.change === 0 ? '' : item.change > 0 ? `↑${item.change}` : `↓${-item.change}`,
  ].filter(Boolean)
  return (parts.length > 0 ? parts : item.tags.slice(0, 2)).join(' · ')
}

/** The reference 引用 puts above the message box for one work of a rank read. */
function rankReference(item: MuseRankItem, view: MuseRankView, platformName: string, t: Text): string {
  if (item.position === null) return t('collectedReference', { platform: platformName, title: item.title, id: item.id })
  return t('rankReference', { platform: platformName, list: view.labels.list, rank: String(item.position), title: item.title, id: item.id })
}

/** What the rows of one rank read need. */
export interface RankRowsProps {
  t: Text
  view: MuseRankView
  /** The platform as shown, for 引用. */
  platformName: string
  categories: MuseRankOptions['categories']
  /**
   * Quote one work.
   * @param text - The reference the sent message carries.
   * @param item - The work.
   */
  quote: (text: string, item: MuseRankItem) => void
}

/**
 * The works of a rank read as rows: rank, title with its small line, one value per column and 引用.
 * @param props - The read, copy and 引用.
 * @returns The table.
 */
export function RankRows({ view, platformName, categories, t, quote }: RankRowsProps) {
  const numbered = view.kind === 'board' || view.kind === 'douyin-gain'
  const row = numbered ? css.row : `${css.row} ${css.collectedRow}`
  return <div className={css.table} role="table" aria-label={view.labels.list}>
    <div className={`${row} ${css.head}`} role="row">
      {numbered && <span role="columnheader" />}<span role="columnheader" />
      {view.columns.map(column => <span key={column.key} role="columnheader" className={css.num}>{columnName(column, t)}</span>)}
      <span role="columnheader" />
    </div>
    {view.items.map((item) => {
      const line = rankItemLine(item, view, categories, t)
      return <div key={item.id} className={row} role="row">
        {numbered && <span role="cell" className={css.rank}>{item.position}</span>}
        <span role="cell" className={css.text}><strong>{item.title}</strong>{line !== '' && <small>{line}</small>}</span>
        {item.values.map((value, at) => <span key={at} role="cell" className={css.num}>
          {view.columns[at]?.key === 'words' && value !== null ? t('wordsValue', { value: short(value, t) }) : short(value, t)}</span>)}
        <span role="cell" className={css.acts}>
          <QuoteButton t={t} title={item.title} onQuote={() => { quote(rankReference(item, view, platformName, t), item) }} />
        </span>
      </div>
    })}
  </div>
}

/**
 * The 引用 button of one work.
 * @param props - Copy, the work's title and what 引用 does.
 * @returns The button.
 */
export function QuoteButton({ t, title, onQuote }: { t: Text; title: string; onQuote: () => void }) {
  return <button type="button" className={css.quote} aria-label={t('quoteWork', { title })} title={t('quoteWork', { title })} onClick={onQuote}>
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 15a2 2 0 0 1-2 2H8l-4 4V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2z" /><path d="M9 10h6" />
    </svg>
  </button>
}

/**
 * A failed station read with a button that reads again.
 * @param props - Copy and the read to repeat.
 * @returns The alert.
 */
export function DataFailure({ t, retry }: { t: Text; retry: () => void }) {
  return <div className={css.failure} role="alert">{t('dataFailed')} <Button variant="ghost" size="sm" onClick={retry}>{t('refresh')}</Button></div>
}
