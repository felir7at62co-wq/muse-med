/** Feedback inbox and its administrator controls share one responsive page. */
const escape=value=>String(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));

/** Render the authenticated page; feedback content is loaded as text by the client.
 * @param {object} account Authenticated account and administrator flag.
 * @param {string} environment Deployment environment displayed beside the account.
 * @returns {string} HTML with a private submission form and administrator-only controls.
 */
export function feedbackPage(account,environment){
 return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>意见箱 · MUSE</title><link rel="icon" href="/favicon.ico"><link rel="stylesheet" href="/feedback/style.css"><script src="/feedback/client.js" defer></script></head>
<body class="site-body page-feedback feedback-app" data-admin="${account.admin?'true':'false'}">
<a class="skip-link" href="#main-content">跳到意见列表</a>
<header class="site-topbar feedback-header"><div class="site-topbar-inner"><a class="site-brand" href="/workbench" aria-label="Muse 首页"><span class="site-brand-mark" aria-hidden="true"><svg viewBox="0 0 100 100"><path fill="currentColor" d="M40.1 4.4l1.5-.4 1.9.1 5.2 1.1 1.9.9 13.2 14.9 17.1-.8 5.2 1.1 1.8.9 1.7 1.6.7 2.4-.4 1.9-9.7 23.6 5.6 23.7.1 1.9-.6 1.4-2.1 1.8-2.3.5-19.9-1.8-16.6 15.5-1.9 1-1.9.3-7-1.5-2.6-2.1-.9-2.4-2.8-24.1-16-13.6-1.1-1.5-.5-1.9.4-1.9 1.2-1.5 18.9-13.6 7.1-24.6 1-1.7z"/><g fill="#fff" transform="rotate(-10 60 51)"><rect x="50" y="44" width="7" height="19" rx="3.5"/><rect x="62" y="40" width="7" height="19" rx="3.5"/></g></svg></span><span>Muse<span class="site-brand-caption">创作工作台</span></span></a><nav class="site-navigation" aria-label="主导航"><a href="/workbench">工作台</a><a href="/computers">我的电脑</a><a href="/feedback" aria-current="page">意见箱</a><a href="/data/">数据站</a>${account.admin?'<a href="/admin">用户管理</a><a href="/admin/usage">Token 用量</a>':''}<a class="site-identity" href="/account">${escape(account.username)}${environment==='development'?' · 开发版':''}</a></nav></div></header>
<main id="main-content" class="site-main feedback-shell">
<h1 class="page-heading">意见箱</h1>
<form class="feedback-compose" id="feedback-form" method="post">
<label for="body">写意见</label>
<textarea id="body" name="body" maxlength="8000" rows="3" placeholder="说说你遇到的问题，或想改进的地方" aria-describedby="feedback-privacy" required></textarea>
<div class="compose-actions"><div class="compose-attachments"><label class="attachment-picker">添加截图<input id="attachments" name="attachments" type="file" accept="image/png,image/jpeg,image/webp" aria-describedby="feedback-privacy" multiple></label><span id="attachment-summary" role="status" hidden></span><button class="quiet" id="clear-attachments" type="button" hidden>清除</button></div><button class="button-primary" id="submit" type="submit" disabled>发送意见</button></div>
<p class="privacy" id="feedback-privacy">仅你和管理员可见。请勿填写密码、API Key 或无关私人资料。</p>
<p id="form-status" role="status" aria-live="polite"></p>
</form>
<section class="records" aria-labelledby="records-heading">
<div class="list-heading"><h2 id="records-heading" tabindex="-1">${account.admin?'意见':'我的意见'}</h2>${account.admin?'<a class="export" href="/api/muse.feedback/export" download="muse-feedback.json">导出记录 <span aria-hidden="true">↓</span></a>':''}</div>
<div class="filters"><div class="status-filters" role="group" aria-label="按处理状态筛选"><button type="button" data-feedback-filter="unresolved" aria-pressed="true">待解决</button><button type="button" data-feedback-filter="resolved" aria-pressed="false">已解决</button><button type="button" data-feedback-filter="closed" aria-pressed="false">已关闭</button></div><button class="quiet" id="refresh" type="button" aria-label="刷新意见"><span aria-hidden="true">↻</span> 刷新</button></div>
<p id="list-status" class="list-status" role="status" aria-live="polite"></p><div id="feedback-list" class="feedback-list"></div><button class="load-more" id="more" type="button" hidden>加载更多</button></section>
</main>
</body></html>`;
}
