/** Shared document and navigation for the account website; caller-owned content stays escaped by its renderer. */
const escape=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
// The formal Muse spider, a byte copy of apps/web/public/muse-med-logo.png served at /assets/muse-logo.png; never redrawn
// or recoloured. The console (/console) shows the same image.
const mark='<img class="site-brand-mark" src="/assets/muse-logo.png" alt="" width="22" height="22">';

/** Render navigation without advertising administrator operations to ordinary users.
 * @param {object} options Known page identifier, account label and administrator visibility.
 * @returns {string} Escaped same-origin navigation HTML.
 */
export function siteNavigation({active='',username='',admin=false,auth=false}={}){
 // The same structure as the console: the console itself, the computers to operate remotely, the data station until it
 // joins the console, and account management for administrators. Usage, records and feedback live in the console.
 const links=[['console','/console/','管理台'],['computers','/computers','我的电脑'],['data','/data/','数据站'],...(admin?[['users','/admin','用户管理']]:[])];
 return `<header class="site-topbar${auth?' site-topbar-auth':''}"><div class="site-topbar-inner"><a class="site-brand" href="${auth?'/login':'/console/'}" aria-label="Muse 首页">${mark}<span>Muse</span></a>${auth?'<span class="site-auth-caption">让灵感成形，让故事发生</span>':`<nav class="site-navigation" aria-label="主导航">${links.map(([id,href,label])=>`<a href="${href}"${active===id?' aria-current="page"':''}>${label}</a>`).join('')}<a class="site-identity" href="/account"${active==='account'?' aria-current="page"':''}>${escape(username||'我的账户')}</a></nav>`}</div></header>`;
}

/** Wrap already escaped page content in the website's shared shell and same-origin assets.
 * @param {object} options Page title, escaped content, presentation classes and existing asset URLs.
 * @returns {string} Complete HTML document without inline executable code.
 */
export function renderSitePage({title,body,auth=false,active='',admin=false,username='',mainClass='',mainAttributes='',styles=[],scripts=[],afterMain='',bodyAttributes=''}={}){
 return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><link rel="icon" href="/favicon.ico"><title>${escape(title)} · Muse</title>${styles.map(href=>`<link rel="stylesheet" href="${escape(href)}">`).join('')}<link rel="stylesheet" href="/assets/site-shell.css">${scripts.map(src=>`<script src="${escape(src)}" defer></script>`).join('')}</head><body class="site-body page-${escape(active||'account')}${auth?' site-auth':''}" ${bodyAttributes}><a class="site-skip" href="#main-content">跳到主要内容</a>${siteNavigation({active,username,admin,auth})}<main id="main-content" class="site-main ${auth?'auth ':''}${escape(mainClass)}" ${mainAttributes}>${body}</main>${afterMain}</body></html>`;
}
