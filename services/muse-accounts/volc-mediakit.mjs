/** Volcengine AI MediaKit client for the generation relay: video upscale (enhance-video) and subtitle erase (erase-video-subtitle-pro). */
import {inspect} from 'node:util';

const DEFAULT_BASE='https://mediakit.cn-beijing.volces.com/api/v1';
/** Target resolutions MediaKit's standard enhance-video tool accepts. */
export const MEDIAKIT_RESOLUTIONS=Object.freeze(['240p','360p','480p','540p','720p','1080p','2k','4k','6k','8k']);
/** Enhance-video scene hints. */
export const MEDIAKIT_SCENES=Object.freeze(['common','ugc','short_series','aigc','old_film']);
/** Erase model Jingliu ran in production; `mode: Text` erases subtitles and other overlay text in the whole frame or inside the given boxes. */
const ERASE_MODEL='v5.6';
const TOOLS={upscale:'enhance-video',erase:'erase-video-subtitle-pro'};
const FAILED=new Set(['failed','error','cancelled','canceled','timeout','expired']),QUEUED=new Set(['pending','queued','queuing','waiting','submitted','created','initial']);

/** MediaKit failure. `message` and fields never carry the API key, request bodies or URLs. */
export class MediaKitError extends Error{
 /**
  * @param op `submitUpscale|submitErase|status`.
  * @param code `auth|forbidden|insufficient_balance|bad_request|not_found|throttled|unavailable|timeout|network|bad_response`.
  * @param details Optional `{status, upstreamCode, requestId, retryAfterMs, uncertain}`; `uncertain: true` means a submit may have created a task anyway (no answer, timeout, 504, or 2xx without task id).
  */
 constructor(op,code,details={}){
  const {status,upstreamCode,requestId,retryAfterMs,uncertain}=details;
  super(`MediaKit ${op} failed: ${code}${status?` (HTTP ${status}${upstreamCode?' '+upstreamCode:''})`:upstreamCode?` (${upstreamCode})`:''}`);
  this.name='MediaKitError';this.op=op;this.code=code;
  if(status)this.status=status;if(upstreamCode)this.upstreamCode=upstreamCode;if(requestId)this.requestId=requestId;if(retryAfterMs!==undefined)this.retryAfterMs=retryAfterMs;if(uncertain)this.uncertain=true;
 }
}

const clean=(value,pattern)=>typeof value==='string'&&pattern.test(value)?value:undefined;
const upstreamCodeOf=data=>clean(data?.error?.code??data?.code,/^[A-Za-z0-9._-]{1,64}$/);
const requestIdOf=data=>clean(data?.request_id,/^[A-Za-z0-9-]{1,80}$/);
/** Short provider text with URLs (task errors can echo the signed input URL) and long tokens removed. */
function shortText(data){
 const error=data?.error&&typeof data.error==='object'?data.error:data;
 const code=clean(error?.code,/^[A-Za-z0-9._-]{1,64}$/);
 const message=typeof error?.message==='string'?error.message.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi,'[url]').replace(/[A-Za-z0-9+/=_-]{40,}/g,'[…]').replace(/\s+/g,' ').trim():'';
 const text=[code,message].filter(Boolean).join(': ');
 return text.length>200?text.slice(0,199)+'…':text;
}
const balanceWords=/insufficient[ _-]?(?:balance|funds?)|balance[ _-]?(?:not[ _-]?enough|insufficient)|arrear|overdue|欠费|余额不足/i;
const UNAVAILABLE_CODES=new Set(['InternalServiceError','ServiceInitializingError','InternalServiceTimeout']);
function classify(status,data){
 const upstream=upstreamCodeOf(data),words=`${upstream??''} ${typeof (data?.error?.message??data?.message)==='string'?data?.error?.message??data?.message:''}`;
 if(status===402||balanceWords.test(words))return 'insufficient_balance';
 if(status===401||upstream==='AuthenticationError')return 'auth';
 if(status===403||upstream==='AccessDenied')return 'forbidden';
 if(status===404)return 'not_found';
 if(status===429||upstream==='RequestLimitExceeded')return 'throttled';
 if(status>=500||UNAVAILABLE_CODES.has(upstream))return 'unavailable';
 return 'bad_request';
}
function videoUrl(value,op){
 let parsed;try{parsed=new URL(value);}catch{throw new MediaKitError(op,'bad_request');}
 if(typeof value!=='string'||value.length>8192||!['http:','https:'].includes(parsed.protocol)||parsed.username||parsed.password)throw new MediaKitError(op,'bad_request');
 return value;
}
function clientToken(value,op){
 if(value===undefined)return undefined;
 if(typeof value!=='string'||!/^[\x21-\x7e]{1,64}$/.test(value))throw new MediaKitError(op,'bad_request');
 return value;
}
/** `{x, y, w, h}` ratios (left-top corner plus size, 0–1) → MediaKit's corner box, clamped into the frame and never empty (Jingliu's rule). */
function ratioBox(box){
 const values=[box?.x,box?.y,box?.w,box?.h].map(Number);
 if(!box||typeof box!=='object'||values.some(value=>!Number.isFinite(value)))throw new MediaKitError('submitErase','bad_request');
 const [x,y,w,h]=values,clamp=value=>Math.max(0,Math.min(1,value)),round=value=>Math.round(value*1e4)/1e4;
 const x0=clamp(x),y0=clamp(y);let x1=clamp(x0+Math.max(0,w)),y1=clamp(y0+Math.max(0,h));
 if(x1-x0<1e-3)x1=Math.min(1,x0+1e-3);
 if(y1-y0<1e-3)y1=Math.min(1,y0+1e-3);
 return {top_left_x:round(x0),top_left_y:round(y0),bottom_right_x:round(x1),bottom_right_y:round(y1)};
}

/**
 * Create a MediaKit client (Bearer API key, JSON over HTTPS). Every call has its own timeout; nothing is retried here.
 * @param options `{apiKey, resolution, scene, baseUrl?, fetchImpl?, now?, timeoutMs?}`; `resolution` ∈ MEDIAKIT_RESOLUTIONS, `scene` ∈ MEDIAKIT_SCENES, `now` returns epoch ms, `timeoutMs` defaults to 30 s.
 * @returns `{submitUpscale, submitErase, status}`.
 * @throws Error `Invalid MediaKit configuration` (no values included).
 */
export function createMediaKit(options){
 const {apiKey,resolution,scene,baseUrl=DEFAULT_BASE,fetchImpl=globalThis.fetch,now=Date.now,timeoutMs=30_000}=options??{};
 let base;try{base=new URL(baseUrl);}catch{base=undefined;}
 if(typeof apiKey!=='string'||!/^[\x21-\x7e]{8,512}$/.test(apiKey)||!MEDIAKIT_RESOLUTIONS.includes(resolution)||!MEDIAKIT_SCENES.includes(scene)||base?.protocol!=='https:'||base.search||base.hash||base.username||base.password
  ||typeof fetchImpl!=='function'||typeof now!=='function'||!Number.isSafeInteger(timeoutMs)||timeoutMs<=0)throw Error('Invalid MediaKit configuration');
 const root=base.href.replace(/\/+$/,'');

 function retryAfter(value){
  if(!value)return undefined;
  const ms=/^[0-9]+$/.test(value)?Number(value)*1000:Date.parse(value)-now();
  return Number.isSafeInteger(ms)&&ms>=0?ms:undefined;
 }
 async function call(op,method,path,body,signal){
  signal?.throwIfAborted();
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);timer.unref?.();
  const requestSignal=signal?AbortSignal.any([controller.signal,signal]):controller.signal;
  const isSubmit=op!=='status';
  try{
   let response;
   try{
    response=await fetchImpl(root+path,{method,headers:{authorization:`Bearer ${apiKey}`,accept:'application/json',...body?{'content-type':'application/json'}:{}},body:body?JSON.stringify(body):undefined,redirect:'manual',signal:requestSignal});
   }catch{throw new MediaKitError(op,controller.signal.aborted?'timeout':'network',{uncertain:isSubmit});}
   let data;
   try{const text=await response.text();data=text?JSON.parse(text):{};}
   catch{
    if(controller.signal.aborted)throw new MediaKitError(op,'timeout',{status:response.status,uncertain:isSubmit});
    data=undefined;
   }
   return {status:response.status,retryAfterMs:response.status===429?retryAfter(response.headers.get('retry-after')):undefined,data:data&&typeof data==='object'&&!Array.isArray(data)?data:undefined};
  }finally{clearTimeout(timer);}
 }
 async function submit(op,tool,body,signal){
  const {status,data,retryAfterMs}=await call(op,'POST',`/tools/${tool}`,body,signal);
  const upstreamCode=upstreamCodeOf(data),requestId=requestIdOf(data);
  if(status<200||status>299||data?.success===false)throw new MediaKitError(op,classify(status,data),{status,upstreamCode,requestId,retryAfterMs,uncertain:status===504});
  const taskId=typeof data?.task_id==='string'?data.task_id:'';
  if(!/^[A-Za-z0-9._:-]{1,200}$/.test(taskId))throw new MediaKitError(op,'bad_response',{status,requestId,uncertain:true});
  return {taskId};
 }

 return {
  /**
   * Submit a standard-version upscale (`POST /tools/enhance-video`). The result video has no audio track; the client puts the original audio back.
   * @param input `{videoUrl, resolution?, clientToken?, signal?}`: `videoUrl` is a public or presigned http(s) URL that must stay valid while the task queues; `clientToken` (≤64 printable ASCII) makes MediaKit deduplicate the submit.
   * @returns `{taskId}`.
   */
  async submitUpscale({videoUrl:url,resolution:target=resolution,clientToken:token,signal}={}){
   if(!MEDIAKIT_RESOLUTIONS.includes(target))throw new MediaKitError('submitUpscale','bad_request');
   const body={video_url:videoUrl(url,'submitUpscale'),scene,resolution:target},dedupe=clientToken(token,'submitUpscale');
   if(dedupe)body.client_token=dedupe;
   return submit('submitUpscale',TOOLS.upscale,body,signal);
  },
  /**
   * Submit a fine subtitle erase (`POST /tools/erase-video-subtitle-pro`, model v5.6, mode Text). Without `region` MediaKit finds text in the whole frame.
   * @param input `{videoUrl, region?, clientToken?, signal?}`; `region` is `{x, y, w, h}` in 0–1 frame ratios (left-top corner plus size) or an array of up to 20 such boxes.
   * @returns `{taskId}`.
   */
  async submitErase({videoUrl:url,region,clientToken:token,signal}={}){
   const body={video_url:videoUrl(url,'submitErase'),model_version:ERASE_MODEL,mode:'Text'},dedupe=clientToken(token,'submitErase');
   if(region!==undefined&&region!==null){
    const boxes=Array.isArray(region)?region:[region];
    if(!boxes.length||boxes.length>20)throw new MediaKitError('submitErase','bad_request');
    body.erase_ratio_location=boxes.map(ratioBox);
   }
   if(dedupe)body.client_token=dedupe;
   return submit('submitErase',TOOLS.erase,body,signal);
  },
  /**
   * Poll one task (`GET /tasks/{id}`). MediaKit states `running`/`completed`/`failed` map to `running`/`succeeded`/`failed`; queue-like states map to `queued`.
   * A rejection is a failed poll, not a failed task: `not_found` (404; Jingliu treated 3 in a row as lost), `auth`, `throttled`, `unavailable`, `timeout`, `network`, `bad_response`.
   * @param kind `upscale|erase` (both use the same endpoint).
   * @param taskId Task id from the submit.
   * @param options Optional cancellation signal.
   * @returns `{state, unconfirmed?, progress?, resultUrl?, resultExpiresAt?, durationSec?, error?, errorCode?}`. An unfamiliar status, error or conflicting task ID marks the in-progress state `unconfirmed`. Copy the temporary `resultUrl` (valid ~24 h) with TOS fetch and never log it. `durationSec` is the output duration. `progress` is 0–1 when reported.
   */
  async status(kind,taskId,{signal}={}){
   if(!Object.hasOwn(TOOLS,kind)||typeof taskId!=='string'||!/^[A-Za-z0-9._:-]{1,200}$/.test(taskId))throw new MediaKitError('status','bad_request');
   const {status,data,retryAfterMs}=await call('status','GET',`/tasks/${encodeURIComponent(taskId)}`,undefined,signal);
   if(status===410)return {state:'failed',error:shortText(data)||'TaskCanceled',errorCode:upstreamCodeOf(data)??'TaskCanceled'};
   if(status<200||status>299||data?.success===false)throw new MediaKitError('status',classify(status,data),{status,upstreamCode:upstreamCodeOf(data),requestId:requestIdOf(data),retryAfterMs});
   if(!data)throw new MediaKitError('status','bad_response',{status});
   const raw=typeof data.status==='string'?data.status.trim().toLowerCase():'';
   const out={};
   const progress=Number(data.progress);
   if(data.progress!==undefined&&data.progress!==null&&Number.isFinite(progress)&&progress>=0&&progress<=100)out.progress=progress>1?progress/100:progress;
   if(raw==='completed'||raw==='succeeded'||raw==='success'){
    const result=data.result&&typeof data.result==='object'?data.result:{},url=typeof result.video_url==='string'?result.video_url.trim():'';
    if(!/^https?:\/\//i.test(url))return {state:'failed',error:'completed without a result URL',errorCode:'NoResultUrl'};
    out.state='succeeded';out.resultUrl=url;
    const duration=Number(result.duration);
    if(result.duration!=null&&Number.isFinite(duration)&&duration>0)out.durationSec=duration;
    const expires=Number(data.expires_at);
    out.resultExpiresAt=Number.isSafeInteger(expires)&&expires>0?expires*1000:now()+24*3600_000;
    delete out.progress;
    return out;
   }
   if(FAILED.has(raw)){const errorCode=upstreamCodeOf(data);return {state:'failed',error:shortText(data)||raw,...errorCode?{errorCode}:{}};}
   if(!raw)throw new MediaKitError('status','bad_response',{status});
   out.state=QUEUED.has(raw)?'queued':'running';
   if(data.error||(out.state==='running'&&raw!=='running')||(data.task_id!==undefined&&data.task_id!==taskId))out.unconfirmed=true;
   return out;
  },
 };
}

/**
 * Read MediaKit settings from Jingliu's environment names: `FW_MEDIAKIT_API_KEY` (required), `FW_MEDIAKIT_RESOLUTION` (default `1080p`), `FW_MEDIAKIT_SCENE` (default `aigc`), `FW_MEDIAKIT_BASE_URL` (default the cn-beijing API).
 * @param env Environment object such as `process.env`.
 * @returns Options for `createMediaKit` (JSON and `util.inspect` show the key redacted), or undefined without an API key.
 */
export function loadMediaKitConfig(env){
 const read=name=>typeof env?.[name]==='string'?env[name].trim():'';
 const apiKey=read('FW_MEDIAKIT_API_KEY');
 if(!apiKey)return undefined;
 const config={apiKey,resolution:read('FW_MEDIAKIT_RESOLUTION').toLowerCase()||'1080p',scene:read('FW_MEDIAKIT_SCENE')||'aigc'},baseUrl=read('FW_MEDIAKIT_BASE_URL');
 if(baseUrl)config.baseUrl=baseUrl;
 const hidden={...config,apiKey:'[redacted]'};
 return Object.defineProperties(config,{toJSON:{value:()=>hidden},[inspect.custom]:{value:()=>hidden}});
}
