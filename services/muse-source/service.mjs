/**
 * The service's operations, free of HTTP: submit a download request, read one back, list, status, settings, and the
 * read-only lookups the console uses. The HTTP layer only authenticates and routes to these.
 */
import {mkdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {PLATFORMS,RequestError,createRequest,dayOf,describeRequest,parseRequest} from './planner.mjs';
import {allowanceFor,effective,validatePatch} from './settings.mjs';

const CATALOG_TTL_MS=6*3600*1000;
const ORIGIN=/^[a-z][a-z-]{0,19}$/;

/**
 * Create the service.
 * @param {{store:import('./store.mjs').Store,objects:{link:Function},adapters:Record<string,{info:Function}>,runner:{pump:()=>Promise<void>,status:()=>object},
 *  viewers:{scope:Function,canManage:Function},workDir:string,linkSeconds:number,retentionDays:number,now?:()=>number}} deps Collaborators.
 * @returns {object} Operations.
 */
export function createService(deps){
 const {store,objects,adapters,runner,viewers}=deps;
 const now=deps.now??Date.now;
 const pending=new Map();
 const view=()=>({now:now(),link:(key,seconds)=>objects.link(key,seconds),linkSeconds:deps.linkSeconds});

 async function catalog(platform,workId){
  const cached=store.work(platform,workId);
  if(cached&&now()-cached.fetched_at<CATALOG_TTL_MS)return {title:cached.title,episodeCount:cached.episode_count};
  const key=`${platform}:${workId}`;
  if(pending.has(key))return pending.get(key);
  const job=(async()=>{
   const dir=join(deps.workDir,`info-${randomUUID()}`);
   await mkdir(dir,{recursive:true,mode:0o700});
   try{
    const found=await adapters[platform].info(workId,AbortSignal.timeout(130000),dir);
    store.setWork(platform,workId,found.title,found.episodeCount,now());
    return found;
   }catch(error){
    if(cached)return {title:cached.title,episodeCount:cached.episode_count};
    throw new RequestError(502,'catalog-unavailable',`取不到这部剧的目录：${String(error?.message??error).slice(0,200)}`);
   }finally{await rm(dir,{recursive:true,force:true});pending.delete(key);}
  })();
  pending.set(key,job);
  return job;
 }

 function mayView(account,request){
  const scope=viewers.scope(account.id);
  return scope.all||scope.accounts.includes(request.account_id);
 }

 return {
  /**
   * Accept a download request. Finished episodes come back at once with links; the rest are queued.
   * @param {{id:string,name:string}} account Caller.
   * @param {unknown} body Parsed JSON body.
   * @param {string} [originHeader] Optional client label for the record.
   * @returns {Promise<object>} The request as described now.
   */
  async submit(account,body,originHeader){
   const settings=effective(store.settings());
   const input=parseRequest(body,settings.maxEpisodesPerRequest);
   let episodes=input.episodes,title=store.work(input.platform,input.workId)?.title??null;
   if(episodes===null){
    const found=await catalog(input.platform,input.workId);
    title=found.title;
    if(found.episodeCount>settings.maxEpisodesPerRequest)throw new RequestError(400,'too-many-episodes',`这部剧有 ${found.episodeCount} 集，一次最多 ${settings.maxEpisodesPerRequest} 集，请分批`);
    episodes=Array.from({length:found.episodeCount},(_,i)=>i+1);
   }else{
    // The catalog names the work and its episode count for the caller; a request for some episodes does not depend on it.
    try{title=(await catalog(input.platform,input.workId)).title??title;}
    catch(_error){/* An unavailable catalog leaves the cached title, if any; the episodes are still downloaded. */}
   }
   const origin=originHeader&&ORIGIN.test(originHeader)?originHeader:null;
   const created=createRequest(store,{account,input,episodes,title,origin,now:now()});
   void runner.pump();
   return describeRequest(store,store.request(created.id),view());
  },

  /** @returns {object} One request the caller may see. */
  get(account,id){
   const request=store.request(id);
   if(!request||!mayView(account,request))throw new RequestError(404,'not-found','没有这条下载记录');
   return describeRequest(store,request,view());
  },

  /**
   * Requests, newest first.
   * @param {{id:string}} account Caller.
   * @param {{scope?:string,platform?:string,workId?:string,limit?:number,before?:number}} query Filters.
   * @returns {{requests:object[],next:number|null}} A page and the cursor for the next one.
   */
  list(account,query){
   const scope=viewers.scope(account.id);
   const accounts=query.scope==='visible'&&!scope.all?scope.accounts:query.scope==='visible'?null:[account.id];
   const limit=Math.min(Math.max(Number(query.limit)||50,1),200);
   const rows=store.listRequests({accounts,platform:query.platform,workId:query.workId,before:query.before,limit:limit+1});
   const page=rows.slice(0,limit);
   return {requests:page.map(r=>describeRequest(store,r,view())),next:rows.length>limit?page.at(-1).created_at:null};
  },

  /** @returns {object} Availability, the caller's allowance and the queue. */
  status(account){
   const settings=effective(store.settings());
   const {cap,bot}=allowanceFor(settings,account.id);
   const used=store.usedOn(account.id,dayOf(now()));
   return {enabled:true,platforms:PLATFORMS,dailyLimit:cap,usedToday:used,remainingToday:Math.max(0,cap-used),bot,retentionDays:deps.retentionDays,
    queue:runner.status()};
  },

  /** @returns {object} Effective settings and the latest changes; only for managers. */
  settings(account,gatewayAdmin){
   if(!viewers.canManage(account.id,gatewayAdmin))throw new RequestError(403,'manager-only','只有管理员能看设置');
   return {settings:effective(store.settings()),log:store.settingsLog(30)};
  },

  /** Change settings; only for managers. @returns {object} The new effective settings. */
  updateSettings(account,gatewayAdmin,patch){
   if(!viewers.canManage(account.id,gatewayAdmin))throw new RequestError(403,'manager-only','只有管理员能改设置');
   const checked=validatePatch(patch);
   if(!checked.ok)throw new RequestError(400,'invalid-settings',checked.error);
   for(const [key,value] of Object.entries(checked.value))store.setSetting(key,value,account.id,now());
   void runner.pump();
   return {settings:effective(store.settings())};
  },

  /**
   * Download figures for the console: by day and failure code, and the current queue. Only for managers.
   * @returns {object} Summary.
   */
  summary(account,gatewayAdmin,days=7){
   if(!viewers.canManage(account.id,gatewayAdmin))throw new RequestError(403,'manager-only','只有管理员能看汇总');
   const since=now()-days*86400000;
   const attempts=store.attemptsSince(since);
   const byCode={};
   let bytes=0;
   for(const a of attempts){bytes+=a.bytes??0;if(a.code)byCode[a.code]=(byCode[a.code]??0)+1;}
   return {days,runs:attempts.length,ok:attempts.filter(a=>a.outcome==='ok').length,partial:attempts.filter(a=>a.outcome==='partial').length,
    failed:attempts.filter(a=>a.outcome==='failed').length,bytes,byCode,today:store.usageTotals(dayOf(now())),queue:runner.status(),
    recent:attempts.slice(0,30).map(a=>({at:a.at,platform:a.platform,workId:a.work_id,episodes:a.episodes,outcome:a.outcome,code:a.code,ms:a.duration_ms}))};
  },

  /**
   * Which episodes of works are ready, for the console's source column (service key).
   * @param {string[]} ids Ids such as `hongguo:123`.
   * @returns {object[]} Per work: ready episodes, known episode count, earliest expiry.
   */
  works(ids){
   return ids.slice(0,100).map(id=>{
    const [platform,workId]=id.split(':');
    if(!PLATFORMS.includes(platform)||!/^\d{1,32}$/.test(workId??''))return {id,error:'invalid-id'};
    const rows=store.db.prepare('SELECT episode,MIN(expires_at) expires FROM objects WHERE platform=? AND work_id=? AND expires_at>? GROUP BY episode ORDER BY episode').all(platform,workId,now());
    const known=store.work(platform,workId);
    return {id,platform,workId,title:known?.title??null,episodeCount:known?.episode_count??null,readyEpisodes:rows.map(r=>r.episode),
     expiresAt:rows.length?Math.min(...rows.map(r=>r.expires)):null};
   });
  },

  /** A fresh signed link for one stored episode (service key). @returns {{url:string,expiresAt:number}|null} */
  linkFor(platform,workId,episode){
   if(!PLATFORMS.includes(platform)||!/^\d{1,32}$/.test(workId)||!Number.isInteger(episode))return null;
   const object=store.bestObject(platform,workId,episode,now());
   if(!object)return null;
   return {url:objects.link(object.tos_key,deps.linkSeconds),expiresAt:now()+deps.linkSeconds*1000};
  },
 };
}
