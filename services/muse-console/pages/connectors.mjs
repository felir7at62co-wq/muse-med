/** Connector pages: one card per connector with a write-only token box, and the record of calls made with the tokens. No script; every dynamic value passes through `escape`. */
import {escape,number,time,seg,pill,chip,pager} from '../html.mjs';
import {ACCESS_CONNECTOR,CONNECTORS} from '../connectors.mjs';
import {ADX_CSS,adxConnectorCard} from './adx-connector.mjs';
import {SHORTDRAMAS_CSS,shortdramasConnectorCard} from './shortdramas-connector.mjs';

/** Extra classes for these pages; the bodies embed it in a style element. */
export const CONNECTORS_CSS=`.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px}
.cc{display:flex;flex-direction:column;gap:10px;padding:14px 16px}.cc.on{outline:2px solid var(--accent);outline-offset:-2px}
.cc h2{margin:0;font-size:15px;display:flex;align-items:center;gap:8px}.cc h2 i{width:10px;height:10px;border-radius:3px;background:var(--tc)}.cc .st2{display:flex;align-items:center;gap:6px;font-size:13px}.cc .st2 .dot{justify-self:auto}
.cc form{display:flex;gap:8px;margin:0}.cc input{flex:1;min-width:0;height:34px;padding:0 12px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit}
.cc .bad{color:var(--danger);font-size:12px}.cc input.uid{flex:0 0 96px}
.calls{grid-template-columns:120px minmax(90px,.7fr) 70px minmax(130px,.9fr) minmax(160px,1.2fr) 80px 60px 70px;min-width:900px}`;

const STATES={ready:['ok','已连接'],expired:['warn','已过期'],failed:['bad','失败'],none:['off','没填']};
// The gateway's own codes first (r41), then the console's reading of the HTTP status.
const ERRORS={connector_not_configured:'连接器服务还没配置好，请联系管理员',invalid_request:'没存上：token 格式不对',connector_upstream_failed:'对方服务暂时连不上，请稍后再试',
 rejected:'没存上：网关不收这个 token',invalid:'没存上：token 不对',not_found:'网关还没有这一功能',signin:'请重新登录',forbidden:'没有权限',
 unavailable:'网关暂时没有响应',timeout:'网关暂时没有响应',unreachable:'网关暂时没有响应',bad_response:'网关暂时没有响应',rate_limited:'太频繁了，稍后再试'};
const RESULTS={ok:['ok','成功'],unauthorized:['warn','已过期'],failed:['bad','失败']};
const nameOf=id=>CONNECTORS.find(item=>item.id===id)?.name??id;
const TINTS={jubian:'rose',nexus:'blue','drama-shell':'teal','jubian-billing':'rose'};
const query=params=>{const search=new URLSearchParams();for(const [key,value] of Object.entries(params))if(value)search.set(key,value);const text=search.toString();return text?'?'+text:'';};

/**
 * The connector cards. The 剧变 access token card (shown when the gateway lists it, to the owner only) also takes the 剧变 user id.
 * A token that states its expiry shows it; within `warnMs` of it the card says 快到期 (never with `warnMs` 0), and past it 已过期.
 * The ADX card and the 短剧创作者中心 card (company-wide, administrators only) follow them when `adx` and `shortdramas` are given.
 * @param {{base:string,csrf:string,states:Array<{id:string,state:string,checkedAt:number|null,reason:string|null,expiresAt?:number|null}>,now?:number,warnMs?:number,focus?:string|null,error?:{id:string,code:string}|null,adx?:{credentials:object|null,board:object|null,notice:{text:string,bad:boolean}|null,focused:boolean}|null,shortdramas?:{status:object|null,probe:object|null,notice:{text:string,bad:boolean}|null,focused:boolean}|null}} data Base path, form token, the viewer's states from the gateway, time and warning lead time, focused card, last save error and, for an administrator, what the station says about ADX.
 * @returns {string} Page body.
 */
export function connectorsBody({base,csrf,states,now=Date.now(),warnMs=0,focus=null,error=null,adx=null,shortdramas=null}){
 const byId=new Map(states.map(item=>[item.id,item]));
 const cards=CONNECTORS.filter(({id})=>byId.has(id)).map(({id,name})=>{
  const item=byId.get(id),ends=item.state!=='none'&&Number.isSafeInteger(item.expiresAt)?item.expiresAt:null;
  const [dot,label]=ends!==null&&item.state!=='expired'&&ends<=now?STATES.expired:ends!==null&&item.state==='ready'&&ends-now<warnMs?['warn','快到期']:STATES[item.state]??STATES.failed;
  const access=id===ACCESS_CONNECTOR;
  const failed=error?.id===id?(access&&(error.code==='invalid'||error.code==='invalid_request')?'没存上：用户 ID 或令牌格式不对':ERRORS[error.code]??ERRORS.unavailable):null;
  // 剧变 refuses a wrong user id the same way as a wrong token, so the access card says which two to check instead of 已过期.
  const told=item.reason&&(item.state==='failed'||access&&item.state==='expired');
  return `<div class="card cc${focus===id?' on':''}" id="${escape(id)}"><h2 class="c-${TINTS[id]??'gray'}"><i aria-hidden="true"></i>${escape(name)}</h2>
<span class="st2">${pill(dot,told?item.reason:label)}${item.checkedAt?`<span class="note">${escape(time(item.checkedAt))}</span>`:''}${ends!==null&&item.state!=='expired'?`<span class="note">${escape(time(ends))} 到期</span>`:''}</span>
${access?'<span class="note">剧变 API 控制台 → 个人设置 → 系统访问令牌。网关加密保存，用它按每次调用读剧变实收来对账；只有你看得到这张卡。</span>':''}${id==='jubian'?'<span class="note">用你自己的剧变账号令牌，把你在剧变的项目和余额同步到「项目 → 剧变」。和网关调剧变模型用的服务密钥是两回事：没填不影响出图出视频。</span>':''}
<form method="post" action="${escape(base+'/connectors/token')}"><input type="hidden" name="csrf" value="${escape(csrf)}"><input type="hidden" name="connector" value="${escape(id)}">${access?'<input class="uid" type="text" name="user" inputmode="numeric" pattern="[1-9][0-9]{0,9}" autocomplete="off" required maxlength="10" aria-label="剧变用户 ID" placeholder="用户 ID">':''}<input type="password" name="token" autocomplete="off" required maxlength="4096" aria-label="${escape(name)} token" placeholder="${access?'访问令牌':'token'}"><button class="btn" type="submit">测试连接</button></form>
${item.state!=='none'?`<form method="post" action="${escape(base+'/connectors/delete')}"><input type="hidden" name="csrf" value="${escape(csrf)}"><input type="hidden" name="connector" value="${escape(id)}"><button class="btn" type="submit">删除</button></form>`:''}
${failed?`<span class="bad">${escape(failed)}</span>`:''}</div>`;
 }).join('');
 return `<style>${CONNECTORS_CSS}${ADX_CSS}${SHORTDRAMAS_CSS}</style><div class="head"><h1>连接器</h1><span class="sp"></span>${seg([{label:'连接',on:true,href:base+'/connectors'},{label:'记录',on:false,href:base+'/connectors/calls'}],'连接器')}</div>
<div class="cards">${cards||'<div class="card cc"><span class="note">网关还没有连接器</span></div>'}${adx?adxConnectorCard({base,csrf,now,warnMs,...adx}):''}${shortdramas?shortdramasConnectorCard({base,csrf,now,warnMs,...shortdramas}):''}</div>`;
}

/**
 * The call record.
 * @param {{base:string,items:object[],next:string|null,paging?:{number:number,pages:number}|null,filters:{who:string|null,connector:string|null,result:string|null},people:Array<[string,string]>|null,nameOf:(id:string)=>string,connected:boolean}} data Rows from `listCalls`, the next cursor, current filters, the people the viewer may pick (null: only themself), names, and whether any calls were copied yet.
 * @returns {string} Page body.
 */
export function callsBody({base,items,next,paging=null,filters,people,nameOf:personName,connected}){
 const link=changes=>base+'/connectors/calls'+query({who:filters.who,connector:filters.connector,result:filters.result,...changes});
 const lines=items.map(item=>{
  const [dot,label]=RESULTS[item.result]??['off',item.result],asked=Object.values(item.query).join(' · ');
  return `<div class="row calls"><span class="tm">${escape(time(item.at))}</span><span class="l1">${escape(personName(item.account))}</span><span>${chip(TINTS[item.connector]??'gray',nameOf(item.connector))}</span><span class="note">${escape(item.endpoint)}</span><span class="l1">${escape(asked||'—')}</span>
<span>${pill(dot,label)}</span><span class="num">${item.rows===null?'—':number(item.rows)}</span><span class="num off">${item.ms===null?'—':number(item.ms)+' ms'}</span></div>`;
 }).join('');
 const pickPerson=people?`<form method="get" action="${escape(base+'/connectors/calls')}"><input type="hidden" name="connector" value="${escape(filters.connector??'')}"><input type="hidden" name="result" value="${escape(filters.result??'')}"><select name="who" aria-label="谁"><option value="">全部</option>${people.map(([id,name])=>`<option value="${escape(id)}"${filters.who===id?' selected':''}>${escape(name)}</option>`).join('')}</select><button class="btn" type="submit">看</button></form>`:'';
 const filtered=!!(filters.who||filters.connector||filters.result);
 const empty=filtered?`当前筛选下没有连接器记录，<a class="t" href="${escape(base+'/connectors/calls')}">清除筛选</a>看全部`
  :`还没有连接器记录，<a class="t" href="${escape(base+'/connectors')}">去连接器</a>${connected?'保存 token 后这里会出现':'网关回传后这里会出现'}`;
 return `<style>${CONNECTORS_CSS}</style><div class="head"><h1>连接器</h1><span class="sp"></span>${seg([{label:'连接',on:false,href:base+'/connectors'},{label:'记录',on:true,href:base+'/connectors/calls'}],'连接器')}</div>
<div class="bar">${seg([{label:'全部',on:!filters.connector,href:link({connector:null,cursor:null})},...CONNECTORS.map(item=>({label:item.name,on:filters.connector===item.id,href:link({connector:item.id})}))],'连接器')}
${seg([{label:'全部',on:!filters.result,href:link({result:null})},{label:'失败',on:filters.result==='failed',href:link({result:'failed'})},{label:'已过期',on:filters.result==='unauthorized',href:link({result:'unauthorized'})}],'结果')}${pickPerson}</div>
<div class="card" id="list"><div class="tw"><div class="row calls th"><span>时间</span><span>谁</span><span>连接器</span><span>接口</span><span>查的什么</span><span>结果</span><span class="r">行数</span><span class="r">耗时</span></div>
${lines||`<div class="row" style="grid-template-columns:1fr"><span class="note">${empty}</span></div>`}</div>
${paging?pager({page:paging.number,pages:paging.pages,href:number=>link({page:number>1?String(number):null})}):next?`<div class="more"><a class="btn" href="${escape(link({cursor:next}))}">更多</a></div>`:''}</div>`;
}
