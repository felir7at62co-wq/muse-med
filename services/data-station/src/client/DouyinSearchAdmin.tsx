import { useEffect, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import type { DouyinSearchAdminView } from '../shared/douyin-search';
import { request } from './api';
import { dateText } from './components';

type Notify = (message: string, error?: boolean) => void;

/** Share of a limit as a bar width, capped at 100%. */
function share(used: number, limit: number): string {
  return `${Math.min(100, Math.round(used / Math.max(1, limit) * 100))}%`;
}

/**
 * Administrator panel for the Douyin limits, each for one account: searches per hour and per day, topic reads per day,
 * usage per account and a stop switch. The accounts themselves are managed in {@link DouyinAccountPanel}.
 * Without a Douyin search service there is nothing to limit, and the panel says so.
 */
export function DouyinSearchPanel({ notify }: { notify: Notify }) {
  const [view, setView] = useState<DouyinSearchAdminView | null>(null);
  const state = view?.configured ? view : null;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [perHour, setPerHour] = useState('');
  const [perDay, setPerDay] = useState('');
  const [topicPerDay, setTopicPerDay] = useState('');
  useEffect(() => {
    let closed = false;
    const load = () => request<DouyinSearchAdminView>('/api/admin/douyin-search')
      .then(value => { if (!closed) { setView(value); setError(''); } })
      .catch((reason: Error) => { if (!closed) setError(reason.message); });
    void load();
    const timer = setInterval(() => { void load(); }, 60_000);
    return () => { closed = true; clearInterval(timer); };
  }, []);
  useEffect(() => { if (state) { setPerHour(String(state.perHour)); setPerDay(String(state.perDay)); setTopicPerDay(String(state.topicPerDay)); } },
    [state?.perHour, state?.perDay, state?.topicPerDay]);
  const change = async (body: Record<string, unknown>, done: string) => {
    setBusy(true);
    try { setView(await request<DouyinSearchAdminView>('/api/admin/douyin-search', { method: 'PUT', body: JSON.stringify(body) })); notify(done); }
    catch (reason) { notify(reason instanceof Error ? reason.message : '保存失败', true); }
    finally { setBusy(false); }
  };
  const saveLimits = () => {
    const hour = Number(perHour), day = Number(perDay), topic = Number(topicPerDay);
    if (!Number.isInteger(hour) || hour < 1 || hour > 600 || !Number.isInteger(day) || day < hour || day > 10_000) { notify('每小时 1–600 次，每天不少于每小时且不超过 10000 次', true); return; }
    if (!Number.isInteger(topic) || topic < 1 || topic > 10_000) { notify('话题读取每天 1–10000 次', true); return; }
    void change({ perHour: hour, perDay: day, topicPerDay: topic }, '上限已保存');
  };
  const label = !view ? '正在读取' : !state ? '未接入' : state.stopped ? '已手动暂停' : '正常';
  const tone = !state ? '' : state.stopped ? 'state-failed' : 'state-success';
  return <section className="panel discovery-panel" data-testid="douyin-search-panel">
    <div className="panel-heading"><div><h2>抖音搜索限额</h2><p>上限按每个抖音号算，多登记一个号就多一份：成员的抖音搜索、Muse 里的搜索和储备看板找话题都算搜索；读话题播放量另算一份每天的上限。命中缓存的搜索不占额度，视频下载不算。</p></div></div>
    {error && <p className="settings-error" role="alert">{error}</p>}
    {view && !view.configured && <div className="lvpaopao-body"><div className="discovery-title"><strong>搜索状态</strong><span className="state-pill" data-testid="douyin-search-state"><span />{label}</span></div>
      <p className="muted small" data-testid="douyin-search-off">数据站还没接上抖音搜索服务，所以这里没有限额可设。运维按部署说明接好后，这里会显示每个号的用量。</p></div>}
    {state && <div className="lvpaopao-body">
      <div className="discovery-title"><strong>搜索状态</strong><span className={`state-pill ${tone}`} data-testid="douyin-search-state"><span />{label}</span></div>
      <div className="search-usage">
        <div><span>最近 1 小时</span><strong>{state.lastHour} / {state.perHour} 次</strong><i style={{ width: share(state.lastHour, state.perHour) }} /></div>
        <div><span>最近 24 小时</span><strong>{state.lastDay} / {state.perDay} 次</strong><i style={{ width: share(state.lastDay, state.perDay) }} /></div>
        <div><span>话题读取 24 小时</span><strong>{state.topicLastDay} / {state.topicPerDay} 次</strong><i style={{ width: share(state.topicLastDay, state.topicPerDay) }} /></div>
      </div>
      {state.accounts.length > 1 && <table className="lvpaopao-runs" data-testid="douyin-search-accounts"><thead><tr><th>账号</th><th>1 小时搜索</th><th>24 小时搜索</th><th>24 小时话题</th></tr></thead>
        <tbody>{state.accounts.map(usage => <tr key={usage.account}><td>{usage.account === 'rotation' ? 'DTK 自带轮换' : usage.account}</td>
          <td>{usage.lastHour} / {state.perHour}</td><td>{usage.lastDay} / {state.perDay}</td><td>{usage.topicLastDay} / {state.topicPerDay}</td></tr>)}</tbody></table>}
      <div className="discovery-actions">
        <div className="schedule-controls">
          <label htmlFor="search-per-hour">每小时</label><input id="search-per-hour" type="number" min={1} max={600} value={perHour} onChange={event => setPerHour(event.target.value)} />
          <label htmlFor="search-per-day">每天</label><input id="search-per-day" type="number" min={1} max={10000} value={perDay} onChange={event => setPerDay(event.target.value)} />
          <label htmlFor="topic-per-day">话题每天</label><input id="topic-per-day" type="number" min={1} max={10000} value={topicPerDay} onChange={event => setTopicPerDay(event.target.value)} />
          <button className="button button-outline" disabled={busy} onClick={saveLimits}>保存上限</button>
        </div>
        <div className="schedule-controls">
          {state.stopped
            ? <button className="button button-primary" disabled={busy} onClick={() => void change({ stopped: false }, '抖音搜索已恢复')}><Play size={14} />恢复搜索</button>
            : <button className="button button-outline" disabled={busy} onClick={() => void change({ stopped: true }, '抖音搜索已暂停')}><Pause size={14} />暂停搜索</button>}
        </div>
      </div>
    </div>}
  </section>;
}
