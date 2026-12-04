/**
 * The rank card (数据榜) a `data_station_rank` result draws in the conversation: the list Muse read, filters that read the station
 * again as the signed-in member, 引用 per work, a request for Muse and a link to the web console's 数据榜 page at the same filter.
 */
import { useState } from 'react'
import { Button, type QuoteSummary } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MuseRankCard, MuseRankCategory, MuseRankFilter, MuseRankItem, MuseRankOptions, MuseRankView } from '@deepseek-ai/dsh-muse-account/types'
import { Chevron, DatePanel } from './DatePanel.tsx'
import { DataFailure, PLATFORM_NAMES, RankRows, dateLabel, rankSummary } from './RankRows.tsx'
import { beijingToday, platformOf, shownLists, withCategory, withPlatform, type RankPlatform } from './rank-model.ts'
import { address, rankAddress, type Read, type Text } from './resources.ts'
import drawer from './DrawerData.module.css'
import css from './RankCard.module.css'

/** Works the card shows at first and adds per 再看 10 部. */
const CARD_STEP = 10
/** Most works the card shows. */
const CARD_MAX = 50
/** An address no resource serves: the read stays idle. */
const IDLE = 'muse-data://inactive'

/** The message box of the card's conversation. */
export interface RankCompose {
  /**
   * Quote one work.
   * @param text - The reference the sent message carries.
   * @param summary - What the message box shows for it.
   */
  quote(text: string, summary: QuoteSummary): void
  /**
   * Put a request for Muse into the message box: the whole draft when the draft is empty, else a quote after it.
   * @param text - The request.
   * @param summary - What the message box shows for it as a quote.
   */
  ask(text: string, summary: QuoteSummary): void
}

/** What a rank card needs: the card data of the result, the member's station reads and the conversation's message box. */
export interface RankCardProps {
  t: Text
  useResource: Read
  useAccountEpoch: <T>(select: (value: number) => T) => T
  /** The card data the tool result carries. */
  card: MuseRankCard
  compose: RankCompose
}

type Menu = 'category' | 'platform' | 'list' | 'dates'
type Key = Parameters<Text>[0]

/**
 * The card data of a tool result.
 * @param meta - The result's presentation metadata, read from the session log.
 * @returns The card, or undefined when the metadata is not a rank card.
 */
export function rankCardOf(meta: unknown): MuseRankCard | undefined {
  if (typeof meta !== 'object' || meta === null || !('kind' in meta) || meta.kind !== 'muse_rank_card' || !('view' in meta)) return undefined
  const { view } = meta
  if (typeof view !== 'object' || view === null || !('items' in view) || !Array.isArray(view.items)) return undefined
  if (!('filter' in view) || typeof view.filter !== 'object' || !('labels' in view) || typeof view.labels !== 'object') return undefined
  if (!('command' in view) || typeof view.command !== 'string') return undefined
  if (!('consolePage' in meta) || typeof meta.consolePage !== 'string') return undefined
  // The tool wrote this MuseRankView into its own result metadata.
  return { kind: 'muse_rank_card', view: view as MuseRankView, consolePage: meta.consolePage }
}

/**
 * The web console's 数据榜 page at a filter, with the parameters the page reads: `platform`, `category`, `list`, `from`, `to`
 * and `q`; a parameter the filter leaves open is left out.
 * @param page - The page the result names, without a query.
 * @param filter - The filter the card shows.
 * @returns The address, or undefined unless the page is https (http only on loopback) and names no user.
 */
export function consoleLink(page: string, filter: MuseRankFilter): string | undefined {
  const url = URL.canParse(page) ? new URL(page) : undefined
  if (url === undefined || url.username !== '' || url.password !== '') return undefined
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return undefined
  const params = { platform: filter.platform, category: filter.category, list: filter.list, from: filter.from, to: filter.to, q: filter.q === '' ? null : filter.q }
  for (const [name, value] of Object.entries(params)) if (value !== null) url.searchParams.set(name, value)
  return url.href
}

/**
 * One rank card. Its filters read the station again as the signed-in member and change only what the card shows; Muse sees a
 * change only through 引用 or 让 Muse 看这份, which go through the message box into the conversation.
 * @param props - The card data, station reads and message box.
 * @returns The card.
 */
export function RankCard({ t, useResource, useAccountEpoch, card, compose }: RankCardProps) {
  const epoch = useAccountEpoch(n => n)
  const sent = card.view
  const start: MuseRankFilter = { ...sent.filter, page: 1, limit: CARD_STEP }
  const [filter, setFilter] = useState(start)
  const [shown, setShown] = useState(CARD_STEP)
  const [menu, setMenu] = useState<Menu | null>(null)
  const [revision, refresh] = useState(0)
  const edited = filter.platform !== start.platform || filter.list !== start.list || filter.category !== start.category
    || filter.from !== start.from || filter.to !== start.to
  // A later page Muse read stays whole until the filters change; from the first page the card grows by 再看 10 部 and reads again
  // once it shows more works than the result holds.
  const paged = sent.filter.page !== 1
  const own = edited || (!paged && shown > sent.items.length && sent.total > sent.items.length)
  const whole = paged && !own
  const found = useResource<'muse-data-rank'>(own ? rankAddress(epoch, revision, { ...filter, limit: shown }) : IDLE)
  const options = useResource<'muse-data-rank-options'>(address('muse-data-rank-options', epoch, 0)).value
  const view = own ? found.value : sent
  const today = beijingToday(Date.now())
  const platform = options === undefined ? undefined : platformOf(options, filter)
  const list = platform?.lists.find(entry => entry.id === filter.list)
  const kind = list?.kind ?? (view ?? sent).kind
  const platformName = t(PLATFORM_NAMES[filter.platform])
  const categoryName = filter.category === null ? t('categoryAll') : options?.categories.find(entry => entry.id === filter.category)?.label ?? filter.category
  const go = (next: MuseRankFilter) => {
    setMenu(null)
    setShown(CARD_STEP)
    setFilter({ ...next, page: 1, limit: CARD_STEP })
  }
  const chip = (value: Menu, label: string, name: Key) => <button type="button" className={drawer.chip} aria-expanded={menu === value}
    aria-label={`${t(name)}: ${label}`} onClick={() => { setMenu(open => (open === value ? null : value)) }}>{label}<Chevron turn={90} /></button>
  const more = view !== undefined && !whole && shown < Math.min(CARD_MAX, view.total)
  const link = consoleLink(card.consolePage, filter)
  return <section className={css.card} aria-label={t('rankCardTitle')}>
    <header className={css.head}>
      <div className={css.title}>
        <strong>{t('rankCardTitle')}</strong>
        {edited && <>
          <span className={css.edited}>{t('cardEdited')}</span>
          <Button variant="ghost" size="sm" onClick={() => { go(start) }}>{t('cardRestore')}</Button>
        </>}
      </div>
      {view !== undefined && <p className={drawer.quiet}>{rankSummary(view, t)}</p>}
      <div className={css.filters}>
        {chip('category', categoryName, 'rankCategory')}
        {chip('platform', platformName, 'rankPlatform')}
        {chip('list', list?.label ?? filter.list, 'rankList')}
        {chip('dates', dateLabel(filter, kind === 'collected' || kind === 'douyin-collected', today, t), 'datePanel')}
      </div>
    </header>
    {menu !== null && (platform === undefined || options === undefined
      ? <p className={drawer.quiet}>{t('loading')}</p>
      : <CardMenu t={t} menu={menu} options={options} platform={platform} filter={filter} today={today} kind={kind} go={go} />)}
    {own && found.status === 'failed' ? <DataFailure t={t} retry={() => { refresh(n => n + 1) }} />
      : view === undefined ? <p className={drawer.quiet}>{t('loading')}</p>
        : view.items.length === 0 ? <p className={drawer.quiet}>{t('nothingHere')}</p>
          : <RankRows view={whole ? view : { ...view, items: view.items.slice(0, shown) }} platformName={platformName}
            categories={options?.categories ?? []} t={t}
            quote={(text, item) => { compose.quote(text, quoteSummary(item, view, platformName, t)) }} />}
    <footer className={css.foot}>
      {more && <Button variant="outline" size="sm" onClick={() => { setShown(n => n + CARD_STEP) }}>{t('cardMore')}</Button>}
      <span className={css.space} />
      {link !== undefined && <a className={css.open} href={link} target="_blank" rel="noopener noreferrer">{t('cardOpen')}</a>}
      {view !== undefined && <Button size="sm" onClick={() => {
        compose.ask(view.command, { label: t('rankCardTitle'), title: `${platformName} · ${view.labels.list}`, body: view.command })
      }}>{t('cardAsk')}</Button>}
    </footer>
  </section>
}

function quoteSummary(item: MuseRankItem, view: MuseRankView, platformName: string, t: Text): QuoteSummary {
  const detail = item.position === null ? {} : { detail: `#${item.position}` }
  return { label: t('rankCardTitle'), title: `${platformName} · ${view.labels.list}`, ...detail, body: item.title }
}

function CardMenu({ t, menu, options, platform, filter, today, kind, go }: {
  t: Text
  menu: Menu
  options: MuseRankOptions
  platform: RankPlatform
  filter: MuseRankFilter
  today: string
  kind: MuseRankView['kind']
  go: (next: MuseRankFilter) => void
}) {
  if (menu === 'dates') {
    return <DatePanel t={t} from={filter.from} to={filter.to} today={today} maxDays={options.maxRangeDays}
      collected={kind === 'collected' || kind === 'douyin-collected'}
      choose={(dates) => { go({ ...filter, from: dates?.from ?? null, to: dates?.to ?? null }) }} />
  }
  const name: Key = menu === 'category' ? 'rankCategory' : menu === 'platform' ? 'rankPlatform' : 'rankList'
  return <div className={`${drawer.chips} ${css.menu}`} role="group" aria-label={t(name)}>
    {menu === 'category' ? <CategoryChoices t={t} options={options} platform={platform} filter={filter} go={go} />
      : menu === 'platform' ? options.platforms.map(entry => <button key={entry.id} type="button" className={drawer.chip}
        aria-pressed={entry.id === filter.platform} onClick={() => { go(withPlatform(filter, entry)) }}>
        {t(PLATFORM_NAMES[entry.id])}
      </button>)
        : shownLists(platform, filter.category).map(entry => <button key={entry.id} type="button" className={drawer.chip}
          aria-pressed={entry.id === filter.list} onClick={() => { go({ ...filter, list: entry.id }) }}>{entry.label}</button>)}
  </div>
}

function CategoryChoices({ t, options, platform, filter, go }: {
  t: Text
  options: MuseRankOptions
  platform: RankPlatform
  filter: MuseRankFilter
  go: (next: MuseRankFilter) => void
}) {
  const pick = (category: MuseRankCategory | null) => () => { go(withCategory(filter, platform, category)) }
  const none = !platform.categories
  return <>
    <button type="button" className={drawer.chip} aria-pressed={filter.category === null} disabled={none} onClick={pick(null)}>{t('categoryAll')}</button>
    {options.categories.map(entry => <button key={entry.id} type="button" className={drawer.chip} aria-pressed={filter.category === entry.id}
      disabled={none} title={entry.hint ?? undefined} onClick={pick(entry.id)}>{entry.label}</button>)}
  </>
}
