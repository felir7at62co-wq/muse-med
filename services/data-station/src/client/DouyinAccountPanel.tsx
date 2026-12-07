import { useEffect, useState } from 'react';
import { KeyRound, RefreshCw, ShieldAlert, Trash2 } from 'lucide-react';
import type { DouyinIdentity, DouyinIdentityList } from '../shared/douyin-accounts';
import { request } from './api';
import { dateText } from './components';

type Notify = (message: string, error?: boolean) => void;

const loginLabels: Record<DouyinIdentity['login'], string> = { live: '登录正常', expired: '登录已过期', unknown: '还没检查' };

function state(identity: DouyinIdentity): { label: string; tone: string } {
  if (identity.pausedUntil) return { label: `验证暂停到 ${dateText(identity.pausedUntil, true)}`, tone: 'state-failed' };
  if (identity.login === 'expired') return { label: '登录已过期', tone: 'state-failed' };
  if (identity.login === 'unknown') return { label: '可用，还没检查登录', tone: '' };
  return { label: '正常', tone: 'state-success' };
}

/**
 * Administrator panel for the Douyin accounts the station reads with. The pasted cookie is sent once and never shown
 * again: the panel only shows each account's label, state and last check. Adding an account keeps the others.
 */
export function DouyinAccountPanel({ notify }: { notify: Notify }) {
  const [panel, setPanel] = useState<DouyinIdentityList | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [cookie, setCookie] = useState('');
  const [userAgent, setUserAgent] = useState('');
  const [label, setLabel] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);
  useEffect(() => {
    let closed = false;
    const read = () => void request<DouyinIdentityList>('/api/admin/douyin-identity')
      .then(value => { if (!closed) { setPanel(value); setError(''); } })
      .catch((reason: Error) => { if (!closed) setError(reason.message); });
    read();
    const timer = setInterval(read, 60_000);
    return () => { closed = true; clearInterval(timer); };
  }, []);
  const run = async (key: string, work: () => Promise<DouyinIdentityList>, done: (next: DouyinIdentityList) => string, failed: string) => {
    setBusy(key);
    try { const next = await work(); setPanel(next); notify(done(next)); }
    catch (reason) { notify(reason instanceof Error ? reason.message : failed, true); }
    finally { setBusy(null); }
  };
  const add = async () => {
    if (cookie.trim().length < 20 || !cookie.includes('=')) { notify('请粘贴浏览器请求标头里 cookie 那一行的值', true); return; }
    if (userAgent.trim() !== '' && !/^Mozilla\//.test(userAgent.trim())) { notify('user-agent 要粘贴同一个请求里的值，以 Mozilla/ 开头', true); return; }
    await run('add', async () => {
      const next = await request<DouyinIdentityList & { added: { id: string; expiresAt: string | null } }>('/api/admin/douyin-identity', {
        method: 'POST', body: JSON.stringify({ cookie: cookie.trim(), ...(userAgent.trim() === '' ? {} : { userAgent: userAgent.trim() }), ...(label.trim() === '' ? {} : { label: label.trim() }) }) });
      setCookie(''); setUserAgent(''); setLabel('');
      notify(next.added.expiresAt ? `账号已登记，登录到 ${dateText(next.added.expiresAt, true)} 过期` : '账号已登记');
      return next;
    }, next => `现在登记了 ${next.identities.length} 个号`, '登记失败');
  };
  const repair = () => run('repair', () => request<DouyinIdentityList>('/api/admin/douyin-identity/reset', { method: 'POST', body: '{}' }),
    () => '账号记录已修复，请重新登记抖音小号', '修复失败');
  const check = (id: string) => run(`check:${id}`, () => request<DouyinIdentityList>('/api/admin/douyin-identity/check', { method: 'POST', body: JSON.stringify({ id }) }),
    () => '登录检查已完成', '登录检查失败');
  const resume = (id: string | null) => run(`resume:${id ?? ''}`, () => request<DouyinIdentityList>('/api/admin/douyin-identity/resume', { method: 'POST', body: JSON.stringify(id === null ? {} : { id }) }),
    () => '已解除暂停', '解除暂停失败');
  const remove = (id: string) => {
    setRemoving(null);
    return run(`remove:${id}`, async () => {
      const next = await request<DouyinIdentityList & { removed: { id: string; dtk: 'deleted' | 'unconfirmed' } }>(`/api/admin/douyin-identity/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (next.removed.dtk !== 'deleted') notify('数据站不再用这个账号；DTK 没有确认删除，cookie 可能还在 DTK 里，请让运维在 DTK 控制台核对', true);
      return next;
    }, () => '账号已删除', '删除失败');
  };
  const identities = panel?.identities ?? [];
  const full = panel !== null && identities.length >= panel.maxIdentities;
  const locked = !panel?.manageable || busy !== null || panel?.damaged === true || full;
  return <section className="panel discovery-panel douyin-accounts" data-testid="douyin-account-panel">
    <div className="panel-heading"><div><h2>抖音搜索账号</h2><p>数据站轮流用登记的抖音小号搜索和读话题播放量。某个号被抖音要求验证时，只停这个号 {panel?.pauseMinutes ?? 360} 分钟，这一次读取失败，下一次换别的号；所有号都停了才整体暂停。</p></div></div>
    {error && <p className="settings-error" role="alert">{error}</p>}
    {panel && <div className="lvpaopao-body">
      {!panel.manageable && <p className="muted small">数据站没有配置 DTK 管理员凭据，现在只能查看和移除账号，不能登记或检查。请让运维按部署说明配置后重启数据站。</p>}
      {panel.damaged && <div className="notice" data-testid="douyin-account-damaged"><ShieldAlert size={17} /><span>保存的账号记录损坏了，搜索、登记和检查都会失败。修复只清掉数据站里的这份记录，DTK 里的账号和 cookie 不会被删除，需要重新登记。</span>
        <button className="button button-outline" disabled={busy !== null} onClick={() => void repair()}>修复记录</button></div>}
      {identities.length > 0
        ? <table className="lvpaopao-runs" data-testid="douyin-account-table"><thead><tr><th>账号</th><th>状态</th><th>最近检查</th><th /></tr></thead>
          <tbody>{identities.map(identity => {
            const shown = state(identity);
            return <tr key={identity.id} data-testid="douyin-account-row">
              <td><strong>{identity.label || '未命名账号'}</strong><div className="muted small">编号 {identity.id}</div></td>
              <td><span className={`state-pill ${shown.tone}`} data-testid="douyin-account-state"><span />{shown.label}</span></td>
              <td>{identity.lastCheckedAt ? <>{dateText(identity.lastCheckedAt, true)}{identity.lastCheckNote && <div className="muted small">{loginLabels[identity.login]} · {identity.lastCheckNote}</div>}</> : <span className="muted small">还没检查</span>}</td>
              <td>{removing === identity.id
                ? <div className="schedule-controls"><span className="muted small">{identities.length === 1 ? '删除后搜索改用 DTK 自带轮换的账号。' : '删除后由其他号接着用。'}</span>
                  <button className="button button-outline" disabled={busy !== null} onClick={() => setRemoving(null)}>取消</button>
                  <button className="button button-outline" disabled={busy !== null} onClick={() => void remove(identity.id)}>确认删除</button></div>
                : <div className="schedule-controls">
                  {identity.pausedUntil && <button className="button button-outline" disabled={busy !== null} onClick={() => void resume(identity.id)}>解除暂停</button>}
                  <button className="button button-outline" disabled={busy !== null || !panel.manageable} onClick={() => void check(identity.id)}><RefreshCw size={14} className={busy === `check:${identity.id}` ? 'spin' : ''} />检查登录</button>
                  <button className="button button-outline" disabled={busy !== null} onClick={() => setRemoving(identity.id)} aria-label={`删除账号 ${identity.label || identity.id}`}><Trash2 size={14} />删除</button>
                </div>}</td>
            </tr>;
          })}</tbody></table>
        : !panel.damaged && <p className="muted small" data-testid="douyin-account-none">还没有登记账号，搜索暂时用 DTK 自己轮换的账号（之前在服务器上导入的那一个）。{panel.manageable && '在下面登记一个登录了抖音小号的浏览器 cookie 后，搜索就点名这个账号。'}</p>}
      {identities.length === 0 && panel.rotationPausedUntil && <div className="notice" data-testid="douyin-rotation-paused"><ShieldAlert size={17} /><span>抖音要求验证，搜索暂停到 {dateText(panel.rotationPausedUntil, true)}。在登录这个小号的浏览器里打开抖音搜一次、完成验证后，可以提前解除。</span>
        <button className="button button-outline" disabled={busy !== null} onClick={() => void resume(null)}>已完成验证，解除暂停</button></div>}
      {identities.length > 0 && identities.every(identity => identity.pausedUntil) && <div className="notice"><ShieldAlert size={17} /><span>所有号都被抖音要求验证，搜索和话题读取都已暂停。在浏览器里完成验证后，可以逐个提前解除。</span></div>}
      {full && <p className="muted small">已登记 {panel.maxIdentities} 个号，这是上限；要换号请先删掉一个。</p>}
      <form className="douyin-account-add" onSubmit={event => { event.preventDefault(); void add(); }}>
        <div><label htmlFor="douyin-account-cookie"><KeyRound size={14} /> cookie</label>
          <input id="douyin-account-cookie" type="password" autoComplete="off" spellCheck={false} value={cookie} disabled={locked}
            onChange={event => setCookie(event.target.value)} placeholder="粘贴 cookie 那一行的值；提交后不再显示" /></div>
        <div><label htmlFor="douyin-account-agent">user-agent（可留空）</label>
          <input id="douyin-account-agent" autoComplete="off" spellCheck={false} value={userAgent} disabled={locked}
            onChange={event => setUserAgent(event.target.value)} placeholder="同一个请求里的 user-agent" /></div>
        <div><label htmlFor="douyin-account-label">备注（可留空）</label>
          <input id="douyin-account-label" maxLength={100} value={label} disabled={locked}
            onChange={event => setLabel(event.target.value)} placeholder="例如：抖音搜索小号 2" /></div>
        <button className="button button-primary" type="submit" disabled={locked}>{identities.length ? '再登记一个号' : '登记账号'}</button>
      </form>
    </div>}
  </section>;
}
