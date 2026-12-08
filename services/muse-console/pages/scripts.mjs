/**
 * Script library pages: the list (剧本库), one drama, and one family's 溯源. No script; every dynamic value passes through
 * `escape`. Episodes open in place through `details`.
 *
 * 来源 · 做法 · 溯源 (owner 11-30): a first version shows its 来源 and the station work it was made from; a script made from
 * another shows its 做法 and 上一版, and the 来源 of its first version. 受众 and 标签 are one block with 受众 first.
 * 上线平台 and 授权 are archived: kept and still read by the JSON answers, not shown.
 */
import {escape,number,time,day,seg,icon,ICONS,pill,chip,pager,tint,initial} from '../html.mjs';
import {MUSE,whoReader,whoText} from '../who.mjs';
import {wordCount} from '../words.mjs';
import {unconfirmedFinal,versionsAfterFinal,LOW_DENSITY,KIND_LABELS,WEB_EPISODE_MAX,OFFICIAL_KINDS,SOURCES,METHOD_CODES,SOURCE_CLASSES,sourceClassOf,UPLOAD_SOURCES} from '../scripts.mjs';
import {TAG_KIND_LABELS,SYSTEM,CHOICE_LABELS,valueLabel,SEGMENT_KIND,SEGMENT_LABEL,LINEAGE_LABELS} from '../script-origins.mjs';
import {DEFAULT_CATEGORIES} from '../categories.mjs';

/** Marks the name of an account the organization copy lists as 已停用; its past work keeps the name. */
const STOPPED='<span class="tag">已停用</span>';

/** Extra classes for these pages; the bodies embed it in a style element. */
export const SCRIPTS_CSS=`.head .acts{display:flex;align-items:center;gap:8px;margin-left:4px;padding-left:12px;border-left:1px solid var(--line)}
.btn.outlined{background:var(--card);box-shadow:inset 0 0 0 1px var(--line2)}.btn.outlined:hover{background:var(--hover)}
@media (max-width:760px){.head .acts{border-left:0;padding-left:0;margin-left:0}}
.kept{padding:10px 14px;display:flex;flex-direction:column;gap:8px}.kept textarea{width:100%;min-height:160px;font:inherit;border:.5px solid var(--line2);border-radius:10px;padding:8px;background:var(--main);color:var(--ink)}
.confirm{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 14px}.confirm form{display:inline-flex}.claim{padding:12px 14px;display:flex;flex-direction:column;align-items:flex-start;gap:10px}.claim .relbox{margin:0;align-self:stretch}.claim .rowerr{margin:0}.claimline{display:flex;align-items:center;gap:6px 10px;flex-wrap:wrap}.claimline:not(:has(*)){display:none}.claimline form{display:inline-flex;align-items:center;gap:6px}
.claimline.st>b{font-weight:600;margin-right:2px}.claim .fr{display:inline-flex;align-items:center;gap:6px}.claim .hw{color:var(--ink2)}
.nextline{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px}.nextline .k,.nx .k{color:var(--ink2);font-weight:400}.nextline b{font-weight:600}.nextline .tk{color:var(--link);text-decoration:none;font-size:12px}
.claimgo .btn.go,.nextline .btn.go{height:36px;padding:0 20px;font-size:14px}
.scr{grid-template-columns:minmax(280px,1.6fr) minmax(150px,1fr) minmax(140px,1fr) minmax(80px,.5fr) 72px 64px 84px 48px 24px;min-width:1090px}
.og{display:flex;flex-direction:column;gap:3px;min-width:0;font-size:12px;color:var(--ink2)}.og .l1{flex-wrap:nowrap;min-width:0}.og a{color:var(--link);text-decoration:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.og a:hover{text-decoration:underline;text-underline-offset:2px}.og>span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.aud{display:flex;flex-wrap:wrap;gap:4px;align-items:center;min-width:0}.aud .sys,.sec .sys{font-size:11px;color:var(--ink2)}.tg.aw{background:var(--soft);color:var(--accent)}
.miss{color:var(--amber);font-size:12px;white-space:nowrap}
/* 谁在做 (owner 12-03): under the title every row has the same two lines, who holds it (.st) and what to do (.act), so
   selecting or putting back never moves the rows below. The bar and the tint of a held row are layers behind it. */
.row.scr{position:relative;isolation:isolate}.row.scr::before,.row.scr::after{content:'';position:absolute;z-index:-1;pointer-events:none;opacity:0}
.row.scr::before{left:0;top:0;bottom:0;width:3px;background:var(--accent);transform:scaleY(0)}.row.scr::after{inset:0;background:var(--soft)}
.row.scr.held::before{opacity:1;transform:none}.row.scr.held::after{opacity:1}
.hb,.free{font-weight:500;color:var(--ink)}.av.mini{width:18px;height:18px;font-size:10px}.av.mini.none{box-sizing:border-box;background:none;border:1px dashed color-mix(in srgb,var(--ink) 40%,transparent)}
.two .st{display:flex;align-items:center;gap:6px;min-height:20px}.two .st>*{flex:none}.two .st .hb,.two .st .free{color:var(--ink)}.two .st .hw{flex:0 1 auto;min-width:0}.two .st .pg,.two .act>*{overflow:visible}
.two .act{display:flex;align-items:center;gap:6px;min-height:32px;overflow:visible}.two .act .tk{color:var(--link);text-decoration:none}.two .act a.tk:hover{text-decoration:underline}.two .act .put{margin-left:auto}
.nx{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px 0 12px;border:0;border-radius:999px;background:var(--soft);color:var(--accent);font:inherit;font-size:12px;font-weight:600;text-decoration:none;white-space:nowrap;cursor:pointer}button.nx:hover{background:color-mix(in srgb,var(--accent) 24%,transparent)}
.two .nx span{color:inherit;overflow:visible}.two .nx .k{color:var(--ink2)}.nx .t{font-weight:400;opacity:.85}.nx svg,.btn.go svg{width:13px;height:13px}a.nx:hover{background:color-mix(in srgb,var(--accent) 24%,transparent)}
.btn.go{background:var(--accent);color:#fff;font-weight:600}.btn.go:hover{background:color-mix(in srgb,var(--accent) 86%,#000)}
.btn,.nx{transition:transform .1s ease-out}.btn:active,.nx:active{transform:scale(.96)}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}.l1 form,.act form{display:inline-flex}.btn.sm.scr-act{height:32px;padding:0 14px;font-size:12px}.btn.sm.scr-act.go{padding:0 18px;font-size:13px}.btn.cut{background:var(--danger);color:var(--main)}
@media (pointer:coarse){.btn.sm.scr-act{height:40px;padding:0 16px}.two .act{min-height:40px}.nx{height:36px}}
.rowerr{font-size:12px;color:var(--danger);white-space:normal;animation:ac-fade .16s ease-out backwards}.rowerr a{color:inherit}
.relbox{grid-column:1/-1;display:none;margin:-4px 0 4px}.relbox:target,.relbox.open{display:block}
.relin{position:sticky;left:0;max-width:min(680px,calc(100vw - 48px));display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:10px;background:var(--hover);animation:ac-drop .18s ease-out backwards}
.relin ul{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:3px;font-size:12px}.relin .rb{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.upl{display:none;flex-direction:column;gap:10px;padding:14px 16px}.upl:target,.upl.open{display:flex;animation:ac-drop .18s ease-out backwards}.upl h2{margin:0;font-size:15px;font-weight:600;display:flex;align-items:center;gap:8px}.upl h2 a{margin-left:auto}
.upl label{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--ink2)}.upl input[type=text],.upl textarea{font:inherit;color:var(--ink);background:var(--main);border:.5px solid var(--line2);border-radius:10px;padding:8px}.upl textarea{min-height:200px;resize:vertical}
.upl .src{display:flex;flex-wrap:wrap;gap:6px}.upl .src label{flex-direction:row;align-items:center;gap:4px;color:var(--ink)}.upl .ub{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.upl .err{color:var(--danger);font-size:12px;margin:0}
.upl .prog{display:none;height:3px;border-radius:2px;background:repeating-linear-gradient(90deg,var(--accent) 0 24px,var(--soft) 24px 48px);background-size:48px 3px}.upl[aria-busy=true] .prog{display:block;animation:ac-stripe 1.2s linear infinite}
.scr-act[aria-busy=true],.upl [aria-busy=true]{pointer-events:none}.scr-act[aria-busy=true]::after,.upl button[aria-busy=true]::after{content:'';width:10px;height:10px;border-radius:50%;border:2px solid currentColor;border-right-color:transparent;opacity:0;animation:ac-show 0s .15s forwards,ac-spin .8s linear infinite}
/* The three actions (owner 12-03; continuity-craft, MIT): only transform and opacity move. 我来做, 放回 and 进任务 fade the
   two lines out over the first 30% of --ac-t (library.js) and the new ones in from 50%, never both at once; the bar grows
   or shrinks and the tint fades behind. 上传 fades the panel out, glides what was below it into place and fades the new
   row in with a tint that dies away. A phone takes 1.5 times as long (desktop is 2/3 of mobile). Each animation starts
   from where the screen is, so a second action reverses the first mid-flight; reduced motion keeps a 150 ms fade-in. */
:root{--ac-t:300ms}@media (pointer:coarse){:root{--ac-t:450ms}}
@keyframes ac-fade{from{opacity:0}}@keyframes ac-spin{to{transform:rotate(360deg)}}@keyframes ac-show{to{opacity:1}}@keyframes ac-drop{from{opacity:0;transform:translateY(-8px)}}
@keyframes ac-stripe{to{background-position:48px 0}}@keyframes ac-in{0%,28%{opacity:0;transform:translateY(3px)}to{opacity:1;transform:none}}
@keyframes ac-bar{from{opacity:0;transform:scaleY(0)}}@keyframes ac-unbar{from{opacity:1;transform:none}}@keyframes ac-tint{from{opacity:0}}@keyframes ac-untint{from{opacity:1}}
.row.scr[data-did] .st,.row.scr[data-did] .act,.claim[data-did] .claimline,.claim[data-did] .nextline,.row.scr[data-did=upload]{animation:ac-in calc(var(--ac-t)*.7) ease-out backwards}
.row.scr[data-did=upload] .st,.row.scr[data-did=upload] .act{animation:none}
.row.scr[data-did=select]::before,.row.scr[data-did=upload].held::before{animation:ac-bar calc(var(--ac-t)*1.2) cubic-bezier(.2,.7,.2,1) backwards}.row.scr[data-did=select]::after{animation:ac-tint var(--ac-t) ease-out backwards}
.row.scr[data-did=release]::before{animation:ac-unbar var(--ac-t) ease-in}.row.scr[data-did=release]::after{animation:ac-untint calc(var(--ac-t)*1.5) ease-out}
.row.scr[data-did=upload]:not(.held)::after{animation:ac-untint calc(var(--ac-t)*6) ease-in}
@media (prefers-reduced-motion:reduce){.row.scr[data-did]::before,.row.scr[data-did]::after{animation:none}.row.scr[data-did] .st,.row.scr[data-did] .act,.claim[data-did] .claimline,.claim[data-did] .nextline,.row.scr[data-did=upload],.relin,.upl:target,.upl.open,.rowerr{animation:ac-fade .15s ease-out backwards}
.row.scr[data-did=upload] .st,.row.scr[data-did=upload] .act{animation:none}.btn:active,.nx:active{transform:none}.scr-act[aria-busy=true]::after,.upl button[aria-busy=true]::after{display:none}.upl[aria-busy=true] .prog{animation:none}}
.og a svg{width:12px;height:12px;vertical-align:-2px;margin-right:3px}
.flt label{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--ink2)}
.sec{padding:12px 14px;display:flex;flex-direction:column;gap:8px}.sec h3{margin:0;font-size:12px;font-weight:500;color:var(--ink2);display:flex;align-items:center;gap:8px}.sec h3 a{margin-left:auto;font-weight:400;color:var(--link);text-decoration:none}
.kv3{display:grid;grid-template-columns:52px minmax(0,1fr);gap:7px 12px;font-size:13px;align-items:center}.kv3>span:nth-child(odd){color:var(--ink2)}.kv3 a{color:var(--link);text-decoration:none}.kv3>span{min-width:0;overflow-wrap:anywhere}
.tree{display:flex;flex-direction:column;padding-left:2px}
.nd{position:relative;display:grid;grid-template-columns:16px minmax(0,1fr);gap:8px;padding:4px 0;text-decoration:none;color:inherit}
.nd .dt{position:relative;width:16px;display:flex;justify-content:center}.nd .dt i{width:9px;height:9px;border-radius:50%;margin-top:6px;background:var(--card);border:1.5px solid var(--line2);z-index:1}
.nd .dt::before{content:'';position:absolute;left:7.5px;top:-5px;bottom:-5px;width:1px;background:var(--line2)}
.nd.first .dt::before{top:10px}.nd.last .dt::before{bottom:auto;height:12px}.nd.first.last .dt::before{display:none}
.nd .bx{display:flex;flex-direction:column;gap:2px;min-width:0;padding:4px 8px;border-radius:8px}a.nd:hover .bx{background:var(--hover)}
.nd .bx b{font-weight:500;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.nd .bx span{font-size:11px;color:var(--ink2);display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.nd.here .bx{background:var(--soft)}.nd.here .dt i{background:var(--accent);border-color:var(--accent)}.nd.ext .dt i{border-radius:2px;border-color:var(--ink2)}
.kids{position:relative;margin-left:7.5px;padding-left:14px;border-left:1px solid var(--line2)}.kids .nd .dt::before{display:none}
.kids .nd::before{content:'';position:absolute;left:-14px;top:14px;width:20px;height:1px;background:var(--line2)}
.kids .nd:last-child::after{content:'';position:absolute;left:-15px;top:15px;bottom:0;width:2px;background:var(--card)}
.sec form.te{display:grid;grid-template-columns:52px minmax(0,1fr);gap:6px 12px;align-items:center;font-size:13px}.sec form.te input[type=text],.sec form.te select{height:30px;padding:0 10px;border-radius:8px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit;min-width:0}
.sec .hint{font-size:11px;color:var(--ink2)}
.graph{position:relative;overflow:auto;padding:8px}.graph svg{position:absolute;left:0;top:0;pointer-events:none}
.gn{position:absolute;width:228px;display:flex;flex-direction:column;gap:4px;padding:10px 12px;border:.5px solid var(--rim);border-radius:12px;background:var(--card);box-shadow:var(--shadow);text-decoration:none;color:inherit}
.gn:hover{border-color:var(--accent)}.gn b{font-weight:500;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.gn span{font-size:11px;color:var(--ink2);display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.gn.ext{border-style:dashed;background:transparent;box-shadow:none}.gn.here{border:1.5px solid var(--accent)}
.colh{position:absolute;font-size:11px;color:var(--ink2)}.legend{display:flex;gap:14px;flex-wrap:wrap;font-size:12px;color:var(--ink2);align-items:center}
.eps{grid-template-columns:70px minmax(160px,1fr) 80px;min-width:420px}
.ver{grid-template-columns:50px 90px minmax(120px,1fr) 150px;min-width:520px}
.st2{display:flex;align-items:center;gap:6px}.st2 .dot{justify-self:auto}
.warnline{color:var(--amber);display:inline-flex;align-items:center;gap:4px}
.pv{display:block;font-size:12px;color:var(--ink2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rel{grid-template-columns:minmax(160px,1fr) 80px 110px;min-width:400px}
.facts{display:flex;flex-wrap:wrap;gap:6px 16px;font-size:12px;color:var(--ink2)}.facts b{color:var(--ink);font-weight:500;font-variant-numeric:tabular-nums}.facts a.t b{color:inherit}
.ver a{color:inherit;text-decoration:none}.ver a:hover{text-decoration:underline;text-underline-offset:2px}.ver a[aria-current=page]{color:var(--accent);font-weight:600}
.hov:hover{background:var(--hover)}
details.ep>summary{list-style:none;cursor:pointer}details.ep>summary::-webkit-details-marker{display:none}
details.ep[open]>summary .pv{display:none}
.text{padding:12px 16px 16px 102px;border-top:.5px solid var(--line);white-space:pre-wrap;line-height:22px;font-size:13px;max-width:780px;overflow-wrap:anywhere}
.sf{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.sf input{height:34px;padding:0 12px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit}
.backlink{display:inline-flex;align-items:center;gap:4px;align-self:flex-start;height:28px;padding:0 10px 0 6px;margin:0 0 4px -6px;border-radius:999px;font-size:13px;color:var(--ink2);text-decoration:none}.backlink:hover{background:var(--hover);color:var(--ink)}
.btn.sm{height:28px;padding:0 12px;font-size:12px}.btn.ghost{background:none;color:var(--ink2);padding:0 10px}.btn.dark{background:var(--ink);color:var(--main)}.btn.dark:hover{background:color-mix(in srgb,var(--ink) 86%,var(--main))}
.head form{display:contents}.text .btn{float:right;margin:0 0 8px 12px;white-space:nowrap}
.edit{display:flex;flex-direction:column;gap:8px;padding:12px 16px 16px 102px;border-top:.5px solid var(--line)}
.edit textarea{width:100%;max-width:780px;min-height:320px;padding:10px 12px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit;line-height:22px;resize:vertical}
.edit .rowb{display:flex;gap:8px;align-items:center}.edit .err{margin:0;font-size:12px;color:var(--danger)}
.notice{margin:0;padding:8px 12px;border-radius:10px;background:color-mix(in srgb,var(--amber) 14%,transparent);color:var(--ink);font-size:12px}
.flt{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.flt select{height:32px;max-width:160px}
.orig{display:grid;grid-template-columns:auto 1fr;gap:6px 16px;padding:12px 16px;font-size:13px}.orig>span:nth-child(odd){color:var(--ink2)}.orig a{color:var(--accent)}
.chain{display:flex;flex-wrap:wrap;gap:4px 8px;align-items:center}.chain a{color:inherit}
.tags{padding:12px 16px;display:flex;flex-direction:column;gap:8px}.tags .kv2{display:grid;grid-template-columns:44px 1fr;gap:6px 12px;align-items:center;font-size:13px}.tags .kv2>span:nth-child(odd){color:var(--ink2)}
.tags .vals{display:flex;flex-wrap:wrap;gap:6px;align-items:center}.tags .sys{font-size:11px;color:var(--ink2)}
.tags form.te{display:grid;grid-template-columns:44px minmax(0,1fr);gap:6px 12px;align-items:center;font-size:13px}.tags form.te input[type=text]{height:30px;padding:0 10px;border-radius:8px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit}
.tlog{font-size:12px}.tlog .row{grid-template-columns:120px 90px 44px minmax(0,1fr) 120px;min-width:560px}.tlog form{display:inline-flex}.tlog s{color:var(--ink2)}
.reader{display:grid;grid-template-columns:minmax(240px,300px) fit-content(200px) minmax(0,1fr);gap:20px;align-items:start}.reader>.rnav{min-width:68px}
.rinfo,.rnav{position:sticky;top:16px;max-height:calc(100vh - 32px);min-width:0}.rinfo>.rcol{display:flex;flex-direction:column;gap:12px;max-height:calc(100vh - 32px);overflow:auto;scrollbar-width:thin}
.rinfo .facts{flex-direction:column;gap:6px;padding:12px 14px;border:.5px solid var(--rim);border-radius:12px;background:var(--card)}
.rlist{position:relative;display:flex;flex-direction:column;max-height:calc(100vh - 32px);overflow:auto;scrollbar-width:thin;padding:2px}
.rlist a{position:relative;z-index:1;display:flex;align-items:baseline;gap:8px;min-height:32px;padding:6px 12px 6px 14px;border-radius:8px;color:var(--ink2);text-decoration:none;font-size:13px}
.rlist a:hover{color:var(--ink)}.rlist a[aria-current]{color:var(--ink);font-weight:500}
.rlist .en{min-width:3ch;text-align:right;font-variant-numeric:tabular-nums}.rlist .et{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.rlist .et:empty{display:none}
.rlist .ind{position:absolute;z-index:0;left:2px;right:2px;top:0;height:32px;border-radius:8px;background:var(--thumb);box-shadow:var(--thumb-shadow);transition:transform .24s cubic-bezier(.2,.7,.2,1),height .24s}
.rlist .ind::before{content:'';position:absolute;left:0;top:8px;bottom:8px;width:3px;border-radius:2px;background:var(--accent)}
.rtext{min-width:0;display:flex;flex-direction:column}.rtext section{scroll-margin-top:16px;padding:4px 0 20px;border-bottom:.5px solid var(--line)}
.rinfo .ver{grid-template-columns:40px 64px minmax(0,1fr);min-width:0;min-height:44px;gap:10px}.rinfo .ver>:nth-child(4){display:none}
.rtext h2{display:flex;align-items:baseline;gap:10px;margin:16px 0 10px;font-size:15px;font-weight:600}.rtext h2 .en{color:var(--accent);font-variant-numeric:tabular-nums}.rtext h2 .ec{margin-left:auto;font-size:12px;font-weight:400;color:var(--ink2)}
.rtext .text{padding:0;border-top:0;max-width:820px;font-size:14px;line-height:26px}.rtext .edit{padding:0;border-top:0}
details.fold>summary{list-style:none;cursor:pointer;margin-bottom:8px}details.fold>summary::-webkit-details-marker{display:none}
@media (min-width:1101px){details.fold>summary{display:none}}
@media (max-width:1100px){.reader{grid-template-columns:1fr}.rinfo,.rnav{position:static;max-height:none}.rinfo>.rcol{max-height:none}.rlist{max-height:40vh}}
@media (prefers-reduced-motion:no-preference){html{scroll-behavior:smooth}}@media (prefers-reduced-motion:reduce){.rlist .ind{transition:none}}
@media (max-width:760px){.text,.edit{padding-left:16px}}`;

const STATUS={final:['ok','定稿'],transcribing:['run','转写中'],adapting:['run','改编中'],checking:['warn','待查'],missing:['off','缺说明']};
// Each platform keeps one tint so a list reads at a glance.
const PLATFORMS={hongguo:['red','红果'],douyin:['teal','抖音'],fanqie:['orange','番茄'],qimao:['blue','七猫'],lvpaopao:['green','绿泡泡']};
const platformChip=platform=>platform?chip(...(PLATFORMS[platform]??['gray',platform])):'';
const officialChip=kind=>OFFICIAL_KINDS.includes(kind)?chip('green','正版'):'';
// 做法 of every other script; a transcription is the usual kind and stays quiet in grey.
const KIND_TINTS={transcribe:'gray',swap:'orange',adapt:'blue',refine:'teal',jubian:'rose',original:'olive'};
const kindChip=kind=>KIND_TINTS[kind]?chip(KIND_TINTS[kind],KIND_LABELS[kind]):'';
const SPENDS=[['lt1w','1 万以下'],['1w-10w','1–10 万'],['10w-100w','10–100 万'],['gt100w','100 万以上']];
const yuanText=value=>'¥'+Number(value).toLocaleString('zh-CN',{maximumFractionDigits:0});
const WARN='<path d="M8 2.2 14.3 13H1.7zM8 6.5v3.2M8 11.4h.01"></path>';
// How a version came in; the cloud library copy is the usual way and gets no word.
const VERSION_SOURCES={workshop:'剧本工坊',web:'网页',muse:'Muse'};
const FILTERS=[['','全部'],['mine','我的'],['final','定稿'],['transcribing','转写中'],['adapting','改编中'],['checking','待查'],['archived','已归档']];
// The episodes a version changed: 第 3 集, 第 35–40 集, 第 1、5 集, or how many when they are scattered.
function changedText(orders){
 if(!orders?.length)return '';
 const runs=[];for(const order of orders){const last=runs.at(-1);if(last&&order===last[1]+1)last[1]=order;else runs.push([order,order]);}
 return runs.length>3?number(orders.length)+' 集':'第 '+runs.map(([a,b])=>a===b?number(a):number(a)+'–'+number(b)).join('、')+' 集';
}
const SORTS=[['heat','按热度'],['finished','按完成时间'],['chars','按字数']];
const query=params=>{const search=new URLSearchParams();for(const [key,value] of Object.entries(params))if(value)search.set(key,value);const text=search.toString();return text?'?'+text:'';};

// Where an official script came from: 剧目 and 上线剧名 when they differ from the title, accumulated spend, unsplit text.
function originFacts(origin,title,kind){
 if(!origin)return '';
 if(kind==='jubian')return (origin.projects??[]).map(item=>`<span>项目 <b>${escape(item.name??String(item.id))}</b></span>`).join('')+(origin.episodesSplit===false?'<span>'+chip('gray','未分集')+'</span>':'');
 const names=[['剧目',origin.originalTitle],['上线剧名',origin.onlineTitle]].filter(([,value])=>value&&value!==title).map(([label,value])=>`<span>${label} <b>${escape(value)}</b></span>`).join('');
 const spend=typeof origin.spendYuan==='number'?`<span>累计消耗 <b>${escape(yuanText(origin.spendYuan))}</b>${origin.spendThrough?' · 截至 '+escape(origin.spendThrough):''}</span>`:'';
 return names+spend+(origin.episodesSplit===false?'<span>'+chip('gray','未分集')+'</span>':'')+'<span>剧壳导入</span>';
}

// 来源 tints follow the platform tints; 做法 keep the tints the old kinds had, and a 做法 Muse named itself is grey.
const SOURCE_TINTS={douyin_video:'teal',hongguo_video:'red',lvpaopao_video:'green',qimao_novel:'blue',fanqie_novel:'orange',shell:'green',jubian:'rose',original:'olive',video:'gray'};
const sourceChip=key=>key?chip(SOURCE_TINTS[key]??'gray',SOURCES[key]??key):'';
const METHOD_TINTS=Object.fromEntries(Object.values(METHOD_CODES).map((name,index)=>[name,['orange','blue','teal'][index]]));
const methodChip=name=>name?chip(METHOD_TINTS[name]??'gray',name):'';
// 来源大类 (owner 12-03): 自写, 剧壳导入, 商务购本, 其他; 其他 also names its 来源.
const CLASS_TINTS={own:'green',shell:'teal',purchase:'rose',other:'gray'};
const classChip=kind=>chip(CLASS_TINTS[kind],SOURCE_CLASSES[kind]);
const PENDING={source:'来源待补',method:'做法待补',parent:'上一版待补'};
const LINK_ICON='<path d="M6.5 9.5 9.5 6.5M7 4.5l1-1a2.5 2.5 0 0 1 3.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 0 1 4.5 9l1-1"></path>';
// The data board searched for the station work a first version was made from.
const workHref=(base,drama)=>drama?.workId?base+'/data'+query({platform:drama.platform??drama.workId.split(':')[0],q:drama.title??'',open:drama.workId}):null;
const workText=drama=>drama?(drama.title?`《${drama.title}》`:drama.workId??''):'';
// Who wrote a value: the system, Muse's inference, or the account.
const byText=(mark,nameOf)=>!mark?'':mark.inferred?'Muse 推断':mark.by===SYSTEM?'系统':nameOf(mark.by);
// A 上一版 the server guessed from the drama, or Muse inferred, is marked, so a guess never reads as a fact.
const guessed='<span class="tg c-gray">推测</span>';
const scriptHref=(base,id,version)=>base+'/scripts/'+id+(version?'?version='+version:'');
const parentText=parent=>`${parent.title??'#'+parent.id}${parent.version?' v'+number(parent.version):''}`;

// 来源 · 做法 of one list row: a first version's 来源 and its work, or a made script's 做法, 上一版 and the 来源 it comes from.
function originCell(base,facts){
 if(!facts)return '<span class="og"><span class="note">—</span></span>';
 const pending=facts.pending?`<span class="miss">${PENDING[facts.pending]}</span>`:'';
 if(facts.method||facts.parent){
  const parent=facts.parent?`<a href="${escape(scriptHref(base,facts.parent.id,facts.parent.version))}">← ${escape(parentText(facts.parent))}</a>${facts.parent.inferred?guessed:''}`:'';
  const from=facts.origin.source||facts.origin.drama?`<span>源自 ${escape([SOURCES[facts.origin.source]??'来源待补',facts.origin.drama?.title??facts.root?.title].filter(Boolean).join(' · '))}</span>`:'';
  return `<span class="og"><span class="l1">${classChip('own')}${methodChip(facts.method?.value)}${parent}${pending}</span>${from}</span>`;
 }
 const href=workHref(base,facts.origin.drama),text=workText(facts.origin.drama);
 const work=href?`<a href="${escape(href)}">${icon(LINK_ICON)}${escape(text)}</a>`:text?`<span>${escape(text)}</span>`:'';
 const kind=sourceClassOf(facts);
 // 其他 also says which 来源 it is, unless that 来源 is 其他 itself.
 return `<span class="og"><span class="l1">${classChip(kind)}${kind==='other'&&facts.source?.value!=='other'?sourceChip(facts.source?.value):''}${pending}</span>${work}</span>`;
}

// 受众 first (owner 11-30), then 题材 and 标签; a kind only the system filled says so.
const systemOnly=list=>list.length&&list.every(tag=>tag.by===SYSTEM)?'<span class="sys">系统</span>':'';
// 风格 (owner 12-07): the data board's 大类, shown with the station's names; 「默认」 says it took the configured default, 「推断」 that Muse inferred it.
const CATEGORY_COLOR={manju:'teal',ai:'blue',real:'green'};
function categoryChip(row,categories=DEFAULT_CATEGORIES){
 const found=row.category?categories.find(item=>item.id===row.category):null;
 if(!found)return '<span class="tg c-gray">风格未分</span>';
 const mark=row.category_inferred?'<span class="sys">推断</span>':row.category_by===SYSTEM?'<span class="sys" title="新剧本没写风格，按配置的默认风格记的，人改了就不再动">默认</span>':'';
 return `${chip(CATEGORY_COLOR[found.id],found.label)}${mark}`;
}
function audienceChips(tags,category=''){
 const audience=tags.audience.length?tags.audience.map(tag=>`<span class="tg aw">${escape(tag.value)}</span>`).join('')+systemOnly(tags.audience):'<span class="tg c-gray">受众未定</span>';
 return `<span class="aud">${category}${audience}${tags.genre.map(tag=>chip('gray',tag.value)).join('')}${tags.custom.map(tag=>chip('blue',tag.value)).join('')}</span>`;
}

// 来源, 做法, 受众, 标签, 组, the original drama's spend and 待补; each select's first option names it and means 不限.
function filterForm({base,status,sort,q,tab,filters,options}){
 const select=(name,label,pairs)=>`<select name="${name}" aria-label="${escape(label)}"><option value="">${escape(label)}</option>${pairs.map(([value,text])=>`<option value="${escape(value)}"${filters[name]===value?' selected':''}>${escape(text)}</option>`).join('')}</select>`;
 // The search box belongs to this form (see scriptsBody), so a typed word goes with the filters and a filter goes with Enter in the box.
 const keep=Object.entries({status,sort,who:tab==='all'?'':tab,category:filters.category??''}).filter(([,value])=>value).map(([name,value])=>`<input type="hidden" name="${name}" value="${escape(value)}">`).join('');
 const any=['source','method','audience','group','tag','spend','pending'].some(name=>filters[name]);
 return `<form class="flt" id="scripts-filter" method="get" action="${escape(base+'/scripts')}">${keep}${select('source','来源',Object.entries(SOURCES))}${select('method','做法',(options.methods??[]).map(name=>[name,name]))}${select('audience','受众',[...(options.audiences??[]).map(name=>[name,name]),['unset','受众未定']])}
${options.tags.length?select('tag','标签',options.tags.map(name=>[name,name])):''}${options.groups.length?select('group','组',options.groups.map(name=>[name,name])):''}${select('spend','原剧消耗',SPENDS)}<label><input type="checkbox" name="pending" value="1"${filters.pending?' checked':''}>只看待补</label>
<button class="btn sm" type="submit">筛选</button>${any?`<a class="btn ghost sm" href="${escape(base+'/scripts'+query({status,sort,q,who:tab==='all'?null:tab}))}">清除</a>`:''}</form>`;
}

// 溯源 (owner 11-30, like Obsidian): the station work, the 上一版 chain up to the first version, this script, and the
// scripts made from it; every step opens.
function lineageCard({base,here,script,lineage,children,facts,lineageOf}){
 const drama=facts?.origin.drama;
 if(!drama&&!lineage.length&&!children.length)return '';
 const chipOf=id=>{const found=lineageOf(id);return found?.method?methodChip(found.method.value):sourceChip(found?.source?.value);};
 const node=(cls,title,meta,href)=>{const inner=`<span class="dt"><i></i></span><span class="bx"><b>${escape(title)}</b><span>${meta}</span></span>`,name=['nd',cls].filter(Boolean).join(' ');
  return href?`<a class="${name}" href="${escape(href)}">${inner}</a>`:`<div class="${name}">${inner}</div>`;};
 const steps=[];
 if(drama)steps.push(['ext',workText(drama)+' 原剧',[drama.platform?platformChip(drama.platform):'',drama.workId?escape(drama.workId):''].filter(Boolean).join(' '),workHref(base,drama)]);
 for(const step of [...lineage].reverse())steps.push(['',step.title+(step.version?' v'+number(step.version):''),chipOf(step.id)+(step.inferred?guessed:''),scriptHref(base,step.id,step.version)]);
 steps.push(['here',script.title+'（这份）',chipOf(script.id),null]);
 const chain=steps.map(([cls,title,meta,href],index)=>node([cls,index===0?'first':'',index===steps.length-1&&!children.length?'last':''].filter(Boolean).join(' '),title,meta,href)).join('');
 const kids=children.length?`<div class="kids">${children.map(child=>node('',child.title,chipOf(child.id)+(child.inferred?guessed:''),scriptHref(base,child.id))).join('')}</div>`:'';
 return `<div class="card sec"><h3>溯源<a href="${escape(here+'/lineage')}">看整张图 →</a></h3><div class="tree">${chain}${kids}</div></div>`;
}

// 来源 · 做法: a first version's 来源 and work, or a made script's 做法, 上一版 and the 来源 it comes from; then the drama's
// video, spend and heat, who made it and in which group. People who may change the script correct 来源, 原剧, 做法 and
// 上一版 here; each change is logged and can be taken back.
// Who saved a list row's or a family node's current version.
const rowWho=(who,row)=>who.version({source:row.source,submitted_by:row.submitted_by,account:row.submitted_account,bot:row.submitted_bot});
// 剧壳导入 and 剧变 are where an import came from, not a Bot.
const IMPORTS=new Set(['剧壳导入','剧变']);

function originCard({base,here,origin,initialVersion,facts,canEdit,csrf,nameOf,who=whoReader({nameOf}),disabledOf=()=>false,methods=[],kind=null}){
 const rows=[];
 const add=(label,html)=>{if(html)rows.push(`<span>${label}</span><span>${html}</span>`);};
 const by=mark=>mark?` <span class="sys">${escape(byText(mark,nameOf))}</span>`:'';
 const pending=kind=>facts?.pending===kind?` <span class="miss">${PENDING[kind]}</span>`:'';
 const drama=facts?.origin.drama,href=workHref(base,drama);
 const dramaLink=drama?(href?`<a href="${escape(href)}">${escape(workText(drama))}</a>`:escape(workText(drama))):'';
 if(facts?.method||facts?.parent){
  add('源自',[sourceChip(facts.origin.source),dramaLink].filter(Boolean).join(' ')||'<span class="note">—</span>');
  add('做法',(methodChip(facts.method?.value)||'<span class="note">—</span>')+by(facts.method)+pending('method'));
  add('上一版',facts.parent?`<a href="${escape(scriptHref(base,facts.parent.id,facts.parent.version))}">${escape(parentText(facts.parent))}</a>${facts.parent.inferred?' '+guessed:''}`:'<span class="miss">上一版待补</span>');
 }else{
  add('来源',(sourceChip(facts?.source?.value)||'<span class="note">—</span>')+by(facts?.source)+pending('source'));
  add('原剧',dramaLink);
 }
 add('原剧视频',origin?.video_url?`<a href="${escape(origin.video_url)}" target="_blank" rel="noopener noreferrer">平台页面</a>`:'');
 add('原剧消耗',typeof origin?.spend_fen==='number'?escape(yuanText(origin.spend_fen/100))+(origin.spend_through?` <span class="note">截至 ${escape(origin.spend_through)}</span>`:''):'');
 add('热度',origin?.heat_rank||typeof origin?.heat_value==='number'?[origin.heat_rank?'#'+number(origin.heat_rank):'',typeof origin.heat_value==='number'?number(origin.heat_value):'',origin.heat_fetched_at?`<span class="note">${escape(day(origin.heat_fetched_at))}</span>`:''].filter(Boolean).join(' · '):'');
 const startedWithMuse=initialVersion?.source==='muse'&&initialVersion.account&&initialVersion.account===origin?.made_by_account;
 const bot=origin?.made_by_bot??(startedWithMuse?(initialVersion.bot??MUSE):null);
 const madeBy=origin?.made_by_account??null;
 add('谁做的',IMPORTS.has(bot)?escape(bot):madeBy||bot?escape(who.of({account:madeBy,bot,cloud:!madeBy&&kind==='transcribe'}))+(madeBy&&disabledOf(madeBy)?' '+STOPPED:''):'');
 add('组',origin?.group_name?escape(origin.group_name):'');
 const own=facts?.source?.value??'';
 const edit=canEdit?`<details><summary class="btn ghost sm">改来源 · 做法</summary><form class="te" method="post" action="${escape(here+'/tags')}">${csrf}
<span>来源</span><select name="lineage_source" aria-label="来源"><option value="">（再做的版本不填）</option>${Object.entries(SOURCES).filter(([key])=>key!=='video').map(([key,label])=>`<option value="${key}"${own===key?' selected':''}>${escape(label)}</option>`).join('')}</select>
<span>原剧</span><input type="text" name="lineage_work" value="${escape(origin?.drama_work_id??'')}" placeholder="数据站作品编号，如 hongguo:7301928" aria-label="原剧">
<span>做法</span><input type="text" name="lineage_method" list="script-methods" value="${escape(facts?.method?.value??'')}" placeholder="换梗、改编、精修，或新的做法" aria-label="做法"><datalist id="script-methods">${[...new Set([...Object.values(METHOD_CODES),...methods])].map(name=>`<option value="${escape(name)}"></option>`).join('')}</datalist>
<span>上一版</span><input type="text" name="lineage_parent" value="${escape(facts?.parent?`${facts.parent.id}@${facts.parent.version??''}`:'')}" placeholder="剧本编号@第几版，如 12@3" aria-label="上一版">
<span></span><span><button class="btn sm dark" type="submit">保存</button></span></form></details>`:'';
 return `<div class="card sec" id="origin"><h3>来源 · 做法</h3><div class="kv3">${rows.join('')}</div>${edit}</div>`;
}

const ACTIONS={set:'改',guess:'系统猜',hand_in:'Muse 交稿',undo:'撤回',restore:'恢复',migrate:'按旧字段填',infer:'Muse 推断',default:'按默认风格记',folder:'说明文件写的',decide:'主人定'};
const listText=(kind,values)=>values.length?values.map(value=>valueLabel(kind,value)).join('、'):'（空）';
const kindLabel=kind=>TAG_KIND_LABELS[kind]??CHOICE_LABELS[kind]??LINEAGE_LABELS[kind]??(kind===SEGMENT_KIND?SEGMENT_LABEL:'');

// 受众与标签 (owner 11-30): 受众 first, as plain text (common ones are suggested, any other is fine), then 题材 and 标签.
// 记录 lists every change of these and of 来源 · 做法, with 撤回 (while it still holds) and 恢复.
function tagsCard({here,tags,tagLog,canEdit,csrf,nameOf,audiences=[],category=null,categories=DEFAULT_CATEGORIES}){
 if(!tags)return '';
 const marks=list=>{const people=[...new Set(list.map(tag=>tag.by===SYSTEM?'系统':nameOf(tag.by)))];return people.length?`<span class="sys">${escape(people.join('、'))}</span>`:'';};
 const style=categoryChip({category:category?.value??null,category_by:category?.by??null,category_inferred:category?.inferred?1:0},categories);
 const view=`<div class="aud"><span class="note">风格</span>${style}</div><div class="aud">${tags.audience.length?tags.audience.map(tag=>`<span class="tg aw">${escape(tag.value)}</span>`).join('')+marks(tags.audience):'<span class="tg c-gray">受众未定</span>'}</div>${tags.genre.length||tags.custom.length?`<div class="aud">${tags.genre.map(tag=>chip('gray',tag.value)).join('')}${tags.custom.map(tag=>chip('blue',tag.value)).join('')}${marks([...tags.genre,...tags.custom])}</div>`:''}`;
 const edit=canEdit?`<details><summary class="btn ghost sm">改</summary><form class="te" method="post" action="${escape(here+'/tags')}">${csrf}<span>风格</span><select name="choice_category" aria-label="风格"><option value="">未分</option>${categories.map(item=>`<option value="${item.id}"${category?.value===item.id?' selected':''}>${escape(item.label)}</option>`).join('')}</select>${['audience','genre','custom'].map(kind=>`<span>${TAG_KIND_LABELS[kind]}</span><input type="text" name="values_${kind}" value="${escape(tags[kind].map(tag=>tag.value).join('、'))}" aria-label="${TAG_KIND_LABELS[kind]}">`).join('')}${audiences.length?`<span></span><span class="hint">常用受众：${escape(audiences.join('、'))}；也可以直接写别的</span>`:''}<span></span><span><button class="btn sm dark" type="submit">保存</button></span></form></details>`:'';
 const who=actor=>actor===SYSTEM?'系统':escape(nameOf(actor));
 const log=tagLog.length?`<details><summary class="btn ghost sm">记录</summary><div class="tw tlog">${tagLog.map(entry=>`<div class="row"><span class="note">${escape(time(entry.at))}</span><span>${who(entry.actor)}</span><span>${kindLabel(entry.kind)}</span><span>${entry.undone?'<s>':''}${escape(ACTIONS[entry.action]??entry.action)}：${escape(listText(entry.kind,entry.before))} → ${escape(listText(entry.kind,entry.after))}${entry.undone?'</s>':''}</span><span>${canEdit?(entry.canUndo?`<form method="post" action="${escape(here+'/tags/undo')}">${csrf}<input type="hidden" name="entry" value="${entry.id}"><button class="btn ghost sm" type="submit">撤回</button></form>`:'')+`<form method="post" action="${escape(here+'/tags/restore')}">${csrf}<input type="hidden" name="entry" value="${entry.id}"><button class="btn ghost sm" type="submit">恢复</button></form>`:''}</span></div>`).join('')}</div></details>`:'';
 return `<div class="card sec" id="tags"><h3>受众与标签</h3>${view}<div class="flt">${edit}${log}</div></div>`;
}

// Who holds a drama (owner 12-03): the group, then 「人名 · Bot名」 (R55; the name alone when they clicked 我来做
// themselves, marked 已停用 when that account stopped) and the day, then how many episodes have a video, or 已开工. Nobody
// holding it reads 没人做 beside an empty badge. A held row also carries a bar and a tint (`.held`).
const mini=(id,name)=>`<span class="av mini" style="background:${tint(id)}" aria-hidden="true">${escape(initial(name))}</span>`;
const FREE='<span class="av mini none" aria-hidden="true"></span><span class="free">没人做</span>';
const tasksHref=(base,id)=>base+'/tasks?view=table#t'+id;
const ARROW='<path d="M3 8h9.5M8.5 4l4 4-4 4"></path>';
function holderText(claim){
 const person=(claim.groupName?escape(claim.name):'')+(claim.mine?'（你）':'')+(claim.disabled?' '+STOPPED:'');
 return person?whoText(person,claim.bot?escape(claim.bot):null):claim.bot?escape(claim.bot):'';
}
const progressChip=hold=>hold?.progress?`<span class="pg">${chip('teal',`出片 ${number(hold.progress.done)}${hold.progress.total?'/'+number(hold.progress.total):''} 集`)}</span>`
 :hold?.started?`<span class="pg" title="先在任务表撤掉开工的那一行才能放回">${chip('orange','已开工')}</span>`:'';
const claimChip=(claim,hold)=>{
 if(!claim)return FREE;
 const detail=[holderText(claim),claim.at?escape(day(claim.at)):''].filter(Boolean).join(' · ');
 return `${mini(claim.account,claim.name)}<span class="hb">${escape(claim.groupName?claim.groupName+'已选':claim.name+'已选（待归组）')}</span>${detail?`<span class="hw">· ${detail}</span>`:''}${progressChip(hold)}`;
};
// The rows a held drama has in the task table: 「任务 #12」 for those who see the row, 已进任务 for those who do not.
const taskChips=(base,hold)=>{
 if(!hold?.tasks?.length)return '';
 const seen=hold.tasks.filter(task=>task.id!==null);
 return seen.length?seen.map(task=>`<a class="tk" href="${escape(tasksHref(base,task.id))}">任务 #${task.id}</a>`).join(''):`<span class="tk">${chip('blue','已进任务')}</span>`;
};
// 下一步 (owner 12-03): what the drama needs next and the task row to go to, read by `guideReader` (taskdata.mjs) and
// absent when nothing says it. 进任务 is a button of its own.
const nextStep=hold=>hold?.nextStep&&hold.nextStep.key!=='task'?hold.nextStep:null;
function nextPill(base,step){
 const inner=`<span class="k">下一步</span>${escape(step.label)}${step.task!==null?`<span class="t">任务 #${step.task}</span>`:''}${icon(ARROW)}`;
 return step.task!==null?`<a class="nx" href="${escape(tasksHref(base,step.task))}">${inner}</a>`:`<span class="nx">${inner}</span>`;
}
/** Why an action on a row did not go through, from the error code and the row as it is now. */
export function rowError(code,{claim,hold,base}){
 const started=(hold?.tasks??[]).filter(task=>task.started);
 switch(code){
  case 'held_by_other_group':return claim?`${claim.groupName??claim.name}刚选了（${claim.name}${claim.at?' · '+time(claim.at):''}）。`:'别的组刚选了。';
  case 'no_group':return '你不在任何组里，不能代表组选。请管理员先把你放进组。';
  case 'task_started':return {html:`${started.map(task=>task.id!==null?`<a href="${escape(base+'/tasks?view=table#t'+task.id)}">任务 #${task.id}</a>`:'它的任务').join('、')||'它的任务'} 已开工，先在任务表撤掉再放回。`};
  case 'forbidden':return '只有选的人、这个组的组长和管理员能放回。';
  case 'not_found':return '这部剧已经没人做了。';
  case 'archived':return '这部剧已经归档。要做，先请组长、管理员或主人恢复。';
  case 'claim_row_not_moved':return '任务表这一行刚被别人改过，这次没有改成。请再点一次。';
  case 'assignee_disabled':return '账号已停用，不能选这部剧。';
  case 'network':return '没连上，再点一次。';
  // Codes a later action adds read as a plain refusal rather than as a wrong sentence.
  default:return '没有改成，再点一次。';
 }
}
/** One task row a 放回 would withdraw, with the people and days on it (owner 12-03: say what goes). */
function releaseItem(task,{nameOf}){
 const people=[task.editor?'编辑 '+nameOf(task.editor):null,task.gens.length?'生成 '+task.gens.map(nameOf).join('、'):null,task.asset?'资产师 '+nameOf(task.asset):null].filter(Boolean);
 const days=task.start||task.due?`${task.start?task.start.slice(5):'？'} → ${task.due?task.due.slice(5):'？'}`:task.weekName??null;
 const what=[...people,days].filter(Boolean).join(' · ');
 return `<li>任务 #${task.id} ${escape(task.title)}${task.groupName?' · '+escape(task.groupName):''} · ${escape(what||'还没排人和日子')}</li>`;
}
/**
 * The 放回 confirmation of one drama: the rows it withdraws and their people and days, then 确认放回 and 取消. It opens
 * in place (`#rel-<id>`, or the `open` class the page script sets), without a script too.
 * @param {{base:string,id:number,tasks:object[],csrf:string,back:string,cancel:string,nameOf:(account:string)=>string}} data
 * @returns {string} The box.
 */
export function releaseBox({base,id,tasks,csrf,back,cancel,nameOf}){
 return `<div class="relbox" id="rel-${id}"><div class="relin"><b>放回以后这部剧没人做${tasks.length?'，会撤掉：':'。'}</b>${tasks.length?`<ul>${tasks.map(task=>releaseItem(task,{nameOf})).join('')}</ul>`:''}
<div class="rb"><form method="post" action="${escape(base+'/scripts/'+id+'/release')}" data-act="release">${csrf}<input type="hidden" name="return" value="${escape(back)}"><button class="btn sm cut scr-act" type="submit">确认放回</button></form><a class="btn ghost sm" href="${escape(cancel)}" data-close>取消</a></div></div></div>`;
}
const actForm=({base,id,action,act,label,cls,csrf,back,button='btn sm scr-act'})=>`<form method="post" action="${escape(base+'/scripts/'+id+'/'+action)}" data-act="${act}">${csrf}<input type="hidden" name="return" value="${escape(back)}"><button class="${button}${cls?' '+cls:''}" type="submit">${label}</button></form>`;

/**
 * One row of the library list, the same for the page and for the row a page script or a live update reads again.
 * @param {object} row A row from `listScripts`.
 * @param {{base:string,heat?:Map<string,number>,who:ReturnType<typeof whoReader>,claim:object|null,hold?:{tasks:object[],started:boolean}|null,may?:{select:boolean,release:boolean,holdTask:boolean},release?:object[],csrf?:string,back?:string,did?:string|null,error?:string|null,nameOf:(account:string)=>string,disabledOf?:(account:string)=>boolean,exam?:boolean}} data
 *  The row's hold as shown (`claimShown`), its task rows, what the viewer may do, the rows a 放回 would withdraw, the form
 *  token and where forms come back to, the action that just went through (its animation plays once) and why one did not, and
 *  whether it shows 考试中 (held by the 对照考试名单; given to the owner and full administrators only).
 *  Under the title every row has the same two lines, who holds it and what to do (我来做, or the next step for the
 *  holding group), so an action never changes the row's height.
 * @returns {string} The row, keyed `s<id>` for live updates, with its 放回 box when the viewer may put it back.
 */
export function scriptRow(row,{base,heat=new Map(),who,claim,hold=null,may={select:false,release:false,holdTask:false},release=[],csrf='',back='',did=null,error=null,nameOf,disabledOf=()=>false,exam=false,categories=DEFAULT_CATEGORIES}){
 const [state,label]=STATUS[row.state??row.status]??['off',row.status];
 const total=row.episodes_total||row.episodes,share=total?Math.min(100,100*row.episodes/total):0;
 const low=row.cpm!==null&&row.cpm<LOW_DENSITY;
 const rank=heat.get(row.work_id)??heat.get(row.title)??row.heat??null;
 const id=row.id,hidden=csrf?`<input type="hidden" name="csrf" value="${escape(csrf)}">`:'';
 const step=claim?.ours?nextStep(hold):null;
 const lead=!claim?(!row.archived&&may.select?actForm({base,id,action:'claim',act:'select',label:'我来做',cls:'go',csrf:hidden,back}):'')
  :step?nextPill(base,step):taskChips(base,hold);
 // A drama its group holds without a task row: 进任务 is the next step, a button in the step's place.
 const again=claim&&may.holdTask&&!hold?.tasks?.length?actForm({base,id,action:'hold-task',act:'hold-task',csrf:hidden,back,...claim.ours?{label:'<span class="k">下一步</span>进任务',button:'nx scr-act'}:{label:'进任务'}}):'';
 const put=claim&&may.release&&!hold?.started?`<a class="btn ghost sm scr-act put" href="#rel-${id}" data-open="rel-${id}">放回</a>`:'';
 const said=error?rowError(error,{claim,hold,base}):null;
 // Who saved the current version, marked 已停用 when that account has stopped (as main's list did).
 const signed=rowWho(who,row),stamp=day(row.updated_at),meta=[];
 if(signed)meta.push(escape(signed)+(row.submitted_account&&disabledOf(row.submitted_account)?' '+STOPPED:''));
 if(stamp)meta.push(escape(stamp));
 // Title, who holds it, what to do, then the script's own line.
 return `<div class="row scr hov${claim?' held':''}" id="s${id}" data-key="s${id}"${did?` data-did="${escape(did)}"`:''}><span class="two"><b><a href="${escape(base+'/scripts/'+id)}">${escape(row.title)}</a></b><span class="st">${claimChip(claim,hold)}</span><span class="act">${lead}${again}${put}</span><span class="l1">${officialChip(row.kind)}${unconfirmedFinal(row)?chip('gray','入库定稿·未人工确认'):''}${versionsAfterFinal(row)>0?chip('gray',`定稿后有 ${versionsAfterFinal(row)} 个新版本`):''}${exam?chip('orange','考试中'):''}${row.archived?chip('gray','已归档'):''}<span>${meta.join(' · ')}</span></span>${said?`<span class="rowerr" role="alert">${typeof said==='string'?escape(said):said.html}</span>`:''}</span>
${originCell(base,row.lineage)}${audienceChips(row.tags??{genre:[],audience:[],custom:[]},categoryChip(row,categories))}
<span class="rbody"><span class="track"><i style="width:${share.toFixed(1)}%"></i></span><span class="note">${number(row.episodes)}/${total?number(total):'—'}</span></span>
<span class="num">${row.words===null||row.words===undefined?'—':number(row.words)}</span>
<span class="num${low?' warn':row.cpm===null?' off':''}">${low?`<span class="warnline">${icon(WARN)}偏薄</span> `:''}${row.cpm===null?'—':number(Math.round(row.cpm))}</span>
${pill(state,label)}
<span class="note">${rank?'#'+number(rank):'—'}</span>
<a href="${escape(base+'/scripts/'+id+'/download')}" aria-label="下载 Markdown" title="下载 Markdown 文件">${icon(ICONS.download)}</a>${claim&&may.release&&!hold?.started?releaseBox({base,id,tasks:release,csrf:hidden,back,cancel:'#s'+id,nameOf}):''}</div>`;
}

const UPLOAD_LABELS={purchase:'商务购本',original:'自写',shell:'剧壳导入',other:'其他'};
/**
 * The upload panel (owner 12-03): from 剧本库 it adds a script to the library unselected (「入库后我来做」 off by
 * default); from 任务表 (`entry` 'tasks') it adds it and holds it for a group with its task row. It opens at `#upload`,
 * without a script too; a refused upload shows it again with what was typed.
 * @param {{base:string,entry:'library'|'tasks',csrf:string,rid:string,groups?:[string,string][],values?:{title?:string,text?:string,source?:string,select?:boolean,group?:string},error?:{text:string,into?:{id:number,title:string}|null}|null,open?:boolean}} data
 *  The form token, the draft's request id, the groups an administrator picks from on the 任务表 entry, the values to show
 *  again, the refusal, and whether it shows open (a refused upload).
 * @returns {string} The panel.
 */
export function uploadPanel({base,entry,csrf,rid,groups=[],values={},error=null,open=false}){
 const source=UPLOAD_SOURCES.includes(values.source)?values.source:'purchase';
 const into=error?.into?`<button class="btn sm" type="submit" name="into" value="${error.into.id}">给这部剧加一份稿</button> <a href="${escape(base+'/scripts/'+error.into.id)}">看《${escape(error.into.title)}》</a>`:'';
 return `<section class="card upl${open?' open':''}" id="upload" aria-label="上传剧本"><form method="post" action="${escape(base+'/scripts/upload')}" data-act="upload"><input type="hidden" name="csrf" value="${escape(csrf)}"><input type="hidden" name="rid" value="${escape(rid)}"><input type="hidden" name="entry" value="${entry}">
<div class="prog" aria-hidden="true"></div><h2>${entry==='tasks'?'上传剧本并建任务':'上传剧本'}<a class="btn ghost sm" href="#list" data-close>关掉</a></h2>
<label>剧名<input type="text" name="title" maxlength="200" required value="${escape(values.title??'')}"></label>
<label>正文<textarea name="text" required placeholder="每集以「第1集」这样的一行开头">${escape(values.text??'')}</textarea></label>
<input type="file" accept=".txt,.md,text/plain,text/markdown" aria-label="选文件" hidden data-file><span class="note" data-count hidden></span>
<div class="src" role="radiogroup" aria-label="来源">${UPLOAD_SOURCES.map(key=>`<label><input type="radio" name="source" value="${key}"${key===source?' checked':''}>${UPLOAD_LABELS[key]}</label>`).join('')}</div>
${entry==='tasks'&&groups.length?`<label>组<select name="group" required>${groups.map(([id,name])=>`<option value="${escape(id)}"${values.group===id?' selected':''}>${escape(name)}</option>`).join('')}</select></label>`:''}
${entry==='library'?`<label class="src"><span><input type="checkbox" name="select" value="1"${values.select?' checked':''}> 入库后我来做</span></label>`:''}
${error?`<p class="err" role="alert" tabindex="-1">${escape(error.text)}</p>`:''}<div class="ub"><button class="btn sm dark" type="submit">${entry==='tasks'?'上传并建任务':'上传'}</button>${into}</div></form></section>`;
}

const WHO_TABS=[['all','全部'],['free','没人做'],['ours','我们组的'],['purchase','商务购本']];
/**
 * The script library list.
 * @param {{base:string,rows:object[],stats:{final:number,episodes:number,chars:number,sample:number,medianCpm:number|null,lowDensity:number},status?:string,sort?:string,q?:string,next?:string|null,page?:{number:number,pages:number}|null,who?:ReturnType<typeof whoReader>,heat?:Map<string,number>,disabledOf?:(account:string)=>boolean,tab?:'all'|'free'|'ours'|'purchase',facts?:(row:object)=>object,csrf?:string,back?:string,did?:{kind:string,id:number}|null,error?:{code:string,id:number}|null,upload?:object|null,exams?:string|null}} data
 *  Rows from `listScripts`, figures from `scriptStats`, current filter (`''`, `mine`, `final`, `transcribing`, `adapting`,
 *  `checking`), sort and search, next cursor, heat ranks by work id or title, the 谁在做 tab (全部, 没人做, 我们组的, 商务购本),
 *  each row's hold, task rows and rights (`scriptRow`), the form token and the address forms come back to, the action
 *  that just went through or why it did not, the upload panel (`uploadPanel`; null hides 上传剧本), the address of the
 *  对照考试 page (null hides its button), and the address of the page script (versioned by the server).
 * @returns {string} Page body.
 */
export function scriptsBody({base,scriptSrc=base+'/assets/library.js',rows,stats,status='',sort='heat',q='',next=null,page=null,heat=new Map(),tab='all',nameOf=id=>id,who=whoReader({nameOf}),claimOf=claim=>claim&&{...claim,name:nameOf(claim.account)},disabledOf=()=>false,facts=row=>({claim:claimOf(row.claim)}),csrf='',back='',did=null,error=null,upload=null,exams=null,title='剧本库',filters={},options={groups:[],tags:[],methods:[],audiences:[]},categories=DEFAULT_CATEGORIES,categoryCounts=null}){
 const keep=tab==='all'?null:tab;
 const link=changes=>base+'/scripts'+query({status,sort,q,who:keep,...filters,...changes});
 const lines=rows.map(row=>scriptRow(row,{base,heat,who,nameOf,disabledOf,csrf,back,categories,...facts(row),did:did?.id===row.id?did.kind:null,error:error?.id===row.id?error.code:null}));
 // 风格 (owner 12-07): 全部 / 漫剧 / AI 剧 / 真人剧 / 未分 with how many each holds under the other choices; a chosen 风格 links to its 榜 and its 候选.
 const styled=categoryCounts?`${seg([{label:`全部 ${number(categoryCounts.all)}`,on:!filters.category,href:link({category:null,page:null,cursor:null})},...categories.map(item=>({label:`${escape(item.label)} ${number(categoryCounts[item.id]??0)}`,on:filters.category===item.id,href:link({category:item.id,page:null,cursor:null})})),{label:`未分 ${number(categoryCounts.unset)}`,on:filters.category==='unset',href:link({category:'unset',page:null,cursor:null})}],'风格')}${categories.some(item=>item.id===filters.category)?`<span class="note"><a href="${escape(base+'/data?category='+filters.category)}">这类的榜</a> · <a href="${escape(base+'/tasks?view=candidates&category='+filters.category)}">这类的候选</a></span>`:''}`:'';
 const stat=(label,value,cls='',note='全部剧本内')=>`<div class="stat"><span class="sl">${label}<span class="est">${note}</span></span><span class="sv${cls}">${value}</span></div>`;
 const sample=stats.sample,cpmNote='有字符/分钟数据的剧本内';
 const cpmStat=sample>=3?stat('字符/分钟（含标点）中位数 · '+number(stats.lowDensity)+' 部偏薄',stats.medianCpm===null?'—':number(Math.round(stats.medianCpm)),'',cpmNote)
  :stat('字符/分钟（含标点）中位数','样本不足','',cpmNote);
 return `<style>${SCRIPTS_CSS}</style><div class="head"><h1>${escape(title)}</h1><span class="sp"></span>${seg(SORTS.map(([id,text])=>({label:text,on:sort===id,href:link({sort:id})})),'排序')}${exams||upload?`<span class="acts">${exams?`<a class="btn sm outlined" href="${escape(exams)}">${icon(ICONS.exams)}对照考试</a>`:''}${upload?`<a class="btn sm dark" href="#upload" data-open="upload">上传剧本</a>`:''}</span>`:''}</div>
${upload?uploadPanel({base,csrf,...upload}):''}
<div class="stats">${stat('定稿',number(stats.final),' big')}${stat('集数',number(stats.episodes))}${stat('字数（不含标点）',number(stats.words))}${cpmStat}</div>
<div class="bar">${seg(FILTERS.map(([id,text])=>({label:text,on:status===id,href:link({status:id})})),'状态')}
${seg(WHO_TABS.map(([id,text])=>({label:text,on:tab===id,href:link({who:id==='all'?null:id,page:null,cursor:null})})),'谁在做')}${styled}
<div class="sf"><input type="search" name="q" form="scripts-filter" value="${escape(q)}" aria-label="搜索" placeholder="搜索"></div></div>
${filterForm({base,status,sort,q,tab,filters,options})}
<p class="swipehint" aria-hidden="true">${icon(ICONS.right)}左右滑动看其余列</p><div class="card" id="list"><div class="tw"><div class="row scr th"><span>剧名</span><span>来源 · 做法</span><span>受众与标签</span><span>集数</span><span style="text-align:right" title="字数：只数汉字、字母和数字，不数标点和空白">字数（不含标点）</span><span style="text-align:right" title="按字符数（含标点）算的">字符/分钟（含标点）</span><span>状态</span><span>热度</span><span></span></div>
<div class="lvc" data-live-part="rows" data-live="scripts,tasks" data-live-every="10">${lines.length?lines.join(''):'<div class="row" style="grid-template-columns:1fr" data-live-empty><span class="note">没有剧本</span></div>'}</div></div>
${page?pager({page:page.number,pages:page.pages,href:number=>link({page:number>1?String(number):null})}):next?`<div class="more"><a class="btn" href="${escape(link({cursor:next}))}">更多</a></div>`:''}</div>
<p class="sr" aria-live="polite" data-said></p><script src="${escape(scriptSrc)}" defer></script>`;
}

/**
 * One drama: figures, where it came from, version list and the episodes of the shown version.
 * People who may change it see 「定稿」 while it is not final, and 「改这一集」 on the episodes of the current version;
 * `edit` opens that episode as a form that saves the text as the next version.
 * @param {{base:string,script:object,versions:{number:number,chars:number,submitted_by:string|null,changed:number[]|null,submitted_at:number,source:string|null,episodes:number}[],version:number,episodes:{order:number,title:string,content:string}[],next?:number|null,related?:object[],children?:{id:number,title:string,kind:string|null}[],lineage?:{id:number,title:string,version:number|null}[],canEdit?:boolean,csrf?:string,from?:number,edit?:number|null,draft?:string|null,notice?:string|null,feishuScheduleHref?:string|null,disabledOf?:(account:string)=>boolean}} data `script` and `versions` from `getScript`, the shown version's page from `getEpisodes`, the `order` to continue from (or null), the scripts of the same drama, the scripts made from this one, the scripts it was made from, whether the viewer may change it, the form token, the first episode shown, the episode being edited with the text to show in it, a line saying why it was not saved, and a draft link for authorized managers when enabled. Disabled accounts, which `disabledOf` names, keep their names marked 已停用.
 * @returns {string} Page body.
 */
export function scriptBody({base,scriptSrc=base+'/assets/library.js',script,versions,version,episodes,next=null,related=[],children=[],lineage=[],canEdit=false,csrf='',from=0,edit=null,draft=null,notice=null,claim=null,mayClaim=false,mayRelease=false,mayAssign=false,assignees=[],mayWithdraw=false,hold=null,release=[],mayHoldTask=false,did=null,error=null,confirm=null,origin=null,tags=null,facts=null,lineageOf=()=>null,methods=[],audiences=[],category=null,categories=DEFAULT_CATEGORIES,tagLog=[],nameOf=id=>id,who=whoReader({nameOf}),disabledOf=()=>false,archived=null,mayArchive=false,mayRestore=false,feishuScheduleHref=null}){
 const [state,label]=STATUS[script.state??script.status]??['off',script.status];
 const here=`${base}/scripts/${script.id}`,current=version===script.current_version,locked=script.status==='final',editable=canEdit&&current&&!locked;
 const low=script.cpm!==null&&script.cpm!==undefined&&script.cpm<LOW_DENSITY;
 const back=order=>here+query({from:from||''})+'#e'+order;
 const versionRows=versions.map(item=>{
  const signed=who.version(item),meta=[];
  if(signed)meta.push(escape(signed)+(item.account&&disabledOf(item.account)?' '+STOPPED:''));
  if(VERSION_SOURCES[item.source])meta.push(escape(VERSION_SOURCES[item.source]));
  // Which one was 定稿 and which came after it (owner 12-08).
  if(script.status==='final'&&Number.isInteger(script.final_version)){if(item.number===script.final_version)meta.push('定稿的版本');else if(item.number>script.final_version)meta.push('定稿之后');}
  const changed=changedText(item.changed);if(changed)meta.push(escape(changed));
  // A version that went in with reminders says so, with what they were and who said it could go in (owner 12-07).
  if(item.reminders?.length)meta.push(`<details class="rem"><summary>带提醒交的 · ${escape(item.allowed_by?'谁让交的：'+item.allowed_by:'没写谁让交的')}</summary>${item.reminders.map(text=>`<div class="note">${escape(text)}</div>`).join('')}</details>`);
  return `<div class="row ver"><span class="num"><a href="${escape(here+'?version='+item.number)}"${item.number===version?' aria-current="page"':''}>v${number(item.number)}</a></span><span class="num">${item.words===null||item.words===undefined?'—':number(item.words)}</span><span class="note">${meta.join(' · ')}</span><span class="tm">${escape(time(item.submitted_at))}</span></div>`;
 });
 // The text reads straight down, one section per episode; the list beside it links to each one. Editing needs no script.
 const plainTitle=(n,title)=>!title||title===`第${n}集`;
 // 每集字数 is 字数 as the production standards count it (换梗方案: 800–1000, B 线 600–800 per episode; letters and digits, no
 // punctuation, owner 12-08); 字符数 counts every character.
 const wordsOf=new Map(episodes.map(episode=>[episode.order,wordCount(episode.content)]));
 const counts=[...wordsOf.values()],perEpisode=counts.length?{avg:Math.round(counts.reduce((sum,value)=>sum+value,0)/counts.length),min:Math.min(...counts),max:Math.max(...counts)}:null;
 const lines=episodes.map(episode=>{
  const n=episode.order,chars=[...episode.content].length,editing=editable&&edit===n;
  const body=editing?`<form class="edit" method="post" action="${escape(here+'/episodes/'+n)}"><input type="hidden" name="csrf" value="${escape(csrf)}"><input type="hidden" name="version" value="${escape(String(script.current_version))}"><input type="hidden" name="from" value="${escape(String(from||0))}">${notice?`<p class="err" role="alert">${escape(notice)}</p>`:''}<textarea name="content" aria-label="${escape(episode.title)}" autofocus>\n${escape(draft??episode.content)}</textarea><div class="rowb"><button class="btn sm dark" type="submit">存成 v${number(script.current_version+1)}</button><a class="btn ghost sm" href="${escape(back(n))}">算了</a></div></form>`
   :`<div class="text">${editable&&chars<=WEB_EPISODE_MAX?`<a class="btn sm" href="${escape(here+query({from:from||'',edit:n})+'#e'+n)}">改这一集</a>`:''}${escape(episode.content)}</div>`;
  return `<section class="ep" id="e${n}" data-ep="${n}"><h2><span class="en">${number(n)}</span><span class="et">${escape(plainTitle(n,episode.title)?`第 ${number(n)} 集`:episode.title)}</span><span class="ec" title="字数（不含标点），生产标准按它算">${number(wordsOf.get(n))} 字数</span></h2>${body}</section>`;
 });
 const listItems=episodes.map(episode=>`<a href="#e${episode.order}" data-ep="${episode.order}"><span class="en">${number(episode.order)}</span><span class="et">${escape(plainTitle(episode.order,episode.title)?'':episode.title)}</span></a>`);
 const finalForm=canEdit&&script.status!=='final'&&script.status!=='missing'?`<form method="post" action="${escape(here+'/final')}"><input type="hidden" name="csrf" value="${escape(csrf)}"><input type="hidden" name="version" value="${escape(String(script.current_version))}"><button class="btn" type="submit">定稿</button></form>`:'';
 // A save refused because the script can no longer be edited (final, or someone else's drama) keeps what was typed, to copy.
 const kept=notice&&edit!==null&&draft!==null&&!editable?`<div class="card kept"><p class="notice" role="alert">${escape(notice)}</p><textarea readonly aria-label="你刚写的第 ${number(edit)} 集">\n${escape(draft)}</textarea></div>`:'';
 const withdraw=mayWithdraw?`<form method="post" action="${escape(here+'/unfinal')}"><input type="hidden" name="csrf" value="${escape(csrf)}"><button class="btn ghost" type="submit" onclick="return confirm('撤回定稿？撤回以后可以接着改。')">撤回定稿</button></form>`:'';
 const confirmBox=confirm==='final'?`<div class="card confirm"><b>定成定稿 v${number(script.current_version)}？</b><form method="post" action="${escape(here+'/final')}"><input type="hidden" name="csrf" value="${escape(csrf)}"><input type="hidden" name="version" value="${escape(String(script.current_version))}"><input type="hidden" name="confirm" value="1"><button class="btn sm dark" type="submit" title="定稿以后谁都不能直接改，要改先由组长、管理员或主人撤回">确认定稿</button></form><a class="btn ghost sm" href="${escape(here)}">算了</a></div>`:'';
 // Who is working on it: one person at a time; a lead, administrator or the owner may hand it to someone else.
 const hidden=`<input type="hidden" name="csrf" value="${escape(csrf)}">`;
 // 做这份 (owner 12-03): who holds the drama or 没人做 with 我来做; for a held drama its next step and the task row to go
 // to (a button for the holding group, a link for everyone else), then 进任务 / 放回 / 改给 in place; 放回 says which rows
 // it withdraws before it does.
 const said=error?rowError(error,{claim,hold,base}):null,step=claim?nextStep(hold):null;
 const stepLine=step?`<div class="nextline"><span class="k">下一步</span><b>${escape(step.label)}</b>${step.task!==null?(claim.ours?`<a class="btn go scr-act" href="${escape(tasksHref(base,step.task))}">去任务 #${step.task}${icon(ARROW)}</a>`:`<a class="tk" href="${escape(tasksHref(base,step.task))}">任务 #${step.task}</a>`):''}</div>`:'';
 const claimCard=`<div class="card claim" id="s${script.id}"${did?` data-did="${escape(did)}"`:''}><div class="claimline st"><b>做这份</b>${claim?`${claimChip(claim,hold)}${claim.ours?chip('green','我们组'):''}`:`<span class="fr" data-claim="none">${FREE}</span>`}</div>
${stepLine}${mayClaim?`<form class="claimgo" method="post" action="${escape(here+'/claim')}" data-act="select">${hidden}<input type="hidden" name="return" value="${escape(here)}"><button class="btn go scr-act" type="submit" title="选中就进本组任务表">我来做</button></form>`:''}
<div class="claimline">${claim&&!step?taskChips(base,hold):''}${claim&&mayHoldTask&&!hold?.tasks?.length?`<form method="post" action="${escape(here+'/hold-task')}" data-act="hold-task">${hidden}<input type="hidden" name="return" value="${escape(here)}"><button class="btn ghost sm scr-act" type="submit">进任务</button></form>`:''}
${mayArchive?`<form method="post" action="${escape(here+'/archive')}">${hidden}<button class="btn ghost sm" type="submit">归档</button></form>`:''}
${mayRestore?`<form method="post" action="${escape(here+'/restore')}">${hidden}<button class="btn sm dark" type="submit">恢复</button></form>`:''}
${claim&&mayRelease&&!hold?.started?`<a class="btn ghost sm scr-act" href="#rel-${script.id}" data-open="rel-${script.id}">放回</a>`:''}
${mayAssign?`<form method="post" action="${escape(here+'/assign')}">${hidden}<select name="to" aria-label="改给谁"><option value="">— 谁都还没有 —</option>${assignees.map(([id,name])=>`<option value="${escape(id)}"${claim?.account===id?' selected':''}>${escape(name)}</option>`).join('')}</select><button class="btn ghost sm" type="submit">改给</button></form>`:''}</div>${said?`<p class="rowerr" role="alert">${typeof said==='string'?escape(said):said.html}</p>`:''}${claim&&mayRelease&&!hold?.started?releaseBox({base,id:script.id,tasks:release,csrf:hidden,back:here,cancel:'#s'+script.id,nameOf}):''}</div>`;
 const all=script.episodes_total||script.episodes;
 const factLine=`<div class="facts"><span><b>${number(script.episodes)}/${all?number(all):'—'}</b> 集</span><span title="字数：只数汉字、字母和数字，不数标点和空白"><b>${script.words===null||script.words===undefined?'—':number(script.words)}</b> 字数（不含标点）</span><span title="全部字符：汉字、标点、数字、换行都算"><b>${number(script.chars)}</b> 字符数（含标点）</span><span><b>${script.cpm===null||script.cpm===undefined?'—':number(Math.round(script.cpm))}</b> 字符/分钟（含标点）</span>${perEpisode?`<span title="字数（不含标点），生产标准按它算">每集 <b>${number(perEpisode.avg)}</b> 字数 · <b>${number(perEpisode.min)}</b>–<b>${number(perEpisode.max)}</b></span>`:''}<span>v<b>${number(version)}</b>${current?'':' · 不是最新'}</span>${originFacts(script.origin,script.title,script.kind)}${!OFFICIAL_KINDS.includes(script.kind)?related.map(item=>`<span>正版 <a class="t" href="${escape(base+'/scripts/'+item.id)}"><b>${escape(item.title)}</b></a></span>`).join(''):''}</div>`;
 // An official script lists the other source's official script of the same drama, then its transcriptions.
 const relatedCard=(heading,items)=>items.length?`<div class="card"><div class="tw"><div class="row rel th"><span>${heading}</span><span class="r">集数</span><span>状态</span></div>${items.map(item=>{const [s2,l2]=STATUS[item.status]??['off',item.status];return `<div class="row rel hov"><span class="two"><b><a href="${escape(base+'/scripts/'+item.id)}">${escape(item.title)}</a></b>${OFFICIAL_KINDS.includes(item.kind)?kindChip(item.kind):''}</span><span class="num">${number(item.episodes)}</span>${pill(s2,l2)}</div>`;}).join('')}</div></div>`:'';
 const transcriptions=OFFICIAL_KINDS.includes(script.kind)?relatedCard('正版',related.filter(item=>OFFICIAL_KINDS.includes(item.kind)))+relatedCard('转写版',related.filter(item=>!OFFICIAL_KINDS.includes(item.kind))):'';
 const versionCard=`<div class="card" id="versions"><div class="tw"><div class="row ver th"><span>版本</span><span style="text-align:right" title="字数：只数汉字、字母和数字，不数标点和空白">字数（不含标点）</span><span>提交</span><span>时间</span></div>${versionRows.join('')||'<div class="row" style="grid-template-columns:1fr"><span class="note">没有版本</span></div>'}</div></div>`;
 // Three columns (owner 11-29): what the script is | its episodes | the text. On a narrow window the first two fold.
 return `<style>${SCRIPTS_CSS}</style><a class="backlink" data-list href="${escape(base+'/scripts')}">${icon(ICONS.left)}剧本库</a><div class="head"><h1>${escape(script.title)}</h1>${officialChip(script.kind)}${unconfirmedFinal(script)?chip('gray','入库定稿·未人工确认'):''}${versionsAfterFinal(script)>0?`<a class="tg c-gray" href="#versions">定稿后有 ${versionsAfterFinal(script)} 个新版本</a>`:''}${facts?.method?methodChip(facts.method.value):sourceChip(facts?.source?.value)}${archived?chip('gray','已归档'):''}${state==='ok'&&script.status==='final'?`<span title="定稿了，不能直接改；组长、管理员或主人可以撤回">${pill(state,label)}</span>`:pill(state,label)}${low?`<span class="warnline">${icon(WARN)}偏薄 ${number(Math.round(script.cpm))} 字/分钟</span>`:''}<span class="sp"></span>
${withdraw}${finalForm}${feishuScheduleHref?`<a class="btn dark" href="${escape(feishuScheduleHref)}">从此版本建排期</a>`:''}<a class="btn" href="${escape(here+'/download?version='+version)}" title="一个 Markdown 文件，每集一个标题">${icon(ICONS.download)}下载 Markdown</a></div>
${confirmBox}
${notice&&edit===null?`<p class="notice" role="alert">${escape(notice)}</p>`:''}${kept}
<div class="reader"><details class="fold rinfo" open><summary class="btn ghost sm">剧本信息</summary><div class="rcol">${factLine}
${claimCard}${lineageCard({base,here,script,lineage,children,facts,lineageOf})}${originCard({base,here,origin,initialVersion:versions.at(-1),facts,canEdit,csrf:hidden,nameOf,who,disabledOf,methods,kind:script.kind})}${tagsCard({here,tags,tagLog,canEdit,csrf:hidden,nameOf,audiences,category,categories})}${transcriptions}${versionCard}</div></details>
<details class="fold rnav" open><summary class="btn ghost sm">集数</summary><nav class="rlist" aria-label="集数"><span class="ind" hidden></span>${listItems.join('')}</nav></details>
<div class="rtext">${lines.length?lines.join(''):'<p class="note">没有分集</p>'}
${next?`<div class="more"><a class="btn" href="${escape(here+'?version='+version+'&from='+next)}">更多</a></div>`:''}</div></div>
<p class="sr" aria-live="polite" data-said></p><script src="${escape(base+'/assets/reader.js')}" defer></script><script src="${escape(scriptSrc)}" defer></script>`
}

/**
 * One family's 溯源 as a graph (owner 11-30, like Obsidian): the station work its first version was made from, then each
 * round of scripts made from the one before, joined by lines; every node opens. The script it was opened from is
 * outlined.
 * @param {{base:string,script:{id:number,title:string},family:{root:number,nodes:{id:number,title:string,parent:number|null,depth:number,inferred:boolean,current_version:number,updated_at:number,submitted_by:string|null}[]},lineageOf:(id:number)=>object|null}} data The script, `familyOf` and a `lineageReader`.
 * @returns {string} Page body.
 */
export function lineageBody({base,script,family,lineageOf,who=whoReader({nameOf:id=>id})}){
 const nodes=family.nodes,kids=new Map();
 for(const node of nodes)if(node.parent!==null)kids.set(node.parent,[...kids.get(node.parent)??[],node]);
 // Leaves take one row each in order; a script sits midway between its first and last child.
 const rowOf=new Map();let rows=0;
 const place=node=>{const list=kids.get(node.id)??[];if(!list.length){rowOf.set(node.id,rows++);return;}for(const kid of list)place(kid);rowOf.set(node.id,(rowOf.get(list[0].id)+rowOf.get(list.at(-1).id))/2);};
 place(nodes[0]);
 const drama=lineageOf(nodes[0].id)?.origin.drama??null,shift=drama?1:0;
 const W=228,H=70,CX=268,RY=88,TOP=36,LEFT=16,depth=Math.max(...nodes.map(node=>node.depth));
 const at=node=>({x:LEFT+(node.depth+shift)*CX,y:TOP+rowOf.get(node.id)*RY});
 const width=LEFT*2+(depth+shift)*CX+W,height=TOP+(rows-1)*RY+H+16;
 const line=(from,to)=>{const x1=from.x+W,y1=from.y+H/2,x2=to.x,y2=to.y+H/2,mx=(x1+x2)/2;return `<path d="M${x1} ${y1}C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}" fill="none" stroke="var(--line2)" stroke-width="1.5"/><circle cx="${x2}" cy="${y2}" r="3" fill="var(--line2)"/>`;};
 const byId=new Map(nodes.map(node=>[node.id,node]));
 const rootAt=at(nodes[0]),dramaAt={x:LEFT,y:rootAt.y};
 const lines=[drama?line(dramaAt,rootAt):'',...nodes.filter(node=>node.parent!==null&&byId.has(node.parent)).map(node=>line(at(byId.get(node.parent)),at(node)))].join('');
 const heads=[...drama?['原剧 / 原著']:[],'第一版（来源）',...Array.from({length:depth},(_,index)=>`再做 ${number(index+1)} 轮`)]
  .map((text,index)=>`<span class="colh" style="left:${LEFT+index*CX+4}px;top:10px">${escape(text)}</span>`).join('');
 const chipOf=id=>{const found=lineageOf(id);return found?.method?methodChip(found.method.value):sourceChip(found?.source?.value);};
 const box=(node)=>{const {x,y}=at(node);return `<a class="gn${node.id===script.id?' here':''}" href="${escape(scriptHref(base,node.id))}" style="left:${x}px;top:${y}px;height:${H}px"><b>${escape(node.title)} v${number(node.current_version)}</b><span>${chipOf(node.id)}${node.inferred?guessed:''}${escape([rowWho(who,node),day(node.updated_at)].filter(Boolean).join(' · '))}</span></a>`;};
 const href=drama?workHref(base,drama):null;
 const dramaBox=drama?`<${href?'a':'div'} class="gn ext"${href?` href="${escape(href)}"`:''} style="left:${dramaAt.x}px;top:${dramaAt.y}px;height:${H}px"><b>${escape(workText(drama))} 原剧</b><span>${drama.platform?platformChip(drama.platform):''}${escape(drama.workId??'')}</span></${href?'a':'div'}>`:'';
 return `<style>${SCRIPTS_CSS}</style><div class="head"><h1>溯源 · ${escape(nodes[0].title)}</h1><span class="sp"></span><a class="btn sm" href="${escape(scriptHref(base,script.id))}">← 回到${escape(script.title)}</a></div>
<div class="legend"><span>${number(nodes.length)} 份 · ${number(depth+1)} 层</span>${drama?'<span>虚线框是数据站里的原剧，点开看数据榜</span>':''}<span>蓝框是你从哪份点进来的</span></div>
<div class="card graph"><div style="position:relative;width:${width}px;height:${height}px">${heads}<svg width="${width}" height="${height}" aria-hidden="true">${lines}</svg>${dramaBox}${nodes.map(box).join('')}</div></div>`;
}
