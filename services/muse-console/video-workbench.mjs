/**
 * Data of the project 工作台 (video workbench): the gateway's video projects, episodes, shots and clips
 * (`/api/muse/video-projects/*`), the video quote and submit of the generation relay (`/api/muse/gen/video`), and the
 * viewer's own money left (`/api/muse/credit/me`). Every call carries the viewer's OWN session cookie, so the gateway
 * decides what this viewer may read or change; the console keeps no copy of the records. Writes send the site's public
 * origin, which the gateway checks on every write.
 *
 * Asset previews come from the asset cards Muse sends the console (asset-cards.mjs): a shot names its assets by name and
 * version, and the card of the same drama gives each version's picture and whether it is in the 剧变 asset library.
 */
import {jsonCaller,cookieHeader,SourceError} from './sources.mjs';

const ID={project:/^pj_[0-9a-f]{16}$/,episode:/^ep_[0-9a-f]{16}$/,shot:/^sh_[0-9a-f]{16}$/,clip:/^cl_[0-9a-f]{16}$/,job:/^gj_[0-9a-f]{8,64}$/};
const REQUEST=/^[A-Za-z0-9_-]{1,64}$/;
const MAX_EPISODE_SHOTS=500;
const ATTENTION_PAGE_SIZE=4;
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const need=(value,kind)=>{if(typeof value!=='string'||!ID[kind].test(value))throw new SourceError('invalid');return value;};
/** Clip states that are still being made. */
export const MAKING=Object.freeze(['queued','running','uncertain']);

/**
 * Video project reader and writer over the gateway.
 * @param {{origin:string,cookieName:string,fetch?:typeof fetch,timeoutMs?:number}} options Loopback gateway origin, cookie name and test seams.
 * @returns {{projects:Function,project:Function,episode:Function,clips:Function,clip:Function,media:Function,updateShot:Function,choose:Function,quote:Function,submit:Function,me:Function,job:Function}}
 *  Calls taking the viewer's bare cookie value; refusals throw `SourceError` whose `reason` is the gateway's own Chinese sentence when it gave one.
 */
export function createVideoProjectsSource({origin,cookieName,fetch:request=globalThis.fetch,timeoutMs=10_000}){
 const call=jsonCaller({origin,fetch:request,timeoutMs});
 const get=(cookie,path)=>call('GET','/api/muse/video-projects/'+path,{cookie:cookieHeader(cookieName,cookie),reason:true});
 const write=(cookie,method,path,body,publicOrigin,accept=[200])=>call(method,path,{cookie:cookieHeader(cookieName,cookie),body,headers:{origin:publicOrigin},accept,reason:true});
 const object=value=>{if(!plain(value))throw new SourceError('bad_response',200);return value;};
 return {
  /**
   * Projects the viewer may read.
   * @param {string} cookie Viewer's session cookie value.
   * @returns {Promise<object[]>} Projects `{id, owner, name, ratio, defaults, members, rev, updated_at}`, newest change first.
   */
  async projects(cookie){const body=object(await get(cookie,'projects'));if(!Array.isArray(body.projects))throw new SourceError('bad_response',200);return body.projects.filter(plain);},
  /**
   * One project with its episodes summarised (`shots`, `done`, `making`, `failed`, `seconds`).
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} id Project id (`pj_…`).
   * @returns {Promise<object>} Project.
   */
  async project(cookie,id){return object(await get(cookie,'projects/'+need(id,'project')));},
  /**
   * One episode with its shots in order, each with `chosen` and `latest` clip summaries.
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} id Episode id (`ep_…`).
   * @returns {Promise<object>} Episode.
   */
  async episode(cookie,id){
   const path='episodes/'+need(id,'episode');
   let page;
   try{page=object(await get(cookie,path+'/shots'));}
   catch(error){
    if(error?.upstream!==404||error.reason!=='没有这个地址')throw error;
    const legacy=object(await get(cookie,path));
    if(!Array.isArray(legacy.shots))throw new SourceError('bad_response',200);
    return legacy;
   }
   const shots=[],seen=new Set(),number=page.number;
   for(;;){
    const cursor=page.next_cursor;
    if(page.episode_id!==id||!Number.isSafeInteger(number)||number<1||page.number!==number||
     !Array.isArray(page.shots)||page.shots.length>8||!page.shots.every(plain)||shots.length+page.shots.length>MAX_EPISODE_SHOTS)
     throw new SourceError('bad_response',200);
    shots.push(...page.shots);
    if(cursor===null)return {id,number,shots};
    if(typeof cursor!=='string'||cursor.length>80||seen.has(cursor)||!page.shots.length)throw new SourceError('bad_response',200);
    seen.add(cursor);
    page=object(await get(cookie,path+'/shots?'+new URLSearchParams({cursor})));
   }
  },
  /**
   * Clips with their full trace, newest first.
   * @param {string} cookie Viewer's session cookie value.
   * @param {{project?:string,episode?:string}} where One project or one episode.
   * @returns {Promise<object[]>} Clips.
   */
  async clips(cookie,{project,episode}){
   const query=episode?'episode='+need(episode,'episode'):'project='+need(project,'project');
   const body=object(await get(cookie,'clips?'+query+'&limit='+(episode?200:300)));
   if(!Array.isArray(body.clips))throw new SourceError('bad_response',200);
   return body.clips.filter(plain);
  },
  /**
   * One clip with its trace.
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} id Clip id.
   * @returns {Promise<object>} Clip.
   */
  async clip(cookie,id){return object(await get(cookie,'clips/'+need(id,'clip')));},
  /**
   * Where a clip's video is: a signed one-hour https link (ours, or a 剧变 clip while 剧变 gives one), else the 剧变 task ids.
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} id Clip id.
   * @returns {Promise<{url:string}|{jubian:object}>} Link or ids.
   */
  async media(cookie,id){
   const body=object(await get(cookie,'clips/'+need(id,'clip')+'/media'));
   if(typeof body.url==='string'){let url;try{url=new URL(body.url);}catch{throw new SourceError('bad_response',200);}if(url.protocol!=='https:')throw new SourceError('bad_response',200);return {url:url.href};}
   if(plain(body.jubian))return {jubian:body.jubian};
   throw new SourceError('bad_response',200);
  },
  /**
   * Change a shot; a stale `rev` is refused with `conflict`.
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} id Shot id.
   * @param {number} rev The shot's `rev` as read.
   * @param {{prompt?:string,line?:string|null,seconds?:number,assets?:object[]}} fields Fields to change.
   * @param {{origin:string}} context The site's public origin.
   * @returns {Promise<object>} The changed shot.
   */
  async updateShot(cookie,id,rev,fields,{origin:publicOrigin}){
   if(!Number.isSafeInteger(rev)||rev<1)throw new SourceError('invalid');
   return object(await write(cookie,'PATCH','/api/muse/video-projects/shots/'+need(id,'shot'),{rev,...fields},publicOrigin));
  },
  /**
   * Make a finished clip the one a shot uses.
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} shot Shot id.
   * @param {string} clip Clip id.
   * @param {{origin:string}} context The site's public origin.
   * @returns {Promise<object>} The changed shot.
   */
  async choose(cookie,shot,clip,{origin:publicOrigin}){
   return object(await write(cookie,'POST','/api/muse/video-projects/shots/'+need(shot,'shot')+'/choose',{clip_id:need(clip,'clip')},publicOrigin));
  },
  /**
   * The price of one video job, nothing held.
   * @param {string} cookie Viewer's session cookie value.
   * @param {object} job Video job fields (`model`, `prompt`, `duration_sec`, `resolution`, `ratio`, `audio`, `refs`, `clip`).
   * @param {{origin:string}} context The site's public origin.
   * @returns {Promise<{fen:number|null,basis:string,model:string}>} Quote.
   */
  async quote(cookie,job,{origin:publicOrigin}){
   const quote=object(await write(cookie,'POST','/api/muse/gen/video/quote',job,publicOrigin));
   if(quote.fen!==null&&(!Number.isSafeInteger(quote.fen)||quote.fen<0))throw new SourceError('bad_response',200);
   return quote;
  },
  /**
   * Submit one video job; the gateway holds its quote first, and the same `request_id` never makes a second job.
   * @param {string} cookie Viewer's session cookie value.
   * @param {object} job Confirmed video job with `request_id`, `carded: true` and `expected_quote_fen`.
   * @param {{origin:string}} context The site's public origin.
   * @returns {Promise<{job_id:string,state:string}>} The accepted job.
   */
  async submit(cookie,job,{origin:publicOrigin}){
   if(typeof job?.request_id!=='string'||!REQUEST.test(job.request_id))throw new SourceError('invalid');
   const body=object(await write(cookie,'POST','/api/muse/gen/video',job,publicOrigin,[200,202]));
   if(typeof body.job_id!=='string'||!ID.job.test(body.job_id))throw new SourceError('bad_response',200);
   return body;
  },
  /**
   * The viewer's own money: `total_fen`, `left_fen` and the ledger mode.
   * @param {string} cookie Viewer's session cookie value.
   * @returns {Promise<{total_fen:number,left_fen:number,mode:string}>} Own wallet.
   */
  async me(cookie){return object(await call('GET','/api/muse/credit/me',{cookie:cookieHeader(cookieName,cookie)}));},
  /**
   * One generation job the viewer may read, for its progress.
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} id Job id (`gj_…`).
   * @returns {Promise<{state:string,progress?:number}>} Job.
   */
  async job(cookie,id){return object(await call('GET','/api/muse/gen/jobs/'+need(id,'job'),{cookie:cookieHeader(cookieName,cookie)}));},
 };
}

/**
 * The video project a console project (a drama title) shows: the viewer's own of that name, else the newest one the viewer
 * may read, else the one whose 剧变 script id matches.
 * @param {object[]} projects Projects from `projects()`.
 * @param {{name:string,viewer:string,jubianScriptId?:number|null}} want Drama title, viewer account and the drama's 剧变 script id when known.
 * @returns {object|null} The project, or null when there is none.
 */
export function pickProject(projects,{name,viewer,jubianScriptId=null}){
 const named=projects.filter(project=>project.name===name);
 return named.find(project=>project.owner===viewer)??named[0]??(Number.isSafeInteger(jubianScriptId)?projects.find(project=>project.jubian_script_id===jubianScriptId):null)??null;
}

async function readWorkbenchProject({source,cookie,name,viewer}){
 const found=pickProject(await source.projects(cookie),{name,viewer});
 return found?source.project(cookie,found.id):null;
}

const pendingEpisodes=project=>(project.episodes??[]).filter(episode=>episode.failed>0).sort((a,b)=>a.number-b.number);

/**
 * Count shots whose latest task failed and have no chosen finished clip, from the gateway episode summaries.
 * @param {{source:ReturnType<typeof createVideoProjectsSource>|null,cookie:string,name:string,viewer:string}} input Viewer-scoped source and console project.
 * @returns {Promise<{shots:number,episodes:number}|null>} Pending totals, or null if the video project is unavailable.
 */
export async function workbenchAttentionSummary(input){
 const project=input.source?await quiet(readWorkbenchProject(input)):null;
 if(!project)return null;
 const episodes=pendingEpisodes(project);
 return {shots:episodes.reduce((sum,episode)=>sum+episode.failed,0),episodes:episodes.length};
}

const pendingShots=episode=>episode.shots.flatMap((shot,index)=>
 shot.latest?.state==='failed'&&shot.chosen?.state!=='done'&&ID.shot.test(shot.id)
  ?[{id:shot.id,number:index+1,reason:shot.latest.reason}]:[]);

async function attentionData({source,cookie,project,page,after}){
 const episodes=pendingEpisodes(project);
 const pages=Math.max(1,Math.ceil(episodes.length/ATTENTION_PAGE_SIZE));
 const current=Math.min(page,pages);
 if(after){
  const remaining=episodes.filter(episode=>episode.number>=after.episode);
  for(const summary of remaining.slice(0,ATTENTION_PAGE_SIZE)){
   const detail=await quiet(source.episode(cookie,summary.id));
   if(!detail)return {page:current,unavailable:summary.number};
   const position=summary.number===after.episode?detail.shots.findIndex(shot=>shot.id===after.shot)+1:0;
   const next=pendingShots(detail).find(shot=>shot.number>position);
   if(next){
    const page=Math.floor(episodes.indexOf(summary)/ATTENTION_PAGE_SIZE)+1;
    return {next:{episode:summary.number,shot:next.id,page}};
   }
  }
  return {page:current,continueAt:remaining[ATTENTION_PAGE_SIZE]?.number??null};
 }
 const shown=episodes.slice((current-1)*ATTENTION_PAGE_SIZE,current*ATTENTION_PAGE_SIZE);
 const groups=await Promise.all(shown.map(async summary=>{
  const detail=await quiet(source.episode(cookie,summary.id));
  return {episode:summary.number,shots:detail?pendingShots(detail):null};
 }));
 return {page:current,pages,groups};
}

/**
 * Versions of each shot: the clips that cover it, oldest first, numbered from 1.
 * @param {object[]} clips Clips of one episode, any order.
 * @returns {Map<string,Array<object&{n:number}>>} Shot id → its clips with their version number.
 */
export function versionsByShot(clips){
 const out=new Map();
 for(const clip of [...clips].sort((a,b)=>a.created_at-b.created_at||String(a.id).localeCompare(String(b.id))))
  for(const shot of Array.isArray(clip.shots)?clip.shots:[]){const list=out.get(shot)??[];list.push({...clip,n:list.length+1});out.set(shot,list);}
 return out;
}

/**
 * Picture and 剧变 mark of each asset a drama's cards know, by asset name: the card of the project's owner first, then the
 * newest card the viewer may see.
 * @param {Array<{account:string,items:object[]}>} cards Asset cards of the drama, newest first (`assetCardsOf`).
 * @param {string|null} owner The video project's owner.
 * @returns {Map<string,{id:string,name:string,category:string,picked:number|null,versions:object[],account:string}>} Asset name → card item and the account whose card supplied it.
 */
export function assetsByName(cards,owner){
 const ordered=[...cards.filter(card=>card.account===owner),...cards.filter(card=>card.account!==owner)],out=new Map();
 for(const card of ordered)for(const item of card.items??[])if(!out.has(item.name))out.set(item.name,{...item,account:card.account});
 return out;
}

/**
 * The version of an asset a shot uses: the version it names when that one is made, else the version in use on the card.
 * @param {object|undefined} item Card item.
 * @param {number|null|undefined} version Version the shot names.
 * @returns {{n:number,ref:string|null,jubian:boolean}|null} Version number, picture reference and whether it is in the 剧变 asset library; null when the card has no made version.
 */
export function assetVersion(item,version){
 const made=(item?.versions??[]).filter(entry=>entry.state==='done');
 const shown=made.find(entry=>entry.n===version)??made.find(entry=>entry.n===item?.picked)??made.at(-1);
 return shown?{n:shown.n,ref:shown.ref??null,jubian:shown.jubian?.state==='done'}:null;
}

/**
 * Duration sent to the video gateway, in whole seconds from 4 to 15.
 * @param {number|null|undefined} configured Duration from the shot settings or project defaults.
 * @param {number|null|undefined} storyboard Duration of the storyboard shot.
 * @returns {number} Configured duration or storyboard duration rounded up and limited to the accepted range.
 */
export function videoDuration(configured,storyboard){
 return Math.min(15,Math.max(4,Math.ceil(configured??storyboard??4)));
}

/**
 * Fields of the video job that (re)makes one shot, from its prompt, the asset pictures it names, and its parameters over the project's
 * defaults; its clip is recorded as asked for in the console.
 * @param {{project:object,episode:object,shot:object,refs:string[],replaces?:string|null}} input Project, episode, shot, the gateway result references of its asset pictures, and the clip it replaces.
 * @returns {object} Body for the quote and submit calls, without `request_id`.
 */
export function videoJob({project,episode,shot,refs,replaces=null}){
 const params={...project.defaults??{},...shot.params??{}};
 const seconds=videoDuration(params.seconds,shot.seconds);
 return {model:params.model,prompt:shot.prompt,duration_sec:seconds,...params.resolution?{resolution:params.resolution}:{},ratio:params.ratio??project.ratio??'9:16',
  audio:params.audio??true,...refs.length?{refs:refs.slice(0,9)}:{},project:project.name.slice(0,40),episode:episode.number,carded:true,
  clip:{project_id:project.id,episode_id:episode.id,shot_ids:[shot.id],...replaces?{replaces}:{},via:'console'}};
}

const quiet=async promise=>{try{return await promise;}catch(error){if(error?.name!=='SourceError')throw error;return undefined;}};
/** The sentence a page shows when the video records cannot be read. */
const unreadable=error=>{
 if(error?.upstream===404&&error.detail==='not_found')return '视频项目还没开';
 if(error?.upstream===409&&error.detail==='stale')return '这一集刚改过，请重新读取镜头';
 return '视频项目暂时读不到，请稍后再试';
};

/**
 * Everything one workbench view shows, read with the viewer's own sign-in.
 * @param {{source:ReturnType<typeof createVideoProjectsSource>,cookie:string,viewer:string,name:string,tab:'assets'|'video'|'jobs'|'attention',episode?:number|null,jobState?:string,jobSource?:string,attentionPage?:number,attentionAfter?:{episode:number,shot:string|null}|null,confirm?:string|null,cards:Array<{account:string,items:object[]}>,sign:(refs:string[],size:'thumb'|'full')=>Promise<Map<string,{url:string}>>,origin:string,saveConfirmation:(terms:object)=>string,money?:boolean}} input
 *  Gateway source, viewer identity, current view and filters, asset cards, link signer, public origin, a confirmation writer returning the request id, and whether to read the wallet.
 * @returns {Promise<object>} Fields for `workbenchBody` besides `base`, `csrf`, `why`, `kind`, `nameOf` and `now`.
 */
export async function workbenchData({source,cookie,viewer,name,tab,episode:number=null,jobState='',jobSource='',attentionPage=1,attentionAfter=null,confirm=null,cards,sign,origin,saveConfirmation,money=true}){
 const out={name,tab,viewer,project:null,episode:null,clips:[],assets:new Map(),thumbs:new Map(),fulls:new Map(),me:null,confirm:null,error:null,cards:[],jobs:{clips:[],places:new Map(),byId:new Map(),total:0,filters:{episode:number,state:jobState,source:jobSource}}};
 const items=cards.flatMap(card=>card.items??[]);
 out.me=source&&money?await quiet(source.me(cookie))??null:null;
 if(tab==='assets'){
  out.cards=[...assetsByName(cards,viewer).values()];
  const refs=out.cards.map(item=>assetVersion(item,null)?.ref).filter(Boolean);
  [out.thumbs,out.fulls]=await Promise.all([sign(refs,'thumb'),sign(refs,'full')]);
  return out;
 }
 if(!source){out.error='视频项目还没开';return out;}
 let full;
 try{
  full=await readWorkbenchProject({source,cookie,name,viewer});
  if(!full)return out;
 }catch(error){if(error?.name!=='SourceError')throw error;out.error=unreadable(error);return out;}
 out.project=full;out.assets=assetsByName(cards,full.owner);
 if(tab==='attention'){
  out.attention=await attentionData({source,cookie,project:full,page:attentionPage,after:attentionAfter});
  return out;
 }
 const episodes=full.episodes??[];
 if(tab==='jobs'){
  const selected=episodes.find(item=>item.number===number);
  let all=[];
  try{
   if(selected)all=await source.clips(cookie,{episode:selected.id});
   else if(number===null)all=await source.clips(cookie,{project:full.id});
  }catch(error){if(error?.name!=='SourceError')throw error;out.error=unreadable(error);return out;}
  const numbers=new Map(episodes.map(item=>[item.id,item.number]));
  out.jobs.total=all.length;
  out.jobs.clips=all.filter(clip=>(number===null||numbers.get(clip.episode_id)===number)&&
   (!jobState||clip.state===jobState)&&(!jobSource||clip.entrance===jobSource));
  const wanted=[...new Set(out.jobs.clips.filter(clip=>clip.shots?.length).map(clip=>clip.episode_id))].filter(id=>numbers.has(id)).slice(0,12);
  const read=new Map((await Promise.all(wanted.map(async id=>[id,await quiet(source.episode(cookie,id))]))).filter(([,value])=>value));
  const shotIndexes=new Map([...read].map(([id,episode])=>[id,new Map(episode.shots.map((shot,index)=>[shot.id,{id:shot.id,number:index+1,latest:shot.latest}]))]));
  const versions=versionsByShot(all);
  for(const list of versions.values())for(const clip of list)if(!out.jobs.byId.has(clip.id))out.jobs.byId.set(clip.id,clip);
  for(const clip of out.jobs.clips){
   const indexes=shotIndexes.get(clip.episode_id);
   const places=(clip.shots??[]).map(id=>indexes?.get(id)).filter(Boolean).sort((a,b)=>a.number-b.number);
   const first=places[0],last=places.at(-1);
   out.jobs.places.set(clip.id,{episode:numbers.get(clip.episode_id)??null,shot:first?.id??null,
    span:first?(first===last?String(first.number):first.number+'–'+last.number):null,
    unmatched:!clip.shots?.length||!!indexes&&!first,n:out.jobs.byId.get(clip.id)?.n??null,
    canRetry:clip.shots?.length===1&&first?.latest?.id===clip.id&&first.latest.state==='failed'});
  }
  out.jobs.jubianProject=full.jubian_script_id??null;
  const refs=out.jobs.clips.flatMap(clip=>(clip.assets??[]).map(item=>assetVersion(out.assets.get(item.asset),item.version)?.ref)).filter(Boolean);
  out.thumbs=await sign(refs,'thumb');
  return out;
 }
 const summary=episodes.find(item=>item.number===number)??episodes[0];
 if(!summary)return out;
 try{[out.episode,out.clips]=await Promise.all([source.episode(cookie,summary.id),source.clips(cookie,{episode:summary.id})]);}
 catch(error){if(error?.name!=='SourceError')throw error;out.error=unreadable(error);out.episode=null;out.clips=[];return out;}
 // How far our running clips are, from their generation jobs; a job the viewer may not read shows no percentage.
 const running=out.clips.filter(clip=>clip.entrance==='ours'&&clip.state==='running'&&clip.job_id).slice(0,12);
 const progress=await Promise.all(running.map(clip=>quiet(source.job(cookie,clip.job_id))));
 running.forEach((clip,index)=>{const value=progress[index]?.progress;if(Number.isFinite(value))clip.progress=Math.max(0,Math.min(100,value));});
 const refs=[...out.episode.shots.flatMap(shot=>shot.assets??[]),...out.clips.flatMap(clip=>clip.assets??[])].map(item=>assetVersion(out.assets.get(item.asset),item.version)?.ref).filter(Boolean);
 out.thumbs=await sign(refs,'thumb');
 const shot=confirm&&out.episode.shots.find(item=>item.id===confirm);
 if(shot&&(full.owner===viewer||(full.members??[]).includes(viewer))){
  const job=videoJob({project:full,episode:out.episode,shot,refs:shotRefs(shot,out.assets),replaces:shot.chosen_clip??shot.latest?.id??null});
  out.confirm={shot:shot.id,seconds:job.duration_sec,job};
  try{
   const quote=await source.quote(cookie,job,{origin});
   out.confirm.quote=quote;
   out.confirm.requestId=saveConfirmation({name,episode:out.episode.number,shot:shot.id,rev:shot.rev,job,quoteFen:quote.fen});
  }
  catch(error){if(error?.name!=='SourceError')throw error;out.confirm.why=error.reason??'报不了价，请稍后再试';}
 }
 return out;
}

/**
 * Result references of the asset pictures a shot names, in its order, once each.
 * @param {object} shot Shot with `assets`.
 * @param {Map<string,object>} assets Card items by asset name.
 * @returns {string[]} References (`go_…`).
 */
export function shotRefs(shot,assets){return [...new Set((shot.assets??[]).map(item=>assetVersion(assets.get(item.asset),item.version)?.ref).filter(Boolean))];}
