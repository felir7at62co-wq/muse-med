/**
 * The project 工作台 tabs are 当前资产, 视频, 生成任务 and 待处理. 视频 lists one episode's shots with their prompt, line,
 * video versions, settings, reference images and actions. Large previews play completed clips. Compact panels show
 * the latest generation status, including when a selected completed version is available.
 * 溯源 and the prompt editor open over the page. 生成任务 lists the project's clips from Muse and 剧变.
 * 当前资产 shows the selected asset versions and the available version counts. 待处理 groups failed shots without a chosen finished clip by episode.
 *
 * Without a script the page works as rendered: tabs, episodes and actions are links and forms, and overlays open by their
 * address fragment (`:target`). `assets/live.js` re-reads the region while the page is open.
 */
import {escape,seg,number} from '../html.mjs';
import {whoText,MUSE} from '../who.mjs';
import {projectHref} from './projects.mjs';
import {assetCardHref,assetVersionHref} from './asset-cards.mjs';
import {PROJECT_GALLERY_PREVIEW} from './project-gallery.mjs';
import {MAKING,versionsByShot,assetVersion,videoDuration} from '../video-workbench.mjs';

/** Display names of the video models; an id not listed shows as it is. */
const MODEL_NAMES=Object.freeze({'doubao-seedance-2-0-260128':'豆包视频 2.0','doubao-seedance-2-5-260628':'豆包视频 2.5','doubao-seedance-2-0-fast-260128':'2.0 快速版','doubao-seedance-2-5-flash-261115':'2.5 闪电版'});
const KINDS=Object.freeze({character:'角色',scene:'场景',prop:'道具',poster:'海报'});
const STATE_WORDS=Object.freeze({queued:'排队中',running:'生成中',uncertain:'待确认',done:'已生成',failed:'失败'});
const STATE_CLASS=Object.freeze({queued:'s-run',running:'s-run',uncertain:'s-warn',done:'s-ok',failed:'s-bad'});
/** Workbench tabs, in order. */
export const WORKBENCH_TABS=Object.freeze(['assets','video','jobs','attention']);
/** States that can filter generation tasks. */
export const WORKBENCH_JOB_STATES=Object.freeze(Object.keys(STATE_WORDS));
/** Source filters and their labels. */
export const WORKBENCH_JOB_SOURCES=Object.freeze({ours:'Muse',jubian:'剧变'});
const SHOT_FILTERS=Object.freeze(['unstarted','running','failed','done']);
const JOB_CLIP_ID=/^cl_[0-9a-f]{16}$/;
const SHOT_ID=/^sh_[0-9a-f]{16}$/;
const attentionNumber=value=>/^\d{1,4}$/.test(value??'')&&Number(value)>0?Number(value):null;

/** @typedef {{episode:number|null,state:string,source:string,clip:string|null}} JobReturn */
/** @typedef {{shot:string,page:number}} AttentionVisit */
/** @typedef {{episode:number,shot:string|null}} AttentionAfter */

/**
 * Read the pending list page and an optional request to locate the next shot.
 * @param {URLSearchParams} query Workbench address parameters.
 * @returns {{attentionPage:number,attentionAfter:AttentionAfter|null}} Pending list navigation.
 */
export function workbenchAttentionQuery(query){
 const attentionPage=attentionNumber(query.get('page'))??1;
 const episode=attentionNumber(query.get('afterEp')),shot=query.get('afterShot')||null;
 const attentionAfter=episode&&(!shot||SHOT_ID.test(shot))?{episode,shot}:null;
 return {attentionPage,attentionAfter};
}

/**
 * Read video navigation from the URL. The job return can only name filters and a clip in the current project's job list.
 * @param {URLSearchParams} query Workbench address parameters.
 * @returns {{shots:string,jobReturn:JobReturn|null,attentionVisit:AttentionVisit|null}} Validated shot filters and return paths.
 */
export function workbenchVideoNavigation(query){
 const filter=query.get('shots');
 const shots=SHOT_FILTERS.includes(filter)?filter:'';
 const focus=query.get('focus')??'';
 const attentionVisit=query.get('attention')==='1'&&SHOT_ID.test(focus)
  ?{shot:focus,page:attentionNumber(query.get('attentionPage'))??1}:null;
 if(query.get('fromJobs')!=='1')return {shots,jobReturn:null,attentionVisit};
 const episode=query.get('jobEp')??'',state=query.get('jobState')??'',source=query.get('jobSource')??'',clip=query.get('jobClip')??'';
 return {shots,attentionVisit,jobReturn:{
  episode:/^\d{1,4}$/.test(episode)?Number(episode):null,
  state:WORKBENCH_JOB_STATES.includes(state)?state:'',
  source:Object.hasOwn(WORKBENCH_JOB_SOURCES,source)?source:'',
  clip:JOB_CLIP_ID.test(clip)?clip:null,
 }};
}

function addVideoNavigation(params,{shots,jobReturn,attentionVisit}){
 if(shots)params.set('shots',shots);
 if(attentionVisit){
  params.set('attention','1');
  params.set('focus',attentionVisit.shot);
  if(attentionVisit.page>1)params.set('attentionPage',String(attentionVisit.page));
 }
 if(!jobReturn)return;
 const {episode,state,source,clip}=jobReturn;
 params.set('fromJobs','1');
 if(Number.isSafeInteger(episode))params.set('jobEp',String(episode));
 if(state)params.set('jobState',state);
 if(source)params.set('jobSource',source);
 if(JOB_CLIP_ID.test(clip??''))params.set('jobClip',clip);
}

const modelName=id=>MODEL_NAMES[id]??(typeof id==='string'&&id?id:'—');
const fen=value=>Number.isFinite(value)?'¥'+(value/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
const sec=value=>Number.isFinite(value)?(Math.round(value*10)/10)+' 秒':'—';
const hm=ms=>new Date(ms).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hour12:false});
const when=(ms,now)=>!ms?'—':new Date(ms+28800000).toISOString().slice(0,10)===new Date(now+28800000).toISOString().slice(0,10)?hm(ms):new Date(ms).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric'})+' '+hm(ms);
const waited=ms=>{const s=Math.max(0,Math.floor(ms/1000));return Math.floor(s/60)+':'+String(s%60).padStart(2,'0');};
const upper=value=>typeof value==='string'?value.toUpperCase():'—';
const clipSourceTag=jubian=>`<span class="wtag ${jubian?'jb':'us'}">${WORKBENCH_JOB_SOURCES[jubian?'jubian':'ours']}</span>`;

function videoSettings(project,params=project.defaults??{}){
 return [['模型',modelName(params.model)],['清晰度',upper(params.resolution)],['比例',params.ratio??project.ratio??'9:16'],
  ['声音',params.audio===false?'无声':'带原声']];
}

/**
 * Address of a workbench view.
 * @param {string} base Console path prefix.
 * @param {string} name Drama title.
 * @param {{w?:string,ep?:number,kind?:string,state?:string,source?:string,shots?:string,jobReturn?:JobReturn|null,attentionVisit?:AttentionVisit|null,page?:number,after?:AttentionAfter,confirm?:string,note?:string}} [view] Tab, episode, filters, pending or job navigation, confirmation shot and refusal key.
 * @returns {string} Page address.
 */
export function workbenchHref(base,name,view={}){
 const params=new URLSearchParams({p:name});
 if(view.w&&view.w!=='video')params.set('w',view.w);
 if(Number.isSafeInteger(view.ep))params.set('ep',String(view.ep));
 if(view.page>1)params.set('page',String(view.page));
 if(view.after){
  params.set('afterEp',String(view.after.episode));
  if(view.after.shot)params.set('afterShot',view.after.shot);
 }
 for(const key of ['kind','state','source','confirm','note'])if(view[key])params.set(key,view[key]);
 addVideoNavigation(params,view);
 return base+'/workbench?'+params;
}

function videoFormAction({base,shotFilter,jobReturn,attentionVisit}){
 const params=new URLSearchParams();
 addVideoNavigation(params,{shots:shotFilter,jobReturn,attentionVisit});
 return base+'/workbench'+(params.size?'?'+params:'');
}

/**
 * The project tabs with 工作台 on.
 * @param {string} base Console path prefix.
 * @param {string} name Drama title.
 * @returns {string} Tab bar HTML.
 */
const projectTabs=(base,name)=>seg([{label:'总览',on:false,href:projectHref(base,name)},{label:'工作台',on:true,href:workbenchHref(base,name)},
 {label:'历史出图',on:false,href:projectHref(base,name,'assets')},{label:'资产版本',on:false,href:assetCardHref(base,name)}],'项目');

// The workbench shows the gateway's video projects only; videos generated outside one show on the drama's overview, not here.
const noProject=(base,name)=>`<p class="wnote">这部剧还没有工作台视频项目。总览里的视频是直接生成的，没有排进分集和镜头。 <a href="${escape(projectHref(base,name))}">回总览看视频</a></p>`;

/**
 * The workbench page body.
 * @param {object} data `{base, name, tab, csrf, viewer, project, episode, clips, assets, thumbs, me, confirm, why, receipt, confirmAgain, kind, cards, jobs, shotFilter, jobReturn, attention, attentionVisit, error, nameOf, now}`:
 *  console path prefix, drama title, tab (`assets|video|jobs|attention`), the viewer's form token and account, the video project
 *  (null when the drama has none), the shown episode with its shots, its clips with their trace, card items by asset name,
 *  signed picture links by result reference, the viewer's own money (`{left_fen,total_fen}` or null), the confirmation of
 *  one shot (`{shot, job, quote?, why?, requestId}` or null), a refusal to show, an unresolved submit with its original retry,
 *  whether a refusal permits a new confirmation, the asset kind filter, asset card items for the
 *  当前资产 tab, the 生成任务 rows and filters, the shot status filter, task and pending navigation, a gateway error, names and the clock.
 * @returns {string} Body HTML.
 */
export function workbenchBody(data){
 const {base,name,tab,me}=data;
 const draftScope=tab==='video'&&data.project&&mayWrite(data.project,data.viewer)?
  ` data-draft-scope="${escape(JSON.stringify([data.viewer,data.project.id]))}"`:'';
 const edit=data.edit;
 const editFeedback=edit?`<p class="wedit-feedback${edit.outcome==='saved'?'':' bad'}" role="${edit.outcome==='saved'?'status':'alert'}" data-edit-result="${edit.outcome}" data-edit-shot="${escape(edit.shot)}" data-edit-request="${escape(edit.request)}">${escape(edit.text)}</p>`:'';
 const back=tab==='video'?data.jobReturn:null;
 const returnAction=back?`<a class="btn sm" href="${escape(workbenchHref(base,name,{w:'jobs',ep:back.episode,state:back.state,source:back.source})+(back.clip?'#job-'+back.clip:''))}">返回生成任务</a>`:'';
 const meter=me&&Number.isFinite(me.left_fen)&&Number.isFinite(me.total_fen)?`<span class="wmeter">额度剩 <b>${fen(me.left_fen)}</b> / ${fen(me.total_fen)}<span class="wtrack"><i style="width:${me.total_fen>0?Math.max(0,Math.min(100,Math.round(100*me.left_fen/me.total_fen))):0}%"></i></span></span>`:'';
 const tabs=seg([{label:'当前资产',on:tab==='assets',href:workbenchHref(base,name,{w:'assets'})},{label:'视频',on:tab==='video',href:workbenchHref(base,name,{ep:data.episode?.number,shots:data.shotFilter,jobReturn:data.jobReturn,attentionVisit:data.attentionVisit})},
  {label:'生成任务',on:tab==='jobs',href:workbenchHref(base,name,{w:'jobs'})},{label:'待处理',on:tab==='attention',href:workbenchHref(base,name,{w:'attention'})}],'工作台');
 const main=tab==='assets'?assetsTab(data):data.error?`<p class="wnote" role="alert">${escape(data.error)}</p>`:!data.project?noProject(base,name):
  tab==='jobs'?jobsTab(data):tab==='attention'?attentionTab(data):videoTab(data);
 return `<style>${WORKBENCH_CSS}</style><div class="wb"${draftScope}><div class="head"><a class="wcrumb" href="${escape(base)}/projects" aria-label="返回项目列表" data-project-return>项目 /</a><h1>${escape(name)}</h1>${projectTabs(base,name)}${returnAction}${attentionNavigation(data)}<span class="sp"></span>${meter}</div>
${editFeedback}${tab==='video'&&data.project&&!data.error?main.replace('<!--tabs-->',()=>tabs):`<div class="wbar">${tabs}</div>${main}`}</div>`;
}

function attentionNavigation({base,name,tab,episode,attentionVisit}){
 if(tab!=='video'||!attentionVisit)return '';
 const {shot,page}=attentionVisit;
 const back=workbenchHref(base,name,{w:'attention',page});
 const next=episode?.shots.some(item=>item.id===shot)
  ?workbenchHref(base,name,{w:'attention',page,after:{episode:episode.number,shot}}):null;
 return `<a class="btn sm" href="${escape(back)}">返回待处理</a>${next?`<a class="btn sm" href="${escape(next)}">下一待处理镜头</a>`:''}`;
}

// ---- 视频 ----

function videoTab(data){
 const {base,name,project,episode,clips,shotFilter='',jobReturn}=data;
 const episodes=project.episodes??[];
 if(!episodes.length)return `<div class="wbar"><!--tabs--></div><p class="wnote">还没有分集</p>`;
 const summary=episodes.find(item=>item.id===episode?.id);
 const spent=clips.filter(clip=>clip.entrance==='ours').reduce((sum,clip)=>sum+(Number.isFinite(clip.cost_fen)?clip.cost_fen:0),0);
 const shotHref=(ep,shots=shotFilter)=>workbenchHref(base,name,{ep,shots,jobReturn,attentionVisit:data.attentionVisit});
 const allHref=shotHref(episode?.number,'');
 const byShot=versionsByShot(clips),may=mayWrite(project,data.viewer),numbered=new Map();
 for(const list of byShot.values())for(const clip of list)if(!numbered.has(clip.id))numbered.set(clip.id,clip);
 const counts={unstarted:0,running:0,failed:0,done:0};
 const shots=(episode?.shots??[]).map((shot,index)=>{
  const versions=byShot.get(shot.id)??[],latest=versions.at(-1)??null;
  const latestSummary=latest?null:shot.latest;
  const state=(latest??latestSummary)?.state;
  const filter=MAKING.includes(state)?'running':state==='done'||state==='failed'?state:'unstarted';
  counts[filter]++;
  return {shot,index,versions,latest,latestSummary,filter,may};
 });
 const making=counts.running>0;
 const filters=[['','全部',shots.length],['unstarted','未生成',counts.unstarted],['running','生成中',counts.running],
  ['failed','失败',counts.failed],['done','已生成',counts.done]].map(([key,label,count])=>{
  const total=number(count);
  const hint=key==='running'?` title="包含排队中、生成中和待确认" aria-label="生成中 ${total} 镜，包含排队中、生成中和待确认"`:'';
  return `<a href="${escape(shotHref(episode?.number,key))}"${key===shotFilter?' aria-current="page"':''}${hint}>${label} <b>${total}</b></a>`;
 }).join('');
 const sum=summary?`<div class="wsum"><span>第 <b>${summary.number}</b> 集 · <b>${summary.seconds}</b> 秒</span><div class="seg wshotfilters" role="group" aria-label="镜头状态">${filters}</div><span>本集花费 <b>${fen(spent)}</b></span></div>`:'';
 const eps=episodes.map(item=>{
  const dot=item.making>0?'run':item.failed>0?'bad':item.shots>0&&item.done===item.shots?'ok':'';
  return `<a class="wep" href="${escape(shotHref(item.number))}"${item.id===episode?.id?' aria-current="page"':''}>${item.number}${dot?`<i class="wdot ${dot}"></i>`:''}</a>`;
 }).join('');
 const empty=shots.length?`<p class="wnote">没有符合条件的镜头。 <a class="t" href="${escape(allHref)}">查看全部镜头</a></p>`:'<p class="wnote">这一集还没有镜头</p>';
 const defaults=videoSettings(project);
 const settings=shots.length?`<div class="wdefaults" aria-label="全剧通用参数"><b>全剧通用参数</b><dl>${defaults.map(([label,value])=>`<div><dt>${label}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl></div>`:'';
 const cards=shots.filter(({filter})=>!shotFilter||shotFilter===filter).map(item=>videoCard(data,item,defaults)).join('')||empty;
 const traces=clips.map(clip=>traceDrawer({...data,clipsById:numbered},numbered.get(clip.id)??clip)).join('');
 return `<div data-live-part="wb" data-live="video" data-live-every="${making?4:30}"><div class="wbar"><!--tabs--><span class="sp"></span>${sum}</div>
<div class="wbody"><nav class="weps" aria-label="分集">${eps}</nav><div class="wpane">${settings}${data.why&&!data.confirm&&!data.receipt?`<p class="wnote bad" role="alert">${escape(data.why)}</p>`:''}${cards}</div></div>${traces}</div>${confirmVeil(data)}${receiptVeil(data)}`;
}

const mayWrite=(project,viewer)=>project.owner===viewer||(project.members??[]).includes(viewer);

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

function videoCard(data,{shot,index,versions,latest,latestSummary,may},defaults){
 const {base,project,assets:items,thumbs,now}=data;
 const chosen=versions.find(clip=>clip.id===shot.chosen_clip&&clip.state==='done')??null;
 const preview=chosen??(latest?.state==='done'?latest:null);
 const shown=latest&&(MAKING.includes(latest.state)||latest.state==='failed')?latest:preview;
 const params={...project.defaults??{},...shot.params??{}};
 const prompt=promptHtml(shot.prompt??'',shot.assets??[],{items,thumbs});
 const left=`<div class="vm vl"${may?` style="anchor-name:--vl${index}"`:''}><div class="vh"><h2>镜头 ${index+1}</h2><span>分镜时长 <b>${sec(shot.seconds)}</b></span>${preview&&shown===preview?'<span class="vready">已生成</span>':''}</div>
${may?`<button type="button" class="vp" popovertarget="ed-${shot.id}" aria-labelledby="edit-${shot.id}" aria-describedby="prompt-${shot.id}"><span class="vp-content"><span class="vpedit" id="edit-${shot.id}">编辑提示词</span><span id="prompt-${shot.id}">${prompt}</span></span></button>`:`<div class="vp">${prompt}</div>`}
<div class="vline${shot.line?'':' none'}">${shot.line?escape(shot.line):'无台词'}</div>${may?editor(data,shot,index):''}</div>`;
 const vers=versions.length>1||versions.length===1&&versions[0].state==='done'?`<div class="vtakes">${[...versions].reverse().map(clip=>versionTile(data,shot,clip,{chosen,may})).join('')}</div>`:'';
 const status=shown!==preview||!preview?videoStatus(shown??latestSummary,now,!!latestSummary):'';
 const middle=`<div class="vm vv">${preview?videoPreview(base,preview):status}${vers}</div>`;
 const overrides=videoSettings(project,params).filter(([,value],i)=>value!==defaults[i][1]);
 const parameters=`<div class="vparams"><div class="vparam"><span>生成时长</span><b>${sec(videoDuration(params.seconds,shot.seconds))}</b></div>${overrides.length?`<div class="voverrides" aria-label="本镜参数覆盖">${overrides.map(([label,value])=>`<span>${label} <b>${escape(value)}</b></span>`).join('')}</div>`:''}</div>`;
 const mats=(shot.assets??[]).map(item=>{
  const card=items.get(item.asset),version=assetVersion(card,item.version),link=version?.ref?thumbs.get(version.ref):null;
  return `<div class="mat"><i>${link?`<img src="${escape(link.url)}" alt="" loading="lazy" referrerpolicy="no-referrer">`:''}${version?.jubian?'<em>剧变</em>':''}</i><b>${escape(item.asset)}</b>${version?`第 ${version.n} 版`:'没有对应资产版本'}</div>`;
 }).join('');
 const action=latestSummary?'':actions(data,{shot,shown,versions,may});
 const right=`<div class="vm vr">${parameters}${preview?status:''}${mats?`<div class="mats">${mats}</div>`:''}${action?`<div class="acts">${action}</div>`:''}</div>`;
 return `<article class="vc${preview?' vc-preview':''}${(shown??latestSummary)?.state==='failed'?' bad':''}" id="${shot.id}" data-key="${shot.id}">${left}${middle}${right}</article>`;
}

/** The console address that answers a clip's video with a fresh signed link, the same on every rendering. */
const mediaHref=(base,clip)=>base+'/workbench/clip?id='+clip.id;

function videoPreview(base,clip){
 const length=Number.isFinite(clip.seconds)?`<span class="vlen">${Math.round(clip.seconds*10)/10}″</span>`:'';
 if(clip.entrance==='ours')return `<div class="vbox"><video src="${escape(mediaHref(base,clip))}" preload="metadata" controls playsinline></video>${length}</div>`;
 return `<div class="vbox"><a class="vst vgo" href="${escape(mediaHref(base,clip))}" target="_blank" rel="noopener noreferrer"><i class="vplay" aria-hidden="true"></i><b>在剧变</b><small>点开时去剧变取，我们不留副本</small></a>${length}</div>`;
}

function videoStatus(clip,now,summaryOnly){
 if(!clip)return '<div class="vstatus"><div class="vstatus-head"><b>未生成</b></div></div>';
 const {state}=clip;
 const detail=summaryOnly?clip.reason??'仅显示镜头状态':state==='failed'?clip.reason??'暂无失败原因':
  state==='uncertain'?clip.reason??'正在核对结果，额度暂时保留':`已等 ${waited(now-clip.created_at)}`;
 const progress=Number.isFinite(clip.progress)?Math.round(clip.progress):null;
 return `<div class="vstatus ${STATE_CLASS[state]}"><div class="vstatus-head"><b>${STATE_WORDS[state]}</b>${progress===null?'':`<span>${progress}%</span>`}</div>${progress===null?'':`<progress value="${progress}" max="100" aria-label="生成进度"></progress>`}<small>${escape(detail)}</small></div>`;
}

function versionTile(data,shot,clip,{chosen,may}){
 const on=clip.id===chosen?.id,label=`第 ${clip.n} 版`;
 const face=clip.state==='done'&&clip.entrance==='ours'?`<video src="${escape(mediaHref(data.base,clip))}#t=0.1" preload="metadata" muted playsinline tabindex="-1" aria-hidden="true"></video>`:'';
 const mark=clip.state==='done'?'':`<i class="vmark ${STATE_CLASS[clip.state]}"></i>`;
 if(!may||clip.state!=='done'||on)return `<span class="vtake" role="img" aria-label="${label}${on?'，在用':''}"${on?' aria-current="true"':''}>${face}${mark}<span>${clip.n}</span></span>`;
 return `<form method="post" action="${escape(videoFormAction(data))}"><input type="hidden" name="csrf" value="${escape(data.csrf)}"><input type="hidden" name="op" value="choose"><input type="hidden" name="p" value="${escape(data.name)}"><input type="hidden" name="ep" value="${data.episode.number}"><input type="hidden" name="shot" value="${shot.id}"><input type="hidden" name="clip" value="${clip.id}"><button class="vtake" aria-label="用${label}">${face}${mark}<span>${clip.n}</span></button></form>`;
}

function jubianCost(clip){
 if(clip.cost_state==='refunded')return '已退回';
 if(!Number.isFinite(clip.cost_fen))return '剧变费用待同步';
 const label=clip.cost_state==='exact'?'剧变实付':clip.cost_state==='estimated'?'剧变预估':'剧变记录';
 return label+' '+fen(clip.cost_fen);
}

function actions(data,{shot,shown,versions,may}){
 if(!shown&&!may)return '';
 let cost='',go='';
 const confirm=label=>may?`<a class="btn sm go" href="${escape(workbenchHref(data.base,data.name,{ep:data.episode.number,confirm:shot.id,shots:data.shotFilter,jobReturn:data.jobReturn,attentionVisit:data.attentionVisit}))}#${shot.id}">${label}</a>`:'';
 if(!shown)go=confirm('出这一镜');
 else if(MAKING.includes(shown.state))cost=shown.entrance==='jubian'?jubianCost(shown):Number.isFinite(shown.quote_fen)?`报价 ${fen(shown.quote_fen)} · 已占住额度`:'';
 else if(shown.state==='failed'){cost=shown.entrance==='jubian'?jubianCost(shown):shown.cost_state==='unpriced'?'费用待核对':Number.isFinite(shown.quote_fen)?`报价 ${fen(shown.quote_fen)} · ${shown.cost_fen?'按实际扣':'已退回'}`:'';go=confirm('再试');}
 else{
  const n=(versions.find(clip=>clip.id===shown.id)??shown).n;
  cost=shown.entrance==='jubian'?`第 ${n} 版 · ${jubianCost(shown)}`:`第 ${n} 版 · ${shown.cost_state==='unpriced'?'费用待核对':(shown.cost_state==='estimated'?'约':'实付')+' '+fen(shown.cost_fen)}`;
  go=confirm('再出一版');
 }
 const trace=shown?`<a class="btn sm" href="#tr-${shown.id}">溯源</a>`:'';
 return `<span class="wcost">${escape(cost)}</span>${trace}${go}`;
}

// The editor opens in the top layer, over the card's prompt part where the browser can anchor it, else in the middle of the window.
function editor(data,shot,index){
 return `<form class="ved" id="ed-${shot.id}" popover data-workbench-editor data-key="editor-${shot.id}" style="position-anchor:--vl${index}" method="post" action="${escape(videoFormAction(data))}"><input type="hidden" name="csrf" value="${escape(data.csrf)}"><input type="hidden" name="op" value="edit"><input type="hidden" name="p" value="${escape(data.name)}"><input type="hidden" name="ep" value="${data.episode.number}"><input type="hidden" name="shot" value="${shot.id}"><input type="hidden" name="rev" value="${shot.rev}"><input type="hidden" name="draft_request" value="">
<div class="vedrecover" data-edit-conflict hidden>
<p>镜头已有更新。核对当前版本后，可以保留草稿继续编辑。</p>
<details><summary>查看当前版本</summary><pre data-edit-current></pre></details>
<div class="vedactions"><button type="button" class="btn sm" data-edit-rebase>保留草稿，基于当前版本</button><button type="button" class="btn sm" data-edit-discard>放弃草稿，使用当前版本</button></div>
</div>
<textarea name="prompt" maxlength="8000" required aria-label="提示词">${escape(shot.prompt??'')}</textarea><div class="vedrow"><input name="line" maxlength="2000" value="${escape(shot.line??'')}" placeholder="台词" aria-label="台词"><input name="seconds" type="number" min="0.1" max="600" step="0.1" value="${escape(String(shot.seconds??''))}" aria-label="分镜时长（秒）"><button type="button" class="btn sm" popovertarget="ed-${shot.id}" popovertargetaction="hide">关闭</button><button class="btn sm go" data-edit-save>保存</button></div><p class="vedstatus" role="status" data-edit-status></p></form>`;
}

function confirmVeil(data){
 const {confirm,base,name,episode,me}=data;
 if(!confirm)return '';
 const shot=episode?.shots.find(item=>item.id===confirm.shot);
 if(!shot)return '';
 const index=episode.shots.indexOf(shot),params=confirm.job;
 const back=workbenchHref(base,name,{ep:episode.number,shots:data.shotFilter,jobReturn:data.jobReturn,attentionVisit:data.attentionVisit})+'#'+shot.id;
 const why=confirm.why??data.why;
 const quote=confirm.quote;
 const rows=`<dt>镜头</dt><dd>第 ${episode.number} 集 · 镜头 ${index+1}</dd><dt>模型</dt><dd>${escape(modelName(params.model))} · ${escape(upper(params.resolution))} · ${escape(params.ratio??data.project.ratio??'9:16')}</dd>
<dt>生成时长</dt><dd>${escape(sec(confirm.seconds))} · ${params.audio===false?'无声':'带原声'}</dd>${quote?`<dt>约</dt><dd class="amt">${fen(quote.fen)}</dd><dt>扣</dt><dd>你的额度${me&&Number.isFinite(me.left_fen)?`，还剩 ${fen(me.left_fen)}`:''}</dd>`:''}`;
 const form=quote&&confirm.requestId&&!confirm.why&&(!data.why||data.confirmAgain)
  ?generateForm(data,{episode:episode.number,shot:shot.id,rev:shot.rev,requestId:confirm.requestId},'确认'):'';
 return `<div class="wveil" role="dialog" aria-modal="true" aria-labelledby="wconfirm"><div class="wconfirm"><h3 id="wconfirm">出视频</h3><dl>${rows}</dl>${why?`<p class="wwhy" role="alert">${escape(why)}</p>`:''}<div class="acts"><a class="btn" href="${escape(back)}">${form?'取消':'关闭'}</a>${form}</div></div></div>`;
}

function generateForm(data,{episode,shot,rev,requestId},label){
 return `<form method="post" action="${escape(videoFormAction(data))}"><input type="hidden" name="csrf" value="${escape(data.csrf)}"><input type="hidden" name="op" value="generate"><input type="hidden" name="p" value="${escape(data.name)}"><input type="hidden" name="ep" value="${episode}"><input type="hidden" name="shot" value="${shot}"><input type="hidden" name="rev" value="${rev}"><input type="hidden" name="request_id" value="${escape(requestId)}"><button class="btn go">${label}</button></form>`;
}

function receiptVeil(data){
 if(!data.receipt)return '';
 const jobs=workbenchHref(data.base,data.name,{w:'jobs'});
 const form=data.receipt.retry?generateForm(data,data.receipt.retry,'重试原单'):'';
 const message=form?data.why:'暂时无法确认是否已提交，请先查看生成任务';
 return `<div class="wveil" role="dialog" aria-modal="true" aria-labelledby="wreceipt"><div class="wconfirm"><h3 id="wreceipt">提交结果待确认</h3><p class="wwhy" role="alert">${escape(message)}</p><div class="acts"><a class="btn" href="${escape(jobs)}">查看生成任务</a>${form}</div></div></div>`;
}

// ---- 溯源 ----

// Synced 剧变 tasks use the project owner's account because the copy lacks the submitter.
function who(clip,nameOf){
 if(clip.via==='jubian_web')return '剧变同步，发起人未知';
 const person=nameOf(clip.account);
 return clip.via==='console'?`${person} 在管理台出的`:clip.entrance==='jubian'?`Muse 替${person}在剧变提交的`:`Muse 替${person}出的`;
}

function traceDrawer(data,clip,place){
 const {nameOf,now,assets:items,thumbs,clipsById}=data;
 const jb=clip.entrance==='jubian',m=clip.model??{};
 const board=clip.jubian?.storyboard_id?`剧变分镜卡 ${clip.jubian.storyboard_id}`:'';
 const where=!clip.shots?.length?board:place??(data.episode?`第 ${data.episode.number} 集 · 镜头 ${shotSpan(clip.shots,data.episode.shots)}`:'');
 const task=jb?`剧变任务 <span class="mono">${escape(clip.jubian?.task_id??'—')}</span>${clip.jubian?.storyboard_id?` · 分镜卡 <span class="mono">${escape(clip.jubian.storyboard_id)}</span>`:''}`:`<span class="mono">${escape(clip.job_id??'—')}</span>`;
 const model=[jb?'剧变':'',modelName(m.model),m.resolution?upper(m.resolution):'',m.ratio??'',Number.isFinite(m.seconds??clip.seconds)?sec(m.seconds??clip.seconds):'',m.audio===false?'无声':m.audio===true?'带原声':''].filter(Boolean).join(' · ');
 const cost=jb?`${jubianCost(clip)} · 不占我们的额度`:
  [Number.isFinite(clip.quote_fen)?`报价 ${fen(clip.quote_fen)}`:'',clip.cost_state==='unpriced'?'费用待核对':clip.state==='done'&&Number.isFinite(clip.cost_fen)?`${clip.cost_state==='estimated'?'约':'实付'} ${fen(clip.cost_fen)}`:clip.state==='failed'?(clip.cost_fen?`扣 ${fen(clip.cost_fen)}`:'已退回'):'',`扣${nameOf(clip.account)}的额度`].filter(Boolean).join(' · ');
 const old=clip.replaces?clipsById?.get(clip.replaces):null;
 const rows=[['来源',clipSourceTag(jb)],['任务号',task],['镜头',!clip.shots?.length?`<span class="wmiss">没对上：${escape(who(clip,nameOf))}</span>`:''],['模型',escape(model||'—')],['花费',escape(cost)],
  ['谁',escape(who(clip,nameOf)+' · '+when(clip.created_at,now))],['状态',`<span class="${STATE_CLASS[clip.state]??''}">${STATE_WORDS[clip.state]??escape(clip.state)}</span>${clip.reason?' · '+escape(clip.reason):''}`],
  ['替换了',old?`第 ${old.n??'?'} 版（${escape(when(old.created_at,now))}，留着能换回）`:clip.replaces?`<span class="mono">${escape(clip.replaces)}</span>`:''],['片子',jb?'在剧变项目里，点开时去剧变取':'']]
  .filter(([,value])=>value).map(([label,value])=>`<dt>${label}</dt><dd>${value}</dd>`).join('');
 const ask=clip.ask?`<div class="wask">${escape(clip.ask)}</div>`:'';
 const prompt=clip.prompt?`<h4>提示词</h4><div class="wptxt">${escape(clip.prompt)}</div>`:'';
 const used=(clip.assets??[]).map(item=>{
  const card=items.get(item.asset),version=item.unmatched?null:assetVersion(card,item.version),link=version?.ref?thumbs.get(version.ref):null;
  const kind=KINDS[item.kind??card?.category]??'';
  return `<div class="wam"><i>${link?`<img src="${escape(link.url)}" alt="" loading="lazy" referrerpolicy="no-referrer">`:''}</i><span class="two"><b>${escape(item.unmatched?'剧变资产':item.asset)}</b><span>${item.unmatched?'没对上我们的资产':[kind,item.version?`第 ${item.version} 版`:''].filter(Boolean).join(' · ')}</span></span><span class="sp"></span>${item.jubian_asset_id?`<span class="wid">剧变资产 ${escape(item.jubian_asset_id)}</span>`:''}</div>`;
 }).join('');
 return `<aside class="wdr" id="tr-${clip.id}" aria-label="溯源"><div class="wdh"><h3>溯源</h3><span>${escape(where)}${clip.n?` · 第 ${clip.n} 版`:''}</span><span class="sp"></span><a class="wx" href="#-" aria-label="关上">×</a></div>
<div class="wdb"><dl class="wtr">${rows}</dl>${ask}${prompt}${used?`<h4>用到的资产</h4>${used}`:''}</div></aside>`;
}

/** Shot numbers a clip covers in an episode's order, such as `2` or `2–7`. */
function shotSpan(ids,shots){
 const places=(ids??[]).map(id=>shots.findIndex(shot=>shot.id===id)+1).filter(n=>n>0).sort((a,b)=>a-b);
 if(!places.length)return '—';
 return places.length===1?String(places[0]):places[0]+'–'+places.at(-1);
}

// ---- 生成任务 ----

function jobSelect(name,label,all,options,selected){
 const items=options.map(([value,text])=>`<option value="${escape(value)}"${value===selected?' selected':''}>${escape(text)}</option>`).join('');
 return `<label>${label}<select name="${name}"><option value="">${all}</option>${items}</select></label>`;
}

function jobsFilters({base,name,project,jobs}){
 const {episode,state,source}=jobs.filters;
 const numbers=(project.episodes??[]).map(item=>item.number);
 if(episode!==null&&!numbers.includes(episode))numbers.push(episode);
 const episodes=numbers.map(value=>[String(value),`第 ${value} 集`]);
 const states=WORKBENCH_JOB_STATES.map(value=>[value,STATE_WORDS[value]]);
 const reset=episode!==null||state||source?`<a class="t" href="${escape(workbenchHref(base,name,{w:'jobs'}))}">清除筛选</a>`:'';
 return `<form class="bar wjfilters" action="${escape(base+'/workbench')}" method="get" aria-label="筛选生成任务"><input type="hidden" name="p" value="${escape(name)}"><input type="hidden" name="w" value="jobs">
${jobSelect('ep','分集','全部分集',episodes,String(episode??''))}${jobSelect('state','状态','全部状态',states,state)}${jobSelect('source','来源','全部来源',Object.entries(WORKBENCH_JOB_SOURCES),source)}<button class="btn" type="submit">筛选</button>${reset}</form>`;
}

function jobLocation({base,name,jobs},clip,place){
 const episode=place.episode==null?'':`第 ${place.episode} 集`;
 if(place.shot&&episode){
  const where=`${episode} · 镜头 ${place.span}`;
  const href=workbenchHref(base,name,{ep:place.episode,jobReturn:{...jobs.filters,clip:clip.id}})+'#'+encodeURIComponent(place.shot);
  return `${escape(where)} <a class="wjump" href="${escape(href)}" aria-label="查看${escape(where)}">查看镜头<span aria-hidden="true">›</span></a>`;
 }
 if(place.unmatched){
  const board=clip.jubian?.storyboard_id;
  return `${episode?escape(episode)+' · ':''}<span class="wmiss">没对上镜头</span>${board?` · 分镜卡 ${escape(board)}`:''}`;
 }
 if(episode&&jobs.filters.episode===null){
  const {state,source}=jobs.filters;
  const href=workbenchHref(base,name,{w:'jobs',ep:place.episode,state,source});
  return `${escape(episode)} <a href="${escape(href)}" aria-label="筛选${escape(episode)}任务">筛选本集</a>`;
 }
 return escape(episode||'—');
}

function jobsTab(data){
 const {jobs,nameOf,now,base,name,project,viewer}=data;
 const may=mayWrite(project,viewer);
 const rows=jobs.clips.map(clip=>{
  const place=jobs.places.get(clip.id)??{},jb=clip.entrance==='jubian',m=clip.model??{};
  const person=clip.via==='muse'?whoText(nameOf(clip.account),MUSE):clip.via==='jubian_web'?'发起人未知':nameOf(clip.account);
  const at=jobLocation(data,clip,place);
  const state=`<span class="${STATE_CLASS[clip.state]??''}">${STATE_WORDS[clip.state]??escape(clip.state)}</span>${clip.state==='done'&&place.n?` · 第 ${place.n} 版`:''}`;
  const retry=clip.state==='failed'&&may&&place.canRetry?` <a class="wjump" href="${escape(workbenchHref(base,name,{ep:place.episode,confirm:place.shot,jobReturn:{...jobs.filters,clip:clip.id}})+'#'+encodeURIComponent(place.shot))}">再试</a>`:'';
  const reason=clip.state==='failed'?`<small>${escape(clip.reason||'暂无失败原因')}</small>`:'';
  const cost=jb?jubianCost(clip):clip.cost_state==='unpriced'?'费用待核对':clip.state==='done'||clip.state==='failed'?fen(clip.cost_fen??0):Number.isFinite(clip.quote_fen)?'报价 '+fen(clip.quote_fen):'—';
  const link=jb&&jobs.jubianProject?` · <a class="wjb" href="${escape(base)}/jubian/project?id=${encodeURIComponent(jobs.jubianProject)}">剧变项目</a>`:'';
  return `<tr data-key="${escape(clip.id)}" id="job-${escape(clip.id)}"><td>${escape(when(clip.created_at,now))}</td><td>${escape(person)}</td><td>${clipSourceTag(jb)}</td><td>${at}</td><td>${escape([jb?'剧变':'',modelName(m.model),m.resolution?upper(m.resolution):''].filter(Boolean).join(' · '))}</td><td class="num">${Number.isFinite(clip.seconds??m.seconds)?Math.round((clip.seconds??m.seconds)*10)/10:'—'}</td><td class="wjstate">${state}${retry}${reason}</td><td class="num">${escape(cost)}</td><td><a href="#tr-${clip.id}">溯源</a>${link}</td></tr>`;
 }).join('');
 const making=jobs.clips.some(clip=>MAKING.includes(clip.state));
 const traces=jobs.clips.map(clip=>{const place=jobs.places.get(clip.id)??{};return traceDrawer({...data,clipsById:jobs.byId},{...clip,n:place.n},place.episode&&place.span?`第 ${place.episode} 集 · 镜头 ${place.span}`:undefined);}).join('');
 const content=rows?`<div class="wscroll"><table class="wtable"><thead><tr><th>时间</th><th>人</th><th>来源</th><th>集 · 镜</th><th>模型</th><th class="num">秒</th><th>状态</th><th class="num">花费</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>${traces}`:
  `<p class="wnote" role="status">${jobs.total||jobs.filters.episode!==null?'没有符合筛选条件的生成任务':'还没有生成任务'}</p>`;
 return `${jobsFilters(data)}<div data-live-part="wb" data-live="video" data-live-every="${making?4:30}">${content}</div>`;
}

function attentionTab({base,name,attention}){
 const {page,pages,groups,continueAt,unavailable}=attention;
 const href=view=>workbenchHref(base,name,{w:'attention',...view});
 if(!groups){
  const message=unavailable?`暂时读不到第 ${number(unavailable)} 集的镜头`:
   continueAt?'这一批没有可定位的待处理镜头':'后面没有待处理镜头';
  const more=continueAt?`<a class="btn" href="${escape(href({page,after:{episode:continueAt,shot:null}}))}">继续查找</a>`:'';
  return `<p class="wnote" role="status">${message}</p><div class="bar">${more}<a class="btn" href="${escape(href({page}))}">返回待处理</a></div>`;
 }
 if(!groups.length)return '<p class="wnote">当前没有待处理镜头</p>';
 const cards=groups.map(({episode,shots})=>{
  const rows=shots?.map(shot=>{
   const to=workbenchHref(base,name,{ep:episode,attentionVisit:{page,shot:shot.id}})+'#'+shot.id;
   return `<a class="row wa-shot" href="${escape(to)}"><b>镜头 ${number(shot.number)}</b><span>${escape(shot.reason||'失败原因未记录')}</span><span class="wa-action">查看镜头 <span aria-hidden="true">›</span></span></a>`;
  }).join('');
  const empty=shots===null?'暂时读不到本集镜头':'本集待处理镜头已更新';
  return `<section class="card wa-group"><h3>第 ${number(episode)} 集</h3>${rows||`<p class="note">${empty}</p>`}</section>`;
 }).join('');
 const previous=page>1?`<a class="btn" href="${escape(href({page:page-1}))}">上一页</a>`:'';
 const next=page<pages?`<a class="btn" href="${escape(href({page:page+1}))}">下一页</a>`:'';
 const paging=pages>1?`<nav class="bar wa-pages" aria-label="待处理镜头分页">${previous}<span class="note">${number(page)} / ${number(pages)}</span>${next}</nav>`:'';
 return `<div class="wa-list"><h2>待处理镜头</h2>${cards}${paging}</div>`;
}

// ---- 资产 ----

function assetsTab({base,name,cards,thumbs,fulls,kind}){
 const items=cards;
 if(!items.length)return '<p class="wnote">暂无当前资产</p>';
 const counts=new Map();for(const item of items)counts.set(item.category,(counts.get(item.category)??0)+1);
 const shown=kind?items.filter(item=>item.category===kind):items;
 const kinds=seg([{label:`全部 ${items.length}`,on:!kind,href:workbenchHref(base,name,{w:'assets'})},...Object.entries(KINDS).filter(([key])=>counts.has(key)).map(([key,label])=>({label:`${label} ${counts.get(key)}`,on:kind===key,href:workbenchHref(base,name,{w:'assets',kind:key})}))],'资产类别');
 const tiles=shown.map(item=>{
  const version=assetVersion(item,null),made=(item.versions??[]).filter(entry=>entry.state==='done').length;
  const thumb=version?.ref?thumbs.get(version.ref):null,full=version?.ref?fulls.get(version.ref):null;
  const face=thumb?`<img src="${escape(thumb.url)}" alt="${escape(item.name)}" loading="lazy" referrerpolicy="no-referrer">`:'<span class="wempty"></span>';
  const card=assetVersionHref(base,name,item.account,item.id,version?.n);
  return `<div class="was">${full?`<a href="${escape(full.url)}" target="_blank" rel="noopener noreferrer" data-gallery-image="${escape(item.name)}" aria-label="预览 ${escape(item.name)}">${face}</a>`:face}<div><b>${escape(item.name)}</b>${version?.jubian?'<span class="wtag jb">剧变</span>':''}<span>${made} 版</span></div><a class="t was-version" href="${escape(card)}">${version?`查看第 ${version.n} 版`:'查看资产'}</a></div>`;
 }).join('');
 return `<div class="wkinds">${kinds}</div><div class="wgrid" data-live-part="wb" data-live="assets" data-live-every="10" data-gallery>${tiles}</div>${PROJECT_GALLERY_PREVIEW}`;
}

/** Styles of the workbench page, inlined after the console's shared styles. */
export const WORKBENCH_CSS=`.wb{--ink3:rgba(20,20,20,.42);--jb:#7a4dd8;--jbsoft:rgba(122,77,216,.12);--veil:rgba(20,20,20,.28);--warn:#b46d00}
@media (prefers-color-scheme:dark){.wb{--ink3:rgba(242,242,242,.4);--jb:#b598ff;--jbsoft:rgba(181,152,255,.16);--veil:rgba(0,0,0,.55);--warn:#f0b84a}}
.wb .head{display:flex;align-items:center;gap:12px;flex-wrap:wrap}.wb .sp{flex:1}
.wcrumb{color:var(--ink2);text-decoration:none}
.wmeter{display:flex;align-items:center;gap:8px;color:var(--ink2);font-size:12px;font-variant-numeric:tabular-nums}.wmeter b{color:var(--ink);font-weight:600}
.wtrack{width:90px;height:4px;border-radius:999px;background:var(--hover);overflow:hidden}.wtrack i{display:block;height:100%;background:var(--accent);border-radius:999px}
.wbar{display:flex;align-items:center;gap:12px;margin:12px 0;min-height:36px;flex-wrap:wrap}
.wsum{display:flex;gap:6px 14px;align-items:center;color:var(--ink2);font-size:12px;white-space:nowrap;flex-wrap:wrap}.wsum b{color:var(--ink);font-weight:600;font-variant-numeric:tabular-nums;margin:0 2px}
.wshotfilters{max-width:100%}
.wdot{display:inline-block;width:7px;height:7px;border-radius:50%;vertical-align:1px;margin-right:5px}.wdot.ok{background:var(--green)}.wdot.run{background:var(--accent)}.wdot.bad{background:var(--danger)}
.wbody{display:flex;gap:16px;align-items:flex-start}
.weps{position:sticky;top:12px;flex:none;width:48px;display:flex;flex-direction:column;gap:4px;max-height:calc(100vh - 24px);overflow:auto}
.wep{position:relative;display:flex;align-items:center;justify-content:center;height:34px;flex:none;border-radius:10px;color:var(--ink2);text-decoration:none;font-variant-numeric:tabular-nums;font-weight:500}
.wep:hover{background:var(--hover)}.wep[aria-current]{background:var(--soft);color:var(--accent);font-weight:650}
.wep .wdot{position:absolute;right:4px;top:6px;width:5px;height:5px;margin:0}
.wpane{flex:1;min-width:0}
.wdefaults{display:flex;align-items:baseline;flex-wrap:wrap;gap:6px 18px;margin-bottom:12px;padding:9px 12px;border-radius:10px;background:var(--hover);color:var(--ink2);font-size:12px}
.wdefaults>b{font-weight:600;color:var(--ink)}.wdefaults dl{display:flex;flex-wrap:wrap;gap:4px 16px;margin:0}
.wdefaults dl>div{display:flex;gap:5px}.wdefaults dd{margin:0;color:var(--ink)}
.wnote{color:var(--ink2);margin:24px 0}.wnote.bad{color:var(--danger);margin:0 0 12px}
.vc{display:grid;grid-template-columns:minmax(0,1fr) 220px 360px;min-height:160px;margin-bottom:12px;border:.5px solid var(--rim);border-radius:14px;background:var(--card);box-shadow:var(--shadow);overflow:hidden}
.vc-preview{min-height:322px}
.vc.bad{border-color:color-mix(in srgb,var(--danger) 45%,transparent)}
.vc:target{border-color:var(--accent);scroll-margin-block-start:12px}
.vm{position:relative;min-width:0;min-height:0;padding:14px 16px;display:flex;flex-direction:column}.vm+.vm{border-left:.5px solid var(--line)}
.vh{display:flex;align-items:baseline;gap:4px 10px;flex-wrap:wrap;flex:none}.vh h2{margin:0;font-size:17px;line-height:24px;font-weight:650;font-variant-numeric:tabular-nums}.vh span{color:var(--ink2);font-size:12px}.vh b{color:var(--ink);font-weight:550}
.vh .vready{color:var(--green)}
.vp{display:block;flex:1;min-height:0;overflow:auto;margin:8px -8px 0;padding:4px 8px;border:0;border-radius:9px;background:none;font:inherit;font-size:13px;line-height:24px;color:inherit;text-align:left;white-space:pre-wrap;overflow-wrap:anywhere}
button.vp{display:flex;align-items:flex-start;cursor:pointer}button.vp:hover{background:var(--hover)}
.vp-content{width:100%;min-width:0}
.vpedit{float:right;margin:2px 0 4px 10px;padding:2px 8px;border-radius:6px;background:var(--soft);color:var(--accent);font-size:12px;line-height:18px;font-weight:550;white-space:nowrap}
.vc-preview .vp{max-height:200px}
.vc:not(.vc-preview) .vp{max-height:96px;flex:0 1 auto}
.vc:not(.vc-preview) .vline{height:auto;max-height:36px}
.wref{display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 7px 0 2px;margin:0 2px;border-radius:6px;background:var(--soft);color:var(--accent);font-weight:550;vertical-align:1px;line-height:22px;white-space:nowrap}
.wref img,.wref i{width:18px;height:18px;border-radius:4px;display:block;object-fit:cover;background:var(--hover)}
.vline{flex:none;height:36px;margin-top:8px;padding:0 0 0 10px;border-left:2px solid var(--line2);color:var(--ink2);font-size:12px;line-height:18px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}.vline.none{color:var(--ink3)}
.ved{margin:auto;width:min(620px,calc(100vw - 32px));height:min(320px,calc(100dvh - 32px));display:none;flex-direction:column;gap:8px;padding:14px 16px;border:.5px solid var(--rim);border-radius:14px;background:var(--card);color:var(--ink);box-shadow:0 20px 60px -10px rgba(0,0,0,.35)}
.ved:popover-open{display:flex}.ved::backdrop{background:rgba(20,20,20,.12)}
@supports (anchor-name:--a){.vc-preview .ved{margin:0;inset:auto;top:anchor(top);left:anchor(left);width:anchor-size(width);height:anchor-size(height);border-radius:14px 0 0 14px}}
.ved textarea{flex:1;min-height:72px;resize:none;border:.5px solid var(--line2);border-radius:9px;padding:8px;font:inherit;line-height:22px;background:var(--main);color:var(--ink)}
.ved:has(.vedrecover:not([hidden])){inset:0;margin:auto;width:min(620px,calc(100vw - 32px));height:min(510px,calc(100dvh - 32px));border-radius:14px;overflow:auto}
.vedrecover,.wedit-feedback{padding:8px 12px;border-radius:9px;background:var(--soft);color:var(--ink)}
.vedrecover p,.wedit-feedback{margin:0}.vedrecover details{margin:6px 0}.vedrecover summary{cursor:pointer}
.vedrecover pre{margin:6px 0;max-height:108px;overflow:auto;font:inherit;white-space:pre-wrap;overflow-wrap:anywhere}
.vedactions{display:flex;gap:8px;flex-wrap:wrap}
.vedstatus{margin:0;color:var(--ink2);font-size:12px}.vedstatus:empty{display:none}
.wedit-feedback{margin-top:8px}.wedit-feedback.bad{color:var(--danger);background:color-mix(in srgb,var(--danger) 9%,transparent)}
.vedrow{display:flex;gap:8px;align-items:center}.vedrow input{height:30px;border:.5px solid var(--line2);border-radius:8px;padding:0 8px;font:inherit;background:var(--main);color:var(--ink);min-width:0}
.vedrow input[name=line]{flex:1}.vedrow input[name=seconds]{width:72px}
.vv{flex-direction:row;align-items:center;justify-content:center;gap:6px;padding:14px 10px}
.vc:not(.vc-preview) .vv{flex-direction:column;align-items:stretch}
.vstatus{display:grid;align-content:center;gap:6px;min-height:56px;padding:10px 12px;border-radius:10px;background:var(--hover);font-size:12px;line-height:18px}
.vstatus-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;font-variant-numeric:tabular-nums}
.vstatus b{font-weight:600}.vstatus small{color:var(--ink2);font-size:12px;overflow-wrap:anywhere;white-space:pre-wrap}
.vstatus.s-bad{background:color-mix(in srgb,var(--danger) 7%,var(--card))}
.vstatus progress{width:100%;height:6px;accent-color:var(--accent)}
.vbox{position:relative;width:146px;height:260px;border-radius:12px;overflow:hidden;background:#0d0d0f;flex:none}
.vbox video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;background:#0d0d0f}
.vlen{position:absolute;right:6px;bottom:6px;padding:0 5px;border-radius:5px;background:rgba(0,0,0,.5);color:#fff;font-size:11px;line-height:16px;pointer-events:none}
.vbox video+.vlen{bottom:40px}
.vst{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;color:rgba(255,255,255,.88);font-size:12px;text-align:center;padding:12px}
.vst b{font-weight:600;font-size:13px}
a.vgo{color:rgba(255,255,255,.88);text-decoration:none}a.vgo:hover{background:rgba(255,255,255,.06)}
.vplay{width:40px;height:40px;border-radius:50%;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center}.vplay::after{content:"";border-left:12px solid #fff;border-top:7px solid transparent;border-bottom:7px solid transparent;margin-left:3px}
.vst small{color:rgba(255,255,255,.65);font-size:11px;line-height:16px}
.vtakes{display:flex;flex-direction:column;gap:6px;width:40px;height:260px;padding:3px;overflow:auto;flex:none;scrollbar-width:none}.vtakes form{margin:0;display:contents}
.vc:not(.vc-preview) .vtakes{flex-direction:row;width:auto;height:auto;overflow-x:auto}
.vtake{position:relative;display:block;width:34px;height:52px;flex:none;border-radius:7px;border:0;padding:0;overflow:hidden;background:#222;opacity:.6;outline:1.5px solid transparent;outline-offset:1px;cursor:default}
.vc:not(.vc-preview) .vtake{height:28px}
.vc:not(.vc-preview) .vtake:not(:has(video)){background:var(--hover);opacity:1}
.vc:not(.vc-preview) .vtake:not(:has(video)) span{color:var(--ink);text-shadow:none}
button.vtake{cursor:pointer}button.vtake:hover{opacity:.9}.vtake[aria-current]{opacity:1;outline-color:var(--accent)}
.vtake video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;pointer-events:none}
.vtake span{position:absolute;left:3px;bottom:2px;color:#fff;font-size:10px;font-weight:600;text-shadow:0 1px 2px rgba(0,0,0,.8)}
.vmark{position:absolute;right:3px;top:3px;width:6px;height:6px;border-radius:50%}.vmark.s-run{background:var(--accent)}.vmark.s-bad{background:var(--danger)}.vmark.s-warn{background:var(--warn)}
.vr{gap:12px}
.vparams,.voverrides{display:flex;align-items:center;flex-wrap:wrap;gap:6px;font-size:12px;color:var(--ink2)}
.vparam,.voverrides>span{display:flex;gap:5px;padding:4px 8px;border-radius:6px;background:var(--hover);overflow-wrap:anywhere;min-width:0}
.voverrides>span{background:var(--soft)}.vparams b{color:var(--ink);font-weight:550}
.mats{flex:1;min-height:0;display:flex;gap:10px;overflow-x:auto;overflow-y:hidden;align-items:flex-start}
.mat{display:flex;flex-direction:column;gap:3px;width:62px;flex:none;font-size:11px;line-height:14px;color:var(--ink2)}
.mat i{position:relative;display:block;width:62px;height:82px;border-radius:9px;overflow:hidden;background:var(--hover)}.mat i img{width:100%;height:100%;object-fit:cover;display:block}
.mat i em{position:absolute;right:4px;top:4px;padding:0 4px;border-radius:4px;background:rgba(122,77,216,.88);color:#fff;font-size:9px;line-height:14px;font-style:normal}
.mat b{color:var(--ink);font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.vr .acts{flex:none;display:flex;gap:8px;align-items:center;height:30px;margin-top:auto}
.wb .btn.sm{height:28px;padding:0 11px;font-size:12px;text-decoration:none}.wb .btn.go{background:var(--accent);color:#fff}.wb .btn.go:hover{filter:brightness(1.06)}
.wcost{color:var(--ink2);font-size:12px;margin-right:auto;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.wtag{font-size:11px;line-height:16px;padding:0 6px;border-radius:4px;background:var(--tag);color:var(--ink2);white-space:nowrap;font-weight:500}.wtag.jb{background:var(--jbsoft);color:var(--jb)}.wtag.us{background:var(--soft);color:var(--accent)}
.s-ok{color:var(--green)}.s-run{color:var(--accent)}.s-bad{color:var(--danger)}.s-warn{color:var(--warn)}.wmiss{color:var(--warn)}
.wjfilters{gap:8px 12px;margin:0 0 12px}
.wjfilters label{display:inline-flex;align-items:center;gap:6px;color:var(--ink2)}
.wtable a.wjump{display:inline-flex;align-items:center;gap:4px;min-height:26px;margin-inline-start:6px;padding:0 7px;border-radius:6px;background:var(--hover);color:var(--ink)}
.wtable a.wjump:hover{background:var(--soft);color:var(--accent)}
.wscroll{overflow-x:auto}
.wa-list{display:grid;gap:10px}
.wa-list h2,.wa-group h3{margin:0;font-size:14px;font-weight:600}
.wa-group h3,.wa-group p{margin:0;padding:10px 14px}
.wa-shot{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:14px;align-items:center;border-top:.5px solid var(--line);padding:9px 14px;color:var(--ink);text-decoration:none}
.wa-shot:hover,.wa-shot:focus-visible{background:var(--hover)}
.wa-shot>b{font-weight:550;white-space:nowrap}.wa-shot>span{color:var(--ink2);overflow-wrap:anywhere}.wa-action{white-space:nowrap}.wa-action span{margin-inline-start:4px}
.wa-pages{justify-content:center}
.wtable{width:100%;border-collapse:separate;border-spacing:0;border:.5px solid var(--rim);border-radius:12px;overflow:hidden;background:var(--card)}
.wtable th,.wtable td{text-align:left;padding:9px 12px;border-bottom:.5px solid var(--line);white-space:nowrap}
.wtable th{font-weight:500;color:var(--ink2);font-size:12px;background:var(--hover)}.wtable tr:last-child td{border-bottom:0}
.wtable tr:target td{background:var(--soft)}
.wjstate small{display:block;max-width:220px;color:var(--ink2);line-height:16px;white-space:normal;overflow-wrap:anywhere}
.wtable .num{text-align:right;font-variant-numeric:tabular-nums}.wtable a{color:var(--accent);text-decoration:none}.wtable a.wjb{color:var(--jb)}
.wkinds{margin:0 0 14px}
.wgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:14px}
.was{border:.5px solid var(--rim);border-radius:12px;background:var(--card);box-shadow:var(--shadow);overflow:hidden}
.was img,.was .wempty{display:block;width:100%;aspect-ratio:3/4;object-fit:cover;background:var(--hover)}
.was div{display:flex;align-items:center;gap:6px;padding:8px 10px}.was b{font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.was div>span:last-child{color:var(--ink2);font-size:12px;margin-left:auto;white-space:nowrap}
.was-version{display:block;padding:0 10px 10px;font-size:12px}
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
.wconfirm{width:360px;max-width:calc(100vw - 32px);border-radius:16px;background:var(--card);border:.5px solid var(--rim);box-shadow:0 20px 60px -10px rgba(0,0,0,.35);padding:18px}
.wconfirm h3{margin:0 0 12px;font-size:15px}.wconfirm dl{display:grid;grid-template-columns:56px 1fr;gap:8px 12px;margin:0 0 14px}.wconfirm dt{color:var(--ink2)}.wconfirm dd{margin:0}
.wconfirm .amt{font-size:22px;line-height:28px;font-weight:650;font-variant-numeric:tabular-nums}
.wconfirm .acts{display:flex;gap:8px;justify-content:flex-end}.wconfirm form{margin:0}
.wwhy{margin:0 0 14px;padding:8px 10px;border-radius:9px;background:color-mix(in srgb,var(--danger) 9%,transparent);color:var(--danger);font-size:12px;line-height:18px}
@media (prefers-reduced-motion:reduce){.wdr,.wdr:target{transition:none}}
@media (max-width:1100px){.vc{grid-template-columns:minmax(0,1fr) 200px}.vr{grid-column:1/-1;border-left:0;border-top:.5px solid var(--line)}.vm+.vm.vr{border-left:0}}`;
