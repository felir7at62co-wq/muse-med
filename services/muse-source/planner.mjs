/**
 * Turns a download request into a plan: which episodes are already in TOS (free), which another request is already
 * bringing in (free), and which are new (they count against the account's daily allowance). Also describes a request's
 * current state for the caller, with fresh download links for finished episodes.
 */
import {randomUUID} from 'node:crypto';
import {allowanceFor,effective} from './settings.mjs';

export const PLATFORMS=Object.freeze(['hongguo']);
export const QUALITIES=Object.freeze(['auto','720p','1080p']);
export const PURPOSES=Object.freeze(['transcribe','edit','view']);
const CST_OFFSET_MS=8*3600*1000;
const WORK_ID=/^\d{1,32}$/;

/** A request the caller got wrong, with the HTTP status and a short code. */
export class RequestError extends Error{
 /** @param {number} status HTTP status. @param {string} code Machine code. @param {string} message Sentence for people. */
 constructor(status,code,message){super(message);this.status=status;this.code=code;}
}

/**
 * The tier of file a request needs. Transcription at `auto` takes any stored copy, including the small one the capped
 * transcription profile makes; every other request needs an uncapped copy, so editors never receive the small copy.
 * Wants and the object lookup are keyed by tier.
 * @param {string} quality Requested quality.
 * @param {string} purpose Requested purpose.
 * @returns {'small'|'auto'|'720p'|'1080p'} Tier.
 */
export function tierOf(quality,purpose){return purpose==='transcribe'&&quality==='auto'?'small':quality;}

/**
 * The calendar day in China Standard Time, which is when daily allowances reset.
 * @param {number} now Milliseconds since the epoch.
 * @returns {string} `YYYY-MM-DD`.
 */
export function dayOf(now){return new Date(now+CST_OFFSET_MS).toISOString().slice(0,10);}

/**
 * Validate and normalize the body of a download request.
 * @param {unknown} body Parsed JSON.
 * @param {number} maxEpisodes Most episodes allowed in one request.
 * @returns {{platform:string,workId:string,episodes:number[]|null,quality:string,purpose:string}} Clean input; `episodes` null means the whole work.
 */
export function parseRequest(body,maxEpisodes){
 if(body===null||typeof body!=='object'||Array.isArray(body))throw new RequestError(400,'invalid-input','请求必须是一个 JSON 对象');
 const allowed=new Set(['platform','workId','episodes','quality','purpose']);
 for(const key of Object.keys(body))if(!allowed.has(key))throw new RequestError(400,'invalid-input',`不认识的字段 ${key}`);
 const platform=body.platform??'hongguo';
 if(!PLATFORMS.includes(platform))throw new RequestError(400,'invalid-input',`平台只能是 ${PLATFORMS.join('、')}`);
 if(typeof body.workId!=='string'||!WORK_ID.test(body.workId))throw new RequestError(400,'invalid-input','workId 须是纯数字字符串');
 const quality=body.quality??'auto';
 if(!QUALITIES.includes(quality))throw new RequestError(400,'invalid-input','quality 只能是 auto、720p 或 1080p');
 const purpose=body.purpose??'view';
 if(!PURPOSES.includes(purpose))throw new RequestError(400,'invalid-input','purpose 只能是 transcribe、edit 或 view');
 let episodes=null;
 if(body.episodes!==undefined&&body.episodes!==null){
  if(!Array.isArray(body.episodes)||body.episodes.length===0||body.episodes.length>maxEpisodes
   ||!body.episodes.every(e=>Number.isInteger(e)&&e>=1&&e<=100000)||new Set(body.episodes).size!==body.episodes.length){
   throw new RequestError(400,'invalid-input',`episodes 须是 1 到 ${maxEpisodes} 个不重复的正整数`);
  }
  episodes=[...body.episodes].sort((a,b)=>a-b);
 }
 return {platform,workId:body.workId,episodes,quality,purpose};
}

/**
 * Create a request: reuse what exists, join what is running, queue the rest within the daily allowance.
 * @param {import('./store.mjs').Store} store Records.
 * @param {{account:{id:string,name?:string},input:ReturnType<typeof parseRequest>,episodes:number[],title:string|null,origin?:string,now:number,id?:string}} job Who asks for what.
 * @returns {{id:string,total:number,hits:number,queued:number,joined:number,skipped:number}} Counts for the new request.
 */
export function createRequest(store,job){
 const settings=effective(store.settings());
 const {cap,bot}=allowanceFor(settings,job.account.id);
 const priority=bot?100:0;
 const {platform,workId,quality,purpose}=job.input;
 const tier=tierOf(quality,purpose);
 const day=dayOf(job.now);
 return store.transaction(()=>{
  const fresh=[];
  let hits=0,joined=0;
  for(const episode of job.episodes){
   const object=store.findObject(platform,workId,episode,tier,job.now);
   if(object){
    hits++;
    store.touchObject(object.id,job.now,job.now+settings.retentionDays*86400000);
    continue;
   }
   const running=store.wantsFor(platform,workId,episode,tier).filter(w=>w.state!=='failed');
   if(running.length){
    joined++;
    for(const w of running)store.raisePriority(platform,workId,episode,w.quality,priority);
    continue;
   }
   fresh.push(episode);
  }
  const allowance=Math.max(0,cap-store.usedOn(job.account.id,day));
  const take=new Set(fresh.slice(0,allowance));
  for(const episode of take)store.addWant({platform,workId,episode,quality:tier,priority,purpose,account:job.account.id,at:job.now});
  if(take.size)store.addUsage(job.account.id,day,take.size);
  const id=job.id??randomUUID();
  const skipped=new Set(fresh.filter(e=>!take.has(e)));
  store.addRequest({id,accountId:job.account.id,accountName:job.account.name,platform,workId,title:job.title,quality,purpose,origin:job.origin,
   createdAt:job.now,total:job.episodes.length,hits,queued:take.size,joined,skipped:skipped.size},job.episodes.map(episode=>({episode,skipped:skipped.has(episode)})));
  return {id,total:job.episodes.length,hits,queued:take.size,joined,skipped:skipped.size};
 });
}

/**
 * Describe a stored request now.
 * @param {import('./store.mjs').Store} store Records.
 * @param {object} request Request row.
 * @param {{now:number,link:(key:string,seconds:number)=>string,linkSeconds:number}} view Clock and link maker.
 * @returns {object} Request with per-episode states and links, safe to send to the owner.
 */
export function describeRequest(store,request,view){
 const tier=tierOf(request.quality,request.purpose);
 const episodes=store.requestEpisodes(request.id).map(row=>{
  if(row.skipped)return {episode:row.episode,state:'skipped'};
  const object=store.findObject(request.platform,request.work_id,row.episode,tier,view.now);
  if(object){
   return {episode:row.episode,state:'ready',bytes:object.bytes,sha256:object.sha256,width:object.width,height:object.height,
    durationMs:object.duration_ms,codec:object.codec,url:view.link(object.tos_key,view.linkSeconds),expiresAt:view.now+view.linkSeconds*1000};
  }
  const wants=store.wantsFor(request.platform,request.work_id,row.episode,tier);
  const order={running:0,queued:1,failed:2};
  const want=wants.sort((a,b)=>order[a.state]-order[b.state])[0];
  if(!want)return {episode:row.episode,state:'missing'};
  if(want.state==='failed')return {episode:row.episode,state:'failed',code:want.last_code,error:want.last_error};
  return {episode:row.episode,state:want.state,...want.attempts?{attempts:want.attempts,code:want.last_code,retryAt:want.not_before||null}:{}};
 });
 const count=state=>episodes.filter(e=>e.state===state).length;
 const open=count('queued')+count('running');
 return {id:request.id,platform:request.platform,workId:request.work_id,title:request.title,
  episodeCount:store.work(request.platform,request.work_id)?.episode_count??null,quality:request.quality,purpose:request.purpose,
  createdAt:request.created_at,state:open?'preparing':count('skipped')&&!count('ready')&&!count('failed')&&!count('missing')?'skipped':count('failed')||count('missing')||count('skipped')?'partial':'done',
  total:request.episodes_total,ready:count('ready'),preparing:open,failed:count('failed')+count('missing'),skipped:count('skipped'),episodes};
}
