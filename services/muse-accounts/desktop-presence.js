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
 let pending, timer, stopped = false, dialog;
 function dismiss() { if (dialog) { dialog.close(); dialog.remove(); dialog = undefined; } }
 function notice(message, expired = false) {
  if (!dialog) {
   dialog = document.createElement('dialog');
   dialog.setAttribute('aria-label', 'Muse 连接状态');
   Object.assign(dialog.style, { boxSizing: 'border-box', width: 'min(420px, calc(100vw - 32px))', padding: '28px', border: '1px solid var(--dsw-alias-border-l3,#ddd)', borderRadius: 'var(--dsw-radius-lg,18px)', color: 'var(--dsw-alias-label-primary,#191919)', background: 'var(--dsw-alias-bg-base,#fff)', font: '16px system-ui, sans-serif' });
   const title = document.createElement('h2');
   title.style.fontWeight = '500'; title.style.fontSize = '20px'; title.style.marginTop = '0';
   const detail = document.createElement('p'); detail.setAttribute('role', 'status'); detail.style.lineHeight = '1.7';
   const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = '重新连接';
   Object.assign(retry.style, { marginRight: '16px', padding: '10px 16px', borderRadius: '8px', border: '1px solid #222', background: '#222', color: '#fff', font: 'inherit' });
   retry.addEventListener('click', () => { void check(); });
   const login = document.createElement('a'); login.href = '/login'; login.textContent = '重新登录'; login.hidden = true; login.style.color = 'inherit'; login.style.marginRight = '16px';
   dialog.append(title, detail, retry, login,switchLink());
   dialog.addEventListener('cancel', event => event.preventDefault());
   document.body.append(dialog); dialog.showModal();
  }
  dialog.children[0].textContent = message;
  dialog.children[1].textContent = expired ? '登录已失效，请重新登录。未发送的内容仍保留在当前页面。' : `请在 ${computerName} 上打开 Muse，并登录同一账号。此页面会等待这台电脑，未发送的内容仍保留。`;
  dialog.children[2].hidden = expired; dialog.children[3].hidden = !expired;
 }
 async function check() {
  if (stopped || pending || document.hidden) return;
  const controller = new AbortController(); pending = controller;
  const deadline = setTimeout(() => controller.abort(), 10000);
  try {
   const response = await fetch(new URL('api/desktop/status',base), { cache: 'no-store', redirect: 'manual', signal: controller.signal });
   if (stopped) return;
   if (response.type === 'opaqueredirect' || response.status === 401 || (response.status >= 300 && response.status < 400)) { notice('Muse 登录已失效', true); return; }
   if (!response.ok) throw new Error('Desktop status unavailable');
   const status = await response.json();
   if (stopped) return;
   if (status.state === 'online') dismiss();
   else if (status.state === 'offline') notice('您的电脑上的 Muse 未启动');
   else throw new Error('Invalid desktop status');
  } catch (error) { if (!stopped) notice('暂时无法连接 Muse，正在重试'); }
  finally { clearTimeout(deadline); if (pending === controller) pending = undefined; }
 }
 function start() { stopped = false; clearInterval(timer); timer = setInterval(() => { void check(); }, 5000); void check(); }
 document.addEventListener('visibilitychange', () => { if (!document.hidden) void check(); });
 window.addEventListener('focus', () => { void check(); });
 window.addEventListener('pagehide', () => { stopped = true; clearInterval(timer); pending?.abort(); });
 window.addEventListener('pageshow', event => { if (event.persisted) start(); });
 start();
})();
