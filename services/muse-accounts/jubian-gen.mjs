/** 剧变 model API client for the generation relay: images (`/v1/images/generations`, multipart `/v1/images/edits`, Gemini `generateContent`), Seedance tasks (`/doubao/api/v3`) and portrait enrolment (`/portrait/v1/portraits`). The key stays in the closure; no prompt, key, URL or upstream body is logged or put in an error. */
import https from 'node:https';
import {publicLookup,baseAddress} from './model-relay.mjs';
import {resolveSearchKey} from './web-search.mjs';

/** 剧变 generation failure.
 * `kind`: `unsent` (never reached 剧变), `timeout`/`network`/`aborted` (sent, outcome unknown), `bad_response` (answered 2xx without a usable result),
 * `upstream_quota` (402, or a refusal naming balance/quota), `supplier_refused` (other 401/403, missing model or channel), `rate_limited` (429), `server_error` (5xx),
 * `upstream_text_reply` (剧变's code of that name: the image model answered with text and no picture), `content_rejected` (moderation), `rejected` (other 4xx), `not_found` (task id unknown), `source_failed` (our own reference read failed mid-upload, request incomplete), `not_configured`.
 */
export class JubianGenError extends Error{
 /** @param {string} kind Failure class. @param {object} [details] `{status, code, requestId, parameter, retryable, retryAfter}`; provider codes and parameters use the reviewed allowlists, and retry fields are included only when reported. `requestId` is 剧变's `X-Oneapi-Request-Id` when present. */
 constructor(kind,{status,code,requestId,parameter,retryable,retryAfter}={}){super('剧变 generation failed: '+kind+(status?` (HTTP ${status})`:''));this.name='JubianGenError';this.kind=kind;if(status)this.status=status;if(code)this.code=code;if(requestId)this.requestId=requestId;if(parameter)this.parameter=parameter;if(typeof retryable==='boolean')this.retryable=retryable;if(retryAfter!==undefined)this.retryAfter=retryAfter;}
}
/** 剧变 portrait id (`char_id`). Only the 剧变 account that uploaded a portrait can read or use it. */
export const PORTRAIT_ID=/^c_[A-Za-z0-9_-]{1,80}$/;
/** Failure kinds after which 剧变 certainly did not run the request. */
export const UNSENT_KINDS=Object.freeze(['unsent','source_failed','not_configured']);
const SENT_UNKNOWN=new Set(['timeout','network','aborted']);
/** @param {string} kind Failure kind. @returns {boolean} Whether a paid request may have run without a definite answer. */
export const outcomeUnknown=kind=>SENT_UNKNOWN.has(kind);

const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const providerCode=value=>{const code=plain(value)?(plain(value.error)?value.error.code??value.error.type:value.code):undefined;return typeof code==='string'&&/^[A-Za-z0-9._-]{1,64}$/.test(code)?code:undefined;};
// Provider bodies can contain prompts, URLs or credentials. Only explicit, reviewed fields leave this adapter.
const SAFE_CODES=new Set(['OutputVideoSensitiveContentDetected','content_policy_violation','insufficient_user_quota','upstream_text_reply','InvalidParameter','InvalidParameterValue','RateLimitExceeded']);
const SAFE_PARAMS=new Set(['duration','duration_sec','resolution','ratio','generate_audio','audio','prompt','content','refs','first_frame']);
const retrySeconds=value=>Number.isSafeInteger(value)&&value>=0&&value<=86400?value:undefined;
/** Retain only reviewed provider codes and typed retry/parameter fields. @param {unknown} value Provider reply. @returns {object} Safe fields. */
export function providerDetails(value){
 const info=plain(value?.error)?value.error:plain(value)?value:{};
 const code=providerCode(value),parameter=typeof info.param==='string'&&SAFE_PARAMS.has(info.param)?info.param:undefined;
 const retryAfter=retrySeconds(info.retry_after_seconds);
 return {...SAFE_CODES.has(code)?{code}:{},...parameter?{parameter}:{},...typeof info.retryable==='boolean'?{retryable:info.retryable}:{},...retryAfter===undefined?{}:{retryAfter}};
}

/** Classify one non-2xx 剧变 answer from its status and at most 64 KiB of body. The body is used for classification only.
 * @param {number} status HTTP status.
 * @param {string} text Response text.
 * @returns {JubianGenError} Classified failure.
 */
export function classifyJubianFailure(status,text){
 let parsed;try{parsed=JSON.parse(text);}catch{parsed=undefined;}
 const code=providerCode(parsed),low=String(text).toLowerCase();
 let kind;
 if(status===402)kind='upstream_quota';
 // Before the word matching below: the body may quote the model's own text.
 else if(code==='upstream_text_reply')kind='upstream_text_reply';
 else if(/sensitive|moderation|content[\s_-]*policy|safety|unsafe|prohibited|审核|违规|敏感|违禁/.test(low))kind='content_rejected';
 else if(/insufficient|not enough|balance|quota|余额|额度|欠费/.test(low))kind='upstream_quota';
 else if(status===401||status===403)kind='supplier_refused';
 else if(status===429)kind='rate_limited';
 else if(status>=500)kind='server_error';
 else if(status===404||/model[\s_-]*not[\s_-]*found|no available channel|无可用渠道/.test(low))kind='supplier_refused';
 else kind='rejected';
 return new JubianGenError(kind,{status,...providerDetails(parsed)});
}

/** HTTPS exchange pinned to public IPv4 answers, without redirects, with one deadline and a bounded response.
 * @param {object} request `{url, method, headers, body, timeoutMs, maxBytes, signal}`; `body` is a string, Buffer, or `{length, chunks:()=>AsyncIterable<Uint8Array>}`.
 * @returns {Promise<{status:number, contentType:string, requestId:string, body:Buffer}>} The answer; `requestId` is 剧变's `X-Oneapi-Request-Id`, empty when absent; non-2xx bodies are cut at 64 KiB.
 * @throws {JubianGenError} `unsent`, `timeout`, `network`, `aborted`, `source_failed` or `bad_response`.
 */
export function httpsTransport({url,method,headers,body,timeoutMs,maxBytes,signal}){
 return new Promise((resolve,reject)=>{
  let connected=false,settled=false,sourceFailed=false,request;
  const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);if(error){request?.destroy();reject(error);}else resolve(value);};
  const lost=kind=>finish(new JubianGenError(sourceFailed?'source_failed':connected?kind:'unsent'));
  const abort=()=>lost('aborted');
  const timer=setTimeout(()=>lost('timeout'),timeoutMs);timer.unref?.();
  if(signal?.aborted){finish(new JubianGenError('unsent'));return;}
  signal?.addEventListener('abort',abort,{once:true});
  const length=typeof body==='string'?Buffer.byteLength(body):body instanceof Uint8Array?body.byteLength:body?.length;
  try{
   request=https.request(url,{method,lookup:publicLookup,headers:{...headers,...length===undefined?{}:{'content-length':String(length)}}},response=>{
    const ok=response.statusCode>=200&&response.statusCode<300,limit=ok?maxBytes:65536,chunks=[];let size=0;
    response.on('data',chunk=>{size+=chunk.length;if(size>limit){if(ok){response.destroy();finish(new JubianGenError('bad_response',{status:response.statusCode}));}return;}chunks.push(chunk);});
    response.on('end',()=>finish(undefined,{status:response.statusCode,contentType:String(response.headers['content-type']??''),requestId:String(response.headers['x-oneapi-request-id']??''),retryAfter:response.headers['retry-after'],body:Buffer.concat(chunks)}));
    response.on('error',()=>lost('network'));response.on('close',()=>{if(!response.complete)lost('network');});
   });
  }catch(error){void error;finish(new JubianGenError('unsent'));return;}
  request.on('socket',socket=>{if(request.reusedSocket||!socket.connecting)connected=true;else socket.once('secureConnect',()=>{connected=true;});});
  request.on('error',()=>lost('network'));
  if(body===undefined||typeof body==='string'||body instanceof Uint8Array){request.end(body);return;}
  // Drain or close, whichever comes first, so a destroyed request never leaves the writer (and the open reference stream) waiting.
  const drained=()=>new Promise(done=>{const go=()=>{request.off('drain',go);request.off('close',go);done();};request.once('drain',go);request.once('close',go);});
  (async()=>{
   let sent=0;
   try{
    for await(const chunk of body.chunks()){if(settled)return;sent+=chunk.byteLength;if(sent>body.length)throw Error('length');if(!request.write(chunk))await drained();}
    if(sent!==body.length)throw Error('length');if(!settled)request.end();
   }catch(error){void error;if(!settled){sourceFailed=true;lost('source_failed');}}
  })();
 });
}

const json=buffer=>{try{return JSON.parse(buffer.toString('utf8'));}catch{return undefined;}};
const VIDEO_FLAGS=/(^|\s)--(?:resolution|rs|duration|dur|ratio|rt|audio|watermark|wm|seed|camerafixed|cf|fps|frames)\b(?:[ \t]+[^\s-][^\s]*)?/gi;
const textOf=value=>new TextEncoder().encode(value);

// Base64 of a byte stream, emitted in pieces that stay aligned to 3-byte groups.
async function* base64Of(stream){
 let carry=Buffer.alloc(0);
 for await(const chunk of stream){
  const joined=carry.length?Buffer.concat([carry,Buffer.from(chunk)]):Buffer.from(chunk),cut=joined.length-joined.length%3;
  if(cut)yield Buffer.from(joined.subarray(0,cut).toString('base64'));
  carry=Buffer.from(joined.subarray(cut));
 }
 if(carry.length)yield Buffer.from(carry.toString('base64'));
}
const base64Length=bytes=>4*Math.ceil(bytes/3);

/** Create the 剧变 generation client.
 * @param {object} options `{globalModels|key, baseUrl?, transport?, timeouts?, maxImageResponseBytes?}`; the key is read from the model directory's `jubian` provider on every call (`resolveSearchKey`) unless `key()` is given.
 * @returns {object} `configured`, `images`, `submitVideo`, `videoStatus`, `uploadPortrait`, `portraitStatus`, `listModels`.
 * @throws {Error} An invalid base URL override.
 */
export function createJubianGen({globalModels,key=()=>resolveSearchKey(globalModels),baseUrl='https://gw.jubianai.net',transport=httpsTransport,timeouts={},maxImageResponseBytes=40*1024*1024}={}){
 const base=baseAddress(baseUrl).replace(/\/v1$/,'');
 const limits={image:360000,submit:60000,status:30000,models:15000,portrait:60000,...timeouts};
 function auth(){const value=key();if(!value)throw new JubianGenError('not_configured');return value;}
 async function exchange(path,{method='POST',headers={},body,timeoutMs,maxBytes=1024*1024,signal,onRequestId}){
  const secret=auth();
  const answer=await transport({url:base+path,method,headers:{accept:'application/json',authorization:'Bearer '+secret,...headers},body,timeoutMs,maxBytes,signal});
  // 剧变's request id keys its per-call charge log; a refused or unusable answer carries it on the thrown error.
  const requestId=typeof answer.requestId==='string'&&/^[A-Za-z0-9_-]{8,80}$/.test(answer.requestId)?answer.requestId:undefined;
  if(requestId)onRequestId?.(requestId);
  if(answer.status<200||answer.status>299){const error=classifyJubianFailure(answer.status,answer.body.toString('utf8'));if(requestId)error.requestId=requestId;const raw=answer.retryAfter;const seconds=typeof raw==='string'&&/^\d{1,5}$/.test(raw)?retrySeconds(Number(raw)):undefined;if(error.retryAfter===undefined&&seconds!==undefined)error.retryAfter=seconds;throw error;}
  const value=json(answer.body);if(!plain(value))throw new JubianGenError('bad_response',{status:answer.status,requestId});
  return value;
 }
 function openaiImages(value){
  const images=[];
  for(const item of Array.isArray(value.data)?value.data.slice(0,8):[]){
   if(typeof item?.b64_json==='string'&&item.b64_json)images.push({b64:item.b64_json});
   else if(typeof item?.url==='string'&&/^https?:\/\//i.test(item.url)&&item.url.length<=4096)images.push({url:item.url});
  }
  const u=plain(value.usage)?value.usage:undefined,details=plain(u?.input_tokens_details)?u.input_tokens_details:{};
  const count=v=>Number.isSafeInteger(v)&&v>=0?v:0;
  const usage=u&&(Number.isSafeInteger(u.input_tokens)||Number.isSafeInteger(u.output_tokens))?{input:count(u.input_tokens),output:count(u.output_tokens),image:count(details.image_tokens),cached:count(details.cached_tokens)}:undefined;
  return {images,usage};
 }
 function geminiImages(value){
  const images=[];let blocked=false;
  const reason=value.promptFeedback?.blockReason;if(typeof reason==='string'&&reason&&reason!=='BLOCK_REASON_UNSPECIFIED')blocked=true;
  for(const candidate of Array.isArray(value.candidates)?value.candidates.slice(0,8):[]){
   if(/SAFETY|PROHIBITED|BLOCKLIST|SPII/.test(String(candidate?.finishReason??'')))blocked=true;
   for(const part of Array.isArray(candidate?.content?.parts)?candidate.content.parts:[]){const data=part?.inlineData??part?.inline_data;if(typeof data?.data==='string'&&data.data)images.push({b64:data.data,mime:typeof data.mimeType==='string'?data.mimeType:undefined});}
  }
  if(!images.length&&blocked)throw new JubianGenError('content_rejected',{status:200});
  const meta=plain(value.usageMetadata)?value.usageMetadata:undefined;
  const usage=meta&&Number.isSafeInteger(meta.promptTokenCount)?{input:meta.promptTokenCount,output:Number.isSafeInteger(meta.candidatesTokenCount)?meta.candidatesTokenCount:0,image:0,cached:0}:undefined;
  return {images,usage};
 }
 return {
  /** @returns {boolean} Whether a 剧变 key is available now. */
  configured(){try{return !!key();}catch{return false;}},
  /** Generate images. References are read from our bucket through `open()` and streamed into the request body; nothing is written to disk.
   * @param {object} input `{model, protocol:'openai'|'gemini', prompt, n, size?, aspect?, imageSize?, refs:[{bytes, mime, open:()=>Promise<AsyncIterable<Uint8Array>>}], signal}`.
   * @returns {Promise<{images:Array<{b64?:string,url?:string,mime?:string}>, usage?:object, requestId?:string}>} Results as 剧变 returned them, normalized
   *  token usage, and 剧变's request id (`X-Oneapi-Request-Id`) when it sent one.
   * @throws {JubianGenError} Classified failure, with `requestId` when 剧变 named the failed call.
   */
  async images({model,protocol,prompt,n=1,size,aspect,imageSize,refs=[],signal}){
   let requestId;
   const common={timeoutMs:limits.image,maxBytes:maxImageResponseBytes,signal,onRequestId:id=>{requestId=id;}};
   let value;
   try{
    if(protocol==='gemini'){
     const config={responseModalities:['IMAGE'],...aspect?{imageConfig:{aspectRatio:aspect,...imageSize?{imageSize}:{}}}:{}};
     const head=textOf(`{"contents":[{"parts":[{"text":${JSON.stringify(prompt)}}`),tail=textOf(`]}],"generationConfig":${JSON.stringify(config)}}`);
     const pieces=refs.map(ref=>({open:textOf(`,{"inlineData":{"mimeType":${JSON.stringify(ref.mime)},"data":"`),close:textOf('"}}'),ref}));
     const length=head.length+tail.length+pieces.reduce((sum,piece)=>sum+piece.open.length+piece.close.length+base64Length(piece.ref.bytes),0);
     const chunks=async function*(){yield head;for(const piece of pieces){yield piece.open;yield* base64Of(await piece.ref.open());yield piece.close;}yield tail;};
     value=geminiImages(await exchange(`/v1beta/models/${encodeURIComponent(model)}:generateContent`,{...common,headers:{'content-type':'application/json'},body:{length,chunks}}));
    }else if(refs.length){
     const boundary='----muse'+Math.random().toString(16).slice(2)+Date.now().toString(16);
     const field=(name,content)=>textOf(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${content}\r\n`);
     const fields=[field('model',model),field('prompt',prompt),field('n',String(n)),...size?[field('size',size)]:[]];
     const parts=refs.map((ref,index)=>({head:textOf(`--${boundary}\r\nContent-Disposition: form-data; name="image[]"; filename="ref_${index}.${ref.mime.split('/')[1]??'png'}"\r\nContent-Type: ${ref.mime}\r\n\r\n`),ref}));
     const end=textOf(`\r\n--${boundary}--\r\n`),crlf=textOf('\r\n');
     const length=fields.reduce((sum,item)=>sum+item.length,0)+parts.reduce((sum,part)=>sum+part.head.length+part.ref.bytes+crlf.length,0)-crlf.length+end.length;
     const chunks=async function*(){for(const item of fields)yield item;for(let i=0;i<parts.length;i++){yield parts[i].head;yield* await parts[i].ref.open();if(i<parts.length-1)yield crlf;}yield end;};
     value=openaiImages(await exchange('/v1/images/edits',{...common,headers:{'content-type':'multipart/form-data; boundary='+boundary},body:{length,chunks}}));
    }else{
     value=openaiImages(await exchange('/v1/images/generations',{...common,headers:{'content-type':'application/json'},body:JSON.stringify({model,prompt,n,...size?{size}:{}})}));
    }
    if(!value.images.length)throw new JubianGenError('bad_response',{status:200});
   }catch(error){if(requestId&&error instanceof JubianGenError)error.requestId??=requestId;throw error;}
   return requestId?{...value,requestId}:value;
  },
  /** Submit one Seedance clip. Resolution, length and ratio ride in the prompt tail (`--resolution --duration --ratio`), the form Jingliu ran in production; sound is the
   * request body's `generate_audio`, because Volcengine has no text command for it and ignores unknown ones. Flags the user typed are removed first.
   * @param {object} input `{model, prompt, images:[{url, role:'reference_image'|'first_frame'}], ratio, durationSec, resolution, audio, signal, timeoutMs?}`; an image `url` may be
   *  `portrait://<char_id>`, which 剧变 enrols on the line that runs the task the first time it is used there (the submit then takes up to a minute or two longer);
   *  `timeoutMs` replaces the submit deadline for that case.
   * @returns {Promise<{taskId:string, requestId?:string}>} Provider task id, and 剧变's `X-Oneapi-Request-Id` for the submit when it sent one.
   * @throws {JubianGenError} Classified failure; `bad_response` after a 2xx without a task id (outcome unknown).
   */
  async submitVideo({model,prompt,images=[],ratio,durationSec,resolution,audio,signal,timeoutMs=limits.submit}){
   const text=prompt.replace(VIDEO_FLAGS,' ').trim()+` --resolution ${resolution} --duration ${durationSec} --ratio ${ratio}`;
   const content=[{type:'text',text},...images.map(image=>({type:'image_url',image_url:{url:image.url},role:image.role}))];
   let requestId;
   const value=await exchange('/doubao/api/v3/contents/generations/tasks',{timeoutMs,signal,headers:{'content-type':'application/json'},body:JSON.stringify({model,content,generate_audio:audio===true}),onRequestId:id=>{requestId=id;}});
   const taskId=value.id??value.task_id;
   if(typeof taskId!=='string'||!/^[A-Za-z0-9._:-]{1,200}$/.test(taskId))throw new JubianGenError('bad_response',{status:200,requestId});
   return requestId?{taskId,requestId}:{taskId};
  },
  /** Read one Seedance task.
   * @param {string} taskId Provider task id.
   * @param {object} [options] `{signal}`.
   * @returns {Promise<{state:'queued'|'running'|'succeeded'|'failed'|'output_unavailable', unconfirmed?:true, resultUrl?:string, tokens?:number, durationSec?:number, errorCode?:string}>} A conflicting in-progress reply cannot confirm the requested task.
   * @throws {JubianGenError} `not_found` for an unknown task, `bad_response` for a finished reply naming another task, or another classified failure.
   */
  async videoStatus(taskId,{signal}={}){
   if(typeof taskId!=='string'||!/^[A-Za-z0-9._:-]{1,200}$/.test(taskId))throw new JubianGenError('rejected');
   let value;
   try{value=await exchange('/doubao/api/v3/contents/generations/tasks/'+encodeURIComponent(taskId),{method:'GET',timeoutMs:limits.status,signal});}
   catch(error){if(error.status===404)throw new JubianGenError('not_found',{status:404});throw error;}
   const raw=String(value.status??'').toLowerCase();
   const usage=plain(value.usage)?value.usage:{};
   const tokens=Number.isSafeInteger(usage.completion_tokens)?usage.completion_tokens:Number.isSafeInteger(usage.total_tokens)?usage.total_tokens:undefined;
   const code=providerCode(value);
   const otherTask=(value.id!==undefined&&value.id!==taskId)||(value.task_id!==undefined&&value.task_id!==taskId);
   if(otherTask&&raw!=='queued'&&raw!=='running')throw new JubianGenError('bad_response',{status:200});
   if(raw==='succeeded'){
    const url=plain(value.content)?value.content.video_url:value.video_url;
    if(typeof url!=='string'||!/^https?:\/\//i.test(url)||url.length>4096)return {state:'output_unavailable',...tokens===undefined?{}:{tokens}};
    return {state:'succeeded',resultUrl:url,...tokens===undefined?{}:{tokens},...Number.isFinite(value.duration)&&value.duration>0?{durationSec:value.duration}:{}};
   }
   if(['failed','cancelled','canceled','expired'].includes(raw))return {state:'failed',...code?{errorCode:code}:{},diagnostic:providerDetails(value),...tokens===undefined?{}:{tokens}};
   if(raw==='queued'||raw==='running'){
    const conflict=value.success===false||value.error||otherTask;
    return conflict?{state:raw,unconfirmed:true}:{state:raw,...Number.isFinite(value.progress)&&value.progress>=0&&value.progress<=1?{progress:value.progress}:{}};
   }
   throw new JubianGenError('bad_response',{status:200});
  },
  /** Upload one portrait image (`POST /portrait/v1/portraits`, multipart field `file`). Uploading costs nothing; the same image from the same 剧变 account returns the same id
   *  with `reused: true`. 剧变 enrols the portrait only when a video first uses it.
   * @param {object} input `{bytes, mime, signal}`: the image bytes and their type (`image/png`, `image/jpeg` or `image/webp`).
   * @returns {Promise<{charId:string, reused:boolean}>} 剧变's portrait id.
   * @throws {JubianGenError} `rejected` (HTTP 400, or 413 for an image over 剧变's size limit) or another classified failure; `bad_response` after a 2xx without a usable id.
   */
  async uploadPortrait({bytes,mime,signal}){
   const boundary='----muse'+Math.random().toString(16).slice(2)+Date.now().toString(16),ext={'image/png':'png','image/jpeg':'jpg','image/webp':'webp'}[mime];
   if(!ext||!(bytes instanceof Uint8Array)||!bytes.byteLength)throw new JubianGenError('unsent');
   const head=textOf(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="portrait.${ext}"\r\nContent-Type: ${mime}\r\n\r\n`),end=textOf(`\r\n--${boundary}--\r\n`);
   const value=await exchange('/portrait/v1/portraits',{timeoutMs:limits.portrait,signal,headers:{'content-type':'multipart/form-data; boundary='+boundary},body:Buffer.concat([head,bytes,end])});
   if(typeof value.char_id!=='string'||!PORTRAIT_ID.test(value.char_id))throw new JubianGenError('bad_response',{status:200});
   return {charId:value.char_id,reused:value.reused===true};
  },
  /** Read one portrait's enrolment (`GET /portrait/v1/portraits/{char_id}`): `pending` before any line enrolled it, `active` once at least one line accepted it, `failed` when
   *  none did (a video that uses it then runs on the original image).
   * @param {string} charId Portrait id.
   * @param {object} [options] `{signal}`.
   * @returns {Promise<{status:'pending'|'active'|'failed', failReason?:string}>} Enrolment; `failReason` is the first refusal text 剧变 lists, at most 200 characters.
   * @throws {JubianGenError} `not_found` for an id this 剧变 account does not own, or another classified failure.
   */
  async portraitStatus(charId,{signal}={}){
   if(typeof charId!=='string'||!PORTRAIT_ID.test(charId))throw new JubianGenError('rejected');
   let value;
   try{value=await exchange('/portrait/v1/portraits/'+charId,{method:'GET',timeoutMs:limits.status,signal});}
   catch(error){if(error.status===404)throw new JubianGenError('not_found',{status:404});throw error;}
   const status=String(value.status??'').toLowerCase();
   if(!['pending','active','failed'].includes(status))throw new JubianGenError('bad_response',{status:200});
   const reason=(Array.isArray(value.enrolments)?value.enrolments:[]).map(item=>plain(item)?item.fail_reason:undefined).find(text=>typeof text==='string'&&text.trim());
   return {status,...reason?{failReason:[...reason.replace(/[\x00-\x1f\x7f]/g,' ').trim()].slice(0,200).join('')}:{}};
  },
  /** List model ids the key can see (`GET /v1/models`).
   * @param {object} [options] `{signal}`.
   * @returns {Promise<Set<string>>} Model ids.
   */
  async listModels({signal}={}){
   const value=await exchange('/v1/models',{method:'GET',timeoutMs:limits.models,maxBytes:2*1024*1024,signal});
   const ids=new Set();for(const item of Array.isArray(value.data)?value.data.slice(0,5000):[])if(typeof item?.id==='string'&&item.id.length<=128)ids.add(item.id);
   return ids;
  },
 };
}
