/** Script library pages: the list (剧本库) and one drama. No script; every dynamic value passes through `escape`. Episodes open in place through `details`. */
import {escape,number,time,day,seg,icon,ICONS,pill,chip} from '../html.mjs';
import {LOW_DENSITY} from '../scripts.mjs';

/** Extra classes for these pages; the bodies embed it in a style element. */
export const SCRIPTS_CSS=`.scr{grid-template-columns:minmax(200px,1.6fr) minmax(110px,.8fr) 80px 110px minmax(120px,.8fr) 60px 40px;min-width:880px}
.eps{grid-template-columns:70px minmax(160px,1fr) 80px;min-width:420px}
.ver{grid-template-columns:50px 90px minmax(120px,1fr) 150px;min-width:520px}
.st2{display:flex;align-items:center;gap:6px}.st2 .dot{justify-self:auto}
.warnline{color:var(--amber);display:inline-flex;align-items:center;gap:4px}
.pv{display:block;font-size:12px;color:var(--ink2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rel{grid-template-columns:minmax(160px,1fr) 80px 110px;min-width:400px}
.facts{display:flex;flex-wrap:wrap;gap:6px 16px;font-size:12px;color:var(--ink2)}.facts b{color:var(--ink);font-weight:500;font-variant-numeric:tabular-nums}
.hov:hover{background:var(--hover)}
details.ep>summary{list-style:none;cursor:pointer}details.ep>summary::-webkit-details-marker{display:none}
details.ep[open]>summary .pv{display:none}
.text{padding:12px 16px 16px 102px;border-top:.5px solid var(--line);white-space:pre-wrap;line-height:22px;font-size:13px;max-width:780px;overflow-wrap:anywhere}
.sf input{height:34px;padding:0 12px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit}
@media (max-width:760px){.text{padding-left:16px}}`;

const STATUS={final:['ok','定稿'],transcribing:['run','转写中'],checking:['warn','待查'],missing:['off','缺说明']};
// Each platform keeps one tint so a list reads at a glance.
const PLATFORMS={hongguo:['red','红果'],douyin:['teal','抖音'],fanqie:['orange','番茄'],qimao:['blue','七猫'],lvpaopao:['green','绿泡泡']};
const platformChip=platform=>platform?chip(...(PLATFORMS[platform]??['gray',platform])):'';
const officialChip=kind=>kind==='official'?chip('green','正版'):'';
const yuanText=value=>'¥'+Number(value).toLocaleString('zh-CN',{maximumFractionDigits:0});
const WARN='<path d="M8 2.2 14.3 13H1.7zM8 6.5v3.2M8 11.4h.01"></path>';
// How a version came in; the cloud library copy is the usual way and gets no word.
const SOURCES={workshop:'剧本工坊',web:'网页',muse:'Muse'};
const FILTERS=[['','全部'],['final','定稿'],['transcribing','转写中'],['review','待查']];
const SORTS=[['heat','按热度'],['finished','按完成时间'],['chars','按字数']];
const query=params=>{const search=new URLSearchParams();for(const [key,value] of Object.entries(params))if(value)search.set(key,value);const text=search.toString();return text?'?'+text:'';};

// Where an official script came from: 剧目 and 上线剧名 when they differ from the title, accumulated spend, unsplit text.
function originFacts(origin,title){
 if(!origin)return '';
 const names=[['剧目',origin.originalTitle],['上线剧名',origin.onlineTitle]].filter(([,value])=>value&&value!==title).map(([label,value])=>`<span>${label} <b>${escape(value)}</b></span>`).join('');
 const spend=typeof origin.spendYuan==='number'?`<span>累计消耗 <b>${escape(yuanText(origin.spendYuan))}</b>${origin.spendThrough?' · 截至 '+escape(origin.spendThrough):''}</span>`:'';
 return names+spend+(origin.episodesSplit===false?'<span>'+chip('gray','未分集')+'</span>':'')+'<span>剧壳导入</span>';
}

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
  return `<div class="row scr hov"><span class="two"><b><a href="${escape(base+'/scripts/'+row.id)}">${escape(row.title)}</a></b><span class="l1">${officialChip(row.kind)}${platformChip(row.platform)}${escape([row.submitted_by,day(row.updated_at)].filter(Boolean).join(' · '))}</span></span>
<span class="rbody"><span class="track"><i style="width:${share.toFixed(1)}%"></i></span><span class="note">${number(row.episodes)}/${total?number(total):'—'}</span></span>
<span class="num">${number(row.chars)}</span>
<span class="num${low?' warn':row.cpm===null?' off':''}">${low?`<span class="warnline">${icon(WARN)}偏薄</span> `:''}${row.cpm===null?'—':number(Math.round(row.cpm))}</span>
${pill(state,label)}
<span class="note">${rank?'#'+number(rank):'—'}</span>
<a href="${escape(base+'/scripts/'+row.id+'/download')}" aria-label="下载">${icon(ICONS.download)}</a></div>`;
 });
 const stat=(label,value,cls='')=>`<div class="stat"><span class="sl">${label}</span><span class="sv${cls}">${value}</span></div>`;
 return `<style>${SCRIPTS_CSS}</style><div class="head"><h1>剧本库</h1><span class="sp"></span>${seg(SORTS.map(([id,text])=>({label:text,on:sort===id,href:link({sort:id})})),'排序')}</div>
<div class="stats">${stat('定稿',number(stats.final),' big')}${stat('集数',number(stats.episodes))}${stat('字数',number(stats.chars))}${stat('字/分钟 中位数 · '+number(stats.lowDensity)+' 部偏薄',stats.medianCpm===null?'—':number(Math.round(stats.medianCpm)))}</div>
<div class="bar">${seg(FILTERS.map(([id,text])=>({label:text,on:status===id,href:link({status:id})})),'状态')}
<form class="sf" method="get" action="${escape(base+'/scripts')}"><input type="hidden" name="status" value="${escape(status)}"><input type="hidden" name="sort" value="${escape(sort)}"><input type="search" name="q" value="${escape(q)}" aria-label="搜索" placeholder="搜索"></form></div>
<div class="card"><div class="tw"><div class="row scr th"><span>剧名</span><span>集数</span><span style="text-align:right">字数</span><span style="text-align:right">字/分钟</span><span>状态</span><span>热度</span><span></span></div>
${lines.length?lines.join(''):'<div class="row" style="grid-template-columns:1fr"><span class="note">没有剧本</span></div>'}</div>
${next?`<div class="more"><a class="btn" href="${escape(link({cursor:next}))}">更多</a></div>`:''}</div>`;
}

/**
 * One drama: figures, version list and the episodes of the shown version.
 * @param {{base:string,script:object,versions:{number:number,chars:number,submitted_by:string|null,submitted_at:number,source:string|null,episodes:number}[],version:number,episodes:{order:number,title:string,content:string}[],next?:number|null}} data `script` and `versions` from `getScript`, the shown version's page from `getEpisodes`, and the `order` to continue from (or null). Each episode carries its full text and opens in place.
 * @returns {string} Page body.
 */
export function scriptBody({base,script,versions,version,episodes,next=null,related=[]}){
 const [state,label]=STATUS[script.status]??['off',script.status];
 const here=`${base}/scripts/${script.id}`;
 const low=script.cpm!==null&&script.cpm!==undefined&&script.cpm<LOW_DENSITY;
 const versionRows=versions.map(item=>`<div class="row ver"><span class="num"><a href="${escape(here+'?version='+item.number)}"${item.number===version?' aria-current="page"':''}>v${number(item.number)}</a></span><span class="num">${number(item.chars)}</span><span class="note">${escape(item.submitted_by??'—')}${SOURCES[item.source]?' · '+SOURCES[item.source]:''}</span><span class="tm">${escape(time(item.submitted_at))}</span></div>`);
 // Each episode opens in place; the full text is in the page, so reading needs no script.
 const lines=episodes.map(episode=>`<details class="ep" id="e${episode.order}"><summary class="row eps hov"><span class="num">${number(episode.order)}</span><span class="two"><b>${escape(episode.title)}</b><span class="pv">${escape([...episode.content].slice(0,80).join('').replace(/\s+/g,' '))}</span></span><span class="num off">${number([...episode.content].length)}</span></summary><div class="text">${escape(episode.content)}</div></details>`);
 const all=script.episodes_total||script.episodes;
 const facts=`<div class="facts"><span><b>${number(script.episodes)}/${all?number(all):'—'}</b> 集</span><span><b>${number(script.chars)}</b> 字</span><span><b>${script.cpm===null||script.cpm===undefined?'—':number(Math.round(script.cpm))}</b> 字/分钟</span>${originFacts(script.origin,script.title)}${script.kind!=='official'?related.map(item=>`<span>正版 <a class="t" href="${escape(base+'/scripts/'+item.id)}"><b>${escape(item.title)}</b></a></span>`).join(''):''}</div>`;
 const transcriptions=script.kind==='official'&&related.length?`<div class="card"><div class="tw"><div class="row rel th"><span>转写版</span><span class="r">集数</span><span>状态</span></div>${related.map(item=>{const [s2,l2]=STATUS[item.status]??['off',item.status];return `<div class="row rel hov"><span class="two"><b><a href="${escape(base+'/scripts/'+item.id)}">${escape(item.title)}</a></b></span><span class="num">${number(item.episodes)}</span>${pill(s2,l2)}</div>`;}).join('')}</div></div>`:'';
 return `<style>${SCRIPTS_CSS}</style><div class="head"><h1>${escape(script.title)}</h1>${officialChip(script.kind)}${platformChip(script.platform)}${pill(state,label)}${low?`<span class="warnline">${icon(WARN)}偏薄 ${number(Math.round(script.cpm))} 字/分钟</span>`:''}<span class="sp"></span>
<a class="btn" href="${escape(here+'/download?version='+version)}">${icon(ICONS.download)}下载</a></div>
${facts}
${transcriptions}
<div class="card"><div class="tw"><div class="row ver th"><span>版本</span><span style="text-align:right">字数</span><span>提交</span><span>时间</span></div>${versionRows.join('')||'<div class="row" style="grid-template-columns:1fr"><span class="note">没有版本</span></div>'}</div></div>
<div class="card"><div class="tw"><div class="row eps th"><span style="text-align:right">集</span><span>内容</span><span style="text-align:right">字数</span></div>
${lines.length?lines.join(''):'<div class="row" style="grid-template-columns:1fr"><span class="note">没有分集</span></div>'}</div>
${next?`<div class="more"><a class="btn" href="${escape(here+'?version='+version+'&from='+next)}">更多</a></div>`:''}</div>`;
}
