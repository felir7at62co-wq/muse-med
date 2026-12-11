/**
 * 储备栏 (owner 12-09): one row per drama kept to make scripts from, under the same 大类 · 平台 filters as the 数据榜, with
 * 剧壳导入 as one more 平台. A row shows collection and Douyin topic views, progress, when it came in, and its scripts: the
 * drafts that wait for an edit and the edited ones in 剧本库. The drama's name goes back to the 数据榜. No script: filters
 * are links, search and 移出 are forms.
 */
import {escape,number,time,seg,pager} from '../html.mjs';
import {DATA_CSS} from './data.mjs';
import {RESERVE_PLATFORMS,RESERVE_CATEGORY_PLATFORMS,BOARD_PLATFORMS,filterReserve} from '../reserve.mjs';

const PAGE_SIZE=50;
const CSS=`.rsv{grid-template-columns:minmax(200px,1.6fr) 92px 92px minmax(130px,.9fr) 104px minmax(110px,.8fr);min-width:860px}
.rsv a{color:inherit;text-decoration:none}.rsv a:hover b,.rsv .scr a:hover{text-decoration:underline}.scr{display:flex;flex-direction:column;gap:3px;font-size:12px;min-width:0}.scr a{color:var(--accent);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.in{display:flex;align-items:center;gap:6px;font-size:12px}.in form{display:inline}.in button{height:22px;padding:0 6px;font-size:11px}`;
const dot=(state,label)=>`<span class="sd ${escape(state)}"><i></i>${escape(label)}</span>`;
const big=value=>value===null||value===undefined?'—':value>=1e8?(value/1e8).toFixed(1)+'亿':value>=1e4?(value/1e4).toLocaleString('zh-CN',{maximumFractionDigits:value>=1e7?0:1})+'万':number(Math.round(value));
const query=params=>{const search=new URLSearchParams();for(const [key,value] of Object.entries(params))if(value!==null&&value!==undefined&&value!=='')search.set(key,String(value));const text=search.toString();return text?'?'+text:'';};
const day=ms=>Number.isFinite(ms)?new Date(ms+8*3_600_000).toISOString().slice(5,10):'—';
const PLATFORM_NAMES=Object.fromEntries(RESERVE_PLATFORMS);
const KIND_NAMES={transcribe:'转写稿',shell:'剧壳稿'};
const JOB_STATES={queued:['queued','排队'],downloading:['running','下载中'],transcribing:['running','转写中'],checking:['running','检查中'],published:['have','可下载'],failed:['failed','失败'],'needs-attention':['failed','待处理'],rejected:['none','复核淘汰']};
const STATE_NAMES=[['all','全部'],['script','有剧本'],['active','转写中'],['queued','排队中'],['failed','失败']];

/**
 * The 数据榜 address that shows a drama again: its platform's 全部收录, searched by name.
 * @param {{platforms:Set<string>,title:string}} row Reserve row.
 * @param {string} base Console path prefix.
 * @returns {string|null} Link, or null for a drama no 数据榜 platform has (a 剧壳 import).
 */
export function boardLink(row,base){
 const platform=BOARD_PLATFORMS.find(id=>row.platforms.has(id));
 return platform?base+'/data'+query({platform,list:'all',q:row.title.slice(0,50)}):null;
}

// The cloud's own progress comes first (owner 12-05): a script of ours, else a drama somebody has started, else the
// station's job. When the station says something else than the cloud, a second line says what. A drama a person put in
// that has nothing yet reads 等转写.
function progress(row,start,base){
 const job=row.job,[state,word]=job?JOB_STATES[job.state]??['running',String(job.state)]:[null,null];
 const why=job?.state==='rejected'?job.review?.reason:job?.lastError?.reason;
 const finished=row.edited[0]??row.drafts.find(draft=>draft.status==='final')??null;
 const running=finished?null:[...row.drafts].sort((a,b)=>b.episodes-a.episodes)[0]??null;
 let cloud=null;
 if(finished)cloud=`<a href="${escape(base+'/scripts/'+finished.id)}">${dot('have','有剧本')}</a>`;
 else if(running){
  const total=running.episodesTotal,count=total?Math.min(running.episodes,total):running.episodes;
  cloud=`<a href="${escape(base+'/scripts/'+running.id)}">${dot('running',total?`转写中 ${number(count)}/${number(total)}`:`转写中 ${number(count)} 集`)}${total?`<span class="track"><i style="width:${(100*count/total).toFixed(1)}%"></i></span>`:''}</a>`;
 }else if(start){
  const cell=dot('running','已开工 · '+start.who);
  cloud=start.task===null?cell:`<a href="${escape(base+'/tasks?view=table#t'+start.task)}">${cell}</a>`;
 }
 if(cloud){
  const agrees=finished?state==='have':!!running&&state==='running';
  return `<span class="pgc">${cloud}${job&&!agrees?`<span class="note"${why?` title="${escape(why)}"`:''}>数据站：${escape(word)}</span>`:''}</span>`;
 }
 if(!job)return row.stationScript?dot('have','有剧本'):row.pick?dot('queued','等转写'):'<span class="note">—</span>';
 const episodes=Number(job.progress?.totalEpisodes??0),count=job.state==='published'?episodes:Math.min(episodes,Number(job.progress?.episode??0));
 if((state==='running'||state==='have')&&episodes>0)return `<span class="rbody" title="${escape(word)}"><span class="track"><i style="width:${(100*count/episodes).toFixed(1)}%"></i></span><span class="note">${number(count)}/${number(episodes)}</span></span>`;
 return `<span${why?` title="${escape(why)}"`:''}>${dot(state,word)}</span>`;
}

// Edited scripts (in 剧本库) first, then the drafts that wait for an edit.
function scriptLinks(row,base){
 const links=[...row.edited.map(script=>({id:script.id,label:'剧本库',title:script.title})),
  ...row.drafts.map(draft=>({id:draft.id,label:KIND_NAMES[draft.kind]??'稿子',title:draft.title}))];
 if(!links.length)return '<span class="note">—</span>';
 return `<span class="scr">${links.slice(0,3).map(link=>`<a href="${escape(base+'/scripts/'+link.id)}" title="${escape(link.title)}">${escape(link.label)}</a>`).join('')}${links.length>3?`<span class="note">还有 ${number(links.length-3)} 份</span>`:''}</span>`;
}

function line(row,{base,csrf,mayPick,start,back,nameOf}){
 const link=boardLink(row,base),name=`<b>${escape(row.title)}</b>`;
 const under=row.tags.slice(0,3).join(' · ')||[...row.platforms].map(id=>PLATFORM_NAMES[id]).filter(Boolean).join(' · ');
 const qualified=Date.parse(row.job?.qualifiedAt??'');
 const picked=row.pick?`<span class="tm" title="${escape(nameOf(row.pick.pickedBy)+(row.pick.bot?' · 经 Muse':''))}">${day(row.pick.pickedAt)}</span>${mayPick?`<form method="post" action="${escape(base+'/reserve/remove')}"><input type="hidden" name="csrf" value="${escape(csrf)}"><input type="hidden" name="key" value="${escape(row.pick.key)}"><input type="hidden" name="back" value="${escape(back)}"><button class="btn ghost sm" type="submit" aria-label="${escape('把《'+row.title+'》移出储备')}">移出</button></form>`:''}`
  :`<span class="tm">${day(qualified)}</span>`;
 return `<div class="row rsv" data-reserve="${escape(row.key)}"><span class="two">${link?`<a href="${escape(link)}">${name}</a>`:name}<span>${escape(under)}</span></span>
<span class="num">${big(row.evaluation?.collection?.value??null)}</span><span class="num">${big(row.evaluation?.douyin?.viewCount??null)}</span>${progress(row,start,base)}
<span class="in">${picked}</span><span>${scriptLinks(row,base)}</span></div>`;
}

/**
 * 储备栏.
 * @param {object} data `base`, `csrf`, `mayPick` (may take dramas out), `categories` (`[{id,label}]`), every `rows` of the
 *  reserve (`readReserve`), the `choice` from the address (`platform`, `category`, `state`, `q`, `page`, `work`, `script`),
 *  `startOf` (reserve row → who started the drama and its task row, or null), `nameOf`, `notice`, and when the station answered
 *  (`updatedAt`, null while it does not).
 * @returns {string} Page body.
 */
export function reserveBody({base,csrf,mayPick,categories,rows,choice,startOf=()=>null,nameOf=id=>id,notice=null,updatedAt=null}){
 const {platform,category,state,q,work,script}=choice;
 const params={platform,category,state:state==='all'?null:state,q};
 const link=changes=>base+'/reserve'+query({...params,...changes});
 const narrows=RESERVE_CATEGORY_PLATFORMS.includes(platform);
 const categoryChips=[{id:null,label:'全部'},...categories].map(item=>narrows
  ?`<a href="${escape(link({category:item.id}))}"${category===item.id?' aria-current="page"':''}>${escape(item.label)}</a>`
  :`<span aria-disabled="true">${escape(item.label)}</span>`).join('');
 const platforms=seg([[null,'全部'],...RESERVE_PLATFORMS].map(([id,label])=>({label,on:platform===id,
  href:link({platform:id,category:RESERVE_CATEGORY_PLATFORMS.includes(id)?category:null})})),'平台筛选');
 const bar=`<div class="card rk"><div class="rkr"><span class="rkl">大类</span><div class="seg" role="group" aria-label="大类筛选">${categoryChips}</div></div>
<div class="rkr"><span class="rkl">平台</span>${platforms}</div></div>`;
 const head='<div class="head"><h1>储备栏</h1></div>';
 const alert=notice?`<p class="notice" role="status">${escape(notice)}</p>`:'';
 // A link from 剧本库 asks for one drama: it alone, whatever the filters.
 const one=!!(work||script);
 const picked=filterReserve(rows,one?{work,script}:{platform,category});
 const shown=one?picked:filterReserve(picked,{state,q});
 const pages=Math.max(1,Math.ceil(shown.length/PAGE_SIZE)),page=Math.min(choice.page??1,pages);
 const count=id=>filterReserve(picked,{state:id}).length;
 const back=one?link({work,script}):link({page:page>1?page:null});
 const lines=shown.slice((page-1)*PAGE_SIZE,page*PAGE_SIZE)
  .map(row=>line(row,{base,csrf,mayPick,start:startOf(row),back,nameOf})).join('');
 const table=`<div class="card"><div class="tw"><div class="row rsv th"><span>作品</span><span style="text-align:right">收藏</span><span style="text-align:right">抖音话题</span><span>进度</span><span>入选</span><span>剧本</span></div>${lines||'<div class="row" style="grid-template-columns:1fr"><span class="note">没有作品</span></div>'}</div>${one?'':pager({page,pages,href:to=>link({page:to>1?to:null}),anchor:''})}</div>`;
 const foot=updatedAt?`<p class="note">数据更新于 ${escape(time(updatedAt))}</p>`:'';
 const style=`<style>${DATA_CSS}${CSS}</style>`;
 if(one)return `${style}${head}${alert}<div class="bar"><a class="btn sm" href="${escape(base+'/reserve')}">看全部储备</a></div>${table}${foot}`;
 const working=picked.filter(row=>row.drafts.length||row.edited.length||startOf(row)).length;
 const stats=`<div class="stats s5"><div class="stat"><span class="sl">储备</span><span class="sv big">${number(picked.length)}</span></div><div class="stat"><span class="sl">有剧本</span><span class="sv">${number(count('script'))}</span></div><div class="stat"><span class="sl">转写中</span><span class="sv">${number(count('active'))}</span></div><div class="stat"><span class="sl">数据站排队</span><span class="sv">${number(count('queued'))}</span></div><div class="stat"><span class="sl">云上已在做</span><span class="sv">${number(working)}</span></div></div>`;
 const hidden=Object.entries({platform,category,state:state==='all'?null:state}).filter(([,value])=>value).map(([key,value])=>`<input type="hidden" name="${key}" value="${escape(value)}">`).join('');
 const tools=`<div class="bar">${seg(STATE_NAMES.map(([id,label])=>({label,on:state===id,href:link({state:id==='all'?null:id})})),'状态')}<span class="sp"></span><form class="sf" method="get" action="${escape(base+'/reserve')}">${hidden}<input type="search" name="q" value="${escape(q)}" placeholder="搜剧名" aria-label="搜索"></form></div>`;
 return `${style}${head}${alert}${bar}${stats}${tools}${table}${foot}`;
}
