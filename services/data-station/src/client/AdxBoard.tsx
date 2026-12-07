import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import type { AdxBoardResponse } from '../shared/adx';
import { request } from './api';
import { dateText, Empty, Loading } from './components';

const PAGE_SIZE = 25;
const failure: Record<string, string> = { 'login-expired': 'ADX 登录已过期', network: '网络连接失败', 'vpn-down': 'ADX VPN 未连接', 'vpn-auth': 'VPN 身份认证或配置未通过',
  'access-denied': 'ADX 拒绝访问', 'risk-control': 'ADX 要求检查账号安全', 'rate-limited': 'ADX 限制了访问频率',
  'site-changed': 'ADX 页面发生变化', incomplete: '榜单没有读取完整', unknown: '采集未完成' };

/** ADX keeps its own board and heat values rather than joining another platform's ranking. */
export function AdxBoard({ version }: { version: number }) {
  const [data, setData] = useState<AdxBoardResponse | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  useEffect(() => {
    let cancelled = false;
    setLoading(true); setError('');
    request<AdxBoardResponse>('/api/adx/board').then(value => { if (!cancelled) setData(value); })
      .catch((reason: Error) => { if (!cancelled) setError(reason.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [version, retry]);
  const query = search.trim().toLocaleLowerCase();
  const entries = data?.latest?.entries.filter(item => !query || item.title.toLocaleLowerCase().includes(query)
    || item.tags?.some(tag => tag.toLocaleLowerCase().includes(query))) ?? [];
  const pages = Math.max(1, Math.ceil(entries.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const visible = entries.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  return <section className="panel adx-board" data-testid="adx-board">
    <div className="panel-heading"><div><h2>ADX 短剧热力榜</h2><p>日榜 · 热力值来自 ADX，不代表播放量或金额</p></div>
      <a className="button button-outline" href="https://adxray-app.dataeye.com/rank/playlet-popularity" target="_blank" rel="noreferrer">查看来源</a></div>
    {!data?.configured && !loading && <div className="notice adx-notice">采集端尚未配置；已有数据会保留显示</div>}
    {data?.lastAttempt?.status === 'suspect' && <div className="notice adx-notice" role="status">最近一次采集疑似不全：只读到 {data.lastAttempt.detail?.total ?? '?'} 条，上次完整榜单 {data.lastAttempt.detail?.previousTotal ?? '?'} 条，没有替换，仍显示上次完整榜单</div>}
    {data?.lastAttempt?.status === 'failed' && <div className="notice adx-notice" role="status">最近一次采集失败：{failure[data.lastAttempt.reason ?? ''] ?? '采集未完成'}，{data.latest ? '显示上次完整数据' : '尚无完整数据'}</div>}
    {error && <div className="notice notice-error adx-notice" role="alert"><span>读取榜单失败：{error}</span><button onClick={() => setRetry(value => value + 1)}>重试</button></div>}
    {loading && !data && <Loading label="正在读取 ADX 榜单…" />}
    {!loading && !error && !data?.latest && <Empty title="还没有 ADX 榜单" description="连接采集端后，这里显示实际读取到的日榜。" />}
    {data?.latest && <>
      <div className="adx-toolbar"><div className="adx-source">榜单日期 {data.latest.boardDate} · 更新于 {dateText(data.latest.observedAt, true)} · 共 {data.latest.coverage.total} 部</div>
        <label className="adx-search"><Search size={16} aria-hidden="true" /><span className="sr-only">搜索 ADX 作品或标签</span>
          <input value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} placeholder="搜索剧名或标签" /></label></div>
      <div className="table-scroll" tabIndex={0} aria-label="ADX 榜单"><table className="work-table adx-table"><thead><tr><th>排名</th><th>剧名 / 标签</th><th className="metric-cell">热力值</th><th className="metric-cell">累计热力值</th></tr></thead>
        <tbody>{visible.map(item => <tr key={`${item.rank}-${item.sourceId}`}><td>{item.rank}</td><td><strong>{item.title}</strong>
          {item.tags?.length ? <div className="adx-tags">{item.tags.join(' · ')}</div> : null}</td>
          <td className="metric-cell">{item.sourceMetrics.consumeNum ?? '—'}</td><td className="metric-cell">{item.sourceMetrics.totalConsumeNum ?? '—'}</td></tr>)}</tbody></table></div>
      <div className="adx-cards">{visible.map(item => <article className="adx-card" key={`${item.rank}-${item.sourceId}`}>
        <div><span className="adx-rank">{item.rank}</span><strong>{item.title}</strong></div>
        {item.tags?.length ? <p className="adx-tags">{item.tags.join(' · ')}</p> : null}
        <dl><div><dt>热力值</dt><dd>{item.sourceMetrics.consumeNum ?? '—'}</dd></div><div><dt>累计热力值</dt><dd>{item.sourceMetrics.totalConsumeNum ?? '—'}</dd></div></dl>
      </article>)}</div>
      {!visible.length && <Empty title="没有找到作品" description="换个剧名或标签再试试。" />}
      <div className="table-footer"><span>来源：ADX · 已读取 {data.latest.coverage.pagesRead} 页</span><div className="pagination"><span>{entries.length} 部</span>
        <button className="icon-button" aria-label="上一页" disabled={current <= 1} onClick={() => setPage(current - 1)}><ChevronLeft size={15} /></button><span className="page-number">{current}</span>
        <button className="icon-button" aria-label="下一页" disabled={current >= pages} onClick={() => setPage(current + 1)}><ChevronRight size={15} /></button></div></div>
    </>}
  </section>;
}
