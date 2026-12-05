/** 抖音全部收录 and 抖音日增榜 of the 数据榜, read from topic readings and member searches the station already makes. */
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, RefreshCw, TrendingUp } from 'lucide-react';
import type { DouyinCollectionPage, DouyinDrama, DouyinDramaDay, DouyinGainBoard, RankCategory } from '../shared/rank';
import { PLATFORM_GLYPHS } from '../shared/types';
import { request } from './api';
import { compact, dateText, Empty, Loading, RankChange, WorkLink } from './components';
import type { DateRange } from './rank-dates';

const PAGE_SIZE = 20;
type CategoryLabels = Partial<Record<RankCategory, string>>;
type CollectionSort = 'heat' | 'recent' | 'gain';
const SOURCE_LABELS: Record<DouyinDrama['sources'][number], string> = { topic: '话题读数', search: '成员搜索' };

/** Reads one JSON document per key and data version; a changed key drops the previous result. */
function useRead<T>(path: string | null, version: number): { value: T | null; error: string; loading: boolean; retry: () => void } {
  const [state, setState] = useState<{ path: string; value: T } | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    setLoading(true); setError('');
    request<T>(path).then(value => { if (!cancelled) setState({ path, value }); })
      .catch((reason: Error) => { if (!cancelled) setError(reason.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [path, version, attempt]);
  return { value: state && state.path === path ? state.value : null, error, loading, retry: () => setAttempt(value => value + 1) };
}

function gainText(value: number | null): string {
  if (value === null) return '—';
  return `${value > 0 ? '+' : ''}${compact(value)}`;
}

/**
 * Which day a row's play count was read, such as 「读数 12-01 · 早 4 天」; topics are read by turns, so a row can be older
 * than the newest reading.
 */
function readingText(day: string, latest: string | null): string {
  const behind = latest ? Math.round((Date.parse(`${latest}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86_400_000) : 0;
  return `读数 ${day.slice(5)}${behind > 0 ? ` · 早 ${behind} 天` : ''}`;
}

function DramaTitle({ drama, openDetail }: { drama: DouyinDrama; openDetail: (id: string) => void }) {
  if (drama.work) return <WorkLink work={drama.work} onOpen={openDetail} />;
  const mix = drama.mixes[0];
  return <span className="work-copy douyin-series"><strong>{drama.title}</strong><span>抖音合集{mix?.author ? ` · ${mix.author}` : ''}{mix?.episodes ? ` · ${mix.episodes}集` : ''}</span><span className="muted small">还没对上红果剧</span></span>;
}

function DramaDays({ id, version }: { id: string; version: number }) {
  const { value, error } = useRead<{ id: string; days: DouyinDramaDay[] }>(`/api/douyin-collection/${encodeURIComponent(id)}/days?days=30`, version);
  if (error) return <p className="facet-error" role="alert">每天的记录暂时读不到：{error}</p>;
  if (!value) return <Loading label="正在读取每天的记录…" />;
  if (!value.days.length) return <p className="muted small">近 30 天没有记录。</p>;
  return <table className="douyin-days" data-testid="douyin-days"><thead><tr><th>日期</th><th className="metric-cell">话题播放</th><th className="metric-cell">日增</th><th className="metric-cell">搜索帖子</th><th className="metric-cell">帖子点赞</th><th className="metric-cell">集数</th></tr></thead>
    <tbody>{[...value.days].reverse().map(day => <tr key={day.day}><td>{day.day}</td><td className="metric-cell">{compact(day.views)}</td><td className="metric-cell">{gainText(day.gain)}</td><td className="metric-cell">{day.posts ?? '—'}</td><td className="metric-cell">{compact(day.likes)}</td><td className="metric-cell">{day.episodes ?? '—'}</td></tr>)}</tbody></table>;
}

/**
 * 抖音全部收录: every drama a topic reading or a member search has seen, with its first-collected date.
 * Dates filter by first-collected day; a search covers every date.
 */
export function DouyinCollectionPanel({ category, categories, range, q, bar, version, openDetail, onChanged }: {
  category: RankCategory | null; categories: CategoryLabels; range: DateRange | null; q: string;
  bar: (shown: DateRange | null) => ReactNode; version: number; openDetail: (id: string) => void; onChanged: () => void;
}) {
  const [sort, setSort] = useState<CollectionSort>('heat');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const query = new URLSearchParams({ sort, page: String(page), limit: String(PAGE_SIZE) });
  if (category) query.set('category', category);
  if (q.trim()) query.set('q', q.trim());
  else if (range) { query.set('from', range.from); query.set('to', range.to); }
  const filters = `${category}|${q.trim()}|${range?.from}|${range?.to}|${sort}`;
  useEffect(() => { setPage(1); setOpen(null); }, [filters]);
  const { value, error, loading, retry } = useRead<DouyinCollectionPage>(`/api/douyin-collection?${query}`, version);
  return <div className="board-period" data-testid="douyin-collection">
    {bar(range)}
    <div className="board-hero"><div className="board-hero-heading"><span className="collector-logo logo-douyin" aria-hidden="true">{PLATFORM_GLYPHS.douyin}</span><div>
      <h3>抖音 · 全部收录{category && categories[category] && <span className="period-badge">{categories[category]}</span>}</h3>
      <p>话题读数和成员搜索看到过的剧，都记在这里；每天的播放量单独记一行，不覆盖。话题每天轮着读，「读数」是这行播放量读到的那天，早于最新读数的会写「早几天」。{q.trim() ? '正在搜索全部日期。' : range ? '按收录日期（第一次看到）筛选。' : ''}</p>
    </div></div></div>
    <div className="catalog-toolbar"><span className="muted small">当前筛选 {value?.total ?? '—'} 部</span><div className="toolbar-right"><span className="muted small">排序</span>
      <select aria-label="作品排序" value={sort} onChange={event => setSort(event.target.value as CollectionSort)}><option value="heat">热度</option><option value="gain">最新日增</option><option value="recent">最近收录</option></select>
      <button className="button button-outline" onClick={onChanged} aria-label="刷新榜单数据"><RefreshCw size={13} />刷新数据</button></div></div>
    {error && !value ? <Empty title="暂时无法加载抖音全部收录" description={error} action={<button className="button button-soft" onClick={retry}>重新加载</button>} />
      : !value ? <Loading />
        : !value.items.length ? <Empty title={q.trim() ? '没有找到匹配的剧' : '这个筛选下还没有收录'} description="抖音这里只收话题读数和成员搜索看到的剧，不另开采集。" />
          : <div className="table-scroll" aria-busy={loading}><table className="work-table"><thead><tr><th>剧名</th><th>大类 / 来源</th><th className="metric-cell">话题播放</th><th className="metric-cell">最新日增</th><th className="metric-cell">搜索看到</th><th className="change-cell">收录日期</th><th className="script-cell">每天</th></tr></thead>
            <tbody>{value.items.map(drama => <Fragment key={drama.id}><tr data-testid="work-row">
              <td><DramaTitle drama={drama} openDetail={openDetail} /></td>
              <td>{drama.category ? categories[drama.category] ?? drama.category : <span className="muted">未分大类</span>}<div className="work-observed">{drama.sources.map(source => SOURCE_LABELS[source]).join(' · ')}</div></td>
              <td className="metric-cell"><strong>{compact(drama.topic?.views)}</strong>{drama.topic && <small>{drama.topic.name ? `#${drama.topic.name} · ` : ''}{readingText(drama.topic.day, value.latestReadingDay)}</small>}</td>
              <td className="metric-cell"><strong>{gainText(drama.topic?.gain ?? null)}</strong>{drama.topic?.rising && <small className="rising-badge"><TrendingUp size={12} />连涨</small>}</td>
              <td className="metric-cell"><strong>{drama.search ? `${drama.search.posts} 帖` : '—'}</strong>{drama.search && <small>{drama.search.likes === null ? '' : `${compact(drama.search.likes)} 赞 · `}{drama.search.day}</small>}</td>
              <td className="change-cell">{dateText(drama.firstCollectedAt)}</td>
              <td className="script-cell"><button className="button button-outline" aria-expanded={open === drama.id} onClick={() => setOpen(open === drama.id ? null : drama.id)}>{open === drama.id ? '收起' : '每天'}</button></td>
            </tr>{open === drama.id && <tr className="douyin-days-row"><td colSpan={7}><DramaDays id={drama.id} version={version} /></td></tr>}</Fragment>)}</tbody></table></div>}
    <div className="table-footer"><span><span className="tiny-dot" />来源：每天的抖音话题读数、成员在抖音搜索里真读到的页</span><div className="pagination"><span>{value?.total ?? 0} 部</span>
      <button className="icon-button" aria-label="上一页" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}><ChevronLeft size={15} /></button><span className="page-number">{page}</span>
      <button className="icon-button" aria-label="下一页" disabled={!value || page * value.limit >= value.total || loading} onClick={() => setPage(page + 1)}><ChevronRight size={15} /></button></div></div>
  </div>;
}

/**
 * 抖音日增榜: Hongguo dramas ranked by the summed daily gain of their Douyin topic play counts.
 * Without a range it shows the latest day with readings; a day without a reading has no gain and nothing stands in for it.
 */
export function DouyinGainPanel({ category, categories, range, bar, version, openDetail, onChanged }: {
  category: RankCategory | null; categories: CategoryLabels; range: DateRange | null;
  bar: (shown: DateRange | null) => ReactNode; version: number; openDetail: (id: string) => void; onChanged: () => void;
}) {
  const [page, setPage] = useState(1);
  const query = new URLSearchParams();
  if (range) { query.set('from', range.from); query.set('to', range.to); }
  if (category) query.set('category', category);
  useEffect(() => { setPage(1); }, [query.toString()]);
  const { value, error, loading, retry } = useRead<DouyinGainBoard>(`/api/douyin-topic/board?${query}`, version);
  const single = value ? value.from === value.to : !range || range.from === range.to;
  const shown = range ?? (value ? { from: value.from, to: value.to } : null);
  const pageCount = Math.max(1, Math.ceil((value?.items.length ?? 0) / PAGE_SIZE));
  const rows = value?.items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) ?? [];
  const span = value ? `${value.from === value.to ? value.from : `${value.from} 至 ${value.to}`} · 有读数 ${value.days.length} 天` : '';
  return <div className="board-period" data-testid="douyin-gain">
    {bar(shown)}
    <div className="board-hero"><div className="board-hero-heading"><span className="collector-logo logo-douyin" aria-hidden="true">{PLATFORM_GLYPHS.douyin}</span><div>
      <h3>抖音 · 抖音日增榜{category && categories[category] && <span className="period-badge">{categories[category]}</span>}<span className="computed-badge">本站按每天的话题读数计算，非平台官方</span></h3>
      <p data-testid="board-subtitle">{value ? `${span} · 一天的日增 = 当天播放量 − 前一天播放量；缺一天就不算那天${single ? (value.previous ? ` · 排名变化对比 ${value.previous}` : ' · 前一天没有读数，不算排名变化') : ''}` : error ? '' : '正在读取抖音日增榜…'}</p>
    </div></div></div>
    <div className="catalog-toolbar"><span className="muted small">当前筛选 {value?.items.length ?? '—'} 部</span><div className="toolbar-right"><button className="button button-outline" onClick={onChanged} aria-label="刷新榜单数据"><RefreshCw size={13} />刷新数据</button></div></div>
    {error && !value ? <Empty title="暂时无法加载抖音日增榜" description={error} action={<button className="button button-soft" onClick={retry}>重新加载</button>} />
      : !value ? <Loading />
        : !value.items.length ? <Empty title="这段时间算不出日增" description="需要相邻两天都有话题读数；可以换一段日期。" />
          : <div className="table-scroll" aria-busy={loading}><table className="work-table"><thead><tr><th className="rank-cell">本站排名</th><th>剧名</th><th className="metric-cell">{single ? '日增' : '日增合计'}</th><th className="metric-cell">话题播放</th>{single ? <th className="change-cell">排名变化</th> : <th className="rank-cell">有日增天数</th>}</tr></thead>
            <tbody>{rows.map(item => <tr key={`${item.work.id}:${item.topic.hashtagId}`} data-testid="work-row">
              <td className={`rank-cell rank-${item.position < 4 ? item.position : 'other'}`}>{String(item.position).padStart(2, '0')}</td>
              <td><WorkLink work={item.work} onOpen={openDetail} /></td>
              <td className="metric-cell"><strong>{gainText(item.gain)}</strong>{item.rising && <small className="rising-badge"><TrendingUp size={12} />连涨</small>}</td>
              <td className="metric-cell"><strong>{compact(item.views)}</strong><small>{item.topic.name ? `#${item.topic.name} · ` : ''}{item.viewsDay}</small></td>
              {single ? <td className="change-cell"><RankChange change={item.rankChange} /></td> : <td className="rank-cell">{item.gainDays}</td>}
            </tr>)}</tbody></table></div>}
    <div className="table-footer"><span><span className="tiny-dot" />来源：数据站每天读的抖音话题播放量</span><div className="pagination"><span>{value?.items.length ?? 0} 部</span>
      <button className="icon-button" aria-label="上一页" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft size={15} /></button><span className="page-number">{page}</span>
      <button className="icon-button" aria-label="下一页" disabled={page >= pageCount} onClick={() => setPage(page + 1)}><ChevronRight size={15} /></button></div></div>
  </div>;
}
