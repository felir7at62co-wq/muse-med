/** Feedback inbox and its administrator controls share one responsive page. */
import {siteNavigation} from './site-shell.mjs';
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
${siteNavigation({active:'feedback',username:account.username+(environment==='development'?' · 开发版':''),admin:account.admin===true})}
<main id="main-content" class="site-main feedback-shell">
<h1 class="page-heading">意见箱</h1>
<form class="feedback-compose" id="feedback-form" method="post">
<label for="body">写意见</label>
<textarea id="body" name="body" maxlength="8000" rows="3" placeholder="说说你遇到的问题，或想改进的地方" aria-describedby="feedback-privacy" required></textarea>
<div class="compose-actions"><div class="compose-attachments"><label class="attachment-picker">添加文件<input id="attachments" name="attachments" type="file" aria-describedby="feedback-privacy" multiple></label><span id="attachment-summary" role="status" hidden></span><button class="quiet" id="clear-attachments" type="button" aria-label="清除已选附件" hidden>清除</button></div><button class="button-primary" id="submit" type="submit" disabled>发送意见</button></div>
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
