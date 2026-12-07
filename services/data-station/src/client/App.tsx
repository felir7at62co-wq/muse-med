import { useCallback, useEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import {
  Activity, ArrowDownToLine,
  CheckCircle2, ChevronLeft, ChevronRight, CircleHelp, Clock3,
  LoaderCircle, RefreshCw, Search, X,
} from 'lucide-react';
import { PLATFORM_GLYPHS, PLATFORM_LABELS, type CatalogResponse, type CollectorStatus, type Platform, type SessionInfo, type TopicFacets, type Work } from '../shared/types';
import type { RankCategory, RankList, RankOptions, RankPlatform } from '../shared/rank';
import { advanceRequestIdentity, AUTH_RECHECK_EVENT, AUTH_REJECTED_EVENT, request } from './api';
import { CatalogDisplayCache, catalogStorage } from './catalog-display-cache';
import { dateText, Empty, Loading, OriginBadge, PlatformBadge, WorkLink } from './components';
import { Detail } from './Detail';
import { Bookshelf } from './Bookshelf';
import { ScriptDownload } from './ScriptDownload';
import { OriginalDownload } from './OriginalDownload';
import { platformMetricColumns } from './platform-metrics';
import { DiscoveryPanel } from './DiscoveryPanel';
import { BoardPeriodPanel } from './BoardPeriod';
import { TopicFilters } from './TopicFilters';
import { applicationUrl } from './url';
import { readPageBootstrap, seedDisplayCache, sessionSchema } from './page-bootstrap';
import { MetricRefreshPanel } from './MetricRefreshPanel';
import { LvpaopaoPanel, LvpaopaoStatusBar } from './Lvpaopao';
import { DouyinSearchPanel } from './DouyinSearchAdmin';
import { DouyinAccountPanel } from './DouyinAccountPanel';
import { HitBoard } from './HitBoard';
import { DouyinSearch } from './DouyinSearch';
import { DouyinCollectionPanel, DouyinGainPanel } from './DouyinRank';
import { AdxBoard } from './AdxBoard';
import { PlatformRow, RankBar, listsFor, ranksByDate } from './RankBar';
import { beijingToday, choiceFor, resolveDates, type DateChoice, type DateRange } from './rank-dates';
import { collectedFacetQuery, collectedQuery, type CollectedRequest } from './board-queries';
import { metricsMeasuredAt } from '../shared/metrics';

type View = 'overview' | 'adx' | 'hits' | 'bookshelf' | 'collectors' | 'douyin-accounts';
type Notify = (text: string, error?: boolean) => void;
type ScheduledCollector = CollectorStatus & { nextRunAt?: string | null; intervalHours?: number };
type Bar = (shown: DateRange | null, note?: ReactNode) => ReactNode;
const navigation: { id: View; label: string }[] = [
  { id: 'overview', label: '作品数据' },
  { id: 'adx', label: 'ADX 热力榜' },
  { id: 'hits', label: '储备看板' },
  { id: 'bookshelf', label: '我的书架' },
  { id: 'collectors', label: '采集管理' },
  { id: 'douyin-accounts', label: '抖音账号' },
];
const collectionLabels: Record<CollectorStatus['state'], string> = { idle: '待采集', running: '采集中', success: '已更新', failed: '采集失败', not_configured: '待接入' };

/** States when a row's metrics were measured; catalog-only works without readings wait for the scheduled detail-page refresh. */
function metricsTime(work: Work): string {
  const measured = metricsMeasuredAt(work);
  return measured ? `指标更新于 ${dateText(measured, true)}` : '指标待自动采集';
}

/**
 * The list to show: the remembered one when the 大类 still offers it; else, for a format hot board, the chosen 大类's own
 * hot board; else the platform's default list.
 */
function shownList(platform: RankPlatform, lists: RankList[], id: string, category: RankCategory | null): RankList | null {
  const remembered = lists.find(list => list.id === id);
  if (remembered) return remembered;
  const previous = platform.lists.find(list => list.id === id);
  const own = previous?.category && category ? lists.find(list => list.category === category) : undefined;
  return own ?? lists.find(list => list.id === platform.defaultList) ?? lists[0] ?? null;
}

/**
 * One page of a platform's 全部收录, or a text search over it. Dates filter by first-collected day; a search covers every date.
 * Pages are held per query for this tab and stored as display copies; the stored copy shows while the station is asked again.
 */
function CollectedPanel({ platform, label, request: scope, bar, onTag, onSort, onPage, version, cache, openDetail, notify, onChanged }: {
  platform: Platform; label: string; request: CollectedRequest; bar: Bar;
  onTag: (tag: string) => void; onSort: (sort: CollectedRequest['sort']) => void; onPage: (page: number) => void;
  version: number; cache: CatalogDisplayCache; openDetail: (id: string, board?: string) => void; notify: Notify; onChanged: () => void;
}) {
  const [, rerender] = useReducer((value: number) => value + 1, 0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const searching = Boolean(scope.q.trim());
  const queryText = collectedQuery(scope);
  const snapshot = cache.catalog(queryText);
  const catalog = snapshot?.value ?? null;
  const displayingSaved = snapshot?.version === -1;
  useEffect(() => {
    if (cache.catalog(queryText)?.version === version) { setLoading(false); setError(''); return; }
    let cancelled = false;
    setLoading(true); setError('');
    const timer = setTimeout(() => request<CatalogResponse>(`/api/works?${queryText}`).then(value => {
      if (cancelled) return;
      if (scope.page > 1 && (scope.page - 1) * value.limit >= value.total) { onPage(1); return; }
      cache.saveCatalog(queryText, value, version);
      rerender();
    }).catch((reason: Error) => !cancelled && setError(reason.message)).finally(() => !cancelled && setLoading(false)), searching ? 220 : 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [cache, queryText, version, retry, searching]);
  const facetQueryText = collectedFacetQuery(scope);
  const [facetSnapshot, setFacetSnapshot] = useState<{ query: string; value: TopicFacets } | null>(null);
  const [facetError, setFacetError] = useState('');
  const facets = facetSnapshot?.query === facetQueryText ? facetSnapshot.value : cache.facet(facetQueryText)?.value ?? { groups: [] };
  useEffect(() => {
    let cancelled = false;
    setFacetError('');
    const timer = setTimeout(() => request<TopicFacets>(`/api/facets?${facetQueryText}`).then(value => {
      if (!cancelled) { cache.saveFacets(facetQueryText, value); setFacetSnapshot({ query: facetQueryText, value }); }
    }).catch((reason: Error) => { if (!cancelled) setFacetError(reason.message); }), searching ? 220 : 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [cache, facetQueryText, version, retry, searching]);
  const metricColumns = platformMetricColumns[platform];
  return <div className="board-period" data-testid="collected-panel">
    {bar(scope.range)}
    <div className="board-hero"><div className="board-hero-heading"><span className={`collector-logo logo-${platform}`} aria-hidden="true">{PLATFORM_GLYPHS[platform]}</span><div>
      <h3>{searching ? `${label} · 平台内搜索结果` : `${label} · 全部收录`}<span className="count-badge">{catalog?.total ?? '—'}</span></h3>
      <p>{searching ? `搜索${label}的全部已采作品，不限收录日期；清空关键词可回到所选榜单。` : scope.range ? '按收录日期（第一次采到）筛选，包含目录补采和榜单历史。' : '该平台已收录的全部作品，包含目录补采和榜单历史；每条保留实际来源与观测时间。'}</p>
    </div></div></div>
    {facetError && <div className="facet-error" role="alert">题材更新暂时未完成：{facetError}<button onClick={() => setRetry(value => value + 1)}>重试</button></div>}<TopicFilters groups={facets.groups} selected={scope.tag} onSelect={onTag} />
    <div className="catalog-toolbar"><span className="muted small">当前筛选 {catalog?.total ?? '—'} 部作品</span><div className="toolbar-right"><span className="muted small">排序</span>
      <select aria-label="作品排序" value={scope.sort} onChange={event => onSort(event.target.value as CollectedRequest['sort'])}><option value="heat">热度</option><option value="recent">最近采集</option></select>
      <a className="button button-outline export-button" href={applicationUrl(`/api/export?${queryText}`)} download><ArrowDownToLine size={15} />导出清单</a></div></div>
    {catalog && <div className="catalog-freshness" data-testid="catalog-freshness" aria-live="polite"><span>{error ? `更新暂未完成，已保留上次结果：${error}` : loading ? '正在后台核对本站结果，当前内容可继续查看' : '已读取本站最新结果'}{displayingSaved && snapshot && ` · 页面保存于 ${dateText(new Date(snapshot.savedAt).toISOString(), true)}`}</span><button className="button button-outline" onClick={onChanged} aria-label="刷新榜单数据"><RefreshCw size={13} />刷新数据</button></div>}
    {error && !catalog ? <Empty title="暂时无法加载作品" description={error} action={<button className="button button-soft" onClick={() => setRetry(value => value + 1)}>重新加载</button>} /> : !catalog ? <Loading /> : !catalog.items.length ? <Empty title={searching ? '没有找到匹配的作品' : '这个筛选下还没有作品'} description="试试其他关键词、大类、日期或榜单，也可在采集管理中查看更新状态。" /> : <div className="table-scroll" aria-busy={loading}><table className="work-table"><thead><tr><th>作品</th><th>平台 / 来源</th>{metricColumns.map(column => <th className="metric-cell" key={column.key}>{column.label}</th>)}<th className="script-cell">剧本</th>{(platform === 'fanqie' || platform === 'qimao') && <th className="script-cell">原小说</th>}</tr></thead><tbody>{catalog.items.map(work => {
      return <tr key={work.id} data-testid="work-row"><td><WorkLink work={work} onOpen={() => openDetail(work.id, undefined)} /></td><td><PlatformBadge platform={work.platform} short /><div className="board-label">{work.board || '作品库'}<OriginBadge origin={work.origin} /></div><div className="work-observed" data-testid="first-collected">收录于 {dateText(work.firstCollectedAt ?? work.observedAt)}</div><div className="work-observed">最后已知观测 {dateText(work.observedAt, true)}</div><div className="work-observed" data-testid="metrics-time">{metricsTime(work)}</div></td>{metricColumns.map(column => <td className="metric-cell" key={column.key}><strong>{column.read(work)}</strong></td>)}<td className="script-cell"><ScriptDownload script={work.script} pending={displayingSaved} notify={notify} onChanged={onChanged} /></td>{(platform === 'fanqie' || platform === 'qimao') && <td className="script-cell"><OriginalDownload work={work} pending={displayingSaved} notify={notify} /></td>}</tr>;
    })}</tbody></table></div>}
    <div className="table-footer"><span><span className="tiny-dot" />来自各平台公开页面 · 只含已采集的榜单和目录</span><div className="pagination"><span>{catalog?.total || 0} 部作品</span><button className="icon-button" aria-label="上一页" disabled={scope.page <= 1 || loading} onClick={() => onPage(scope.page - 1)}><ChevronLeft size={15} /></button><span className="page-number">{scope.page}</span><button className="icon-button" aria-label="下一页" disabled={!catalog || scope.page * catalog.limit >= catalog.total || loading} onClick={() => onPage(scope.page + 1)}><ChevronRight size={15} /></button></div></div>
  </div>;
}

/**
 * 作品数据 of one platform: the filter bar over the chosen list. A board ranks by date; 全部收录 lists collected works;
 * Douyin offers its 全部收录 and 抖音日增榜. The page's search box searches the platform's collected works.
 */
function Catalog({ options, platform, category, onCategory, onPlatform, onDouyinSearch, search, version, openDetail, notify, onChanged, cache }: {
  options: RankOptions; platform: RankPlatform; category: RankCategory | null; onCategory: (category: RankCategory | null) => void;
  onPlatform: (platform: Platform) => void; onDouyinSearch: () => void;
  search: string; version: number; openDetail: (id: string, board?: string) => void; notify: Notify; onChanged: () => void; cache: CatalogDisplayCache;
}) {
  const selected = useRef(cache.selection(platform.id)).current;
  const [listId, setListId] = useState(selected?.list ?? platform.defaultList);
  const [date, setDate] = useState<DateChoice>(selected?.date ?? { preset: 'all' });
  const [sort, setSort] = useState<CollectedRequest['sort']>(selected?.sort ?? 'heat');
  const [tag, setTag] = useState(selected?.tag ?? '');
  const [page, setPage] = useState(selected?.page ?? 1);
  const today = beijingToday();
  const shownCategory = platform.categories ? category : null;
  const lists = listsFor(platform, shownCategory);
  const list = shownList(platform, lists, listId, shownCategory);
  const board = list ? ranksByDate(list) : false;
  const choice = choiceFor(date, board);
  const range = resolveDates(choice, today);
  const searching = Boolean(search.trim());
  const previousSearch = useRef(search);
  useEffect(() => { if (previousSearch.current !== search) { setPage(1); previousSearch.current = search; } }, [search]);
  useEffect(() => { setPage(1); }, [shownCategory]);
  useEffect(() => { if (list && !searching) cache.remember(platform.id, { list: list.id, page, sort, tag, date: choice }); }, [cache, platform.id, list?.id, page, sort, tag, choice.preset, choice.from, choice.to, searching]);
  const categoryLabel = shownCategory ? options.categories.find(item => item.id === shownCategory)?.label ?? null : null;
  const categories = Object.fromEntries(options.categories.map(item => [item.id, item.label]));
  const locked = searching && platform.id !== 'douyin';
  const bar: Bar = (shown, note) => <RankBar options={options} platform={platform.id} category={shownCategory} list={list} date={choice} shown={shown} today={today} locked={locked} dateNote={note}
    onCategory={onCategory} onPlatform={onPlatform} onSearch={onDouyinSearch} onList={id => { setListId(id); setTag(''); setPage(1); }} onDate={value => { setDate(value); setPage(1); }} />;
  const collected = (q: string) => <CollectedPanel platform={platform.id} label={platform.label} request={{ platform: platform.id, sort, page, category: shownCategory, range, q, tag }} bar={bar}
    onTag={value => { setTag(value); setPage(1); }} onSort={value => { setSort(value); setPage(1); }} onPage={setPage} version={version} cache={cache} openDetail={openDetail} notify={notify} onChanged={onChanged} />;
  const body = !list ? <>{bar(null)}<Empty title="这个平台还没有可看的榜单" description="等采集到榜单后，这里会列出来。" /></>
    : platform.id === 'douyin' ? (list.kind === 'douyin-gain' && !searching
      ? <DouyinGainPanel category={shownCategory} categories={categories} range={range} bar={bar} version={version} openDetail={openDetail} onChanged={onChanged} />
      : <DouyinCollectionPanel category={shownCategory} categories={categories} range={range} q={search} bar={bar} version={version} openDetail={openDetail} onChanged={onChanged} />)
      : searching || list.kind === 'collected' ? collected(search)
        : <BoardPeriodPanel key={list.id} platform={platform.id} board={list.id} label={list.label} category={shownCategory} categoryLabel={categoryLabel} ownCategory={list.category} range={range}
          boards={lists.filter(item => item.kind === 'board').map(item => item.id)} bar={bar} onDay={day => setDate({ preset: 'custom', from: day, to: day })}
          version={version} cache={cache} openDetail={openDetail} notify={notify} onChanged={onChanged} />;
  return <section className="panel catalog-panel">
    <div className="panel-heading"><div><h2>数据榜</h2><p>{searching ? `正在搜索${platform.label}的全部已采作品，清空关键词后回到所选榜单。` : '大类 · 平台 · 榜单 · 日期，和管理台、桌面 Muse 同一套筛选'}</p></div></div>
    {platform.id === 'lvpaopao' && <LvpaopaoStatusBar />}
    {body}
  </section>;
}

function Collectors({ statuses, refresh, notify }: { statuses: ScheduledCollector[]; refresh: () => void; notify: Notify }) {
  const [starting, setStarting] = useState<Platform | null>(null);
  const [intervalHours, setIntervalHours] = useState(6);
  const [savedHours, setSavedHours] = useState<number | null>(null);
  const [settingsError, setSettingsError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => { let cancelled = false; request<{ intervalHours: number }>('/api/admin/settings').then(value => { if (!cancelled) { setIntervalHours(value.intervalHours); setSavedHours(value.intervalHours); } }).catch((error: Error) => !cancelled && setSettingsError(error.message)); return () => { cancelled = true; }; }, []);
  const saveSettings = async () => {
    if (!Number.isInteger(intervalHours) || intervalHours < 1 || intervalHours > 168) { setSettingsError('请输入 1–168 之间的整数小时'); return; }
    setSaving(true); setSettingsError('');
    try { const saved = await request<{ intervalHours: number }>('/api/admin/settings', { method: 'PUT', body: JSON.stringify({ intervalHours }) }); setSavedHours(saved.intervalHours); setIntervalHours(saved.intervalHours); refresh(); notify('采集间隔已更新'); }
    catch (error) { setSettingsError(error instanceof Error ? error.message : '保存失败'); }
    finally { setSaving(false); }
  };
  const run = async (platform: Platform) => {
    setStarting(platform);
    try {
      await request(`/api/collectors/${platform}/run`, { method: 'POST', body: '{}' });
      refresh();
      notify(`${PLATFORM_LABELS[platform]}采集已启动`);
    } catch (error) { notify(error instanceof Error ? error.message : '启动采集失败', true); }
    finally { setStarting(null); }
  };
  return <>
    <div className="notice collector-notice"><Clock3 size={19} /><div><strong>{savedHours === null ? '正在读取自动采集配置' : `每 ${savedHours} 小时自动采集一次`}</strong><p>各平台独立更新，失败时保留上次成功数据。也可以按需手动刷新。</p></div></div>
    <section className="panel schedule-settings" aria-label="采集更新时间设置"><div><h2>自动采集间隔</h2><p>修改后将重新安排各平台的下次更新时间。</p></div><div className="schedule-controls"><label htmlFor="collection-interval">每</label><input id="collection-interval" type="number" min={1} max={168} step={1} value={intervalHours} onChange={event => setIntervalHours(Number(event.target.value))} aria-label="采集间隔小时" /><span>小时</span><button className="button button-primary" onClick={() => void saveSettings()} disabled={saving || savedHours === null || intervalHours === savedHours}>{saving ? '保存中…' : '保存采集间隔'}</button></div>{settingsError && <p className="settings-error" role="alert">{settingsError}</p>}</section>
    <div className="collectors-grid">{statuses.map((collector) => <article key={collector.platform} className="panel collector-card" data-testid={`collector-${collector.platform}`}>
      <div className="collector-card-top"><span className={`collector-logo logo-${collector.platform}`}>{PLATFORM_GLYPHS[collector.platform]}</span><span className={`state-pill state-${collector.state}`}><span />{collectionLabels[collector.state]}</span></div>
      <h2>{PLATFORM_LABELS[collector.platform]}</h2><p className="collector-description">{collector.coverage || '等待首次采集'}</p>
      <dl><div><dt>已采作品</dt><dd>{collector.count} 部</dd></div><div><dt>最近成功</dt><dd>{dateText(collector.lastSuccessAt, true)}</dd></div><div><dt>下次采集</dt><dd>{collector.nextRunAt ? dateText(collector.nextRunAt, true) : collector.state === 'running' ? '本次采集完成后安排' : '等待调度'}</dd></div></dl>
      <div className={`collector-message${collector.state === 'failed' ? ' message-error' : ''}`}>{collector.state === 'running' && <LoaderCircle size={14} className="spin" />}{collector.message || '等待首次采集'}</div>
      <button className="button button-primary collector-run" disabled={starting !== null || collector.state === 'running' || collector.state === 'not_configured'} onClick={() => void run(collector.platform)} aria-label={`立即采集${PLATFORM_LABELS[collector.platform]}`}><RefreshCw size={15} className={collector.state === 'running' ? 'spin' : ''} />{collector.state === 'running' ? '正在采集…' : starting === collector.platform ? '启动中…' : '立即采集'}</button>
    </article>)}</div>
    <p className="collection-scope-note">榜单覆盖范围以各平台采集结果为准。历史从实际观测开始积累，不补造过去的数据。</p>
    <DouyinSearchPanel notify={notify} />
    <LvpaopaoPanel notify={notify} />
    <DiscoveryPanel notify={notify} onPublished={refresh} />
    <MetricRefreshPanel notify={notify} />
  </>;
}

export function App() {
  const [view, setView] = useState<View>('overview');
  // The server renders the Muse header, which already names the account, only for Muse sign-in.
  const [museHeader] = useState(() => document.querySelector('.muse-site-bar') !== null);
  const [search, setSearch] = useState('');
  // The page embeds the confirmed account and its default board, so the first render shows data; the account is still re-confirmed below.
  const [initial] = useState(() => {
    const bootstrap = readPageBootstrap();
    if (!bootstrap) return null;
    const cache = new CatalogDisplayCache(catalogStorage(), window.location.origin, bootstrap.session);
    seedDisplayCache(cache, bootstrap, 0);
    return { session: bootstrap.session, cache };
  });
  const [platform, setPlatform] = useState<Platform>(initial?.cache.platform ?? 'hongguo');
  const [category, setCategory] = useState<RankCategory | null>(initial?.cache.category ?? null);
  // The filter bar's options: embedded or saved first, then re-read from the station on every data version.
  const [options, setOptions] = useState<RankOptions | null>(() => initial?.cache.options()?.value ?? null);
  const [optionsError, setOptionsError] = useState('');
  // 抖音搜索 is shown in place of a platform catalog; it is not a remembered platform choice.
  const [douyin, setDouyin] = useState(false);
  const [version, setVersion] = useState(0);
  const [session, setSession] = useState<SessionInfo | null>(initial?.session ?? null);
  const [displayCache, setDisplayCache] = useState<CatalogDisplayCache | null>(initial?.cache ?? null);
  const cacheRef = useRef<CatalogDisplayCache | null>(initial?.cache ?? null);
  const sessionSequence = useRef(0);
  const [authError, setAuthError] = useState('');
  const collectorsRef = useRef<ScheduledCollector[]>([]);
  const collectorsSequence = useRef(0);
  const [collectors, setCollectors] = useState<ScheduledCollector[]>([]);
  const [loadError, setLoadError] = useState('');
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailBoard, setDetailBoard] = useState<string | undefined>();
  const openDetail = useCallback((id: string, board?: string) => { setDetailId(id); setDetailBoard(board); }, []);
  const [toast, setToast] = useState<{ text: string; error: boolean } | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const notify = useCallback((text: string, error = false) => setToast({ text, error }), []);
  const refresh = useCallback(() => setVersion((value) => value + 1), []);
  const closeDetail = useCallback(() => setDetailId(null), []);
  const changeView = (next: View) => { setView(next); setSearch(''); window.scrollTo({ top: 0, behavior: 'instant' }); };
  const rejectSession = useCallback(() => {
    advanceRequestIdentity();
    sessionSequence.current++;
    collectorsSequence.current++;
    cacheRef.current?.clear(); cacheRef.current = null;
    setDisplayCache(null); setSession(null); setOptions(null); setCollectors([]); collectorsRef.current = [];
    setDetailId(null); setToast(null); setLoadError(''); setAuthError('当前账号或权限已变化，请重新确认账号后查看数据。');
  }, []);
  const verifySession = useCallback(async () => {
    const sequence = ++sessionSequence.current;
    try {
      const value = await request<SessionInfo>('/api/session');
      if (sequence !== sessionSequence.current) return;
      const identity = sessionSchema.safeParse(value);
      if (!identity.success) throw new Error('无法确认当前账号');
      const scope = JSON.stringify([window.location.origin, value.id, value.role]);
      if (cacheRef.current?.scope !== scope) {
        advanceRequestIdentity();
        cacheRef.current?.clear();
        const next = new CatalogDisplayCache(catalogStorage(), window.location.origin, value);
        cacheRef.current = next; setDisplayCache(next); setPlatform(next.platform); setCategory(next.category); setOptions(next.options()?.value ?? null);
        setView('overview'); setSearch(''); setDetailId(null); setToast(null);
        collectorsSequence.current++; collectorsRef.current = []; setCollectors([]);
      }
      setSession(value); setAuthError('');
    } catch (reason) {
      if (sequence !== sessionSequence.current) return;
      rejectSession();
      setAuthError(reason instanceof Error ? reason.message : '暂时无法确认当前账号');
    }
  }, [rejectSession]);
  useEffect(() => {
    const recheck = () => { void verifySession(); };
    const visible = () => { if (document.visibilityState === 'visible') recheck(); };
    window.addEventListener(AUTH_REJECTED_EVENT, rejectSession);
    window.addEventListener(AUTH_RECHECK_EVENT, recheck);
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', visible);
    void verifySession();
    return () => { sessionSequence.current++; window.removeEventListener(AUTH_REJECTED_EVENT, rejectSession); window.removeEventListener(AUTH_RECHECK_EVENT, recheck); window.removeEventListener('focus', recheck); document.removeEventListener('visibilitychange', visible); };
  }, [verifySession, rejectSession]);
  const acceptCollectors = useCallback((sources: ScheduledCollector[]) => {
    const previous = collectorsRef.current;
    const published = sources.some(source => source.lastSuccessAt && previous.some(old => old.platform === source.platform && old.lastSuccessAt !== source.lastSuccessAt));
    collectorsRef.current = sources; setCollectors(sources);
    if (published) refresh();
  }, [refresh]);
  useEffect(() => {
    let cancelled = false;
    setLoadError('');
    if (session?.role !== 'admin') { setCollectors([]); return; }
    const sequence = ++collectorsSequence.current;
    request<ScheduledCollector[]>('/api/collectors').then(sources => {
      if (!cancelled && sequence === collectorsSequence.current) acceptCollectors(sources);
    }).catch((reason: Error) => { if (!cancelled && sequence === collectorsSequence.current) setLoadError(reason.message); });
    return () => { cancelled = true; };
  }, [version, session?.id, session?.role, acceptCollectors]);
  useEffect(() => {
    if (!session || !displayCache) return;
    let cancelled = false;
    setOptionsError('');
    request<RankOptions>('/api/rank/options').then(value => { if (!cancelled) { displayCache.saveOptions(value); setOptions(value); } })
      .catch((reason: Error) => { if (!cancelled) setOptionsError(reason.message); });
    return () => { cancelled = true; };
  }, [displayCache, session?.id, version]);
  useEffect(() => { if (session && session.role !== 'admin' && (view === 'collectors' || view === 'douyin-accounts')) setView('overview'); }, [session, view]);
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(null), toast.error ? 8000 : 4000); return () => clearTimeout(timer); }, [toast]);
  useEffect(() => {
    if (session?.role !== 'admin' || !collectors.some(item => item.state === 'running')) return;
    let cancelled = false, pending = false;
    const timer = setInterval(() => {
      if (pending) return;
      pending = true;
      const sequence = ++collectorsSequence.current;
      request<ScheduledCollector[]>('/api/collectors').then(sources => {
        if (!cancelled && sequence === collectorsSequence.current) acceptCollectors(sources);
      }).catch((reason: Error) => { if (!cancelled && sequence === collectorsSequence.current) setLoadError(reason.message); }).finally(() => { pending = false; });
    }, 3500);
    return () => { cancelled = true; clearInterval(timer); };
  }, [session?.role, collectors, acceptCollectors]);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => { if ((event.metaKey || event.ctrlKey) && event.key === 'k') { event.preventDefault(); searchInput.current?.focus(); } };
    document.addEventListener('keydown', handler); return () => document.removeEventListener('keydown', handler);
  }, []);
  const rankPlatform = options ? options.platforms.find(item => item.id === platform) ?? options.platforms.find(item => item.id === options.defaults.platform) ?? options.platforms[0] : undefined;
  const choosePlatform = (value: Platform) => { displayCache?.remember(value); setPlatform(value); setDouyin(false); };
  const openDouyinSearch = () => { setDouyin(true); setSearch(''); };
  const chooseCategory = (value: RankCategory | null) => { displayCache?.rememberCategory(value); setCategory(value); };
  const visibleNavigation = navigation.filter(item => !['collectors', 'douyin-accounts'].includes(item.id) || session?.role === 'admin');
  return <div className="app-shell">
    <main className="content">
      <header className="page-heading"><div><h1>数据站</h1><p>跨平台榜单、作品详情与历史趋势</p></div>{!museHeader ? <div className="account"><strong>{session?.name || '正在确认账号'}</strong><span>{session?.department ?? (session?.mode === 'server' ? '独立账号访问' : session ? '本机访问' : '连接中')}</span></div>
        : session?.department ? <div className="account" data-testid="account-department"><strong>{session.name}</strong><span>{session.department}</span></div> : null}</header>
      <nav className="view-tabs" data-testid="view-navigation" aria-label="数据站页面">{visibleNavigation.map((item) => <button key={item.id} onClick={() => changeView(item.id)} aria-current={view === item.id ? 'page' : undefined}>{item.label}</button>)}</nav>
      {view === 'douyin-accounts' && session?.role === 'admin' ? <div className="view-heading"><p>管理搜索用的抖音小号：添加、检查登录、删除。cookie 只提交一次，不会显示。</p><button className="button button-outline" onClick={refresh}><RefreshCw size={14} />刷新状态</button></div> : view === 'collectors' && session?.role === 'admin' ? <div className="view-heading"><p>设置更新频率，查看最近成功和下次采集时间。</p><button className="button button-outline" onClick={refresh}><RefreshCw size={14} />刷新状态</button></div> : view === 'overview' && !douyin ? <section className="data-search" aria-label="搜索作品库"><Search size={25} strokeWidth={1.65} /><input ref={searchInput} data-testid="global-search" aria-label="搜索作品" placeholder="搜索作品名、作者或关键词" value={search} onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') setSearch(''); }} />{search ? <button className="icon-button" aria-label="清空搜索" onClick={() => setSearch('')}><X size={21} /></button> : <kbd>⌘ K</kbd>}</section> : null}
      {loadError && <div className="notice notice-error" role="alert"><Activity size={17} /><span>读取数据失败：{loadError}</span><button onClick={refresh}>重试</button></div>}
      {!session && (authError ? <Empty title="暂时无法确认账号" description={authError} action={<button className="button button-soft" onClick={() => void verifySession()}>重新确认账号</button>} /> : <Loading />)}
      {view === 'overview' && session && displayCache && (!options || !rankPlatform
        ? optionsError ? <Empty title="暂时无法读取筛选项" description={optionsError} action={<button className="button button-soft" onClick={refresh}>重新加载</button>} /> : <Loading />
        : douyin ? <DouyinSearch key={displayCache.scope} openDetail={openDetail} notify={notify} tabs={<div className="rank-bar"><PlatformRow options={options} platform={rankPlatform.id} searching onPlatform={choosePlatform} onSearch={openDouyinSearch} /></div>} />
          : <Catalog cache={displayCache} key={`${displayCache.scope}:${rankPlatform.id}`} options={options} platform={rankPlatform} category={category} onCategory={chooseCategory}
            onPlatform={choosePlatform} onDouyinSearch={openDouyinSearch} search={search} version={version} openDetail={openDetail} notify={notify} onChanged={refresh} />)}
      {view === 'hits' && session && displayCache && <HitBoard key={displayCache.scope} version={version} notify={notify} onChanged={refresh} openDetail={openDetail} />}
      {view === 'adx' && session && displayCache && <AdxBoard key={displayCache.scope} version={version} />}
      {view === 'bookshelf' && session && displayCache && <Bookshelf key={displayCache.scope} version={version} onChanged={refresh} openDetail={openDetail} notify={notify} />}
      {view === 'collectors' && session?.role === 'admin' && displayCache && <Collectors key={displayCache.scope} statuses={collectors} refresh={refresh} notify={notify} />}
      {view === 'douyin-accounts' && session?.role === 'admin' && <DouyinAccountPanel notify={notify} />}
      <footer className="page-footer"><span>Muse 数据站<span className="footer-separator">/</span>榜单 · 作品 · 趋势</span><span>数据以原平台为准 · 仅覆盖已采集范围</span></footer>
    </main>
    {detailId && session && displayCache && <Detail key={displayCache.scope} id={detailId} board={detailBoard} onClose={closeDetail} isAdmin={session?.role === 'admin'} notify={notify} onChanged={refresh} />}
    {toast && <div className={`toast${toast.error ? ' toast-error' : ''}`} role={toast.error ? 'alert' : 'status'}>{toast.error ? <CircleHelp size={17} /> : <CheckCircle2 size={17} />}<span>{toast.text}</span><button aria-label="关闭提示" onClick={() => setToast(null)}><X size={14} /></button></div>}
  </div>;
}
