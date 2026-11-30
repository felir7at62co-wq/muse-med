/** Console page shell for viewer-scoped Jingliu projects. */
import { escape } from './html.mjs';

/**
 * Render the shell before project data is read with the browser's Muse session.
 * @param {{base:string,deliveryEnabled?:boolean}} page Console base path and whether this viewer can edit delivery.
 * @returns {string} Body for the shared console layout.
 */
export function projectsBody({ base, deliveryEnabled }) {
 const path = escape(base + '/projects');
 const delivery = deliveryEnabled ? ` data-delivery-api="${escape(base + '/api/projects')}" data-tasks-path="${escape(base + '/tasks')}"` : '';
 return `<section class="project-browser" data-project-browser data-project-path="${path}"${delivery} aria-busy="true">
  <header class="head"><h1 data-project-heading>制作项目</h1></header>
  <p class="card project-state" role="status" data-project-status>正在读取镜流项目…</p>
  <div class="project-content" data-project-content hidden></div>
  <noscript><p class="card project-state">请启用 JavaScript 以查看制作项目。</p></noscript>
 </section>`;
}

/** Styles for the project catalog, episode breakdown and asset gallery. */
export const projectsStyle = `
.project-browser,.project-content{display:grid;gap:16px;min-width:0}.project-content[hidden],.project-state[hidden]{display:none}
.project-browser h1{overflow-wrap:anywhere}.project-browser h2{font-size:15px;margin:0;font-weight:600}
.project-state,.project-empty{padding:18px;margin:0;color:var(--ink2)}.project-state a{margin-left:8px;color:var(--accent)}
.project-filter input{min-height:34px;min-width:0;width:min(210px,100%);padding:6px 10px;border:.5px solid var(--line2);border-radius:9px;background:var(--card);color:var(--ink);font:inherit}
.project-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,250px),1fr));gap:12px}
.project-card{display:grid;align-content:start;gap:9px;padding:14px;text-decoration:none;min-width:0;overflow-wrap:anywhere}
.project-card:hover{border-color:var(--accent);background:color-mix(in srgb,var(--card) 96%,var(--accent))}
.project-card>strong{font-size:15px;font-weight:600;line-height:1.4}.project-card .note{line-height:1.55}
.project-cover{display:block;margin-bottom:2px;width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:8px;background:var(--hover)}
.project-meta{display:flex;align-items:center;flex-wrap:wrap;gap:6px 10px}.project-meta strong{font-weight:600}
.project-track{width:100%;height:6px;appearance:none;border:0;border-radius:8px;overflow:hidden;background:var(--hover);accent-color:var(--accent)}
.project-track::-webkit-progress-bar{background:var(--hover)}.project-track::-webkit-progress-value{background:var(--accent)}.project-track::-moz-progress-bar{background:var(--accent)}
.project-back{font-size:12px;color:var(--ink2);text-decoration:none}.project-back:hover{color:var(--accent);text-decoration:underline}
.project-header{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.project-totals.stats{grid-template-columns:repeat(3,minmax(0,1fr))}.project-totals .sv{white-space:normal}
.project-section{display:grid;gap:8px;min-width:0}.project-episode{padding:0 14px;min-width:0}
.project-delivery{padding:14px}.project-delivery select{min-width:0;max-width:100%}
.project-delivery .note{margin:0}.project-delivery .btn:disabled{opacity:.6;cursor:default}
.project-episode summary{min-height:46px;padding:12px 0;cursor:pointer;overflow-wrap:anywhere}
.project-episode summary strong{font-weight:600;margin-left:4px}.project-episode summary span{display:inline-block;margin-left:10px;color:var(--ink2);font-size:12px}
.project-shots{margin:0;padding:0;list-style:none}.project-shots li{border-top:.5px solid var(--line);padding:9px 1px;display:flex;align-items:center;flex-wrap:wrap;gap:5px 10px}
.project-shot-done{color:var(--green)}.project-shot-failed{color:var(--danger)}
.project-asset-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,160px),1fr));gap:9px}
.project-asset{display:flex;flex-direction:column;gap:6px;min-width:0;padding:10px;overflow-wrap:anywhere}
.project-asset strong{font-weight:600}.project-asset img{width:100%;aspect-ratio:4/3;object-fit:contain;background:var(--hover);border-radius:7px}
@media(max-width:760px){.stats.project-totals .stat:first-child{grid-column:auto}.project-totals .stat{padding:12px 10px}.project-totals .sv{font-size:18px}}
`;
