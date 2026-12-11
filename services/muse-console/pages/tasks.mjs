/**
 * The task workspace renders five views on the server. Authorized editors open the task form in a
 * viewport overlay. View selection, records and form actions work without client-side script.
 */
import {escape,number,tint,initial,seg,icon,ICONS,chip} from '../html.mjs';
import {TAG_SETS,TAG_COLORS,STAGES,FIELDS,doneShare,todayOf,daysBetween,addDays,mondayOf,weekName} from '../tasks.mjs';
import {filterBar,FILTER_KEYS} from '../filters.mjs';
import {walletWords} from '../quota-people.mjs';
import {DEFAULT_TASK_GROUPING,TASK_GROUPINGS,groupTaskRows,taskDueState} from '../task-presentation.mjs';
import {highlightTaskText,taskSearchMatch} from '../task-search.mjs';
import {DEFAULT_CATEGORIES} from '../categories.mjs';

/** Extra classes for this page. */
export const TASKS_CSS=`.cdl{display:flex;flex-direction:column;padding:4px 0 6px}.cdh{display:flex;align-items:center;gap:8px;padding:10px 16px 6px}.cdh b{font-weight:600}
.cdr{display:grid;grid-template-columns:minmax(200px,1.5fr) minmax(110px,1fr) repeat(4,84px) minmax(110px,.9fr) 92px;gap:12px;align-items:center;padding:8px 16px;border-top:.5px solid var(--line);min-width:1000px}
.cdl{overflow-x:auto}.cdn{display:flex;align-items:center;gap:10px;min-width:0}.cdn b{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.cdn a{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cdp{flex:none;width:22px;text-align:right;font-size:12px;color:var(--ink2);font-variant-numeric:tabular-nums}.cds{display:flex;gap:6px;flex-wrap:wrap;min-width:0}
.cdx{grid-column:1/-1;display:flex;gap:10px;align-items:baseline;min-width:0;margin-top:-2px;font-size:12px;color:var(--ink2)}.cdx>span:first-child{white-space:nowrap;font-variant-numeric:tabular-nums}
.cd-audience{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ink)}
.cdf{display:flex;flex-direction:column;gap:1px;min-width:0;font-variant-numeric:tabular-nums}.cdf small{font-size:11px;color:var(--ink2)}.cdf b{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.cdf small.up{color:var(--green)}.cdf small.dn{color:var(--danger)}
.cda{display:flex;justify-content:flex-end}.cda form{display:inline-flex}
.cdg{display:flex;align-items:center;gap:8px;padding:8px 16px 4px;border-top:.5px solid var(--line);font-size:12px}.cdg b{font-weight:600}
:root{--task-stage-queued:var(--line2);--task-stage-script:#9db0ff;--task-stage-assets:#5570e8;--task-stage-video:#3349b8;--task-stage-delivered:var(--green)}
@media (prefers-color-scheme:dark){:root{--task-stage-script:#8398ee;--task-stage-assets:#6e8bff;--task-stage-video:#a5b6ff}}
.s0{--c:var(--task-stage-queued)}.s1{--c:var(--task-stage-script)}.s2{--c:var(--task-stage-assets)}.s3{--c:var(--task-stage-video)}.s4{--c:var(--task-stage-delivered)}
.stg{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}.stg i{width:8px;height:8px;border-radius:50%;background:var(--c);flex:none}.stg small{font-size:12px;color:var(--ink2);font-variant-numeric:tabular-nums}
.chipd{display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:999px;font-size:11px;font-weight:500;white-space:nowrap;font-variant-numeric:tabular-nums;background:var(--tag);color:var(--ink2)}
.chipd.bad{background:color-mix(in srgb,var(--danger) 13%,transparent);color:var(--danger)}.chipd.warn{background:color-mix(in srgb,var(--amber) 16%,transparent);color:var(--amber)}
.ppl1{display:inline-flex;align-items:center;gap:4px;width:fit-content;max-width:100%;min-width:0;min-height:24px;padding:2px 7px 2px 3px;border-radius:999px;background:var(--hover);line-height:1.3}.ppl1 span:not(.av){overflow-wrap:anywhere}.ppl1 .av{flex:none}
.task-crew{display:flex;align-items:center;flex-wrap:wrap;gap:4px;min-width:0}.hitrow:target{box-shadow:inset 3px 0 var(--accent)}.task-title{text-decoration:none}.task-title:hover{text-decoration:underline;text-underline-offset:2px}
[data-task-workspace] mark{border-radius:2px;background:color-mix(in srgb,var(--accent) 18%,var(--card));color:inherit}
.task-scroll-wrap{min-width:0;position:relative}.task-scroll-wrap .tw{scroll-padding-inline-start:var(--task-pinned,0px)}
@supports selector(::-webkit-scrollbar){[data-task-scroll-ready]::-webkit-scrollbar:horizontal{height:0}}
@supports not selector(::-webkit-scrollbar){[data-task-scroll-ready]{scrollbar-width:none}}
.task-scrollbar{position:sticky;bottom:0;z-index:3;background:var(--card);border-top:1px solid var(--line);padding:4px 12px;border-radius:0 0 12px 12px}
.task-scrollbar input{display:block;appearance:none;width:100%;height:14px;margin:0;background:transparent;cursor:ew-resize}
.task-scrollbar input::-webkit-slider-runnable-track{height:6px;border-radius:99px;background:var(--line)}
.task-scrollbar input::-webkit-slider-thumb{appearance:none;width:42px;height:8px;margin-top:-1px;border:0;border-radius:99px;background:var(--line2)}
.task-scrollbar input::-moz-range-track{height:6px;border-radius:99px;background:var(--line)}
.task-scrollbar input::-moz-range-thumb{width:42px;height:8px;border:0;border-radius:99px;background:var(--line2)}
.task-grouping{height:32px;border:1px solid var(--line2);background:var(--card);color:var(--ink);border-radius:10px;padding:0 8px;font:inherit}
.task-date-cell{padding:0;border:0;background:none;color:inherit;text-align:left;font:inherit;cursor:default}
.task-date-cell:focus-visible{outline:2px solid var(--accent);outline-offset:3px;border-radius:3px}
.task-menu{position:fixed;inset:auto;margin:0;padding:6px;border:1px solid var(--line2);border-radius:10px;background:var(--card);color:var(--ink);box-shadow:var(--shadow)}
.task-menu form,.task-menu nav{display:flex;gap:6px;align-items:center;padding:3px}
.task-menu [hidden]{display:none}
.stack{display:flex}.stack .av{width:22px;height:22px;font-size:10px;box-shadow:0 0 0 2px var(--card)}.stack .av+.av{margin-left:-6px}.av.mini{width:18px;height:18px;font-size:10px}
.btn.go{background:#3f5ff0;color:#fff}.btn.go:hover{background:#3553d8}.btn.sm{height:28px;padding:0 12px;font-size:12px}.btn.ghost{background:none;color:var(--ink2);padding:0 10px}.btn.ghost.danger{color:var(--danger)}.btn.dark{background:var(--ink);color:var(--main)}.btn.bad{background:var(--danger);color:#fff}.btn.add{background:var(--soft);color:var(--accent)}
.ib{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:50%;border:0;background:var(--hover);color:var(--ink);cursor:pointer;font:inherit;text-decoration:none}.ib.sm{width:28px;height:28px;background:none;color:var(--ink2)}.ib.sm:hover{background:var(--active);color:var(--ink)}.ib:disabled{opacity:.35;cursor:default}
.flow{position:relative;border:1px solid var(--line);border-radius:16px;overflow:hidden;background:var(--card)}
.fbar{display:flex;gap:2px;height:6px}.fbar i{display:block;background:var(--c);min-width:6px}
.fcells{display:grid;grid-template-columns:repeat(5,minmax(0,1fr)) minmax(0,1.15fr) minmax(0,1.15fr)}
.fc{display:flex;flex-direction:column;gap:6px;padding:12px 16px 14px;border-left:1px solid var(--line);text-decoration:none;color:inherit;min-width:0}
.fc:first-child{border-left:0}.fc:hover{background:var(--hover)}.fc[aria-current=page]{background:var(--active)}.fc.al{border-left-color:var(--line2)}
.fc .sl{display:flex;align-items:center;gap:6px;white-space:nowrap}.fc .sl i{width:8px;height:8px;border-radius:50%;background:var(--c);flex:none}.fc .sv.zero{color:var(--line2)}.sv.warn{color:var(--amber)}
.hitrow{position:relative}.hit{position:absolute;inset:0;z-index:0}.hitrow a:not(.hit),.hitrow .sib{position:relative;z-index:1}
.cq{container-type:inline-size}
.tlw{min-width:calc(var(--lw) + var(--days) * var(--cell) + 240px);background:linear-gradient(color-mix(in srgb,var(--accent) 60%,transparent),color-mix(in srgb,var(--accent) 60%,transparent)) no-repeat;background-size:var(--today-line,1.5px) calc(100% - 52px);background-position:var(--now) 52px}
.tlr{display:grid;grid-template-columns:var(--lw) minmax(calc(var(--days) * var(--cell) + 240px),1fr);border-top:.5px solid var(--line)}
.tll{position:sticky;left:0;z-index:2;background:var(--card);padding:0 12px 0 16px;display:flex;flex-direction:column;justify-content:center;gap:3px;min-width:0;box-shadow:1px 0 0 var(--line)}
.tll b{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.tll .sub{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--ink2);white-space:nowrap;overflow:hidden}
.tlr.pick:hover .tll,.tlr.on .tll{background:color-mix(in srgb,var(--card) 91%,#777)}
.tlt{position:relative;height:56px}
.we{position:absolute;top:0;bottom:0;width:calc(var(--cell) * 2);background:color-mix(in srgb,var(--ink) 2.5%,transparent)}.wl{position:absolute;top:0;bottom:0;border-left:.5px solid var(--line)}
.gb{position:absolute;top:15px;height:26px;border-radius:8px;background:color-mix(in srgb,var(--ink) 6%,var(--card));box-shadow:inset 0 0 0 1px var(--line2);overflow:hidden}.gb i{display:block;height:100%;background:var(--c)}.gb.late{box-shadow:inset 0 0 0 1.5px var(--danger)}
.gp{position:absolute;top:15px;height:26px;border-radius:8px;border:1px dashed var(--line2);display:flex;align-items:center;gap:6px;padding:0 10px;font-size:12px;color:var(--ink2);white-space:nowrap;overflow:hidden}
.gt{position:absolute;top:27px;height:0;border-top:2px dashed var(--danger)}
.task-milestone{position:absolute;top:24px;width:9px;height:9px;border-radius:50%;background:var(--accent);pointer-events:none}
.tlt:has(.ga){min-height:56px;height:auto;display:grid;align-items:center}
.ga{position:relative;display:flex;align-items:center;gap:6px 8px;flex-wrap:wrap;margin-inline-start:var(--tail-edge);padding:6px 8px;max-width:460px;font-size:12px;color:var(--ink2);font-variant-numeric:tabular-nums;pointer-events:none}.ga b{font-weight:500;color:var(--ink)}.ga>.task-crew{flex-basis:100%}
.task-dates{display:flex;justify-content:flex-end;gap:6px;margin-bottom:6px}.task-dates a{font-size:12px}
.tlh .tlt{height:auto}.tlh .tll{justify-content:flex-end;padding-bottom:8px}
.wkl{display:flex}.wkl span{flex:none;width:calc(var(--cell) * 7);padding:10px 0 4px 8px;font-size:12px;font-weight:500;border-left:.5px solid var(--line);white-space:nowrap;overflow:hidden}.wkl small{font-size:11px;font-weight:400;color:var(--ink2);margin-left:6px;font-variant-numeric:tabular-nums}
.dys{display:flex;padding-bottom:6px}.dys span{flex:none;width:var(--cell);display:flex;justify-content:center;font-size:11px;color:var(--ink2);font-variant-numeric:tabular-nums}.dys span.off{opacity:.5}
.dys i{font-style:normal;display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:50%}.dys .td i{background:var(--accent);color:#fff;font-weight:500}
.gh .tll{flex-direction:row;align-items:center;justify-content:flex-start;gap:8px}.gh .tll b{flex:none}.gh .tll small{font-size:12px;color:var(--ink2);white-space:nowrap}
.gh .tlt{height:40px}.gh .ld{position:absolute;bottom:7px;width:calc(var(--cell) - 14px);border-radius:2px;background:color-mix(in srgb,var(--ink) 20%,transparent)}.gh .ld.hot{background:var(--amber)}
.tray{position:sticky;left:0;width:100cqw;display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;padding:10px 16px 12px;border-top:.5px solid var(--line)}
.tchip{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border-radius:999px;border:.5px solid var(--line2);background:var(--card);font-size:12px;color:var(--ink);white-space:nowrap;text-decoration:none}.tchip b{font-weight:500;white-space:normal;overflow-wrap:anywhere}.tchip:has(b){height:auto;min-height:28px;padding-block:3px;max-width:100%;border-radius:9px;flex-wrap:wrap}.tchip .stg{color:var(--ink2)}a.tchip:hover{background:var(--hover)}.tchip small{font-size:12px;color:var(--ink2)}
.tk{grid-template-columns:minmax(215px,1.4fr) 126px 88px 106px 100px minmax(175px,1fr) 72px minmax(140px,1fr) 96px 96px 52px 104px 88px 64px 88px;min-width:1810px;gap:12px;min-height:54px}
.sib{display:inline-flex;align-items:center;height:18px;padding:0 6px;border-radius:999px;border:.5px solid var(--line2);font-size:11px;color:var(--ink2);white-space:nowrap;flex:none;text-decoration:none}.sib:hover{background:var(--hover);color:var(--ink)}
.tk>.t0{position:sticky;left:0;z-index:1;background:var(--card);align-self:stretch;margin:-8px 0 -8px -16px;padding:8px 8px 8px 16px;display:flex;flex-direction:column;justify-content:center;gap:2px;min-width:0;box-shadow:1px 0 0 var(--line)}
.tk.pick:hover>.t0,.tk.on>.t0{background:color-mix(in srgb,var(--card) 91%,#777)}.tk.pick:hover,.tk.on{background:var(--hover)}
.tk .t0 b{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.tk .t0>span{font-size:12px;color:var(--ink2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:flex;align-items:center;gap:6px}
.task-table-scroll{max-height:max(280px,calc(100dvh - 216px));overflow:auto}.task-table-scroll>.th{position:sticky;top:0;background:var(--main);z-index:2}
.pip{display:inline-flex;align-items:center;gap:3px;white-space:nowrap}.pip i{width:10px;height:4px;border-radius:2px;background:var(--hover)}.pip i.d{background:color-mix(in srgb,var(--c) 45%,transparent)}.pip i.c{background:var(--c)}
.pip b{font-weight:500;font-size:12px;margin-left:5px}.pip small{font-size:12px;color:var(--ink2);margin-left:2px;font-variant-numeric:tabular-nums}
.wkh{display:flex;align-items:center;gap:8px;padding:14px 16px 6px;border-top:.5px solid var(--line);position:sticky;left:0;width:100cqw}.wkh b{font-weight:500;font-size:14px}.wkh span{font-size:12px;color:var(--ink2);font-variant-numeric:tabular-nums}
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
.pja{display:inline;flex:none;margin:0}a.pja,.pja button{color:var(--link);text-decoration:none}.pja button{all:unset;cursor:pointer;color:var(--link)}a.pja:hover,.pja button:hover{text-decoration:underline;text-underline-offset:2px}.pja button:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:4px}
.kb{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(176px,1fr);gap:10px;overflow-x:auto;align-items:start;padding-bottom:4px}
.lane{display:flex;flex-direction:column;gap:8px;padding:8px;border-radius:14px;background:var(--side);border:.5px solid var(--line);min-width:0}
.lh{display:flex;align-items:center;gap:8px;padding:4px 6px 8px;border-bottom:2px solid var(--c)}.lh b{font-weight:500}.lh small{margin-left:auto;font-size:12px;color:var(--ink2);font-variant-numeric:tabular-nums}
.kc{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:10px;background:var(--card);border:.5px solid var(--rim);box-shadow:var(--shadow)}.kc b{font-weight:500;line-height:18px}
.kc .m{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;color:var(--ink2)}
.pg{display:flex;align-items:center;gap:8px}.pg .track{flex:1}.pg .track i{background:var(--c)}.pg span{font-size:12px;color:var(--ink2);font-variant-numeric:tabular-nums}
.kf{display:flex;align-items:center;gap:8px;min-height:22px}.lane.s4 .kc{opacity:.72}
.kf{flex-wrap:wrap}.task-board-section{font-size:12px;color:var(--ink2);font-weight:500;padding:2px 4px}.chipd.ok{background:color-mix(in srgb,var(--green) 13%,transparent);color:var(--green)}
.pr{display:grid;grid-template-columns:minmax(160px,210px) minmax(420px,1fr) 56px 150px;gap:16px;align-items:center;padding:8px 16px;min-height:56px;border-top:.5px solid var(--line);min-width:860px}
.pr.th{min-height:36px;border-top:0;font-size:12px;color:var(--ink2)}
.pr>:first-child{position:sticky;left:0;z-index:1;background:var(--card);align-self:stretch;margin:-8px 0 -8px -16px;padding:8px 8px 8px 16px;display:flex;align-items:center;gap:10px;min-width:0}
.heat{display:grid;grid-template-columns:repeat(28,minmax(0,1fr));gap:2px}
.heat i{display:flex;align-items:center;justify-content:center;height:24px;border-radius:4px;background:var(--hover);font-style:normal;font-size:11px;font-weight:500;color:var(--ink);font-variant-numeric:tabular-nums}
.heat i:nth-child(7n+1):not(:first-child),.heat span:not(:first-child){margin-left:4px}
.heat i.h1{background:color-mix(in srgb,var(--accent) 24%,var(--card))}.heat i.h2{background:color-mix(in srgb,var(--accent) 52%,var(--card))}.heat i.h3{background:color-mix(in srgb,var(--amber) 62%,var(--card))}.heat i.h4{background:color-mix(in srgb,var(--danger) 66%,var(--card));color:#fff}
.heat i.td{box-shadow:0 0 0 1.5px var(--accent)}.heat span{grid-column:span 7;white-space:nowrap;overflow:hidden}
.load{font-size:20px;line-height:24px;font-weight:500;font-variant-numeric:tabular-nums;text-align:right}.load.warn{color:var(--amber)}.load.zero{color:var(--line2)}
.gsec{display:flex;align-items:center;gap:8px;padding:12px 16px 6px;border-top:.5px solid var(--line);position:sticky;left:0;width:100cqw}.gsec b{font-weight:500;font-size:14px}.gsec small{font-size:12px;color:var(--ink2)}
.qbar{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--ink2);font-variant-numeric:tabular-nums;min-width:0}.qbar .track i{background:var(--accent)}.qbar .track i.warn{background:var(--amber)}.qbar .track i.bad{background:var(--danger)}.qbar .bad{color:var(--danger)}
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
@media (max-width:1100px){.wr{grid-template-columns:minmax(0,1fr) 320px}}
@media (max-width:760px){.wr{grid-template-columns:1fr}.rail{position:static;max-height:none;order:-1}.task-overlay{place-items:end center;padding:0}dialog.pop{width:100%;max-height:calc(100dvh - 16px);border-radius:16px 16px 0 0;border-width:.5px 0 0;padding-bottom:max(16px,env(safe-area-inset-bottom))}
.fcells{grid-template-columns:repeat(4,minmax(0,1fr))}.fc{padding:10px 12px 12px}.fc:nth-child(n+5){border-top:1px solid var(--line)}.fc:nth-child(5){border-left:0}.fc.al:last-child{grid-column:span 2}
.tlw{--lw:128px !important}.tll{padding-left:12px}.pr{grid-template-columns:150px 420px 44px 140px}.ar{grid-template-columns:1fr}.kb{grid-auto-columns:78%}}
@media (max-width:760px){.tlsw{overflow-x:auto;overscroll-behavior-x:contain;-webkit-overflow-scrolling:touch;scrollbar-width:thin;mask-image:linear-gradient(to right,#000 0,#000 calc(100% - 26px),transparent);-webkit-mask-image:linear-gradient(to right,#000 0,#000 calc(100% - 26px),transparent)}.tlsw[data-at-end]{mask-image:none;-webkit-mask-image:none}}`;

const GLYPH={clock:'<circle cx="8" cy="8" r="5.8"></circle><path d="M8 4.8V8l2.2 1.6"></path>',plus:'<path d="M8 3v10M3 8h10"></path>',pen:'<path d="M10.5 3.2l2.3 2.3L6 12.3l-3 .7.7-3z"></path>',
 close:'<path d="M4 4l8 8M12 4l-8 8"></path>',trash:'<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 9h5.8l.6-9"></path>',up:'<path d="M4 9.5 8 5.5 12 9.5"></path>',down:'<path d="M4 6.5 8 10.5 12 6.5"></path>',
 doc:'<path d="M4 2.5h5.5L12 5v8.5H4z"></path><path d="M9.5 2.5V5H12"></path>'};
const COLOR_NAMES={gray:'灰',blue:'蓝',teal:'青',green:'绿',olive:'橄榄',orange:'橙',red:'红',rose:'玫红'};
const hidden=(name,value)=>`<input type="hidden" name="${escape(name)}" value="${escape(value??'')}">`;
const av=(id,nameOf,cls='')=>`<span class="av${cls?' '+cls:''}" style="background:${tint(id)}" aria-hidden="true">${escape(initial(nameOf(id)))}</span>`;
const md=date=>date?Number(date.slice(5,7))+'-'+date.slice(8,10).replace(/^0/,''):'';
const stagePill=stage=>`<span class="stg s${stage.i}"><i></i>${STAGES[stage.i]}${stage.total?`<small>${number(stage.done??0)}/${number(stage.total)}</small>`:''}</span>`;
const pips=stage=>`<span class="pip s${stage.i}" role="img" aria-label="${escape(STAGES[stage.i]+(stage.total?` ${stage.done}/${stage.total}`:''))}">${[1,2,3,4].map(index=>`<i class="${index<stage.i?'d':index===stage.i?'c':''}"></i>`).join('')}<b>${STAGES[stage.i]}</b>${stage.total?`<small>${number(stage.done??0)}/${number(stage.total)}</small>`:''}</span>`;

/**
 * The task table page.
 * @param {object} data Everything the page shows: `base`, `csrf`, `state` (view and filters, see server.mjs; `state.filter` is
 *   the shared people filter, filters.mjs), `rows` (visible tasks with `stage`, `facts` and permissions, already narrowed to the filter's people), `tags`, `groups` (lead → name), `people` (pickers),
 *   `nameOf`, `disabledOf`, `today`, `can` (create, tags), `log` (the record column), `quota` (taskdata `walletsForPeople`, for 人手; null when unknown),
 *   `notice`, `form` (values to show again).
 * @returns {string} Page body.
 */
export function tasksBody(data){
 const {base,state,rows,tags,can,today}=data;
 const link=changes=>{const params=new URLSearchParams();for(const [key,value] of Object.entries({...state.link,...changes}))if(value!==null&&value!==undefined&&value!=='')params.set(key,String(value));const text=params.toString();return base+'/tasks'+(text?'?'+text:'');};
 const scoped=rows.filter(row=>state.q?taskSearchMatch(row,state.q,data):!state.sheet||row.task.sheet===state.sheet);
 const dueStates=new Map(scoped.map(row=>[row.task.id,taskDueState(row,today)]));
 const dueState=row=>dueStates.get(row.task.id);
 const late=row=>dueState(row).kind==='overdue',soon=row=>['today','tomorrow'].includes(dueState(row).kind);
 const shown=scoped.filter(row=>(state.stage===null||row.stage.i===state.stage)&&(state.alert!=='late'||late(row))&&(state.alert!=='soon'||soon(row)));
 const grouping=state.grouping??DEFAULT_TASK_GROUPING;
 const ctx={...data,link,late,soon,dueState,grouping};
 const view=state.view==='candidates'?candidatesView(ctx):state.view==='table'?tableView(shown,ctx):state.view==='board'?boardView(shown,ctx):state.view==='people'?peopleView(shown,ctx):timelineView(shown,ctx);
 const views=[['timeline','时间线'],['table','表格'],['board','看板'],['people','人手'],['candidates','候选']];
 const head=`<div class="head"><h1>任务表</h1><span class="sp"></span>${seg(views.map(([id,label])=>({label,on:state.view===id,href:link({view:id==='timeline'?null:id,open:null,new:null})})),'看法')}
<a class="btn" href="${escape(link({rail:state.rail?null:'log',rf:null,peek:null,set:null,paint:null,drop:null}))}"${state.rail?' aria-current="page"':''}>${icon(GLYPH.clock)}记录</a>${can.create?`<a class="btn" href="${escape(base+'/scripts?upload=tasks#upload')}">上传剧本</a><a class="btn go" href="${escape(link({new:'1',open:null}))}">${icon(GLYPH.plus)}新建</a>`:''}</div>`;
 const filters=`<div class="bar">${seg([{label:'全部',on:!state.sheet||!!state.q,href:link({sheet:null})},...tags.sets.sheet.map(tag=>({label:escape(tag.name),on:!state.q&&state.sheet===tag.id,href:link({sheet:tag.id,q:null})}))],'分表')}
${can.tags?`<a class="ib" href="${escape(link({rail:'tags',set:'sheet'}))}" aria-label="管理分表" title="管理分表">${icon(GLYPH.pen)}</a>`:''}
${state.filter?filterBar(state.filter,{action:base+'/tasks',href:link,keep:Object.entries(state.link).filter(([key])=>!FILTER_KEYS.includes(key))}):''}
<form method="get" action="${escape(base+'/tasks')}">${Object.entries(state.link).filter(([key,value])=>key!=='grouping'&&value!==null&&value!==undefined&&value!=='').map(([key,value])=>hidden(key,value)).join('')}<select class="task-grouping" name="grouping" aria-label="分组方式">${Object.entries(TASK_GROUPINGS).map(([key,label])=>`<option value="${key}"${key===grouping?' selected':''}>${label}</option>`).join('')}</select><noscript><button type="submit" class="btn sm">切换</button></noscript></form>
<form class="sf" method="get" action="${escape(base+'/tasks')}">${Object.entries(state.link).filter(([key,value])=>key!=='q'&&value!==null&&value!==undefined&&value!=='').map(([key,value])=>hidden(key,value)).join('')}<input type="search" name="q" value="${escape(state.q)}" placeholder="搜索" aria-label="搜索所有项目"></form></div>`;
 let form='';
 if(state.new&&can.create)form=newDialog(ctx);
 else if(state.open&&['timeline','table','board'].includes(state.view)){
  const opened=shown.find(row=>row.task.id===state.open);
  if(opened)form=assignDialog(opened,ctx);
 }
 const overlay=form?`<div class="task-overlay">${form}</div>`:'';
 const body=state.view==='candidates'?view:`${flowStrip(scoped,ctx)}${filters}${state.q?`<p class="note" role="status">共找到 ${number(shown.length)} 部</p>`:''}${view}`;
 const workspace=`<div class="wm" data-task-workspace>${body}</div>`;
 return `<style>${TASKS_CSS}</style>${head}${data.notice&&!state.open?`<p class="notice" role="status">${escape(data.notice)}</p>`:''}${data.undo&&!state.open?`<div class="notice gone" role="status"><span>${escape(data.undo.text)}</span><form method="post" action="${escape(base+'/tasks/undo')}">${hidden('csrf',data.csrf)}${hidden('batches',data.undo.batch)}${hidden('back',link({}))}<button class="btn ghost sm" type="submit">撤销</button></form></div>`:''}${state.rail?`<div class="wr">${workspace}${rail(ctx)}</div>`:workspace}${overlay}`;
}

// ---- 候选 (选题数据包, candidates.mjs) ----
const LINE_NAMES={A:'A 线 · 自制剧',B:'B 线 · 番茄小说',C:'C 线 · 换梗'};
// A 线 with the station's 主编选题 marks is grouped by 剧种, each ranked on its own; a confirmed Fanqie IP comes last.
const GENRE_ORDER=['真人','漫剧','AI','剧种不明','转 B 线（番茄 IP）'];
const genreKey=row=>row.marks?.line==='B'||row.fanqieIp==='confirmed'?'转 B 线（番茄 IP）':row.dramaGenre??'剧种不明';
const GAP_WORDS={station:'数据站没接上',hits:'爆款选片没读到',books:'番茄书榜没读到',spend:'没有消耗数据',douyin:'抖音逐日播放还没有，日增按两天读数算',douyin_clips:'部分剧的抖音切片未读到'};
const big=value=>value===null||value===undefined?'—':value>=1e8?(value/1e8).toFixed(1).replace(/\.0$/,'')+'亿':value>=1e4?(value/1e4).toFixed(1).replace(/\.0$/,'')+'万':number(value);
const yuan=fen=>fen===null||fen===undefined?'—':'¥'+big(Math.round(fen/100));
const plus=value=>value===null||value===undefined?'':value<0?`<small class="dn">-${big(-value)}</small>`:`<small class="up">+${big(value)}</small>`;
const fact=(label,value,extra='')=>`<span class="cdf"><small>${label}</small><b>${value}</b>${extra}</span>`;

function candidatesView({base,csrf,candidates,mayBuild,building,nameOf,link,can,segments,state={},categories=DEFAULT_CATEGORIES}){
 const list=candidates??{day:null,days:[],gaps:[],lines:{}};
 const days=seg(list.days.slice(0,7).map(day=>({label:day.slice(5).replace('-','/'),on:day===list.day,href:link({view:'candidates',day})})),'哪天');
 // 风格 (owner 12-07): the data board's 大类 as a filter; A 线 goes by its 剧种, 线 C by the library script's 风格, 线 B has none.
 const styled=seg([{label:'全部',on:!state.category,href:link({view:'candidates',category:null})},...categories.map(item=>({label:escape(item.label),on:state.category===item.id,href:link({view:'candidates',category:item.id})})),{label:'没有风格',on:state.category==='unset',href:link({view:'candidates',category:'unset'})}],'风格');
 const rebuild=mayBuild?`<form method="post" action="${escape(base+'/tasks/candidates/build')}">${hidden('csrf',csrf)}${hidden('back',link({view:'candidates',day:null}))}<button class="btn sm" type="submit"${building?' disabled':''}>${building?'在拼':'重拼'}</button></form>`:'';
 const gaps=list.gaps.length?`<p class="note">${list.gaps.map(gap=>escape(GAP_WORDS[gap]??gap)).join(' · ')}</p>`:'';
 const baseLink=item=>item?`<a class="t" href="${escape(base+'/scripts/'+item.id)}">${escape(item.title)}</a>`:'<span class="note">没有</span>';
 const start=row=>`<span class="cda">${startOf(row)}</span>`;
 const startOf=row=>row.taken?`<span class="note">${escape(nameOf(row.taken.by))} 已开工${row.taken.task?` · <a class="t" href="${escape(base+'/tasks#t'+row.taken.task)}">去看</a>`:''}</span>`
  :can.create?`<form method="post" action="${escape(base+'/tasks/candidates/start')}">${hidden('csrf',csrf)}${hidden('day',list.day)}${hidden('key',row.key)}<button class="btn sm" type="submit">开工</button></form>`:'';
 // 形态 (漫剧 carries the owner's 收藏虚高), and a 受众分组 the system guessed rather than a person chose.
 // A row with the station's marks sits under its 剧种, so the 形态 chip would only repeat the heading.
 const audienceChips=row=>(row.form&&!row.marks?chip(row.form==='漫剧'?'orange':'gray',row.form+(row.form_note?' · '+row.form_note:'')):'')
  +(row.audience_source==='system'&&row.audience_segment!==undecided?`<span class="note" title="${escape((row.audience_evidence??[]).map(item=>`${item.kind}：${item.value}`).join('；'))}">系统分</span>`:'');
 const title=(row,href)=>`<span class="cdn"><span class="cdp">${number(row.position)}</span>${href?`<a class="t" href="${escape(href)}" target="_blank" rel="noopener noreferrer"><b>${escape(row.title)}</b></a>`:`<b>${escape(row.title)}</b>`}</span>`;
 // The station's marks (换梗方案 第 8 项): 新剧, 日增过线, 现代 and the score within its 剧种; a 漫剧's 收藏 is the halved one.
 const marked=row=>row.marks?(row.audience_segment&&row.audience_segment!==undecided?chip('teal',row.audience_segment):'')+(row.marks.isNew?chip('green','新剧'):'')+(row.marks.douyinOverLine?chip('red','日增过百万'):'')
  +(row.marks.modern===true?chip('gray','现代'):'')+(row.marks.score!==null?`<span class="note" title="只在同一剧种里比">分 ${number(row.marks.score)}</span>`:''):'';
 const collected=row=>row.marks?.collectionAdjusted!==null&&row.marks?.collectionAdjusted!==undefined&&row.dramaGenre==='漫剧'?fact('收藏',big(row.marks.collectionAdjusted),`<small title="原收藏 ${escape(number(row.collection))}">打五折</small>`):fact('收藏',big(row.collection));
 // 抖音切片 as the daily build saw them: clips, their likes and hot comments, and 「观众在说」 in one line under the row.
 const clipsLine=clips=>clips?`<span class="cdx"><span>抖音切片 ${number(clips.count)} · 总赞 ${big(clips.likes)} · 热评 ${number(clips.comments)}</span>${clips.audience?`<span class="cd-audience" title="${escape(clips.audience.text)}">观众在说：${escape(clips.audience.text)}</span>${clips.audience.stale?'<span class="note">已过期</span>':''}`:''}</span>`:'';
 const lineA=row=>`<div class="cdr">${title(row,row.url)}<span class="cds">${marked(row)}${audienceChips(row)}${row.qualified?chip('green','过线'):row.unmet?.length?`<span class="note" title="${escape(row.unmet.join('、'))}">${escape(row.unmet[0])}</span>`:''}${row.fanqieIp==='confirmed'&&!row.marks?chip('orange','番茄 IP → B 线'):row.fanqieIp==='suspected'?chip('gray','疑似番茄 IP'):''}${row.completion==='completed'?chip('gray','完结'):''}</span>
${collected(row)}${fact('抖音',row.douyin?big(row.douyin.views):'—',plus(row.douyin?.delta??row.marks?.douyinGain)+(row.douyin?.rising||row.marks?.douyinRising?'<small class="up">在涨</small>':''))}${fact('下沉',row.sink===null?'—':number(row.sink))}${fact('累计消耗',yuan(row.spend?.fen),row.spend_split?`<small>微信系 ${number(row.spend_split.wechat_percent)}%</small>`:'<small title="消耗数据里没有">渠道 —</small>')}${fact('剧本库',baseLink(row.base))}${start(row)}${clipsLine(row.clips)}</div>`;
 const lineB=row=>`<div class="cdr">${title(row,row.url)}<span class="cds">${audienceChips(row)}${row.category?chip('gray',row.category):''}${row.serial?chip(row.serial.includes('完')?'green':'gray',row.serial):''}</span>
${fact('字数',big(row.words))}${fact('在读',big(row.readers),plus(row.readersDelta))}${fact('榜位',row.rank?'#'+number(row.rank):'—')}${fact('',' ')}${fact('剧本库',baseLink(row.base))}${start(row)}</div>`;
 const lineC=row=>`<div class="cdr">${title(row,base+'/scripts/'+row.scriptId)}<span class="cds">${audienceChips(row)}${[...(row.genre??[]),...(row.audience??[])].slice(0,3).map(tag=>chip('teal',tag)).join('')}</span>
${fact('集数',row.episodes?number(row.episodes):'—')}${fact('热度',row.heat?'#'+number(row.heat):'—')}${fact('累计消耗',yuan(row.spend?.fen))}${fact('',' ')}${fact('',' ')}${start(row)}</div>`;
 const render={A:lineA,B:lineB,C:lineC};
 // A 线 with the station's marks goes by 剧种 (GENRE_ORDER). Every other line by 受众, written as the 受众 itself (owner 11-30: no 甲乙丙): the main ones in the file's order, then the
 // others, then any other 受众 text, then 未定. A list built before 11-30 named groups by id, which reads as its name.
 const groups=segments?.segments??[],undecided=segments?.undecided??'未定';
 const order=[...groups.filter(item=>item.main),...groups.filter(item=>!item.main)].map(item=>item.name);
 const groupName=key=>groups.find(item=>item.id===key)?.name??key;
 const rank=key=>{const at=order.indexOf(key);return at>=0?at:key===undecided?order.length+1:order.length;};
 const sections=Object.entries(LINE_NAMES).map(([id,name])=>{
  const rows=list.lines[id]??[];
  const byGenre=id==='A'&&rows.some(row=>row.marks);
  const byGroup=new Map();for(const row of rows){const key=byGenre?genreKey(row):groupName(row.audience_segment??undecided);if(!byGroup.has(key))byGroup.set(key,[]);byGroup.get(key).push(row);}
  const parts=[...byGroup].sort(([a],[b])=>byGenre?GENRE_ORDER.indexOf(a)-GENRE_ORDER.indexOf(b):rank(a)-rank(b)).map(([key,items])=>`<div class="cdg"><b>${escape(key)}</b><span class="note">${number(items.length)}</span></div>${items.map(render[id]).join('')}`).join('');
  return `<div class="card cdl"><div class="cdh"><b>${name}</b><span class="note">${number(rows.length)}</span></div>${rows.length?parts:'<p class="note" style="padding:10px 14px">今天没有</p>'}</div>`;
 }).join('');
 return `<div class="bar">${list.day?days:''}${styled}<span class="sp"></span>${gaps}${rebuild}</div>${list.day?sections:'<div class="card"><p class="note" style="padding:14px">还没有候选单，每天 08:30 自动拼。</p></div>'}`;
}

function flowStrip(list,{state,link,late,soon}){
 const counts=STAGES.map((_,index)=>list.filter(row=>row.stage.i===index).length),lateCount=list.filter(late).length,soonCount=list.filter(soon).length;
 const bar=counts.map((count,index)=>count?`<i class="s${index}" style="flex:${count}"></i>`:'').join('');
 const cells=STAGES.map((name,index)=>`<a class="fc s${index}" href="${escape(link({stage:state.stage===index?null:index,alert:null}))}"${state.stage===index?' aria-current="page"':''}><span class="sl"><i></i>${name}</span><span class="sv${counts[index]?'':' zero'}">${number(counts[index])}</span></a>`).join('');
 return `<div class="flow"><div class="fbar" role="img" aria-label="${escape(STAGES.map((name,index)=>name+' '+counts[index]).join('，'))}">${bar}</div>
<div class="fcells">${cells}<a class="fc al" href="${escape(link({alert:state.alert==='late'?null:'late',stage:null}))}"${state.alert==='late'?' aria-current="page"':''}><span class="sl">逾期</span><span class="sv${lateCount?' bad':' zero'}">${number(lateCount)}</span></a><a class="fc al" href="${escape(link({alert:state.alert==='soon'?null:'soon',stage:null}))}"${state.alert==='soon'?' aria-current="page"':''}><span class="sl">今明两天交</span><span class="sv${soonCount?' warn':' zero'}">${number(soonCount)}</span></a></div></div>`;
}

// ---- cells ----
const tagChip=(tags,id)=>{const tag=id?tags.byId.get(id):null;return tag?`<span class="tg c-${tag.color}">${escape(tag.name)}</span>`:'<span class="note">—</span>';};
function dueChip(row,{dueState},always){
 const {kind,date,daysLate}=dueState(row);
 if(kind==='delivered')return always?'<span class="chipd ok">已交付</span>':'';
 if(kind==='overdue')return `<span class="chipd bad" title="${date}">拖 ${number(daysLate)} 天</span>`;
 if(kind==='today'||kind==='tomorrow')return `<span class="chipd warn" title="${date}">${kind==='today'?'今天交':'明天交'}</span>`;
 return always?(date?`<time class="chipd" datetime="${date}">${date.replaceAll('-','/')}</time>`:'<span class="note">—</span>'):'';
}
const crew=task=>[...new Set([task.editor,...task.gens,task.asset].filter(Boolean))];
const person=(id,nameOf,q)=>id?`<span class="ppl1">${av(id,nameOf,'mini')}<span>${highlightTaskText(nameOf(id),q)}</span></span>`:'<span class="note">—</span>';
const peopleChips=(ids,nameOf,q)=>ids.length?`<span class="task-crew">${ids.map(id=>person(id,nameOf,q)).join('')}</span>`:'<span class="note">—</span>';
const projectHref=(row,{base})=>base+'/project?p='+encodeURIComponent(row.facts.projectName);
const titleOf=(row,ctx)=>{
 const title=highlightTaskText(row.task.title,ctx.state.q);
 if(row.canAssign)return `<a class="task-title" data-task-title title="单击打开详情" href="${escape(openHref(row,ctx))}">${title}</a>`;
 return row.facts.projectOpen?`<a class="t" href="${escape(projectHref(row,ctx))}">${title}</a>`:title;
};
// Each row's project (owner 12-11): 打开项目 when the viewer opens it, 创建项目 when there is none yet (named after the row,
// on the 项目 page's own form); a project another department keeps shows neither.
const projectAction=(row,ctx)=>row.facts.projectOpen?`<a class="pja" href="${escape(projectHref(row,ctx))}">打开项目</a>`
 :row.facts.projectMade?'':`<form class="pja" method="post" action="${escape(ctx.base+'/projects/new')}">${hidden('csrf',ctx.csrf)}${hidden('name',row.facts.projectName)}<button type="submit">创建项目</button></form>`;
const sibChip=(row,{link})=>row.siblings>0?`<a class="sib" href="${escape(link({q:row.task.title}))}">${number(row.siblings+1)} 个风格</a>`:'';
const noDouyin=(row,{tags})=>{const tag=row.task.rights?tags.byId.get(row.task.rights):null;return tag&&tag.name==='不上抖端'?tagChip(tags,tag.id):'';};
const openHref=(row,{link})=>link({open:row.task.id,new:null})+'#t'+row.task.id;
const scrollBar=()=>'<div class="task-scrollbar" data-task-scrollbar hidden><input type="range" min="0" step="1" aria-label="左右滚动"></div>';
const dateCell=(row,field,value,content)=>row.canAssign?`<button type="button" class="task-date-cell" data-task-date="${field}" data-value="${escape(value??'')}" title="双击或按 F2 编辑" aria-label="${field==='start'?'开工':'交付'} ${escape(value??'未填')}">${content}</button>`:content;
function taskTableMenu({base,link,csrf}){
 return `<div class="task-menu" data-task-menu popover hidden><nav aria-label="记录操作"><a class="btn sm" data-task-menu-detail>详情</a><a class="btn sm" data-task-menu-history>记录</a></nav>
<form method="post" hidden action="${escape(base+'/tasks')}" data-task-date-form>${hidden('csrf',csrf)}${hidden('back',link({open:null}))}${hidden('version','')}${hidden('editDate','')}<input type="date" name="dateValue" aria-label="排期日期"><button class="btn sm go" type="submit">保存</button></form></div>`;
}

// ---- 时间线 ----
function timelineView(list,ctx){
 const {nameOf,today,tags,link,state}=ctx,cell=30,defaultWeek=addDays(mondayOf(today),-7),origin=state.timelineWeek??defaultWeek,days=28,todayAt=daysBetween(origin,today);
 const weeks=[0,1,2,3].map(index=>addDays(origin,index*7));
 const at=date=>date?daysBetween(origin,date):null;
 const marks=weeks.map((_,week)=>`<span class="we" style="left:${(week*7+5)*cell}px"></span>`).join('')+[1,2,3].map(week=>`<span class="wl" style="left:${week*7*cell}px"></span>`).join('');
 const lane=row=>{
  const task=row.task,stage=row.stage,start=at(task.start),due=at(ctx.dueState(row).date),people=crew(task);
  const tail=`<b>${STAGES[stage.i]}</b>${stage.total?`<span>${number(stage.done??0)}/${number(stage.total)}</span>`:''}${dueChip(row,ctx,stage.i===4)}${people.length?peopleChips(people,nameOf,state.q):''}`;
  let track=marks;
  if(start!==null&&due!==null&&start<=due){
   const isLate=ctx.late(row),end=Math.min(due+1,days),from=Math.max(start,0);
   const todayPosition=Math.max(0,Math.min(todayAt+.5,days));
   if(due>=0&&start<days)track+=`<span class="gb s${stage.i}${isLate?' late':''}" title="${escape(task.start+' 至 '+task.due)}" style="left:${from*cell+2}px;width:${(Math.min(due,days-1)-from+1)*cell-4}px"><i style="width:${(100*doneShare(stage)).toFixed(1)}%"></i></span>`;
   if(isLate&&end<todayPosition)track+=`<span class="gt" style="left:${Math.max(0,end)*cell}px;width:${(todayPosition-Math.max(0,end))*cell}px"></span>`;
   track+=`<span class="ga s${stage.i}" style="--tail-edge:${(isLate?todayPosition:Math.max(0,end))*cell}px">${tail}</span>`;
  }else if(start!==null||due!==null){
   const eventDay=start??due;
   if(eventDay>=0&&eventDay<days)track+=`<span class="task-milestone" style="left:${(eventDay+.5)*cell-4}px"></span>`;
   const label=start!==null?'开工':'交付';
   track+=`<span class="ga s${stage.i}" style="--tail-edge:${Math.max(0,Math.min(days,eventDay+1))*cell}px"><time datetime="${escape(task.start??task.due)}">${label} ${escape((task.start??task.due).replaceAll('-','/'))}</time>${tail}</span>`;
  }else if(task.week){const week=at(task.week);if(week!==null&&week>-7&&week<days)track+=`<span class="gp" style="left:${Math.max(0,week)*cell+2}px;width:${7*cell-4}px">${stagePill(stage)}</span>`;}
  return `<div class="tlr hitrow${ctx.state.open===task.id?' on':''}" id="t${task.id}"><span class="tll"><b>${titleOf(row,ctx)}</b><span class="sub">${task.episodes?number(task.episodes)+' 集':''}${tagChip(tags,task.style)}${sibChip(row,ctx)}${noDouyin(row,ctx)}</span></span><span class="tlt">${track}</span></div>`;
 };
 const placed=row=>Boolean(row.task.start||ctx.dueState(row).date||row.task.week);
 const order=row=>at(row.task.start)??at(row.task.week)??99;
 const sections=groupTaskRows(list,ctx.grouping,ctx).map(({key,label,rows:all})=>{
  const lanes=all.filter(placed).sort((a,b)=>order(a)-order(b)),waiting=all.filter(row=>!placed(row));
  const load=Array.from({length:days},(_,day)=>{const count=lanes.filter(row=>row.task.start&&row.task.due&&at(row.task.start)<=day&&day<=at(row.task.due)&&row.stage.i<4).length;return count?`<span class="ld${count>=4?' hot':''}" title="${count} 部" style="left:${day*cell+7}px;height:${Math.min(26,count*6)}px"></span>`:'';}).join('');
  const chips=waiting.map(row=>{
   const {task}=row,content=`${stagePill(row.stage)}<b>${highlightTaskText(task.title,state.q)}</b>${task.episodes?`<small>${number(task.episodes)} 集</small>`:''}${dueChip(row,ctx,row.stage.i===4)}`;
   return row.canAssign?`<a class="tchip" data-task-title id="t${task.id}" href="${escape(openHref(row,ctx))}">${content}</a>`:`<span class="tchip" id="t${task.id}">${content}</span>`;
  });
  const tray=chips.length?`<div class="tray"><span class="note">排期未定</span>${chips.join('')}</div>`:'';
  return `<div class="tlr gh"><span class="tll">${key&&ctx.grouping==='group'?av(key,nameOf,'mini'):''}<b>${escape(label)}</b><small>${number(all.length)} 部</small></span><span class="tlt">${load}</span></div>${lanes.map(lane).join('')}${tray}`;
 }).join('');
 const header=`<div class="tlr tlh" style="border-top:0"><span class="tll"></span><span class="tlt"><span class="wkl">${weeks.map(monday=>`<span>${escape(weekName(monday))}<small>${md(monday).replace('-','/')}–${Number(addDays(monday,6).slice(8,10))}</small></span>`).join('')}</span><span class="dys">${Array.from({length:days},(_,day)=>{const date=addDays(origin,day);return `<span class="${day===todayAt?'td':day%7>4?'off':''}"><i>${Number(date.slice(8,10))}</i></span>`;}).join('')}</span></span></div>`;
 if(!list.length)return '<div class="card"><div class="row" style="grid-template-columns:1fr"><span class="note">没有剧</span></div></div>';
 const dates=[['前四周',addDays(origin,-28)],['今天',null],['后四周',addDays(origin,28)]];
 const dateNav=`<nav class="task-dates" aria-label="排期日期">${dates.map(([label,timelineWeek])=>`<a class="btn sm" href="${escape(link({timelineWeek}))}">${label}</a>`).join('')}</nav>`;
 const todayLine=todayAt>=0&&todayAt<days?1.5:0;
 const weekStart=todayLine?Math.floor(todayAt/7)*7:0;
 return `<div>${dateNav}<div class="card cq task-scroll-wrap"><div class="tw tlsw" data-task-scroll data-timeline-scroll="${weekStart*cell}" role="region" aria-label="时间线" tabindex="0"><div class="tlw" style="--lw:232px;--days:${days};--cell:${cell}px;--now:calc(var(--lw) + ${(todayAt+.5)*cell-1}px);--today-line:${todayLine}px">${header}${sections}</div></div>${scrollBar()}</div></div>`;
}

// ---- 表格 ----
function tableView(list,ctx){
 const {tags,nameOf,base,costWord,state}=ctx;
 const head=`<div class="row tk th">${['剧名','阶段','开工','交付','编辑','生成','风格','原小说','小说版权','制作周','剧集','资产师','组别','资产',costWord].map((label,index)=>`<span${index===0?' class="t0"':''}>${escape(label)}</span>`).join('')}</div>`;
 const row=item=>{const task=item.task,facts=item.facts;
  const start=task.start?`<time class="tm" datetime="${escape(task.start)}">${escape(task.start.replaceAll('-','/'))}</time>`:'<span class="tm">—</span>';
  const matches=state.q?[tags.byId.get(task.sheet)?.name,facts.script?.title].filter(Boolean):[];
  const editable=item.canAssign?` data-task-post="${escape(base+'/tasks/'+task.id)}" data-task-version="${task.version}" data-task-history="${escape(ctx.link({rail:'log',rf:task.id})+'#t'+task.id)}"`:'';
  const said=[...matches,task.rename,task.note].filter(Boolean).join(' · '),action=projectAction(item,ctx);
  return `<div class="row tk hitrow${ctx.state.open===task.id?' on':''}" id="t${task.id}"${editable}><span class="t0"><b>${titleOf(item,ctx)}</b>${action||item.siblings||said?`<span>${action}${sibChip(item,ctx)}${said?`<span>${highlightTaskText(said,state.q)}</span>`:''}</span>`:''}</span>
${pips(item.stage)}${dateCell(item,'start',task.start,start)}${dateCell(item,'due',task.due,`<span>${dueChip(item,ctx,true)}</span>`)}${person(task.editor,nameOf,state.q)}${peopleChips(task.gens,nameOf,state.q)}<span>${tagChip(tags,task.style)}</span><span class="note" title="${escape(task.novel??'')}" style="overflow-wrap:anywhere;color:var(--ink)">${highlightTaskText(task.novel||'—',state.q)}</span>${tagChip(tags,task.rights)}<span class="tm">${task.week?escape(weekName(task.week)):'—'}</span><span class="num">${task.episodes?number(task.episodes):'—'}</span>
${person(task.asset,nameOf,state.q)}<span class="note">${escape(task.group?ctx.groups.get(task.group)??'—':'—')}</span>
${facts.assets&&facts.projectSeen?`<a class="t" href="${escape(base+'/assets?p='+encodeURIComponent(facts.projectName))}">${number(facts.assets)} 张</a>`:'<span class="note">—</span>'}
<span class="num${facts.fen===null?' off':''}">${facts.fen===null?'—':'¥'+(facts.fen/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})}</span></div>`;};
 const sections=groupTaskRows(list,ctx.grouping,ctx).map(({key,label,rows})=>{
  const items=[...rows].sort((a,b)=>(a.task.due??'9').localeCompare(b.task.due??'9'));
  const dates=key&&ctx.grouping==='week'?`${key.replaceAll('-','/')}–${addDays(key,6).replaceAll('-','/')} · `:'';
  return `<div class="wkh"><b>${escape(label)}</b><span>${dates}${number(items.length)} 部</span></div>${items.map(row).join('')}`;}).join('');
 return `<div class="card cq task-scroll-wrap"><div class="tw task-table-scroll" data-task-scroll role="region" aria-label="项目表格" tabindex="0">${head}${sections||'<div class="row" style="grid-template-columns:1fr"><span class="note">没有剧</span></div>'}</div>${scrollBar()}</div>${taskTableMenu(ctx)}`;
}

// ---- 看板 ----
function boardView(list,ctx){
 const {tags,nameOf}=ctx;
 const lanes=STAGES.map((name,index)=>{
  const cards=list.filter(row=>row.stage.i===index).sort((a,b)=>(a.task.due??'9').localeCompare(b.task.due??'9'));
  const card=row=>{const task=row.task,people=crew(task);
   return `<div class="kc hitrow s${index}" id="t${task.id}"><b>${titleOf(row,ctx)}</b><span class="m">${task.episodes?number(task.episodes)+' 集':''}${task.group?' · '+escape(ctx.groups.get(task.group)??''):''}${tagChip(tags,task.style)}${noDouyin(row,ctx)}</span>${row.stage.total?`<span class="pg"><span class="track"><i style="width:${(100*Math.min(1,(row.stage.done??0)/row.stage.total)).toFixed(1)}%"></i></span><span>${number(row.stage.done??0)}/${number(row.stage.total)}</span></span>`:''}${people.length||task.due||index===4?`<span class="kf">${people.length?peopleChips(people,nameOf):''}${dueChip(row,ctx,true)}</span>`:''}</div>`;};
  const items=groupTaskRows(cards,ctx.grouping,ctx).map(({label,rows})=>`<div class="task-board-section">${escape(label)}</div>${rows.map(card).join('')}`).join('');
  return `<div class="lane s${index}"><div class="lh"><span class="stg s${index}"><i></i><b>${name}</b></span><small>${number(cards.length)}</small></div>${items}</div>`;
 }).join('');
 return `<div class="kb">${lanes}</div>`;
}

// ---- 人手 ----
function peopleView(list,ctx){
 const sections=groupTaskRows(list,ctx.grouping,ctx);
 if(!sections.length)return peopleSection(list,ctx);
 return sections.map(({label,rows})=>`<section aria-label="${escape(label)}"><div class="task-board-section">${escape(label)} · ${number(rows.length)} 部</div>${peopleSection(rows,ctx)}</section>`).join('');
}
function peopleSection(list,ctx){
 const {groups,nameOf,today,members,quota=null}=ctx,origin=addDays(mondayOf(today),-7),days=28,todayAt=daysBetween(origin,today);
 const ids=[...new Set(list.flatMap(row=>crew(row.task)))];
 const groupOf=id=>[...members].find(([,set])=>set.has(id))?.[0]??'';
 const weeks=[0,1,2,3].map(index=>addDays(origin,index*7));
 const rowOf=id=>{
  const mine=list.filter(row=>crew(row.task).includes(id)),active=mine.filter(row=>row.stage.i<4),dated=active.filter(row=>row.task.start&&row.task.due);
  const perDay=Array.from({length:days},(_,day)=>{const date=addDays(origin,day);return dated.filter(row=>row.task.start<=date&&date<=row.task.due);});
  const peak=Math.max(0,...perDay.map(items=>items.length));
  const cells=perDay.map((items,day)=>`<i class="${items.length?'h'+Math.min(4,items.length):''}${day===todayAt?' td':''}"${items.length?` title="${escape(items.map(row=>row.task.title).join('、'))}"`:''}>${items.length>1?items.length:''}</i>`).join('');
  const roles=[['编辑',mine.filter(row=>row.task.editor===id).length],['生成',mine.filter(row=>row.task.gens.includes(id)).length],['资产',mine.filter(row=>row.task.asset===id).length]].filter(([,count])=>count).map(([label,count])=>label+' '+count).join(' · ');
  // 额度 is the money the person's wallet received (owner 12-04): what is left, or the state when it is spent or never came.
  const w=quota?.people.get(id),[tone,label]=w?walletWords(w.state,quota.mode):['',''],share=w?.received>0?Math.min(1,Math.max(0,(w.received-w.left)/w.received)):0;
  const quotaCell=w?`<span class="qbar" title="${escape(label)}"><span class="track"><i class="${tone==='bad'||tone==='warn'?tone:''}" style="width:${(100*share).toFixed(1)}%"></i></span><span${tone==='bad'?' class="bad"':''}>${w.state==='ok'||w.state==='low'?'剩 '+yuan(w.left):escape(label)}</span></span>`:'<span></span>';
  return {active:active.length,html:`<div class="pr"><span class="who">${av(id,nameOf)}<span class="two"><b>${escape(nameOf(id))}</b><span>${escape(roles)}</span></span></span><span class="heat">${cells}</span><span class="load${peak>=3?' warn':active.length?'':' zero'}">${number(active.length)}</span>${quotaCell}</div>`};
 };
 const keys=[...new Set(ids.map(groupOf))].sort((a,b)=>(a===''?1:0)-(b===''?1:0)||(groups.get(a)??'').localeCompare(groups.get(b)??'','zh-CN'));
 const sections=keys.map(key=>{const rows=ids.filter(id=>groupOf(id)===key).map(rowOf).sort((a,b)=>b.active-a.active);
  return `<div class="gsec">${key?av(key,nameOf,'mini'):''}<b>${escape(key?groups.get(key)??'':'不在组里')}</b><small>${number(rows.length)} 人</small></div>${rows.map(row=>row.html).join('')}`;}).join('');
 const gaps=list.filter(row=>row.stage.i>0&&row.stage.i<4).map(row=>({row,lacks:[['编辑',!row.task.editor],['生成',!row.task.gens.length],['资产师',!row.task.asset]].filter(([,missing])=>missing).map(([label])=>label)})).filter(item=>item.lacks.length);
 const tray=gaps.length?`<div class="tray"><span class="stg s0"><i></i>没人接</span>${gaps.map(({row,lacks})=>row.canAssign?`<a class="tchip" href="${escape(ctx.link({view:'table',open:row.task.id})+'#t'+row.task.id)}">${escape(row.task.title)}<small>缺${lacks.join('、')}</small></a>`:`<span class="tchip">${escape(row.task.title)}<small>缺${lacks.join('、')}</small></span>`).join('')}</div>`:'';
 if(!ids.length&&!gaps.length)return '<div class="card"><div class="row" style="grid-template-columns:1fr"><span class="note">没有人</span></div></div>';
 return `<div class="card cq"><div class="tw"><div class="pr th"><span></span><span class="heat">${weeks.map(monday=>`<span>${escape(weekName(monday))}</span>`).join('')}</span><span style="text-align:right">手上</span><span>额度</span></div>${sections}${tray}</div></div>`;
}

// ---- 分派悬浮窗 ----
function personPicks(name,ids,selected,{nameOf,disabledOf,multi=false}){
 const chosen=new Set([selected].flat().filter(id=>ids.includes(id)));
 return `<div class="picks">${ids.map(id=>`<label><input type="${multi?'checkbox':'radio'}" name="${name}" value="${escape(id)}"${chosen.has(id)?' checked':''}>${av(id,nameOf)}${escape(nameOf(id))}${disabledOf(id)?'（已停用）':''}</label>`).join('')}${!multi?`<label class="np"><input type="radio" name="${name}" value=""${chosen.size?'':' checked'}>没人</label>`:''}</div>`;
}
function tagPicks(set,selected,{tags,canTags}){
 return `<div><div class="picks">${tags.sets[set].map(tag=>`<label class="tagp"><input type="radio" name="${set}" value="${tag.id}"${selected===tag.id?' checked':''}><span class="tg c-${tag.color}">${escape(tag.name)}</span></label>`).join('')}<label class="np"><input type="radio" name="${set}" value=""${selected?'':' checked'}>不选</label></div>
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
<div class="ar"><span>剧名</span><div class="ins"><input type="text" name="title" value="${escape(form.title)}" maxlength="200" required aria-label="剧名"><input type="text" name="rename" value="${escape(form.rename)}" maxlength="200" placeholder="改名" aria-label="改名"><input type="text" name="note" value="${escape(form.note)}" maxlength="500" placeholder="备注" aria-label="备注"></div></div>
<div class="ar"><span>编辑</span>${choices('editor')}</div>
<div class="ar"><span>生成</span>${choices('gens',true)}</div>
<div class="ar"><span>资产师</span>${choices('asset')}</div>
<div class="ar"><span>组别</span><div class="picks">${groupChoices.map(([lead,name])=>`<label class="np"><input type="radio" name="group" value="${escape(lead)}"${form.group===lead?' checked':''}>${escape(name)}</label>`).join('')}${can.allGroups?`<label class="np"><input type="radio" name="group" value=""${form.group?'':' checked'}>不分组</label>`:''}</div></div>
<div class="ar"><span>制作周</span>${weekPicks(form.week,today)}</div>
<div class="ar"><span>排期</span><div class="ins"><label>开工 <input type="date" name="start" value="${escape(form.start??'')}"></label><label>交付 <input type="date" name="due" value="${escape(form.due??'')}"></label></div></div>
${can.scripts?`<div class="ar"><span>剧本</span><div class="ins"><select name="script" aria-label="剧本"><option value="">没选</option>${scripts.map(item=>`<option value="${item.id}"${form.script===item.id?' selected':''}>${escape(item.title)}</option>`).join('')}</select><input type="number" name="episodes" value="${escape(form.episodes??'')}" min="0" max="10000" placeholder="集数" aria-label="集数" style="width:84px">${scriptLinks}</div></div>`:''}
<div class="ar"><span>原小说</span><div class="ins"><input type="text" name="novel" value="${escape(form.novel)}" maxlength="200" placeholder="原小说" aria-label="原小说"><input type="text" name="project" value="${escape(form.project)}" maxlength="100" placeholder="项目名（默认用剧名）" aria-label="项目名"></div></div>
<div class="ar"><span>风格</span>${tagPicks('style',form.style,{tags,canTags:can.tags})}</div>
<div class="ar"><span>小说版权</span>${tagPicks('rights',form.rights,{tags,canTags:can.tags})}</div>
<div class="ar"><span>分表</span>${tagPicks('sheet',form.sheet,{tags,canTags:can.tags})}</div>
<div class="ar"><span>交付</span><div class="picks"><label class="np"><input type="checkbox" name="delivered" value="1"${form.delivered?' checked':''}>交付了</label></div></div>
<div class="pf">${row.facts.projectOpen?`<a class="btn sm" href="${escape(projectHref(row,ctx))}">打开项目</a>`:row.facts.projectMade?'<span></span>':`<button class="btn sm" type="submit" form="pjn${task.id}">创建项目</button>`}<button class="btn dark" type="submit">保存</button></div></form>
${row.facts.projectMade?'':`<form id="pjn${task.id}" method="post" action="${escape(base+'/projects/new')}" hidden>${hidden('csrf',csrf)}${hidden('name',row.facts.projectName)}</form>`}
<div class="pf"><form method="post" action="${escape(base+'/tasks/'+task.id+'/delete')}">${hidden('csrf',csrf)}${hidden('back',link({open:null}))}<button class="btn ghost sm danger" type="submit">${icon(GLYPH.trash)}${task.via==='upload'&&task.script?'删掉这一行和它的剧本':'删掉这一行'}</button></form>
${task.script?`<form method="post" action="${escape(base+'/tasks/'+task.id+'/again')}">${hidden('csrf',csrf)}${hidden('back',link({open:null}))}<select name="style" aria-label="新的风格">${tags.sets.style.filter(tag=>tag.id!==task.style).map(tag=>`<option value="${tag.id}">${escape(tag.name)}</option>`).join('')}</select><button class="btn sm add" type="submit">${icon(GLYPH.plus)}同一份剧本再做一个风格</button></form>`:''}</div>
</dialog>`;
}
function newDialog(ctx){
 const {base,csrf,groups,scripts,tags,link,can,me}=ctx,form=ctx.form?.id==='new'?ctx.form.values:{};
 const choices=[...groups].filter(([lead])=>can.allGroups||lead===me);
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
 if(field==='style'||field==='rights'||field==='sheet')return tagChip(tags,value);
 if(field==='script')return escape(scriptsById.get(value)?.title??'剧本 '+value);
 if(field==='week')return escape(weekName(value));
 if(field==='delivered')return value?'交付了':'<span class="note">没有</span>';
 if(field==='start'||field==='due')return escape(md(value));
 return escape(String(value));
}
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
