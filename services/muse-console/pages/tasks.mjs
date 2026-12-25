/**
 * The task table (owner 12-11): one table, one row per drama, one column per field, edited a cell at a time. The page is
 * rendered on the server; `assets/task-table.js` edits a cell in place and shows each change with 撤销. Without script,
 * a row's ⋯ opens the whole row in a window (展开这一行), and the toolbar's menus, the record and deleting still work.
 */
import {escape,number,tint,initial,seg,icon,ICONS} from '../html.mjs';
import {TAG_SETS,TAG_COLORS,STAGES,FIELDS,todayOf,addDays,mondayOf,weekName} from '../tasks.mjs';
import {TASK_GROUPINGS,TASK_SORTS,DEFAULT_TASK_GROUPING,groupTaskRows,sortTaskRows,taskDueState} from '../task-presentation.mjs';
import {highlightTaskText,taskSearchMatch} from '../task-search.mjs';

/** Extra classes for this page. */
export const TASKS_CSS=`:root{--task-stage-queued:var(--line2);--task-stage-script:#9db0ff;--task-stage-assets:#5570e8;--task-stage-video:#3349b8;--task-stage-delivered:var(--green)}
@media (prefers-color-scheme:dark){:root{--task-stage-script:#8398ee;--task-stage-assets:#6e8bff;--task-stage-video:#a5b6ff}}
.s0{--c:var(--task-stage-queued)}.s1{--c:var(--task-stage-script)}.s2{--c:var(--task-stage-assets)}.s3{--c:var(--task-stage-video)}.s4{--c:var(--task-stage-delivered)}
.stg{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}.stg i{width:8px;height:8px;border-radius:50%;background:var(--c);flex:none}.stg small{font-size:12px;color:var(--ink2);font-variant-numeric:tabular-nums}
.chipd{display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:999px;font-size:11px;font-weight:500;white-space:nowrap;font-variant-numeric:tabular-nums;background:var(--tag);color:var(--ink2)}
.chipd.bad{background:color-mix(in srgb,var(--danger) 13%,transparent);color:var(--danger)}.chipd.warn{background:color-mix(in srgb,var(--amber) 16%,transparent);color:var(--amber)}
.ppl1{display:inline-flex;align-items:center;gap:4px;width:fit-content;max-width:100%;min-width:0;min-height:24px;padding:2px 7px 2px 3px;border-radius:999px;background:var(--hover);line-height:1.3}.ppl1 span:not(.av){overflow-wrap:anywhere}.ppl1 .av{flex:none}
.task-crew{display:flex;align-items:center;flex-wrap:wrap;gap:4px;min-width:0}.hitrow:target{box-shadow:inset 3px 0 var(--accent)}.task-title{text-decoration:none}.task-title:hover{text-decoration:underline;text-underline-offset:2px}
[data-task-workspace] mark{border-radius:2px;background:color-mix(in srgb,var(--accent) 18%,var(--card));color:inherit}
.btn.go{background:#3f5ff0;color:#fff}.btn.go:hover{background:#3553d8}.btn.sm{height:28px;padding:0 12px;font-size:12px}.btn.ghost{background:none;color:var(--ink2);padding:0 10px}.btn.ghost.danger{color:var(--danger)}.btn.dark{background:var(--ink);color:var(--main)}.btn.bad{background:var(--danger);color:#fff}.btn.add{background:var(--soft);color:var(--accent)}
.ib{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:50%;border:0;background:var(--hover);color:var(--ink);cursor:pointer;font:inherit;text-decoration:none}.ib.sm{width:28px;height:28px;background:none;color:var(--ink2)}.ib.sm:hover{background:var(--active);color:var(--ink)}.ib:disabled{opacity:.35;cursor:default}
body:has(.task-overlay){overflow:hidden}
.task-overlay{position:fixed;inset:0;z-index:20;display:grid;place-items:center;padding:12px}
.shut{position:absolute;inset:0;background:rgba(18,23,39,.28);cursor:default}
dialog.pop{position:relative;margin:0;width:min(640px,100%);min-width:0;max-height:min(720px,calc(100dvh - 24px));overflow:auto;overscroll-behavior:contain;padding:12px 16px 16px;display:flex;flex-direction:column;gap:10px;border-radius:14px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);box-shadow:0 14px 36px rgba(20,20,20,.16),0 2px 6px rgba(20,20,20,.06)}
dialog.pop:modal{position:fixed;margin:auto}dialog.pop::backdrop{background:transparent}
.task-script{display:flex;flex-basis:100%;align-items:center;flex-wrap:wrap;gap:6px 12px}.task-script a{overflow-wrap:anywhere}.task-script a:first-child{color:var(--accent)}
@media (prefers-color-scheme:dark){dialog.pop{box-shadow:0 14px 36px rgba(0,0,0,.5),0 2px 6px rgba(0,0,0,.3)}}
.ph{display:flex;align-items:center;gap:8px;position:sticky;top:-12px;margin:-12px -16px 0;padding:12px 12px 8px 16px;background:var(--card);border-bottom:1px solid var(--line);z-index:1}.ph b{font-size:15px;line-height:1.4;overflow-wrap:anywhere}.ph>a{flex:none}
.pop form{display:flex;flex-direction:column;gap:10px;margin:0}
.ar{display:grid;grid-template-columns:56px minmax(0,1fr);gap:10px;align-items:start}.ar>span:first-child{font-size:12px;line-height:32px;color:var(--ink2)}
.ar input[type=text],.ar input[type=date],.ar input[type=number],.ar select{height:32px;padding:0 10px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit;min-width:0}
.ins{display:flex;gap:8px;flex-wrap:wrap}.ins input[type=text]{flex:1 1 160px}.ins label{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--ink2)}
.picks{display:flex;gap:6px;flex-wrap:wrap}.picks label{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px 0 4px;border-radius:999px;background:var(--hover);color:var(--ink2);font-size:12px;cursor:pointer;white-space:nowrap}
.picks label.np{padding-left:12px}.picks input{position:absolute;opacity:0;pointer-events:none}.picks label:has(input:checked){background:var(--thumb);box-shadow:var(--thumb-shadow);color:var(--ink);font-weight:500}
.picks label:has(input:focus-visible){outline:2px solid var(--accent)}.picks .av{width:22px;height:22px;font-size:10px}.picks .tg{margin-left:4px}
.picks label.tagp{padding-left:4px}.picks label.tagp:has(input:checked) .tg{box-shadow:0 0 0 1.5px var(--tc)}
.newtag{display:flex;gap:6px;align-items:center;margin-top:6px}.newtag input[type=text]{height:28px!important;flex:0 1 140px}
.pf{display:flex;justify-content:space-between;align-items:center;gap:8px;padding-top:8px;border-top:.5px solid var(--line);margin-top:2px}.pf form{flex-direction:row;gap:8px}
.notice{margin:0;padding:8px 12px;border-radius:10px;background:color-mix(in srgb,var(--amber) 14%,transparent);color:var(--ink);font-size:12px}
.notice.gone{display:flex;align-items:center;gap:10px;background:var(--head)}.notice.gone form{margin:0}
.wr{display:grid;grid-template-columns:minmax(0,1fr) 360px;gap:16px;align-items:start}.wm{display:flex;flex-direction:column;gap:16px;min-width:0}
.rail{position:sticky;top:16px;max-height:calc(100vh - 32px);overflow:auto;display:flex;flex-direction:column}
.rh{display:flex;align-items:center;gap:8px;padding:10px 10px 10px 14px;border-bottom:.5px solid var(--line);position:sticky;top:0;background:var(--card);z-index:2}
.rf{display:flex;align-items:center;gap:8px;padding:12px 14px 4px;flex-wrap:wrap}.rf .seg{max-width:100%}.rf .seg a{max-width:150px;overflow:hidden;text-overflow:ellipsis}
.hd{padding:14px 14px 2px;font-size:12px;color:var(--ink2);font-weight:500}
.he{display:flex;flex-direction:column;gap:6px;padding:10px 14px;border-top:.5px solid var(--line)}.hd+.he{border-top:0}.he.un .hc,.he.un .hx{opacity:.45}
.hh{display:flex;align-items:center;gap:8px;min-width:0}.hh b{font-weight:500;white-space:nowrap}.hh .tm{margin-left:auto;font-size:12px;white-space:nowrap}
.av.sys{background:var(--hover);color:var(--ink2)}.av.sys svg{width:11px;height:11px}
.hx{display:flex;align-items:center;gap:6px;min-width:0}.tgt{font-weight:500;color:var(--ink);text-decoration:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}.tgt:hover{text-decoration:underline;text-underline-offset:2px}.tgt.gone{text-decoration:line-through;color:var(--ink2)}
.hc{display:flex;flex-direction:column;gap:3px}.cl{display:grid;grid-template-columns:56px minmax(0,1fr);gap:8px;font-size:12px;line-height:20px}.cl>span:first-child{color:var(--ink2);white-space:nowrap}
.cv{display:flex;align-items:center;flex-wrap:wrap;gap:2px 6px;min-width:0;overflow-wrap:anywhere}.ar2{font-style:normal;color:var(--ink2)}.plus{color:var(--green)}.minus{color:var(--danger)}
.ha{display:flex;align-items:center;gap:2px;margin-left:-10px}.ha form{display:inline}
.pk{display:flex;flex-direction:column;gap:6px;padding:10px 12px;border-radius:10px;background:var(--hover)}.pk .rowb,.tdel .rowb{display:flex;align-items:center;gap:8px;margin-top:2px}.pk form{display:inline}
.tlist{display:flex;flex-direction:column;padding:6px 8px}
.trow{display:grid;grid-template-columns:22px minmax(0,1fr) auto 28px 28px 28px;gap:4px;align-items:center;padding:3px 4px;border-radius:10px}.trow:hover{background:var(--hover)}.trow form{display:contents}
.trow input[type=text]{height:30px;padding:0 8px;border-radius:8px;border:.5px solid transparent;background:none;color:var(--ink);font:inherit;min-width:0}.trow input[type=text]:hover{border-color:var(--line2)}.trow input[type=text]:focus{border-color:var(--accent);background:var(--card);outline:0}
.trow .tm{font-size:12px;padding:0 4px;white-space:nowrap}
.tdot{display:block;width:14px;height:14px;border-radius:4px;background:var(--tc);justify-self:center}
.swr{display:flex;gap:8px;padding:8px 2px;flex-wrap:wrap}.swr button,.swr label{width:22px;height:22px;border-radius:50%;border:0;background:var(--tc);cursor:pointer;padding:0;position:relative}.swr input{position:absolute;opacity:0}
.swr button[aria-pressed=true],.swr label:has(input:checked){box-shadow:0 0 0 2px var(--card),0 0 0 4px var(--tc)}
.tlist .swr{padding:2px 4px 8px 30px}
.tdel{display:flex;flex-direction:column;gap:8px;margin:2px 4px 8px 30px;padding:10px 12px;border-radius:10px;background:var(--hover);font-size:12px}
.tadd{display:flex;flex-direction:column;gap:4px;padding:10px 14px;border-top:.5px solid var(--line)}.tadd form{display:flex;flex-direction:column;gap:4px}.tadd .ins{display:flex;gap:8px;align-items:center}
.tadd input[type=text]{flex:1;height:32px;padding:0 10px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit;min-width:0}
.rfoot{padding:6px 8px 10px;border-top:.5px solid var(--line)}
.sf input{height:34px;padding:0 12px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit}
summary{list-style:none}summary::-webkit-details-marker{display:none}
.tt-top{display:flex;align-items:center;gap:10px;margin:0 0 12px}.tt-top h1{margin:0}
.tt-new{position:relative;display:inline-flex;align-items:stretch;border-radius:10px;background:var(--ink)}
.tt-new>a,.tt-new>details>summary{display:inline-flex;align-items:center;gap:6px;height:34px;color:var(--main);font-size:13px;font-weight:500;text-decoration:none;cursor:pointer}
.tt-new>a{padding:0 10px 0 12px;border-radius:10px 0 0 10px}.tt-new>details>summary{padding:0 9px;border-left:1px solid color-mix(in srgb,var(--main) 30%,transparent);border-radius:0 10px 10px 0}
.tt-new>a:hover,.tt-new>details>summary:hover{background:color-mix(in srgb,var(--main) 12%,transparent)}.tt-new .tt-pop{right:0;top:40px}
.tt-bar{display:flex;align-items:center;gap:6px;margin:0 0 10px}
.tt-tabs{display:flex;gap:2px;padding:3px;border-radius:10px;background:var(--hover);overflow-x:auto;scrollbar-width:none;min-width:0;flex:0 1 auto}
.tt-tabs a{display:inline-flex;align-items:center;height:26px;padding:0 12px;border-radius:7px;color:var(--ink2);font-size:13px;white-space:nowrap;text-decoration:none}
.tt-tabs a[aria-current]{background:var(--thumb);color:var(--ink);font-weight:600;box-shadow:var(--thumb-shadow)}.tt-tabs a.add{padding:0 8px}
.tt-q{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 10px;border-radius:8px;border:.5px solid var(--line2);color:var(--ink2);width:200px;background:var(--card);margin:0}
.tt-q input{border:0;outline:0;background:none;font:inherit;font-size:13px;width:100%;min-width:0;color:var(--ink)}
.tt-t{position:relative}.tt-t>summary,a.tt-t{display:inline-flex;align-items:center;gap:5px;height:30px;padding:0 10px;border-radius:8px;color:var(--ink2);font-size:13px;white-space:nowrap;cursor:pointer;text-decoration:none}
.tt-t>summary:hover,a.tt-t:hover,.tt-t[open]>summary{background:var(--hover);color:var(--ink)}
.tt-t.on>summary,a.tt-t.on{color:var(--accent);background:color-mix(in srgb,var(--accent) 10%,transparent)}.tt-t .tt-pop{right:0;top:36px}
.tt-pop{position:absolute;z-index:30;min-width:180px;padding:5px;border-radius:12px;background:var(--card);border:.5px solid var(--line2);box-shadow:0 10px 30px rgba(0,0,0,.14);font-size:13px;font-weight:400;color:var(--ink);text-align:left;white-space:nowrap}
.tt-pop.fixed{position:fixed;right:auto}.tt-pop form{margin:0}
.tt-pop .po{display:flex;align-items:center;gap:8px;width:100%;min-height:32px;padding:0 8px;border:0;border-radius:8px;background:none;color:inherit;font:inherit;text-decoration:none;text-align:left;cursor:pointer;box-sizing:border-box}
.tt-pop .po:hover,.tt-pop .po:focus-visible,.tt-pop .po.hi{background:var(--hover);outline:0}.tt-pop .po.dz{color:var(--danger)}
.tt-pop .po .ck{width:14px;flex:none;display:inline-flex}.tt-pop .po small{margin-left:auto;padding-left:12px;color:var(--ink2);font-size:12px}
.tt-pop .po.cl{color:var(--ink2);border-top:.5px solid var(--line);border-radius:0 0 8px 8px;margin-top:4px}
.tt-filter{padding:6px;width:230px}.tt-filter form{display:flex;flex-direction:column;gap:8px}.tt-filter select{height:32px;width:100%;padding:0 8px;border-radius:8px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit}
.tt-filter .rowb{display:flex;gap:8px;justify-content:flex-end}
.tt-wrap{overflow:auto;max-height:max(320px,calc(100dvh - 190px));border:.5px solid var(--line2);border-radius:12px;background:var(--card);overscroll-behavior-x:contain}
.tt{border-collapse:separate;border-spacing:0;font-size:13px;width:max-content;min-width:100%}
.tt th,.tt td{height:38px;padding:0 10px;border-bottom:.5px solid var(--line);border-right:.5px solid var(--line);white-space:nowrap;text-align:left;max-width:220px;overflow:hidden;text-overflow:ellipsis;position:relative;background:var(--card);box-sizing:border-box}
.tt thead th{height:34px;background:var(--side);color:var(--ink2);font-weight:500;font-size:12px;position:sticky;top:0;z-index:2}
.tt td.sys{background:color-mix(in srgb,var(--side) 55%,var(--card));color:var(--ink2)}.tt td.sys a{color:var(--link)}
.tt .n{width:44px;min-width:44px;max-width:44px;text-align:center;color:var(--ink2);font-size:12px;position:sticky;left:0;z-index:1;padding:0;overflow:visible;font-variant-numeric:tabular-nums}
.tt .c-title{position:sticky;left:44px;z-index:1;min-width:200px;max-width:240px;font-weight:500;box-shadow:inset -1px 0 0 var(--line2)}
.tt thead .n,.tt thead .c-title{z-index:4}
.tt tbody tr:hover>td{background:color-mix(in srgb,var(--hover) 55%,var(--card))}
.tt tbody tr:hover>td.sys{background:color-mix(in srgb,var(--side) 70%,var(--hover))}
.tt tr.lit>td{background:color-mix(in srgb,var(--accent) 9%,var(--card))}
.tt td[data-f]{cursor:pointer}.tt td[data-f]:hover{box-shadow:inset 0 0 0 1px var(--line2)}
.tt td:focus{outline:0;box-shadow:inset 0 0 0 2px var(--accent)}
.tt td.ed{overflow:visible;box-shadow:inset 0 0 0 2px var(--accent);z-index:3}.tt td.ed>input{position:absolute;inset:2px;width:calc(100% - 4px);height:calc(100% - 4px);border:0;outline:0;background:var(--card);color:var(--ink);font:inherit;padding:0 8px;box-sizing:border-box}
.tt td.busy{opacity:.5}
.tt .rm{position:absolute;inset:0;display:flex;align-items:center;justify-content:center}
.tt .rm>summary{display:inline-flex;align-items:center;justify-content:center;width:26px;height:24px;border-radius:6px;color:var(--ink);cursor:pointer;opacity:0}
.tt tr:hover .rm>summary,.tt .rm[open]>summary,.tt .rm>summary:focus-visible{opacity:1;background:var(--hover)}.tt tr:hover .no,.tt tr:has(.rm[open]) .no{visibility:hidden}
.tt .rm .tt-pop{left:30px;top:6px}.tt td.n:has(.rm[open]){z-index:8}
.tt tr.gh th{height:34px;padding:0;background:var(--side);color:var(--ink);font-weight:600;font-size:12px;text-align:left}
.tt tr.gh th>span{position:sticky;left:0;display:inline-flex;align-items:center;gap:8px;padding:0 12px}.tt tr.gh small{font-weight:400;color:var(--ink2)}
.tt .tp{display:inline-flex;align-items:center;gap:5px;margin-right:8px}.tt .tp .av{width:20px;height:20px;font-size:10px}
.tt .tg{margin-right:4px}.tt .stg small{margin-left:2px}
.tl{display:inline-flex;align-items:center;gap:4px;color:var(--link);text-decoration:none;max-width:100%}.tl:hover{text-decoration:underline;text-underline-offset:2px}
.tl>span{overflow:hidden;text-overflow:ellipsis}.tl svg{flex:none}
.tb{display:inline-flex;align-items:center;gap:3px;height:24px;padding:0 8px 0 6px;border-radius:6px;border:1px dashed var(--line2);background:none;color:var(--ink2);font:inherit;font-size:12px;cursor:pointer}.tb:hover{color:var(--ink);border-color:var(--ink2)}
.tt form.pj{display:inline;margin:0}
.tt .late{color:var(--danger);font-weight:600}.tt .num{text-align:right;font-variant-numeric:tabular-nums}
.tt-foot{margin:8px 2px 0;font-size:12px;color:var(--ink2)}
.tt-toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);display:flex;align-items:center;gap:14px;max-width:calc(100vw - 32px);padding:10px 12px 10px 16px;border-radius:12px;background:var(--ink);color:var(--main);font-size:13px;box-shadow:0 10px 30px rgba(0,0,0,.2);z-index:60}
.tt-toast[hidden]{display:none}.tt-toast button{all:unset;cursor:pointer;font-weight:600;color:#9db4ff}.tt-toast span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tt-pick{position:fixed;z-index:50;width:240px;max-height:min(340px,calc(100dvh - 24px));overflow:auto}
.tt-pick .ps{display:flex;align-items:center;gap:6px;height:30px;padding:0 8px;margin-bottom:4px;border-radius:8px;border:.5px solid var(--line2);color:var(--ink2)}.tt-pick .ps input{border:0;outline:0;background:none;font:inherit;width:100%;min-width:0;color:var(--ink)}
.tt-pick .po .av{width:20px;height:20px;font-size:10px}.tt-pick .po span.t{overflow:hidden;text-overflow:ellipsis}
.tt-pick .note{padding:6px 8px}
@media (max-width:1100px){.wr{grid-template-columns:minmax(0,1fr) 320px}}
@media (max-width:760px){.wr{grid-template-columns:1fr}.rail{position:static;max-height:none;order:-1}.task-overlay{place-items:end center;padding:0}dialog.pop{width:100%;max-height:calc(100dvh - 16px);border-radius:16px 16px 0 0;border-width:.5px 0 0;padding-bottom:max(16px,env(safe-area-inset-bottom))}
.ar{grid-template-columns:1fr}.tt-bar{flex-wrap:wrap;gap:2px}.tt-tabs{flex:1 1 100%;margin-bottom:4px}.tt-q{flex:1;width:auto}.tt-t>summary,a.tt-t{padding:0 8px}.tt-t>summary span,a.tt-t span,.tt-new>a span{display:none}
.tt .c-title{min-width:132px;max-width:132px}.tt th,.tt td{max-width:160px}.tt-wrap{max-height:calc(100dvh - 210px)}}`;


const GLYPH={clock:'<circle cx="8" cy="8" r="5.8"></circle><path d="M8 4.8V8l2.2 1.6"></path>',plus:'<path d="M8 3v10M3 8h10"></path>',pen:'<path d="M10.5 3.2l2.3 2.3L6 12.3l-3 .7.7-3z"></path>',
 close:'<path d="M4 4l8 8M12 4l-8 8"></path>',trash:'<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 9h5.8l.6-9"></path>',up:'<path d="M4 9.5 8 5.5 12 9.5"></path>',down:'<path d="M4 6.5 8 10.5 12 6.5"></path>',
 doc:'<path d="M4 2.5h5.5L12 5v8.5H4z"></path><path d="M9.5 2.5V5H12"></path>',more:'<circle cx="4" cy="8" r=".9"></circle><circle cx="8" cy="8" r=".9"></circle><circle cx="12" cy="8" r=".9"></circle>',
 expand:'<path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9"></path>',arrow:'<path d="M6 4h6v6M12 4l-7.5 7.5"></path>',check:'<path d="m3.5 8.5 3 3 6-6.5"></path>',
 filter:'<path d="M2.5 3.5h11l-4.2 5v4l-2.6 1.2V8.5z"></path>',group:'<rect x="2.5" y="2.5" width="11" height="4" rx="1"></rect><rect x="2.5" y="9.5" width="11" height="4" rx="1"></rect>',
 sort:'<path d="M5 3v10M2.5 10.5 5 13l2.5-2.5M11 13V3M8.5 5.5 11 3l2.5 2.5"></path>',search:'<circle cx="7" cy="7" r="4.2"></circle><path d="m10.2 10.2 3.3 3.3"></path>',back:'<path d="M9.5 4 5.5 8l4 4"></path>'};
const COLOR_NAMES={gray:'灰',blue:'蓝',teal:'青',green:'绿',olive:'橄榄',orange:'橙',red:'红',rose:'玫红'};
const hidden=(name,value)=>`<input type="hidden" name="${escape(name)}" value="${escape(value??'')}">`;
const av=(id,nameOf,cls='')=>`<span class="av${cls?' '+cls:''}" style="background:${tint(id)}" aria-hidden="true">${escape(initial(nameOf(id)))}</span>`;
const md=date=>date?Number(date.slice(5,7))+'-'+date.slice(8,10).replace(/^0/,''):'';
const stagePill=stage=>`<span class="stg s${stage.i}"><i></i>${STAGES[stage.i]}${stage.total?`<small>${number(stage.done??0)}/${number(stage.total)}</small>`:''}</span>`;

/**
 * The table's columns: the Feishu sheet's order, 项目 after 进度, and the fields the sheet lacks last. `edit` is how a
 * cell is changed (none for what the system works out: 进度 takes only 交付, ticked by a person); `sys` cells are shaded.
 */
export const TASK_COLUMNS=Object.freeze([
 {key:'title',label:'剧名',edit:'text'},{key:'stage',label:'进度',edit:'delivered',sys:true},{key:'project',label:'项目'},
 {key:'rename',label:'审核改名',edit:'text'},{key:'novel',label:'原剧参考',edit:'text'},{key:'rights',label:'小说版权',edit:'tags'},
 {key:'week',label:'制作周',edit:'week'},{key:'editor',label:'编辑',edit:'person'},{key:'script',label:'剧本',edit:'script'},
 {key:'draft',label:'改剧本',sys:true},{key:'episodes',label:'剧集',edit:'number'},{key:'start',label:'开工',edit:'date'},
 {key:'due',label:'交付',edit:'date'},{key:'gens',label:'生成',edit:'people'},{key:'asset',label:'资产师',edit:'person'},
 {key:'group',label:'组别',edit:'group'},{key:'assets',label:'资产',sys:true},{key:'style',label:'风格',edit:'tag'},
 {key:'cost',label:'花费',sys:true},{key:'note',label:'备注',edit:'text'}].map(Object.freeze));

/**
 * The task table page.
 * @param {object} data Everything the page shows: `base`, `csrf`, `state` (filters, grouping, order and the open row, see
 *   server.mjs; `state.filter` is the shared people filter, filters.mjs), `rows` (visible tasks with `stage`, `facts` and
 *   `canAssign`, already narrowed to the filter's people), `tags`, `groups` (lead → name), `members` (lead → people),
 *   `nameOf`, `disabledOf`, `today`, `can` (create, tags, allGroups, scripts), `log` (the record column), `notice`, `form`
 *   (values to show again), `undo` (a deletion to offer back), `scripts` (titles a row may take).
 * @returns {string} Page body.
 */
export function tasksBody(data){
 const {base,state,rows,can,today}=data;
 const link=changes=>{const params=new URLSearchParams();for(const [key,value] of Object.entries({...state.link,...changes}))if(value!==null&&value!==undefined&&value!=='')params.set(key,String(value));const text=params.toString();return base+'/tasks'+(text?'?'+text:'');};
 const grouping=Object.hasOwn(TASK_GROUPINGS,state.grouping)?state.grouping:DEFAULT_TASK_GROUPING;
 const ctx={...data,link,grouping,dueOf:row=>taskDueState(row,today)};
 const shown=shownRows(ctx);
 const head=`<div class="tt-top"><h1>任务表</h1><span class="sp"></span>${can.create?newButton(ctx):''}</div>`;
 let form='';
 if(state.new&&can.create)form=newDialog(ctx);
 else if(state.open){const opened=shown.find(row=>row.task.id===state.open);if(opened)form=assignDialog(opened,ctx);}
 const overlay=form?`<div class="task-overlay">${form}</div>`:'';
 const notices=`${data.notice&&!state.open&&!state.new?`<p class="notice" role="status">${escape(data.notice)}</p>`:''}${data.undo&&!state.open?`<div class="notice gone" role="status"><span>${escape(data.undo.text)}</span><form method="post" action="${escape(base+'/tasks/undo')}">${hidden('csrf',data.csrf)}${hidden('batches',data.undo.batch)}${hidden('back',link({}))}<button class="btn ghost sm" type="submit">撤销</button></form></div>`:''}`;
 const workspace=`<div class="wm" data-task-workspace data-base="${escape(base)}" data-csrf="${escape(data.csrf)}" data-back="${escape(link({}))}">${toolbar(ctx)}${tableHtml(shown,ctx)}<p class="tt-foot">${state.q?'共找到 ':''}${number(shown.length)} 部</p></div>`;
 return `<style>${TASKS_CSS}</style>${head}${notices}${state.rail?`<div class="wr">${workspace}${rail(ctx)}</div>`:workspace}${overlay}<div class="tt-toast" role="status" aria-live="polite" data-task-toast hidden></div>${clientData(ctx,shown)}${data.newProject??''}`;
}

// The rows the table shows: a search looks across every 分表; otherwise the chosen 分表, then the 筛选 choices, in the
// chosen order.
function shownRows(ctx){
 const {state,rows,dueOf}=ctx;
 const scoped=rows.filter(row=>state.q?taskSearchMatch(row,state.q,ctx):!state.sheet||row.task.sheet===state.sheet);
 const due=row=>dueOf(row).kind;
 return sortTaskRows(scoped.filter(row=>(state.stage===null||state.stage===undefined||row.stage.i===state.stage)&&(!state.style||row.task.style===state.style)
  &&(!state.rights||row.task.rights.includes(state.rights))&&(state.alert!=='late'||due(row)==='overdue')&&(state.alert!=='soon'||['today','tomorrow'].includes(due(row)))),state.sort);
}

/**
 * One row of the table, as the page shows it and as a cell edit sends it back.
 * @param {object} row A visible row (`task`, `stage`, `facts`, `canAssign`, `canDelete`).
 * @param {object} data The page's data (as `tasksBody` takes it).
 * @param {number} index The row's number in the table.
 * @returns {string} The `<tr>`.
 */
export function taskRowHtml(row,data,index){
 const link=changes=>{const params=new URLSearchParams();for(const [key,value] of Object.entries({...data.state.link,...changes}))if(value!==null&&value!==undefined&&value!=='')params.set(key,String(value));const text=params.toString();return data.base+'/tasks'+(text?'?'+text:'');};
 return rowHtml(row,{...data,link,dueOf:item=>taskDueState(item,data.today)},index);
}
function rowHtml(row,ctx,index){
 const {task}=row;
 return `<tr id="t${task.id}" data-id="${task.id}" data-version="${task.version}" data-group="${escape(task.group??'')}"${ctx.state.open===task.id?' class="lit"':''}><td class="n">${rowMenu(row,ctx,index)}</td>${TASK_COLUMNS.map(col=>cellHtml(col,row,ctx)).join('')}</tr>`;
}
// What 删除 does to a row's drama, in its words: an upload's script goes with it; a script from 剧本库 goes back there.
const goneWord=task=>!task.script?'删除':task.via==='upload'?'删除这一行和它的剧本':'不做了，放回剧本库';
function rowMenu(row,ctx,index){
 const {task}=row,{base,csrf,link}=ctx,items=[];
 if(row.canAssign)items.push(`<a class="po" href="${escape(link({open:task.id,new:null})+'#t'+task.id)}">${icon(GLYPH.expand)}展开这一行</a>`);
 items.push(`<a class="po" href="${escape(link({rail:'log',rf:task.id,peek:null,open:null,set:null})+'#t'+task.id)}">${icon(GLYPH.clock)}这一行的记录</a>`);
 if(row.canDelete)items.push(`<form method="post" action="${escape(base+'/tasks/'+task.id+'/delete')}" data-task-delete>${hidden('csrf',csrf)}${hidden('back',link({open:null}))}<button class="po dz" type="submit">${icon(GLYPH.trash)}${goneWord(task)}</button></form>`);
 return `<span class="no">${number(index)}</span><details class="rm"><summary aria-label="${escape(task.title)} 这一行">${icon(GLYPH.more)}</summary><div class="tt-pop">${items.join('')}</div></details>`;
}
const tagChip=(tags,id)=>{const tag=id?tags.byId.get(id):null;return tag?`<span class="tg c-${tag.color}">${escape(tag.name)}</span>`:'';};
const person=(id,nameOf,q)=>`<span class="tp">${av(id,nameOf,'mini')}${highlightTaskText(nameOf(id),q)}</span>`;
const day=date=>`<time datetime="${escape(date)}">${escape(date.slice(5).replace('-','/'))}</time>`;
const money=fen=>'¥'+(fen/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const projectHref=(row,{base})=>base+'/project?p='+encodeURIComponent(row.facts.projectName);
// 项目 (owner 12-11): 打开 when the viewer opens it, 建项目 when none is made yet; a project another department keeps shows
// neither. 建项目 opens the new-drama form (pages/project-new.mjs) with the row's 剧名 filled in, to be changed there.
const newProjectButton=(row,label,cls)=>`<button class="${cls}" type="button" popovertarget="pj-new" data-pj-name="${escape(row.facts.projectName)}" data-pj-task="${row.task.id}">${label}</button>`;
const projectCell=(row,ctx)=>ctx.hideArchived?'':row.facts.projectOpen?`<a class="tl" href="${escape(projectHref(row,ctx))}">${icon(GLYPH.arrow)}<span>打开</span></a>`
 :row.facts.projectMade?'':newProjectButton(row,icon(GLYPH.plus)+'建项目','tb');
const scriptLink=(script,{base,state})=>`<a class="tl" href="${escape(base+'/scripts/'+script.id)}" title="${escape(script.title)}">${icon(GLYPH.doc)}<span>${highlightTaskText(script.title,state.q)}</span></a>`;
function cellHtml(col,row,ctx){
 const {task,facts}=row,{nameOf,tags,state,base}=ctx,q=state.q;
 let content='',value='';
 switch(col.key){
  case 'title':case 'rename':case 'novel':case 'note':value=task[col.key]??'';content=highlightTaskText(value,q);break;
  case 'stage':value=task.delivered?'1':'';content=stagePill(row.stage);break;
  case 'project':content=projectCell(row,ctx);break;
  case 'rights':value=JSON.stringify(task.rights);content=task.rights.map(id=>tagChip(tags,id)).join('');break;
  case 'style':value=task.style??'';content=tagChip(tags,task.style);break;
  case 'week':value=task.week??'';content=task.week?escape(weekName(task.week)):'';break;
  case 'editor':case 'asset':value=task[col.key]??'';content=value?person(value,nameOf,q):'';break;
  case 'gens':value=JSON.stringify(task.gens);content=task.gens.map(id=>person(id,nameOf,q)).join('');break;
  case 'script':value=task.script??'';content=facts.script?scriptLink(facts.script,ctx):'';break;
  case 'draft':content=facts.draft?scriptLink(facts.draft,ctx):'';break;
  case 'episodes':value=task.episodes??'';content=task.episodes?number(task.episodes):'';break;
  case 'start':value=task.start??'';content=value?day(value):'';break;
  case 'due':value=task.due??'';content=value?(ctx.dueOf(row).kind==='overdue'?`<span class="late">${day(value)}</span>`:day(value)):'';break;
  case 'group':value=task.group??'';content=value?escape(ctx.groups.get(value)??nameOf(value)+'组'):'';break;
  case 'assets':content=facts.assets&&facts.projectSeen?ctx.hideArchived?number(facts.assets)+' 张':`<a class="tl" href="${escape(base+'/assets?p='+encodeURIComponent(facts.projectName))}">${number(facts.assets)} 张</a>`:'';break;
  case 'cost':content=facts.fen===null||facts.fen===undefined?'':money(facts.fen);break;
 }
 const editable=row.canAssign&&col.edit&&(col.key!=='group'||ctx.can.allGroups);
 const cls=['c-'+col.key,col.sys?'sys':'',col.key==='episodes'||col.key==='cost'?'num':''].filter(Boolean).join(' ');
 const long=col.edit==='text'&&value?` title="${escape(value)}"`:'';
 return `<td class="${cls}"${long}${editable?` data-f="${col.key==='stage'?'delivered':col.key}" data-k="${col.edit}" data-v="${escape(String(value))}" tabindex="-1"`:''}>${content}</td>`;
}
function tableHtml(shown,ctx){
 const head=`<thead><tr><th class="n" scope="col"></th>${TASK_COLUMNS.map(col=>`<th class="c-${col.key}${col.sys?' sys':''}" scope="col">${escape(col.key==='cost'?ctx.costWord??col.label:col.label)}</th>`).join('')}</tr></thead>`;
 let index=0;
 const body=groupTaskRows(shown,ctx.grouping,ctx).map(section=>`<tbody>${section.label?`<tr class="gh"><th colspan="${TASK_COLUMNS.length+1}" scope="rowgroup"><span>${ctx.grouping==='stage'?stagePill({i:section.key}):escape(section.label)}<small>${number(section.rows.length)} 部</small></span></th></tr>`:''}${section.rows.map(row=>rowHtml(row,ctx,++index)).join('')}</tbody>`).join('');
 return `<div class="tt-wrap" data-task-scroll role="region" aria-label="任务表" tabindex="0"><table class="tt">${head}${shown.length?body:`<tbody><tr><td colspan="${TASK_COLUMNS.length+1}" class="note">没有剧</td></tr></tbody>`}</table></div>`;
}

// ---- 新增一行 and the toolbar ----
function newButton({base,link}){
 const blank=escape(link({new:'1',open:null}));
 return `<div class="tt-new"><a href="${blank}" data-task-new>${icon(GLYPH.plus)}<span>新增一行</span></a><details><summary aria-label="新增一行的其他办法">${icon(GLYPH.down)}</summary><div class="tt-pop">
<a class="po" href="${blank}">空白一行</a><a class="po" href="${escape(base+'/scripts?upload=tasks#upload')}">上传剧本</a></div></details></div>`;
}
const FILTER_PARAMS=['dept','group','person','department','stage','style','rights','alert'];
const option=(value,text,current)=>`<option value="${escape(value)}"${String(value)===String(current??'')?' selected':''}>${escape(text)}</option>`;
const select=(name,label,list,current)=>`<select name="${name}" aria-label="${label}"><option value="">${label}</option>${list.map(item=>option(item.id,item.name,current)).join('')}</select>`;
function toolbar(ctx){
 const {base,state,link,tags,can,grouping}=ctx;
 const keep=skip=>Object.entries(state.link).filter(([key,value])=>!skip.includes(key)&&value!==null&&value!==undefined&&value!=='').map(([key,value])=>hidden(key,value)).join('');
 const tabs=`<nav class="tt-tabs" aria-label="分表"><a href="${escape(link({sheet:null,q:null}))}"${!state.sheet&&!state.q?' aria-current="page"':''}>全部</a>${tags.sets.sheet.map(tag=>`<a href="${escape(link({sheet:tag.id,q:null}))}"${!state.q&&state.sheet===tag.id?' aria-current="page"':''}>${escape(tag.name)}</a>`).join('')}${can.tags?`<a class="add" href="${escape(link({rail:'tags',set:'sheet',rf:null,peek:null}))}" aria-label="加一张表" title="加一张表">${icon(GLYPH.plus)}</a>`:''}</nav>`;
 const search=`<form class="tt-q" method="get" action="${escape(base+'/tasks')}" role="search">${icon(GLYPH.search)}${keep(['q','sheet'])}<input type="search" name="q" value="${escape(state.q)}" placeholder="搜索" aria-label="搜索剧名、人、原剧参考"></form>`;
 const filter=state.filter,choices=filter?.choices??{departments:[],groups:[],people:[]},current=filter?.state??{};
 const shows=(list,value)=>list.length>1||!!value;
 const selects=[!filter?.single&&shows(choices.departments,current.dept)?select('dept','部门',choices.departments,current.dept):'',
  !filter?.single&&shows(choices.groups,current.group)?select('group','组',choices.groups,current.group):'',
  !filter?.single&&shows(choices.people,current.person)?select('person','人',choices.people,current.person):'',
  select('stage','进度',STAGES.map((name,index)=>({id:index,name})),state.stage),select('style','风格',tags.sets.style,state.style),
  select('rights','小说版权',tags.sets.rights,state.rights),select('alert','到期',[{id:'late',name:'逾期'},{id:'soon',name:'今明两天交'}],state.alert)].join('');
 const active=FILTER_PARAMS.filter(key=>key!=='department'&&state.link[key]!==null&&state.link[key]!==undefined&&state.link[key]!=='').length;
 const clear=Object.fromEntries(FILTER_PARAMS.map(key=>[key,null]));
 const filterMenu=`<details class="tt-t${active?' on':''}"><summary>${icon(GLYPH.filter)}<span>筛选${active?' '+number(active):''}</span></summary><div class="tt-pop tt-filter"><form method="get" action="${escape(base+'/tasks')}">${keep(FILTER_PARAMS)}${selects}<div class="rowb">${active?`<a class="btn ghost sm" href="${escape(link(clear))}">清空</a>`:''}<button class="btn sm dark" type="submit">筛选</button></div></form></div></details>`;
 const menu=(name,label,glyph,entries,on,param,fallback)=>`<details class="tt-t${on!==fallback?' on':''}"><summary>${icon(glyph)}<span>${on!==fallback?escape(entries[on]):label}</span></summary><div class="tt-pop">${Object.entries(entries).map(([key,text])=>`<a class="po" href="${escape(link({[param]:key===fallback?null:key}))}"${key===on?' aria-current="true"':''}><span class="ck">${key===on?icon(GLYPH.check):''}</span>${escape(text)}</a>`).join('')}</div></details>`;
 const sort=Object.hasOwn(TASK_SORTS,state.sort)?state.sort:'new';
 const record=`<a class="tt-t${state.rail?' on':''}" href="${escape(link({rail:state.rail?null:'log',rf:null,peek:null,set:null,paint:null,drop:null}))}"${state.rail?' aria-current="page"':''}>${icon(GLYPH.clock)}<span>记录</span></a>`;
 return `<div class="tt-bar">${tabs}<span class="sp"></span>${search}${filterMenu}${menu('grouping','分组',GLYPH.group,TASK_GROUPINGS,grouping,'grouping',DEFAULT_TASK_GROUPING)}${menu('sort','排序',GLYPH.sort,TASK_SORTS,sort,'sort','new')}${record}</div>`;
}

// What the cell editors offer, for the rows the viewer may change: the people of those rows' groups (everyone the
// page knows for a viewer of all groups), the groups, the tags, the library titles and the next three weeks.
function clientData(ctx,shown){
 const {groups,members,nameOf,disabledOf,tags,scripts,today,can,me}=ctx,editable=shown.filter(row=>row.canAssign);
 if(!editable.length&&!can.create)return '';
 const mine=new Set([...editable.map(row=>row.task.group).filter(Boolean),me]);
 const teams=[...(members??new Map())].filter(([lead])=>can.allGroups||mine.has(lead)).map(([lead,list])=>[lead,[...new Set([lead,...list])]]);
 const ids=new Set(teams.flatMap(([,list])=>list));
 for(const {task} of editable)for(const id of [task.editor,task.asset,...task.gens])if(id)ids.add(id);
 const monday=mondayOf(today);
 const tag=item=>({id:item.id,name:item.name,color:item.color});
 const data={people:[...ids].filter(id=>!disabledOf(id)).map(id=>({id,name:nameOf(id),color:tint(id),initial:initial(nameOf(id))})),
  groups:[...groups].filter(([lead])=>can.allGroups||mine.has(lead)).map(([id,name])=>({id,name})),members:Object.fromEntries(teams),
  tags:{style:tags.sets.style.map(tag),rights:tags.sets.rights.map(tag)},scripts:(scripts??[]).map(({id,title})=>({id,title})),
  weeks:[monday,addDays(monday,7),addDays(monday,14)].map(value=>({value,label:weekName(value)}))};
 return `<script type="application/json" id="tt-data">${JSON.stringify(data).replace(/</g,'\\u003c')}</script>`;
}

/**
 * A change as the toast says it: 「已把《剧名》的编辑改成 丙」, or 「清空了…」.
 * @param {object} task The row after the change.
 * @param {string} field The field changed.
 * @param {{nameOf:(id:string)=>string,tags:object,groups:Map<string,string>,scriptsById?:Map<number,object>}} data Names.
 * @returns {string} Plain text.
 */
export function cellChangeText(task,field,{nameOf,tags,groups,scriptsById}){
 const value=task[field],label=field==='delivered'?'交付':field==='rename'?'审核改名':field==='novel'?'原剧参考':field==='due'?'交付日':FIELDS[field]??field;
 const tagName=id=>tags.byId.get(id)?.name??'';
 const text=field==='delivered'?(value?'交付了':''):field==='editor'||field==='asset'?(value?nameOf(value):''):field==='gens'?value.map(nameOf).join('、')
  :field==='rights'?value.map(tagName).join('、'):field==='style'||field==='sheet'?tagName(value):field==='group'?(value?groups.get(value)??nameOf(value)+'组':'')
  :field==='script'?(value?scriptsById?.get(value)?.title??'剧本 '+value:''):field==='week'?(value?weekName(value):''):field==='start'||field==='due'?(value?value.slice(5).replace('-','/'):'')
  :field==='episodes'?(value===null||value===undefined?'':String(value)):String(value??'');
 if(field==='delivered')return value?`《${task.title}》交付了`:`《${task.title}》改回没交付`;
 return text?`已把《${task.title}》的${label}改成 ${[...text].length>40?[...text].slice(0,40).join('')+'…':text}`:`清空了《${task.title}》的${label}`;
}

// ---- 展开这一行 and 新增一行 without script ----
function personPicks(name,ids,selected,{nameOf,disabledOf,multi=false}){
 const chosen=new Set([selected].flat().filter(id=>ids.includes(id)));
 return `<div class="picks">${ids.map(id=>`<label><input type="${multi?'checkbox':'radio'}" name="${name}" value="${escape(id)}"${chosen.has(id)?' checked':''}>${av(id,nameOf)}${escape(nameOf(id))}${disabledOf(id)?'（已停用）':''}</label>`).join('')}${!multi?`<label class="np"><input type="radio" name="${name}" value=""${chosen.size?'':' checked'}>没人</label>`:''}</div>`;
}
// 小说版权 takes several (checkboxes); 风格 and 分表 one or none.
function tagPicks(set,selected,{tags,canTags}){
 const multi=set==='rights',chosen=new Set([selected].flat().filter(item=>item!==null&&item!==undefined&&item!=='').map(Number));
 return `<div><div class="picks">${tags.sets[set].map(tag=>`<label class="tagp"><input type="${multi?'checkbox':'radio'}" name="${set}" value="${tag.id}"${chosen.has(tag.id)?' checked':''}><span class="tg c-${tag.color}">${escape(tag.name)}</span></label>`).join('')}${multi?'':`<label class="np"><input type="radio" name="${set}" value=""${chosen.size?'':' checked'}>不选</label>`}</div>
${canTags?`<div class="newtag"><input type="text" name="new_${set}" maxlength="20" placeholder="新建标签" aria-label="新建${TAG_SETS[set]}标签"><select name="new_${set}_color" aria-label="新标签的颜色">${TAG_COLORS.map(color=>`<option value="${color}">${COLOR_NAMES[color]}</option>`).join('')}</select></div>`:''}</div>`;
}
function weekPicks(value,today){
 const monday=mondayOf(today),options=[monday,addDays(monday,7),addDays(monday,14)];
 if(value&&!options.includes(value))options.unshift(value);
 return `<div class="picks">${options.map(week=>`<label class="np"><input type="radio" name="week" value="${week}"${value===week?' checked':''}>${escape(weekName(week))}</label>`).join('')}<label class="np"><input type="radio" name="week" value=""${value?'':' checked'}>未定</label></div>`;
}
function assignDialog(row,ctx){
 if(!row.canAssign)return '';
 const {base,csrf,nameOf,disabledOf,groups,scripts,today,link,tags,can}=ctx,task=row.task,form=ctx.form?.id===task.id?ctx.form.values:task;
 const staff=[...(ctx.members.get(task.group)??[]),task.group,task.editor,task.asset,...task.gens].filter(id=>id&&!disabledOf(id));
 const choices=(field,multi=false)=>{
  const ids=[...new Set([...staff,...[task[field]].flat().filter(Boolean)])];
  return ids.length?personPicks(field,ids,form[field],{nameOf,disabledOf,multi}):'<span class="note" style="line-height:32px">先选组别</span>';
 };
 const close=escape(link({open:null})+'#t'+task.id);
 const groupChoices=[...groups].filter(([lead])=>can.allGroups||lead===task.group);
 const script=row.facts.script,scriptHref=script?base+'/scripts/'+script.id:'';
 const scriptLinks=can.scripts&&script?`<div class="task-script"><a href="${escape(scriptHref)}" target="_blank" rel="noopener">${escape(script.title)}</a><a href="${escape(scriptHref+'/download')}">下载</a></div>`:'';
 return `<a class="shut" href="${close}" aria-label="关掉" tabindex="-1"></a><dialog open class="pop" aria-label="分派 ${escape(task.title)}">
<div class="ph"><b>${escape(task.title)}</b>${stagePill(row.stage)}<span class="sp"></span><a class="btn ghost sm" href="${escape(link({rail:'log',rf:task.id,open:null})+'#t'+task.id)}">${icon(GLYPH.clock)}记录</a><a class="ib" data-task-close href="${close}" aria-label="关闭分派">${icon(GLYPH.close)}</a></div>
${ctx.notice&&ctx.form?.id===task.id?`<p class="notice" role="alert">${escape(ctx.notice)}</p>`:''}
<form method="post" action="${escape(base+'/tasks/'+task.id)}">${hidden('csrf',csrf)}${hidden('version',task.version)}${hidden('back',link({open:null}))}
<div class="ar"><span>剧名</span><div class="ins"><input type="text" name="title" value="${escape(form.title)}" maxlength="200" required aria-label="剧名"><input type="text" name="rename" value="${escape(form.rename)}" maxlength="200" placeholder="审核改名" aria-label="审核改名"><input type="text" name="note" value="${escape(form.note)}" maxlength="500" placeholder="备注" aria-label="备注"></div></div>
<div class="ar"><span>编辑</span>${choices('editor')}</div>
<div class="ar"><span>生成</span>${choices('gens',true)}</div>
<div class="ar"><span>资产师</span>${choices('asset')}</div>
<div class="ar"><span>组别</span><div class="picks">${groupChoices.map(([lead,name])=>`<label class="np"><input type="radio" name="group" value="${escape(lead)}"${form.group===lead?' checked':''}>${escape(name)}</label>`).join('')}${can.allGroups?`<label class="np"><input type="radio" name="group" value=""${form.group?'':' checked'}>不分组</label>`:''}</div></div>
<div class="ar"><span>制作周</span>${weekPicks(form.week,today)}</div>
<div class="ar"><span>排期</span><div class="ins"><label>开工 <input type="date" name="start" value="${escape(form.start??'')}"></label><label>交付 <input type="date" name="due" value="${escape(form.due??'')}"></label></div></div>
${can.scripts?`<div class="ar"><span>剧本</span><div class="ins"><select name="script" aria-label="剧本"><option value="">没选</option>${scripts.map(item=>`<option value="${item.id}"${form.script===item.id?' selected':''}>${escape(item.title)}</option>`).join('')}</select><input type="number" name="episodes" value="${escape(form.episodes??'')}" min="0" max="10000" placeholder="集数" aria-label="集数" style="width:84px">${scriptLinks}</div></div>`:''}
<div class="ar"><span>原剧参考</span><div class="ins"><input type="text" name="novel" value="${escape(form.novel)}" maxlength="200" placeholder="原剧或原小说的名字" aria-label="原剧参考"><input type="text" name="project" value="${escape(form.project)}" maxlength="100" placeholder="项目名（默认用剧名）" aria-label="项目名"></div></div>
<div class="ar"><span>风格</span>${tagPicks('style',form.style,{tags,canTags:can.tags})}</div>
<div class="ar"><span>小说版权</span>${tagPicks('rights',form.rights,{tags,canTags:can.tags})}</div>
<div class="ar"><span>分表</span>${tagPicks('sheet',form.sheet,{tags,canTags:can.tags})}</div>
<div class="ar"><span>交付</span><div class="picks"><label class="np"><input type="checkbox" name="delivered" value="1"${form.delivered?' checked':''}>交付了</label></div></div>
<div class="pf">${ctx.hideArchived?'<span></span>':row.facts.projectOpen?`<a class="btn sm" href="${escape(projectHref(row,ctx))}">打开项目</a>`:row.facts.projectMade?'<span></span>':newProjectButton(row,'创建项目','btn sm')}<button class="btn dark" type="submit">保存</button></div></form>
<div class="pf">${row.canDelete?`<form method="post" action="${escape(base+'/tasks/'+task.id+'/delete')}">${hidden('csrf',csrf)}${hidden('back',link({open:null}))}<button class="btn ghost sm danger" type="submit">${icon(GLYPH.trash)}${goneWord(task)}</button></form>`:''}
${task.script?`<form method="post" action="${escape(base+'/tasks/'+task.id+'/again')}">${hidden('csrf',csrf)}${hidden('back',link({open:null}))}<select name="style" aria-label="新的风格">${tags.sets.style.filter(tag=>tag.id!==task.style).map(tag=>`<option value="${tag.id}">${escape(tag.name)}</option>`).join('')}</select><button class="btn sm add" type="submit">${icon(GLYPH.plus)}同一份剧本再做一个风格</button></form>`:''}</div>
</dialog>`;
}
function newDialog(ctx){
 const {base,csrf,groups,scripts,tags,link,can,me,mine}=ctx,form=ctx.form?.id==='new'?ctx.form.values:{};
 const choices=[...groups].filter(([lead])=>can.allGroups||lead===me||!!mine?.has(lead));
 return `<a class="shut" href="${escape(link({new:null}))}" aria-label="关掉" tabindex="-1"></a><dialog open class="pop" aria-label="新建">
<div class="ph"><b>新建一行</b><span class="sp"></span><a class="ib" data-task-close href="${escape(link({new:null}))}" aria-label="关掉">${icon(GLYPH.close)}</a></div>
${ctx.notice&&ctx.form?.id==='new'?`<p class="notice" role="alert">${escape(ctx.notice)}</p>`:''}
<form method="post" action="${escape(base+'/tasks/new')}">${hidden('csrf',csrf)}${hidden('back',link({new:null}))}
<div class="ar"><span>剧名</span><div class="ins"><input type="text" name="title" value="${escape(form.title??'')}" maxlength="200" required autofocus aria-label="剧名"></div></div>
<div class="ar"><span>组别</span><div class="picks">${choices.map(([lead,name],index)=>`<label class="np"><input type="radio" name="group" value="${escape(lead)}"${(form.group??(choices.length===1||lead===me?lead:null))===lead||(!form.group&&index===0&&!choices.some(([id])=>id===me))?' checked':''}>${escape(name)}</label>`).join('')}${can.allGroups?`<label class="np"><input type="radio" name="group" value=""${choices.length?'':' checked'}>不分组</label>`:''}</div></div>
${can.scripts?`<div class="ar"><span>剧本</span><div class="ins"><select name="script" aria-label="剧本"><option value="">没选</option>${scripts.map(item=>`<option value="${item.id}"${Number(form.script)===item.id?' selected':''}>${escape(item.title)}</option>`).join('')}</select><input type="number" name="episodes" value="${escape(form.episodes??'')}" min="0" max="10000" placeholder="集数" aria-label="集数" style="width:84px"></div></div>`:''}
<div class="ar"><span>风格</span>${tagPicks('style',Number(form.style)||tags.sets.style[0]?.id,{tags,canTags:false})}</div>
<div class="ar"><span>分表</span>${tagPicks('sheet',Number(form.sheet)||null,{tags,canTags:false})}</div>
<div class="pf"><span></span><button class="btn go" type="submit">建好</button></div></form></dialog>`;
}

// ---- 记录 · 标签 ----
function valueText(field,value,{nameOf,tags,scriptsById,groups}){
 const empty=value===''||value===null||value===undefined||(Array.isArray(value)&&!value.length);
 if(empty)return '<span class="note">空</span>';
 if(field==='editor'||field==='asset')return escape(nameOf(value));
 if(field==='group')return escape(groups.get(value)??nameOf(value)+'组');
 if(field==='gens')return escape(value.map(nameOf).join('、'));
 if(field==='rights')return listOfTags(value).map(id=>tagChip(tags,id)||'<span class="note">删掉的标签</span>').join(' ');
 if(field==='style'||field==='sheet')return tagChip(tags,value)||'<span class="note">删掉的标签</span>';
 if(field==='script')return escape(scriptsById.get(value)?.title??'剧本 '+value);
 if(field==='week')return escape(weekName(value));
 if(field==='delivered')return value?'交付了':'<span class="note">没有</span>';
 if(field==='start'||field==='due')return escape(md(value));
 return escape(String(value));
}
// A 小说版权 logged before it took several tags is one id.
const listOfTags=value=>Array.isArray(value)?value:value===null||value===undefined||value===''?[]:[value];
const ARROW='<i class="ar2" aria-hidden="true">→</i>';
const cline=(label,html)=>`<div class="cl"><span>${label}</span><span class="cv">${html}</span></div>`;
const chipOf=tag=>`<span class="tg c-${TAG_COLORS.includes(tag.color)?tag.color:'gray'}">${escape(tag.name)}</span>`;
function changeLine(change,ctx){
 const {tags}=ctx,tagName=id=>tags.byId.get(id)?.name??'';
 switch(change.kind){
  case 'set':
   if(change.field==='gens'){const before=change.before??[],after=change.after??[];return cline('生成',[...after.filter(id=>!before.includes(id)).map(id=>`<span class="plus">+${escape(ctx.nameOf(id))}</span>`),...before.filter(id=>!after.includes(id)).map(id=>`<span class="minus">−${escape(ctx.nameOf(id))}</span>`)].join(' '));}
   return cline(FIELDS[change.field]??change.field,`${valueText(change.field,change.before,ctx)}${ARROW}${valueText(change.field,change.after,ctx)}`);
  case 'stage':return cline('阶段',`${stagePill({i:change.before})}${ARROW}${stagePill({i:change.after})}`);
  case 'new':return cline(change.after?.back?'回来':'新建',change.after?.from?`再做一个风格 ${tagChip(tags,change.after.style)}`:'这一行');
  case 'gone':return cline('删掉','这一行');
  case 'tag+':return cline(change.after?.back?'回来':'新标签',chipOf(change.after));
  case 'tag-':return cline('删标签',`${chipOf(change.before)}${change.after?.moved?.length?`<span class="note">${number(change.after.moved.length)} 部改成</span>${change.after.to?tagChip(tags,change.after.to):'<span class="note">空</span>'}`:''}`);
  case 'tagname':return cline('改名',`${escape(change.before.name)}${ARROW}${escape(change.after.name)}`);
  case 'tagcolor':return cline('颜色',`${chipOf({name:tagName(change.after.id),color:change.before.color})}${ARROW}${chipOf({name:tagName(change.after.id),color:change.after.color})}`);
  case 'tagorder':return cline('顺序',escape(change.after.map(tagName).filter(Boolean).join('、')));
  case 'tagsnap':return cline('整套',change.after.tags.filter(tag=>!tag.deleted).sort((a,b)=>a.position-b.position).map(chipOf).join(' '));
  default:return '';
 }
}
const clock=ms=>new Date(ms+8*3_600_000).toISOString().slice(11,16);
const dayText=(ms,today)=>{const date=new Date(ms+8*3_600_000).toISOString().slice(0,10);return date===today?'今天':Number(date.slice(5,7))+' 月 '+Number(date.slice(8,10))+' 日';};
function entryHtml(entry,index,ctx){
 const {base,csrf,link,state,log,nameOf,tags}=ctx,task=entry.task?log.tasksById.get(entry.task):null;
 const who=entry.via==='system'?`<span class="av mini sys" aria-hidden="true">${icon(ICONS.tasks)}</span><b>系统</b>`:`${av(entry.actor,nameOf,'mini')}<b>${escape(nameOf(entry.actor))}</b>`;
 const label=entry.note==='undo'?'撤回':entry.note==='back'?'恢复':entry.via==='system'?entry.note:entry.via==='muse'?'Muse':null;
 const target=state.rf===''?`<div class="hx">${task?`<a class="tgt${task.deletedAt?' gone':''}" href="${escape(link({rf:task.id,peek:null}))}">${escape(task.title)}</a>${task.style?tagChip(tags,task.style):''}`:entry.set?`<a class="tgt" href="${escape(link({rf:'tags',peek:null}))}">${escape(TAG_SETS[entry.set])}</a>`:''}</div>`:'';
 const acts=[];
 if(entry.undone)acts.push('<span class="note" style="padding-left:10px">已撤回</span>');
 if(entry.mayUndo&&entry.canUndo)acts.push(`<form method="post" action="${escape(base+'/tasks/undo')}">${hidden('csrf',csrf)}${hidden('batches',entry.batches.join(','))}${hidden('back',link({}))}<button class="btn ghost sm" type="submit">撤回</button></form>`);
 const point=index>0&&entry.mayUndo&&(state.rf==='tags'?!!entry.set:state.rf!==''&&entry.task===state.rf&&entry.plan?.length>0);
 if(point)acts.push(`<a class="btn ghost sm" href="${escape(link({peek:state.peek===entry.batches[0]?null:entry.batches[0]}))}">恢复到这时</a>`);
 let peek='';
 if(point&&state.peek===entry.batches[0]){
  if(state.rf==='tags'){
   const result=entry.preview,same=!result||JSON.stringify(result.before)===JSON.stringify(result.after),moved=result?Object.keys(result.after.values).filter(id=>result.after.values[id]!==result.before.values[id]).length:0;
   peek=`<div class="pk">${same?'<span class="note">现在就是这样</span>':`${cline(TAG_SETS[entry.set],result.after.tags.filter(tag=>!tag.deleted).sort((a,b)=>a.position-b.position).map(chipOf).join(' '))}${moved?cline('剧',`${number(moved)} 部跟着变`):''}`}<div class="rowb">${same?'':`<form method="post" action="${escape(base+'/tasks/restore')}">${hidden('csrf',csrf)}${hidden('set',entry.set)}${hidden('batch',entry.batches[0])}${hidden('back',link({peek:null}))}<button class="btn sm dark" type="submit">恢复</button></form>`}<a class="btn ghost sm" href="${escape(link({peek:null}))}">算了</a></div></div>`;
  }else peek=`<div class="pk">${entry.plan.map(change=>changeLine({kind:'set',...change},ctx)).join('')}<div class="rowb"><form method="post" action="${escape(base+'/tasks/restore')}">${hidden('csrf',csrf)}${hidden('task',entry.task)}${hidden('batch',entry.batches[0])}${hidden('back',link({peek:null}))}<button class="btn sm dark" type="submit">恢复</button></form><a class="btn ghost sm" href="${escape(link({peek:null}))}">算了</a></div></div>`;
 }
 return `<div class="he${entry.undone?' un':''}"><div class="hh">${who}${label?`<span class="tag">${escape(label)}</span>`:''}<span class="tm">${clock(entry.at)}</span></div>${target}<div class="hc">${entry.changes.map(change=>changeLine(change,ctx)).join('')}</div>${acts.length?`<div class="ha">${acts.join('')}</div>`:''}${peek}</div>`;
}
function logBody(ctx){
 const {state,link,log,today}=ctx,task=typeof state.rf==='number'?log.tasksById.get(state.rf):null;
 let day='',items='';
 log.entries.forEach((entry,index)=>{const date=dayText(entry.at,today);if(date!==day){day=date;items+=`<div class="hd">${escape(date)}</div>`;}items+=entryHtml(entry,index,ctx);});
 const filters=[{label:'全部',on:state.rf==='',href:link({rf:null,peek:null})},...task?[{label:escape(task.title),on:true,href:link({rf:task.id,peek:null})}]:[],{label:'标签',on:state.rf==='tags',href:link({rf:'tags',peek:null})}];
 return `<div class="rf">${seg(filters,'看哪些')}</div>${items||'<div class="he"><span class="note">没有改动</span></div>'}`;
}
function tagsBody(ctx){
 const {state,link,tags,base,csrf}=ctx,set=Object.hasOwn(TAG_SETS,state.set)?state.set:'sheet',list=tags.sets[set];
 const rows=list.map((tag,index)=>{
  const count=ctx.tagCounts.get(tag.id)??0,others=list.filter(item=>item.id!==tag.id);
  const paint=state.paint===tag.id?`<div class="swr" role="group" aria-label="颜色">${TAG_COLORS.map(color=>`<form method="post" action="${escape(base+'/tasks/tags/'+tag.id+'/color')}">${hidden('csrf',csrf)}${hidden('color',color)}${hidden('back',link({paint:null}))}<button type="submit" class="c-${color}" aria-pressed="${tag.color===color}" aria-label="${COLOR_NAMES[color]}" title="${COLOR_NAMES[color]}"></button></form>`).join('')}</div>`:'';
  const drop=state.drop===tag.id?`<form class="tdel" method="post" action="${escape(base+'/tasks/tags/'+tag.id+'/drop')}">${hidden('csrf',csrf)}${hidden('back',link({drop:null}))}${count?`<span class="note">${number(count)} 部改成</span><div class="picks">${others.map(item=>`<label class="tagp"><input type="radio" name="to" value="${item.id}">${chipOf(item)}</label>`).join('')}<label class="np"><input type="radio" name="to" value="" checked>空着</label></div>`:'<span class="note">没有剧挂着它</span>'}<div class="rowb"><button class="btn sm bad" type="submit">删掉</button><a class="btn ghost sm" href="${escape(link({drop:null}))}">算了</a></div></form>`:'';
  const move=to=>`<form method="post" action="${escape(base+'/tasks/tags/'+tag.id+'/move')}">${hidden('csrf',csrf)}${hidden('to',to)}${hidden('back',link({}))}<button type="submit" class="ib sm" aria-label="${to<index?'往上':'往下'}"${to<0||to>=list.length?' disabled':''}>${icon(to<index?GLYPH.up:GLYPH.down)}</button></form>`;
  return `<div class="trow"><a class="tdot c-${tag.color}" href="${escape(link({paint:state.paint===tag.id?null:tag.id,drop:null}))}" aria-label="${escape(tag.name)} 的颜色"></a><form method="post" action="${escape(base+'/tasks/tags/'+tag.id+'/rename')}">${hidden('csrf',csrf)}${hidden('back',link({}))}<input type="text" name="name" value="${escape(tag.name)}" maxlength="20" aria-label="${escape(tag.name)} 的名字"></form><span class="tm">${number(count)} 部</span>${move(index-1)}${move(index+1)}<a class="ib sm" href="${escape(link({drop:state.drop===tag.id?null:tag.id,paint:null}))}" aria-label="删掉 ${escape(tag.name)}">${icon(GLYPH.trash)}</a></div>${paint}${drop}`;
 }).join('');
 const add=`<div class="tadd"><form method="post" action="${escape(base+'/tasks/tags/new')}">${hidden('csrf',csrf)}${hidden('set',set)}${hidden('back',link({}))}<div class="ins"><input type="text" name="name" maxlength="20" placeholder="新标签" aria-label="新标签的名字" required><button class="btn sm add" type="submit">${icon(GLYPH.plus)}加上</button></div><div class="swr" role="group" aria-label="新标签的颜色">${TAG_COLORS.map((color,index)=>`<label class="c-${color}" title="${COLOR_NAMES[color]}"><input type="radio" name="color" value="${color}"${index===1?' checked':''} aria-label="${COLOR_NAMES[color]}"></label>`).join('')}</div></form></div>`;
 return `<div class="rf">${seg(Object.entries(TAG_SETS).map(([id,label])=>({label,on:set===id,href:link({set:id,paint:null,drop:null})})),'哪一套')}</div><div class="tlist">${rows}</div>${add}<div class="rfoot"><a class="btn ghost sm" href="${escape(link({rail:'log',rf:'tags'}))}">${icon(GLYPH.clock)}标签的记录</a></div>`;
}
function rail(ctx){
 const {state,link,can}=ctx,tagsMode=state.rail==='tags'&&can.tags;
 const modes=[{label:'记录',on:!tagsMode,href:link({rail:'log',paint:null,drop:null})},...can.tags?[{label:'标签',on:tagsMode,href:link({rail:'tags',peek:null})}]:[]];
 return `<aside class="rail card" aria-label="${tagsMode?'标签':'记录'}"><div class="rh">${modes.length>1?seg(modes,'右栏'):'<b style="font-weight:500">记录</b>'}<span class="sp"></span><a class="ib" href="${escape(link({rail:null,rf:null,peek:null,set:null,paint:null,drop:null}))}" aria-label="关掉">${icon(GLYPH.close)}</a></div>${tagsMode?tagsBody(ctx):logBody(ctx)}</aside>`;
}

