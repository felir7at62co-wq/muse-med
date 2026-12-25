/**
 * A drama's 视频生成 tab (video workbench, mockup `.artifacts/video-workbench/管理台工作台.html`): two views, 视频 · 生成任务.
 * 视频 lists one episode's shots as video cards of one fixed height, each in four blocks (owner 12-16 21:36): the prompt, the
 * asset pictures the shot uses, the video with its versions (every state, a failure's reason included, shows inside the video
 * box) and the parameters with the actions. The episode column carries numbers only, a plus where a number is missing and at
 * its end, and a pen beside the current episode that renames or deletes it. The prompt editor opens over the page, so nothing
 * above or below moves. 生成任务 lists every clip of the project, ours and 剧变's, with 溯源. The confirmation warns about an
 * unbound asset without a picture; an unavailable explicitly named version blocks confirmation.
 *
 * Without a script the page works as rendered: tabs, episodes and actions are links and forms, and overlays open as popovers
 * or by their address fragment (`:target`). `assets/live.js` re-reads the region while the page is open; `assets/workbench.js`
 * lets the four blocks be dragged wider or narrower.
 */
import {createHash} from 'node:crypto';
import {generationStatusText,generationObservationText,generationProgressFacts} from '../generation-status.mjs';
import {escape,seg,number} from '../html.mjs';
import {whoText,MUSE} from '../who.mjs';
import {projectHref} from './projects.mjs';
import {projectHead} from './project-head.mjs';
import {MAKING,versionsByShot,assetVersion} from '../video-workbench.mjs';
import {videoModelName as modelName} from '../video-models.mjs';

const KINDS=Object.freeze({character:'角色',scene:'场景',prop:'道具',poster:'海报'});
const STATE_WORDS=Object.freeze({queued:'排队',running:'生成中',uncertain:'结果不明',done:'出了',failed:'没出来'});
const STATE_CLASS=Object.freeze({queued:'s-run',running:'s-run',uncertain:'s-warn',done:'s-ok',failed:'s-bad'});
/** The views of the tab, in order. */
export const WORKBENCH_TABS=Object.freeze(['video','jobs']);

const fen=value=>Number.isFinite(value)?'¥'+(value/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
const sec=value=>Number.isFinite(value)?(Math.round(value*10)/10)+' 秒':'—';
const beijingHM=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hour12:false});
const beijingMD=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric'});
const beijingFull=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
// Timestamp text is reused only within this synchronous render, never across accounts or requests.
function timesOf(now){
 const values=new Map();let today;
 return ms=>{
  if(!ms)return '—';
  const hit=values.get(ms);if(hit!==undefined)return hit;
  today??=new Date(now+28800000).toISOString().slice(0,10);
  const date=new Date(ms),sameDay=new Date(ms+28800000).toISOString().slice(0,10)===today;
  const value=(sameDay?'':beijingMD.format(date)+' ')+beijingHM.format(date);
  values.set(ms,value);return value;
 };
}
const waited=ms=>{const s=Math.max(0,Math.floor(ms/1000));return Math.floor(s/60)+':'+String(s%60).padStart(2,'0');};
const upper=value=>typeof value==='string'?value.toUpperCase():'—';
const PEN='<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.6 2.9l2.5 2.5-7.6 7.6-3.1.6.6-3.1z"/><path d="M9.2 4.3l2.5 2.5"/></svg>';
const PLUS='<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>';
const NO_PICTURE='<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="14" height="12" rx="2"/><path d="M3.5 14l4-4.5 3 3 2-2 4 3.5"/><circle cx="13" cy="7.6" r="1.2"/></svg>';
/** A run of missing episode numbers longer than this shows one plus, for its first number. */
const GAP_PLUSES=3;
// The three drag handles between the four blocks. assets/workbench.js moves them and keeps their values current; live updates
// leave them as they are (`data-live-keep`), so a re-read neither resets nor flashes them.
const CUTS=Object.freeze({1:['调整提示词和资产的宽度',168],2:['调整资产和预览的宽度',236],3:['调整预览和参数的宽度',340]});
const cut=n=>`<div class="wcut" data-key="wcut" data-live-keep data-cut="${n}" role="separator" aria-orientation="vertical" tabindex="0" aria-label="${CUTS[n][0]}" aria-valuenow="${CUTS[n][1]}"></div>`;

/**
 * Address of a workbench view.
 * @param {string} base Console path prefix.
 * @param {string} name Drama title.
 * @param {{w?:string,ep?:number,confirm?:string,note?:string,check?:string,projectId?:string}} [view] View, episode number, shot to confirm and refusal key; a manual check uses only a native clip ID, and its return link uses only a native project ID.
 * @returns {string} Page address.
 */
export function workbenchHref(base,name,view={}){
 if(view.check)return base+'/workbench?'+new URLSearchParams({w:'jobs',check:view.check});
 if(view.projectId)return base+'/workbench?'+new URLSearchParams({w:'jobs',project_id:view.projectId});
 const params=new URLSearchParams({p:name});
 if(view.w&&view.w!=='video')params.set('w',view.w);
 if(Number.isSafeInteger(view.ep))params.set('ep',String(view.ep));
 for(const key of ['confirm','note'])if(view[key])params.set(key,view[key]);
 if(view.seconds!==undefined)params.set('seconds',String(view.seconds));
 return base+'/workbench?'+params;
}

// The page shows the gateway's video projects only; videos generated outside one show on the drama's 总览, not here.
const noProject=(base,name,videos=0)=>`<p class="wnote">当前没有可读取的视频项目。${videos>0?`直接生成的 ${number(videos)} 条视频没有排进分集和镜头。 <a href="${escape(projectHref(base,name,'overview'))}">去看这些视频</a>`:'这里只列当前登录可读取的网关视频项目，本机剪辑的视频要在桌面端打开。'}</p>`;

/**
 * The page body.
 * @param {object} data `{base, hideArchived, name, tab, projectVisible, stage, csrf, viewer, project, episode, clips, assets, thumbs, me, confirm, why, receipt, confirmAgain, jobs, error, nameOf, now}`:
 *  console path prefix, drama title, view (`video|jobs`), whether the current gateway or scoped local records authorize the project name,
 *  the drama's step (`stageOfRow`, or null), the viewer's form token
 *  and account, the video project (null when the drama has none), the shown episode with its shots, its clips with their
 *  trace, card items by asset name, signed picture links by result reference, the viewer's own money
 *  (`{left_fen,total_fen}` or null), the confirmation of one shot (`{shot, job, assets?, quote?, why?, requestId?}` or null), a
 *  refusal to show, an unresolved submit with its original retry, whether a refusal permits a new confirmation, the
 *  生成任务 rows (`{clips, places}`), a sentence when the gateway could not be read, names and the clock.
 * @returns {string} Body HTML.
 */
export function workbenchBody(data){
 const {base,hideArchived=false,name,tab,stage,me,row=null,edit=null}=data;
 const visible=data.projectVisible===true,manual=!!data.manual;
 const title=manual?'核对原单 · Muse 管理台':visible?(row?.label??name)+' · 视频生成 · Muse 管理台':'视频生成 · Muse 管理台';
 const head=visible?manual?`<div class="head"><h1>生成任务</h1><span class="sp"></span><a class="btn" href="${escape(workbenchHref(base,'',{projectId:data.project.id}))}">返回任务列表</a></div>`:
  projectHead({base,hideArchived,name,tab:'video',stage,me,row,edit}):`<div class="head"><h1>视频生成</h1><span class="sp"></span><a class="btn" href="${escape(hideArchived?base:base+'/projects')}">${hideArchived?'回管理台':'回项目'}</a></div>`;
 const tabs=visible&&!manual?seg([{label:'视频',on:tab==='video',href:workbenchHref(base,name,{ep:data.episode?.number})},
  {label:'生成任务',on:tab==='jobs',href:workbenchHref(base,name,{w:'jobs'})}],'视频生成'):'';
 const main=!visible||data.error?`<p class="wnote" role="alert">${escape(data.error??'当前没有可读取的视频项目')}</p>`:!data.project?noProject(base,name,data.overviewVideos):manual?manualResult(data):tab==='jobs'?jobsTab(data):videoTab(data);
 const fresh=tabs&&data.project&&!data.error?'<div class="wfresh" data-key="workbench-freshness" data-workbench-read-status role="status" aria-live="polite" aria-atomic="true"></div>':'';
 const content=visible&&tab==='video'&&data.project&&!data.error?main.replace('<!--tabs-->',()=>tabs+fresh):`${tabs?`<div class="wbar">${tabs}${fresh}</div>`:''}${main}`;
 const unavailable=!visible||data.error||!data.project||tab==='video'&&!(data.project.episodes??[]).length;
 const making=!unavailable&&(tab==='jobs'?data.jobs.clips.some(clip=>MAKING.includes(clip.state)):(data.episode?.shots??[]).some(shot=>MAKING.includes(shot.latest?.state)));
 const reset=unavailable?'unavailable':tab==='jobs'&&data.originals?.error?'originals-unavailable':null;
 const dialogs=!manual&&!unavailable&&tab==='video'?confirmVeil(data)+receiptVeil(data)+episodeDialogs(data):'';
 return `<style>${WORKBENCH_CSS}</style><div class="wb"><div data-live-part="wb"${manual?'':` data-live="video" data-live-every="${making?4:30}"`} data-workbench-visible="${visible}" data-workbench-title="${escape(title)}"${reset?` data-live-reset="${reset}"`:''}><div data-key="workbench-head" data-live-keep>${head}</div>${content}</div>${dialogs}</div>`;
}

function manualResult(data){
 const {facts,place,at}=data.manual;
 const fallback={queued:'本机待发',running:'服务方阶段未核实',done:'已完成',failed:'已失败',canceled:'已取消',uncertain:'结果不明'};
 const state=facts?generationStatusText(facts,fallback[facts.state]??'原单状态待核实'):'原单状态待核实';
 const recorded=facts?generationObservationText(facts):'';
 const date=new Date(at),time=Number.isNaN(date.valueOf())?date.toString():beijingFull.format(date);
 return `<section class="wread" aria-labelledby="wread-title"><h2 id="wread-title">核对原单</h2><p class="wread-meta">本次只读取这一条历史记录，不自动刷新</p>
 <p class="wread-project">${escape(data.name)}${place?` · 第 ${number(place.episode)} 集 · ${number(place.shots)} 个已登记镜头`:''}</p>
 <p class="wread-state ${STATE_CLASS[facts?.state]??'s-warn'}" role="status">${escape(state)}</p>
 ${facts?`<p class="mono wread-id">${escape(facts.job_id)}</p>`:''}${recorded?`<p class="wread-facts">${escape(recorded)}</p>`:''}
 <p class="wread-meta">本次读取（北京时间 UTC+8）：<time datetime="${escape(new Date(at).toISOString())}">${escape(time)}</time></p></section>`;
}

// ---- 视频 ----

function videoTab(data){
 const {project,episode,clips}=data;
 const episodes=project.episodes??[],may=mayWrite(project,data.viewer);
 if(!episodes.length)return `<div class="wbar"><!--tabs--></div>${may?`<div class="wbody"><nav class="weps" aria-label="分集">${episodeRail(data,{episodes,may})}</nav><div class="wpane"><p class="wnote">还没有分集</p></div></div>`:'<p class="wnote">还没有分集</p>'}`;
 const summary=episodes.find(item=>item.id===episode?.id);
 const ourClips=clips.filter(clip=>clip.entrance==='ours');
 const spent=ourClips.reduce((sum,clip)=>sum+(Number.isFinite(clip.cost_fen)?clip.cost_fen:0),0);
 const spentText=ourClips.every(knownCost)?(ourClips.some(clip=>clip.cost_state==='estimated')?'约 ':'')+fen(spent):'费用待核对';
 const versions=versionsByShot(clips),incomplete=new Set((episode?.shots??[]).filter(shot=>historyIncomplete(shot,versions.get(shot.id)??[])).map(shot=>shot.id));
 for(const id of incomplete)versions.set(id,(versions.get(id)??[]).map(clip=>({...clip,n:null})));
 const sum=summary?`<span class="wsum"><span>第 <b>${summary.number}</b> 集</span><span><b>${number(summary.shots)}</b> 镜 · <b>${summary.seconds}</b> 秒</span><span><i class="wdot ok"></i>已出 <b>${summary.done}</b></span><span><i class="wdot run"></i>在出 <b>${summary.making}</b></span><span><i class="wdot bad"></i>没出来 <b>${summary.failed}</b></span><span>${incomplete.size?'近期记录':data.originals?.items.length||data.originals?.error||data.originals?.incomplete?'已登记片段':'本集'} <b>${escape(spentText)}</b></span></span>`:'';
 const eps=episodeRail(data,{episodes,current:episode,may});
 const cards=(episode?.shots??[]).map((shot,index)=>videoCard(data,{shot,index,versions:versions.get(shot.id)??[],may})).join('')||'<p class="wnote">这一集还没有镜头</p>';
 return `<div class="wbar"><!--tabs--><span class="sp"></span>${incomplete.size?'<span class="wcost" role="status">部分版本记录未读全</span>':''}${sum}</div>
<div class="wbody"><nav class="weps" aria-label="分集">${eps}</nav><div class="wpane">${data.originals?.error?`<p class="wnote bad" role="status">${escape(data.originals.error)}</p>`:data.originals?.incomplete?'<p class="wnote bad" role="status">原单记录未读全，尚不能核实本集镜头的原单</p>':data.originals?.items.length?`<p class="wnote bad" role="status">${data.originals.items.some(job=>!job.clip_target)?'失败原单与本集镜头的对应关系未核实，请在生成任务核对':'有失败原单尚未登记片段，请在生成任务核对'}</p>`:''}${data.why&&!data.confirm&&!data.receipt?`<p class="wnote bad" role="alert">${escape(data.why)}</p>`:''}${cards}</div></div>`;
}

const mayWrite=(project,viewer)=>project.owner===viewer||(project.members??[]).includes(viewer);

/**
 * The episode column: numbers only (owner 12-16 21:36: no words there), the episode's title in its spoken label. Someone who
 * may change the project also gets a plus where a number is missing (a longer run shows one, for its first number), a plus
 * after the last episode, and a pen beside the current episode.
 */
function episodeRail(data,{episodes,current=null,may}){
 const {base,name}=data,byNumber=new Map(episodes.map(item=>[item.number,item]));
 const last=episodes.reduce((max,item)=>Math.max(max,item.number),0),items=[];
 for(let n=1;n<=last;n++){
  const item=byNumber.get(n);
  if(!item){
   let end=n;while(end<last&&!byNumber.has(end+1))end++;
   if(may)for(let gap=n;gap<=(end-n+1>GAP_PLUSES?n:end);gap++)items.push(addEpisodeForm(data,gap,false));
   n=end;continue;
  }
  const dot=item.making>0?'run':item.failed>0?'bad':item.shots>0&&item.done===item.shots?'ok':'',on=item.id===current?.id;
  const label=`第 ${item.number} 集${item.title?' '+item.title:''}`;
  items.push(`<div class="wepw"><a class="wep" href="${escape(workbenchHref(base,name,{ep:item.number}))}"${on?' aria-current="page"':''} aria-label="${escape(label)}">${item.number}${dot?`<i class="wdot ${dot}"></i>`:''}</a>${on&&may?`<button type="button" class="weped" popovertarget="wep-edit" aria-label="改第 ${item.number} 集" title="改第 ${item.number} 集">${PEN}</button>`:''}</div>`);
 }
 if(may&&last<9999)items.push(addEpisodeForm(data,last+1,true));
 return items.join('');
}

function addEpisodeForm(data,number,end){
 const label=`${end?'加':'补'}第 ${number} 集`;
 return `<form class="wgapf" method="post" action="${escape(data.base)}/workbench"><input type="hidden" name="csrf" value="${escape(data.csrf)}"><input type="hidden" name="op" value="ep-add"><input type="hidden" name="p" value="${escape(data.name)}"><input type="hidden" name="ep" value="${number}"><button class="wgap${end?' wend':''}" aria-label="${label}" title="${label}">${PLUS}</button></form>`;
}

/**
 * The pen's popover: the current episode's title only (its number cannot change) and 删除本集, which asks again with a
 * separate 确认删除. assets/workbench.js shows that question inside the popover and moves focus to 取消; without the script
 * 删除本集 opens it as a popover of its own. An episode that has had a clip made cannot be deleted (the console checks again
 * before deleting).
 */
function episodeDialogs(data){
 const {episode,project,clips}=data;
 if(!episode||!project||!mayWrite(project,data.viewer))return '';
 const summary=(project.episodes??[]).find(item=>item.id===episode.id),shots=episode.shots?.length??0;
 const made=(clips??[]).length>0||!!summary&&(summary.done>0||summary.making>0||summary.failed>0);
 const hidden=`<input type="hidden" name="csrf" value="${escape(data.csrf)}"><input type="hidden" name="p" value="${escape(data.name)}"><input type="hidden" name="ep" value="${episode.number}"><input type="hidden" name="episode" value="${escape(episode.id)}"><input type="hidden" name="rev" value="${episode.rev}">`;
 const del=made?'<button type="button" class="btn sm wepdel" disabled title="出过片的集不能删">删除本集</button>':'<button type="button" class="btn sm wepdel" popovertarget="wep-del">删除本集</button>';
 const ask=`删除第 ${episode.number} 集${shots?`和 ${shots} 个镜头`:''}`;
 return `<form class="wconfirm wepform" id="wep-edit" popover method="post" action="${escape(data.base)}/workbench" aria-labelledby="wep-edit-t">${hidden}<input type="hidden" name="op" value="ep-rename"><h3 id="wep-edit-t">第 ${episode.number} 集</h3>
<input name="title" maxlength="80" placeholder="集名" aria-label="集名" value="${escape(episode.title??'')}" autocomplete="off" autofocus>${made?'':`<p class="wwhy wepask" role="alert" hidden>${ask}<button form="wep-del" class="btn sm wepgo">确认删除</button></p>`}<div class="acts">${del}<button type="button" class="btn sm wepcancel" popovertarget="wep-edit" popovertargetaction="hide">取消</button><button class="btn sm go">保存</button></div></form>${made?'':`<form class="wconfirm wepform" id="wep-del" popover method="post" action="${escape(data.base)}/workbench" aria-labelledby="wep-del-t">${hidden}<input type="hidden" name="op" value="ep-delete"><p class="wwhy" id="wep-del-t" role="alert">${ask}</p><div class="acts"><button type="button" class="btn sm" popovertarget="wep-del" popovertargetaction="hide" autofocus>取消</button><button class="btn sm wepgo">确认删除</button></div></form>`}`;
}

function historyIncomplete(shot,versions){
 const known=new Set(versions.map(clip=>clip.id));
 return Number.isSafeInteger(shot.clips)&&shot.clips>versions.length||!!shot.chosen_clip&&!known.has(shot.chosen_clip)||!!shot.latest&&!known.has(shot.latest.id);
}

function summaryClip(value){
 // Episode summaries are authoritative for playback but do not supply a complete trace or version ordinal.
 return value&&/^cl_[0-9a-f]{16}$/.test(value.id)&&['ours','jubian'].includes(value.entrance)&&Object.hasOwn(STATE_WORDS,value.state)
  ?{...value,n:null,summaryOnly:true}:null;
}

/** Saved clip pictures only; missing historical evidence never resolves against today's asset cards. */
const recordedVersion=item=>item.snapshot?{n:item.version,ref:item.snapshot.ref}:null;
/** A saved version can be known while its historical picture remains unverified. */
const recordedLabel=item=>[item.version!=null?`第 ${item.version} 版`:'',item.snapshot?item.snapshot.ref?'':'未用图片':'图片未核实'].filter(Boolean).join(' · ');

function promptHtml(text,assets,{items,thumbs}){
 const names=[...new Set(assets.map(item=>item.asset))].filter(Boolean).sort((a,b)=>b.length-a.length);
 if(!names.length)return escape(text);
 const pattern=new RegExp('@('+names.map(item=>item.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|')+')','g');
 let out='',at=0;
 for(const match of String(text).matchAll(pattern)){
  out+=escape(text.slice(at,match.index));
  const shot=assets.find(item=>item.asset===match[1]),version=assetVersion(items.get(match[1]),shot?.version),link=version?.ref?thumbs.get(version.ref):null;
  out+=`<span class="wref">${link?`<img src="${escape(link.url)}" alt="" referrerpolicy="no-referrer">`:'<i></i>'}@${escape(match[1])}</span>`;
  at=match.index+match[0].length;
 }
 return out+escape(text.slice(at));
}

function videoCard(data,{shot,index,versions,may}){
 const {base,project,assets:items,thumbs,now}=data;
 const chosen=versions.find(clip=>clip.id===shot.chosen_clip&&clip.state==='done')??
  (shot.chosen?.id===shot.chosen_clip&&shot.chosen?.state==='done'?summaryClip(shot.chosen):null);
 const latest=shot.latest?(versions.find(clip=>clip.id===shot.latest.id)??summaryClip(shot.latest)):versions.at(-1)??null;
 // The box shows the clip being made, or the latest failure, over the chosen one; otherwise the chosen one.
 const shown=latest&&(MAKING.includes(latest.state)||latest.state==='failed'&&!chosen)?latest:chosen??latest;
 const originals=(data.originals?.items??[]).filter(job=>!job.clip_target||job.clip_target.shot_ids.includes(shot.id));
 const originalIssue=!shown&&!shot.chosen_clip&&!shot.latest&&!shot.clips&&!versions.length
  ?data.originals?.error?'unreadable':data.originals?.incomplete?'incomplete':originals.some(job=>!job.clip_target)?'unmapped':originals.length?'targeted':null:null;
 const unknown=!shown&&!!(shot.chosen_clip||shot.latest||shot.clips||originalIssue);
 const params={...project.defaults??{},...shot.params??{}};
 // The prompt starts at the top of its block (owner 12-17): its text sits in one inner span the block lays out from the top.
 const prompt=`<span>${promptHtml(shot.prompt??'',shot.assets??[],{items,thumbs})}</span>`;
 const left=`<div class="vm vl"${may?` style="anchor-name:--vl${index}"`:''}><div class="vh"><h2>${index+1}</h2><span>${sec(shot.seconds)}</span></div>
${may?`<button type="button" class="vp" popovertarget="ed-${shot.id}">${prompt}</button>`:`<div class="vp">${prompt}</div>`}${may?editor(data,shot,index):''}</div>`;
 const mats=(shown?shown.assets??[]:shot.assets??[]).map(item=>{
  const version=shown?recordedVersion(item):assetVersion(items.get(item.asset),item.version),link=version?.ref?thumbs.get(version.ref):null;
  const label=shown?recordedLabel(item):version?`第 ${version.n} 版`:'没在资产卡';
  return `<div class="mat"><i>${link?`<img src="${escape(link.url)}" alt="" loading="lazy" referrerpolicy="no-referrer">`:''}${version?.jubian?'<em>剧变</em>':''}</i><b>${escape(item.asset)}</b>${escape(label)}</div>`;
 }).join('');
 // A made clip that recorded no asset picture shows an empty tile of a picture's size; the words stay for screen readers and on hover.
 const assets=`<div class="vm va">${cut(1)}<div class="mats">${mats||(shown?`<div class="mat wnone" role="img" aria-label="未记录资产图片" title="未记录资产图片"><i>${NO_PICTURE}</i></div>`:'')}</div></div>`;
 const vers=versions.length>1||versions.length===1&&versions[0].state==='done'?`<div class="vtakes">${[...versions].reverse().map(clip=>versionTile(data,shot,clip,{chosen,may})).join('')}</div>`:'';
 const middle=`<div class="vm vv">${cut(2)}${videoBox(base,shown,now,unknown,originalIssue)}</div><div class="vm vhist">${vers}</div>`;
 const grid=[['模型',modelName(params.model)],['清晰度',upper(params.resolution)],['比例',params.ratio??project.ratio??'9:16'],['生成时长',params.seconds==null?'未选择':sec(params.seconds)]]
  .map(([label,value])=>`<div class="par"><span>${label}</span><b>${escape(value)}</b></div>`).join('');
 const right=`<div class="vm vr">${cut(3)}<div class="pg">${grid}</div><div class="acts">${actions(data,{shot,shown,chosen,versions,may,unknown,originalIssue})}</div></div>`;
 // Four blocks side by side: the prompt, the asset pictures, the video with the versions made before it, and the settings.
 return `<article class="vc${shown?.state==='failed'&&!chosen?' bad':''}" id="${shot.id}" data-key="${shot.id}" data-quote-inputs="${quoteInputs(data,shot)}">${left}${assets}${middle}${right}</article>`;
}

// Display invalidation only: exclude signed preview URLs and generation progress from the comparison.
function quoteInputs({project,assets},shot){
 const params={...project.defaults??{},...shot.params??{}};
 const references=(shot.assets??[]).map(use=>{
  const item=assets.get(use.asset);
  return [use.asset,use.version??null,item?.id??null,item?.account??null,item?.category??null,assetVersion(item,use.version)];
 });
 return createHash('sha256').update(JSON.stringify([project.id,project.owner,shot.rev,shot.prompt,params.model,params.resolution,
  params.ratio??project.ratio??'9:16',params.seconds,shot.chosen_clip??null,shot.latest?.id??null,references])).digest('hex');
}

/** The console address that answers a clip's video with a fresh signed link, the same on every rendering. */
const mediaHref=(base,clip)=>base+'/workbench/clip?id='+clip.id;

function videoBox(base,clip,now,unknown=false,originalIssue=null){
 if(!clip&&originalIssue){
  const title=originalIssue==='targeted'?'读到失败原单':originalIssue==='unmapped'?'原单归属未核实':originalIssue==='incomplete'?'原单记录未读全':'原单状态未核实';
  const help=originalIssue==='targeted'?'对应本镜，片段尚未登记':originalIssue==='unmapped'?'未确认对应镜头，请在生成任务核对':'请稍后刷新核对';
  return `<div class="vbox"><div class="vst"><b>${title}</b><small>${help}</small></div></div>`;
 }
 if(!clip)return `<div class="vbox"><div class="vst"><b>${unknown?'片段状态未核实':'暂无片段记录'}</b>${unknown?'<small>已有片段，记录未读全</small>':''}</div></div>`;
 const length=Number.isFinite(clip.seconds)?`<span class="vlen">${Math.round(clip.seconds*10)/10}″</span>`:'';
 if(clip.state==='done'&&clip.entrance==='ours')return `<div class="vbox"><video src="${escape(mediaHref(base,clip))}" preload="metadata" controls playsinline></video>${length}</div>`;
 if(clip.state==='done')return `<div class="vbox"><a class="vst vgo" href="${escape(mediaHref(base,clip))}" target="_blank" rel="noopener noreferrer"><i class="vplay" aria-hidden="true"></i><b>在剧变</b><small>点开时去剧变取，我们不留副本</small></a>${length}</div>`;
 if(clip.state==='failed')return `<div class="vbox"><div class="vst"><b class="bad">没出来</b><small class="bad">${escape(clip.reason??'没有说原因')}</small></div></div>`;
 if(clip.state==='uncertain')return `<div class="vbox"><div class="vst"><b>结果不明</b><small>${escape(clip.reason??'在查，占住的额度先不动')}</small></div></div>`;
 const facts=generationProgressFacts(clip,100);
 const progress=facts?.showRing?`<span class="vring" style="--p:${facts.percent}" data-p="${facts.percent}%" role="progressbar" aria-label="最近记录进度，非实时" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${facts.percent}" aria-valuetext="${escape(generationObservationText(clip,100))}"></span>`:'';
 const issue=clip.progressIssue==='forbidden'?'进度未更新，暂无权限':clip.progressIssue==='limited'?'查询频繁，进度未更新':clip.progressIssue?'进度未更新，请稍后查看':'';
 return `<div class="vbox"><i class="vshimmer"></i><div class="vst">${progress}<b>${escape(clipStateText(clip))}</b><small>本机记录后已等 ${waited(now-clip.created_at)}</small>${generationObservationText(clip,100)?`<small class="wobs">${escape(generationObservationText(clip,100))}</small>`:''}${issue?`<small>${issue}</small>`:''}</div></div>`;
}

function versionTile(data,shot,clip,{chosen,may}){
 const on=clip.id===chosen?.id,label=clip.n==null?'版本序号未读全':`第 ${clip.n} 版`,badge=clip.n??'?';
 const face=clip.state==='done'&&clip.entrance==='ours'?`<video src="${escape(mediaHref(data.base,clip))}#t=0.1" preload="metadata" muted playsinline tabindex="-1" aria-hidden="true"></video>`:'';
 const mark=clip.state==='done'?'':`<i class="vmark ${STATE_CLASS[clip.state]}"></i>`;
 if(!may||clip.state!=='done'||on)return `<span class="vtake" role="img" aria-label="${label}${on?'，在用':''}"${on?' aria-current="true"':''}>${face}${mark}<span>${badge}</span></span>`;
 return `<form method="post" action="${escape(data.base)}/workbench"><input type="hidden" name="csrf" value="${escape(data.csrf)}"><input type="hidden" name="op" value="choose"><input type="hidden" name="p" value="${escape(data.name)}"><input type="hidden" name="ep" value="${data.episode.number}"><input type="hidden" name="shot" value="${shot.id}"><input type="hidden" name="clip" value="${clip.id}"><button class="vtake" aria-label="${clip.n==null?'用这版':`用${label}`}">${face}${mark}<span>${badge}</span></button></form>`;
}

function jubianCost(clip){
 if(clip.cost_state==='refunded')return '已退回';
 if(!Number.isFinite(clip.cost_fen))return '剧变费用待同步';
 const label=clip.cost_state==='exact'?'剧变实付':clip.cost_state==='estimated'?'剧变预估':'剧变记录';
 return label+' '+fen(clip.cost_fen);
}

function knownCost(clip){return Number.isSafeInteger(clip.cost_fen)&&clip.cost_fen>=0&&['exact','estimated'].includes(clip.cost_state);}

function recordedCost(clip){
 if(clip.cost_state==='refunded')return '已退回';
 if(!knownCost(clip))return '费用待核对';
 if(clip.cost_state==='estimated')return '暂记约 '+fen(clip.cost_fen);
 return '已记录 '+fen(clip.cost_fen)+(clip.cost_fen===0?' · 网关记账为零':'');
}

function actions(data,{shot,shown,chosen,versions,may,unknown=false,originalIssue=null}){
 let cost='',go='';
 const confirm=label=>may?`<a class="btn sm go" href="${escape(workbenchHref(data.base,data.name,{ep:data.episode.number,confirm:shot.id}))}#${shot.id}">${label}</a>`:'';
 if(!shown){if(unknown){if(!originalIssue)cost='片段记录未读全';}else go=confirm('出这一镜');}
 else if(MAKING.includes(shown.state))cost=shown.entrance==='jubian'?jubianCost(shown):Number.isSafeInteger(shown.quote_fen)&&shown.quote_fen>=0?`报价 ${fen(shown.quote_fen)} · 预占中`:'费用与预占待核对';
 else if(shown.state==='failed'){cost=shown.entrance==='jubian'?jubianCost(shown):recordedCost(shown);go=confirm('再试');}
 else{
  const n=(versions.find(clip=>clip.id===shown.id)??shown).n;
  const label=n==null?'版本序号未读全':`第 ${n} 版`;
  cost=shown.entrance==='jubian'?`${label} · ${jubianCost(shown)}`:`${label} · ${recordedCost(shown)}`;
  go=confirm('再出一版');
 }
 // 溯源 lives on 生成任务 only (owner 12-16 21:36: the card's 溯源 is not used).
 const check=originalIssue==='targeted'?`<a class="btn sm" href="${escape(workbenchHref(data.base,data.name,{w:'jobs'}))}">核对原单</a>`:'';
 return `<span class="wcost">${escape(cost)}</span>${check}${go}`;
}

// The editor opens in the top layer, over the card's prompt part where the browser can anchor it, else in the middle of the window.
function editor(data,shot,index){
 return `<form class="ved" id="ed-${shot.id}" popover style="position-anchor:--vl${index}" method="post" action="${escape(data.base)}/workbench"><input type="hidden" name="csrf" value="${escape(data.csrf)}"><input type="hidden" name="op" value="edit"><input type="hidden" name="p" value="${escape(data.name)}"><input type="hidden" name="ep" value="${data.episode.number}"><input type="hidden" name="shot" value="${shot.id}"><input type="hidden" name="rev" value="${shot.rev}">
<textarea name="prompt" maxlength="8000" required aria-label="提示词">${escape(shot.prompt??'')}</textarea><div class="vedrow"><input name="seconds" type="number" min="0.1" max="600" step="0.1" value="${escape(String(shot.seconds??''))}" aria-label="时长（秒）"><button type="button" class="btn sm" popovertarget="ed-${shot.id}" popovertargetaction="hide">取消</button><button class="btn sm go">保存</button></div></form>`;
}

function confirmVeil(data){
 const {confirm,base,name,episode,me}=data;
 if(!confirm)return '';
 const shot=episode?.shots.find(item=>item.id===confirm.shot);
 if(!shot)return '';
 const index=episode.shots.indexOf(shot),params=confirm.job;
 const back=workbenchHref(base,name,{ep:episode.number})+'#'+shot.id;
 const why=confirm.why??data.why;
 const delay=confirm.error?.code==='rate_limited'?confirm.error.retryAfter:undefined;
 const wait=delay===undefined?'':delay===0?'网关未要求等待，可重新读取并报价':delay===null?'请稍后重新读取并报价':`网关建议等待 ${delay} 秒后重新读取并报价`;
 const refusal=wait?`本次尚未提交生成请求。${why??'查询太频繁'}。${wait}`:why;
 const quote=confirm.quote;
 const references=confirm.assets?.map(item=>`${item.asset} · ${item.version==null?'未绑定图片':`第 ${item.version} 版`}`).join('、');
 const durations=confirm.durations??[],value=confirm.requestedSeconds;
 const mayConfirm=quote&&confirm.requestId&&!confirm.why&&(!data.why||data.confirmAgain),formId=mayConfirm?'wgenerate-'+shot.id:null;
 const options=(durations.includes(value)?'':`<option value="" selected disabled>${value===undefined?'选择秒数':escape(sec(value))+' · 请改选'}</option>`)+durations.map(seconds=>`<option value="${seconds}"${seconds===value?' selected':''}>${seconds} 秒</option>`).join('');
 const query=`<input type="hidden" name="p" value="${escape(name)}"><input type="hidden" name="ep" value="${episode.number}"><input type="hidden" name="confirm" value="${shot.id}">`;
 const duration=durations.length?(formId?`<div class="wduration"><select name="seconds" form="${formId}" required aria-label="生成时长">${options}</select><button class="btn sm" type="submit" form="${formId}" name="requote" value="1">查看费用</button></div>`:`<form id="wquote-${shot.id}" class="wduration" method="get" action="${escape(base)}/workbench">${query}<select name="seconds" required aria-label="生成时长">${options}</select><button class="btn sm">${confirm.why?'重新报价':'查看费用'}</button></form>`):escape(sec(value));
 const rows=`<dt>镜头</dt><dd>第 ${episode.number} 集 · 镜头 ${index+1}</dd><dt>模型</dt><dd>${escape(modelName(params.model))} · ${escape(upper(params.resolution))} · ${escape(params.ratio??data.project.ratio??'9:16')}</dd>
<dt>生成时长</dt><dd>${duration}</dd><dt>模型支持</dt><dd>${escape(confirm.durationLimit??'暂不可核实')}</dd><dt>参考图</dt><dd>已选素材 ${confirm.selectedAssets??confirm.assets?.length??0} 项 · 图片引用 ${confirm.referenceCount??confirm.job.refs?.length??0} 张${confirm.referenceLimit===undefined?'':`（最多 ${confirm.referenceLimit} 张）`}${references?` · ${escape(references)}`:''}</dd>${quote?`<dt data-quote-price${mayConfirm?'':' hidden'}>${quote.fen===0&&!quote.cap_fen?'本次费用':'预计费用'}</dt><dd class="amt" data-quote-price${mayConfirm?'':' hidden'}>${quote.fen===0&&!quote.cap_fen?'免费 · ':''}${fen(quote.fen)}</dd>${quote.cap_fen!=null?`<dt data-quote-price${mayConfirm?'':' hidden'}>费用上限</dt><dd class="amt" data-quote-price${mayConfirm?'':' hidden'}>${fen(quote.cap_fen)}</dd>`:''}<dt data-quote-price${mayConfirm?'':' hidden'}>扣</dt><dd data-quote-price${mayConfirm?'':' hidden'}>你的额度${me&&Number.isFinite(me.left_fen)?`，还剩 ${fen(me.left_fen)}`:''}</dd>`:''}<dt data-quote-pending${mayConfirm?' hidden':''}>费用</dt><dd class="wquote-pending" data-quote-pending${mayConfirm?' hidden':''} role="status">待重新报价</dd>`;
 const form=mayConfirm?generateForm(data,{episode:episode.number,shot:shot.id,rev:shot.rev,requestId:confirm.requestId,formId},'确认'):'';
 const retry=confirm.why&&!durations.length?`<form method="get" action="${escape(base)}/workbench">${query}${value===undefined?'':`<input type="hidden" name="seconds" value="${escape(String(value))}">`}<button class="btn">重新读取</button></form>`:'';
 const bare=confirm.why?'':bareNote(shot,index,data.assets);
 return `<div class="wveil" role="dialog" aria-modal="true" aria-labelledby="wconfirm" data-quote-inputs="${quoteInputs(data,shot)}"><div class="wconfirm"><h3 id="wconfirm">出视频</h3><dl>${rows}</dl>${bare?`<p class="wbare">${escape(bare)}</p>`:''}${refusal?`<p class="wwhy" role="alert">${escape(refusal)}</p>`:''}<div class="acts"><a class="btn" href="${escape(back)}">${form?'取消':'关闭'}</a>${form||retry}</div></div></div>`;
}

// What the confirmation says when a shot goes without an asset picture: it names none, or an asset it names has none yet.
function bareNote(shot,index,items){
 const named=shot.assets??[];
 if(!named.length)return `第 ${index+1} 镜没挂资产图`;
 const without=[...new Set(named.filter(item=>!assetVersion(items.get(item.asset),item.version)?.ref).map(item=>item.asset))];
 return without.length?`第 ${index+1} 镜的${without.map(asset=>`「${asset}」`).join('')}还没有图`:'';
}

function generateForm(data,{episode,shot,rev,requestId,formId},label){
 return `<form${formId?` id="${formId}"`:''} method="post" action="${escape(data.base)}/workbench"><input type="hidden" name="csrf" value="${escape(data.csrf)}"><input type="hidden" name="op" value="generate"><input type="hidden" name="p" value="${escape(data.name)}"><input type="hidden" name="ep" value="${episode}"><input type="hidden" name="shot" value="${shot}"><input type="hidden" name="rev" value="${rev}"><input type="hidden" name="request_id" value="${escape(requestId)}"><button class="btn go">${label}</button></form>`;
}

function receiptVeil(data){
 if(!data.receipt)return '';
 const jobs=workbenchHref(data.base,data.name,{w:'jobs'});
 const form=data.receipt.retry?generateForm(data,data.receipt.retry,'核对原单'):'';
 const message=form?data.why:'暂时无法确认是否已提交，请先查看生成任务';
 const title=form&&data.receipt.refused?'本次提交未受理':'提交结果待确认';
 return `<div class="wveil" role="dialog" aria-modal="true" aria-labelledby="wreceipt"><div class="wconfirm"><h3 id="wreceipt">${title}</h3><p class="wwhy" role="alert">${escape(message)}</p><div class="acts"><a class="btn" href="${escape(jobs)}">查看生成任务</a>${form}</div></div></div>`;
}

// ---- 溯源 ----

// Synced 剧变 tasks use the project owner's account because the copy lacks the submitter.
function who(clip,nameOf){
 if(clip.via==='jubian_web')return '剧变同步，发起人未知';
 const person=nameOf(clip.account);
 return clip.via==='console'?`${person} 在管理台出的`:clip.entrance==='jubian'?`Muse 替${person}在剧变提交的`:`Muse 替${person}出的`;
}

function clipStateText(clip){
 const state=Object.hasOwn(clip,'originalState')?clip.originalState:clip.state;
 if(state==='running'&&clip.entrance==='ours')return generationStatusText(clip,'服务方阶段未核实');
 if(!Object.hasOwn(clip,'originalState'))return STATE_WORDS[state]??state;
 if(clip.originalState==='done')return '原单已完成，片段待同步';
 if(clip.originalState==='failed')return '原单已失败，片段待同步';
 if(clip.originalState==='canceled')return '原单已取消，片段待同步';
 return STATE_WORDS[clip.originalState]??'原单状态待核实';
}

function traceDrawer(data,clip,place,when=timesOf(data.now)){
 const {nameOf,now,thumbs,clipsById}=data;
 const jb=clip.entrance==='jubian',m=clip.model??{};
 const board=clip.jubian?.storyboard_id?`剧变分镜卡 ${clip.jubian.storyboard_id}`:'';
 const where=!clip.shots?.length?board:place??(data.episode?`第 ${data.episode.number} 集 · 镜头 ${shotSpan(clip.shots,data.episode.shots)}`:'');
 const task=jb?`剧变任务 <span class="mono">${escape(clip.jubian?.task_id??'—')}</span>${clip.jubian?.storyboard_id?` · 分镜卡 <span class="mono">${escape(clip.jubian.storyboard_id)}</span>`:''}`:`<span class="mono">${escape(clip.job_id??'—')}</span>`;
 const model=[jb?'剧变':'',modelName(m.model),m.resolution?upper(m.resolution):'',m.ratio??'',Number.isFinite(m.seconds??clip.seconds)?sec(m.seconds??clip.seconds):''].filter(Boolean).join(' · ');
 const cost=jb?`${jubianCost(clip)} · 不占我们的额度`:
  [Number.isSafeInteger(clip.quote_fen)&&clip.quote_fen>=0?`报价 ${fen(clip.quote_fen)}`:'',MAKING.includes(clip.state)?Number.isSafeInteger(clip.quote_fen)&&clip.quote_fen>=0?'额度预占中':'费用与预占待核对':recordedCost(clip),`扣${nameOf(clip.account)}的额度`].filter(Boolean).join(' · ');
 const old=clip.replaces?clipsById?.get(clip.replaces):null;
 const rows=[['入口',jb?'<span class="wtag jb">剧变</span>':'<span class="wtag us">我们</span>'],['任务号',task],['镜头',!clip.shots?.length?`<span class="wmiss">没对上：${escape(who(clip,nameOf))}</span>`:''],['模型',escape(model||'—')],['花费',escape(cost)],
  ['谁',escape(who(clip,nameOf)+' · '+when(clip.created_at))],['状态',`<span class="${STATE_CLASS[clip.state]??''}">${escape(clipStateText(clip))}</span>${clip.reason?' · '+escape(clip.reason):''}`],
  ['替换了',old?`第 ${old.n??'?'} 版（${escape(when(old.created_at))}，留着能换回）`:clip.replaces?`<span class="mono">${escape(clip.replaces)}</span>`:''],['片子',jb?'在剧变项目里，点开时去剧变取':'']]
  .filter(([,value])=>value).map(([label,value])=>`<dt>${label}</dt><dd>${value}</dd>`).join('');
 const ask=clip.ask?`<div class="wask">${escape(clip.ask)}</div>`:'';
 const prompt=clip.prompt?`<h4>提示词</h4><div class="wptxt">${escape(clip.prompt)}</div>`:'';
 const used=(clip.assets??[]).map(item=>{
  const version=item.unmatched?null:recordedVersion(item),link=version?.ref?thumbs.get(version.ref):null;
  const kind=KINDS[item.kind]??'';
  return `<div class="wam"><i>${link?`<img src="${escape(link.url)}" alt="" loading="lazy" referrerpolicy="no-referrer">`:''}</i><span class="two"><b>${escape(item.unmatched?'剧变资产':item.asset)}</b><span>${item.unmatched?'没对上我们的资产':[kind,recordedLabel(item)].filter(Boolean).join(' · ')}</span></span><span class="sp"></span>${item.jubian_asset_id?`<span class="wid">剧变资产 ${escape(item.jubian_asset_id)}</span>`:''}</div>`;
 }).join('');
 return `<aside class="wdr" id="tr-${clip.id}" aria-label="溯源"><div class="wdh"><h3>溯源</h3><span>${escape(where)}${clip.n?` · 第 ${clip.n} 版`:''}</span><span class="sp"></span><a class="wx" href="#-" aria-label="关上">×</a></div>
<div class="wdb"><dl class="wtr">${rows}</dl>${ask}${prompt}<h4>用到的资产</h4>${used||'<p class="muted">未记录资产图片</p>'}</div></aside>`;
}

/** Shot numbers a clip covers in an episode's order, such as `2` or `2–7`. */
function shotSpan(ids,shots){
 const places=(ids??[]).map(id=>shots.findIndex(shot=>shot.id===id)+1).filter(n=>n>0).sort((a,b)=>a-b);
 if(!places.length)return '—';
 return places.length===1?String(places[0]):places[0]+'–'+places.at(-1);
}

// ---- 生成任务 ----

function jobsTab(data){
 const {jobs,nameOf,now,base,name}=data,when=timesOf(now);
 const originals=data.originals?.items??[];
 const checkable=jobs.clips.filter(clip=>jobs.checkable?.has(clip.id)),position=new Map(checkable.map((clip,index)=>[clip.id,index]));
 const pending=jobs.unverified?`<p class="wnote wpending" id="unverified-summary" tabindex="-1" role="status">本次还有 ${number(jobs.unverified)} 条本人任务的原单待核实${checkable.length?
  ` · <a class="wseek" href="#check-${escape(checkable[0].id)}">定位可核对项（${number(checkable.length)} 条）</a>`:''}</p>`:'';
 const note=[data.why,data.originals?.error,data.originals?.next?'原单只读到最近一页，更早记录未读全':null].filter(Boolean).map(text=>`<p class="wnote bad" role="status">${escape(text)}</p>`).join('')+pending;
 if(!jobs.clips.length&&!originals.length)return note||'<p class="wnote">还没有生成任务</p>';
 const rows=jobs.clips.map(clip=>{
  const place=jobs.places.get(clip.id)??{},jb=clip.entrance==='jubian',m=clip.model??{};
  const person=clip.via==='muse'?whoText(nameOf(clip.account),MUSE):clip.via==='jubian_web'?'发起人未知':nameOf(clip.account);
  const at=!clip.shots?.length?`<span class="wmiss">没对上镜头</span>${clip.jubian?.storyboard_id?` · 分镜卡 ${escape(clip.jubian.storyboard_id)}`:''}`:`${place.episode??'—'} · ${escape(place.span??'—')}`;
  const state=`<span class="${STATE_CLASS[clip.state]??''}">${escape(clipStateText(clip))}</span>${clip.state==='done'&&place.n?` · 第 ${place.n} 版`:''}${generationObservationText(clip,100)?`<small class="wobs">${escape(generationObservationText(clip,100))}</small>`:''}`;
  const known=knownCost(clip);
  const cost=jb?jubianCost(clip):clip.state==='done'||clip.state==='failed'?known?(clip.cost_state==='estimated'?'约 ':'')+fen(clip.cost_fen):'费用待核对':clip.cost_state==='unpriced'?'费用待核对':Number.isSafeInteger(clip.quote_fen)&&clip.quote_fen>=0?'报价 '+fen(clip.quote_fen):'—';
  const link=jb&&jobs.jubianProject?` · <a class="wjb" href="${escape(base)}/jubian/project?id=${encodeURIComponent(jobs.jubianProject)}">剧变项目</a>`:'';
  const index=position.get(clip.id),next=index===undefined?null:checkable[index+1];
  const check=index===undefined?'':` <a class="wcheck" id="check-${escape(clip.id)}" href="${escape(workbenchHref(base,'',{check:clip.id}))}" aria-label="核对原单，第 ${escape(place.episode)} 集，镜头 ${escape(place.span)}">核对原单</a>
   <small class="wcheck-place">第 ${escape(place.episode)} 集 · 镜头 ${escape(place.span)} · 待核 ${number(index+1)}/${number(checkable.length)}
   ${next?` · <a class="wnext" href="#check-${escape(next.id)}">下一条</a>`:' · <a class="wnext" href="#unverified-summary">回汇总</a>'}</small>`;
  return `<tr data-key="${clip.id}"><td>${escape(when(clip.created_at))}</td><td>${escape(person)}</td><td>${jb?'<span class="wtag jb">剧变</span>':'<span class="wtag us">我们</span>'}</td><td>${at}</td><td>${escape([jb?'剧变':'',modelName(m.model),m.resolution?upper(m.resolution):''].filter(Boolean).join(' · '))}</td><td class="num">${Number.isFinite(clip.seconds??m.seconds)?Math.round((clip.seconds??m.seconds)*10)/10:'—'}</td><td>${state}</td><td class="num">${escape(cost)}</td><td><a href="#tr-${clip.id}">溯源</a>${check}${link}</td></tr>`;
 }).join('');
 const originalRows=originals.map(job=>{
  const cost=job.cost,known=Number.isSafeInteger(cost?.fen)&&cost.fen>=0&&['exact','estimated'].includes(cost.state);
  const paid=known?(cost.state==='estimated'?'约 ':'')+fen(cost.fen):'费用待核对';
  const place=jobs.places.get(job.job_id),at=place?`${escape(place.episode)} · ${escape(place.span)}<br><span class="wmiss">片段未登记</span>`:`${Number.isSafeInteger(job.episode)?job.episode+' · ':''}<span class="wmiss">片段未读到</span>`;
  return `<tr data-key="original-${escape(job.job_id)}"><td>${escape(when(Date.parse(job.finished_at??job.started_at)))}</td><td>${escape(nameOf(data.viewer))}</td><td><span class="wtag us">我们</span></td><td>${at}</td><td>${escape(modelName(job.model))}</td><td class="num">—</td><td><span class="bad">没出来</span></td><td class="num">${escape(paid)}</td><td><div style="min-width:240px;max-width:320px;white-space:normal;overflow-wrap:anywhere">${escape(job.error?.text??'原单失败，未读到失败原因')}<br><span class="mono">${escape(job.job_id)}</span></div></td></tr>`;
 }).join('');
 const traces=jobs.clips.map(clip=>{const place=jobs.places.get(clip.id)??{};return traceDrawer({...data,clipsById:jobs.byId},{...clip,n:place.n},place.episode&&place.span?`第 ${place.episode} 集 · 镜头 ${place.span}`:undefined,when);}).join('');
 return `${note}<div class="wscroll"><table class="wtable"><thead><tr><th>时间</th><th>人</th><th>入口</th><th>集 · 镜</th><th>模型</th><th class="num">秒</th><th>状态</th><th class="num">花费</th><th></th></tr></thead><tbody>${rows}${originalRows}</tbody></table></div>${traces}`;
}

/** Styles of the workbench page, inlined after the console's shared styles. */
export const WORKBENCH_CSS=`.wb{--ink3:rgba(20,20,20,.42);--jb:#7a4dd8;--jbsoft:rgba(122,77,216,.12);--veil:rgba(20,20,20,.28);--warn:#b46d00}
@media (prefers-color-scheme:dark){.wb{--ink3:rgba(242,242,242,.4);--jb:#b598ff;--jbsoft:rgba(181,152,255,.16);--veil:rgba(0,0,0,.55);--warn:#f0b84a}}
.wb .sp{flex:1}
.wbar{display:flex;align-items:center;gap:12px;margin:12px 0;min-height:36px;flex-wrap:wrap}
.wfresh{margin-left:auto;display:flex;flex:0 0 256px;flex-direction:column;align-items:flex-end;justify-content:center;gap:0;min-height:32px;color:var(--ink2);font-size:11px;line-height:16px}.wfresh:empty{visibility:hidden}.wfresh strong{color:var(--amber);font-size:12px;font-weight:500}.wfresh time{font-variant-numeric:tabular-nums;white-space:nowrap}
@media(max-width:600px){.wbar:has(.wfresh){row-gap:4px}.wfresh{order:5;flex-basis:100%;flex-direction:column;align-items:flex-start;justify-content:center;gap:0;min-height:32px}}
.wsum{display:flex;gap:6px 14px;align-items:center;color:var(--ink2);font-size:12px;white-space:nowrap;flex-wrap:wrap}.wsum b{color:var(--ink);font-weight:600;font-variant-numeric:tabular-nums;margin:0 2px}
.wdot{display:inline-block;width:7px;height:7px;border-radius:50%;vertical-align:1px;margin-right:5px}.wdot.ok{background:var(--green)}.wdot.run{background:var(--accent)}.wdot.bad{background:var(--danger)}
.wbody{display:flex;gap:16px;align-items:flex-start}
.weps{position:sticky;top:12px;flex:none;width:48px;display:flex;flex-direction:column;gap:4px;max-height:calc(100vh - 24px);overflow:auto}
.wep{position:relative;display:flex;align-items:center;justify-content:center;height:34px;flex:none;border-radius:10px;color:var(--ink2);text-decoration:none;font-variant-numeric:tabular-nums;font-weight:500}
.wep:hover{background:var(--hover)}.wep[aria-current]{background:var(--soft);color:var(--accent);font-weight:650}
.wep .wdot{position:absolute;right:4px;top:6px;width:5px;height:5px;margin:0}
@media (min-width:761px){.weps{width:76px}.wep .wdot{right:32px}}
.wep{padding-right:28px}.wep[aria-current] .wdot{display:none}
.wepw{position:relative;flex:none;display:flex;flex-direction:column}
.weped{position:absolute;right:2px;top:3px;width:28px;height:28px;display:flex;align-items:center;justify-content:center;padding:0;border:0;border-radius:8px;background:none;color:var(--accent);cursor:pointer}.weped:hover{background:var(--card)}
.wgapf{display:contents}
.wgap{flex:none;height:22px;display:flex;align-items:center;justify-content:center;padding:0 28px 0 0;border:0;border-radius:8px;background:none;color:var(--ink3);cursor:pointer}.wgap:hover{background:var(--hover);color:var(--accent)}.wgap.wend{height:34px;border-radius:10px}
.weped svg,.wgap svg{width:13px;height:13px}
:is(.wep,.wgap,.weped):focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.wpane{flex:1;min-width:0}
.wnote{color:var(--ink2);margin:24px 0}.wnote.bad{color:var(--danger);margin:0 0 12px}
.wnote.wpending{color:var(--amber);margin:0 0 12px}.wpending a{color:var(--accent)}
.wcheck{display:inline-block;margin-left:8px;white-space:nowrap}.wcheck:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
.wcheck-place{display:block;color:var(--ink2);font-size:11px;margin-top:5px}.wcheck-place .wnext{font-size:11px}
.wread{margin:16px 0;padding:20px;max-width:760px;border:.5px solid var(--rim);border-radius:14px;background:var(--card)}
.wread h2{margin:0 0 8px;font-size:16px;font-weight:500}.wread p{margin:12px 0 0;overflow-wrap:anywhere}.wread .wread-meta{color:var(--ink2);font-size:12px}.wread .wread-state{font-size:16px;font-weight:500}.wread .wread-id{font-size:12px}.wread .wread-facts{color:var(--ink2);line-height:1.7;white-space:pre-line}
.vc{display:grid;grid-template-columns:minmax(0,1fr) var(--wa,168px) var(--wv,236px) 72px var(--wr,340px);height:322px;margin-bottom:12px;border:.5px solid var(--rim);border-radius:14px;background:var(--card);box-shadow:var(--shadow);overflow:hidden}
.vc.bad{border-color:color-mix(in srgb,var(--danger) 45%,transparent)}
.vm{position:relative;min-width:0;min-height:0;padding:14px 16px;display:flex;flex-direction:column}.vm+.vm{border-left:.5px solid var(--line)}.vm+.vm.vhist{border-left:0}
.vh{display:flex;align-items:baseline;gap:10px;height:26px;flex:none}.vh h2{margin:0;font-size:20px;line-height:24px;font-weight:650;font-variant-numeric:tabular-nums}.vh span{color:var(--ink2);font-size:12px}
.vp{display:flex;flex-direction:column;flex:1;min-height:0;overflow:auto;margin:8px -8px 0;padding:4px 8px;border:0;border-radius:9px;background:none;font:inherit;font-size:13px;line-height:24px;color:inherit;text-align:left;white-space:pre-wrap;overflow-wrap:anywhere}
button.vp{cursor:text}button.vp:hover{background:var(--hover)}
.wref{display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 7px 0 2px;margin:0 2px;border-radius:6px;background:var(--soft);color:var(--accent);font-weight:550;vertical-align:1px;line-height:22px;white-space:nowrap}
.wref img,.wref i{width:18px;height:18px;border-radius:4px;display:block;object-fit:cover;background:var(--hover)}
.ved{margin:auto;width:min(620px,calc(100vw - 32px));height:320px;display:none;flex-direction:column;gap:8px;padding:14px 16px;border:.5px solid var(--rim);border-radius:14px;background:var(--card);color:var(--ink);box-shadow:0 20px 60px -10px rgba(0,0,0,.35)}
.ved:popover-open{display:flex}.ved::backdrop{background:rgba(20,20,20,.12)}
@supports (anchor-name:--a){.ved{margin:0;inset:auto;top:anchor(top);left:anchor(left);width:anchor-size(width);height:anchor-size(height);border-radius:14px 0 0 14px}}
.ved textarea{flex:1;min-height:0;resize:none;border:.5px solid var(--line2);border-radius:9px;padding:8px;font:inherit;line-height:22px;background:var(--main);color:var(--ink)}
.vedrow{display:flex;gap:8px;align-items:center}.vedrow input{height:30px;border:.5px solid var(--line2);border-radius:8px;padding:0 8px;font:inherit;background:var(--main);color:var(--ink);min-width:0}
.vedrow input[name=seconds]{width:72px;margin-right:auto}
.vv{flex-direction:row;align-items:center;justify-content:center;padding:14px 10px}.vhist{align-items:center;padding:14px 6px}
.vbox{position:relative;width:164px;height:292px;border-radius:12px;overflow:hidden;background:#0d0d0f;flex:none}
.vbox video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;background:#0d0d0f}
.vlen{position:absolute;right:6px;bottom:6px;padding:0 5px;border-radius:5px;background:rgba(0,0,0,.5);color:#fff;font-size:11px;line-height:16px;pointer-events:none}
.vbox video+.vlen{bottom:40px}
.vst{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;color:rgba(255,255,255,.88);font-size:12px;text-align:center;padding:12px}
.vst b{font-weight:600;font-size:13px}.vst b.bad{color:#ff8a95}
a.vgo{color:rgba(255,255,255,.88);text-decoration:none}a.vgo:hover{background:rgba(255,255,255,.06)}
.vplay{width:40px;height:40px;border-radius:50%;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center}.vplay::after{content:"";border-left:12px solid #fff;border-top:7px solid transparent;border-bottom:7px solid transparent;margin-left:3px}
.vst small{color:rgba(255,255,255,.65);font-size:11px;line-height:16px;display:-webkit-box;-webkit-line-clamp:6;-webkit-box-orient:vertical;overflow:hidden}.vst small.bad{color:#ffb3ba}
.vshimmer{position:absolute;inset:0;background:linear-gradient(110deg,rgba(255,255,255,0) 30%,rgba(255,255,255,.08) 50%,rgba(255,255,255,0) 70%);background-size:250% 100%;animation:vsh 1.8s linear infinite}
@keyframes vsh{from{background-position:120% 0}to{background-position:-120% 0}}
.wb .wobs{white-space:pre-line}
.vring{width:44px;height:44px;border-radius:50%;background:conic-gradient(#7d97ff calc(var(--p)*1%),rgba(255,255,255,.14) 0);display:flex;align-items:center;justify-content:center}
.vring::after{content:attr(data-p);width:36px;height:36px;border-radius:50%;background:#16171b;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:600;color:#fff}
.vtakes{display:flex;flex-direction:column;gap:8px;width:100%;height:292px;padding:3px;align-items:center;overflow:auto;flex:none;scrollbar-width:none}.vtakes form{margin:0;display:contents}
.vtake{position:relative;display:block;width:48px;height:84px;flex:none;border-radius:7px;border:0;padding:0;overflow:hidden;background:#222;opacity:.6;outline:1.5px solid transparent;outline-offset:1px;cursor:default}
button.vtake{cursor:pointer}button.vtake:hover{opacity:.9}.vtake[aria-current]{opacity:1;outline-color:var(--accent)}
.vtake video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;pointer-events:none}
.vtake span{position:absolute;left:3px;bottom:2px;color:#fff;font-size:10px;font-weight:600;text-shadow:0 1px 2px rgba(0,0,0,.8)}
.vmark{position:absolute;right:3px;top:3px;width:6px;height:6px;border-radius:50%}.vmark.s-run{background:var(--accent)}.vmark.s-bad{background:var(--danger)}.vmark.s-warn{background:var(--warn)}
.vr{gap:12px}
.pg{display:grid;grid-template-columns:1fr 1fr;gap:6px;flex:none}
.par{display:flex;flex-direction:column;align-items:flex-start;gap:1px;padding:6px 10px;border-radius:9px;background:var(--hover);min-width:0}
.par span{font-size:11px;line-height:14px;color:var(--ink2)}.par b{font-weight:550;font-size:12px;line-height:17px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.mats{flex:1;min-height:0;display:flex;flex-wrap:wrap;gap:10px;overflow-x:hidden;overflow-y:auto;align-items:flex-start;align-content:flex-start}
.mat{display:flex;flex-direction:column;gap:3px;width:62px;flex:none;font-size:11px;line-height:14px;color:var(--ink2)}
.mat i{position:relative;display:block;width:62px;height:82px;border-radius:9px;overflow:hidden;background:var(--hover)}.mat i img{width:100%;height:100%;object-fit:cover;display:block}
.mat i em{position:absolute;right:4px;top:4px;padding:0 4px;border-radius:4px;background:rgba(122,77,216,.88);color:#fff;font-size:9px;line-height:14px;font-style:normal}
.mat b{color:var(--ink);font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mat.wnone i{display:flex;align-items:center;justify-content:center;background:none;border:1px dashed var(--line2);color:var(--ink3)}.mat.wnone svg{width:20px;height:20px}
.vr .acts{flex:none;display:flex;gap:8px;align-items:center;height:30px;margin-top:auto}
.wb .btn.sm{height:28px;padding:0 11px;font-size:12px;text-decoration:none}.wb .btn.go{background:var(--accent);color:#fff}.wb .btn.go:hover{filter:brightness(1.06)}
.wcost{color:var(--ink2);font-size:12px;margin-right:auto;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.vr .acts .wcost{white-space:normal;word-break:keep-all;line-height:15px;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2}
.wtag{font-size:11px;line-height:16px;padding:0 6px;border-radius:4px;background:var(--tag);color:var(--ink2);white-space:nowrap;font-weight:500}.wtag.jb{background:var(--jbsoft);color:var(--jb)}.wtag.us{background:var(--soft);color:var(--accent)}
.s-ok{color:var(--green)}.s-run{color:var(--accent)}.s-bad{color:var(--danger)}.s-warn{color:var(--warn)}.wmiss{color:var(--warn)}
.wscroll{overflow-x:auto}
.wtable{width:100%;border-collapse:separate;border-spacing:0;border:.5px solid var(--rim);border-radius:12px;overflow:hidden;background:var(--card)}
.wtable th,.wtable td{text-align:left;padding:9px 12px;border-bottom:.5px solid var(--line);white-space:nowrap}
.wtable th{font-weight:500;color:var(--ink2);font-size:12px;background:var(--hover)}.wtable tr:last-child td{border-bottom:0}
.wtable .num{text-align:right;font-variant-numeric:tabular-nums}.wtable a{color:var(--accent);text-decoration:none}.wtable a.wjb{color:var(--jb)}
.wdr{position:fixed;top:0;right:0;bottom:0;width:400px;max-width:100vw;background:var(--card);border-left:.5px solid var(--rim);z-index:6;display:flex;flex-direction:column;transform:translateX(102%);visibility:hidden;transition:transform .28s cubic-bezier(.3,1.1,.5,1),visibility 0s .28s}
.wdr:target{transform:none;visibility:visible;box-shadow:-20px 0 60px -20px rgba(0,0,0,.3);transition:transform .28s cubic-bezier(.3,1.1,.5,1)}
.wdh{display:flex;align-items:center;gap:10px;padding:16px 18px 12px;border-bottom:.5px solid var(--line)}.wdh h3{margin:0;font-size:15px}.wdh span{color:var(--ink2);font-size:12px}
.wx{width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;border-radius:8px;color:var(--ink2);text-decoration:none;font-size:18px}.wx:hover{background:var(--hover)}
.wdb{flex:1;overflow:auto;padding:14px 18px 24px}.wdb h4{margin:18px 0 8px;font-size:12px;color:var(--ink2);font-weight:550}
.wtr{display:grid;grid-template-columns:56px minmax(0,1fr);gap:8px 12px;margin:0}.wtr dt{color:var(--ink2)}.wtr dd{margin:0;min-width:0;overflow-wrap:anywhere}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px}
.wask{margin-top:10px;padding:8px 10px;border-radius:9px;background:var(--hover);font-size:12px;line-height:18px;white-space:pre-wrap}
.wptxt{font-size:12px;line-height:20px;padding:8px 10px;border-radius:9px;background:var(--hover);white-space:pre-wrap;overflow-wrap:anywhere}
.wam{display:flex;align-items:center;gap:10px;padding:7px 0;border-bottom:.5px solid var(--line)}.wam i{width:32px;height:32px;border-radius:7px;flex:none;overflow:hidden;background:var(--hover)}.wam i img{width:100%;height:100%;object-fit:cover;display:block}
.wam .two{display:flex;flex-direction:column}.wam b{font-weight:550}.wam span span,.wam .wid{color:var(--ink2);font-size:12px}
.wveil{position:fixed;inset:0;background:var(--veil);display:flex;align-items:center;justify-content:center;z-index:7}
.wconfirm{width:360px;max-width:calc(100vw - 32px);max-height:calc(100dvh - 32px);overflow:auto;border-radius:16px;background:var(--card);border:.5px solid var(--rim);box-shadow:0 20px 60px -10px rgba(0,0,0,.35);padding:18px}
.wconfirm h3{margin:0 0 12px;font-size:15px}.wconfirm dl{display:grid;grid-template-columns:56px minmax(0,1fr);gap:8px 12px;margin:0 0 14px}.wconfirm dt{color:var(--ink2)}.wconfirm dd{margin:0;min-width:0;overflow-wrap:anywhere}
.wconfirm .amt{font-size:22px;line-height:28px;font-weight:650;font-variant-numeric:tabular-nums}
.wconfirm .acts{display:flex;gap:8px;justify-content:flex-end}.wconfirm form{margin:0}
.wconfirm .acts button.go:disabled{background:var(--hover);color:var(--ink2);cursor:not-allowed}
.wepform{color:var(--ink)}.wepform::backdrop{background:rgba(20,20,20,.28)}
.wepform input[name=title]{display:block;width:100%;min-width:0;height:30px;padding:0 8px;margin:0 0 14px;border:.5px solid var(--line2);border-radius:8px;font:inherit;background:var(--main);color:var(--ink)}
.wepform .acts .wepdel{margin-right:auto;color:var(--danger)}.wepform .acts .wepdel:disabled{color:var(--ink2);opacity:.5;cursor:not-allowed}.wepform .btn.wepgo{background:var(--danger);color:#fff}
.wepform .wepask:not([hidden]){display:flex;align-items:center;gap:8px}.wepform .wepask .btn{margin-left:auto}
.wcut{position:absolute;top:0;bottom:0;left:0;width:20px;transform:translateX(-50%);z-index:2;cursor:col-resize;touch-action:none}.wb:not([data-wcols]) .wcut{display:none}
.wcut::before{content:'';position:absolute;top:0;bottom:0;left:9px;width:2px;pointer-events:none}.wcut:focus-visible{outline:none}
.wcut:focus-visible::before,.wb[data-resizing="1"] .wcut[data-cut="1"]::before,.wb[data-resizing="2"] .wcut[data-cut="2"]::before,.wb[data-resizing="3"] .wcut[data-cut="3"]::before{background:var(--accent)}
@media (hover:hover){.wcut:hover::before{background:var(--accent)}}
@media (pointer:coarse){.wcut{width:44px}.wcut::before{left:21px}}
.wconfirm .wquote-pending{font-size:13px;line-height:20px;font-weight:500;color:var(--ink2)}
.wduration{display:flex;flex-wrap:wrap;gap:6px;align-items:center}.wduration select{min-width:0;max-width:100%;padding:5px;border:.5px solid var(--line2);border-radius:8px;background:var(--main);color:var(--ink);font:inherit}
@media(pointer:coarse){.wduration select{font-size:16px}}
.wwhy{margin:0 0 14px;padding:8px 10px;border-radius:9px;background:color-mix(in srgb,var(--danger) 9%,transparent);color:var(--danger);font-size:12px;line-height:18px}
.wbare{margin:0 0 14px;padding:8px 10px;border-radius:9px;background:color-mix(in srgb,var(--warn) 12%,transparent);color:var(--warn);font-size:12px;line-height:18px}
@media (prefers-reduced-motion:reduce){.vshimmer{animation:none}.wdr,.wdr:target{transition:none}}
@media (max-width:1100px){.vc{grid-template-columns:minmax(0,1fr) 200px 64px;height:auto}.vhist .vtake{width:40px;height:70px}.vr{grid-column:1/-1;border-left:0;border-top:.5px solid var(--line)}.vm+.vm.vr{border-left:0}
.va{order:1;grid-column:1/-1;border-left:0;border-top:.5px solid var(--line)}.vm+.vm.va{border-left:0}.vr{order:2}.wcut{display:none}}
@media (max-width:760px){
.wb .wbody{flex-direction:column;gap:12px}.wb .wpane{width:100%}
.wb .weps{position:static;width:100%;max-height:none;flex-direction:row;overflow-x:auto;overflow-y:hidden}.wb .wep{flex:none;width:48px}
.wb .vc{grid-template-columns:minmax(0,1fr);height:auto}
.wb .vm+.vm{border-left:0;border-top:.5px solid var(--line)}
.wb .vp{flex:none;overflow:visible}
.wb .vhist:empty{display:none}.wb .vtakes{height:auto;flex-direction:row;justify-content:flex-start;overflow-x:auto}
.wb .vr{grid-column:auto}.wb .vr .acts{height:auto;min-height:28px;flex-wrap:wrap}
.wb .vr .wcost{flex-basis:100%;white-space:normal}.wb .vr .wcost:empty{display:none}
.wb .wep,.wb .wgap{padding-right:0}.wb .wgap{width:28px;height:34px}.wb .wep[aria-current]{width:76px;padding-right:28px}
}
@media (pointer:coarse){.wb .ved textarea,.wb .ved input{font-size:16px}}`;
