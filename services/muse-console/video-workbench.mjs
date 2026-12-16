/**
 * Data of the project 工作台 (video workbench): the gateway's video projects, episodes, shots and clips
 * (`/api/muse/video-projects/*`), the video quote and submit of the generation relay (`/api/muse/gen/video`), and the
 * viewer's own money left (`/api/muse/credit/me`). Every call carries the viewer's OWN session cookie, so the gateway
 * decides what this viewer may read or change; the console keeps no copy of the records. Writes send the site's public
 * origin, which the gateway checks on every write.
 *
 * Editable shots resolve pictures from the visible asset cards. A submitted clip keeps its resolved versions and picture
 * references; historical previews sign those saved references for the viewer without consulting current card selections.
 */
import {providerObservation} from './generation-observation-reader.mjs';
import {jsonCaller,cookieHeader,SourceError} from './sources.mjs';

const ID={project:/^pj_[0-9a-f]{16}$/,episode:/^ep_[0-9a-f]{16}$/,shot:/^sh_[0-9a-f]{16}$/,clip:/^cl_[0-9a-f]{16}$/,job:/^gj_[0-9a-f]{8,64}$/};
const REGISTERED_JOB=/^gj_[0-9a-f]{24}$/;
const REQUEST=/^[A-Za-z0-9_-]{1,64}$/;
const MAX_EPISODE_SHOTS=500;
// Two active pages refresh 30 times a minute together. Leave room in the viewer's 120 job reads for other tools.
const PROGRESS_READS=3;
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const originalFacts=jobs=>jobs.filter(job=>[...MAKING,'done','failed','canceled'].includes(job.state)).map(job=>({job_id:job.job_id,state:job.state,
 ...['submitting','tracking'].includes(job.submission)?{submission:job.submission}:{},
 ...Number.isFinite(job.progress)&&job.progress>=0&&job.progress<=1?{progress:job.progress}:{},
 ...providerObservation(job.provider_observation)?{provider_observation:providerObservation(job.provider_observation)}:{}}));
const need=(value,kind)=>{if(typeof value!=='string'||!ID[kind].test(value))throw new SourceError('invalid');return value;};
/** Clip states that are still being made. */
export const MAKING=Object.freeze(['queued','running','uncertain']);

/**
 * Validate the known price used by a console confirmation, including an optional gateway cap.
 * @param {object} quote Gateway quote; zero is an explicit free price, not an unknown amount.
 * @param {string} model Exact model in the confirmed job.
 * @returns {object} The quote, unchanged; throws `SourceError` when the price or supplied cap cannot be trusted.
 */
export function checkedVideoQuote(quote,model){
 const amount=value=>Number.isSafeInteger(value)&&value>=0;
 if(!plain(quote)||!amount(quote.fen)||typeof quote.model!=='string'||quote.model!==model||
  quote.cap_fen!=null&&(!amount(quote.cap_fen)||quote.cap_fen<quote.fen)){
  throw Object.assign(new SourceError('bad_response',200),{reason:'费用或上限暂不可核实，请重新报价'});
 }
 return quote;
}

/**
 * Video project reader and writer over the gateway.
 * @param {{origin:string,cookieName:string,fetch?:typeof fetch,timeoutMs?:number}} options Loopback gateway origin, cookie name and test seams.
 * @returns {{projects:Function,project:Function,episode:Function,clips:Function,clip:Function,media:Function,updateShot:Function,createEpisode:Function,updateEpisode:Function,deleteEpisode:Function,createProject:Function,updateProject:Function,choose:Function,models:Function,quote:Function,submit:Function,me:Function,job:Function,runningVideos:Function,registeredJobs:Function}}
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
   * Add an episode to a project; a number the project already has is refused with `conflict` and the gateway's sentence.
   * @param {string} cookie Viewer's session cookie value.
   * @param {{project_id:string,number:number}} fields The project and the episode's number.
   * @param {{origin:string}} context The site's public origin.
   * @returns {Promise<object>} The new episode.
   */
  async createEpisode(cookie,{project_id,number},{origin:publicOrigin}){
   if(!Number.isSafeInteger(number)||number<1)throw new SourceError('invalid');
   return object(await write(cookie,'POST','/api/muse/video-projects/episodes',{project_id:need(project_id,'project'),number},publicOrigin,[201]));
  },
  /**
   * Change an episode's title; a stale `rev` is refused with `conflict`.
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} id Episode id.
   * @param {number} rev The episode's `rev` as read.
   * @param {{title:string|null}} fields The new title, or null for none.
   * @param {{origin:string}} context The site's public origin.
   * @returns {Promise<object>} The changed episode.
   */
  async updateEpisode(cookie,id,rev,{title},{origin:publicOrigin}){
   if(!Number.isSafeInteger(rev)||rev<1)throw new SourceError('invalid');
   return object(await write(cookie,'PATCH','/api/muse/video-projects/episodes/'+need(id,'episode'),{rev,title},publicOrigin));
  },
  /**
   * Delete an episode with its shots (the gateway keeps them as deleted); a stale `rev` is refused with `conflict`.
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} id Episode id.
   * @param {number} rev The episode's `rev` as read.
   * @param {{origin:string}} context The site's public origin.
   * @returns {Promise<object>} `{id, deleted: true}`.
   */
  async deleteEpisode(cookie,id,rev,{origin:publicOrigin}){
   if(!Number.isSafeInteger(rev)||rev<1)throw new SourceError('invalid');
   return object(await write(cookie,'DELETE','/api/muse/video-projects/episodes/'+need(id,'episode'),{rev},publicOrigin));
  },
  /**
   * Make a video project, owned by the viewer.
   * @param {string} cookie Viewer's session cookie value.
   * @param {{name:string,defaults?:object,visual_medium?:string|null}} fields The drama title and what it is made with.
   * @param {{origin:string}} context The site's public origin.
   * @returns {Promise<object>} The project.
   */
  async createProject(cookie,fields,{origin:publicOrigin}){
   return object(await write(cookie,'POST','/api/muse/video-projects/projects',fields,publicOrigin,[201]));
  },
  /**
   * Change a video project's fields; the owner and its members may.
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} id Project id.
   * @param {number} rev The project's `rev` as read.
   * @param {{defaults?:object,visual_medium?:string|null}} fields Fields to change.
   * @param {{origin:string}} context The site's public origin.
   * @returns {Promise<object>} The changed project.
   */
  async updateProject(cookie,id,rev,fields,{origin:publicOrigin}){
   if(!Number.isSafeInteger(rev)||rev<1)throw new SourceError('invalid');
   return object(await write(cookie,'PATCH','/api/muse/video-projects/projects/'+need(id,'project'),{rev,...fields},publicOrigin));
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
   * Current generation capabilities under the viewer's own session and the gateway's existing model-catalog cache policy.
   * @param {string} cookie Viewer's session cookie value.
   * @returns {Promise<object>} Gateway model table, including supported video durations.
   */
  async models(cookie){return object(await call('GET','/api/muse/gen/models',{cookie:cookieHeader(cookieName,cookie),reason:true}));},
  /**
   * The price of one video job, nothing held.
   * @param {string} cookie Viewer's session cookie value.
   * @param {object} job Video job fields (`model`, `prompt`, `duration_sec`, `resolution`, `ratio`, `refs`, `clip`); sound is the model's own.
   * @param {{origin:string}} context The site's public origin.
   * @returns {Promise<{fen:number,cap_fen?:number|null,basis:string,model:string,previous_job_id?:string|null}>} Known quote, including the last same-account/content/target job; refuses an invalid price or cap.
   */
  async quote(cookie,job,{origin:publicOrigin}){
   return checkedVideoQuote(await write(cookie,'POST','/api/muse/gen/video/quote',job,publicOrigin),job.model);
  },
  /**
   * Dispatch a confirmed video once, or only retrieve its existing receipt; the lookup never admits a missing job.
   * @param {string} cookie Viewer's session cookie value.
   * @param {object} job Confirmed video job with `request_id`, `carded: true` and a known `expected_quote_fen`; `receipt_only: true` retrieves an existing original without admitting a job.
   * @param {{origin:string}} context The site's public origin.
   * @returns {Promise<{job_id:string,state:string}>} Original job receipt and its recorded state.
   */
  async submit(cookie,job,{origin:publicOrigin}){
   if(typeof job?.request_id!=='string'||!REQUEST.test(job.request_id)||!Number.isSafeInteger(job.expected_quote_fen)||job.expected_quote_fen<0)throw new SourceError('invalid');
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
   * @returns {Promise<{job_id:string,kind:string,state:string,progress?:number,submission?:'submitting'|'tracking'}>} Job with optional fractional progress and the gateway's local video submission stage.
   */
  async job(cookie,id){return object(await call('GET','/api/muse/gen/jobs/'+need(id,'job'),{cookie:cookieHeader(cookieName,cookie)}));},
  /**
   * The viewer's latest failed video originals under a project label, including admissions without a clip.
   * A task-page refresh reads all states once so the gateway can reconcile finished originals before clips are read.
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} project Project label, never another account selector.
   * @param {{refresh?:boolean}} [options] Read all states for clip reconciliation, without selecting another account.
   * @returns {Promise<{items:object[],next:string|null,checked:object[]}>} Up to fifty originals in the gateway's default time window; failed items and, during refresh, the observed job states. Next indicates more records.
   */
  async failedJobs(cookie,project,{refresh=false}={}){
   if(typeof project!=='string'||!project||project.length>100)throw new SourceError('invalid');
   const query=new URLSearchParams({kind:'video',...refresh?{}:{state:'failed'},project,limit:'50'});
   const page=object(await call('GET','/api/muse/gen/jobs?'+query,{cookie:cookieHeader(cookieName,cookie)}));
   if(!Array.isArray(page.items)||page.items.length>50||!page.items.every(plain)||
    !(page.next===null||typeof page.next==='string'&&page.next.length>0&&page.next.length<=1024))throw new SourceError('bad_response',200);
   const jobs=page.items.filter(job=>typeof job.job_id==='string'&&ID.job.test(job.job_id)&&job.kind==='video'&&job.project===project);
   return {...page,items:jobs.filter(job=>job.state==='failed'),checked:refresh?originalFacts(jobs):[]};
  },
  /**
   * Read one bounded batch of registered personal video originals, without a time window or clip reconciliation.
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} project Native project ID, never a label.
   * @param {string[]} ids One to fifty original ID entries; repeated entries are deduplicated before the request.
   * @returns {Promise<{items:object[],next:null}>} Only requested originals with a valid target in this project; absent or refused facts stay unknown.
   */
  async registeredJobs(cookie,project,ids){
   if(!Array.isArray(ids)||!ids.length||ids.length>50||ids.some(id=>typeof id!=='string'||!REGISTERED_JOB.test(id)))throw new SourceError('invalid');
   const requested=new Set(ids),query=new URLSearchParams({kind:'video',project_id:need(project,'project'),ids:[...requested].join(',')});
   const page=object(await call('GET','/api/muse/gen/jobs?'+query,{cookie:cookieHeader(cookieName,cookie)}));
   if(!Array.isArray(page.items)||page.items.length>requested.size||!page.items.every(plain)||page.next!==null||page.window!==null||
    new Set(page.items.map(job=>job.job_id)).size!==page.items.length)throw new SourceError('bad_response',200);
   return {items:page.items.flatMap(job=>{
    const target=originalTarget(job.clip_target);
    return requested.has(job.job_id)&&job.kind==='video'&&target?.project_id===project?
     originalFacts([job]).map(facts=>({...facts,kind:'video',clip_target:target})):[];
   }),next:null};
  },
  /**
   * A page of one account's running videos, under the same viewer check as a single job.
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} who Account recorded on the clips.
   * @param {string} [cursor] Opaque cursor from the preceding page for this account.
   * @returns {Promise<{items:object[],next:string|null}>} Jobs and the next cursor, if any.
   */
  async runningVideos(cookie,who,cursor){
   const query=new URLSearchParams({who,kind:'video',state:'running',limit:'50'});
   if(cursor)query.set('cursor',cursor);
   const page=object(await call('GET','/api/muse/gen/jobs?'+query,{cookie:cookieHeader(cookieName,cookie)}));
   if(!Array.isArray(page.items)||page.items.length>50||!page.items.every(plain)||
    !(page.next===null||typeof page.next==='string'&&page.next.length>0&&page.next.length<=1024))throw new SourceError('bad_response',200);
   return page;
  },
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
 * @returns {Map<string,{id:string,account:string,name:string,category:string,picked:number|null,versions:object[]}>} Asset name → card item with its source account.
 */
export function assetsByName(cards,owner){
 const ordered=[...cards.filter(card=>card.account===owner),...cards.filter(card=>card.account!==owner)],out=new Map();
 for(const card of ordered)for(const item of card.items??[])if(!out.has(item.name))out.set(item.name,{...item,account:card.account});
 return out;
}

/**
 * The made version a shot explicitly names; only an unbound shot uses the card's current or newest made version.
 * @param {object|undefined} item Card item.
 * @param {number|null|undefined} version Version the shot names.
 * @returns {{n:number,ref:string|null,jubian:boolean}|null} Selected version facts, or null when the requested version is unavailable.
 */
export function assetVersion(item,version){
 const made=(item?.versions??[]).filter(entry=>entry.state==='done');
 const shown=version==null?made.find(entry=>entry.n===item?.picked)??made.at(-1):made.find(entry=>entry.n===version);
 return shown?{n:shown.n,ref:shown.ref??null,jubian:shown.jubian?.state==='done'}:null;
}

/**
 * Collect effective asset identities without using a fallback for an explicit unavailable version.
 * @param {object} shot Current gateway shot.
 * @param {Map<string,object>} assets The visible drama's asset items.
 * @returns {object[]} Ordered private selection facts; throws before quoting or submitting an unavailable explicit version.
 */
export function shotSelection(shot,assets){
 return (shot.assets??[]).map(use=>{
  const item=assets.get(use.asset),version=assetVersion(item,use.version);
  if(use.version!=null&&!version?.ref){
   const which=Number.isSafeInteger(use.version)&&use.version>0?`第 ${use.version} 版`:'版本';
   throw Object.assign(new SourceError('invalid'),{reason:`「${String(use.asset).slice(0,100)}」指定的${which}图片不可用，请核对后重新报价`});
  }
  return {asset:use.asset,requested:use.version??null,id:item?.id??null,account:item?.account??null,category:item?.category??null,
   version:version?.n??null,ref:version?.ref??null,jubian:version?.jubian??false};
 });
}

// Only generation choices use integer durations; shot timing and source-media measurements retain their original precision.
function durationOptions(models,model){
 const entries=models?.video?.models;
 const values=Array.isArray(entries)?entries.find(entry=>entry?.id===model)?.durations:undefined;
 if(!Array.isArray(values)||!values.length||values.some(value=>!Number.isSafeInteger(value)||value<=0||value>60))
  throw Object.assign(new SourceError('invalid'),{reason:'模型支持的时长暂不可核实，请重新读取后报价'});
 const durations=[...new Set(values)].sort((a,b)=>a-b),min=durations[0],max=durations.at(-1);
 return {durations,limit:durations.length===max-min+1?`${min}–${max} 秒，整数`:`${durations.join('、')} 秒（整数）`};
}

// Older gateways do not publish this limit; malformed published values cannot be used for a quote.
function referenceLimit(models,model){
 const entry=models?.video?.models?.find(item=>item?.id===model);
 if(entry?.capabilities===undefined)return undefined;
 const limit=entry.capabilities?.reference_images?.max_count;
 if(!Number.isSafeInteger(limit)||limit<0||limit>9)
  throw Object.assign(new SourceError('invalid'),{reason:'模型支持的参考图数量暂不可核实，请重新读取后报价'});
 return limit;
}

/**
 * Fields of the video job that (re)makes one shot, from its prompt, the asset pictures it names, and its parameters over the project's
 * defaults; distinct references are checked against a published capacity and forwarded for the gateway to check again.
 * Its clip is recorded as asked for in the console.
 * @param {{project:object,episode:object,shot:object,models:object,seconds?:number,refs:string[],selection?:object[],replaces?:string|null}} input Project, episode, shot, current capabilities, optional explicit generation seconds, picture references and replaced clip. Omitted seconds use the shot's generation parameters, then the project's default, never source timing. `selection` preserves resolved card identities and pictures; absent selections supply no historical picture evidence.
 * @returns {object} Body for quote and submit, preserving the explicit duration; refuses unsupported choices and a malformed published reference limit before either call.
 */
export function videoJob({project,episode,shot,models,seconds:chosenSeconds,refs,selection,replaces=null}){
 const params={...project.defaults??{},...shot.params??{}};
 const seconds=chosenSeconds===undefined?params.seconds:chosenSeconds,{durations,limit}=durationOptions(models,params.model);
 if(seconds===undefined)throw Object.assign(new SourceError('invalid'),{reason:`请先选生成时长；这个模型支持 ${limit}`});
 if(!durations.includes(seconds))
  throw Object.assign(new SourceError('invalid'),{reason:`生成时长 ${seconds} 秒不可用；这个模型支持 ${limit}，请修改后重新报价`});
 const pictures=[...new Set(refs)];
 const model=models.video.models.find(item=>item?.id===params.model),max=referenceLimit(models,params.model);
 if(max!==undefined&&pictures.length>max)
  throw Object.assign(new SourceError('invalid'),{reason:`这个模型最多参考 ${max} 张图片，请减少参考图后重新报价`});
 const ratio=params.ratio??project.ratio??'9:16';
 if(Array.isArray(model?.ratios)&&!model.ratios.includes(ratio))
  throw Object.assign(new SourceError('invalid'),{reason:'这个模型不支持这个比例，请修改后重新报价'});
 if(params.resolution&&Array.isArray(model?.resolutions)&&!model.resolutions.includes(params.resolution))
  throw Object.assign(new SourceError('invalid'),{reason:'这个模型不支持这个清晰度，请修改后重新报价'});
 return {model:params.model,prompt:shot.prompt,duration_sec:seconds,...params.resolution?{resolution:params.resolution}:{},ratio,
  ...pictures.length?{refs:pictures}:{},project:project.name.slice(0,40),episode:episode.number,carded:true,
  clip:{project_id:project.id,episode_id:episode.id,shot_ids:[shot.id],...replaces?{replaces}:{},via:'console',
   ...selection===undefined?{}:{assets:selection.map(item=>({asset:item.asset,version:item.version,...item.category?{kind:item.category}:{},
    snapshot:{id:item.id,account:item.account,ref:item.ref}}))}}};
}

/** Exact historical picture references; an old clip without snapshots contributes none. */
const clipRefs=clips=>clips.flatMap(clip=>(clip.assets??[]).map(item=>item.snapshot?.ref).filter(Boolean));

const quiet=async promise=>{try{return await promise;}catch(error){if(error?.name!=='SourceError')throw error;return undefined;}};
/** The sentence a page shows when the video records cannot be read. */
const unreadable=error=>{
 if(error?.upstream===404&&error.detail==='not_found')return '视频项目还没开';
 if(error?.upstream===409&&error.detail==='stale')return '这一集刚改过，请重新读取镜头';
 return '视频项目暂时读不到，请稍后再试';
};

// A batch refusal alone can mean an old route or a single-original denial, rather than project access loss.
async function projectAccessAfterRefusal(source,cookie,project,error){
 if(error.code==='signin')return 'unverified';
 if(!['forbidden','not_found'].includes(error.code))return null;
 try{return (await source.project(cookie,project.id)).id===project.id?null:'unverified';}
 catch(failure){
  if(failure?.name!=='SourceError')throw failure;
  return ['forbidden','not_found'].includes(failure.code)?'denied':'unverified';
 }
}

/** Drop this response's project content after access was refused or could not be verified. */
function inaccessibleWorkbench(out,access){
 return {...out,name:'',project:null,episode:null,clips:[],assets:new Map(),thumbs:new Map(),me:null,confirm:null,
  manual:out.manual?{at:out.manual.at,facts:null,place:null}:null,
  originals:{items:[],checked:[],next:null,error:null,incomplete:false},jobs:{clips:[],places:new Map(),byId:new Map()},
  error:access==='denied'?'当前没有可读取的视频项目':'视频项目暂时读不到，请稍后再试'};
}

function registeredClip(clip,viewer){
 return clip?.entrance==='ours'&&clip.account===viewer&&ID.clip.test(clip.id)&&ID.project.test(clip.project_id)&&
  ID.episode.test(clip.episode_id)&&REGISTERED_JOB.test(clip.job_id??'')&&Array.isArray(clip.shots)&&clip.shots.length>0&&clip.shots.length<=30&&
  clip.shots.every(id=>ID.shot.test(id))&&new Set(clip.shots).size===clip.shots.length;
}

function clipInEpisode(clip,project,episode,viewer){
 const summary=project.episodes?.find(item=>item.id===clip.episode_id);
 return registeredClip(clip,viewer)&&clip.project_id===project.id&&summary&&episode?.id===clip.episode_id&&episode.number===summary.number&&
  Array.isArray(episode.shots)&&clip.shots.every(id=>episode.shots.some(shot=>shot.id===id&&shot.project_id===project.id&&shot.episode_id===episode.id));
}

function sameClipTarget(clip,target){
 return target?.project_id===clip.project_id&&target.episode_id===clip.episode_id&&target.shot_ids.length===clip.shots.length&&
  target.shot_ids.every((id,index)=>id===clip.shots[index]);
}

/** Read one selected native clip's historical original; never discover by label, sign media or run a default batch. */
async function manualOriginal(out,{source,cookie,viewer,id,access}){
 let clip,project,summary;
 try{
  clip=await source.clip(cookie,need(id,'clip'));
  if(clip.id!==id||!registeredClip(clip,viewer))return inaccessibleWorkbench(out,'unverified');
  project=await source.project(cookie,clip.project_id);
  if(project.id!==clip.project_id||typeof project.name!=='string'||!Array.isArray(project.episodes))return inaccessibleWorkbench(out,'unverified');
  out.project=project;out.name=project.name;
  summary=project.episodes.find(item=>item.id===clip.episode_id);
  if(!summary)return inaccessibleWorkbench(out,'unverified');
 }catch(error){
  if(error?.name!=='SourceError')throw error;
  return inaccessibleWorkbench(out,project?await access(project,error)??'unverified':'unverified');
 }
 if(!source.registeredJobs)return out;
 try{
  const page=await source.registeredJobs(cookie,project.id,[clip.job_id]);
  const job=page.items.find(item=>item.job_id===clip.job_id);
  if(job&&!sameClipTarget(clip,originalTarget(job.clip_target)))return inaccessibleWorkbench(out,'unverified');
  out.manual.facts=job?originalFacts([job])[0]??null:null;
  if(out.manual.facts)out.manual.place={episode:summary.number,shots:clip.shots.length};
 }catch(error){
  if(error?.name!=='SourceError')throw error;
  const refused=await access(project,error);
  if(refused)return inaccessibleWorkbench(out,refused);
 }
 return out;
}

// Pending reads live only on this source. The two positions let tabs on the same four-second
// update start together. Never retain cookies, permissions, clips or job responses.
const pendingProgress=new WeakMap();
const PROGRESS_VIEWS=512,PROGRESS_IDLE_MS=60_000,PROGRESS_JOBS=200;
// Four list reads cover a full episode response when its jobs are together.
const PROGRESS_PAGES=4;
function progressTurn(source,key,now){
 let views=pendingProgress.get(source);
 if(!views){views=new Map();pendingProgress.set(source,views);}
 const at=now??Date.now(),tick=now===undefined?null:Math.floor(now/4000);
 // Requests can finish out of order, so insertion order alone does not give their age.
 for(const [id,entry] of views)if(at-entry.at>=PROGRESS_IDLE_MS)views.delete(id);
 const previous=views.get(key);
 const start=tick!==null&&tick===previous?.tick?previous.start:previous?.next;
 return {start,finish(next){
  if(views.get(key)!==previous||previous?.at>at)return;
  views.delete(key);
  if(!next||(!next.length&&(!start?.length||tick===null)))return;
  if(views.size>=PROGRESS_VIEWS)views.delete(views.keys().next().value);
  views.set(key,{at,tick,start,next});
 }};
}

/** Only still-running jobs of the same owner can continue. New arrivals join the next pass. */
function progressQueue(groups,viewer,start){
 const queue=[];
 for(const step of start??[]){
  const current=groups.get(step.who);
  const ids=step.ids.filter(id=>current?.has(id));
  if(ids.length)queue.push({...step,ids});
 }
 if(queue.length)return queue;
 for(const [who,group] of groups)queue.push({who,ids:[...group.keys()]});
 return queue.sort((a,b)=>Number(b.who===viewer)-Number(a.who===viewer));
}

/** Only matched running jobs contribute progress. Keep results local to this viewer and this refresh. */
async function clipsWithProgress(source,cookie,viewer,project,episode,now,clips){
 const groups=new Map();
 const rows=clips.map(clip=>{
  if(clip.entrance!=='ours'||clip.state!=='running')return clip;
  const row={...clip,submission:undefined,progress:undefined,provider_observation:undefined,progressIssue:'missing'};
  if(typeof clip.job_id!=='string'||!ID.job.test(clip.job_id))return row;
  // An older clip without an account gets its own direct lookup, never an account list.
  const who=typeof clip.account==='string'&&REQUEST.test(clip.account)?clip.account:'#'+clip.job_id;
  if(!groups.has(who))groups.set(who,new Map());
  groups.get(who).set(row.job_id,row);
  return row;
 });
 const turn=progressTurn(source,JSON.stringify([viewer,project,episode]),now);
 const queue=progressQueue(groups,viewer,turn.start);
 for(let left=PROGRESS_READS;left>0&&queue.length;left--){
  const {who,ids,cursor,pages=0,byId}=queue.shift();
  const group=groups.get(who);
  const direct=byId||(!cursor&&ids.length===1);
  const wanted=new Set(direct?[ids[0]]:ids);
  let stop=false;
  try{
   const {items,next}=direct?{items:[await source.job(cookie,ids[0])]}:await source.runningVideos(cookie,who,cursor);
   for(const job of items){
    if(!wanted.has(job.job_id)||job.kind!=='video'||job.state!=='running')continue;
    const row=group.get(job.job_id);
    if(job.progress!==undefined){
     if(!Number.isFinite(job.progress)||job.progress<0||job.progress>1)continue;
     row.progress=Math.round(job.progress*1000)/10;
    }
    if(['submitting','tracking'].includes(job.submission))row.submission=job.submission;
    row.provider_observation=providerObservation(job.provider_observation)??undefined;
    row.progressIssue=null;
    wanted.delete(job.job_id);
   }
   if(!direct&&wanted.size){
    // Bound even an endless sequence of empty scan pages. Older jobs may be outside the list window.
    const follow=next&&next!==cursor&&pages+1<PROGRESS_PAGES;
    queue.push({who,ids:[...wanted],...follow?{cursor:next,pages:pages+1}:{byId:true}});
    if(next&&next===cursor)break;
   }
  }catch(error){
   if(error?.name!=='SourceError')throw error;
   if(error.code==='signin'){
    for(const owner of groups.values())for(const row of owner.values()){row.submission=undefined;row.progress=undefined;row.provider_observation=undefined;row.progressIssue='forbidden';}
    turn.finish(null);
    return rows;
   }
   if(error.upstream===403){
    for(const row of group.values()){row.submission=undefined;row.progress=undefined;row.provider_observation=undefined;row.progressIssue='forbidden';}
    continue;
   }
   if(cursor&&error.upstream===400)queue.push({who,ids,byId:true});
   if(error.upstream===429){
    for(const id of ids)group.get(id).progressIssue='limited';
    for(const step of queue)for(const id of step.ids)groups.get(step.who).get(id).progressIssue='limited';
   }
   stop=error.upstream!==404;
  }
  if(direct&&ids.length>1)queue.push({who,ids:ids.slice(1),byId:true});
  if(stop)break;
 }
 turn.finish(groups.size&&clips.length<=PROGRESS_JOBS?queue:null);
 return rows;
}

// Only the gateway's checked IDs identify a target; labels and prompt text never do.
function originalTarget(value){
 if(!plain(value)||typeof value.project_id!=='string'||!ID.project.test(value.project_id)||
  typeof value.episode_id!=='string'||!ID.episode.test(value.episode_id)||!Array.isArray(value.shot_ids)||
  !value.shot_ids.length||value.shot_ids.length>30||value.shot_ids.some(id=>typeof id!=='string'||!ID.shot.test(id))||
  new Set(value.shot_ids).size!==value.shot_ids.length)return null;
 return {project_id:value.project_id,episode_id:value.episode_id,shot_ids:[...value.shot_ids]};
}

function originalsWithoutClips(items,{viewer,project,episode,clips}){
 const episodes=new Set(project.episodes.map(item=>item.id));
 const recorded=new Set(clips.filter(clip=>clip.entrance==='ours'&&clip.account===viewer&&clip.project_id===project.id&&episodes.has(clip.episode_id)).map(clip=>clip.job_id));
 return items.flatMap(({clip_target:value,...job})=>{
  if(recorded.has(job.job_id))return [];
  let target=originalTarget(value);
  if(target&&target.project_id!==project.id)return [];
  if(target&&episode&&target.episode_id!==episode.id)return [];
  if(target&&(!episodes.has(target.episode_id)||episode&&target.shot_ids.some(id=>!episode.shots.some(shot=>shot.id===id))))target=null;
  if(!target&&episode&&Number.isSafeInteger(job.episode)&&job.episode>0&&job.episode!==episode.number)return [];
  return [{...job,...target?{clip_target:target}:{}}];
 });
}

async function failedOriginals(source,cookie,name,{refresh=false,...scope}){
 if(!source.failedJobs)return {items:[],next:null,error:null,incomplete:false};
 try{
  const page=await source.failedJobs(cookie,name,{refresh}),items=originalsWithoutClips(page.items,scope);
  return {...page,items,error:null,incomplete:!!page.next};
 }catch(error){if(error?.name!=='SourceError')throw error;return {items:[],next:null,incomplete:false,error:'失败原单暂时读不到，请稍后刷新'};}
}

/**
 * Everything one workbench view shows, read with the viewer's own sign-in.
 * @param {{source:ReturnType<typeof createVideoProjectsSource>,cookie:string,viewer:string,name:string,tab:'video'|'jobs',projectId?:string|null,original?:string|null,episode?:number|null,confirm?:string|null,seconds?:number,cards:Array<{account:string,items:object[]}>,sign:(refs:string[],size:'thumb'|'full')=>Promise<Map<string,{url:string}>>,origin:string,saveConfirmation:(terms:object)=>string,money?:boolean,now?:number}} input
 *  Gateway source, viewer identity, current view and optional explicit generation seconds, asset cards, link signer, public origin, writer returning the form confirmation id, wallet flag and request time in ms. Without a time, each call advances one refresh.
 * @returns {Promise<object>} Fields for `workbenchBody` besides `base`, `stage`, `csrf`, `why`, `nameOf` and `now`. `original` is a native clip ID for a static, single-original read; `projectId` opens the current task list directly by native ID. Neither accepts a caller-supplied job ID. A rate-limited quotation keeps `confirm.error` with its stable code and nullable retry seconds; no submission token is made.
 */
export async function workbenchData({source,cookie,viewer,name,tab,projectId=null,original=null,episode:number=null,confirm=null,seconds,cards,sign,origin,saveConfirmation,money=true,now}){
 if(projectId!==null||original!==null)tab='jobs';
 const out={name,tab,viewer,project:null,episode:null,clips:[],assets:new Map(),thumbs:new Map(),me:null,confirm:null,error:null,manual:original===null?null:{at:now??Date.now(),facts:null,place:null},originals:{items:[],next:null,error:null,incomplete:false},jobs:{clips:[],places:new Map(),byId:new Map()}};
 if(!source){out.error='视频项目还没开';return out;}
 let accessChecked=false;
 const access=async(project,error)=>{
  if(error.code==='signin')return 'unverified';
  if(!['forbidden','not_found'].includes(error.code))return null;
  if(accessChecked)return 'unverified';
  accessChecked=true;
  return projectAccessAfterRefusal(source,cookie,project,error);
 };
 if(out.manual)return manualOriginal(out,{source,cookie,viewer,id:original,access});
 out.me=money?await quiet(source.me(cookie))??null:null;
 let full;
 try{
  if(projectId!==null){
   full=await source.project(cookie,need(projectId,'project'));
   if(full.id!==projectId||typeof full.name!=='string'||!Array.isArray(full.episodes))return inaccessibleWorkbench(out,'unverified');
   out.name=name=full.name;
  }else{
   const found=pickProject(await source.projects(cookie),{name,viewer});
   if(!found)return out;
   full=await source.project(cookie,found.id);
  }
 }catch(error){
  if(error?.name!=='SourceError')throw error;
  if(projectId!==null)return inaccessibleWorkbench(out,['forbidden','not_found'].includes(error.code)?'denied':'unverified');
  out.error=unreadable(error);return out;
 }
 out.project=full;out.assets=assetsByName(cards,full.owner);
 const episodes=full.episodes??[];
 if(tab==='jobs'){
  out.originals=await failedOriginals(source,cookie,name,{viewer,project:full,clips:[],refresh:true});
  try{out.jobs.clips=await source.clips(cookie,{project:full.id});}
  catch(error){if(error?.name!=='SourceError')throw error;return inaccessibleWorkbench(out,await access(full,error)??'unverified');}
  const numbers=new Map(episodes.map(item=>[item.id,item.number]));
  const checked=new Map((out.originals.checked??[]).map(job=>[job.job_id,job]));
  const missing=new Map();
  for(const clip of out.jobs.clips){
   if(clip.entrance==='ours'&&clip.account===viewer&&clip.project_id===full.id&&numbers.has(clip.episode_id)&&MAKING.includes(clip.state)&&
    REGISTERED_JOB.test(clip.job_id??'')&&!checked.has(clip.job_id)&&Array.isArray(clip.shots)&&clip.shots.length&&clip.shots.every(id=>ID.shot.test(id))&&
    !missing.has(clip.job_id)&&missing.size<50)missing.set(clip.job_id,clip);
  }
  if(missing.size&&!out.originals.error&&source.registeredJobs){
   try{
    const page=await source.registeredJobs(cookie,full.id,[...missing.keys()]);
    for(const job of page.items){
     const clip=missing.get(job.job_id),target=originalTarget(job.clip_target);
     if(clip&&sameClipTarget(clip,target))checked.set(job.job_id,job);
    }
   }catch(error){
    if(error?.name!=='SourceError')throw error;
    const refused=await access(full,error);
    if(refused)return inaccessibleWorkbench(out,refused);
   }// A readable project's refused batch leaves originals unknown; there is no per-job fallback.
  }
  out.jobs.clips=out.jobs.clips.map(clip=>clip.entrance==='ours'&&MAKING.includes(clip.state)?{...clip,
   ...clip.account===viewer&&clip.project_id===full.id&&numbers.has(clip.episode_id)?
    {originalState:checked.get(clip.job_id)?.state??null,submission:checked.get(clip.job_id)?.submission,provider_observation:checked.get(clip.job_id)?.provider_observation,
     progress:Number.isFinite(checked.get(clip.job_id)?.progress)?checked.get(clip.job_id).progress*100:undefined}:{originalState:null,submission:undefined,provider_observation:undefined,progress:undefined}}:clip);
  out.originals.items=originalsWithoutClips(out.originals.items,{viewer,project:full,clips:out.jobs.clips});
  const wanted=[...new Set([...out.jobs.clips.filter(clip=>clip.shots?.length).map(clip=>clip.episode_id),
   ...out.originals.items.flatMap(job=>job.clip_target?[job.clip_target.episode_id]:[])])].filter(id=>numbers.has(id)).slice(0,12);
  const episodesRead=await Promise.all(wanted.map(async id=>{
   try{return {id,value:await source.episode(cookie,id)};}
   catch(error){if(error?.name!=='SourceError')throw error;return {id,error};}
  }));
  const refusal=episodesRead.find(item=>item.error?.code==='signin')??episodesRead.find(item=>['forbidden','not_found'].includes(item.error?.code));
  if(refusal){const refused=await access(full,refusal.error);if(refused)return inaccessibleWorkbench(out,refused);}
  const read=new Map(episodesRead.filter(item=>item.value).map(item=>[item.id,item.value]));
  const jobCounts=new Map();
  for(const clip of out.jobs.clips)if(clip.account===viewer&&clip.job_id)jobCounts.set(clip.job_id,(jobCounts.get(clip.job_id)??0)+1);
  out.jobs.checkable=new Set(out.jobs.clips.filter(clip=>clip.originalState===null&&MAKING.includes(clip.state)&&jobCounts.get(clip.job_id)===1&&
   clipInEpisode(clip,full,read.get(clip.episode_id),viewer)).map(clip=>clip.id));
  out.jobs.unverified=out.jobs.clips.filter(clip=>registeredClip(clip,viewer)&&clip.project_id===full.id&&clip.originalState===null).length;
  const versions=versionsByShot(out.jobs.clips);
  for(const list of versions.values())for(const clip of list)if(!out.jobs.byId.has(clip.id))out.jobs.byId.set(clip.id,clip);
  for(const clip of out.jobs.clips){
   const shots=read.get(clip.episode_id)?.shots??[],places=(clip.shots??[]).map(id=>shots.findIndex(shot=>shot.id===id)+1).filter(n=>n>0).sort((a,b)=>a-b);
   out.jobs.places.set(clip.id,{episode:numbers.get(clip.episode_id)??null,span:places.length?places.length===1?String(places[0]):places[0]+'–'+places.at(-1):null,n:out.jobs.byId.get(clip.id)?.n??null});
  }
  for(const job of out.originals.items){
   const target=job.clip_target,shots=read.get(target?.episode_id)?.shots;
   if(!target||!shots)continue;
   const places=target.shot_ids.map(id=>shots.findIndex(shot=>shot.id===id)+1).sort((a,b)=>a-b);
   if(places.every(n=>n>0))out.jobs.places.set(job.job_id,{episode:numbers.get(target.episode_id),span:places.join('、')});
  }
  out.jobs.jubianProject=full.jubian_script_id??null;
  const refs=clipRefs(out.jobs.clips);
  out.thumbs=await sign(refs,'thumb');
  return out;
 }
 const summary=episodes.find(item=>item.number===number)??episodes[0];
 if(!summary)return out;
 try{[out.episode,out.clips]=await Promise.all([source.episode(cookie,summary.id),source.clips(cookie,{episode:summary.id})]);}
 catch(error){if(error?.name!=='SourceError')throw error;return inaccessibleWorkbench(out,await access(full,error)??'unverified');}
 out.clips=await clipsWithProgress(source,cookie,viewer,full.id,summary.id,now,out.clips);
 const recordedShots=new Set(out.clips.filter(clip=>clip.project_id===full.id&&clip.episode_id===out.episode.id).flatMap(clip=>clip.shots??[]));
 if(out.episode.shots.some(shot=>!shot.chosen_clip&&!shot.latest&&!shot.clips&&!recordedShots.has(shot.id)))
  out.originals=await failedOriginals(source,cookie,name,{viewer,project:full,episode:out.episode,clips:out.clips});
 const refs=[...out.episode.shots.flatMap(shot=>shotRefs(shot,out.assets)),...clipRefs(out.clips)];
 out.thumbs=await sign(refs,'thumb');
 const shot=confirm&&out.episode.shots.find(item=>item.id===confirm);
 if(shot&&(full.owner===viewer||(full.members??[]).includes(viewer))){
  const params={...full.defaults??{},...shot.params??{}};
  out.confirm={shot:shot.id,requestedSeconds:seconds===undefined?params.seconds:seconds,seconds:null,job:params,
   selectedAssets:(shot.assets??[]).length,referenceCount:shotRefs(shot,out.assets).length};
  try{
   const selection=shotSelection(shot,out.assets);
   out.confirm.assets=selection.map(({asset,version})=>({asset,version}));
   const models=await source.models(cookie);
   const options=durationOptions(models,params.model);
   Object.assign(out.confirm,{durationLimit:options.limit,durations:options.durations});
   const max=referenceLimit(models,params.model);
   if(max!==undefined)out.confirm.referenceLimit=max;
   const job=videoJob({project:full,episode:out.episode,shot,models,seconds,selection,refs:selection.map(item=>item.ref).filter(Boolean),replaces:shot.chosen_clip??shot.latest?.id??null});
   Object.assign(out.confirm,{seconds:job.duration_sec,job});
   const quote=checkedVideoQuote(await source.quote(cookie,job,{origin}),job.model);
   out.confirm.quote=quote;
   out.confirm.requestId=saveConfirmation({name,episode:out.episode.number,shot:shot.id,rev:shot.rev,latestClip:shot.latest?.id??null,
    previousJob:quote.previous_job_id??null,job,seconds,selection,quoteFen:quote.fen,quoteCapFen:quote.cap_fen??null});
  }
  catch(error){
   if(error?.name!=='SourceError')throw error;
   out.confirm.why=error.reason??'报不了价，请稍后再试';
   if(error.code==='rate_limited'&&error.upstream===429)out.confirm.error={code:'rate_limited',retryAfter:Number.isSafeInteger(error.retryAfter)&&error.retryAfter>=0?error.retryAfter:null};
  }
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
