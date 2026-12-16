/** Private, immutable request reservations and provider-reported token usage. */
import {randomUUID} from 'node:crypto';
import {mkdir,open,link,readFile,rm,lstat,realpath} from 'node:fs/promises';
import {isAbsolute,join,dirname,resolve} from 'node:path';
import {validId} from './store.mjs';
import {DAY,SUMMARIES,UUID,addSummary,canonical,count,createUsageReader,emptySummary,newestPage,publicSummary} from './usage-ledger-reader.mjs';

const COUNT_KEYS=['prompt_tokens','completion_tokens','total_tokens','input_tokens','output_tokens','prompt_cache_hit_tokens','prompt_cache_miss_tokens','reasoning_tokens'];
const DETAILS={prompt_tokens_details:['cached_tokens','audio_tokens'],completion_tokens_details:['reasoning_tokens','audio_tokens','accepted_prediction_tokens','rejected_prediction_tokens'],input_tokens_details:['cached_tokens','audio_tokens'],output_tokens_details:['reasoning_tokens','audio_tokens']};
// About a year of 270 accounts; one entry holds a stamp and eleven numbers.
const MAX_SETTLED_DAYS=100000;
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const safeId=value=>typeof value==='string'&&/^[a-z0-9][a-z0-9._:/@+-]{0,255}$/i.test(value)?value:null;
const same=(a,b)=>canonical(a)===canonical(b);

/** Expected ledger failure with a fixed public error code. */
export class UsageLedgerError extends Error{
 constructor(code,status=503){super(code);this.code=code;this.status=status;}
}
function invalid(){throw new UsageLedgerError('invalid_usage_query',400);}
async function readJson(file){try{return JSON.parse(await readFile(file,'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}}
async function syncDirectory(dir){if(process.platform==='win32')return;const handle=await open(dir,'r');try{await handle.sync();}finally{await handle.close();}}
async function publish(file,value){
 await mkdir(dirname(file),{recursive:true,mode:0o700});const temp=file+'.'+randomUUID()+'.tmp';
 try{
  const handle=await open(temp,'wx',0o600);try{await handle.writeFile(canonical(value)+'\n');await handle.sync();}finally{await handle.close();}
  try{await link(temp,file);}catch(error){if(error.code!=='EEXIST')throw error;const previous=await readJson(file);if(!same(previous,value))throw new UsageLedgerError('usage_record_conflict',409);}
  await syncDirectory(dirname(file));
 }finally{await rm(temp,{force:true});}
}
function usageFields(value){
 if(!object(value))return null;const result={};
 for(const key of COUNT_KEYS)if(count(value[key]))result[key]=value[key];
 for(const [key,names]of Object.entries(DETAILS))if(object(value[key])){const details={};for(const name of names)if(count(value[key][name]))details[name]=value[key][name];if(Object.keys(details).length)result[key]=details;}
 return Object.keys(result).length?result:null;
}
function day(value){if(typeof value!=='string'||!DAY.test(value)||!Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,10)!==value)invalid();return value;}
function queryOptions(options,now,maxQueryDays,maxAllAccountsDays){
 const longest=options.accountId===undefined?Math.min(maxQueryDays,maxAllAccountsDays):maxQueryDays;
 const to=options.to===undefined?new Date(now()).toISOString().slice(0,10):day(options.to);
 const from=options.from===undefined?new Date(Date.parse(to)-(Math.min(30,longest)-1)*86400000).toISOString().slice(0,10):day(options.from);
 if(from>to||(Date.parse(to)-Date.parse(from))/86400000>=maxQueryDays)invalid();
 if((Date.parse(to)-Date.parse(from))/86400000>=longest)throw Object.assign(new UsageLedgerError('usage_range_too_long',400),{maxDays:longest});
 const limit=options.limit===undefined?50:Number(options.limit);if(!Number.isSafeInteger(limit)||limit<1||limit>100)invalid();
 if(options.accountId!==undefined&&!validId(options.accountId))invalid();
 let cursor=null;
 if(options.cursor!==undefined){try{cursor=JSON.parse(Buffer.from(options.cursor,'base64url').toString('utf8'));}catch(error){void error;invalid();}
  if(!Array.isArray(cursor)||cursor.length!==3||typeof cursor[0]!=='string'||!validId(cursor[1])||!UUID.test(cursor[2]))invalid();}
 return {from,to,limit,cursor,accountId:options.accountId};
}

/** Open a single gateway's durable usage root; HTTP retries remain separate reservations.
 * @param {string} root Absolute private directory outside the release tree.
 * @param {object} options Clock, maximum query days, default-visible failure reporter, record reader and scan limits:
 * concurrent distinct scans, concurrent heavy scans, the records still to read that make a scan heavy, and the days one query
 * over all accounts may cover; a single account may cover maxQueryDays.
 * @returns {Promise<object>} Reservation, settlement, query and flush operations.
 */
export async function openUsageLedger(root,{now=Date.now,maxQueryDays=366,onError=()=>console.error('[muse-usage] Persistence failed; requests remain unconfirmed. Inspect the usage ledger before retrying.'),reader=createUsageReader(),maxScans=16,maxHeavyScans=4,heavyRecords=100000,maxAllAccountsDays=7}={}){
 if(!isAbsolute(root)||!Number.isSafeInteger(maxQueryDays)||maxQueryDays<1||maxQueryDays>3660||[maxScans,maxHeavyScans,heavyRecords,maxAllAccountsDays].some(value=>!Number.isSafeInteger(value)||value<1))throw new Error('Invalid usage ledger configuration');
 root=resolve(root);await mkdir(root,{recursive:true,mode:0o700});const info=await lstat(root),actual=await realpath(root);
 if(!info.isDirectory()||info.isSymbolicLink()||(process.platform==='win32'?actual.toLowerCase()!==root.toLowerCase():actual!==root)||(process.platform!=='win32'&&(info.mode&0o077)!==0))throw new Error('Usage ledger root must be private');
 const manifest=join(root,'schema.json'),expected={version:1};await publish(manifest,expected);const active=new Map(),waiters=new Set();let failure=false,tail=Promise.resolve();
 const failed=error=>{failure=true;try{onError();}catch(reportError){void reportError;console.error('[muse-usage] Persistence failure reporting failed; inspect the usage ledger.');}return error instanceof UsageLedgerError?error:new UsageLedgerError('usage_unavailable');};
 function write(fn){reader.writing(1);const run=tail.then(fn).finally(()=>reader.writing(-1));tail=run.catch(error=>{void error;});return run.catch(error=>{throw failed(error);});}
 const folder=ticket=>join(root,ticket.startedAt.slice(0,10),ticket.accountId,ticket.requestId);
 const today=()=>new Date(now()).toISOString().slice(0,10),accountDay=(day,accountId)=>day+'/'+accountId;
 // Unsettled reservations per day and account; a past day without any can no longer change.
 const unsettled=new Map(),reading=new Set();
 function reserve(ticket){
  const place=accountDay(ticket.startedAt.slice(0,10),ticket.accountId);active.set(ticket.requestId,place);unsettled.set(place,(unsettled.get(place)??0)+1);
  for(const watch of reading)if(watch.place===place)watch.pending.add(ticket.requestId);
 }
 function settle(requestId){
  const place=active.get(requestId);if(place!==undefined){active.delete(requestId);const left=unsettled.get(place)-1;if(left)unsettled.set(place,left);else unsettled.delete(place);}
  for(const wake of waiters)wake();waiters.clear();
 }
 // Summaries of unchangeable account days, oldest dropped first. The stamp changes when a record directory is added or removed.
 // The reader also saves them under SUMMARIES, so a restarted gateway does not read settled days again.
 const settledDays=new Map(),running=new Map();let summaryWarning=false;
 function remember(place,entry){settledDays.delete(place);settledDays.set(place,entry);if(settledDays.size>MAX_SETTLED_DAYS)settledDays.delete(settledDays.keys().next().value);}
 function summariesFailed(){
  if(summaryWarning)return;summaryWarning=true;
  console.error('[muse-usage] Saved day totals could not be read or written; settled days are read from their records, which is slower. Check that '+join(root,SUMMARIES)+' is a private directory writable by the gateway.');
 }
 function claimHeavy(scan){
  const heavy=[...running.values()].filter(other=>other!==scan&&other.heavy),owners=new Set([...scan.waiters].map(waiter=>waiter.owner).filter(owner=>owner!==null));
  if(heavy.length>=maxHeavyScans||heavy.some(other=>[...other.waiters].some(waiter=>owners.has(waiter.owner))))throw new UsageLedgerError('usage_busy',429);
  scan.heavy=true;
 }
 /** Read one account day; a record without a result is pending if its request was active at any time during the read. */
 async function readAccountDay(job,place){
  const watch={place,pending:new Set([...active].filter(([,at])=>at===place).map(([requestId])=>requestId))};reading.add(watch);
  let part;try{part=await reader.read(job);}finally{reading.delete(watch);}
  if(part.cancelled)throw new UsageLedgerError('usage_cancelled',499);
  const pending=new Set(part.open.filter(requestId=>watch.pending.has(requestId)));
  for(const item of part.items)if(pending.has(item.requestId))item.state='pending';
  if(part.summary!==null){part.summary.unknownRequests-=pending.size;part.summary.pendingRequests+=pending.size;}
  return part;
 }
 async function scanUsage(q,scan,earlier){
  const {signal,cancelled}=scan,summary=emptySummary(),page=newestPage(q.limit,q.cursor);
  try{
   const {rows,summaryFailed}=await reader.list({root,from:q.from,to:q.to,accountId:q.accountId,before:today()});signal.throwIfAborted();if(summaryFailed)summariesFailed();
   for(const row of rows){
    const place=accountDay(row.day,row.accountId),cached=settledDays.get(place);
    // A packed day's saved totals are final: neither totals remembered from a read that the packing overtook, nor a reservation this
    // gateway still holds for that day, replace them (its records are gone, so reading them would count the day as zero).
    if(row.archived)row.known=row.saved;
    else if(cached?.stamp===row.stamp)row.known=cached.summary;
    else if(row.saved!==null&&!unsettled.has(place)){row.known=row.saved;remember(place,{stamp:row.stamp,summary:row.saved});}
    else row.known=null;
   }
   const unread=rows.reduce((total,row)=>row.known===null?total+(row.records??heavyRecords+1):total,0);
   // Arrival order decides between heavy scans, not the order in which their directories finish listing.
   if(unread>heavyRecords){await Promise.all(earlier);signal.throwIfAborted();claimHeavy(scan);}
   scan.planned.resolve();
   for(const {day,accountId,stamp,known}of rows){
    signal.throwIfAborted();
    const place=accountDay(day,accountId),wanted=page.wants(day);
    if(known!==null)addSummary(summary,known);
    if(known!==null&&!wanted)continue;
    const unchangeable=day<today()&&!unsettled.has(place);
    // Requests of another gateway process on this root are not in unsettled, so a day with unfinished records is saved only once none can still be running.
    const save=known===null&&unchangeable?{stamp,settledLongAgo:day<new Date(now()-86400000).toISOString().slice(0,10)}:null;
    const part=await readAccountDay({root,day,accountId,totals:known===null,page:wanted?{limit:q.limit,cursor:q.cursor}:null,cancelled,save},place);
    if(part.saved===false)summariesFailed();
    for(const item of part.items)if(page.accepts(item))page.insert(day,item);
    if(known===null){addSummary(summary,part.summary);if(unchangeable)remember(place,{stamp,summary:part.summary});}
   }
  }catch(error){
   if(signal.aborted)throw new UsageLedgerError('usage_cancelled',499);
   if(error.code==='usage_busy')throw error;
   throw failed(error.code==='usage_corrupt'?new UsageLedgerError('usage_corrupt'):error);
  }finally{scan.planned.resolve();}
  return {version:1,coverage:{transport:'relay-only',direct:'unobserved'},from:q.from,to:q.to,summary:publicSummary(summary),...page.result(),health:{state:failure?'degraded':'ok'}};
 }
 /** Wait for a shared scan; the scan stops when its last waiter leaves. */
 function follow(scan,{signal,owner}){
  const waiter={owner};scan.waiters.add(waiter);
  return new Promise((resolve,reject)=>{
   const leave=()=>{signal?.removeEventListener('abort',abandon);scan.waiters.delete(waiter);};
   const abandon=()=>{
    leave();reject(new UsageLedgerError('usage_cancelled',499));
    if(!scan.waiters.size){if(running.get(scan.id)===scan)running.delete(scan.id);Atomics.store(scan.cancelled,0,1);scan.controller.abort();}
   };
   signal?.addEventListener('abort',abandon,{once:true});
   // Each caller owns its copy; callers strip fields from the reply.
   scan.result.then(value=>{leave();resolve(structuredClone(value));},error=>{leave();reject(error);});
  });
 }
 return {
  async begin({accountId,requestId,clientRequestId=null,channel,route=null}){
   if(!validId(accountId)||!UUID.test(requestId)||clientRequestId!==null&&!UUID.test(clientRequestId)||!['cloud-relay','desktop-relay'].includes(channel)||route!==null&&!/^[a-z][a-z0-9-]{0,63}$/.test(route))throw new UsageLedgerError('invalid_usage_reservation',400);
   // Correlation and route fields are stored only after provider-secret scrubbing at settlement.
   const ticket={version:1,accountId,requestId,clientRequestId:null,channel,route:null,startedAt:new Date(now()).toISOString()};
   reserve(ticket);
   try{await write(async()=>{await publish(join(folder(ticket),'request.json'),ticket);await syncDirectory(dirname(folder(ticket)));await syncDirectory(dirname(dirname(folder(ticket))));await syncDirectory(root);});return ticket;}
   catch(error){settle(requestId);throw error;}
  },
  async finish(ticket,metadata){
   if(!validId(ticket?.accountId)||!UUID.test(ticket?.requestId)||metadata?.server_request_id!==ticket.requestId)throw new UsageLedgerError('invalid_usage_reservation',400);
   const usage=usageFields(metadata.usage),errorKind=['request_rejected','upstream_http','invalid_content_type','transport','cancelled'].includes(metadata.error_kind)?metadata.error_kind:null;
   const result={version:1,requestId:ticket.requestId,finishedAt:new Date(now()).toISOString(),
    clientRequestId:typeof metadata.client_request_id==='string'&&UUID.test(metadata.client_request_id)?metadata.client_request_id:null,
    route:typeof metadata.route==='string'&&/^[a-z][a-z0-9-]{0,63}$/.test(metadata.route)?metadata.route:null,
    state:errorKind?'failed':metadata.client_status===200&&(metadata.done||metadata.eof)?'completed':'unknown',
    usage,usageStatus:usage===null?'unreported':metadata.done||metadata.eof?'reported':'partial',
    requestedModel:safeId(metadata.requested_model),forwardedModel:safeId(metadata.forwarded_model),responseModel:safeId(metadata.response_model),
    providerResponseId:safeId(metadata.response_id),upstreamRequestId:typeof metadata.upstream_request_id==='string'&&/^[A-Za-z0-9_-]{8,80}$/.test(metadata.upstream_request_id)?metadata.upstream_request_id:null,
    upstreamStatus:metadata.upstream_status??null,clientStatus:metadata.client_status??null,errorKind,
    observationTruncated:metadata.observation_truncated===true};
   try{await write(async()=>{const file=join(folder(ticket),'result.json'),previous=await readJson(file);if(previous){if(!same({...previous,finishedAt:null},{...result,finishedAt:null}))throw new UsageLedgerError('usage_record_conflict',409);return;}
     if(!same(await readJson(join(folder(ticket),'request.json')),ticket))throw new UsageLedgerError('usage_reservation_missing');await publish(file,result);});}
   finally{settle(ticket.requestId);}
  },
  /** Read one page and the totals of a range. Identical concurrent queries share one scan.
   * @param {object} options Range, page and optional account filter.
   * @param {object} caller Cancellation, and the signed-in account that may run one heavy scan at a time.
   * @returns {Promise<object>} Page, totals and ledger health; rejects with usage_busy instead of queueing.
   */
  async query(options={},{signal,owner=null}={}){
   const q=queryOptions(options,now,maxQueryDays,maxAllAccountsDays);if(signal?.aborted)throw new UsageLedgerError('usage_cancelled',499);
   const id=canonical([q.from,q.to,q.limit,q.cursor,q.accountId??null]);let scan=running.get(id);
   if(scan===undefined){
    if(running.size>=maxScans)throw new UsageLedgerError('usage_busy',429);
    const earlier=[...running.values()].map(other=>other.planned.promise);
    const controller=new AbortController();
    scan={id,controller,signal:controller.signal,cancelled:new Int32Array(new SharedArrayBuffer(4)),waiters:new Set(),heavy:false,planned:Promise.withResolvers()};running.set(id,scan);
    scan.result=scanUsage(q,scan,earlier).finally(()=>{if(running.get(id)===scan)running.delete(id);});
   }
   return await follow(scan,{signal,owner});
  },
  async flush(){await tail;while(active.size)await new Promise(resolve=>waiters.add(resolve));await tail;if(failure)throw new UsageLedgerError('usage_unavailable');},
 };
}
