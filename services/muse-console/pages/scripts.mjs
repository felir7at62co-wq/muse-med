/** Script library pages: the list (剧本榜) and one drama. No script; every dynamic value passes through `escape`. */
import {escape,number,time,seg,icon,ICONS} from '../html.mjs';
import {LOW_DENSITY} from '../scripts.mjs';

/** Extra classes for these pages; the bodies embed it in a style element. */
export const SCRIPTS_CSS=`.scr{grid-template-columns:minmax(200px,1.6fr) minmax(110px,.8fr) 80px 110px minmax(120px,.8fr) 60px 40px;min-width:880px}
.eps{grid-template-columns:70px minmax(160px,1fr) 80px;min-width:420px}
.ver{grid-template-columns:50px 90px minmax(120px,1fr) 150px;min-width:520px}
.st2{display:flex;align-items:center;gap:6px}.st2 .dot{justify-self:auto}
.warnline{color:var(--amber);display:inline-flex;align-items:center;gap:4px}
.pv{display:block;font-size:12px;color:var(--ink2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}`;

const STATUS={final:['ok','定稿'],transcribing:['run','转写中'],checking:['warn','待查'],missing:['off','缺说明']};
const WARN='<path d="M8 2.2 14.3 13H1.7zM8 6.5v3.2M8 11.4h.01"></path>';
const FILTERS=[['','全部'],['final','定稿'],['transcribing','转写中'],['review','待查']];
const SORTS=[['heat','按热度'],['finished','按完成时间'],['chars','按字数']];
const query=params=>{const search=new URLSearchParams();for(const [key,value] of Object.entries(params))if(value)search.set(key,value);const text=search.toString();return text?'?'+text:'';};

/**
 * The script library list.
 * @param {{base:string,rows:object[],stats:{final:number,episodes:number,chars:number,medianCpm:number|null,lowDensity:number},status?:string,sort?:string,q?:string,next?:string|null,heat?:Map<string,number>}} data Rows from `listScripts`, figures from `scriptStats`, current filter (`''`, `final`, `transcribing`, `review`), sort and search, next cursor, and heat ranks by work id or title.
 * @returns {string} Page body.
 */
export function scriptsBody({base,rows,stats,status='',sort='heat',q='',next=null,heat=new Map()}){
 const link=changes=>base+'/scripts'+query({status,sort,q,...changes});
 const lines=rows.map(row=>{
  const [state,label]=STATUS[row.status]??['off',row.status];
  const total=row.episodes_total||row.episodes,share=total?Math.min(100,100*row.episodes/total):0;
  const low=row.cpm!==null&&row.cpm<LOW_DENSITY;
  const rank=heat.get(row.work_id)??heat.get(row.title)??row.heat??null;
  return `<div class="row scr"><span class="two"><b><a href="${escape(base+'/scripts/'+row.id)}">${escape(row.title)}</a></b><span>${escape([row.platform,time(row.updated_at)].filter(Boolean).join(' · '))}</span></span>
<span class="rbody"><span class="track"><i style="width:${share.toFixed(1)}%"></i></span><span class="note">${number(row.episodes)}/${total?number(total):'—'}</span></span>
<span class="num">${number(row.chars)}</span>
<span class="num${low?' warn':row.cpm===null?' off':''}">${low?`<span class="warnline">${icon(WARN)}偏薄</span> `:''}${row.cpm===null?'—':number(Math.round(row.cpm))}</span>
<span class="st2"><span class="dot ${state}" aria-hidden="true"></span>${escape(label)}</span>
<span class="note">${rank?'#'+number(rank):'—'}</span>
<a href="${escape(base+'/scripts/'+row.id+'/download')}" aria-label="下载">${icon(ICONS.download)}</a></div>`;
 });
 const stat=(label,value,cls='')=>`<div class="stat"><span class="sl">${label}</span><span class="sv${cls}">${value}</span></div>`;
 return `<style>${SCRIPTS_CSS}</style><div class="head"><h1>剧本</h1><span class="sp"></span>${seg(SORTS.map(([id,text])=>({label:text,on:sort===id,href:link({sort:id})})),'排序')}</div>
<div class="stats">${stat('定稿',number(stats.final),' big')}${stat('集数',number(stats.episodes))}${stat('字数',number(stats.chars))}${stat('字/分钟 中位数 · '+number(stats.lowDensity)+' 部偏薄',stats.medianCpm===null?'—':number(Math.round(stats.medianCpm)))}</div>
<div class="bar">${seg(FILTERS.map(([id,text])=>({label:text,on:status===id,href:link({status:id})})),'状态')}
<form method="get" action="${escape(base+'/scripts')}"><input type="hidden" name="status" value="${escape(status)}"><input type="hidden" name="sort" value="${escape(sort)}"><input type="search" name="q" value="${escape(q)}" aria-label="搜索" placeholder="搜索" style="height:34px;padding:0 12px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit"><button class="btn" type="submit">搜索</button></form></div>
<div class="card"><div class="tw"><div class="row scr th"><span>剧名</span><span>集数</span><span style="text-align:right">字数</span><span style="text-align:right">字/分钟</span><span>状态</span><span>热度</span><span></span></div>
${lines.length?lines.join(''):'<div class="row" style="grid-template-columns:1fr"><span class="note">没有剧本</span></div>'}</div>
${next?`<div class="more"><a class="btn" href="${escape(link({cursor:next}))}">更多</a></div>`:''}</div>`;
}

/**
 * One drama: version list and the episodes of the shown version.
 * @param {{base:string,script:object,versions:{number:number,chars:number,submitted_by:string|null,submitted_at:number,source:string|null,episodes:number}[],version:number,episodes:{order:number,title:string,content:string}[],total:number,from?:number,next?:number|null}} data `script` and `versions` from `getScript`, the shown version's page from `getEpisodes`, and the `order` to continue from (or null).
 * @returns {string} Page body.
 */
export function scriptBody({base,script,versions,version,episodes,total,from=0,next=null}){
 const [state,label]=STATUS[script.status]??['off',script.status];
 const here=`${base}/scripts/${script.id}`;
 const low=script.cpm!==null&&script.cpm!==undefined&&script.cpm<LOW_DENSITY;
 const versionRows=versions.map(item=>`<div class="row ver"><span class="num"><a href="${escape(here+'?version='+item.number)}"${item.number===version?' aria-current="page"':''}>v${number(item.number)}</a></span><span class="num">${number(item.chars)}</span><span class="note">${escape(item.submitted_by??'—')}${item.source?' · '+escape(item.source):''}</span><span class="tm">${escape(time(item.submitted_at))}</span></div>`);
 const lines=episodes.map(episode=>`<div class="row eps"><span class="num"><a href="${escape(here+'/'+episode.order+'?version='+version)}">${number(episode.order)}</a></span><span class="two"><b>${escape(episode.title)}</b><span class="pv">${escape([...episode.content].slice(0,80).join('').replace(/\s+/g,' '))}</span></span><span class="num off">${number([...episode.content].length)}</span></div>`);
 return `<style>${SCRIPTS_CSS}</style><div class="head"><h1>${escape(script.title)}</h1><span class="tag">${escape(script.platform??'')}</span><span class="st2"><span class="dot ${state}" aria-hidden="true"></span>${escape(label)}</span>${low?`<span class="warnline">${icon(WARN)}偏薄 ${number(Math.round(script.cpm))} 字/分钟</span>`:''}<span class="sp"></span>
<a class="btn" href="${escape(here+'/download?version='+version)}">${icon(ICONS.download)}下载</a></div>
<div class="card"><div class="tw"><div class="row ver th"><span>版本</span><span style="text-align:right">字数</span><span>提交</span><span>时间</span></div>${versionRows.join('')||'<div class="row" style="grid-template-columns:1fr"><span class="note">没有版本</span></div>'}</div></div>
<div class="card"><div class="tw"><div class="row eps th"><span style="text-align:right">集</span><span>内容</span><span style="text-align:right">字数</span></div>
${lines.length?lines.join(''):'<div class="row" style="grid-template-columns:1fr"><span class="note">没有分集</span></div>'}</div>
${next?`<div class="more"><a class="btn" href="${escape(here+'?version='+version+'&from='+next)}">更多</a></div>`:''}</div>
<p class="note">共 ${number(total)} 集${from?' · 从第 '+number(from)+' 集':''}</p>`;
}
