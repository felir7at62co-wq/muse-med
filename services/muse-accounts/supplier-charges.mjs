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
 */
import {UPSTREAM_REQUEST_ID} from './model-request-metadata.mjs';
import {MICROS_PER_YUAN} from './credit-store.mjs';

const CONSUME=2,MAX_BYTES=16*1024*1024,MAX_SEEN=20000,MAX_QUIET_MS=3600000,COVER_SHARE=0.6;

/**
 * Resolve the reader's settings from the gateway environment; none when `MUSE_CREDIT_SUPPLIER_LOG` is unset.
 * @param {Record<string,string|undefined>} env Process environment.
 * @returns {{route:string,model:string,maxIntervalMs:number,reads:number,windowMs:number,unmatchedMs:number,quotaPerYuan:number}|null}
 *   Settings: the `route/model` (the route ends at the first `/`) whose 剧变 address and key read the log, the longest wait
 *   between reads, how many reads any window of `windowMs` may hold, how long a charge waits for its entry before it is
 *   reported as unmatched (it stays `estimated`), and 剧变's quota per 元.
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
  unmatchedMs:number('MUSE_CREDIT_SUPPLIER_UNMATCHED_MS',600000,60000,86400000),quotaPerYuan:number('MUSE_CREDIT_SUPPLIER_QUOTA_PER_YUAN',500000,1,1e12)};
 if(Math.ceil(options.windowMs/options.reads)>options.maxIntervalMs)throw Error(`MUSE_CREDIT_SUPPLIER_LOG_READS (${options.reads}) is too few to read every MUSE_CREDIT_SUPPLIER_LOG_MS (${options.maxIntervalMs}) within MUSE_CREDIT_SUPPLIER_LOG_WINDOW_MS (${options.windowMs})`);
 return options;
}

/**
 * The consume entries of one call-log answer, checked field by field; anything else in an entry is ignored.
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
  let reconciled=false;
  if(typeof row.other==='string'&&row.other.length<=65536){try{reconciled=JSON.parse(row.other)?.upstream_reconcile==='done';}catch(error){void error;/* `other` is 剧变's free-form detail; an unreadable one only leaves `reconciled` false. */}}
  out.push({requestId:row.request_id,micros:Math.ceil(row.quota*MICROS_PER_YUAN/quotaPerYuan),model:typeof row.model_name==='string'?row.model_name.slice(0,200):null,reconciled});
 }
 return out;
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
function retryAfterMs(value,at){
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
 const paceMs=Math.ceil(windowMs/reads),sent=[],seen=new Map();
 let failing=false,quietUntil=0,coveredMs=null,previousIds=null,gaps=0,timer,run=0;
 async function poll(){
  if(now()<quietUntil)return 0;
  sent.push(now());if(sent.length>reads)sent.shift();
  let entries,coverage;
  try{
   const response=await request(url,{headers:{authorization:'Bearer '+apiKey,accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(timeoutMs)});
   if(!response.ok){
    const wait=response.status===429?retryAfterMs(response.headers.get('retry-after'),now()):null;
    if(wait!==null)quietUntil=now()+wait;
    throw Object.assign(Error('status'),{status:wait===null?response.status:`${response.status}, next read in ${Math.ceil(wait/1000)} s`});
   }
   const text=await response.text();if(text.length>MAX_BYTES)throw Error('answer too large');
   const body=JSON.parse(text);entries=parseSupplierLog(body,{quotaPerYuan});coverage=logCoverage(body);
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
