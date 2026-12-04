/**
 * 剧变's own charge for each chat call (owner 12-04: 「都是请求会返回金额的」, charge what 剧变 charged). 剧变 (new-api) does not put
 * the amount in the chat answer; it writes one consume entry per call to its call log, which the gateway reads with the same 剧变
 * key it sends chat with (`GET <origin>/api/log/token`, newest entries first, at most 1000 per read). An entry names the call's
 * `request_id` (the `X-Oneapi-Request-Id` the gateway records as `upstream_request_id`) and its `quota`, which 剧变 converts at
 * `quotaPerYuan` quota per 元. The reader polls every `intervalMs` and hands each new or changed consume entry to `onEntries`;
 * an entry that later changes (剧变 reconciling a call with its own supplier) is handed over again. A read that fails is
 * reported once per failure streak and retried at the next poll; entries that fell out of the newest 1000 meanwhile are not seen,
 * and the caller keeps its list price for them. 剧变 limits these reads per address (about 20 in 20 minutes on 12-04) and answers
 * 429 with `Retry-After` beyond that; the reader then makes no read until that time has passed (at most an hour).
 */
import {UPSTREAM_REQUEST_ID} from './model-request-metadata.mjs';
import {MICROS_PER_YUAN} from './credit-store.mjs';

const CONSUME=2,MAX_BYTES=16*1024*1024,MAX_SEEN=20000,MAX_QUIET_MS=3600000;

/**
 * Resolve the reader's settings from the gateway environment; none when `MUSE_CREDIT_SUPPLIER_LOG` is unset.
 * @param {Record<string,string|undefined>} env Process environment.
 * @returns {{route:string,model:string,intervalMs:number,fallbackMs:number,quotaPerYuan:number}|null} Settings: the
 *   `route/model` (the route ends at the first `/`) whose 剧变 address and key read the log, the poll interval, how long a charge waits for its entry before it
 *   keeps the list price, and 剧变's quota per 元.
 */
export function resolveSupplierChargeOptions(env){
 const value=env.MUSE_CREDIT_SUPPLIER_LOG;
 if(value===undefined||value==='')return null;
 const match=/^([a-z0-9][a-z0-9-]{0,63})\/([A-Za-z0-9][A-Za-z0-9._:@+/-]{0,199})$/.exec(value);
 if(!match)throw Error('MUSE_CREDIT_SUPPLIER_LOG must be <route>/<model>');
 const number=(name,fallback,min,max)=>{
  const raw=env[name];const parsed=raw===undefined||raw===''?fallback:Number(raw);
  if(!Number.isSafeInteger(parsed)||parsed<min||parsed>max)throw Error(`${name} must be a whole number from ${min} to ${max}`);
  return parsed;
 };
 return {route:match[1],model:match[2],intervalMs:number('MUSE_CREDIT_SUPPLIER_LOG_MS',90000,5000,600000),
  fallbackMs:number('MUSE_CREDIT_SUPPLIER_FALLBACK_MS',600000,60000,86400000),quotaPerYuan:number('MUSE_CREDIT_SUPPLIER_QUOTA_PER_YUAN',500000,1,1e12)};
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
 * Poll 剧变's call log.
 * @param {{origin:string,apiKey:string,intervalMs:number,quotaPerYuan:number,onEntries:(entries:object[])=>void,onTick?:()=>void,fetch?:typeof fetch,timeoutMs?:number,now?:()=>number,setInterval?:typeof setInterval,clearInterval?:typeof clearInterval}} options
 *   剧变's origin (no `/v1`), its key, poll interval, quota per 元, the receiver of new or changed entries, what runs after every
 *   timed read whether or not it succeeded, and test seams.
 * @returns {{poll:()=>Promise<number>,start:()=>void,stop:()=>void}} One read (resolves to the number of entries handed over; 0
 *   without a request while a `Retry-After` runs), and the timer.
 */
export function createSupplierCharges({origin,apiKey,intervalMs,quotaPerYuan,onEntries,onTick=()=>{},fetch:request=globalThis.fetch,timeoutMs=15000,now=Date.now,setInterval:every=setInterval,clearInterval:cancel=clearInterval}){
 const url=new URL('/api/log/token',origin);
 if(url.protocol!=='https:')throw Error('the 剧变 call log must be read over https');
 const seen=new Map();let failing=false,timer,running=false,quietUntil=0;
 async function poll(){
  if(now()<quietUntil)return 0;
  let entries;
  try{
   const response=await request(url,{headers:{authorization:'Bearer '+apiKey,accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(timeoutMs)});
   if(!response.ok){
    const wait=response.status===429?retryAfterMs(response.headers.get('retry-after'),now()):null;
    if(wait!==null)quietUntil=now()+wait;
    throw Object.assign(Error('status'),{status:wait===null?response.status:`${response.status}, next read in ${Math.ceil(wait/1000)} s`});
   }
   const text=await response.text();if(text.length>MAX_BYTES)throw Error('answer too large');
   entries=parseSupplierLog(JSON.parse(text),{quotaPerYuan});
  }catch(error){
   if(!failing)console.error('[muse-credit] 剧变 call log unreadable ('+String(error?.status??error?.name??'error')+'); charges keep the list price until it reads again');
   failing=true;return 0;
  }
  if(failing)console.log('[muse-credit] 剧变 call log readable again');
  failing=false;
  const fresh=entries.filter(entry=>seen.get(entry.requestId)!==entry.micros);
  for(const entry of fresh){seen.delete(entry.requestId);seen.set(entry.requestId,entry.micros);}
  while(seen.size>MAX_SEEN)seen.delete(seen.keys().next().value);
  if(fresh.length)onEntries(fresh);
  return fresh.length;
 }
 return {poll,
  start(){if(timer)return;timer=every(()=>{if(running)return;running=true;poll().finally(()=>{running=false;onTick();});},intervalMs);timer.unref?.();},
  stop(){if(timer)cancel(timer);timer=undefined;}};
}
