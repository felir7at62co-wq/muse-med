/**
 * 剧变's own charge for each chat call (owner 12-04: 「都是请求会返回金额的」, charge what 剧变 charged). 剧变 (new-api) does not put
 * the amount in the chat answer; it writes one consume entry per call to its call log, which the gateway reads with the same 剧变
 * key it sends chat with (`GET <origin>/api/log/token`, newest entries first, at most 1000 per read). An entry names the call's
 * `request_id` (the `X-Oneapi-Request-Id` the gateway records as `upstream_request_id`) and its `quota`, which 剧变 converts at
 * `quotaPerYuan` quota per 元. The reader hands each new or changed consume entry to `onEntries`; an entry that later changes
 * (剧变 reconciling a call with its own supplier) is handed over again. The log has no paging or time filter (it ignores every
 * query parameter), so an entry that falls out of the newest 1000 before the next read is never seen and the caller keeps its list
 * price for it. 剧变 limits these reads per address (about 20 in 20 minutes on 12-04) and answers 429 with `Retry-After` beyond
 * that. The reader therefore makes at most `reads` reads in any `windowMs`, at least `windowMs / reads` apart, so the budget
 * lasts the whole window and never forces a pause longer than the log covers; otherwise it reads again when 60% of the time the
 * last read covered (its newest entry's time minus its oldest's) has passed, but never later than `maxIntervalMs`; after a 429 it
 * makes no read until `Retry-After` has passed (at most an hour). When the newest 1000 entries cover less than
 * `windowMs / reads`, reads miss entries however they are spaced. Two reads that share no request id mean entries were missed
 * between them; that is reported once per streak, and again when reads overlap.
 *
 * An asynchronous task (a Seedance video) is logged twice, and both entries name `other.task_id`: at submit, a consume entry with
 * `other.is_task` and no `other.actual_quota` (its `request_id` is the submit's) pre-charges as 1080p with 729000 tokens, 37.179
 * 元 for Seedance 2.0 on 12-05; when the task ends, an entry under a new request id, a refund (type 6) on 12-05, carries the
 * task's whole charge as `other.actual_quota`. The reader never hands over a pre-charge: it remembers the pre-charge's request id
 * by task id and hands over the settlement's `actual_quota` under that request id, so the refund offsets the pre-charge. A
 * settlement whose pre-charge it never read (the pre-charge fell out of the newest 1000 between reads, or came before this start)
 * is dropped.
 *
 * With the owner's 剧变 access token (connector `jubian-billing`: the token and the 剧变 user id it belongs to), the gateway reads
 * the owner's personal log instead (`GET <origin>/api/log/self`): consume entries between two times, 100 per page, newest first,
 * limited only by 剧变's per-address limit for its whole `/api`. Each read covers the time since the last complete read plus an
 * overlap, so no entry is missed while the token works; {@link createSupplierSource} switches between the two logs. The personal
 * log is asked for consume entries only, so it skips a task's pre-charge like the call log but never sees the task's settlement.
 */
import {UPSTREAM_REQUEST_ID} from './model-request-metadata.mjs';
import {MICROS_PER_YUAN} from './credit-store.mjs';
import {ConnectorUpstreamError} from './connector-upstreams.mjs';

const CONSUME=2,REFUND=6,TASK_ID=/^[A-Za-z0-9_-]{1,128}$/,MAX_BYTES=16*1024*1024,MAX_SEEN=20000,MAX_QUIET_MS=3600000,COVER_SHARE=0.6;
/** Connector id of the owner's 剧变 access token. */
export const SUPPLIER_ACCESS_CONNECTOR='jubian-billing';
// 剧变 (new-api) answers at most 100 entries per page of the personal log.
const SELF_PAGE_SIZE=100;
// Entries are read up to this many seconds before now, so an entry written while pages are read cannot move a read page.
const SELF_SETTLE_SECONDS=2;
// Default reach of each personal-log read before the last one ended: 剧变 logs some image calls at 0 and fills in the amount on the same
// entry minutes later (1.5–7 minutes on 12-05), and only a read whose window still holds the entry sees the new amount.
const SELF_OVERLAP_MS=900000;

/**
 * Resolve the reader's settings from the gateway environment; none when `MUSE_CREDIT_SUPPLIER_LOG` is unset.
 * @param {Record<string,string|undefined>} env Process environment.
 * @returns {{route:string,model:string,maxIntervalMs:number,reads:number,windowMs:number,unmatchedMs:number,imageWaitMs:number,quotaPerYuan:number,selfIntervalMs:number,selfOverlapMs:number,selfPagesPerMinute:number,selfMaxPages:number}|null}
 *   Settings: the `route/model` (the route ends at the first `/`) whose 剧变 address and key read the log, the longest wait
 *   between reads, how many reads any window of `windowMs` may hold, how long a charge waits for its entry before it is
 *   reported as unmatched (it stays `estimated`), how long an image waits for an amount above ¥0 before it is charged its quote
 *   (`MUSE_CREDIT_SUPPLIER_IMAGE_WAIT_MS`, default one hour), 剧变's quota per 元, and for the personal log: the time between reads, how far
 *   each read reaches back before the last one ended, how many pages any minute may hold and how many pages one read may take.
 * @throws {Error} A malformed value, too few reads per window to read every `maxIntervalMs`, or the retired
 *   `MUSE_CREDIT_SUPPLIER_FALLBACK_MS`.
 */
export function resolveSupplierChargeOptions(env){
 const value=env.MUSE_CREDIT_SUPPLIER_LOG;
 if(value===undefined||value==='')return null;
 const match=/^([a-z0-9][a-z0-9-]{0,63})\/([A-Za-z0-9][A-Za-z0-9._:@+/-]{0,199})$/.exec(value);
 if(!match)throw Error('MUSE_CREDIT_SUPPLIER_LOG must be <route>/<model>');
 if(env.MUSE_CREDIT_SUPPLIER_FALLBACK_MS!==undefined)throw Error('MUSE_CREDIT_SUPPLIER_FALLBACK_MS is retired: charges no longer keep the list price; set MUSE_CREDIT_SUPPLIER_UNMATCHED_MS');
 const number=(name,fallback,min,max)=>{
  const raw=env[name];const parsed=raw===undefined||raw===''?fallback:Number(raw);
  if(!Number.isSafeInteger(parsed)||parsed<min||parsed>max)throw Error(`${name} must be a whole number from ${min} to ${max}`);
  return parsed;
 };
 const options={route:match[1],model:match[2],maxIntervalMs:number('MUSE_CREDIT_SUPPLIER_LOG_MS',90000,5000,600000),
  reads:number('MUSE_CREDIT_SUPPLIER_LOG_READS',16,1,1000),windowMs:number('MUSE_CREDIT_SUPPLIER_LOG_WINDOW_MS',1200000,60000,86400000),
  unmatchedMs:number('MUSE_CREDIT_SUPPLIER_UNMATCHED_MS',600000,60000,86400000),imageWaitMs:number('MUSE_CREDIT_SUPPLIER_IMAGE_WAIT_MS',3600000,60000,86400000),quotaPerYuan:number('MUSE_CREDIT_SUPPLIER_QUOTA_PER_YUAN',500000,1,1e12),
  selfIntervalMs:number('MUSE_CREDIT_SUPPLIER_SELF_MS',60000,10000,600000),selfOverlapMs:number('MUSE_CREDIT_SUPPLIER_SELF_OVERLAP_MS',SELF_OVERLAP_MS,0,3600000),
  selfPagesPerMinute:number('MUSE_CREDIT_SUPPLIER_SELF_PAGES_PER_MINUTE',40,1,600),selfMaxPages:number('MUSE_CREDIT_SUPPLIER_SELF_MAX_PAGES',40,1,1000)};
 if(Math.ceil(options.windowMs/options.reads)>options.maxIntervalMs)throw Error(`MUSE_CREDIT_SUPPLIER_LOG_READS (${options.reads}) is too few to read every MUSE_CREDIT_SUPPLIER_LOG_MS (${options.maxIntervalMs}) within MUSE_CREDIT_SUPPLIER_LOG_WINDOW_MS (${options.windowMs})`);
 return options;
}

/**
 * An entry's `other` detail: 剧变's free-form JSON, parsed when it is a string of at most 64 KiB.
 * @param {object} row Call-log entry.
 * @returns {object|null} The parsed object, or null when it is absent, too long or unreadable.
 */
function detailOf(row){
 if(typeof row.other!=='string'||row.other.length>65536)return null;
 try{const value=JSON.parse(row.other);return value&&typeof value==='object'?value:null;}
 catch(error){void error;/* `other` is free-form; an unreadable one counts as absent. */return null;}
}
const microsOf=(quota,quotaPerYuan)=>Math.ceil(quota*MICROS_PER_YUAN/quotaPerYuan);
const modelOf=row=>typeof row.model_name==='string'?row.model_name.slice(0,200):null;

/**
 * The consume entries of one call-log answer, checked field by field; anything else in an entry is ignored. Task entries
 * (`other.is_task`) are left to parseSupplierTasks.
 * @param {unknown} body Parsed JSON answer.
 * @param {{quotaPerYuan:number}} options 剧变's quota per 元.
 * @returns {{requestId:string,micros:number,model:string|null,reconciled:boolean}[]} Calls with 剧变's charge in micro-yuan.
 * @throws {Error} When the answer is not a successful entry list.
 */
export function parseSupplierLog(body,{quotaPerYuan}){
 if(!body||typeof body!=='object'||body.success!==true||!Array.isArray(body.data))throw Error('unexpected call-log answer');
 const out=[];
 for(const row of body.data){
  if(!row||typeof row!=='object'||row.type!==CONSUME||typeof row.request_id!=='string'||!UPSTREAM_REQUEST_ID.test(row.request_id))continue;
  if(!Number.isSafeInteger(row.quota)||row.quota<0)continue;
  const detail=detailOf(row);
  if(detail?.is_task===true)continue;
  out.push({requestId:row.request_id,micros:microsOf(row.quota,quotaPerYuan),model:modelOf(row),reconciled:detail?.upstream_reconcile==='done'});
 }
 return out;
}

/**
 * The task entries of a call-log answer that parseSupplierLog accepted: pre-charges (consume entries with `other.is_task`, a
 * `task_id` and no `actual_quota`) and settlements (consume or refund entries with `other.is_task`, a `task_id` and a whole
 * `actual_quota`), newest first as the log lists them.
 * @param {{data:unknown[]}} body Call-log answer.
 * @param {{quotaPerYuan:number}} options 剧变's quota per 元.
 * @returns {{preCharges:{task:string,requestId:string}[],settlements:{task:string,micros:number,model:string|null}[]}} Pre-charges by
 *   the submit's request id, and each settled task's whole charge in micro-yuan.
 */
export function parseSupplierTasks(body,{quotaPerYuan}){
 const preCharges=[],settlements=[];
 for(const row of body.data){
  if(!row||typeof row!=='object'||row.type!==CONSUME&&row.type!==REFUND)continue;
  const detail=detailOf(row);
  if(detail?.is_task!==true||typeof detail.task_id!=='string'||!TASK_ID.test(detail.task_id))continue;
  if(detail.actual_quota!==undefined){
   if(Number.isSafeInteger(detail.actual_quota)&&detail.actual_quota>=0)settlements.push({task:detail.task_id,micros:microsOf(detail.actual_quota,quotaPerYuan),model:modelOf(row)});
  }else if(row.type===CONSUME&&typeof row.request_id==='string'&&UPSTREAM_REQUEST_ID.test(row.request_id))preCharges.push({task:detail.task_id,requestId:row.request_id});
 }
 return {preCharges,settlements};
}

/**
 * How much time one successful call-log answer covers, and the request ids it names.
 * @param {{data:unknown[]}} body A call-log answer that parseSupplierLog accepted.
 * @returns {{coveredMs:number|null,requestIds:Set<string>}} Newest minus oldest `created_at` (seconds) in milliseconds, null with
 *   fewer than two timed entries; the ids of every entry type.
 */
export function logCoverage(body){
 let newest=-Infinity,oldest=Infinity,timed=0;const requestIds=new Set();
 for(const row of body.data){
  if(!row||typeof row!=='object')continue;
  if(Number.isSafeInteger(row.created_at)){timed++;newest=Math.max(newest,row.created_at);oldest=Math.min(oldest,row.created_at);}
  if(typeof row.request_id==='string'&&UPSTREAM_REQUEST_ID.test(row.request_id))requestIds.add(row.request_id);
 }
 return {coveredMs:timed<2?null:(newest-oldest)*1000,requestIds};
}

/**
 * How long a 429 answer's `Retry-After` (whole seconds or an HTTP date) asks to wait, at most MAX_QUIET_MS.
 * @param {string|null} value Header value.
 * @param {number} at Current time in epoch milliseconds.
 * @returns {number|null} Milliseconds, or null when the header is absent or unreadable.
 */
export function retryAfterMs(value,at){
 if(value===null)return null;
 const text=value.trim();
 const ms=/^\d{1,9}$/.test(text)?Number(text)*1000:Date.parse(text)-at;
 return Number.isFinite(ms)?Math.min(Math.max(ms,0),MAX_QUIET_MS):null;
}

/**
 * Read 剧变's call log on a schedule that stays inside its read limit.
 * @param {{origin:string,apiKey:string,maxIntervalMs:number,reads:number,windowMs:number,quotaPerYuan:number,onEntries:(entries:object[])=>void,onTick?:()=>void,fetch?:typeof fetch,timeoutMs?:number,now?:()=>number,setTimeout?:typeof setTimeout,clearTimeout?:typeof clearTimeout}} options
 *   剧变's origin (no `/v1`), its key, the longest wait between reads, the reads allowed in any `windowMs`, quota per 元, the
 *   receiver of new or changed entries, what runs after every scheduled read whether or not it succeeded, and test seams.
 * @returns {{poll:()=>Promise<number>,start:()=>void,stop:()=>void}} One read now (resolves to the number of entries handed over;
 *   0 without a request while a `Retry-After` runs), and the schedule: the first read at start, each next one as described above.
 */
export function createSupplierCharges({origin,apiKey,maxIntervalMs,reads,windowMs,quotaPerYuan,onEntries,onTick=()=>{},fetch:request=globalThis.fetch,timeoutMs=15000,now=Date.now,setTimeout:later=setTimeout,clearTimeout:cancel=clearTimeout}){
 const url=new URL('/api/log/token',origin);
 if(url.protocol!=='https:')throw Error('the 剧变 call log must be read over https');
 const paceMs=Math.ceil(windowMs/reads),sent=[],seen=new Map(),taskRequests=new Map();
 let failing=false,quietUntil=0,coveredMs=null,previousIds=null,gaps=0,timer,run=0;
 async function poll(){
  if(now()<quietUntil)return 0;
  sent.push(now());if(sent.length>reads)sent.shift();
  let entries,coverage,tasks;
  try{
   const response=await request(url,{headers:{authorization:'Bearer '+apiKey,accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(timeoutMs)});
   if(!response.ok){
    const wait=response.status===429?retryAfterMs(response.headers.get('retry-after'),now()):null;
    if(wait!==null)quietUntil=now()+wait;
    throw Object.assign(Error('status'),{status:wait===null?response.status:`${response.status}, next read in ${Math.ceil(wait/1000)} s`});
   }
   const text=await response.text();if(text.length>MAX_BYTES)throw Error('answer too large');
   const body=JSON.parse(text);entries=parseSupplierLog(body,{quotaPerYuan});coverage=logCoverage(body);tasks=parseSupplierTasks(body,{quotaPerYuan});
  }catch(error){
   // A failed fetch is a TypeError whose cause names the network error (ENOTFOUND, ECONNRESET, ...); the code says more.
   if(!failing)console.error('[muse-credit] 剧变 call log unreadable ('+String(error?.status??error?.cause?.code??error?.name??'error')+'); charges stay estimated until it reads again');
   failing=true;coveredMs=null;return 0;
  }
  if(failing)console.log('[muse-credit] 剧变 call log readable again');
  failing=false;coveredMs=coverage.coveredMs;
  if(previousIds?.size&&coverage.requestIds.size&&![...coverage.requestIds].some(id=>previousIds.has(id))){
   if(!gaps++)console.error('[muse-credit] 剧变 call log moved past entries between two reads; calls in between stay estimated, unmatched');
  }else if(previousIds&&gaps){console.log(`[muse-credit] 剧变 call log reads overlap again after ${gaps} gap(s)`);gaps=0;}
  previousIds=coverage.requestIds;
  // A task's pre-charge is never a charge of its own; its settlement is handed over under the pre-charge's request id.
  for(const {task,requestId} of tasks.preCharges)if(!taskRequests.has(task))taskRequests.set(task,requestId);
  while(taskRequests.size>MAX_SEEN)taskRequests.delete(taskRequests.keys().next().value);
  const settledTasks=new Set();
  for(const {task,micros,model} of tasks.settlements){
   const requestId=taskRequests.get(task);
   if(requestId===undefined||settledTasks.has(task))continue;
   settledTasks.add(task);entries.push({requestId,micros,model,reconciled:false});
  }
  const fresh=entries.filter(entry=>seen.get(entry.requestId)!==entry.micros);
  for(const entry of fresh){seen.delete(entry.requestId);seen.set(entry.requestId,entry.micros);}
  while(seen.size>MAX_SEEN)seen.delete(seen.keys().next().value);
  if(fresh.length)onEntries(fresh);
  return fresh.length;
 }
 function nextDelay(at){
  const wanted=coveredMs===null?maxIntervalMs:Math.min(maxIntervalMs,Math.max(paceMs,Math.floor(coveredMs*COVER_SHARE)));
  let next=Math.max(at+wanted,quietUntil,(sent.at(-1)??-Infinity)+paceMs);
  if(sent.length>=reads)next=Math.max(next,sent[sent.length-reads]+windowMs);
  return next-at;
 }
 function schedule(ms,own){
  timer=later(()=>{poll().finally(()=>{onTick();if(own===run)schedule(nextDelay(now()),own);});},ms);timer.unref?.();
 }
 return {poll,
  start(){if(timer)return;schedule(0,++run);},
  stop(){if(timer)cancel(timer);timer=undefined;run++;}};
}

/**
 * One page of 剧变's personal log (new-api `{success, data:{page, page_size, total, items}}`), checked field by field.
 * @param {unknown} body Parsed JSON answer.
 * @param {{quotaPerYuan:number}} options 剧变's quota per 元.
 * @returns {{entries:{requestId:string,micros:number,model:string|null,reconciled:boolean}[],items:number,total:number|null}}
 *   The page's consume entries, how many items of any kind it held, and how many entries the query matches by 剧变's count
 *   (剧变 stops counting at 10000), null when absent.
 * @throws {Error} When the answer is not a successful page.
 */
export function parseSelfLogPage(body,{quotaPerYuan}){
 const data=body&&typeof body==='object'?body.data:undefined;
 if(body?.success!==true||!data||typeof data!=='object'||!Array.isArray(data.items))throw Error('unexpected personal log answer');
 return {entries:parseSupplierLog({success:true,data:data.items},{quotaPerYuan}),items:data.items.length,total:Number.isSafeInteger(data.total)&&data.total>=0?data.total:null};
}

/**
 * The text the connector store seals for the owner's 剧变 access token.
 * @param {{user:number,token:string}} access 剧变 user id and access token.
 * @returns {string} JSON that {@link readSupplierAccess} reads back.
 */
export function supplierAccessSecret({user,token}){return JSON.stringify({user,token});}

/**
 * The owner's saved 剧变 access token, unless none is saved, 剧变 refused it, or it cannot be read.
 * @param {{configured:boolean,credential?:(account:string,connector:string)=>({token:string,revision:string,state:string}|null)}} store Connector store.
 * @param {string|undefined} owner Owner account id (`MUSE_OWNER_ACCOUNT_ID`).
 * @returns {{user:number,token:string,revision:string,state:string}|null} The 剧变 user id, the token, its store revision and state.
 */
export function readSupplierAccess(store,owner){
 if(owner===undefined||!store?.configured)return null;
 let saved;
 try{saved=store.credential(owner,SUPPLIER_ACCESS_CONNECTOR);}catch(error){void error;/* A token sealed under another key cannot be opened; it reads as none. */return null;}
 if(!saved||saved.state==='expired')return null;
 let value;
 try{value=JSON.parse(saved.token);}catch(error){void error;/* Only supplierAccessSecret writes this connector; any other text reads as none. */return null;}
 return Number.isSafeInteger(value?.user)&&value.user>0&&typeof value?.token==='string'&&value.token?{user:value.user,token:value.token,revision:saved.revision,state:saved.state}:null;
}

const accessHeaders=({user,token})=>({authorization:'Bearer '+token,'new-api-user':String(user),accept:'application/json'});

/**
 * Read one page of 剧变's personal log: the consume entries whose time lies between `start` and `end` (seconds, both included),
 * newest first, `SELF_PAGE_SIZE` per page.
 * @param {{origin:string,access:{user:number,token:string},start:number,end:number,page:number,quotaPerYuan:number,fetch?:typeof fetch,timeoutMs?:number}} input
 *   剧变's https origin, the owner's access token, the times, the page number from 1, quota per 元 and test seams.
 * @returns {Promise<{entries:object[],items:number,total:number|null,bytes:number}>} The page as parseSelfLogPage reads it, and its size.
 * @throws {Error} With `refused: true` on 401 or 403; with `status` and `retryAfter` (the 429 answer's header, else null) on another
 *   refusal; plain otherwise (a failed fetch, an answer over 16 MiB or one that is not a page).
 */
export async function fetchSelfLogPage({origin,access,start,end,page,quotaPerYuan,fetch:request=globalThis.fetch,timeoutMs=15000}){
 const url=new URL('/api/log/self',origin);
 if(url.protocol!=='https:')throw Error('the 剧变 personal log must be read over https');
 url.search=new URLSearchParams({p:String(page),page_size:String(SELF_PAGE_SIZE),type:String(CONSUME),start_timestamp:String(start),end_timestamp:String(end)}).toString();
 const response=await request(url,{headers:accessHeaders(access),redirect:'error',signal:AbortSignal.timeout(timeoutMs)});
 if(response.status===401||response.status===403){await response.body?.cancel();throw Object.assign(Error('refused'),{refused:true,status:response.status});}
 if(!response.ok){await response.body?.cancel();throw Object.assign(Error('status'),{status:response.status,retryAfter:response.status===429?response.headers.get('retry-after'):null});}
 const text=await response.text();if(text.length>MAX_BYTES)throw Error('answer too large');
 return {...parseSelfLogPage(JSON.parse(text),{quotaPerYuan}),bytes:text.length};
}

/**
 * Ask 剧变 whose an access token is (`GET <origin>/api/user/self`), to test it before it is saved.
 * @param {{origin:string,user:number,token:string,fetch?:typeof fetch,timeoutMs?:number}} input 剧变's https origin, the user id the
 *   owner typed, the token and test seams.
 * @returns {Promise<{bytes:number}>} The answer's size when 剧变 accepts the token as that user's.
 * @throws {ConnectorUpstreamError} `unauthorized` when 剧变 refuses the token or names another user, `failed` otherwise.
 */
export async function testSupplierAccess({origin,user,token,fetch:request=globalThis.fetch,timeoutMs=15000}){
 const url=new URL('/api/user/self',origin);
 if(url.protocol!=='https:')throw new ConnectorUpstreamError('failed');
 let response,text;
 try{response=await request(url,{headers:accessHeaders({user,token}),redirect:'error',signal:AbortSignal.timeout(timeoutMs)});text=await response.text();}
 catch(error){throw new ConnectorUpstreamError('failed',response?.status??null);}
 if(response.status===401||response.status===403)throw new ConnectorUpstreamError('unauthorized',response.status);
 if(!response.ok||text.length>MAX_BYTES)throw new ConnectorUpstreamError('failed',response.status);
 let body;
 try{body=JSON.parse(text);}catch(error){throw new ConnectorUpstreamError('failed',response.status);}
 if(body?.success!==true||body.data?.id!==user)throw new ConnectorUpstreamError('unauthorized',response.status);
 return {bytes:text.length};
}

/**
 * Read 剧变's charges from the owner's personal log with the owner's access token.
 * Each read asks for the consume entries from `overlapMs` before the end of the last complete read, or from `reachMs()` before now
 * when that is earlier (on the first read, and never earlier than, the longest of `backMs`, `overlapMs` and `reachMs()` before now) to
 * two seconds before now, page by page until a page is not full. `reachMs` lets an image that 剧变 logged at ¥0 see its later amount. A window whose first page
 * counts more entries than `maxPages` pages hold, or whose pages run past `maxPages`, is shortened and its later part read next;
 * a read stops when the last minute already holds `pagesPerMinute` pages and goes on as soon as there is room. A 401 or 403 calls
 * `onUnauthorized` with the token's revision and stops reading with that token; a 429 waits for its `Retry-After`.
 * @param {{origin:string,credential:()=>({user:number,token:string,revision:string}|null),onUnauthorized?:(revision:string)=>void,onRead?:(read:{revision:string,entries:number,pages:number,bytes:number,ms:number})=>void,quotaPerYuan:number,onEntries:(entries:object[])=>void,onTick?:()=>void,intervalMs:number,overlapMs:number,backMs:number,reachMs?:()=>number,pagesPerMinute:number,maxPages:number,fetch?:typeof fetch,timeoutMs?:number,now?:()=>number,setTimeout?:typeof setTimeout,clearTimeout?:typeof clearTimeout}} options
 *   剧变's origin, the current token, what runs when 剧变 refuses it, what runs after each complete read, quota per 元, the
 *   receiver of new or changed entries, what runs after every scheduled read, the schedule and page limits above, and test seams.
 * @returns {{poll:()=>Promise<number>,start:()=>void,stop:()=>void}} One read now (resolves to the number of entries handed over),
 *   and the schedule: the first read at start, each next one `intervalMs` later, or as soon as there is room while reads are behind.
 */
export function createSupplierSelfLog({origin,credential,onUnauthorized=()=>{},onRead=()=>{},quotaPerYuan,onEntries,onTick=()=>{},intervalMs,overlapMs,backMs,reachMs=()=>0,pagesPerMinute,maxPages,
 fetch:request=globalThis.fetch,timeoutMs=15000,now=Date.now,setTimeout:later=setTimeout,clearTimeout:cancel=clearTimeout}){
 if(new URL(origin).protocol!=='https:')throw Error('the 剧变 personal log must be read over https');
 const sent=[],seen=new Map();
 let cursor=null,quietUntil=0,failing=false,refused=null,behind=false,timer,run=0;
 const room=()=>{while(sent.length&&sent[0]<=now()-60000)sent.shift();return sent.length<pagesPerMinute;};
 async function page(access,start,end,number){
  sent.push(now());
  try{return await fetchSelfLogPage({origin,access,start,end,page:number,quotaPerYuan,fetch:request,timeoutMs});}
  catch(error){
   const wait=error?.status===429?retryAfterMs(error.retryAfter,now()):null;
   if(wait!==null){quietUntil=now()+wait;error.status=`429, next read in ${Math.ceil(wait/1000)} s`;}
   throw error;
  }
 }
 function hand(entries){
  const fresh=entries.filter(entry=>seen.get(entry.requestId)!==entry.micros);
  for(const entry of fresh){seen.delete(entry.requestId);seen.set(entry.requestId,entry.micros);}
  while(seen.size>MAX_SEEN)seen.delete(seen.keys().next().value);
  if(fresh.length)onEntries(fresh);
  return fresh.length;
 }
 async function poll(){
  behind=false;
  if(now()<quietUntil)return 0;
  const access=credential();
  if(!access||access.revision===refused)return 0;
  const started=now(),reach=reachMs(),floor=Math.floor((started-Math.max(backMs,overlapMs,reach))/1000),last=Math.floor(started/1000)-SELF_SETTLE_SECONDS;
  const start=Math.max(floor,cursor===null?floor:Math.min(cursor-Math.ceil(overlapMs/1000),Math.floor((started-reach)/1000)));
  let end=last,handed=0,pages=0,bytes=0;
  try{
   window:for(;;){
    for(let number=1;;number++){
     if(number>maxPages&&end-start>1){end=start+Math.floor((end-start)/2);continue window;}
     if(!room()){behind=true;return handed;}
     const read=await page(access,start,end,number);pages++;bytes+=read.bytes;handed+=hand(read.entries);
     if(number===1&&read.total!==null&&read.total>maxPages*SELF_PAGE_SIZE&&end-start>1){end=start+Math.max(1,Math.floor((end-start)*maxPages*SELF_PAGE_SIZE/read.total));continue window;}
     if(read.items<SELF_PAGE_SIZE)break window;
    }
   }
  }catch(error){
   if(error?.refused){
    refused=access.revision;onUnauthorized(access.revision);
    console.error(`[muse-credit] 剧变 refused the owner's access token (${error.status}); charges are read from the key's call log until a new token is saved`);
    return handed;
   }
   if(!failing)console.error('[muse-credit] 剧变 personal log unreadable ('+String(error?.status??error?.cause?.code??error?.name??'error')+'); the next read starts where the last complete one ended');
   failing=true;return handed;
  }
  if(failing)console.log('[muse-credit] 剧变 personal log readable again');
  failing=false;cursor=end;behind=end<last;
  onRead({revision:access.revision,entries:handed,pages,bytes,ms:now()-started});
  return handed;
 }
 function nextDelay(at){
  let next=Math.max(behind?at+1000:at+intervalMs,quietUntil);
  if(!room())next=Math.max(next,sent[0]+60000);
  return next-at;
 }
 function schedule(ms,own){
  timer=later(()=>{poll().finally(()=>{onTick();if(own===run)schedule(nextDelay(now()),own);});},ms);timer.unref?.();
 }
 return {poll,
  start(){if(timer)return;schedule(0,++run);},
  stop(){if(timer)cancel(timer);timer=undefined;run++;}};
}

/**
 * Run one of the two readers: the personal log while `useSelf()` says the owner's access token can be used, the key's call log
 * otherwise. The choice is made at start and every `checkMs`; switching stops one reader before the other starts.
 * @param {{tokenLog:{start:()=>void,stop:()=>void},selfLog:{start:()=>void,stop:()=>void}|null,useSelf:()=>boolean,checkMs?:number,log?:(line:string)=>void,setInterval?:typeof setInterval,clearInterval?:typeof clearInterval}} options
 *   The two readers (no personal log without an owner account or connector store), the test, how often it runs, the log and test seams.
 * @returns {{start:()=>void,stop:()=>void,active:()=>('self'|'token'|null)}} The switch and which reader runs.
 */
export function createSupplierSource({tokenLog,selfLog,useSelf,checkMs=60000,log=line=>console.log(line),setInterval:every=setInterval,clearInterval:stopEvery=clearInterval}){
 let active=null,timer;
 const reader=name=>name==='self'?selfLog:name==='token'?tokenLog:null;
 function choose(){
  const want=selfLog&&useSelf()?'self':'token';
  if(want===active)return;
  reader(active)?.stop();active=want;reader(want).start();
  log(want==='self'?"[muse-credit] 剧变 charges are read from the owner's personal log with the owner's access token":"[muse-credit] 剧变 charges are read from the key's call log");
 }
 return {
  start(){if(timer)return;choose();timer=every(choose,checkMs);timer.unref?.();},
  stop(){if(timer)stopEvery(timer);timer=undefined;reader(active)?.stop();active=null;},
  active:()=>active};
}
