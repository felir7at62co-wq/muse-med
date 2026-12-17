/**
 * 我的电脑: the computers the viewer's account is signed in on and connected now, 「进入」 opening one for remote use; and,
 * while the gateway's MCP door is on, the outside agents the viewer connected through it, each with 「断开」 (owner 12-11).
 * No script.
 */
import {escape,icon} from '../html.mjs';

// The gateway's remote mount of one computer; ids are checked as UUIDs where they are read.
const desktopHref=id=>'/desktop/'+encodeURIComponent(id)+'/';

/** Extra classes for this page. */
export const COMPUTERS_CSS=`.pc{grid-template-columns:36px minmax(200px,1fr) 150px;min-width:480px;min-height:64px}.pc .act{display:flex;align-items:center;justify-content:flex-end;gap:6px}
.pi{width:36px;height:36px;border-radius:10px;background:var(--hover);display:inline-flex;align-items:center;justify-content:center;color:var(--ink2)}.pi.cloud{background:var(--soft);color:var(--accent)}
.pc .btn{height:28px;padding:0 12px;font-size:12px}
.pa{grid-template-columns:36px minmax(0,1fr) 120px 120px 72px;min-height:64px}.pa .act{display:flex;justify-content:flex-end}.pa .btn{height:28px;padding:0 12px;font-size:12px}.pa .tm{font-size:13px;color:var(--ink2);font-variant-numeric:tabular-nums}
.pa .two{gap:4px}.pa .granted{white-space:normal;overflow:visible;text-wrap:pretty}.card.pcs{container-type:inline-size}.pcs{margin-top:12px}.pcn{padding:10px 14px;border-radius:10px;background:var(--hover);color:var(--ink)}.pcn.bad{color:var(--danger)}
.pce code{padding:1px 6px;border-radius:6px;background:var(--hover);font-size:12px}
@media (max-width:760px){.pc.th{display:none}.pc{grid-template-columns:36px minmax(0,1fr);min-width:0;row-gap:8px;column-gap:12px;padding:12px 14px}.pc .act{grid-column:2;justify-content:flex-start}}
@container (max-width:680px){.pa.th{display:none}.pa{grid-template-columns:36px minmax(0,1fr);gap:8px 12px;padding:12px 14px}.pa .act{grid-column:2;justify-content:flex-start}
.pa .btn{height:40px;padding:0 16px}.pa .tm{grid-column:2}.pa .tm+.tm{margin-top:-6px}.pa .tm::before{content:attr(data-l)' '}}`;

const SHAPES={
 cloud:'<path d="M4.6 12.5h6.9a2.9 2.9 0 0 0 .3-5.8 4 4 0 0 0-7.6.9 2.5 2.5 0 0 0 .4 4.9z"></path>',
 laptop:'<rect x="3" y="3" width="10" height="7" rx="1"></rect><path d="M1.5 12.5h13"></path>',
 desktop:'<rect x="2" y="2.5" width="12" height="8.5" rx="1.3"></rect><path d="M5.5 13.5h5M8 11v2.5"></path>',
};
const AGENT_SHAPE='<rect x="2" y="3" width="12" height="10" rx="1.5"></rect><path d="M5 6.8 7 8.3 5 9.8M8.5 10.2h2.5"></path>';
const SYSTEMS={win32:'Windows',darwin:'macOS',linux:'Linux',unknown:'电脑'};
// The cloud Muse is the account's Linux computer; Macs are drawn as laptops, Windows machines as desktops.
const shapeOf=platform=>platform==='linux'?'cloud':platform==='darwin'?'laptop':'desktop';

// Beijing time parts of a moment.
const parts=at=>{const [date,clock]=new Date(at+8*3_600_000).toISOString().split('T');return {date,day:date.slice(5).replace('-','/'),clock:clock.slice(0,5)};};
// When an agent connected: the day and time, with the year when it is not this year's.
const whenDay=(at,now)=>{const one=parts(at);return (one.date.slice(0,4)===parts(now).date.slice(0,4)?one.day:one.date.replaceAll('-','/'))+' '+one.clock;};
// When an agent was last used: minutes ago within the hour, else today, yesterday or the day.
const whenUsed=(at,now)=>{
 if(at===null)return '还没用过';
 const gone=now-at;
 if(gone<60_000)return '刚刚';
 if(gone<3_600_000)return Math.floor(gone/60_000)+' 分钟前';
 const one=parts(at),today=parts(now).date,yesterday=parts(now-86_400_000).date;
 return one.date===today?'今天 '+one.clock:one.date===yesterday?'昨天 '+one.clock:whenDay(at,now);
};

// Only describe a fully recognized grant. A missing scope says nothing about the tools available now.
function grantedAccess(scope){
 const names=new Map([
  ['knowledge.read','读取公司知识'],
  ['gen.read','查看模型与价格、我的生成任务与成品、余额与额度'],
  ['dl.use','提交、查看和停止本人的红果下载并领取链接'],
  ['novel.use','搜索授权小说、提交和管理本人的下载并领取 TXT'],
  ['data.read','查询本人可见的数据站书目'],
 ]);
 if(typeof scope!=='string')return '授权范围未知';
 const requested=scope.split(' '),unique=new Set(requested);
 if(unique.size!==requested.length||requested.some(name=>!names.has(name)))return '授权范围未知';
 return '已授权'+[...names].filter(([name])=>unique.has(name)).map(([,label])=>label).join('，');
}

/**
 * The outside agents the viewer connected, each with 「断开」, or how to connect one when there is none.
 * @param {{items:{id:string,agent:string,scope?:string|null,connectedAt:number,lastUsedAt:number|null}[],mcpUrl:string|null}|{unread:true}} agents The connections, or that they could not be read.
 * @param {{base:string,csrf:string,now:number}} context Console path prefix, form token and the time now.
 * @returns {string} HTML.
 */
function agentsCard(agents,{base,csrf,now}){
 if(agents.unread)return '<p class="note pcs">连着的智能体现在读不到，过一会儿再看</p>';
 const rows=agents.items.map(item=>{
  const granted=grantedAccess(item.scope);
  return `<div class="row pa"><span class="pi">${icon(AGENT_SHAPE)}</span><span class="two"><b class="nm" dir="auto">${escape(item.agent)}</b><span class="granted">${granted}</span></span>
<span class="tm" data-l="连上">${escape(whenDay(item.connectedAt,now))}</span><span class="tm" data-l="最后用">${escape(whenUsed(item.lastUsedAt,now))}</span>
<span class="act"><form method="post" action="${escape(base)}/computers/disconnect"><input type="hidden" name="csrf" value="${escape(csrf)}"><input type="hidden" name="id" value="${item.id}"><button class="btn" aria-label="断开 ${escape(item.agent)}，${granted}">断开</button></form></span></div>`;
 });
 const empty=`<div class="row pce" style="grid-template-columns:1fr"><span class="note">没有连着的智能体：在 Codex、Claude Code 里加上 ${agents.mcpUrl?`<code>${escape(agents.mcpUrl)}</code>`:'Muse 的 MCP 地址'}，用飞书登录</span></div>`;
 return `<div class="card pcs"><div class="tw"><div class="row pa th"><span></span><span>智能体</span><span>连上</span><span>最后用</span><span></span></div>${rows.join('')||empty}</div></div>`;
}

/**
 * The 我的电脑 page.
 * @param {{computers:{id:string,name:string,platform:string,online:boolean}[],agents?:object|null,notice?:{text:string,bad?:boolean}|null,base?:string,csrf?:string,now?:number}} data
 * The account's computers (only the connected ones are listed, the cloud Muse first); the agents connected through the
 * MCP door (`agentsCard`; null leaves them out, as while the door is not on); what disconnecting one said; and the console
 * path prefix, form token and time now the agents need.
 * @returns {string} Page body.
 */
export function computersBody({computers,agents=null,notice=null,base='',csrf='',now=Date.now()}){
 const shown=computers.filter(item=>item.online).sort((a,b)=>(shapeOf(a.platform)==='cloud'?0:1)-(shapeOf(b.platform)==='cloud'?0:1)||a.name.localeCompare(b.name,'zh-CN'));
 const rows=shown.map(item=>{const shape=shapeOf(item.platform);return `<div class="row pc"><span class="pi${shape==='cloud'?' cloud':''}">${icon(SHAPES[shape])}</span>
<span class="two"><b>${escape(item.name)}</b><span>${escape(SYSTEMS[item.platform]??'电脑')}</span></span>
<span class="act"><a class="btn" href="${escape(desktopHref(item.id))}">进入</a></span></div>`;});
 return `<style>${COMPUTERS_CSS}</style><div class="head"><h1>我的电脑</h1></div>
${notice?`<p class="note pcn${notice.bad?' bad':''}" role="status">${escape(notice.text)}</p>`:''}
<div class="card"><div class="tw"><div class="row pc th"><span></span><span>电脑</span><span></span></div>${rows.join('')||'<div class="row" style="grid-template-columns:1fr"><span class="note">没有登录着的电脑：在电脑上打开 Muse，用这个账号登录</span></div>'}</div></div>${agents?agentsCard(agents,{base,csrf,now}):''}`;
}
