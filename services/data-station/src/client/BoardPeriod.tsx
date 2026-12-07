import { useEffect, useMemo, useReducer, useState, type ReactNode } from 'react';
import { ArrowDownToLine, ChevronLeft, ChevronRight, GitCompareArrows, RefreshCw, Search } from 'lucide-react';
import { PLATFORM_GLYPHS, PLATFORM_LABELS, type BoardDayList, type BoardPeriodItem, type BoardPeriodView, type Platform } from '../shared/types';
import type { RankCategory } from '../shared/rank';
import { buildTopicFacets } from '../shared/topic-facets';
import { request } from './api';
import type { CatalogDisplayCache } from './catalog-display-cache';
import { dateText, Empty, Loading, RankChange, WorkLink } from './components';
import { ScriptDownload } from './ScriptDownload';
import { OriginalDownload } from './OriginalDownload';
import { platformMetricColumns } from './platform-metrics';
import { TopicFilters } from './TopicFilters';
import { BoardComparisonView } from './BoardHistory';
import { applicationUrl } from './url';
import { boardDaysQuery, periodQuery } from './board-queries';
import type { DateRange } from './rank-dates';

type Notify = (text: string, error?: boolean) => void;
const PAGE_SIZE = 20;
/** Boards read in the background after the shown one renders. */
const PREFETCH_LIMIT = 12;
const timeFormat = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false });

/**
 * Reads a board view once per data version and holds it in the display cache.
 * A latest-day read is also held under its resolved date, so choosing that date needs no request.
 */
function loadPeriod(cache: CatalogDisplayCache, query: string, version: number): Promise<BoardPeriodView> {
  return cache.once(`period:${version}:${query}`, () => request<BoardPeriodView>(`/api/boards/period?${query}`).then(value => {
    cache.savePeriod(query, value, version);
    if (!new URLSearchParams(query).has('from') && value.period === 'day') cache.savePeriod(periodQuery(value.platform, value.board, { from: value.date, to: value.date }, value.category), value, version);
    return value;
  }));
}

function loadDays(cache: CatalogDisplayCache, query: string, version: number): Promise<BoardDayList> {
  return cache.once(`days:${version}:${query}`, () => request<BoardDayList>(`/api/boards/days?${query}`).then(value => {
    cache.saveBoardDays(query, value, version);
    return value;
  }));
}

function monthDay(date: string): string {
  return `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;
}

function averageText(value: number | null): string {
  return value === null ? '名次未知' : value.toFixed(1);
}

function rankText(value: number | null): string {
  return value === null ? '—' : String(value).padStart(2, '0');
}

/**
 * One live board for its latest day, a chosen day or a date range, optionally kept to one 大类.
 * A day shows official ranks and changes; a range is combined by the station from each day's board.
 * The whole view arrives in one request; search, topic filters, sorting and pages run in the browser.
 * Views are held per query for this tab, and the platform's other listed boards for the same dates load in the background.
 */
export function BoardPeriodPanel({ platform, board, label, category, categoryLabel, ownCategory, range, boards, bar, onDay, version, cache, openDetail, notify, onChanged }: {
  platform: Platform; board: string; label: string; category: RankCategory | null; categoryLabel: string | null;
  /** The one 大类 this board holds, when it is a format hot board. */
  ownCategory: RankCategory | null;
  range: DateRange | null; boards: string[];
  /** Draws the filter bar for the range on screen. */
  bar: (shown: DateRange | null, note?: ReactNode) => ReactNode;
  onDay: (date: string) => void;
  version: number; cache: CatalogDisplayCache; openDetail: (id: string, board?: string) => void; notify: Notify; onChanged: () => void;
}) {
  const [, rerender] = useReducer((value: number) => value + 1, 0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [search, setSearch] = useState('');
  const [tag, setTag] = useState('');
  const [sort, setSort] = useState<'rank' | 'rising'>('rank');
  const [page, setPage] = useState(1);
  const [comparing, setComparing] = useState(false);
  const query = periodQuery(platform, board, range, category);
  const snapshot = cache.period(query);
  const view = snapshot?.value ?? null;
  const ready = Boolean(view && snapshot?.version === version);
  useEffect(() => { setPage(1); setComparing(false); }, [query]);
  useEffect(() => { setPage(1); setTag(''); }, [category]);
  useEffect(() => {
    if (cache.period(query)?.version === version) { setLoading(false); setError(''); return; }
    let cancelled = false;
    setLoading(true); setError('');
    loadPeriod(cache, query, version).then(() => { if (!cancelled) rerender(); })
      .catch((reason: Error) => { if (!cancelled) setError(reason.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [cache, query, version, retry]);
  const dayListQuery = boardDaysQuery(platform, board);
  const dayList = cache.boardDays(dayListQuery);
  const [daysError, setDaysError] = useState('');
  useEffect(() => {
    if (cache.boardDays(dayListQuery)?.version === version) return;
    let cancelled = false;
    setDaysError('');
    loadDays(cache, dayListQuery, version).then(() => { if (!cancelled) rerender(); })
      .catch((reason: Error) => { if (!cancelled) setDaysError(reason.message); });
    return () => { cancelled = true; };
  }, [cache, dayListQuery, version, retry]);
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    const others = boards.filter(value => value !== board).slice(0, PREFETCH_LIMIT);
    const timer = setTimeout(async () => {
      for (const other of others) {
        if (cancelled) return;
        const otherQuery = periodQuery(platform, other, range, category);
        try {
          if (cache.period(otherQuery)?.version !== version) await loadPeriod(cache, otherQuery, version);
          if (cache.boardDays(boardDaysQuery(platform, other))?.version !== version) await loadDays(cache, boardDaysQuery(platform, other), version);
        } catch (_error) { /* A failed background read leaves that board to load, and report, when it is chosen. */ }
      }
    }, 150);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [cache, ready, platform, board, boards, range?.from, range?.to, category, version]);

  const items = view?.items ?? [];
  const needle = search.trim().toLocaleLowerCase();
  const searched = useMemo(() => needle ? items.filter(item => [item.work.title ?? '', item.work.author ?? '', item.work.sourceId].join(' ').toLocaleLowerCase().includes(needle)) : items, [items, needle]);
  const facets = useMemo(() => buildTopicFacets(searched.map(item => item.work)), [searched]);
  const filtered = tag ? searched.filter(item => tag === 'unclassified' ? !item.work.topics?.length : item.work.topics?.some(topic => topic.id === tag)) : searched;
  const daily = view ? view.period === 'day' : !range || range.from === range.to;
  const rows: BoardPeriodItem[] = daily && sort === 'rising'
    ? [...filtered].sort((a, b) => (b.work.rankChange ?? -Infinity) - (a.work.rankChange ?? -Infinity) || (a.position ?? Infinity) - (b.position ?? Infinity))
    : filtered;
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const shownPage = Math.min(page, pageCount);
  const pageRows = rows.slice((shownPage - 1) * PAGE_SIZE, shownPage * PAGE_SIZE);

  const collected = dayList?.value.days ?? [];
  const anchor = range?.to ?? view?.date ?? '';
  const shown: DateRange | null = range ?? (view ? { from: view.date, to: view.date } : null);
  const distance = (day: { date: string }) => anchor ? Math.abs(Date.parse(day.date) - Date.parse(anchor)) : 0;
  const nearest = [...collected].sort((a, b) => distance(a) - distance(b) || a.date.localeCompare(b.date))[0];
  const today = view?.days.at(-1);
  const restored = snapshot?.version === -1;
  const metricColumns = platformMetricColumns[platform];
  const latestDay = collected[0]?.date;
  const exportQuery = new URLSearchParams({ origin: 'live', platform, board });
  if (today && latestDay && today.date !== latestDay) exportQuery.set('at', today.observedAt);
  if (category && platform === 'hongguo') exportQuery.set('category', category);
  const uncollectedDay = daily && Boolean(view && !view.days.length);
  const note = <>{uncollectedDay && <span className="uncollected-note">当天未采集</span>}{daysError && <span className="uncollected-note">采集日期暂时无法读取</span>}</>;

  const subtitle = !view ? (error ? '' : '正在读取榜单…')
    : daily ? (today ? `北京时间 ${view.date} 最后一次采集（${timeFormat.format(new Date(today.observedAt))}）· ${view.previous ? `排名变化对比前一天（${view.previous.date}）最后一次采集` : '前一天未采集，不计算排名变化'}` : `${view.date} 当天未采集`)
      : `${view.start} 至 ${view.end} · 覆盖 ${view.days.length}/${view.daysInPeriod} 天`;
  const categoryNote = category && categoryLabel && ownCategory !== category
    ? daily ? `只显示${categoryLabel}，名次沿用${label}全部大类的官方名次` : `只显示${categoryLabel}，按每天的榜合算后重新排名` : '';
  return <div className="board-period" data-testid="board-period">
    {bar(shown, note)}
    <div className="board-hero" data-testid="board-hero">
      <div className="board-hero-heading">
        <span className={`collector-logo logo-${platform}`} aria-hidden="true">{PLATFORM_GLYPHS[platform]}</span>
        <div><h3>{PLATFORM_LABELS[platform]} · {label}{categoryLabel && <span className="period-badge">{categoryLabel}</span>}{!daily && <span className="computed-badge">本站按每天的榜合算，非平台官方</span>}</h3><p data-testid="board-subtitle">{subtitle}</p>{categoryNote && <p className="format-note" data-testid="format-note">{categoryNote}</p>}</div>
      </div>
      <div className="board-hero-controls">
        <form className="board-search" role="search" onSubmit={event => { event.preventDefault(); setPage(1); }}>
          <Search size={15} aria-hidden="true" /><input type="search" aria-label="搜索本榜单" placeholder={`搜索本榜单${platform === 'hongguo' ? '剧名' : '书名'} / 作者`} value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} />
          <button className="button button-primary" type="submit">搜索</button>
        </form>
      </div>
    </div>
    {comparing && view?.previous && today ? <BoardComparisonView platform={platform} board={board} from={view.previous.observedAt} to={today.observedAt} version={version} onClose={() => setComparing(false)} openDetail={openDetail} /> : <>
      {view && view.days.length > 0 && <TopicFilters groups={facets.groups} selected={tag} onSelect={id => { setTag(id); setPage(1); }} />}
      <div className="catalog-toolbar"><span className="muted small">当前筛选 {view ? rows.length : '—'} 部作品{!daily && view && ` · ${view.start} 至 ${view.end}`}</span><div className="toolbar-right">
        {daily && view?.previous && today && <button className="button button-outline" onClick={() => setComparing(true)}><GitCompareArrows size={13} />对比前一天</button>}
        {daily && <><span className="muted small">排序</span><select aria-label="作品排序" value={sort} onChange={event => { setSort(event.target.value as 'rank' | 'rising'); setPage(1); }}><option value="rank">官方名次</option><option value="rising">排名上升</option></select></>}
        {daily && today && <a className="button button-outline export-button" href={applicationUrl(`/api/export?${exportQuery}`)} download><ArrowDownToLine size={15} />导出清单</a>}
      </div></div>
      {view && <div className="catalog-freshness" data-testid="catalog-freshness" aria-live="polite"><span>{error ? `更新暂未完成，已保留上次结果：${error}` : loading ? '正在后台核对本站结果，当前内容可继续查看' : '已读取本站最新结果'}{restored && snapshot && ` · 页面保存于 ${dateText(new Date(snapshot.savedAt).toISOString(), true)}`}</span><button className="button button-outline" onClick={onChanged} aria-label="刷新榜单数据"><RefreshCw size={13} />刷新数据</button></div>}
      {error && !view ? <Empty title="暂时无法加载榜单" description={error} action={<button className="button button-soft" onClick={() => setRetry(value => value + 1)}>重新加载</button>} />
        : !view ? <Loading />
          : !view.days.length ? <Empty title={daily ? '当天未采集' : '这段时间未采集'} description="本站不补造未采集日期的数据，可选择其他日期。" action={nearest && nearest.date !== anchor ? <button className="button button-soft" onClick={() => onDay(nearest.date)}>查看最近采集日（{nearest.date}）</button> : undefined} />
            : !rows.length ? <Empty title="没有找到匹配的作品" description="试试其他关键词、题材或大类，或切换榜单与日期。" />
              : <div className="table-scroll" aria-busy={loading}><table className="work-table"><thead><tr>
                <th className="rank-cell">{daily ? '官方名次' : '本站排名'}</th><th>作品</th>
                {!daily && <><th className="rank-cell">上榜天数</th><th className="rank-cell">平均名次</th><th className="rank-cell">最高名次</th></>}
                {metricColumns.map(column => <th className="metric-cell" key={column.key}>{column.label}</th>)}
                {daily && <th className="change-cell">排名变化</th>}
                <th className="script-cell">剧本</th>{(platform === 'fanqie' || platform === 'qimao') && <th className="script-cell">原小说</th>}
              </tr></thead><tbody>{pageRows.map(item => <tr key={item.work.id} data-testid="work-row">
                <td className={`rank-cell rank-${item.position && item.position < 4 ? item.position : 'other'}`}>{rankText(item.position)}</td>
                <td><WorkLink work={item.work} onOpen={() => openDetail(item.work.id, board)} /></td>
                {!daily && <><td className="rank-cell">{item.daysOnBoard}</td><td className="rank-cell">{averageText(item.averageRank)}</td><td className="rank-cell">{item.bestRank === null ? '名次未知' : item.bestRank}</td></>}
                {metricColumns.map(column => <td className="metric-cell" key={column.key}><strong>{column.read(item.work)}</strong>{!daily && <small>{monthDay(item.lastDate)}数据</small>}</td>)}
                {daily && <td className="change-cell"><RankChange change={item.work.rankChange} /></td>}
                <td className="script-cell"><ScriptDownload script={item.work.script} pending={restored} notify={notify} onChanged={onChanged} /></td>
                {(platform === 'fanqie' || platform === 'qimao') && <td className="script-cell"><OriginalDownload work={item.work} pending={restored} notify={notify} /></td>}
              </tr>)}</tbody></table></div>}
      <div className="table-footer"><span><span className="tiny-dot" />{daily ? '来自平台公开榜单 · 当天最后一次采集' : '本站按每天的榜合算，非平台官方 · 指标取作品在这段时间最后上榜日的数据'}</span><div className="pagination"><span>{rows.length} 部作品</span><button className="icon-button" aria-label="上一页" disabled={shownPage <= 1} onClick={() => setPage(shownPage - 1)}><ChevronLeft size={15} /></button><span className="page-number">{shownPage}</span><button className="icon-button" aria-label="下一页" disabled={shownPage >= pageCount} onClick={() => setPage(shownPage + 1)}><ChevronRight size={15} /></button></div></div>
    </>}
  </div>;
}
