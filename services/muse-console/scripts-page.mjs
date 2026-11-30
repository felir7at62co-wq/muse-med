/** Console shell for read-only finalized scripts from Workshop. */
import {escape} from './html.mjs';

/** Layout shared by the library list and the script reader. */
export const scriptsStyle = `
.script-library{display:grid;grid-template-columns:minmax(0,1fr);gap:16px;min-width:0}
.script-library [hidden]{display:none}
.script-library :is(h2,h3){margin:0;overflow-wrap:anywhere}
.script-library h2{font-size:19px;line-height:1.5}
.script-library h3{font-size:15px;line-height:1.5}
.script-filter{display:flex;align-items:end;flex-wrap:wrap;gap:10px}
.script-field{display:grid;gap:4px;color:var(--ink2)}
.script-field select,.script-field input[type=search]{max-width:100%;min-width:0;color:var(--ink);font:inherit}
.script-field input[type=search]{width:240px;height:34px;padding:0 10px;border:1px solid var(--line2);border-radius:10px;background:var(--card)}
.script-mine{display:flex;gap:6px;align-items:center;min-height:34px;color:var(--ink2)}
.script-mine input{accent-color:var(--accent)}
.script-table-scroll{overflow-x:auto}
.script-table{width:100%;min-width:590px;border-collapse:collapse;text-align:left}
.script-table :is(th,td){padding:11px 14px;border-bottom:1px solid var(--line)}
.script-table th{color:var(--ink2);font-weight:500}
.script-table tbody tr:last-child td{border-bottom:0}
.script-table td:first-child{width:43%;min-width:220px}
.script-title-link{font-weight:600;color:var(--ink);overflow-wrap:anywhere;text-underline-offset:3px}
.script-title-link:hover{color:var(--accent)}
.script-origin{margin:3px 0 0;overflow-wrap:anywhere}
.script-result,.script-paging,.script-version-form,.script-version-actions,.script-episode-controls{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.script-paging,.script-episode-controls{justify-content:space-between}
.script-library .script-status{font-size:13px;color:var(--ink2);margin:0}
.script-library .btn:disabled{cursor:default;opacity:.5}
.script-reading{display:grid;gap:14px;min-width:0;max-width:960px}
.script-meta{display:flex;gap:7px 14px;flex-wrap:wrap;overflow-wrap:anywhere;margin:0;color:var(--ink2)}
.script-project-link{color:var(--accent);text-underline-offset:3px}
.script-episodes{display:grid;gap:12px;padding:16px}
.script-episode-nav{display:flex;gap:6px;flex-wrap:wrap}
.script-episode-text{margin:0;max-width:74ch;line-height:1.85;font-size:15px;white-space:pre-wrap;overflow-wrap:anywhere}
.script-episode-select{width:min(260px,100%)}
@media(max-width:560px){.script-field:has(input[type=search]){width:100%}.script-field input[type=search]{width:100%}.script-episodes{padding:12px}.script-episode-controls{align-items:start}}
`;

/**
 * Render the controls and loading state for the authenticated Workshop reader.
 * @param {{base:string,canCreateTasks?:boolean}} data Console route prefix and schedule creation permission.
 * @returns {string} HTML to place in the console layout.
 */
export function scriptsBody({base, canCreateTasks}) {
  const path = escape(base + '/scripts');
  const taskCreate = canCreateTasks ? ` data-library-task-create="${escape(base + '/tasks')}"` : '';
  return `<section class="script-library" data-script-library data-library-path="${path}" data-library-project-path="${escape(base + '/projects')}"${taskCreate}>
<header class="head"><h1>剧本库</h1></header>
<form class="script-filter" data-library-filter method="get" action="${path}" hidden>
<label class="script-field">剧名或原剧名<input name="q" type="search" maxlength="100"></label>
<label class="script-field">制作状态<select name="status"><option value="">全部</option><option value="waiting">待选用</option><option value="picked">已选用</option><option value="in_production">制作中</option></select></label>
<label class="script-mine"><input type="checkbox" name="mine" value="true">只看我的</label>
<button class="btn" type="submit">搜索</button>
</form>
<p class="script-status" data-library-status role="status">正在加载剧本库…</p>
<div class="script-result" data-library-actions hidden></div>
<div data-library-content></div>
</section>`;
}
