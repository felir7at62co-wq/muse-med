/** 我的电脑: the computers the viewer's account is signed in on and connected now; 「进入」 opens one for remote use. No script. */
import {escape,icon} from '../html.mjs';

// The gateway's remote mount of one computer; ids are checked as UUIDs where they are read.
const desktopHref=id=>'/desktop/'+encodeURIComponent(id)+'/';

/** Extra classes for this page. */
export const COMPUTERS_CSS=`.pc{grid-template-columns:36px minmax(200px,1fr) 150px;min-width:480px;min-height:64px}.pc .act{display:flex;align-items:center;justify-content:flex-end;gap:6px}
.pi{width:36px;height:36px;border-radius:10px;background:var(--hover);display:inline-flex;align-items:center;justify-content:center;color:var(--ink2)}.pi.cloud{background:var(--soft);color:var(--accent)}
.pc .btn{height:28px;padding:0 12px;font-size:12px}
@media (max-width:760px){.pc.th{display:none}.pc{grid-template-columns:36px minmax(0,1fr);min-width:0;row-gap:8px;column-gap:12px;padding:12px 14px}.pc .act{grid-column:2;justify-content:flex-start}}`;

const SHAPES={
 cloud:'<path d="M4.6 12.5h6.9a2.9 2.9 0 0 0 .3-5.8 4 4 0 0 0-7.6.9 2.5 2.5 0 0 0 .4 4.9z"></path>',
 laptop:'<rect x="3" y="3" width="10" height="7" rx="1"></rect><path d="M1.5 12.5h13"></path>',
 desktop:'<rect x="2" y="2.5" width="12" height="8.5" rx="1.3"></rect><path d="M5.5 13.5h5M8 11v2.5"></path>',
};
const SYSTEMS={win32:'Windows',darwin:'macOS',linux:'Linux',unknown:'电脑'};
// The cloud Muse is the account's Linux computer; Macs are drawn as laptops, Windows machines as desktops.
const shapeOf=platform=>platform==='linux'?'cloud':platform==='darwin'?'laptop':'desktop';

/**
 * The 我的电脑 page.
 * @param {{computers:{id:string,name:string,platform:string,online:boolean}[]}} data The account's computers; only the connected ones are listed, the cloud Muse first.
 * @returns {string} Page body.
 */
export function computersBody({computers}){
 const shown=computers.filter(item=>item.online).sort((a,b)=>(shapeOf(a.platform)==='cloud'?0:1)-(shapeOf(b.platform)==='cloud'?0:1)||a.name.localeCompare(b.name,'zh-CN'));
 const rows=shown.map(item=>{const shape=shapeOf(item.platform);return `<div class="row pc"><span class="pi${shape==='cloud'?' cloud':''}">${icon(SHAPES[shape])}</span>
<span class="two"><b>${escape(item.name)}</b><span>${escape(SYSTEMS[item.platform]??'电脑')}</span></span>
<span class="act"><a class="btn" href="${escape(desktopHref(item.id))}">进入</a></span></div>`;});
 return `<style>${COMPUTERS_CSS}</style><div class="head"><h1>我的电脑</h1></div>
<div class="card"><div class="tw"><div class="row pc th"><span></span><span>电脑</span><span></span></div>${rows.join('')||'<div class="row" style="grid-template-columns:1fr"><span class="note">没有登录着的电脑：在电脑上打开 Muse，用这个账号登录</span></div>'}</div></div>`;
}
