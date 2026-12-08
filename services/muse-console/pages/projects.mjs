/**
 * Project pages (mockup projects.html, project.html, assets.html): the project list, one project (总览), the asset
 * library's 各剧 and one project's assets (资产). Pictures are signed links the gateway gave for this viewer; an output
 * the viewer may not open shows as an empty frame. No script: tabs are links and details open in place.
 */
import {escape,number,time,day,tint,initial,seg,icon,pager} from '../html.mjs';
import {PROJECT_STAGES} from '../projects.mjs';
import {characterImageUrl,CHARACTER_LABELS} from '../characters.mjs';
import {assetCardHref} from './asset-cards.mjs';

/** Extra classes for these pages. */
export const PROJECTS_CSS=`.pj{grid-template-columns:minmax(200px,1.6fr) 150px 120px minmax(120px,.8fr) 90px 100px;min-width:860px}
.stack{display:flex}.stack .av{width:24px;height:24px;font-size:11px;box-shadow:0 0 0 2px var(--card)}.stack .av+.av{margin-left:-6px}
.av.mini{width:18px;height:18px;font-size:10px}.mask{color:var(--line2)}
.stage{display:inline-flex;align-items:center;gap:3px}.stage i{display:block;width:16px;height:4px;border-radius:999px;background:var(--hover)}.stage i.on{background:var(--accent)}.stage i.done{background:color-mix(in srgb,var(--accent) 45%,transparent)}.stage b{font-weight:500;font-size:12px;margin-left:6px;white-space:nowrap}
.steps{display:inline-flex;align-items:center;font-size:12px;color:var(--ink2);flex-wrap:wrap}.steps span{display:inline-flex;align-items:center;height:26px;padding:0 10px;border-radius:999px;white-space:nowrap}.steps span.done{color:var(--ink)}.steps span.on{background:var(--soft);color:var(--accent);font-weight:600}.steps em{font-style:normal;color:var(--line2)}
.top{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr);gap:1px;background:var(--line);border:.5px solid var(--rim);border-radius:12px;overflow:hidden}.top>div{background:var(--card);padding:14px 16px;display:flex;flex-direction:column;gap:10px;min-width:0}
.ppl{display:flex;flex-wrap:wrap;gap:8px 14px}.ppl span{display:inline-flex;align-items:center;gap:6px;font-weight:450;white-space:nowrap}
.facts{display:flex;flex-wrap:wrap;gap:6px 16px;font-size:12px;color:var(--ink2)}.facts b{color:var(--ink);font-weight:500;font-variant-numeric:tabular-nums}.facts a.t b{color:inherit}
.thumbs{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));grid-auto-flow:row dense;gap:12px;padding:12px 16px 16px}.thumbs.tall{grid-template-columns:repeat(auto-fill,minmax(104px,1fr))}
.tile{display:flex;flex-direction:column;gap:6px;min-width:0;text-decoration:none;color:inherit}
.pic{display:block;width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:8px;border:.5px solid var(--rim);background:var(--hover)}.thumbs.tall .pic{aspect-ratio:9/16}
/* A character sheet shows its close-up, front and back in one picture: the whole picture fits the frame, with room around it, instead of being cut to it (UX-036). */
.thumbs:not(.tall) .pic{object-fit:contain}
span.pic{display:flex;align-items:center;justify-content:center;color:var(--line2)}
a.tile:hover .pic{border-color:var(--line2)}
.tile b{font-weight:500;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.tile span.by{display:flex;align-items:center;gap:5px;font-size:11px;color:var(--ink2);white-space:nowrap;overflow:hidden}
.ep2{grid-template-columns:64px minmax(150px,1.3fr) 76px minmax(110px,1fr) 84px 60px 16px;min-width:700px;min-height:46px}.ep2 .go{font-size:12px;white-space:nowrap}
.gr{grid-template-columns:76px minmax(120px,.9fr) minmax(220px,1.6fr) 16px 90px 76px;min-width:760px}.gr .act{display:flex;justify-content:flex-end}.gr .btn{height:26px;padding:0 10px;font-size:12px}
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
.refs{grid-template-columns:repeat(auto-fill,minmax(160px,1fr))}.refs .pic{aspect-ratio:3/4;object-fit:contain}.refs .sub{font-size:11px;color:var(--ink2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
@media (max-width:900px){.top{grid-template-columns:1fr}}
@media (max-width:760px){.thumbs{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;padding:10px 12px 14px}.thumbs.tall{grid-template-columns:repeat(3,minmax(0,1fr))}.strip{padding-left:16px}.adet{grid-template-columns:1fr;padding:12px}}`;

const FRAME='<rect x="2.5" y="3" width="11" height="10" rx="1.5"></rect><circle cx="6" cy="6.6" r="1.3"></circle><path d="M3 12l3.4-3.2 2.4 2 2-1.6 2.7 2.3"></path>';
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
 * @param {{base:string,projects:object[],unassigned:object|null,stage:string,costWord:string,nameOf:(id:string)=>string,connected:boolean,tabs?:string}} data Projects from `listProjects`, the stage filter ('' or an index), the word for money the viewer sees, names, and the Muse/剧变 tabs when 剧变 is connected.
 * @returns {string} Page body.
 */
export function projectsBody({base,projects,unassigned,stage,costWord,nameOf,connected,tabs=''}){
 const shown=projects.filter(project=>stage===''||project.stage===Number(stage));
 const lines=shown.map(project=>{
  const script=project.script,total=script?.episodes_total||script?.episodes||0,done=project.episodes.length;
  return `<div class="row pj hov"><span class="two"><b><a class="t" href="${escape(projectHref(base,project.name))}">${escape(project.name)}</a></b><span>${script?escape(`剧本 v${script.current_version} · ${number(script.episodes)}/${number(total||script.episodes)} 集`):escape(number(project.jobs)+' 次生成')}</span></span>
${stageBar(project.stage)}
<span class="stack">${project.members.slice(0,6).map(id=>av(id,nameOf)).join('')}</span>
<span class="rbody"><span class="track"><i style="width:${total?Math.min(100,100*done/total).toFixed(1):done?100:0}%"></i></span><span class="note">${number(done)}${total?'/'+number(total):''} 集</span></span>
<span class="tm">${escape(day(project.lastAt))}</span>
<span class="num${project.fen||project.unpriced?'':' off'}">${project.fen||project.unpriced?(project.unpriced?'至少 ':'')+fen(project.fen):'—'}</span></div>`;
 });
 if(unassigned&&stage==='')lines.push(`<div class="row pj"><span class="two"><b class="note" style="font-weight:500">未归项目</b><span>${number(unassigned.members.length)} 人</span></span><span class="note">—</span><span class="stack">${unassigned.members.slice(0,6).map(id=>av(id,nameOf)).join('')}</span><span class="note">—</span><span class="tm">${escape(unassigned.lastAt?day(unassigned.lastAt):'—')}</span><span class="num off">${fen(unassigned.fen)}</span></div>`);
 const videos=projects.reduce((sum,project)=>sum+project.episodes.length,0),images=projects.reduce((sum,project)=>sum+project.counts.images,0);
 const money=projects.reduce((sum,project)=>sum+project.fen,0)+(unassigned?.fen??0);
 const link=value=>base+'/projects'+(value===''?'':'?stage='+value);
 return `<style>${PROJECTS_CSS}</style><div class="head"><h1>项目</h1>${tabs}<span class="sp"></span>${seg([{label:'全部',on:stage==='',href:link('')},...PROJECT_STAGES.map((label,index)=>({label,on:stage===String(index),href:link(String(index))}))],'阶段')}</div>
<div class="stats"><div class="stat"><span class="sl">项目</span><span class="sv big">${number(projects.length)}</span></div><div class="stat"><span class="sl">已出片</span><span class="sv">${number(videos)} 集</span></div><div class="stat"><span class="sl">出图</span><span class="sv">${number(images)} 张</span></div><div class="stat"><span class="sl">${escape(costWord)}</span><span class="sv">${fen(money)}</span></div></div>
<div class="card"><div class="tw"><div class="row pj th"><span>剧名</span><span>阶段</span><span>成员</span><span>出片</span><span>最近</span><span style="text-align:right">${escape(costWord)}</span></div>${lines.join('')||`<div class="row" style="grid-template-columns:1fr"><span class="note">${connected?'没有项目':'生成记录还没接上'}</span></div>`}</div></div>`;
}

const KIND_WORD={image:'图',video:'视频',upscale:'超分',erase:'擦字幕'};
const RESULT={done:['ok','成功'],failed:['bad','失败'],canceled:['off','取消'],uncertain:['warn','不确定'],queued:['run','排队'],running:['run','进行中']};
const GROUPS=[['asset','资产'],['shot','镜头'],['poster','海报']];

/**
 * One project's 总览: the script and people, pictures by purpose, episodes with videos, the latest records and money.
 * @param {{base:string,project:object,kind:string,thumbs:Map<string,{url:string}>,fulls:Map<string,{url:string}>,costWord:string,nameOf:(id:string)=>string,departmentOf:(id:string)=>string,showAll:boolean}} data Project from `projectDetail`, the picture tab, signed previews and files, the money word, names, and whether every episode is listed.
 * @returns {string} Page body.
 */
export function projectBody({base,project,kind,thumbs,fulls,costWord,nameOf,departmentOf,showAll,labels=new Map()}){
 const here=projectHref(base,project.name),script=project.script;
 const steps=PROJECT_STAGES.map((label,index)=>`<span class="${index<project.stage?'done':index===project.stage?'on':''}">${escape(label)}</span>`).join('<em>›</em>');
 const head=`<div class="top"><div>${script?`<span class="l1"><b style="font-weight:500"><a class="t" href="${escape(base+'/scripts/'+script.id)}">${escape(script.title)}</a></b><span class="tag">v${number(script.current_version)}</span></span>
<span class="facts"><span><b>${number(script.episodes)}/${number(script.episodes_total||script.episodes)}</b> 集</span><span title="字数：只数汉字、字母和数字，不数标点和空白"><b>${script.words===null||script.words===undefined?'—':number(script.words)}</b> 字数（不含标点）</span><span title="全部字符：汉字、标点、数字、换行都算"><b>${number(script.chars)}</b> 字符数（含标点）</span><span><b>${script.cpm===null?'—':number(Math.round(script.cpm))}</b> 字符/分钟（含标点）</span>${script.parent?`<span>原剧本 <a class="t" href="${escape(base+'/scripts/'+script.parent.id)}"><b>${escape(script.parent.title)}</b></a></span>`:''}</span>`:'<span class="note">剧本库里没有同名的剧本</span>'}</div>
<div><span class="ppl">${project.members.map(id=>`<span>${av(id,nameOf,'mini')}${escape(nameOf(id))}</span>`).join('')}</span></div></div>`;
 const groups=GROUPS.filter(([key])=>project.images[key].length),current=groups.some(([key])=>key===kind)?kind:groups[0]?.[0];
 const tiles=current?project.images[current].map(item=>{const full=fulls.get(item.ref);const inner=`${picture(thumbs,item.ref,labels.get(item.ref)??(item.prompt||nameOf(item.account)))}<b>${escape(labels.get(item.ref)??(item.prompt||'—'))}</b><span class="by">${av(item.account,nameOf,'mini')}${escape(nameOf(item.account))} · ${escape(day(item.at))}</span>`;
  return full?`<a class="tile" href="${escape(full.url)}" target="_blank" rel="noopener noreferrer">${inner}</a>`:`<div class="tile">${inner}</div>`;}).join(''):'';
 const pictures=groups.length?`<div class="card" id="pictures"><div class="bh">${seg(groups.map(([key,label])=>({label:`${label} ${number(project.images[key].length)}`,on:key===current,href:here+'&kind='+key+'#pictures'})),'图')}</div><div class="thumbs${current==='asset'?'':' tall'}">${tiles}</div></div>`:'';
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
<span class="dot ${state}" role="img" aria-label="${label}"></span>${row.priceVisible?`<span class="num${row.fen?'':' off'}">${row.fen===null?'—':fen(row.fen)}</span>`:'<span class="num mask">—</span>'}<span class="act">${action}</span></div>`;}).join('');
 const visible=project.spend,lead=visible[0]?.total||0,sum=visible.reduce((acc,row)=>({total:acc.total+row.total,image:acc.image+row.image,video:acc.video+row.video,unpriced:acc.unpriced+row.unpriced}),{total:0,image:0,video:0,unpriced:0});
 const spend=visible.length?`<div><p class="st">${escape(costWord)}</p><div class="stats"><div class="stat"><span class="sl">合计</span><span class="sv big">${(sum.unpriced?'至少 ':'')+fen(sum.total)}</span></div><div class="stat"><span class="sl">视频</span><span class="sv">${fen(sum.video)}</span></div><div class="stat"><span class="sl">图片</span><span class="sv">${fen(sum.image)}</span></div><div class="stat"><span class="sl">人</span><span class="sv">${number(visible.length)}</span></div></div>
${visible.length>1?`<div class="card" style="margin-top:12px"><div class="rows" style="padding:8px">${visible.map(row=>`<div class="line">${av(row.account,nameOf)}<span class="rbody">${`<span class="two"><b>${escape(nameOf(row.account))}</b><span>${escape(departmentOf(row.account))}</span></span>`}<span class="track"><i style="width:${lead?(100*row.total/lead).toFixed(1):0}%"></i></span></span><span class="rnum"><b>${fen(row.total)}</b><span>${[row.video?'视频 '+fen(row.video):'',row.image?'图 '+fen(row.image):''].filter(Boolean).join(' · ')}</span></span></div>`).join('')}</div></div>`:''}</div>`:'';
 return `<style>${PROJECTS_CSS}</style><div class="head"><h1>${escape(project.name)}</h1>${seg([{label:'总览',on:true,href:here},{label:'工作台',on:false,href:projectHref(base,project.name,'workbench')},{label:'资产',on:false,href:projectHref(base,project.name,'assets')},{label:'资产卡',on:false,href:assetCardHref(base,project.name)}],'项目')}<span class="steps" role="img" aria-label="做到 ${escape(PROJECT_STAGES[project.stage])}">${steps}</span></div>
${head}${pictures}<div id="episodes">${episodes}</div><div><p class="st">生成记录</p><div class="card"><div class="tw"><div class="row gr th"><span>时间</span><span>人</span><span>内容</span><span></span><span style="text-align:right">花费</span></div>${records||'<div class="row" style="grid-template-columns:1fr"><span class="note">没有记录</span></div>'}</div></div></div>${spend}`;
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
 * @param {{base:string,project:object,thumbs:Map<string,{url:string}>,fulls:Map<string,{url:string}>,nameOf:(id:string)=>string,labels?:Map<string,string>,pick?:{csrf:string,back:string,inLibrary:Set<string>}|null,notice?:{text:string,bad:boolean}|null}} data Project from `projectDetail`, signed previews and files, names; with `pick`, each picture has a form that puts it into the asset library (`inLibrary`: the pictures already there), and `notice` says what the last form did.
 * @returns {string} Page body.
 */
export function projectAssetsBody({base,project,thumbs,fulls,nameOf,labels=new Map(),pick=null,notice=null}){
 const hid=(name,value)=>`<input type="hidden" name="${name}" value="${escape(String(value))}">`;
 const pickForm=item=>{
  if(!pick)return '';
  if(pick.inLibrary.has('go:'+item.ref))return '<p class="note">已在资产库里</p>';
  return `<form method="post" action="${escape(base+'/assets/add')}" style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:8px">${hid('csrf',pick.csrf)}${hid('project',project.name)}${hid('refs',item.ref)}${hid('caption',(labels.get(item.ref)??'').slice(0,120))}${hid('back',pick.back)}`
   +'<input type="text" name="category" placeholder="分类（可空）" aria-label="分类" size="8"><input type="text" name="tags" placeholder="标签，空格隔开（可空）" aria-label="标签" size="18"><button class="btn" type="submit">加入资产库</button></form>';
 };
 const items=project.images.asset;
 const cards=items.map(item=>{const full=fulls.get(item.ref);return `<details class="ad"><summary class="tile">${picture(thumbs,item.ref,labels.get(item.ref)??(item.prompt||project.name))}<b>${escape(labels.get(item.ref)??(item.prompt||'—'))}</b><span class="by">${av(item.account,nameOf,'mini')}${escape(nameOf(item.account))} · ${escape(day(item.at))}</span></summary>
<div class="adet">${full?`<a href="${escape(full.url)}" target="_blank" rel="noopener noreferrer"><img class="pic" src="${escape(full.url)}" alt="${escape(item.prompt||project.name)}" loading="lazy" referrerpolicy="no-referrer"></a>`:picture(thumbs,item.ref,item.prompt||project.name)}
<div class="kv3"><span>谁出的</span><span>${escape(nameOf(item.account))}</span><span>时间</span><span>${escape(time(item.at))}</span><span>模型</span><span class="mono" style="color:var(--ink)">${escape(item.model)}</span>${item.fen!==null?`<span>花费</span><span>${fen(item.fen)}</span>`:''}${item.episode?`<span>集</span><span>第${number(item.episode)}集</span>`:''}<span>提示词</span><span class="pr2">${escape(item.prompt||'—')}</span></div>${pickForm(item)}</div></details>`;}).join('');
 return `<style>${PROJECTS_CSS}</style><div class="head"><h1>${escape(project.name)}</h1>${seg([{label:'总览',on:false,href:projectHref(base,project.name)},{label:'工作台',on:false,href:projectHref(base,project.name,'workbench')},{label:'资产',on:true,href:projectHref(base,project.name,'assets')},{label:'资产卡',on:false,href:assetCardHref(base,project.name)}],'项目')}</div>
<div class="stats"><div class="stat"><span class="sl">资产图</span><span class="sv big">${number(items.length)}</span></div><div class="stat"><span class="sl">镜头</span><span class="sv">${number(project.images.shot.length)}</span></div><div class="stat"><span class="sl">海报</span><span class="sv">${number(project.images.poster.length)}</span></div><div class="stat"><span class="sl">人</span><span class="sv">${number(project.members.length)}</span></div></div>
${notice?.text?`<p class="note" role="status"${notice.bad?' style="color:var(--danger)"':''}>${escape(notice.text)}</p>`:''}
<div class="card"><div class="thumbs">${cards||'<p class="note" style="padding:4px 0">还没有资产图</p>'}</div></div>`;
}
