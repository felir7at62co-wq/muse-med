/** Observe the selected desktop without replacing its open workspace or unsent draft. */
(() => {
 const observer=document.currentScript;
 const base=new URL('./',observer.src),computerName=observer.dataset.name||'当前电脑';
 // A small bubble at the right, just under DS Bot's own header: it names the computer and opens the computer list in a new tab,
 // and it never moves the page or covers DS Bot's header and controls (no body padding, no full-width bar).
 const style=document.createElement('style');
 style.textContent='#muse-desktop-context{box-sizing:border-box;position:fixed;z-index:1000;top:48px;right:12px;max-width:min(180px,calc(100vw - 24px));height:28px;display:inline-flex;align-items:center;padding:0 12px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:999px;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-secondary,#555);font:12px/1 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;text-decoration:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer}#muse-desktop-context:hover{color:var(--dsw-alias-label-primary,#191919);border-color:var(--dsw-alias-border-l3,rgba(0,0,0,.24))}@media (prefers-color-scheme:dark){#muse-desktop-context{background:var(--dsw-alias-bg-base,#1e1e1e);color:var(--dsw-alias-label-secondary,#bbb);border-color:var(--dsw-alias-border-l2,rgba(255,255,255,.16))}}';
 document.head.append(style);
 function switchLink(label='切换电脑'){const link=document.createElement('a');link.href='/computers'+(new URL(location.href).searchParams.get('mobile')==='1'?'?mobile=1':'');link.target='_blank';link.rel='noopener';link.textContent=label;link.style.color='inherit';return link;}
 const bubble=switchLink(computerName);bubble.id='muse-desktop-context';bubble.title='切换电脑';bubble.setAttribute('aria-label','切换电脑：'+computerName);bubble.style.color='';
 document.body.append(bubble);
 // DS Bot renders its header after this script; keep the bubble 8px under it as it appears or changes height.
 function place(){const header=document.querySelector('#root header');const bottom=header?Math.max(0,header.getBoundingClientRect().bottom):40;bubble.style.top=Math.round(bottom+8)+'px';}
 const watch=new MutationObserver(place);watch.observe(document.body,{childList:true,subtree:true});addEventListener('resize',place);place();
 setTimeout(()=>watch.disconnect(),30000);
 let pending, timer, ticker, stopped = false, banner, failures = 0, offlineChecks = 0, lastOnline = 0, offlineSince = 0;
 // Checks run every 5 s. A failed status answer shows after the third in a row and a computer reported offline after the second,
 // so a blip of a few seconds never reaches the page; the notice is a bar that leaves the page usable.
 const FAILURES_TO_SHOW = 3, OFFLINE_CHECKS_TO_SHOW = 2, LIKELY_STOPPED_MS = 180000;
 const two = value => String(value).padStart(2, '0');
 const clock = at => { const date = new Date(at); return two(date.getHours()) + ':' + two(date.getMinutes()); };
 function dismiss() { clearInterval(ticker); ticker = undefined; if (banner) { banner.remove(); banner = undefined; } }
 function ensureBanner() {
  if (banner) return banner;
  banner = document.createElement('div');
  banner.setAttribute('role', 'dialog'); banner.setAttribute('aria-modal', 'false'); banner.setAttribute('aria-label', 'Muse 连接状态');
  Object.assign(banner.style, { boxSizing: 'border-box', position: 'fixed', zIndex: '1001', top: '8px', left: '50%', transform: 'translateX(-50%)', width: 'min(520px, calc(100vw - 24px))', padding: '12px 16px', border: '1px solid var(--dsw-alias-border-l3,#ddd)', borderRadius: 'var(--dsw-radius-lg,18px)', color: 'var(--dsw-alias-label-primary,#191919)', background: 'var(--dsw-alias-bg-base,#fff)', boxShadow: '0 6px 24px rgba(0,0,0,.18)', font: '14px/1.6 system-ui, sans-serif' });
  const title = document.createElement('div'); title.style.fontWeight = '600';
  const detail = document.createElement('p'); detail.setAttribute('role', 'status'); detail.style.margin = '4px 0 0';
  const actions = document.createElement('div'); actions.style.marginTop = '8px';
  const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = '重新连接';
  Object.assign(retry.style, { marginRight: '16px', padding: '6px 12px', borderRadius: '8px', border: '1px solid #222', background: '#222', color: '#fff', font: 'inherit' });
  retry.addEventListener('click', () => { void check(); });
  const login = document.createElement('a'); login.href = '/login'; login.textContent = '重新登录'; login.hidden = true; login.style.color = 'inherit'; login.style.marginRight = '16px';
  actions.append(retry, login, switchLink());
  banner.append(title, detail, actions);
  document.body.append(banner);
  return banner;
 }
 function notice(message, text, expired = false) {
  const shown = ensureBanner();
  shown.children[0].textContent = message;
  shown.children[1].textContent = text;
  shown.children[2].children[0].hidden = expired;
  shown.children[2].children[1].hidden = !expired;
 }
 // Within three minutes of the last time this page saw the computer online, the computer is most likely reconnecting; later it is most likely not running.
 function offlineNotice() {
  const since = Date.now() - offlineSince;
  if (lastOnline && since < LIKELY_STOPPED_MS) {
   notice(`正在重新连接 ${computerName}…（已 ${Math.round(since / 1000)} 秒，上次在线 ${clock(lastOnline)}）`, '此页面和未发送的内容都保留，电脑一连上就会恢复。');
   return;
  }
  notice('您的电脑上的 Muse 未启动', `请在 ${computerName} 上打开 Muse，并登录同一账号。此页面会等待这台电脑，未发送的内容仍保留。${lastOnline ? `上次在线 ${clock(lastOnline)}。` : ''}`);
 }
 async function check() {
  if (stopped || pending || document.hidden) return;
  const controller = new AbortController(); pending = controller;
  const deadline = setTimeout(() => controller.abort(), 10000);
  try {
   const response = await fetch(new URL('api/desktop/status',base), { cache: 'no-store', redirect: 'manual', signal: controller.signal });
   if (stopped) return;
   if (response.type === 'opaqueredirect' || response.status === 401 || (response.status >= 300 && response.status < 400)) {
    clearInterval(ticker); ticker = undefined;
    notice('Muse 登录已失效', '登录已失效，请重新登录。未发送的内容仍保留在当前页面。', true);
    return;
   }
   if (!response.ok) throw new Error('Desktop status unavailable');
   const status = await response.json();
   if (stopped) return;
   failures = 0;
   if (status.state === 'online') { lastOnline = Date.now(); offlineChecks = 0; offlineSince = 0; dismiss(); }
   else if (status.state === 'offline') {
    offlineChecks += 1;
    if (!offlineSince) offlineSince = Date.now();
    if (offlineChecks >= OFFLINE_CHECKS_TO_SHOW) { offlineNotice(); if (!ticker) ticker = setInterval(offlineNotice, 1000); }
   } else throw new Error('Invalid desktop status');
  } catch (error) {
   if (stopped) return;
   failures += 1;
   if (failures >= FAILURES_TO_SHOW) { clearInterval(ticker); ticker = undefined; notice('暂时无法连接 Muse，正在重试', '连接恢复后此页面会自动继续，未发送的内容仍保留。'); }
  } finally { clearTimeout(deadline); if (pending === controller) pending = undefined; }
 }
 function start() { stopped = false; clearInterval(timer); timer = setInterval(() => { void check(); }, 5000); void check(); }
 document.addEventListener('visibilitychange', () => { if (!document.hidden) void check(); });
 window.addEventListener('focus', () => { void check(); });
 window.addEventListener('pagehide', () => { stopped = true; clearInterval(timer); clearInterval(ticker); pending?.abort(); });
 window.addEventListener('pageshow', event => { if (event.persisted) start(); });
 start();
})();
