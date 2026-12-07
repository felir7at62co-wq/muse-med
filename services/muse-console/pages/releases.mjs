/**
 * 放行记录 (`/console/releases`): the transcription release rows, newest first, read-only. The owner and full
 * administrators see every account's rows and filter by 部门 → 组 → 人 with the shared bar (filters.mjs); everyone
 * else sees their own account's. 剧 (name, folder or work id), 集 (one episode a row covers) and 动作 filter for everyone.
 * A withdrawn grant is marked and links to the row that withdrew it, and a withdrawal links back to its grant. The list
 * is a live region on the `releases` topic, so new rows slide in while the page is open.
 */
import {escape,pill,chip,clock,day,tint,initial,nameAndDepartment,seg,pager,pageOf,pageAt} from '../html.mjs';
import {releaseWho} from '../who.mjs';
import {manages} from '../access.mjs';
import {filterOf,filterBar} from '../filters.mjs';
import {listReleases,withdrawalsOf,grantsOf,episodesText} from '../releases.mjs';

const PAGE=100;
const ACTIONS=[['','全部'],['grant','放行'],['revoke','撤回'],['unreleased','未放行']];
const STATE={grant:['ok','放行'],revoke:['warn','撤回'],unreleased:['bad','未放行']};

/** Classes the page adds to the console stylesheet. */
export const RELEASES_CSS=`.rl{grid-template-columns:76px minmax(150px,1fr) minmax(110px,.75fr) minmax(200px,1.5fr) minmax(80px,.55fr) 104px minmax(200px,1.6fr);min-width:1060px;scroll-margin-top:16px}
.rl.own{grid-template-columns:76px minmax(110px,.75fr) minmax(220px,1.6fr) minmax(80px,.55fr) 104px minmax(220px,1.8fr);min-width:900px}
.rl:target{background:var(--soft)}.rl .ep{font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.rl .nt{font-size:12px;color:var(--ink2);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.rl .act{display:flex;flex-direction:column;align-items:flex-start;gap:3px;min-width:0}.rl .act a{font-size:12px;color:var(--link);text-decoration:none;white-space:nowrap}.rl .act a:hover{text-decoration:underline}
.rl .act .off{font-size:12px;color:var(--ink2);white-space:nowrap}.fl input[type=search],.fl input[type=number]{height:32px;padding:0 10px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit}
.fl input[type=search]{width:160px}.fl input[type=number]{width:72px}`;

// A grant's start, to the minute: 11/29 09:00.
const minute=ms=>new Date(ms).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
const numberOf=(params,key,max)=>/^\d{1,9}$/.test(params.get(key)??'')&&Number(params.get(key))>=1&&Number(params.get(key))<=max?Number(params.get(key)):undefined;

/**
 * The page body.
 * @param {object} ctx Request context.
 * @param {URLSearchParams} params Query: `q`, `ep`, `action`, `page` (from 1; `before` still opens the rows before a `seq`, for links to one row), and for managers `dept`, `group`, `person`.
 * @returns {string} HTML.
 */
export function releasesBody(ctx,params){
 const base=ctx.config.basePath,manager=manages(ctx.scope);
 const q=(params.get('q')??'').trim().slice(0,100),ep=numberOf(params,'ep',9999),before=numberOf(params,'before',Number.MAX_SAFE_INTEGER);
 const action=ACTIONS.some(([id])=>id&&id===params.get('action'))?params.get('action'):'';
 // Managers filter people with the shared bar; everyone else reads only their own account and gets no people selects.
 const people=manager?filterOf(ctx,params):null;
 const accounts=manager?(people.active?people.accounts:null):[ctx.me.id];
 const own={q,ep:ep===undefined?'':String(ep),action};
 const query=(changes={})=>{const merged={...people?.query()??{},...own,...changes};return new URLSearchParams(Object.entries(merged).filter(([,value])=>value!==null&&value!==undefined&&value!=='')).toString();};
 const link=changes=>base+'/releases'+(query(changes)?'?'+query(changes):'');
 const filters={accounts,q:q||undefined,episode:ep,action:action||undefined,before,newest:true};
 // Numbered pages of 100, newest first (owner 12-02); only page 1 takes new rows live.
 const {total}=listReleases(ctx.state,{...filters,limit:1,count:true}),paging=pageAt(pageOf(params),total,PAGE);
 const {rows}=listReleases(ctx.state,{...filters,limit:PAGE,offset:paging.offset});
 const withdrawn=withdrawalsOf(ctx.state,rows),grants=grantsOf(ctx.state,rows);
 const at=seq=>base+'/releases?before='+(seq+1)+'#r'+seq;
 const placeOf=account=>people?.placeOf(account)??{text:'',title:''};
 const line=row=>{
  const [state,label]=STATE[row.action],key=row.account+'\n'+(row.action==='revoke'?row.revokes:row.id),undo=withdrawn.get(key);
  const when=Date.parse(row.at),name=ctx.names.nameOf(row.account),place=placeOf(row.account);
  const who=manager?`<span class="who"><span class="av" style="background:${tint(row.account)}" aria-hidden="true">${escape(initial(name))}</span>${nameAndDepartment(name,place.text,'',place.title)}</span>`:'';
  const drama=row.name??row.workId??'—',where=row.scope==='publish'?row.workId&&row.name?row.workId:'':row.project??'';
  const status=row.action==='grant'&&undo?`${pill('off','已撤回')}<a href="${escape(at(undo.seq))}">${escape(undo.id)}</a>`
   :row.action==='revoke'?`${pill(state,label)}${grants.has(key)?`<a href="${escape(at(grants.get(key)))}">${escape(row.revokes)}</a>`:`<span class="off">${escape(row.revokes)}</span>`}`
   :`${pill(state,label)}${row.from&&Date.parse(row.from)>ctx.now?`<span class="off">${escape(minute(Date.parse(row.from)))} 起</span>`:''}`;
  return `<div class="row rl${manager?'':' own'}" id="r${row.seq}" data-key="${row.seq}" data-cursor="${row.seq}.0"><span class="two"><b class="tm" style="font-weight:400" title="${escape(row.at)}">${escape(clock(when))}</b><span>${escape(day(when))}</span></span>
${who}<span class="two"><b>${escape(releaseWho(ctx.names.nameOf,row))}</b><span>${row.by.via?escape('经 '+row.by.via):'&nbsp;'}</span></span>
<span class="two"><span class="l1"><b>${escape(drama)}</b>${row.scope==='publish'?chip('teal','上架'):''}</span><span title="${escape(where)}">${where?escape(where):'&nbsp;'}</span></span>
<span class="ep">${escape(episodesText(row.episodes))||'—'}</span>
<span class="act">${status}</span>
<span class="nt" title="${escape(row.note??'')}">${escape(row.note??'')}</span></div>`;
 };
 const extras=`<input type="search" name="q" value="${escape(q)}" placeholder="剧" aria-label="剧名、文件夹或作品">`
  +`<input type="number" name="ep" value="${escape(own.ep)}" min="1" max="9999" placeholder="集" aria-label="集">`;
 const shown=people??{choices:{departments:[],groups:[],people:[]},single:true,range:null,department:'',active:false};
 const bar=filterBar({...shown,active:shown.active||!!q||ep!==undefined},{action:base+'/releases',href:()=>link({...Object.fromEntries(['dept','group','person','department'].map(key=>[key,null])),q:null,ep:null}),
  keep:[['action',action]],extras});
 const head=manager?'<div class="row rl th"><span>时间</span><span>账号</span><span>谁</span><span>剧</span><span>集</span><span>动作</span><span>说明</span></div>'
  :'<div class="row rl own th"><span>时间</span><span>谁</span><span>剧</span><span>集</span><span>动作</span><span>说明</span></div>';
 const filtered=!!(q||ep!==undefined||action||people?.active);
 const empty=filtered?`<div class="row" style="grid-template-columns:1fr" data-live-empty><span class="note">当前筛选下没有放行记录，<a class="t" href="${escape(base+'/releases')}">清除筛选</a>看全部</span></div>`
  :`<div class="row" style="grid-template-columns:1fr" data-live-empty><span class="note">还没有放行记录，<a class="t" href="${escape(base+'/scripts')}">去剧本库</a>定稿后这里会出现</span></div>`;
 return `<div class="head"><h1>放行记录</h1>${seg(ACTIONS.map(([id,label])=>({label,on:id===action,href:link({action:id})})),'动作')}</div>
<div class="bar">${bar}</div>
<div class="card" id="list"><div class="tw">${head}
<div class="lvc" data-live-part="rows"${before===undefined&&paging.number===1?' data-live="releases" data-live-mode="merge" data-live-max="300"':''}>${rows.length?rows.map(line).join(''):empty}</div></div>
${pager({page:paging.number,pages:paging.pages,href:number=>link({page:number>1?String(number):null})})}</div>`;
}
