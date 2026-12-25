/**
 * Server-rendered console pages in the console design's look (left navigation, cards, rows).
 * Every dynamic value passes through `escape`; dark mode follows the system setting. Pages load only the console's own
 * scripts: `assets/live.js` (live.mjs) updates the regions marked `data-live-part` in place, `assets/nav.js` opens the
 * phone menu, and a page with its own script adds it here. The page works the same without them.
 */
import {generationObservation} from './generation-observation-reader.mjs';
import {generationStatusText,generationProgressFacts} from './generation-status.mjs';
import {exactMicros,MICROS_PER_YUAN} from './generations.mjs';

/** Escape text for HTML element content and quoted attribute values. */
export const escape=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
export const number=value=>value===null||value===undefined?'—':Number(value).toLocaleString('zh-CN');
/**
 * Format a board or reserve count in units, 万 or 亿.
 * @param {number|null|undefined} value Observed count.
 * @returns {string} The rounded count, or an em dash for a missing observation.
 */
export function compactCount(value){
 if(value===null||value===undefined)return '—';
 if(value>=1e8)return (value/1e8).toFixed(1)+'亿';
 if(value>=1e4)return (value/1e4).toLocaleString('zh-CN',{maximumFractionDigits:value>=1e7?0:1})+'万';
 return number(Math.round(value));
}
export const yuan=value=>value===null||value===undefined?'—':'¥'+(value>0&&value<1?value.toFixed(4):value.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}));
/** Yuan to the fen, as the 用量 and 额度 pages print every amount; an amount above nothing that rounds to it says so. */
export const yuanCents=value=>value===null||value===undefined?'—':value>0&&value<0.005?'<¥0.01':'¥'+value.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
export const time=ms=>ms?new Date(ms).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}):'—';
export const clock=ms=>ms?new Date(ms).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'—';
export const day=ms=>new Date(ms).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric'});
export const seconds=ms=>ms===null||ms===undefined?'—':(ms/1000).toFixed(1)+' 秒';
export const percent=(part,whole)=>whole?(100*part/whole).toFixed(part/whole<0.01&&part>0?2:1)+'%':'—';

const queryFor=include=>params=>{
 const search=new URLSearchParams();
 for(const [key,value] of Object.entries(params))if(include(value))search.set(key,String(value));
 return search.size?'?'+search.toString():'';
};
/**
 * Keep zero and false in board and reserve links.
 * @param {object} params Query parameters. Omit null, undefined and empty strings.
 * @returns {string} Encoded query including the leading question mark, or an empty string.
 */
export const pageQuery=queryFor(value=>value!==null&&value!==undefined&&value!=='');
/**
 * Connector and script links omit all falsy values, including numeric zero.
 * @param {object} params Query parameters.
 * @returns {string} Encoded query including the leading question mark, or an empty string.
 */
export const truthyQuery=queryFor(Boolean);

// Avatar tints; no violet (owner). Slate takes the place the violet had.
const PALETTE=['#4d6bfe','#e8770e','#16a36a','#5b7083','#d6457a','#0e9aa7','#6b6b6b'];
/**
 * A status pill: a coloured dot and the word on a tint of the same colour.
 * @param {'ok'|'run'|'warn'|'bad'|'off'} state Meaning: done, in progress, needs a look, failed, nothing yet.
 * @param {string} label Word shown.
 * @returns {string} HTML.
 */
export const pill=(state,label)=>`<span class="pill p-${['ok','run','warn','bad','off'].includes(state)?state:'off'}"><i aria-hidden="true"></i>${escape(label)}</span>`;
/**
 * A tinted tag.
 * @param {'gray'|'blue'|'teal'|'green'|'olive'|'orange'|'red'|'rose'} color One of the eight tag colours.
 * @param {string} label Text.
 * @returns {string} HTML.
 */
export const chip=(color,label)=>`<span class="tg c-${['gray','blue','teal','green','olive','orange','red','rose'].includes(color)?color:'gray'}">${escape(label)}</span>`;
/**
 * A token count in short Chinese units: 1.2 亿, 345.6 万, or the plain number below ten thousand.
 * @param {number} value Tokens.
 * @returns {string} Text.
 */
export const tokenText=value=>{const n=Number(value)||0;return n>=1e8?(n/1e8).toFixed(n>=1e9?0:1)+' 亿':n>=1e4?(n/1e4).toFixed(n>=1e6?0:1)+' 万':number(n);};
export const tint=key=>{let hash=0;for(const char of String(key))hash=(hash*31+char.codePointAt(0))>>>0;return PALETTE[hash%PALETTE.length];};
export const initial=name=>[...String(name||'?').replace(/^账号 /,'')][0]??'?';
// The gateway names the unnamed Feishu root department 「企业（根部门）」. It heads every path, so pages leave it out.
const ROOT_DEPARTMENT='企业（根部门）';
/**
 * A department path as pages show it: without the root department every path starts with.
 * @param {string} path Department names joined with ' / ', as the organization copy gives them.
 * @returns {string} Text.
 */
export const departmentText=path=>{const text=String(path??'');return text.startsWith(ROOT_DEPARTMENT+' / ')?text.slice(ROOT_DEPARTMENT.length+3):text;};
/**
 * A person's name in full with their department as small text under it; the whole path shows on hover.
 * @param {string} name Display name.
 * @param {string} department Department path, or the short 部门 · 组 (filters.mjs `placeOf`).
 * @param {string} [extra] Plain text appended to the department line.
 * @param {string} [title] What shows on hover, when it is not `department`.
 * @returns {string} HTML.
 */
export const nameAndDepartment=(name,department,extra='',title=department)=>`<span class="two"><b class="nm">${escape(name)}</b><span title="${escape(title)}">${escape(departmentText(department)+extra)}</span></span>`;

const STYLE=`:root{--ink:#141414;--ink2:rgba(20,20,20,.62);--main:#fcfcfc;--side:#f7f7f7;--card:#fff;--line:rgba(20,20,20,.08);--line2:rgba(20,20,20,.15);--hover:rgba(119,119,119,.09);--active:rgba(119,119,119,.17);--accent:#4d6bfe;--soft:rgba(77,107,254,.14);--danger:#d61f33;--green:#00a35a;--amber:#b46d00;--tag:rgba(20,20,20,.06);--rim:rgba(20,20,20,.09);--shadow:0 1px 2px rgba(20,20,20,.03),inset 0 1px 0 rgba(255,255,255,.65);--thumb:#fff;--thumb-shadow:0 1px 2px rgba(20,20,20,.06),inset 0 .5px 0 rgba(255,255,255,.8);--k-video:#4d6bfe;--k-image:#0097a7;--k-language:#8a8a1a;--link:#3355e0;--head:rgba(20,20,20,.035)}
@media (prefers-color-scheme:dark){:root{--ink:#f2f2f2;--ink2:rgba(242,242,242,.62);--main:#141414;--side:#1b1b1b;--card:#1f1f1f;--line:rgba(255,255,255,.08);--line2:rgba(255,255,255,.15);--hover:rgba(160,160,160,.12);--active:rgba(160,160,160,.2);--accent:#6e8bff;--soft:rgba(91,123,255,.2);--danger:#ff6b78;--green:#2fcf86;--amber:#f0b84a;--tag:rgba(255,255,255,.09);--rim:rgba(255,255,255,.11);--shadow:0 1px 3px rgba(0,0,0,.22),inset 0 .5px 0 rgba(255,255,255,.07);--thumb:#2a2a2a;--thumb-shadow:0 1px 3px rgba(0,0,0,.28),inset 0 .5px 0 rgba(255,255,255,.12);--k-video:#6584f5;--k-image:#19a3b0;--k-language:#a6a63a;--link:#8aa2ff;--head:rgba(255,255,255,.045)}}
*{box-sizing:border-box}
body{margin:0;background:var(--main);color:var(--ink);font:13px/18px -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}
a{color:inherit}:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.app{min-height:100vh;display:flex;flex-wrap:wrap;align-items:stretch}
.side{flex:1 1 232px;max-width:232px;padding:14px 10px 12px;background:var(--side);border-right:.5px solid var(--line);display:flex;flex-direction:column;gap:14px;position:sticky;top:0;align-self:flex-start;height:100vh;height:100dvh}
.brand{display:flex;align-items:center;gap:8px;height:36px;padding:0 8px;font-size:15px;font-weight:600;white-space:nowrap}
.logo{flex:none;width:22px;height:22px;border-radius:6px;display:block}
.nav{display:flex;flex-direction:column;gap:2px;min-height:0;overflow-y:auto;scrollbar-width:thin;margin:0 -4px;padding:1px 4px 3px}
.navg{flex:none;display:flex;flex-direction:column;gap:2px}
.navg+.navg{margin-top:16px}
.navpin,.navd{display:none}
.nav a{display:flex;align-items:center;gap:10px;min-height:clamp(28px,calc((100vh - 200px) / 19),36px);min-height:clamp(28px,calc((100dvh - 200px) / 19),36px);padding:0 10px;border-radius:10px;color:var(--ink2);text-decoration:none;font-weight:450;white-space:nowrap}
.nav a:hover{background:var(--hover);color:var(--ink)}
.nav a[aria-current=page]{background:var(--thumb);box-shadow:var(--thumb-shadow);color:var(--ink);font-weight:500}
.nav a[aria-current=page] svg{color:var(--accent)}
.navbtn,.here{display:none}
.cnt{margin-left:auto;font-size:11px;line-height:16px;padding:0 6px;border-radius:999px;background:var(--accent);color:#fff;font-weight:600}
.foot{margin-top:auto;display:flex;align-items:center;gap:6px}
.cap{display:inline-flex;align-items:center;gap:8px;height:36px;padding:0 12px 0 4px;border-radius:999px;background:var(--hover);font-weight:500;min-width:0;max-width:100%}
.cap b{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.av{flex:none;width:28px;height:28px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;color:#fff;font-size:12px;font-weight:600}
.av.sq{border-radius:9px;width:32px;height:32px}
.main{flex:999 1 520px;min-width:0;padding:22px 32px 40px;display:flex;flex-direction:column;gap:16px}
.embed .app{display:block}.embed .main{padding:14px 16px 24px;gap:14px}
.head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-height:36px}
h1{margin:0;font-size:20px;line-height:28px;font-weight:600}
.tag{font-size:12px;line-height:16px;padding:1px 6px;border-radius:4px;background:var(--tag);color:var(--ink2);white-space:nowrap}
.sp{flex:1}
.seg{display:inline-flex;gap:2px;padding:3px;border-radius:999px;background:var(--hover);flex-wrap:wrap}
.seg a{display:inline-flex;align-items:center;height:28px;padding:0 12px;border-radius:999px;color:var(--ink2);font-size:12px;text-decoration:none;white-space:nowrap}
.seg a[aria-current=page]{background:var(--thumb);box-shadow:var(--thumb-shadow);color:var(--ink);font-weight:500}
.btn{display:inline-flex;align-items:center;gap:6px;height:34px;padding:0 14px;border-radius:999px;border:0;background:var(--hover);color:var(--ink);font:inherit;font-weight:500;cursor:pointer;text-decoration:none;white-space:nowrap}
.btn:hover{background:var(--active)}
.stats{display:grid;grid-template-columns:1.6fr 1fr 1fr 1fr;gap:1px;background:var(--line);border:1px solid var(--line);border-radius:16px;overflow:hidden}
.stats.s5{grid-template-columns:1.4fr 1fr 1fr 1fr 1fr}.stats.s5 .stat{justify-content:flex-start}
.stat{display:flex;flex-direction:column;justify-content:flex-end;gap:6px;padding:16px 18px;min-width:0;background:var(--card);text-decoration:none;color:inherit}
a.stat:hover{background:color-mix(in srgb,var(--card) 92%,var(--ink))}
.sl{font-size:12px;line-height:16px;color:var(--ink2)}
.sv{font-size:22px;line-height:28px;font-weight:600;letter-spacing:-.01em;font-variant-numeric:tabular-nums;white-space:nowrap}
.sv.big{font-size:34px;line-height:40px;letter-spacing:-.025em}
.sv.bad{color:var(--danger)}
.bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.bar form{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
select{height:34px;padding:0 10px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit;max-width:220px}
.card{border:.5px solid var(--rim);border-radius:12px;background:var(--card);box-shadow:var(--shadow)}
.tw{overflow-x:auto;border-radius:12px}
.swipehint{display:none}
.row{display:grid;gap:16px;align-items:center;padding:8px 16px;min-height:58px;border-top:.5px solid var(--line)}
.row.th{min-height:38px;font-size:12px;color:var(--ink2);border-top:0}
.rec{grid-template-columns:76px minmax(150px,1fr) minmax(210px,1.6fr) minmax(180px,1.2fr) 70px 84px;min-width:940px}
.rec.job{grid-template-columns:76px minmax(150px,1fr) minmax(150px,1fr) minmax(230px,1.7fr) 96px 84px}
.est{font-size:11px;font-weight:400;color:var(--ink2);margin-left:3px}
.svc{grid-template-columns:16px minmax(180px,1.4fr) minmax(200px,1.4fr) 90px minmax(160px,1fr);min-width:760px}
.rt{grid-template-columns:16px minmax(180px,1.4fr) 110px 90px 90px 100px;min-width:640px}
.tm{font-variant-numeric:tabular-nums;color:var(--ink2)}
.two{display:flex;flex-direction:column;gap:2px;min-width:0}
.two b{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.two span{font-size:12px;color:var(--ink2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.two span.err{color:var(--danger)}
.two b.nm{white-space:normal;overflow-wrap:anywhere}
.head .tag{max-width:100%;overflow:hidden;text-overflow:ellipsis}
.who{display:flex;align-items:center;gap:10px;min-width:0}
.l1{display:flex;align-items:center;gap:6px;min-width:0}
.num{text-align:right;font-variant-numeric:tabular-nums;font-weight:500}
.num.off{color:var(--ink2);font-weight:400}.num.bad{color:var(--danger)}.num.warn{color:var(--amber)}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;color:var(--ink2)}
.dot{display:block;width:8px;height:8px;border-radius:50%;justify-self:center}
.dot.ok{background:var(--green)}.dot.bad{background:var(--danger)}.dot.warn{background:var(--amber)}.dot.off{background:var(--line2)}
.dot.run{background:var(--accent);box-shadow:0 0 0 4px var(--soft)}
.more{display:flex;justify-content:center;padding:10px;border-top:.5px solid var(--line)}
.pager{display:flex;justify-content:center;align-items:center;gap:12px;padding:10px;border-top:.5px solid var(--line)}.pager .pn{font-size:12px;color:var(--ink2);font-variant-numeric:tabular-nums}.pager .btn[aria-disabled=true]{opacity:.4;pointer-events:none}
.note{font-size:12px;color:var(--ink2);margin:0}
.st{font-size:12px;color:var(--ink2);margin:0 0 6px 2px}
.chart{padding:16px 18px 12px;display:flex;flex-direction:column;gap:8px}
.plot{display:grid;grid-template-columns:64px minmax(0,1fr);column-gap:8px}
.yax{position:relative;height:168px}.yax span{position:absolute;right:0;transform:translateY(50%);font-size:11px;color:var(--ink2);font-variant-numeric:tabular-nums}
.area{position:relative;height:168px}.grid{position:absolute;left:0;right:0;height:0;border-top:1px dashed var(--line)}.grid.base{border-top:1px solid var(--line2)}
.bars{position:absolute;inset:0;display:flex;align-items:stretch;gap:4px}
.col{flex:1;min-width:4px;display:flex;align-items:flex-end;justify-content:center}
.bv{display:block;width:72%;max-width:22px;border-radius:4px 4px 0 0;background:var(--accent)}
.col:hover .bv{opacity:.75}
.xax{display:flex;gap:4px;margin-left:72px}.xax span{flex:1;min-width:4px;text-align:center;font-size:11px;color:var(--ink2);white-space:nowrap;font-variant-numeric:tabular-nums}
.bh{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:14px 16px 6px}
.rows{display:flex;flex-direction:column;padding:0 8px 8px}
.line{display:flex;align-items:center;gap:12px;padding:10px 8px;border-radius:12px}
.line:hover{background:var(--hover)}
.rbody{flex:1;min-width:0;display:flex;flex-direction:column;gap:7px}
.rline{display:flex;align-items:baseline;gap:8px;min-width:0}
.rline b{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rline span{font-size:12px;color:var(--ink2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.track{display:block;height:4px;border-radius:999px;background:var(--hover);overflow:hidden}.track i{display:block;height:100%;border-radius:999px;background:var(--accent)}
.rnum{flex:none;display:flex;flex-direction:column;align-items:flex-end;gap:1px;min-width:96px;font-variant-numeric:tabular-nums}
.rnum b{font-weight:500}.rnum span{font-size:12px;color:var(--ink2)}
.msg{max-width:440px;margin:15vh auto 0;padding:28px;display:flex;flex-direction:column;gap:12px}
.msg h1{font-size:18px}
.row.th{background:var(--head);font-weight:500}
.st{color:var(--ink);font-weight:600}
a.t,.two b a,.l1 a{color:var(--link);text-decoration:none}a.t:hover,.two b a:hover,.l1 a:hover{text-decoration:underline;text-underline-offset:2px}
.tg{display:inline-flex;align-items:center;font-size:12px;line-height:16px;padding:1px 6px;border-radius:4px;white-space:nowrap;background:color-mix(in srgb,var(--tc) 13%,transparent);color:color-mix(in srgb,var(--tc) 72%,var(--ink));font-weight:500}
.c-gray{--tc:#777}.c-blue{--tc:#4d6bfe}.c-teal{--tc:#0097a7}.c-green{--tc:#00a35a}.c-olive{--tc:#8a8a1a}.c-orange{--tc:#d9730d}.c-red{--tc:#d61f33}.c-rose{--tc:#c2477a}.tg.c-gray{background:var(--tag);color:var(--ink2)}
.pill{display:inline-flex;align-items:center;gap:6px;font-size:12px;line-height:18px;padding:1px 9px 1px 8px;border-radius:999px;white-space:nowrap;font-weight:500;background:color-mix(in srgb,var(--tc) 13%,transparent);color:color-mix(in srgb,var(--tc) 76%,var(--ink))}
.pill i{flex:none;width:6px;height:6px;border-radius:50%;background:var(--tc)}
.two .tg{color:color-mix(in srgb,var(--tc) 72%,var(--ink));overflow:visible}.two .tg.c-gray{color:var(--ink2)}.two .l1{gap:6px}
.p-ok{--tc:var(--green)}.p-run{--tc:var(--accent)}.p-warn{--tc:var(--amber)}.p-bad{--tc:var(--danger)}.p-off{--tc:#8a8a8a}
/* Live regions (assets/live.js): a wrapper that adds no box, rows that slide in and out, a changed row's short tint, and
   colours, bars and widths that ease to their new values. No motion when the system asks for less. */
.lvc{display:contents}
@keyframes lv-in{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}
@keyframes lv-tint{from{background-color:var(--soft)}}
.lv-in{animation:lv-in .24s ease-out both,lv-tint .5s ease-out}.lv-chg{animation:lv-tint .5s ease-out}
.pill,.pill i,.sv,.num,.dot{transition:background-color .25s ease,color .25s ease}
.stk{transition:height .3s ease}.stk i{transition:flex-grow .3s ease}.track i,.sb i,.meter i{transition:width .3s ease,background-color .25s ease}
@media (prefers-reduced-motion:reduce){.lv-in,.lv-chg{animation:none}.pill,.pill i,.sv,.num,.dot,.stk,.stk i,.track i,.sb i,.meter i{transition:none}}
@media (max-width:760px){.swipehint{display:flex;align-items:center;gap:6px;margin:0 2px 8px;font-size:12px;color:var(--ink2)}.swipehint svg{flex:none;width:14px;height:14px}.app{align-content:flex-start}.side{position:static;height:auto;min-width:0;max-width:none;flex-basis:100%;border-right:0;border-bottom:.5px solid var(--line);flex-direction:row;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 12px}.brand{flex:1 1 auto;min-width:0;height:44px;padding:0;gap:8px}.brand .word{display:none}.brand .here{display:block;flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ink2);font-weight:500}.navbtn{display:inline-flex;align-items:center;gap:6px;height:44px;padding:0 14px;border-radius:999px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit;font-weight:500;cursor:pointer}.navbtn[aria-expanded=true]{background:var(--thumb);box-shadow:var(--thumb-shadow)}#console-nav{display:none}.navd{display:none;flex-basis:100%;min-width:0;max-height:calc(100dvh - 60px);overflow-y:auto;scrollbar-width:thin;margin:0;padding:0}.navd[data-open]{display:block;padding:4px 0 8px}.navd .navpin{display:grid;grid-template-columns:1fr 1fr;gap:2px 6px;margin-bottom:16px}.navd .navg{display:grid;grid-template-columns:1fr 1fr;gap:2px 6px}.nav a{min-height:44px}.foot{display:none}.main{padding:16px}.stats,.stats.s5{grid-template-columns:1fr 1fr}.stat:first-child:nth-last-child(2n+1){grid-column:1 / -1}.seg a{height:40px;padding:0 14px}}
@media (max-width:760px) and (hover:hover){.navbtn:hover{background:var(--hover)}}`;

export const icon=path=>`<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
export const ICONS={
 records:'<path d="M6 4h7.5M6 8h7.5M6 12h7.5M2.5 4h.01M2.5 8h.01M2.5 12h.01"></path>',
 tasks:'<rect x="2.5" y="2.5" width="3" height="11" rx="1"></rect><rect x="6.5" y="2.5" width="3" height="7" rx="1"></rect><rect x="10.5" y="2.5" width="3" height="9" rx="1"></rect>',
 spend:'<path d="M2 13.5h12M4 13.5V9M8 13.5V3.5M12 13.5V6.5"></path>',
 services:'<rect x="2" y="2.5" width="12" height="4.5" rx="1.3"></rect><rect x="2" y="9" width="12" height="4.5" rx="1.3"></rect><path d="M4.6 4.75h.01M4.6 11.25h.01"></path>',
 accounts:'<circle cx="6.2" cy="5.6" r="2.3"></circle><path d="M2 13.2c.5-2.3 2.1-3.6 4.2-3.6s3.7 1.3 4.2 3.6"></path><circle cx="11.4" cy="6.2" r="1.8"></circle><path d="M11.3 9.8c1.6.1 2.6 1.2 3 3"></path>',
 usage:'<path d="M2 13.5h12M4 13.5V9M8 13.5V3.5M12 13.5V6.5"></path>',
 knowledge:'<path d="M8 4.5c-1.4-1.1-3.2-1.6-5.6-1.3v8.3c2.5-.2 4.4.3 5.6 1.5 1.2-1.2 3.1-1.7 5.6-1.5V3.2c-2.4-.3-4.2.2-5.6 1.3Zm0 0V13"></path>',
 graph:'<circle cx="8" cy="8" r="1.8"></circle><circle cx="3.5" cy="3.5" r="1.3"></circle><circle cx="12.5" cy="4" r="1.3"></circle><circle cx="4" cy="12.5" r="1.3"></circle><circle cx="12.5" cy="12" r="1.3"></circle><path d="M6.6 6.7 4.5 4.5M9.5 7 11.5 5M6.7 9.4 5 11.4M9.4 9.3l2.1 1.9"></path>',
 feedback:'<path d="M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7l-3 2.5v-2.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1z"></path>',
 download:'<path d="M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10"></path>',
 quota:'<circle cx="8" cy="8" r="5.5"></circle><path d="M8 2.5V8h5.5"></path>',
 connectors:'<path d="M6.5 9.5l3-3"></path><path d="M7 4.6l1.2-1.2a2.5 2.5 0 0 1 3.5 3.5L10.5 8.1"></path><path d="M9 11.4l-1.2 1.2a2.5 2.5 0 0 1-3.5-3.5L5.5 7.9"></path>',
 projects:'<path d="M2 4.5a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z"></path>',
 scripts:'<path d="M4 2.5h6l2.5 2.5v8.5H4z"></path><path d="M6 7.5h4.5M6 10h4.5"></path>',
 data:'<path d="M2.5 13.5 6 9l3 2.5 4.5-6"></path><path d="M10.5 5.5h3v3"></path>',
 reserve:'<path d="M4 3h8l1.5 5.5V13h-11V8.5z"></path><path d="M2.5 8.5h3.2l1 2h2.6l1-2h3.2"></path>',
 server:'<rect x="2" y="2.5" width="12" height="4.5" rx="1.3"></rect><rect x="2" y="9" width="12" height="4.5" rx="1.3"></rect><path d="M4.6 4.75h.01M4.6 11.25h.01"></path>',
 computers:'<rect x="2" y="2.5" width="12" height="8.5" rx="1.3"></rect><path d="M5.5 13.5h5M8 11v2.5"></path>',
 releases:'<path d="M8 2.2 13 4.1v3.7c0 2.9-2.1 4.9-5 6-2.9-1.1-5-3.1-5-6V4.1z"></path><path d="M5.7 8.1 7.3 9.7 10.4 6.5"></path>',
 assets:'<rect x="2.5" y="3" width="11" height="10" rx="1.5"></rect><circle cx="6" cy="6.6" r="1.3"></circle><path d="M3 12l3.4-3.2 2.4 2 2-1.6 2.7 2.3"></path>',
 exams:'<rect x="3.5" y="3" width="9" height="11" rx="1.3"></rect><path d="M6.2 2.2h3.6v2H6.2z"></path><path d="M5.9 9.1 7.4 10.6 10.2 7.7"></path>',
 menu:'<path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"></path>',
 right:'<path d="M3 8h9.5M9.5 4.5 13 8l-3.5 3.5"></path>',
 left:'<path d="M13 8H3.5M6.5 4.5 3 8l3.5 3.5"></path>',
};

/**
 * Wrap a page body in the console shell: role-dependent navigation, the viewer and the page.
 * @param {{active:string,viewer:{id?:string,name:string,role:string},nav:{groups:{id:string,items:{id:string,href:string,label:string,count?:number,newTab?:boolean}[]}[],pinned:{id:string,href:string,label:string,count?:number,newTab?:boolean}[]},title:string,body:string,css?:string,logo?:string,banner?:string,script?:string|string[]|null,navScript?:string|null,embed?:boolean}} page Page parts; `nav.groups` are the untitled sidebar groups, always unfolded and set apart by space (an empty one is not drawn), `nav.pinned` the entries the phone drawer opens on, and an item with `newTab` opens in a new tab; `logo` is the address of the Muse spider image; `script` is a page script address or several; `navScript` is the phone-menu script, left out when `embed` drops the sidebar; `embed` shows a page inside a Muse card (嵌入版).
 * @returns {string} Complete HTML document.
 */
export function layout({active,viewer,nav,title,body,css='',logo='/console/assets/muse-logo.png',banner='',script=null,navScript=null,embed=false}){
 const link=item=>`<a href="${escape(item.href)}"${item.newTab?' target="_blank" rel="noopener"':''}${active===item.id?' aria-current="page"':''}>${icon(ICONS[item.id]??ICONS.records)}${escape(item.label)}${item.count?`<span class="cnt">${number(item.count)}</span>`:''}</a>`;
 const groups=nav.groups??[],pinned=nav.pinned??[];
 // A group is a run of entries with space above it: no title and no folding (owner 12-04).
 const group=(entry,items)=>items.length?`<div class="navg" data-group="${escape(entry.id)}">${items.map(link).join('')}</div>`:'';
 const sidebar=groups.map(entry=>group(entry,entry.items)).join('');
 // The phone drawer opens on the entries read most; the groups below hold the rest, so no entry repeats.
 const pinnedIds=new Set(pinned.map(item=>item.id));
 const drawer=`${pinned.length?`<div class="navpin">${pinned.map(link).join('')}</div>`:''}${groups.map(entry=>group(entry,entry.items.filter(item=>!pinnedIds.has(item.id)))).join('')}`;
 const activeLabel=[...groups.flatMap(entry=>entry.items),...pinned].find(item=>item.id===active)?.label??'';
 const scripts=[...new Set([...(Array.isArray(script)?script:script?[script]:[]),...(embed||!navScript?[]:[navScript])])];
 const roleLabel={owner:'主人',admin:'管理员',lead:'组长',member:''}[viewer.role]??'';
 return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escape(title)} · Muse 管理台</title><style>${STYLE}${css}</style>${embed?'':`<noscript><style>@media (max-width:760px){.navbtn{display:none}.navd{display:block;padding:4px 0 8px}}</style></noscript>`}${scripts.map(src=>`<script src="${escape(src)}" defer></script>`).join('')}</head>
<body${embed?' class="embed"':''}><div class="app">${embed?'':`<nav class="side" aria-label="管理台"><div class="brand"><img class="logo" src="${escape(logo)}" alt="" width="22" height="22"><span class="word">Muse 管理台</span><span class="here" aria-hidden="true">${escape(activeLabel)}</span><button class="navbtn" type="button" aria-label="打开导航菜单" aria-expanded="false" aria-controls="console-drawer">${icon(ICONS.menu)}<span>菜单</span></button></div>
<div class="nav" id="console-nav">${sidebar}</div>
<div class="nav navd" id="console-drawer">${drawer}</div>
<div class="foot"><span class="cap"><span class="av" style="background:${tint(viewer.id??viewer.name)}" aria-hidden="true">${escape(initial(viewer.name))}</span><b>${escape(viewer.name)}</b>${roleLabel?`<span class="tag">${roleLabel}</span>`:''}</span></div></nav>`}
<main class="main">${banner}${body}</main></div></body></html>`;
}

/**
 * A full-page message such as sign-in required or forbidden.
 * @param {{title:string,text:string,href?:string,label?:string,back?:string|null,home?:{href:string,label:string}} message Message parts; `back` is a
 *  same-origin console address to return to, drawn as 上一页 only when the page knows one.
 * @returns {string} Complete HTML document.
 */
export function messagePage({title,text,href,label,back=null,home={href:'/console/graph',label:'回公司图'}}){
 const lost=title==='没有权限'||title==='找不到页面';
 return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escape(title)}</title><style>${STYLE}</style></head>
<body><div class="card msg"><h1>${escape(title)}</h1>${text?`<p class="note" style="font-size:13px">${escape(text)}</p>`:''}${title==='没有权限'?`<p class="note" style="font-size:13px">找管理员开通：把这一页的地址发给管理员，请对方调整你的账号权限</p>`:''}${href?`<p style="margin:0"><a class="btn" href="${escape(href)}">${escape(label)}</a></p>`:''}${lost?`<div style="display:flex;gap:8px;flex-wrap:wrap">${back?`<a class="btn" href="${escape(back)}">上一页</a>`:''}<a class="btn" href="${escape(home.href)}">${escape(home.label)}</a></div>`:''}</div></body></html>`;
}

/**
 * Page switcher under a list (owner 12-02: 下一页 instead of 更多): 上一页, 「第 n / N 页」 and 下一页. Each link opens the
 * list at its top (`#list`, the id of the list's card), and the page number rides in the address so a reload or the back
 * button comes back to the same page. Nothing is drawn when everything fits on one page.
 * @param {{page:number,pages:number|null,href:(page:number)=>string,more?:boolean,anchor?:string}} input This page (from
 * 1), how many pages there are (null when the count is not known: then 下一页 shows while `more` is true), the address of
 * a page, whether more rows follow and the id of the element to open at.
 * @returns {string} The switcher, or '' for a single page.
 */
export function pager({page,pages,href,more=false,anchor='list'}){
 const last=pages??(more?page+1:page);
 if(last<=1&&page<=1)return '';
 const link=(to,text,on)=>on?`<a class="btn" href="${escape(href(to)+(anchor?'#'+anchor:''))}">${text}</a>`:`<span class="btn" aria-disabled="true">${text}</span>`;
 const where=pages?`第 ${number(page)} / ${number(pages)} 页`:`第 ${number(page)} 页`;
 return `<nav class="pager" aria-label="翻页">${link(page-1,'上一页',page>1)}<span class="pn">${where}</span>${link(page+1,'下一页',pages?page<pages:more)}</nav>`;
}

/**
 * The page number a list was asked for: `page` in the address, from 1; anything else is page 1.
 * @param {URLSearchParams} params The query.
 * @returns {number} Page number.
 */
export const pageOf=params=>{const text=params.get('page')??'';return /^[1-9]\d{0,5}$/.test(text)?Number(text):1;};

/**
 * Where a page of `size` rows starts and how many pages `total` rows make; a page past the end shows the last one.
 * @param {number} asked The page asked for.
 * @param {number} total How many rows there are.
 * @param {number} size Rows per page.
 * @returns {{number:number,pages:number,offset:number}} The page shown, the page count (at least 1) and its first row.
 */
export function pageAt(asked,total,size){
 const pages=Math.max(1,Math.ceil(total/size)),shown=Math.min(Math.max(1,asked),pages);
 return {number:shown,pages,offset:(shown-1)*size};
}

export const seg=(items,label)=>`<div class="seg" role="group" aria-label="${label}">${items.map(item=>`<a href="${escape(item.href)}"${item.on?' aria-current="page"':''}>${item.label}</a>`).join('')}</div>`;
const outcome=row=>row.failed?['bad','失败'+(row.http_status?' '+row.http_status:'')]:row.outcome==='active'?['run','进行中']:row.outcome==='interrupted'?['off','中断']:['ok','成功'];

const KIND_TABS=[{id:'language',label:'语言',color:'var(--k-language)'},{id:'image',label:'图片',color:'var(--k-image)'},{id:'video',label:'视频',color:'var(--k-video)'}];
const JOB_STATE={queued:['run','排队'],running:['run','进行中'],done:['ok','成功'],failed:['bad','失败'],canceled:['off','取消'],uncertain:['warn','结果不明']};
const JOB_NOTE={upscale:'画质提升',erase:'字幕擦除'};
const PURPOSE={asset:'资产',shot:'镜头',poster:'海报'};
const yuanOf=fen=>'¥'+(fen/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});

/** Media record layout stays within its own container; other tables and language rows keep the shared styles. */
const RECORD_JOB_STYLE=`<style>
.records-jobs{container-type:inline-size}
.records-jobs .rec.job{min-width:0;grid-template-columns:76px minmax(104px,.8fr) minmax(120px,1fr) minmax(180px,1.3fr) 80px minmax(224px,1.5fr)}
.records-jobs .record-state{display:flex;flex-direction:column;align-items:flex-start;gap:3px;min-width:0;overflow:visible}
.records-jobs .record-state .pill{max-width:100%;white-space:normal;overflow:visible;text-overflow:clip;flex:none}
.records-jobs .record-state .note{display:block;font-size:12px;line-height:18px;white-space:normal;overflow-wrap:normal;overflow:visible}
.records-job-help{margin:0 2px 10px;line-height:18px}
@container (max-width:900px){
 .records-jobs .rec.job.th{display:none}
 .records-jobs .rec.job:not(.th){grid-template-columns:minmax(0,1fr) 104px;gap:8px 12px;padding:14px 16px;align-items:start}
 .records-jobs .rec.job:not(.th)>:nth-child(1){grid-area:1/1;flex-direction:row;gap:8px;align-items:baseline}
 .records-jobs .rec.job:not(.th)>:nth-child(2){grid-area:4/1/5/3}
 .records-jobs .rec.job:not(.th)>:nth-child(3){grid-area:2/1/3/3}
 .records-jobs .rec.job:not(.th)>:nth-child(3)>b{white-space:normal;overflow-wrap:anywhere}
 .records-jobs .rec.job:not(.th)>:nth-child(4){grid-area:3/1/4/3}
 .records-jobs .rec.job:not(.th)>:nth-child(5){grid-area:1/2;text-align:right}
 .records-jobs .rec.job:not(.th)>:nth-child(5)::before{content:'花费 ';font-size:12px;color:var(--ink2)}
 .records-jobs .rec.job:not(.th)>:nth-child(6){grid-area:5/1/6/3;padding-top:4px}
}
</style>`;

/** Read-only record notes use platform timestamps and never turn an older percentage into current queue progress. */
function recordObservationLines(row){
 const facts=generationProgressFacts(row),lines=[];
 if(!facts)return '';
 if(facts.phaseRecordedAt!==null)lines.push((facts.percent!==null&&facts.sameRecordedTime?'阶段/进度记录 ':'阶段记录 ')+time(facts.phaseRecordedAt));
 if(facts.percent!==null)lines.push(`${facts.showRing?'最近记录进度':'上次进度'} ${facts.percent}%${facts.sameRecordedTime?'':' · '+(facts.progressRecordedAt===null?'记录时间未知':time(facts.progressRecordedAt))}`);
 else lines.push('进度未核实');
 return lines.map(line=>`<small class="note">${escape(line)}</small>`).join('');
}

/**
 * The generation-record page: a 语言 · 图片 · 视频 switch, totals for the chosen range, filters and one row per model
 * request (语言) or per image or video generation job (图片, 视频; 视频 also holds upscale and subtitle-erase jobs).
 * @param {object} data Prepared query results, the page's own filters, link builders, `placeOf` (a person's short
 *  部门 · 组 and full path), `bar` (the shared filter bar given the page's status switch and route and model selects) and
 *  `paging` (the numbered page shown, or null for an older page opened by `before`) and `filter` (the shared people
 *  filter, to tell an empty result of a filter from an empty record). Disabled accounts, which `disabledOf` names, keep
 *  their names marked 已停用 beside them. `spend` is 语言's chat money from the ledger (pagedata.mjs `recordsSpend`); its
 *  cell says — with the reason, never ¥0, when the ledger was not read.
 * @returns {string} Page body.
 */
export function recordsBody({base,hideArchived=false,totals,spend=null,filters,filter=null,options,rows,next,paging=null,nameOf,placeOf,disabledOf=()=>false,bar,exportedAt,priceVersion,query}){
 // Live regions: the totals, the rows (new ones come in on top, the shown rows still running are re-read) and the copy time.
 // An older page (`before`) keeps its rows as they are.
 const topic=(filters.kind??'language')==='language'?'requests':'generations';
 const keyed=(row,open)=>`data-key="${escape(row.id)}" data-cursor="${escape(row.started_at+'.'+row.id)}"${open?' data-open':''}`;
 const select=(name,label,values,current)=>`<label><span hidden>${label}</span><select name="${name}" aria-label="${label}"><option value="">${label}</option>${values.map(([value,text])=>`<option value="${escape(value)}"${value===current?' selected':''}>${escape(text)}</option>`).join('')}</select></label>`;
 const kind=filters.kind??'language',jobs=kind!=='language',tab=KIND_TABS.find(item=>item.id===kind)??KIND_TABS[0];
 const link=changes=>base+'/records?'+query({before:null,...changes});
 const who=row=>{const name=nameOf(row.account_id),place=placeOf(row.account_id);return `<span class="who"><span class="av" style="background:${tint(row.account_id)}" aria-hidden="true">${escape(initial(name))}</span>${nameAndDepartment(name,place.text,'',place.title)}${row.account_id&&disabledOf(row.account_id)?'<span class="tag">已停用</span>':''}</span>`;};
 let head,columns,lines;
 if(jobs){
  // Money is paid generation only; 估 marks the gateway's quote not yet settled, — a job nobody priced. A job settled at 剧变's own
  // charge shows that amount as the ledger pages do; the total adds whole-fen costs.
  const spend=`<span class="sw" style="display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:6px;background:${tab.color}"></span>${escape(tab.label)} · 花费${totals.unpriced?' · '+number(totals.unpriced)+' 条未定价':totals.estimated?' · 含 '+number(totals.estimated)+' 条估价':''}`;
  head=`<div class="stat"><span class="sl">${spend}</span><span class="sv big">${totals.fen||!totals.unpriced?escape(yuanOf(totals.fen)):'—'}</span></div>
<a class="stat" href="${escape(link({status:''}))}"><span class="sl">任务 · ${number(totals.people)} 人</span><span class="sv">${number(totals.jobs)}</span></a>
<a class="stat" href="${escape(link({status:'failed'}))}"><span class="sl">失败</span><span class="sv${totals.failed?' bad':''}">${number(totals.failed)}</span></a>
<a class="stat" href="${escape(link({status:'active'}))}"><span class="sl">进行中</span><span class="sv">${number(totals.active)}</span></a>`;
  columns='<div class="row rec job th"><span>时间</span><span>人</span><span>项目</span><span>模型</span><span style="text-align:right">花费</span><span>状态与记录</span></div>';
  lines=rows.map(row=>{
   const observed=generationObservation(row),facts={...row,...observed,progress:observed.progress};
   const [state,oldLabel]=JOB_STATE[row.status]??['off',row.status],label=generationStatusText(facts,oldLabel),priced=row.cost_fen!==null&&row.cost_fen!==undefined&&row.cost_state!=='unpriced',micros=exactMicros(row);
   const place=[row.episode?'第 '+number(row.episode)+' 集':'',PURPOSE[row.purpose]??''].filter(Boolean).join(' · ');
   return `<div class="row rec job" ${keyed(row,row.status==='queued'||row.status==='running')}><span class="two"><b class="tm" style="font-weight:400">${clock(row.started_at)}</b><span>${escape(day(row.started_at))}</span></span>
${who(row)}
<span class="two"><b${row.project?` title="${escape(row.project)}"`:''}>${row.project?escape(row.project):'<span class="note" style="font-weight:400">没归项目</span>'}</b><span>${escape(place)||'&nbsp;'}</span></span>
<span class="two"><span class="l1"><span class="tag">${escape(row.provider)}</span><b>${escape(row.model)}</b>${JOB_NOTE[row.kind]?chip('teal',JOB_NOTE[row.kind]):''}</span><span title="${escape(row.prompt_preview??'')}">${escape(row.prompt_preview||'—')}</span></span>
<span class="num${priced?'':' off'}">${priced?escape(micros===null?yuanOf(row.cost_fen):yuan(micros/MICROS_PER_YUAN))+(row.cost_state==='exact'?'':'<span class="est">估</span>'):'—'}</span>
<span class="record-state">${pill(state,label)}${recordObservationLines(facts)}</span></div>`;
  });
 }else{
  // Chat costs money (owner 12-04), but a request record carries only its tokens; the money is the ledger's, for the same
  // people and range as the other totals.
  const tokens=totals.tokens??{input:0,output:0,cacheRead:0},read=spend&&spend.fen!==null;
  const money=read?`<span class="sv">${escape(yuanOf(spend.fen))}</span><span class="sl">${spend.held?'冻结中 '+escape(yuanOf(spend.held))+' · ':''}钱以账本为准</span>`
   :`<span class="sv">—</span><span class="sl">${escape(spend?.error??'账本没读到')}</span>`;
  head=`<div class="stat"><span class="sl"><span style="display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:6px;background:${tab.color}"></span>Tokens · 输入 ${escape(tokenText(tokens.input))} · 输出 ${escape(tokenText(tokens.output))}</span><span class="sv big">${escape(tokenText(tokens.input+tokens.output))}</span></div>
<div class="stat"><span class="sl">聊天 · 花费${read&&spend.unpriced?' · '+number(spend.unpriced)+' 次未定价':''}</span>${money}</div>
<a class="stat" href="${escape(link({status:''}))}"><span class="sl">调用 · ${number(totals.people)} 人</span><span class="sv">${number(totals.requests)}</span></a>
<a class="stat" href="${escape(link({status:'failed'}))}"><span class="sl">失败</span><span class="sv${totals.failed?' bad':''}">${number(totals.failed)}</span></a>
<a class="stat" href="${escape(link({status:'active'}))}"><span class="sl">进行中</span><span class="sv">${number(totals.active)}</span></a>`;
  columns='<div class="row rec th"><span>时间</span><span>人</span><span>模型</span><span>用量</span><span style="text-align:right">耗时</span><span></span></div>';
  lines=rows.map(row=>{
   const [state,label]=outcome(row);
   const hit=row.input_tokens?Math.round(100*Number(row.cache_read_tokens??0)/Number(row.input_tokens))+'%':'—';
   return `<div class="row rec" ${keyed(row,row.outcome==='active')}><span class="tm">${clock(row.started_at)}</span>
${who(row)}
<span class="two"><span class="l1"><span class="tag">${escape(row.provider)}</span><b>${escape(row.model)}</b></span><span${row.failed?' class="err"':''}>${row.failed?escape(label):escape(time(row.started_at))}</span></span>
<span class="two"><b class="mono" style="color:var(--ink)">输入 ${number(row.input_tokens)} · 输出 ${number(row.output_tokens)}</b><span>缓存命中 ${hit}</span></span>
<span class="num off">${seconds(row.finished_at?row.finished_at-row.started_at:null)}</span>
${pill(state,label)}</div>`;
  });
 }
 const filtered=!!(filters.status||filters.provider||filters.model||filter?.active);
 const empty=filtered?`<span class="note">当前筛选下没有生成记录，<a class="t" href="${escape(base+'/records?'+query({before:null,status:'',provider:'',model:'',dept:null,group:null,person:null,department:null,page:null}))}">清除筛选</a>看全部</span>`
  :hideArchived?'<span class="note">还没有生成记录</span>':`<span class="note">还没有生成记录，<a class="t" href="${escape(base+'/projects')}">去项目</a>生成一次后这里会出现</span>`;
 return `<style>.records-stats .sv{color:var(--ink);transition:none}.records-stats .sv.bad{color:var(--danger)}</style>${jobs?RECORD_JOB_STYLE:''}<div class="head"><h1>生成记录</h1>${seg(KIND_TABS.map(item=>({label:item.label,on:item.id===kind,href:link({kind:item.id,status:'',provider:'',model:''})})),'种类')}<span class="sp"></span>
<a class="btn" href="${escape(base+'/service-status')}">服务状态</a><a class="btn" href="${escape(base+'/records.csv?'+query({before:null}))}">${icon(ICONS.download)}导出</a></div>
<div class="stats records-stats${jobs?'':' s5'}" data-live-part="stats" data-live="${topic}" data-live-every="10">${head}</div>
<div class="bar">${bar({before:seg([['','全部'],['failed','失败'],['active','进行中']].map(([id,label])=>({label,on:filters.status===id,href:link({status:id})})),'状态'),
 extras:select('provider','线路',options.providers.map(value=>[value,value]),filters.provider)+select('model','模型',options.models.map(value=>[value,value]),filters.model)})}</div>
${jobs?'<p class="note records-job-help">服务方信息为最近记录，非实时；时间由平台记录，按北京时间（UTC+8）显示。服务方时间未知。</p>':''}
<div class="card" id="list"><div class="tw${jobs?' records-jobs':''}">${columns}
<div class="lvc" data-live-part="rows"${filters.before||paging&&paging.number>1?'':` data-live="${topic}" data-live-mode="merge" data-live-max="300"`}>${lines.length?lines.join(''):`<div class="row" style="grid-template-columns:1fr" data-live-empty>${empty}</div>`}</div></div>
${paging?pager({page:paging.number,pages:paging.pages,href:number=>base+'/records?'+query({before:null,page:number>1?String(number):null})}):next?`<div class="more"><a class="btn" href="${escape(base+'/records?'+query({before:next.startedAt+'.'+next.id}))}">更早</a></div>`:''}</div>
<p class="note" data-live-part="at" data-live="${topic}" data-live-every="10">${jobs?'最近同步：':''}${escape(time(exportedAt))}</p>`;
}
