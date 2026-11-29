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
 * Administrator panel for the one Douyin search account. The pasted cookie is sent once and never shown again: the panel
 * only shows the account's label, state and last check. Adding an account replaces the previous one.
 */
export function DouyinAccountPanel({ notify }: { notify: Notify }) {
  const [panel, setPanel] = useState<DouyinIdentityList | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [cookie, setCookie] = useState('');
  const [userAgent, setUserAgent] = useState('');
  const [label, setLabel] = useState('');
  const [removing, setRemoving] = useState(false);
  useEffect(() => {
    let closed = false;
    const read = () => void request<DouyinIdentityList>('/api/admin/douyin-identity')
      .then(value => { if (!closed) { setPanel(value); setError(''); } })
      .catch((reason: Error) => { if (!closed) setError(reason.message); });
    read();
    const timer = setInterval(read, 60_000);
    return () => { closed = true; clearInterval(timer); };
  }, []);
  const add = async () => {
    if (cookie.trim().length < 20 || !cookie.includes('=')) { notify('请粘贴浏览器请求标头里 cookie 那一行的值', true); return; }
    if (userAgent.trim() !== '' && !/^Mozilla\//.test(userAgent.trim())) { notify('user-agent 要粘贴同一个请求里的值，以 Mozilla/ 开头', true); return; }
    setBusy('add');
    try {
      const next = await request<DouyinIdentityList & { added: { id: string; expiresAt: string | null }; previous?: { id: string; dtk: 'deleted' | 'unconfirmed' } }>('/api/admin/douyin-identity', {
        method: 'POST', body: JSON.stringify({ cookie: cookie.trim(), ...(userAgent.trim() === '' ? {} : { userAgent: userAgent.trim() }), ...(label.trim() === '' ? {} : { label: label.trim() }) }) });
      setPanel(next); setCookie(''); setUserAgent(''); setLabel('');
      const base = next.added.expiresAt ? `账号已登记，登录到 ${dateText(next.added.expiresAt, true)} 过期` : '账号已登记';
      notify(next.previous === undefined ? base
        : next.previous.dtk === 'deleted' ? `${base}；旧账号已从 DTK 删除` : `${base}；旧账号从 DTK 删除没有确认，请让运维在 DTK 控制台核对`);
    } catch (reason) { notify(reason instanceof Error ? reason.message : '登记失败', true); }
    finally { setBusy(null); }
  };
  const repair = async () => {
    setBusy('repair');
    try {
      setPanel(await request<DouyinIdentityList & { repaired: true }>('/api/admin/douyin-identity/reset', { method: 'POST', body: '{}' }));
      notify('账号记录已修复，请重新登记抖音小号');
    } catch (reason) { notify(reason instanceof Error ? reason.message : '修复失败', true); }
    finally { setBusy(null); }
  };
  const check = async () => {
    setBusy('check');
    try { setPanel(await request<DouyinIdentityList>('/api/admin/douyin-identity/check', { method: 'POST', body: '{}' })); notify('登录检查已完成'); }
    catch (reason) { notify(reason instanceof Error ? reason.message : '登录检查失败', true); }
    finally { setBusy(null); }
  };
  const resume = async () => {
    setBusy('resume');
    try { setPanel(await request<DouyinIdentityList>('/api/admin/douyin-identity/resume', { method: 'POST', body: '{}' })); notify('已解除暂停'); }
    catch (reason) { notify(reason instanceof Error ? reason.message : '解除暂停失败', true); }
    finally { setBusy(null); }
  };
  const remove = async () => {
    setRemoving(false);
    setBusy('remove');
    try {
      const next = await request<DouyinIdentityList & { removed: { id: string; dtk: 'deleted' | 'unconfirmed' } }>('/api/admin/douyin-identity', { method: 'DELETE' });
      setPanel(next);
      notify(next.removed.dtk === 'deleted' ? '账号已删除' : '数据站不再用这个账号；DTK 没有确认删除，cookie 可能还在 DTK 里，请让运维在 DTK 控制台核对');
    } catch (reason) { notify(reason instanceof Error ? reason.message : '删除失败', true); }
    finally { setBusy(null); }
  };
  const identity = panel?.identity ?? null;
  const shown = identity ? state(identity) : null;
  const locked = !panel?.manageable || busy !== null || panel?.damaged === true;
  return <section className="panel discovery-panel douyin-account" data-testid="douyin-account-panel">
    <div className="panel-heading"><div><h2>抖音搜索账号</h2><p>数据站用一个登录过的抖音小号搜索。被抖音要求验证时暂停 {panel?.pauseMinutes ?? 360} 分钟，这一次搜索照实失败，不会换号重试。登记新账号会替换现在这个。</p></div></div>
    {error && <p className="settings-error" role="alert">{error}</p>}
    {panel && <div className="lvpaopao-body">
      {!panel.manageable && <p className="muted small">数据站没有配置 DTK 管理员凭据，现在只能查看和移除账号，不能登记或检查。请让运维按部署说明配置后重启数据站。</p>}
      {panel.damaged && <div className="notice" data-testid="douyin-account-damaged"><ShieldAlert size={17} /><span>保存的账号记录损坏了，搜索、登记和检查都会失败。修复只清掉数据站里的这份记录，DTK 里的账号和 cookie 不会被删除，需要重新登记一次。</span>
        <button className="button button-outline" disabled={busy !== null} onClick={() => void repair()}>修复记录</button></div>}
      {identity
        ? <table className="lvpaopao-runs" data-testid="douyin-account-table"><thead><tr><th>账号</th><th>状态</th><th>最近检查</th><th /></tr></thead>
          <tbody><tr data-testid="douyin-account-row">
            <td><strong>{identity.label || '未命名账号'}</strong><div className="muted small">编号 {identity.id}</div></td>
            <td><span className={`state-pill ${shown!.tone}`} data-testid="douyin-account-state"><span />{shown!.label}</span></td>
            <td>{identity.lastCheckedAt ? <>{dateText(identity.lastCheckedAt, true)}{identity.lastCheckNote && <div className="muted small">{loginLabels[identity.login]} · {identity.lastCheckNote}</div>}</> : <span className="muted small">还没检查</span>}</td>
            <td>{removing
              ? <div className="schedule-controls"><span className="muted small">删除后搜索改用 DTK 自带轮换的账号。</span>
                <button className="button button-outline" disabled={busy !== null} onClick={() => setRemoving(false)}>取消</button>
                <button className="button button-outline" disabled={busy !== null} onClick={() => void remove()}>确认删除</button></div>
              : <div className="schedule-controls">
                {identity.pausedUntil && <button className="button button-outline" disabled={busy !== null} onClick={() => void resume()}>解除暂停</button>}
                <button className="button button-outline" disabled={busy !== null || !panel.manageable} onClick={() => void check()}><RefreshCw size={14} className={busy === 'check' ? 'spin' : ''} />检查登录</button>
                <button className="button button-outline" disabled={busy !== null} onClick={() => setRemoving(true)} aria-label={`删除账号 ${identity.label || identity.id}`}><Trash2 size={14} />删除</button>
              </div>}</td>
          </tr></tbody></table>
        : identity === null && !panel.damaged && <p className="muted small" data-testid="douyin-account-none">还没有登记账号，搜索暂时用 DTK 自己轮换的账号（之前在服务器上导入的那一个）。{panel.manageable && '在下面登记一个登录了抖音小号的浏览器 cookie 后，搜索就点名这个账号。'}</p>}
      {identity === null && panel.rotationPausedUntil && <div className="notice" data-testid="douyin-rotation-paused"><ShieldAlert size={17} /><span>抖音要求验证，搜索暂停到 {dateText(panel.rotationPausedUntil, true)}。在登录这个小号的浏览器里打开抖音搜一次、完成验证后，可以提前解除。</span>
        <button className="button button-outline" disabled={busy !== null} onClick={() => void resume()}>已完成验证，解除暂停</button></div>}
      {identity?.pausedUntil && <div className="notice"><ShieldAlert size={17} /><span>抖音要求验证，这个账号暂停到 {dateText(identity.pausedUntil, true)}，其他搜索都会直接提示。在浏览器里完成验证后可以提前解除。</span></div>}
      <form className="douyin-account-add" onSubmit={event => { event.preventDefault(); void add(); }}>
        <div><label htmlFor="douyin-account-cookie"><KeyRound size={14} /> cookie</label>
          <input id="douyin-account-cookie" type="password" autoComplete="off" spellCheck={false} value={cookie} disabled={locked}
            onChange={event => setCookie(event.target.value)} placeholder="粘贴 cookie 那一行的值；提交后不再显示" /></div>
        <div><label htmlFor="douyin-account-agent">user-agent（可留空）</label>
          <input id="douyin-account-agent" autoComplete="off" spellCheck={false} value={userAgent} disabled={locked}
            onChange={event => setUserAgent(event.target.value)} placeholder="同一个请求里的 user-agent" /></div>
        <div><label htmlFor="douyin-account-label">备注（可留空）</label>
          <input id="douyin-account-label" maxLength={100} value={label} disabled={locked}
            onChange={event => setLabel(event.target.value)} placeholder="例如：抖音搜索小号" /></div>
        <button className="button button-primary" type="submit" disabled={locked}>{identity ? '替换账号' : '登记账号'}</button>
      </form>
    </div>}
  </section>;
}
