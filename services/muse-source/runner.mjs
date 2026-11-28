/**
 * Runs the downloads: picks the next work to bring in (Bots first, then fair between accounts), asks the platform
 * adapter for it in batches, checks the files, puts each into TOS once, records it, and deletes the temporary files.
 * A breaker stops new runs for a while when the platform keeps refusing in a way that looks like a rate limit.
 */
import {mkdir,rm,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {effective} from './settings.mjs';

const EPISODE_WIDTH=4;

/**
 * Name of an episode's object in TOS.
 * @param {string} prefix Key prefix, for example `muse-source`.
 * @param {{platform:string,workId:string,episode:number,shortEdge:number|null,sha256:string,at:number}} o Episode facts and the upload time.
 * @returns {string} Key. The hash tail keeps two different files for the same episode apart; the UTC upload day makes a
 * download after expiry a new object with its own bucket lifetime, instead of reusing bytes the bucket is about to delete.
 */
export function objectKey(prefix,o){
 const quality=o.shortEdge?`${o.shortEdge}p`:'src';
 const day=new Date(o.at).toISOString().slice(0,10).replaceAll('-','');
 return `${prefix}/${o.platform}/${o.workId}/${String(o.episode).padStart(EPISODE_WIDTH,'0')}-${quality}-${o.sha256.slice(0,8)}-${day}.mp4`;
}

/**
 * Create the runner.
 * @param {{store:import('./store.mjs').Store,objects:{head:Function,put:Function},adapters:Record<string,{download:Function}>,
 *  workDir:string,keyPrefix:string,runTimeoutMs:number,retentionDays:number,now?:()=>number,log?:(entry:object)=>void,newId?:()=>string}} options
 *  Dependencies; `retentionDays` is how long a stored episode is served after its upload.
 * @returns {{pump:()=>Promise<void>,start:(tickMs:number)=>void,stop:()=>Promise<void>,status:()=>object}} Runner.
 */
export function createRunner(options){
 const {store,objects,adapters}=options;
 const now=options.now??Date.now;
 const log=options.log??(()=>{});
 const newId=options.newId??randomUUID;
 /** @type {Map<string,{platform:string,workId:string,account:string|null,controller:AbortController,promise:Promise<void>}>} */
 const running=new Map();
 const breaker={strikes:0,until:0};
 let timer=null,stopped=false,lastSweep=0;

 const groupKey=w=>`${w.platform}:${w.work_id}`;

 function candidates(){
  const groups=new Map();
  for(const want of store.runnableWants(now())){
   // Another run may already have stored this episode at a quality that serves this want.
   if(store.findObject(want.platform,want.work_id,want.episode,want.quality,now())){store.deleteWant(want.platform,want.work_id,want.episode,want.quality);continue;}
   const key=`${groupKey(want)}:${want.quality}`;
   const g=groups.get(key)??{platform:want.platform,workId:want.work_id,quality:want.quality,priority:want.priority,firstAt:want.first_at,
    account:want.first_account,wants:[]};
   g.wants.push(want);
   g.priority=Math.max(g.priority,want.priority);
   if(want.first_at<g.firstAt){g.firstAt=want.first_at;g.account=want.first_account;}
   groups.set(key,g);
  }
  return [...groups.values()];
 }

 function accountLoad(account){let n=0;for(const r of running.values())if(r.account===account)n++;return n;}

 /** Start as many runs as the stream limit allows. */
 async function pump(){
  if(stopped)return;
  const settings=effective(store.settings());
  if(now()<breaker.until)return;
  while(running.size<settings.streams){
   const busy=new Set([...running.values()].map(r=>`${r.platform}:${r.workId}`));
   const next=candidates().filter(g=>!busy.has(`${g.platform}:${g.workId}`))
    .sort((a,b)=>b.priority-a.priority||accountLoad(a.account)-accountLoad(b.account)||a.firstAt-b.firstAt)[0];
   if(!next)break;
   launch(next,settings);
  }
 }

 function launch(group,settings){
  const adapter=adapters[group.platform];
  const wants=group.wants.sort((a,b)=>a.episode-b.episode).slice(0,settings.batchEpisodes);
  const runId=newId();
  store.startWants(wants,runId);
  const controller=new AbortController();
  const entry={platform:group.platform,workId:group.workId,account:group.account,controller,promise:null};
  running.set(runId,entry);
  entry.promise=execute({runId,group,wants,adapter,controller,settings}).catch(error=>{
   log({level:'error',event:'run-crashed',runId,message:String(error?.message??error)});
  }).finally(()=>{running.delete(runId);if(!stopped)queueMicrotask(()=>pump().catch(()=>{}));});
 }

 async function execute({runId,group,wants,adapter,controller,settings}){
  const started=now();
  const workDir=join(options.workDir,runId);
  await mkdir(workDir,{recursive:true,mode:0o700});
  const episodes=wants.map(w=>w.episode);
  const timeout=setTimeout(()=>controller.abort(new Error('run timed out')),options.runTimeoutMs);
  let result;
  try{
   // The `small` tier is transcription at `auto`: the adapter may use its capped profile and says whether it did.
   const small=group.quality==='small';
   result=await adapter.download({workId:group.workId,episodes,quality:small?'auto':group.quality,small,workDir,signal:controller.signal});
  }catch(error){
   result={episodes:[],failures:[{episode:null,code:controller.signal.aborted?'cancelled':'adapter_failed',message:String(error?.message??error),retryable:true,limit:false}]};
  }finally{clearTimeout(timeout);}
  let bytes=0;
  const done=new Set();
  try{
   for(const item of result.episodes??[]){
    if(!episodes.includes(item.episode)||done.has(item.episode))continue;
    try{
     const shortEdge=item.width&&item.height?Math.min(item.width,item.height):null;
     const key=objectKey(options.keyPrefix,{platform:group.platform,workId:group.workId,episode:item.episode,shortEdge,sha256:item.sha256,at:now()});
     const head=await objects.head(key);
     if(!head||head.bytes!==item.bytes)await objects.put(key,item.path,item.sha256,'video/mp4',controller.signal);
     const after=await objects.head(key);
     if(!after||after.bytes!==item.bytes)throw new Error('TOS did not confirm the uploaded size');
     const created=now();
     store.addObject({platform:group.platform,workId:group.workId,episode:item.episode,width:item.width,height:item.height,shortEdge,durationMs:item.durationMs,
      codec:item.videoCodec,bytes:item.bytes,sha256:item.sha256,tosKey:key,engineRevision:result.engineRevision,capped:result.capped===true,createdAt:created,
      expiresAt:created+options.retentionDays*86400000});
     for(const w of wants.filter(x=>x.episode===item.episode))store.deleteWant(w.platform,w.work_id,w.episode,w.quality);
     done.add(item.episode);
     bytes+=item.bytes;
    }catch(error){
     result.failures=[...(result.failures??[]),{episode:item.episode,code:'upload_failed',message:String(error?.message??error),retryable:true,limit:false}];
    }
   }
  }finally{await rm(workDir,{recursive:true,force:true});}
  const failures=result.failures??[];
  let limited=false;
  for(const want of wants){
   if(done.has(want.episode))continue;
   const failure=failures.find(f=>f.episode===want.episode)??failures.find(f=>f.episode===null)??{code:'no_result',message:'The platform adapter returned nothing for this episode.',retryable:true,limit:false};
   limited||=failure.limit===true;
   const wait=settings.retryMinutes[want.attempts];
   const retryAt=failure.retryable!==false&&wait!==undefined?now()+wait*60000:null;
   store.failWant(want,{code:failure.code,message:failure.message,retryAt});
  }
  const ok=done.size>0;
  store.addAttempt({at:started,platform:group.platform,workId:group.workId,episodes:episodes.join(','),outcome:done.size===wants.length?'ok':ok?'partial':'failed',
   code:failures[0]?.code,durationMs:now()-started,bytes,engineRevision:result.engineRevision});
  if(ok)breaker.strikes=0;
  else if(limited)breaker.strikes++;
  if(breaker.strikes>=settings.breakerRuns){
   breaker.until=now()+settings.breakerMinutes*60000;breaker.strikes=0;
   log({level:'warn',event:'breaker-open',until:breaker.until});
  }
  log({level:'info',event:'run-finished',runId,platform:group.platform,work:group.workId,episodes:episodes.length,ok:done.size,bytes,ms:now()-started});
 }

 async function sweep(){
  const t=now();
  if(t-lastSweep<600000)return;
  lastSweep=t;
  store.expireObjects(t);
  store.prune(new Date(t-90*86400000).toISOString().slice(0,10),t-90*86400000);
 }

 return {
  pump,
  /** Release leftover work from a crashed process and begin the periodic loop. */
  async start(tickMs){
   store.releaseRunning();
   await mkdir(options.workDir,{recursive:true,mode:0o700});
   for(const name of await readdir(options.workDir))await rm(join(options.workDir,name),{recursive:true,force:true});
   timer=setInterval(()=>{pump().catch(error=>log({level:'error',event:'pump-failed',message:String(error?.message??error)}));sweep().catch(()=>{});},tickMs);
   timer.unref?.();
   await pump();
  },
  /** Stop starting runs, cancel the running ones and wait for them. */
  async stop(){
   stopped=true;
   if(timer)clearInterval(timer);
   for(const r of running.values())r.controller.abort(new Error('service stopping'));
   await Promise.allSettled([...running.values()].map(r=>r.promise));
  },
  /** @returns {{running:number,breakerUntil:number|null,queued:number,failed:number}} Counts for the status route. */
  status(){
   const counts=store.wantCounts();
   return {running:running.size,breakerUntil:breaker.until>now()?breaker.until:null,queued:counts.queued,failed:counts.failed};
  },
 };
}
