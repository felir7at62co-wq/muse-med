/**
 * Project pages (mockup projects.html, project.html, assets.html): the project list, one project (总览), the asset
 * library's 各剧 and one project's assets (资产). Pictures are signed links the gateway gave for this viewer; an output
 * the viewer may not open shows as an empty frame. No script: tabs are links and details open in place.
 */
import {escape,number,time,day,tint,initial,seg,icon,pager} from '../html.mjs';
import {PROJECT_STAGES} from '../projects.mjs';
import {characterImageUrl,CHARACTER_LABELS} from '../characters.mjs';
import {PROJECT_GALLERY_PREVIEW} from './project-gallery.mjs';
import {assetCardHref} from './asset-cards.mjs';

/** Extra classes for these pages. */
export const PROJECTS_CSS=`.pj{grid-template-columns:minmax(164px,1.6fr) 124px 106px minmax(96px,.65fr) 72px minmax(84px,.4fr) 16px;min-width:790px}
.project-row{color:var(--ink);text-decoration:none}
.project-row:hover,.project-row:focus-visible{background:var(--hover)}
.project-row .two b{font-weight:600}
.project-row-arrow{display:flex;justify-content:center;align-items:center;color:var(--ink2)}
.project-row-arrow::before{content:'';width:6px;height:6px;border:solid currentColor;border-width:1.5px 1.5px 0 0;transform:rotate(45deg)}
.project-row:hover .project-row-arrow,.project-row:focus-visible .project-row-arrow{color:var(--ink)}
.project-filters{justify-content:space-between;gap:10px 16px}
.project-filters form{flex:0 1 340px;max-width:100%}
.project-filters input[type=search]{flex:1;min-width:120px;height:34px;padding:0 12px;border:.5px solid var(--line2);border-radius:10px;background:var(--card);color:var(--ink);font:inherit}
.project-filters .clear{white-space:nowrap}
.project-crumb{display:flex;align-items:center;gap:6px;color:var(--ink2)}
.project-back{display:inline-flex;align-items:center;gap:4px;padding:4px 6px 4px 2px;border-radius:6px;color:inherit;text-decoration:none;white-space:nowrap}
.project-back:hover{background:var(--hover);color:var(--ink)}
.project-back svg{transform:rotate(180deg)}
.project-meta{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:28px}
.project-script-action{height:28px;padding:0 10px;font-size:12px}
.project-attention{display:flex;align-items:center;justify-content:space-between;gap:8px 16px;flex-wrap:wrap;padding:10px 14px;border-color:color-mix(in srgb,var(--danger) 26%,var(--rim))}
.project-attention strong{font-weight:600;margin-inline-end:8px}
.project-pictures .card:has(.thumbs>:only-child){width:fit-content;max-width:100%}
.project-pictures .thumbs{grid-template-columns:repeat(auto-fill,minmax(140px,174px))}
.project-pictures .thumbs.tall{grid-template-columns:repeat(auto-fill,minmax(96px,112px))}
.project-empty{margin:0;padding:16px}
.stack{display:flex}.stack .av{width:24px;height:24px;font-size:11px;box-shadow:0 0 0 2px var(--card)}.stack .av+.av{margin-left:-6px}
.av.mini{width:18px;height:18px;font-size:10px}.mask{color:var(--line2)}
.stage{display:inline-flex;align-items:center;gap:3px}.stage i{display:block;width:16px;height:4px;border-radius:999px;background:var(--hover)}.stage i.on{background:var(--accent)}.stage i.done{background:color-mix(in srgb,var(--accent) 45%,transparent)}.stage b{font-weight:500;font-size:12px;margin-left:6px;white-space:nowrap}
.steps{display:inline-flex;align-items:center;font-size:12px;color:var(--ink2);flex-wrap:wrap}.steps span{display:inline-flex;align-items:center;height:26px;padding:0 10px;border-radius:999px;white-space:nowrap}.steps span.done{color:var(--ink)}.steps span.on{background:var(--soft);color:var(--accent);font-weight:600}.steps em{font-style:normal;color:var(--line2)}
.top{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr);gap:1px;background:var(--line);border:.5px solid var(--rim);border-radius:12px;overflow:hidden}.top>div{background:var(--card);padding:14px 16px;display:flex;flex-direction:column;gap:10px;min-width:0}
.ppl{display:flex;flex-wrap:wrap;gap:8px 14px}.ppl span{display:inline-flex;align-items:center;gap:6px;font-weight:450;white-space:nowrap}
.facts{display:flex;flex-wrap:wrap;gap:6px 16px;font-size:12px;color:var(--ink2)}.facts b{color:var(--ink);font-weight:500;font-variant-numeric:tabular-nums}.facts a.t b{color:inherit}
.thumbs{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));grid-auto-flow:row dense;gap:12px;padding:12px 16px 16px}.thumbs.tall{grid-template-columns:repeat(auto-fill,minmax(104px,1fr))}
.history-tile{display:flex;flex-direction:column;gap:6px;min-width:0}.history-tile .adet{display:block;margin-top:6px}
.history-tile:has(.ad[open]){grid-column:1/-1;display:grid;grid-template-columns:minmax(0,174px) minmax(0,1fr);gap:12px}.history-tile .ad[open]{grid-column:auto}
.tile{display:flex;flex-direction:column;gap:6px;min-width:0;text-decoration:none;color:inherit}
.pic{display:block;width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:8px;border:.5px solid var(--rim);background:var(--hover)}.thumbs.tall .pic{aspect-ratio:9/16}
span.pic{display:flex;align-items:center;justify-content:center;color:var(--line2)}
a.tile:hover .pic{border-color:var(--line2)}
.tile b{font-weight:500;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.tile span.by{display:flex;align-items:center;gap:5px;font-size:11px;color:var(--ink2);white-space:nowrap;overflow:hidden}
.ep2{grid-template-columns:64px minmax(150px,1.3fr) 76px minmax(110px,1fr) 84px 60px 16px;min-width:700px;min-height:46px}.ep2 .go{font-size:12px;white-space:nowrap}
.gr{grid-template-columns:76px minmax(120px,.9fr) minmax(220px,1.6fr) 75px 90px 76px;min-width:760px}.gr .act{display:flex;justify-content:flex-end}.gr .btn{height:26px;padding:0 10px;font-size:12px}
.grstate{display:flex;align-items:center;gap:6px;color:var(--ink2);font-size:12px;white-space:nowrap}.grstate .dot{flex:none}
.strip{display:flex;gap:6px;padding:10px 16px 14px 80px;overflow-x:auto;border-top:.5px solid var(--line)}.strip .pic{flex:none;width:54px;height:96px;aspect-ratio:auto}
.strip a.film{position:relative;display:block;flex:none;border-radius:8px}
.strip a.film:hover .pic,.strip a.film:focus-visible .pic{border-color:var(--accent)}
.strip a.film:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.strip a.film i{position:absolute;left:4px;bottom:4px;width:18px;height:18px;border-radius:50%;background:rgba(0,0,0,.62);display:flex;align-items:center;justify-content:center;pointer-events:none}
.strip a.film i::after{content:"";border-left:6px solid #fff;border-top:4px solid transparent;border-bottom:4px solid transparent;margin-left:2px}
details.epd>summary{list-style:none;cursor:pointer}details.epd>summary::-webkit-details-marker{display:none}
.lp{grid-template-columns:minmax(180px,1fr) minmax(220px,1.4fr) 64px 64px 64px;min-width:700px;min-height:72px}.lp .mini4{display:flex;gap:6px}.lp .mini4 .pic{width:64px;height:36px;aspect-ratio:auto;border-radius:5px}
details.ad{min-width:0}details.ad>summary{list-style:none;cursor:pointer;display:flex;flex-direction:column;gap:6px;min-width:0}details.ad>summary::-webkit-details-marker{display:none}
details.ad[open]{grid-column:1 / -1;display:flex;flex-direction:column;gap:10px}details.ad[open]>summary .pic{display:none}details.ad[open]>summary b{font-size:14px}
.adet{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);gap:20px;padding:14px;border-radius:12px;background:color-mix(in srgb,var(--card) 96%,var(--ink))}.adet .pic{aspect-ratio:auto;max-height:520px;object-fit:contain}
.kv3{display:grid;grid-template-columns:auto 1fr;gap:7px 16px;align-items:center;align-content:start}.kv3>span:nth-child(odd){font-size:12px;color:var(--ink2)}.kv3>span:nth-child(even){font-variant-numeric:tabular-nums;min-width:0;overflow-wrap:anywhere}
.pr2{font-size:12px;line-height:18px;color:var(--ink2);overflow-wrap:anywhere}
@media (max-width:600px){.history-tile:has(.ad[open]){grid-template-columns:1fr}}
.refs{grid-template-columns:repeat(auto-fill,minmax(160px,1fr))}.refs .pic{aspect-ratio:3/4;object-fit:contain}.refs .sub{font-size:11px;color:var(--ink2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
@media (max-width:900px){.top{grid-template-columns:1fr}}
@media (max-width:760px){.thumbs{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;padding:10px 12px 14px}.thumbs.tall{grid-template-columns:repeat(3,minmax(0,1fr))}.strip{padding-left:16px}.adet{grid-template-columns:1fr;padding:12px}}`;

const FRAME='<rect x="2.5" y="3" width="11" height="10" rx="1.5"></rect><circle cx="6" cy="6.6" r="1.3"></circle><path d="M3 12l3.4-3.2 2.4 2 2-1.6 2.7 2.3"></path>';
const CHEVRON='<path d="m6.5 4.5 3.5 3.5-3.5 3.5"></path>';
// Generation money is kept in fen: always two decimals, ¥0.40 rather than ¥0.4000.
const fen=value=>value===null||value===undefined?'—':'¥'+(value/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const av=(id,nameOf,cls='')=>`<span class="av${cls?' '+cls:''}" style="background:${tint(id)}" aria-hidden="true">${escape(initial(nameOf(id)))}</span>`;
const stageBar=stage=>{const steps=PROJECT_STAGES.slice(1);const at=Math.max(stage-1,0);return `<span class="stage" role="img" aria-label="${escape(PROJECT_STAGES[stage])}">${steps.map((_,index)=>`<i class="${stage===0?'':index<at?'done':index===at?'on':''}"></i>`).join('')}<b>${escape(PROJECT_STAGES[stage])}</b></span>`;};
/** The link to one project's page; `view` `assets` opens its assets and `workbench` its 工作台. */
export const projectHref=(base,name,view='')=>base+(view==='assets'?'/assets':view==='workbench'?'/workbench':'/project')+'?p='+encodeURIComponent(name);
// One picture: the signed preview when the viewer may open it, otherwise an empty frame.
const picture=(thumbs,ref,label)=>{const link=thumbs.get(ref);return link?`<img class="pic" src="${escape(link.url)}" alt="${escape(label)}" loading="lazy" referrerpolicy="no-referrer">`:`<span class="pic" role="img" aria-label="${escape(label)}">${icon(FRAME)}</span>`;};

/**
 * The project list.
 * @param {{base:string,projects:object[],unassigned:object|null,stage:string,q?:string,costWord:string,nameOf:(id:string)=>string,connected:boolean,tabs?:string}} data Visible projects, the stage index, the title query, money label, display names, connection state, and optional source tabs.
 * @returns {string} Page body.
 */
export function projectsBody({base,projects,unassigned,stage,q='',costWord,nameOf,connected,tabs=''}){
 const titleQuery=q.normalize('NFKC').toLowerCase(),filtered=stage!==''||q!=='';
 const shown=projects.filter(project=>(stage===''||project.stage===Number(stage))&&project.name.normalize('NFKC').toLowerCase().includes(titleQuery));
 const lines=shown.map(project=>{
  const script=project.script,total=script?.episodes_total||script?.episodes||0,done=project.episodes.length;
  const name=escape(project.name);
  return `<a class="row pj project-row" href="${escape(projectHref(base,project.name))}" aria-label="${name}"><span class="two"><b>${name}</b><span>${script?escape(`剧本 v${script.current_version} · ${number(script.episodes)}/${number(total||script.episodes)} 集`):escape(number(project.jobs)+' 次生成')}</span></span>
${stageBar(project.stage)}
<span class="stack">${project.members.slice(0,6).map(id=>av(id,nameOf)).join('')}</span>
<span class="rbody"><span class="track"><i style="width:${total?Math.min(100,100*done/total).toFixed(1):done?100:0}%"></i></span><span class="note">${number(done)}${total?'/'+number(total):''} 集</span></span>
<span class="tm">${escape(day(project.lastAt))}</span>
<span class="num${project.fen||project.unpriced?'':' off'}">${project.fen||project.unpriced?(project.unpriced?'至少 ':'')+fen(project.fen):'—'}</span><span class="project-row-arrow" aria-hidden="true"></span></a>`;
 });
 const other=filtered?null:unassigned;
 if(other)lines.push(`<div class="row pj"><span class="two"><b class="note" style="font-weight:500">未归项目</b><span>${number(other.members.length)} 人</span></span><span class="note">—</span><span class="stack">${other.members.slice(0,6).map(id=>av(id,nameOf)).join('')}</span><span class="note">—</span><span class="tm">${escape(other.lastAt?day(other.lastAt):'—')}</span><span class="num off">${fen(other.fen)}</span></div>`);
 const videos=shown.reduce((sum,project)=>sum+project.episodes.length,0),images=shown.reduce((sum,project)=>sum+project.counts.images,0);
 const money=shown.reduce((sum,project)=>sum+project.fen,0)+(other?.fen??0);
 const link=(value,query=q)=>{
  const search=new URLSearchParams();
  if(value)search.set('stage',value);
  if(query)search.set('q',query);
  return base+'/projects'+(search.size?'?'+search:'');
 };
 const stages=seg([{label:'全部',on:stage==='',href:link('')},...PROJECT_STAGES.map((label,index)=>({label,on:stage===String(index),href:link(String(index))}))],'阶段');
 const filters=`<div class="bar project-filters"><form method="get" action="${escape(base+'/projects')}" role="search">${stage?`<input type="hidden" name="stage" value="${escape(stage)}">`:''}<input type="search" name="q" value="${escape(q)}" placeholder="搜索剧名" aria-label="搜索剧名"><button class="btn" type="submit">搜索</button>${q?`<a class="t clear" href="${escape(link(stage,''))}">清除搜索</a>`:''}</form>${stages}</div>`;
 const results=lines.length?`<div class="tw"><div class="row pj th"><span>剧名</span><span>阶段</span><span>成员</span><span>出片</span><span>最近</span><span style="text-align:right">${escape(costWord)}</span><span></span></div>${lines.join('')}</div>`:`<p class="note project-empty">${connected?(filtered?'没有符合条件的项目':'没有项目'):'生成记录还没接上'}</p>`;
 return `<style>${PROJECTS_CSS}</style><div class="head"><h1>项目</h1>${tabs}</div>
<div class="stats"><div class="stat"><span class="sl">${filtered?'匹配项目':'项目'}</span><span class="sv big">${number(shown.length)}</span></div><div class="stat"><span class="sl">已出片</span><span class="sv">${number(videos)} 集</span></div><div class="stat"><span class="sl">出图</span><span class="sv">${number(images)} 张</span></div><div class="stat"><span class="sl">${escape(costWord)}</span><span class="sv">${fen(money)}</span></div></div>
${filters}<div class="card" data-project-list>${results}</div>`;
}

const projectHeading=(base,name,view,extra='')=>`<div class="head"><span class="project-crumb" data-project-return><a class="project-back" href="${escape(base+'/projects')}" aria-label="返回项目列表">${icon(CHEVRON)}项目</a><span aria-hidden="true">/</span></span><h1>${escape(name)}</h1>${seg([{label:'总览',on:view==='overview',href:projectHref(base,name)},{label:'工作台',on:false,href:projectHref(base,name,'workbench')},{label:'历史出图',on:view==='assets',href:projectHref(base,name,'assets')},{label:'资产版本',on:false,href:assetCardHref(base,name)}],'项目视图')}${extra}</div>`;

const KIND_WORD={image:'图',video:'视频',upscale:'超分',erase:'擦字幕'};
const RESULT={done:['ok','已生成'],failed:['bad','失败'],canceled:['off','已取消'],uncertain:['warn','待确认'],queued:['run','排队中'],running:['run','生成中']};
const GROUPS=[['asset','资产'],['shot','镜头'],['poster','海报']];

/**
 * One project's 总览: the script and people, pictures by purpose, episodes with videos, the latest records and money.
 * @param {{base:string,project:object,kind:string,thumbs:Map<string,{url:string}>,fulls:Map<string,{url:string}>,costWord:string,nameOf:(id:string)=>string,departmentOf:(id:string)=>string,showAll:boolean,attention?:{shots:number,episodes:number}|null}} data Visible project details, media links, names, episode display and unresolved video failures.
 * @returns {string} Page body.
 */
export function projectBody({base,project,kind,thumbs,fulls,costWord,nameOf,departmentOf,showAll,attention}){
 const here=projectHref(base,project.name),script=project.script;
 const attentionCard=attention?.shots>0?`<section class="card project-attention" aria-label="待处理镜头"><span><strong>失败待处理</strong><span class="note">${number(attention.shots)} 镜 · ${number(attention.episodes)} 集</span></span><a class="btn" href="${escape(projectHref(base,project.name,'workbench')+'&w=attention')}">查看待处理镜头${icon(CHEVRON)}</a></section>`:'';
 const steps=PROJECT_STAGES.map((label,index)=>`<span class="${index<project.stage?'done':index===project.stage?'on':''}">${escape(label)}</span>`).join('<em>›</em>');
 const members=project.members.map(id=>`<span>${av(id,nameOf,'mini')}${escape(nameOf(id))}</span>`).join('');
 const scriptAction=script?`<a class="btn project-script-action" href="${escape(base+'/scripts/'+script.id)}">查看剧本${icon(CHEVRON)}</a>`:'';
 const head=`<div class="top"><div><div class="project-meta"><span class="sl">剧本</span>${scriptAction}</div>${script?`<span class="l1"><b style="font-weight:500">${escape(script.title)}</b><span class="tag">v${number(script.current_version)}</span></span>
<span class="facts"><span><b>${number(script.episodes)}/${number(script.episodes_total||script.episodes)}</b> 集</span><span><b>${number(script.chars)}</b> 字</span><span><b>${script.cpm===null?'—':number(Math.round(script.cpm))}</b> 字/分钟</span>${script.parent?`<span>原剧本 <a class="t" href="${escape(base+'/scripts/'+script.parent.id)}"><b>${escape(script.parent.title)}</b></a></span>`:''}</span>`:'<span class="note">暂无关联剧本</span>'}</div>
<div><span class="sl">项目成员</span>${members?`<span class="ppl">${members}</span>`:'<span class="note">暂无项目成员</span>'}</div></div>`;
 const groups=GROUPS.filter(([key])=>project.images[key].length),current=groups.some(([key])=>key===kind)?kind:groups[0]?.[0];
 const tiles=current?project.images[current].map(item=>{const full=fulls.get(item.ref);const inner=`${picture(thumbs,item.ref,item.prompt||nameOf(item.account))}<b>${escape(item.prompt||'—')}</b><span class="by">${av(item.account,nameOf,'mini')}${escape(nameOf(item.account))} · ${escape(day(item.at))}</span>`;
  return full?`<a class="tile" href="${escape(full.url)}" target="_blank" rel="noopener noreferrer" data-gallery-image="${escape(item.prompt||project.name)}">${inner}</a>`:`<div class="tile">${inner}</div>`;}).join(''):'';
 const pictures=groups.length?`<section class="project-pictures" id="pictures"><h2 class="st">项目图片</h2><div class="card"><div class="bh">${seg(groups.map(([key,label])=>({label:`${label} ${number(project.images[key].length)}`,on:key===current,href:here+'&kind='+key+'#pictures'})),'图片类型')}</div><div class="thumbs${current==='asset'?'':' tall'}" data-gallery>${tiles}</div></div></section>${PROJECT_GALLERY_PREVIEW}`:'';
 const total=script?(script.episodes_total||script.episodes):0;
 const listed=showAll?project.episodes:project.episodes.slice(0,12);
 const episodeRows=listed.map(entry=>{const [state,label]=entry.running?['run','出片中']:entry.done?['ok','有成片']:['bad','失败'];
  const workbench=projectHref(base,project.name,'workbench')+'&ep='+entry.episode;
  return `<details class="epd"><summary class="row ep2 hov"><span class="num">第${number(entry.episode)}集</span><span class="note">${number(entry.done)} 条成片${entry.running?' · '+number(entry.running)+' 条在出':''}${entry.failed?' · '+number(entry.failed)+' 条失败':''}</span><span class="num off">${entry.seconds?number(Math.round(entry.seconds))+' 秒':'—'}</span>
<span class="who">${entry.by?`${av(entry.by,nameOf,'mini')}<span class="note">${escape(nameOf(entry.by))}</span>`:''}</span>${entry.priceVisible?`<span class="num">${(entry.unpriced?'至少 ':'')+fen(entry.fen)}</span>`:'<span class="num mask">—</span>'}<span class="go"><a class="t" href="${escape(workbench)}" aria-label="第${number(entry.episode)}集的工作台">工作台</a></span><span class="dot ${state}" role="img" aria-label="${label}"></span></summary>
${entry.refs.length?`<div class="strip">${entry.refs.map(ref=>{const full=fulls.get(ref),text='第'+number(entry.episode)+'集成片',pic=picture(thumbs,ref,text);
   return full?`<a class="film" href="${escape(full.url)}" target="_blank" rel="noopener noreferrer" aria-label="播放${text}" title="播放${text}">${pic}<i aria-hidden="true"></i></a>`:pic;}).join('')}</div>`:''}</details>`;}).join('');
 const episodes=project.episodes.length?`<div><p class="st">每集 · ${number(project.episodes.length)}${total?'/'+number(total):''}</p><div class="card"><div class="tw"><div class="row ep2 th"><span>集</span><span>成片</span><span style="text-align:right">时长</span><span>出片</span><span style="text-align:right">花费</span><span>工作台</span><span></span></div>${episodeRows}</div>${!showAll&&project.episodes.length>12?`<div class="more"><a class="btn" href="${escape(here+'&all=1#episodes')}">全部 ${number(project.episodes.length)} 集</a></div>`:''}</div></div>`:'';
 const records=project.records.map(row=>{const [state,label]=RESULT[row.status]??['off',row.status];
  const film=row.status==='done'?(row.refs??[]).map(ref=>fulls.get(ref)).find(Boolean):null;
  const episode=Number.isInteger(row.episode)?row.episode:null;
  const workbench=episode?projectHref(base,project.name,'workbench')+'&ep='+episode:null;
  const action=film?`<a class="btn" href="${escape(film.url)}" target="_blank" rel="noopener noreferrer">${row.kind==='image'?'打开':'播放'}</a>`:workbench?`<a class="btn" href="${escape(workbench)}" aria-label="${episode?'第'+number(episode)+'集的工作台':'工作台'}">工作台</a>`:'';
  return `<div class="row gr"><span class="tm">${escape(time(row.at).slice(0,11))}</span><span class="who">${av(row.account,nameOf,'mini')}<span class="two"><b>${escape(nameOf(row.account))}</b></span></span>
<span class="two"><span class="l1"><span class="tag">${escape(KIND_WORD[row.kind]??row.kind)}</span><b>${escape(row.prompt||'—')}</b></span><span${row.status==='failed'?' class="err"':''}>${escape(row.model)}${row.episode?' · 第'+number(row.episode)+'集':''}</span></span>
<span class="grstate"><i class="dot ${state}" aria-hidden="true"></i>${escape(label)}</span>${row.priceVisible?`<span class="num${row.fen?'':' off'}">${row.fen===null?'—':fen(row.fen)}</span>`:'<span class="num mask">—</span>'}<span class="act">${action}</span></div>`;}).join('');
 const visible=project.spend,lead=visible[0]?.total||0,sum=visible.reduce((acc,row)=>({total:acc.total+row.total,image:acc.image+row.image,video:acc.video+row.video,unpriced:acc.unpriced+row.unpriced}),{total:0,image:0,video:0,unpriced:0});
 const spend=visible.length?`<div><p class="st">${escape(costWord)}</p><div class="stats"><div class="stat"><span class="sl">合计</span><span class="sv big">${(sum.unpriced?'至少 ':'')+fen(sum.total)}</span></div><div class="stat"><span class="sl">视频</span><span class="sv">${fen(sum.video)}</span></div><div class="stat"><span class="sl">图片</span><span class="sv">${fen(sum.image)}</span></div><div class="stat"><span class="sl">人</span><span class="sv">${number(visible.length)}</span></div></div>
${visible.length>1?`<div class="card" style="margin-top:12px"><div class="rows" style="padding:8px">${visible.map(row=>`<div class="line">${av(row.account,nameOf)}<span class="rbody">${`<span class="two"><b>${escape(nameOf(row.account))}</b><span>${escape(departmentOf(row.account))}</span></span>`}<span class="track"><i style="width:${lead?(100*row.total/lead).toFixed(1):0}%"></i></span></span><span class="rnum"><b>${fen(row.total)}</b><span>${[row.video?'视频 '+fen(row.video):'',row.image?'图 '+fen(row.image):''].filter(Boolean).join(' · ')}</span></span></div>`).join('')}</div></div>`:''}</div>`:'';
 return `<style>${PROJECTS_CSS}</style>${projectHeading(base,project.name,'overview',`<span class="steps" role="img" aria-label="做到 ${escape(PROJECT_STAGES[project.stage])}">${steps}</span>`)}
${attentionCard}${head}${pictures}${episodes?`<div id="episodes">${episodes}</div>`:''}<div><p class="st">生成记录</p><div class="card"><div class="tw"><div class="row gr th"><span>时间</span><span>人</span><span>内容</span><span>状态</span><span style="text-align:right">花费</span></div>${records||'<div class="row" style="grid-template-columns:1fr"><span class="note">没有记录</span></div>'}</div></div></div>${spend}`;
}

/**
 * The asset library's 各剧: one project per row with its asset pictures and counts.
 * @param {{base:string,projects:object[],thumbs:Map<string,{url:string}>,firsts:Map<string,string[]>,connected:boolean}} data Projects from `listProjects`, signed previews, and the first asset refs of each project.
 * @returns {string} Page body.
 */
export function assetsBody({base,projects,thumbs,firsts,connected,withCharacters=false}){
 const rows=projects.filter(project=>project.counts.assets>0).sort((a,b)=>b.lastAt-a.lastAt).map(project=>`<div class="row lp hov"><span class="two"><b><a class="t" href="${escape(projectHref(base,project.name,'assets'))}">${escape(project.name)}</a></b><span>${number(project.counts.assets)} 张 · ${escape(day(project.lastAt))}</span></span>
<span class="mini4">${(firsts.get(project.name)??[]).map(ref=>picture(thumbs,ref,project.name)).join('')}</span><span class="num">${number(project.counts.assets)}</span><span class="num off">${number(project.counts.shots)}</span><span class="num off">${number(project.counts.posters)}</span></div>`).join('');
 return `<style>${PROJECTS_CSS}</style><div class="head"><h1>资产库</h1>${assetTabs(base,'projects',withCharacters)}</div>
<div class="card"><div class="tw"><div class="row lp th"><span>剧名</span><span>资产</span><span style="text-align:right">资产</span><span style="text-align:right">镜头</span><span style="text-align:right">海报</span></div>${rows||`<div class="row" style="grid-template-columns:1fr"><span class="note">${connected?'还没有资产图':'生成记录还没接上'}</span></div>`}</div></div>`;
}

const assetTabs=(base,on,show)=>show?seg([{label:'各剧',on:on==='projects',href:base+'/assets'},{label:'人物参考',on:on==='refs',href:base+'/assets?tab=refs'}],'资产库'):'';
const refLine=item=>[item.style,...item.appearance,...item.tags].filter(Boolean).join(' · ');

/**
 * The asset library's 人物参考 (read-only, as on the desktop): one collection at a time, each character opening in place
 * with its fields. Pictures are linked from the public store, which the page's image policy allows. A store that cannot
 * be read is one short line.
 * @param {{base:string,collection:'ancient'|'urban',page:{items:object[],total:number,from:number,next:number|null,truncated:boolean}|null,size:number}} data Collection, its page (null when the store could not be read) and the page size.
 * @returns {string} Page body.
 */
export function charactersBody({base,collection,page,size}){
 const link=(c,from=0)=>base+'/assets?'+new URLSearchParams({tab:'refs',c,...from?{from:String(from)}:{}});
 const cards=(page?.items??[]).map(item=>{const url=characterImageUrl(item.imageKey),line=refLine(item);
  const row=(label,value)=>value?`<span>${label}</span><span>${escape(value)}</span>`:'';
  return `<details class="ad"><summary class="tile"><img class="pic" src="${escape(url)}" alt="${escape(item.id)}" loading="lazy" referrerpolicy="no-referrer"><b>${escape(item.id)}</b><span class="sub">${escape(line)}</span></summary>
<div class="adet"><a href="${escape(url)}" target="_blank" rel="noopener noreferrer"><img class="pic" src="${escape(url)}" alt="${escape(item.id)}" loading="lazy" referrerpolicy="no-referrer"></a>
<div class="kv3"><span>编号</span><span class="mono" style="color:var(--ink)">${escape(item.id)}</span>${row('分类',CHARACTER_LABELS[item.collection])}${row('类别',item.category)}${row('画风',item.style)}${row('年代',item.era.join('、'))}${row('性别',item.gender)}${row('外貌',item.appearance.join('、'))}${row('标签',item.tags.join('、'))}</div></div></details>`;}).join('');
 // 上一页 · 第 n / N 页 · 下一页, the same switcher as every list (html.mjs `pager`); the address keeps `from`.
 const switcher=page?pager({page:Math.floor(page.from/size)+1,pages:page.truncated?null:Math.max(1,Math.ceil(page.total/size)),more:page.next!==null,href:number=>link(collection,(number-1)*size),anchor:''}):'';
 const body=page===null?'<p class="note" style="padding:12px 16px">人物库暂时读不到</p>':cards?`<div class="thumbs refs">${cards}</div>${switcher}`:'<p class="note" style="padding:12px 16px">没有人物参考</p>';
 return `<style>${PROJECTS_CSS}</style><div class="head"><h1>资产库</h1>${assetTabs(base,'refs',true)}</div>
<div class="bar">${seg(Object.entries(CHARACTER_LABELS).map(([id,label])=>({label,on:id===collection,href:link(id)})),'分类')}</div>
<div class="card">${body}</div>`;
}

/**
 * One project's 资产: every asset picture; each opens in place with who made it, when, the model, the money and the prompt.
 * @param {{base:string,project:object,thumbs:Map<string,{url:string}>,fulls:Map<string,{url:string}>,nameOf:(id:string)=>string}} data Project from `projectDetail`, signed previews and files, names.
 * @returns {string} Page body.
 */
export function projectAssetsBody({base,project,thumbs,fulls,nameOf}){
 const items=project.images.asset;
 const cards=items.map(item=>{
  const full=fulls.get(item.ref),label=item.prompt||project.name,thumbnail=picture(thumbs,item.ref,label);
  const preview=full?`<a class="tile" href="${escape(full.url)}" target="_blank" rel="noopener noreferrer" data-gallery-image="${escape(label)}">${thumbnail}</a>`:thumbnail;
  return `<div class="history-tile">${preview}<details class="ad"><summary class="tile"><b>${escape(item.prompt||'—')}</b><span class="by">${av(item.account,nameOf,'mini')}${escape(nameOf(item.account))} · ${escape(day(item.at))} · 出图详情</span></summary>
<div class="adet"><div class="kv3"><span>谁出的</span><span>${escape(nameOf(item.account))}</span><span>时间</span><span>${escape(time(item.at))}</span><span>模型</span><span class="mono" style="color:var(--ink)">${escape(item.model)}</span>${item.fen!==null?`<span>花费</span><span>${fen(item.fen)}</span>`:''}${item.episode?`<span>集</span><span>第${number(item.episode)}集</span>`:''}<span>提示词</span><span class="pr2">${escape(item.prompt||'—')}</span></div></div></details></div>`;
 }).join('');
 return `<style>${PROJECTS_CSS}</style>${projectHeading(base,project.name,'assets')}
<div class="stats"><div class="stat"><span class="sl">资产图</span><span class="sv big">${number(items.length)}</span></div><div class="stat"><span class="sl">镜头</span><span class="sv">${number(project.images.shot.length)}</span></div><div class="stat"><span class="sl">海报</span><span class="sv">${number(project.images.poster.length)}</span></div><div class="stat"><span class="sl">人</span><span class="sv">${number(project.members.length)}</span></div></div>
<div class="card"><div class="thumbs" data-gallery>${cards||'<p class="note" style="padding:4px 0">暂无资产出图记录</p>'}</div></div>${items.length?PROJECT_GALLERY_PREVIEW:''}`;
}
