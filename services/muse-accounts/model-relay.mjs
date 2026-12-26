import {publicModelCatalog,publicModelMetadata,neutralModelNames,PUBLIC_MODEL_IDS} from './public-model-catalog.mjs';
import {observeModelUsageBytes} from './model-usage-stream.mjs';
import {forwardMeteredModel} from './model-usage.mjs';
import {forwardAlongChain,movesOn,requestSnapshot} from './model-fallback.mjs';
import {creditLabels,quotaErrorBody} from './credit-labels.mjs';
import {forwardedToolSchemas} from './model-tool-schema.mjs';
// Vendor credentials stay in the gateway's private data directory, never in a tenant mount.
import http from 'node:http';
import https from 'node:https';
import {lookup} from 'node:dns';
import {isIP} from 'node:net';
import {createHmac,timingSafeEqual,randomBytes} from 'node:crypto';
import {readFile,writeFile,rename,mkdir,chmod} from 'node:fs/promises';
import {dirname} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {Readable} from 'node:stream';
import {readModelRefusal,modelFailure,payloadTooLarge} from './model-errors.mjs';
import {createModelKeyPool,resolveModelKeyPoolPolicy,ModelKeyPoolError} from './model-key-pool.mjs';
import {closeModelUpstream,heldUntilAnswer,modelSseBytes,toolCallFinishBytes} from './model-sse.mjs';
import {UPSTREAM_REQUEST_ID,createModelRequestMetadata,observeModelResponseBytes,validatedModelClientId} from './model-request-metadata.mjs';

export function publicIPv4(address){
 if(isIP(address)!==4)return false;
 const [a,b]=address.split('.').map(Number);
 return !(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&(b===168||b===0||b===2)||a===100&&b>=64&&b<=127||a===198&&(b===18||b===19||b===51)||a===203&&b===0);
}
export function baseAddress(value){
 let url;try{url=new URL(value);}catch{throw Error('模型地址无效');}
 if(url.protocol!=='https:'||url.port&&url.port!=='443'||url.username||url.password||url.search||url.hash)throw Error('模型地址必须是无账号、参数的 HTTPS 443 地址');
 if(url.hostname==='localhost'||url.hostname.endsWith('.localhost')||url.hostname.includes(':')||isIP(url.hostname)&&!publicIPv4(url.hostname))throw Error('模型地址必须使用公网服务');
 return url.href.replace(/\/$/,'');
}
/**
 * Stored base URL is the API root, version segment included or not, so both
 * `https://host` and `https://host/v1` must land on the same completion path.
 * Missing `/v1` used to make providers answer a 307 that this relay never follows.
 */
export function completionEndpoint(baseURL){
 const url=new URL(baseAddress(baseURL));
 const path=url.pathname.replace(/\/+$/,'').replace(/\/chat\/completions$/,'');
 url.pathname=path.endsWith('/v1')||/\/v\d+$/.test(path)?path+'/chat/completions':path+'/v1/chat/completions';
 url.search='';url.hash='';
 return url;
}
export function accountToken(secret,id){return id+'.'+createHmac('sha256',secret).update(id).digest('hex');}
export async function openModelConfig(file){
 let current={revision:0,name:'编辑部统一模型',baseURL:'',model:'',apiKey:'',contextWindow:128000,maxTokens:8192};
 try{current=JSON.parse(await readFile(file,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
 let queue=Promise.resolve();
 return {private:()=>({...current}),view:()=>{const {apiKey,...safe}=current;return {...safe,keyConfigured:!!apiKey};},
 update:input=>{const task=queue.then(async()=>{
  if(Number(input.revision)!==current.revision)throw Error('配置已变化，请刷新后重试');
  const next={revision:current.revision+1,name:String(input.name||'编辑部统一模型').trim(),baseURL:baseAddress(input.baseURL),model:String(input.model||'').trim(),apiKey:input.apiKey?String(input.apiKey).trim():current.apiKey,contextWindow:Number(input.contextWindow),maxTokens:Number(input.maxTokens)};
  if(!next.name||next.name.length>80||!next.model||next.model.length>200||/[\r\n]/.test(next.model)||!next.apiKey||next.apiKey.length>4096||/[^\x21-\x7e]/.test(next.apiKey))throw Error('请填写有效的名称、模型 ID 和 API Key');
  if(!Number.isSafeInteger(next.contextWindow)||next.contextWindow<1024||next.contextWindow>2000000||!Number.isSafeInteger(next.maxTokens)||next.maxTokens<1||next.maxTokens>next.contextWindow)throw Error('上下文和输出上限无效');
  await mkdir(dirname(file),{recursive:true,mode:0o700});const tmp=file+'.'+randomBytes(8).toString('hex')+'.tmp';await writeFile(tmp,JSON.stringify(next),{mode:0o600});await chmod(tmp,0o600);await rename(tmp,file);current=next;
 });queue=task.catch(()=>{});return task;}};
}
/** Resolve model connection retry and DNS answer reuse from deployment settings.
 * @param {object} env Deployment environment; this module resolves `process.env` once when it loads.
 * @returns {{dnsCacheMs:number,connectRetries:number,connectRetryDelayMs:number}} Validated transport policy.
 * @throws {Error} A setting is not a decimal integer within its range.
 */
export function resolveModelTransportPolicy(env=process.env){
 const number=(name,fallback,max)=>{
  const raw=env[name];if(raw===undefined)return fallback;
  if(typeof raw!=='string'||!/^\d{1,7}$/.test(raw)||Number(raw)>max)throw Error('Invalid Muse model transport policy: '+name);
  return Number(raw);
 };
 return {dnsCacheMs:number('MUSE_MODEL_DNS_CACHE_MS',30000,300000),
  connectRetries:number('MUSE_MODEL_CONNECT_RETRIES',1,1),
  connectRetryDelayMs:number('MUSE_MODEL_CONNECT_RETRY_DELAY_MS',250,5000)};
}
const transportPolicy=resolveModelTransportPolicy();
/** Error code of a lookup whose answer contains no usable public IPv4 address. */
export const NON_PUBLIC_ADDRESS_CODE='ERR_MUSE_NO_PUBLIC_IPV4';
const MAX_CACHED_HOSTS=256;
/** Create a DNS lookup that admits only public IPv4 answers and reuses a validated answer per host.
 * Resolver failures keep their own error and code and are never cached; a non-public answer fails with `NON_PUBLIC_ADDRESS_CODE`.
 * @param {object} options `cacheMs` answer reuse time (0 disables reuse), optional `resolve` with the `dns.lookup` signature and monotonic millisecond `now`.
 * @returns {((host:string,options:object,callback:Function)=>void)&{forget:(host:string)=>void}} `net.connect` lookup that pins each socket to one validated address; `forget` drops a host's reused answer.
 */
export function createPublicLookup({cacheMs,resolve=lookup,now=()=>performance.now()}){
 if(!Number.isSafeInteger(cacheMs)||cacheMs<0)throw Error('Invalid model DNS cache time');
 const answers=new Map();
 const pinnedLookup=(host,options,callback)=>{
  // Pin the actual socket to the validated answer, including all:true consumers.
  const pin=address=>{if(options?.all)callback(null,[{address,family:4}]);else callback(null,address,4);};
  const cached=answers.get(host);
  if(cached&&cached.expires>now()){process.nextTick(pin,cached.address);return;}
  if(cached)answers.delete(host);
  resolve(host,{family:4,all:true},(error,records)=>{
   if(error){callback(error);return;}
   if(!records?.length||records.some(row=>!publicIPv4(row.address))){callback(Object.assign(Error('模型地址必须解析到公网 IPv4'),{code:NON_PUBLIC_ADDRESS_CODE}));return;}
   if(cacheMs>0){
    answers.delete(host);answers.set(host,{address:records[0].address,expires:now()+cacheMs});
    if(answers.size>MAX_CACHED_HOSTS)answers.delete(answers.keys().next().value);
   }
   pin(records[0].address);
  });
 };
 pinnedLookup.forget=host=>{answers.delete(host);};
 return pinnedLookup;
}
/** Model upstream lookup with the deployment's `MUSE_MODEL_DNS_CACHE_MS` answer reuse; see `createPublicLookup`. */
export const publicLookup=createPublicLookup({cacheMs:transportPolicy.dnsCacheMs});
/** Read a public HTTPS model listing with pinned DNS and without redirecting credentials.
 * @param {string} url The validated API listing URL.
 * @param {object} init Parser-owned headers and cancellation signal.
 * @returns {Promise<Response>} Streamed response for the bounded model-list parser.
 */
export async function fetchPublicModelListing(url,init){
 const target=new URL(baseAddress(url));
 return await new Promise((resolve,reject)=>{
  const request=https.request(target,{method:'GET',headers:Object.fromEntries(new Headers(init.headers)),lookup:publicLookup,signal:init.signal},response=>{
   const status=response.statusCode>=200&&response.statusCode<=599?response.statusCode:502;
   if(status!==200){response.resume();resolve(new Response(null,{status}));return;}
   const headers=Object.fromEntries(Object.entries(response.headers).filter(([,value])=>value!==undefined).map(([key,value])=>[key,Array.isArray(value)?value.join(', '):value]));
   resolve(new Response(Readable.toWeb(response),{status,headers}));
  });
  request.on('error',reject);request.end();
 });
}
/** Response header naming which credential check a refusal failed, so a client can say which one to fix.
 * Only a gateway answer carries it; a supplied `x-muse-auth` on the request never reaches this header. */
/** Largest chat request body the relays accept; a larger one is refused with 413 `payload_too_large` naming this limit. */
export const REQUEST_LIMIT_BYTES=24*1024*1024;
export const AUTH_MARK='x-muse-auth';
/** `AUTH_MARK` value: the supplier refused the credential this gateway holds; the person's sign-in is unrelated. */
export const AUTH_UPSTREAM='upstream';
/** `AUTH_MARK` value: the person's Muse sign-in is gone or expired. */
export const AUTH_SESSION='session';
/** `AUTH_MARK` value: the administrator never configured a credential for the route. */
export const AUTH_MISSING='missing';
const failoverStatus=new Set([402,429,500,502,503,504]);
const failoverConnectError=new Set(['ECONNREFUSED','ECONNRESET','EAI_AGAIN','ENOTFOUND','ETIMEDOUT']);
// Lookup and TCP/TLS connect failures that are retried only while no request byte can have left this process.
const connectRetryError=new Set(['EAI_AGAIN','EAI_FAIL','ENOTFOUND','ECONNREFUSED','ECONNRESET','ETIMEDOUT','EHOSTUNREACH','ENETUNREACH','ENETDOWN','EHOSTDOWN']);

/** Forward one request, ending SSE on [DONE] rather than transport EOF.
 * The body is sent as `forwardedToolSchemas` gives it: unchanged except for a Gemini model's non-string tool `enum` values.
 * A lookup or TCP/TLS connect failure on a new socket is retried at most `transport.connectRetries` times after `transport.connectRetryDelayMs`,
 * only before the socket's TLS `secureConnect` (no request byte sent) and never after cancellation, on a reused socket, or after any upstream status.
 * Attempts that request supplier failover leave pre-connection failures to that failover. A single-attempt request never reconnects. A protected trial requires
 * a synchronous reservation for the serialized POST and never reuses it for another connection attempt.
 * @param {object} options Private settings, body, client response, cancellation, optional admission wait, bounded metadata and usage observers, supplier failover callbacks, and optional transport policy (the deployment policy by default).
 * @returns {Promise<void|object>} Resolves after forwarding and upstream teardown. When requested, returns a retryable refusal before writing any client response.
 */
export async function forwardModel({config,body,res,signal,queueMs,metadata,usage,allowSupplierFailover=false,onAccepted,transport=transportPolicy,moveOn,beforePost,singleAttempt=false}){
 const target=completionEndpoint(config.baseURL),serialized=JSON.stringify(forwardedToolSchemas(body));
 if(beforePost&&!beforePost(target.href,serialized))return;
 metadata?.forwarded({model:body.model,bytes:Buffer.byteLength(serialized),stream:body.stream,secret:config.apiKey,queueMs});
 let upstream,response,connected=false;const eof=()=>metadata?.eof();
 try{
  const started=performance.now();
  for(let retries=0;;retries++){
   connected=false;
   try{
    response=await new Promise((resolve,reject)=>{
     upstream=https.request(target,{method:'POST',lookup:publicLookup,signal,headers:{'content-type':'application/json',authorization:'Bearer '+config.apiKey,accept:body.stream?'text/event-stream':'application/json'}},resolve);
     upstream.once('socket',socket=>{
      // A connection that could already carry a POST must never be replayed after a transport error.
      connected=upstream.reusedSocket||!socket.connecting;
      if(!connected)socket.once(socket.encrypted?'secureConnect':'connect',()=>{connected=true;});
     });
     upstream.setTimeout(300000,()=>upstream.destroy(Error('Upstream idle timeout')));
     upstream.on('error',reject);upstream.end(serialized);
    });
    break;
   }catch(error){
    if(singleAttempt||beforePost||allowSupplierFailover||connected||signal?.aborted||retries>=transport.connectRetries||!connectRetryError.has(error?.code))throw error;
    metadata?.connectRetry(error);
    // The retry resolves again instead of reusing an address that just failed.
    publicLookup.forget(target.hostname);
    await closeModelUpstream(upstream);upstream=undefined;
    await delay(transport.connectRetryDelayMs,undefined,{signal});
   }
  }
  metadata?.upstream(response.statusCode);metadata?.upstreamRequestId(response.headers['x-oneapi-request-id']);
  // A refused first supplier attempt is not the request's usage outcome; the next attempt reports its own status.
  if(allowSupplierFailover&&failoverStatus.has(response.statusCode))return {retryable:'upstream_http'};
  usage?.upstream(response.statusCode);response.once('end',eof);
  const timings={'server-timing':[
   ...(queueMs===undefined?[]:['gateway-queue;dur='+queueMs.toFixed(1)]),
   'upstream-headers;dur='+(performance.now()-started).toFixed(1),
  ].join(', ')};
  if(response.statusCode<200||response.statusCode>=300){
   metadata?.failed('upstream_http');metadata?.client(response.statusCode>=400&&response.statusCode<500?response.statusCode:502);
   const {failure,detail}=await readModelRefusal(response,{requestBytes:Buffer.byteLength(serialized)});metadata?.upstreamError(detail);
   console.error(upstreamRefusalLine({status:response.statusCode,model:body.model,requestId:response.headers['x-oneapi-request-id'],failure,detail}));
   // The owner's model chain passes this refusal to its next model; nothing has been written to the client.
   if(moveOn?.(failure,response.statusCode))return {movedOn:true,code:failure.error?.code,status:response.statusCode,detail};
   const retryAfter=response.headers['retry-after'];
   res.writeHead(response.statusCode>=400&&response.statusCode<500?response.statusCode:502,{'content-type':'application/json','cache-control':'no-store',...timings,
    // A 401 or 403 that names an exhausted balance is a supplier account fault, not a refused credential.
    ...failure.error?.code==='authentication_error'?{[AUTH_MARK]:AUTH_UPSTREAM}:{},
    ...(response.statusCode===429&&typeof retryAfter==='string'&&/^\d{1,5}$/.test(retryAfter)?{'retry-after':retryAfter}:{})});
   res.end(JSON.stringify(failure));return;
  }
  if(body.stream&&!String(response.headers['content-type']||'').toLowerCase().includes('text/event-stream')){
   metadata?.failed('invalid_content_type');metadata?.client(502);
   res.writeHead(502,{'content-type':'application/json','cache-control':'no-store',...timings});res.end(JSON.stringify(modelFailure(502,'')));return;
  }
  const source=body.stream?modelSseBytes(response,signal):response;
  const observed=metadata?observeModelResponseBytes(source,metadata):source;
  const metered=usage?observeModelUsageBytes(observed,usage):observed;
  // Metadata and usage observe upstream bytes; only the client copy is corrected.
  const client=body.stream?toolCallFinishBytes(metered):metered;
  // A chain model that is not the last one must start its answer before anything is written: an HTTP 200 that ends empty
  // (no text, reasoning, tool call, finish reason or error) moves on like a refusal. Its bytes were observed to the end,
  // so its usage stays recorded (the owner: what 剧变 charged is charged).
  const answer=moveOn?await heldUntilAnswer(client,{stream:Boolean(body.stream)}):client;
  if(!answer)return {movedOn:true,code:'empty_answer',status:response.statusCode};
  onAccepted?.();
  metadata?.client(200);
  res.writeHead(200,{'content-type':body.stream?'text/event-stream; charset=utf-8':'application/json','cache-control':'no-store','x-accel-buffering':'no',...timings});
  await pipeline(answer,res);
 }catch(error){
  if(allowSupplierFailover&&!signal?.aborted&&!connected&&!response&&failoverConnectError.has(error?.code))return {retryable:'connect'};
  metadata?.failed(signal?.aborted&&!res.writableFinished?'cancelled':'transport',error);throw error;
 }finally{
  if(response){response.off('end',eof);await closeModelUpstream(response);}
  if(upstream)await closeModelUpstream(upstream);
 }
}
/** The journal line for a refused model request: the status, the model sent, the gateway's classification (`code` and `reason`),
 * the provider's own error code, and the supplier's request id (剧变's `X-Oneapi-Request-Id`, the key of its call log). Only
 * values matching fixed patterns are written; the provider's free text stays in the scrubbed metadata record.
 * @param {{status:number,model:unknown,requestId:unknown,failure:{error?:{code?:string,reason?:string}},detail?:{code?:unknown}|null}} input
 *   Upstream status, forwarded model id, the request id header, readModelRefusal's failure and detail.
 * @returns {string} One `[muse-model-relay]` line.
 */
export function upstreamRefusalLine({status,model,requestId,failure,detail}){
 const id=(value,pattern)=>typeof value==='string'&&pattern.test(value)?value:null;
 const forwarded=id(model,/^[A-Za-z0-9._:/@-]{1,120}$/),code=id(failure?.error?.code,/^[a-z_]{1,40}$/),reason=id(failure?.error?.reason,/^[a-z_]{1,40}$/);
 const own=id(detail?.code,/^[A-Za-z0-9_.-]{1,64}$/),request=id(requestId,UPSTREAM_REQUEST_ID);
 const parts=[code&&(reason?code+'/'+reason:code),own&&'upstream code '+own,request&&'request id '+request].filter(Boolean);
 return `[muse-model-relay] upstream status ${status} for ${forwarded??'an unnamed model'}${parts.length?' ('+parts.join('; ')+')':''}`;
}

/** Apply the selected route to one attempt before quota accounting or forwarding.
 * @param {{model:string,maxTokens:number}} settings Resolved supplier model and output limit.
 * @param {object} target Mutable request for this attempt, including either or both token fields.
 * @returns {void}
 */
export function applyModelLimits(settings,target){
 target.model=settings.model;
 for(const key of ['max_tokens','max_completion_tokens'])if(target[key]!==undefined)target[key]=Math.min(target[key],settings.maxTokens);
 if(target.max_tokens===undefined&&target.max_completion_tokens===undefined)target.max_tokens=settings.maxTokens;
}

/** Resolve the model's declared default effort while retaining an explicit request choice.
 * @param {object} config Resolved private model settings.
 * @param {object} body Parsed Chat Completions request, updated in place.
 * @returns {void}
 * @throws {Error} The request selects an undeclared effort or disables GLM-5.3 thinking.
 */
export function resolveModelReasoning(config,body){
 if(body.reasoning_effort!==undefined&&(!config.reasoningEfforts||typeof body.reasoning_effort!=='string'||!Object.values(config.reasoningEfforts).includes(body.reasoning_effort)))throw Error('模型不支持所选思考档位');
 if(config.thinking==='disabled'){body.thinking={type:'disabled'};delete body.reasoning_effort;return;}
 const glm=/^glm-5[.-]3(?:-|$)/i.test(config.model.split('/').at(-1));
 if(glm&&body.thinking?.type==='disabled')throw Error('GLM-5.3 不支持关闭思考，请选择模型支持的思考档位');
 if(body.reasoning_effort===undefined&&body.thinking?.type!=='disabled'&&config.defaultReasoningEffort!==undefined)body.reasoning_effort=config.reasoningEfforts[config.defaultReasoningEffort];
 if(glm&&body.reasoning_effort!==undefined){
  const ark=config.baseURL!==undefined&&new URL(config.baseURL).origin==='https://ark.cn-beijing.volces.com';
  body.thinking=ark?{type:'enabled'}:{type:'enabled',clear_thinking:false};
 }
}
/** Create the cloud-workspace relay with cancellable supplier-key reservations.
 * @param {object} options Account authentication, private models, optional DeepSeek Flash routing, public catalog policy (`selected` by default or `all`), forwarding, optional shared key pool and synchronous metadata sink.
 * @returns {http.Server} HTTP relay; closing it releases only an internally created pool.
 * @throws {Error} The public catalog policy is invalid.
 */
export function createModelRelay({config,globalModels,flashRouting,modelCatalog='selected',publicModelIds=PUBLIC_MODEL_IDS,publicModelRoles=new Map(),secret,accounts,forward=forwardModel,keyPoolPolicy=resolveModelKeyPoolPolicy(),keyPool,metadataSink,usageLedger,modelUsage,fallback,credit}){
 publicModelCatalog(modelCatalog);
 const active=new Map();
 const poolKeys=()=>globalModels?.credentialPool?.('zhipu-official')??[];
 const pool=keyPool??createModelKeyPool({keys:poolKeys,...keyPoolPolicy});
 const changed=id=>{for(const controller of active.get(id)||[])controller.abort();};accounts.on('change',changed);
 const server=http.createServer(async(req,res)=>{
  const completionRoute=/^\/v1(?:\/([a-z][a-z0-9-]{0,63}))?\/chat\/completions$/.exec(req.url);
  const metadata=completionRoute&&req.method==='POST'?createModelRequestMetadata({clientId:req.headers['x-muse-client-request-id'],route:completionRoute[1]??'muse-shared',sink:metadataSink,
   sensitiveTokens:[typeof req.headers.authorization==='string'?req.headers.authorization.replace(/^Bearer /,''):undefined]}):undefined;
  if(metadata)res.setHeader('x-muse-server-request-id',metadata.serverRequestId);
  const fail=(status,message,headers={},error)=>{metadata?.client(status);metadata?.failed('request_rejected');if(res.headersSent){res.destroy();return;}res.writeHead(status,{'content-type':'application/json','cache-control':'no-store',...headers});res.end(JSON.stringify({error:error??{message}}));};
  let controllers,controller,abort,id,lease,queueMs,usageTicket,bodyBytes=0,charged=false;
  try{
   const token=req.headers.authorization?.replace(/^Bearer /,'');id=token?.split('.')[0];
   if(!/^[a-f0-9]{16}\.[a-f0-9]{64}$/.test(token||'')||!timingSafeEqual(Buffer.from(token),Buffer.from(accountToken(secret,id)))||!accounts.get(id)||accounts.get(id).disabled){fail(401,'工作间认证失效',{[AUTH_MARK]:AUTH_SESSION});return;}
   let current=config?.private()||{};
   if(req.url==='/v1/muse-config'&&req.method==='GET'){
    const directory=globalModels?.metadata(),published=publicModelMetadata(directory,modelCatalog,fallback?fallback.catalogIds(publicModelIds):publicModelIds,publicModelRoles);
    const named=neutralModelNames(flashRouting?flashRouting.catalog(directory,published):published),catalog=fallback?fallback.annotate(named):named;
    res.setHeader('content-type','application/json');res.setHeader('cache-control','no-store');res.end(JSON.stringify({revision:current.revision,configured:!!current.apiKey,model:'muse-shared',name:current.name,contextWindow:current.contextWindow,maxTokens:current.maxTokens,...catalog}));return;
   }
   const route=req.url.match(/^\/v1\/([a-z][a-z0-9-]{0,63})\/chat\/completions$/)?.[1];
   if((req.url!=='/v1/chat/completions'&&!route)||req.method!=='POST'){fail(404,'接口不存在');return;}
   if(usageLedger)try{usageTicket=await usageLedger.begin({accountId:id,requestId:metadata.serverRequestId,clientRequestId:validatedModelClientId(req.headers['x-muse-client-request-id']),channel:'cloud-relay',route:route??'muse-shared'});}
   catch(error){fail(503,'用量记录暂不可用；本次未调用模型，请稍后重试');return;}
   controllers=active.get(id)||new Set();active.set(id,controllers);
   controller=new AbortController();controllers.add(controller);abort=()=>controller.abort();req.on('aborted',abort);res.on('close',abort);
   let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;metadata?.ingress(size);if(size>REQUEST_LIMIT_BYTES){fail(413,'',{},payloadTooLarge({limitBytes:REQUEST_LIMIT_BYTES}));return;}chunks.push(chunk);}
   metadata?.ingress(size,true);bodyBytes=size;
   let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{fail(400,'请求格式错误');return;}
   if(!body||typeof body.model!=='string'||!Array.isArray(body.messages)){fail(400,'请选择管理员配置的统一模型');return;}
   const isFlash=flashRouting?.matches(route,body.model);
   const flash=isFlash?flashRouting.resolve():undefined;
   if(isFlash&&!flash){fail(503,'该模型线路暂不可用，请联系管理员检查配置');return;}
   if(route){current=flash?.config??globalModels?.resolve(route,body.model);if(!current){fail(400,'请选择管理员配置的模型');return;}
   }else if(body.model!=='muse-shared'){fail(400,'请选择管理员配置的统一模型');return;}
   else if(globalModels){current=globalModels.resolve('muse-shared',current.model);if(!current){fail(400,'统一模型已撤回，请重新选择管理员配置的模型');return;}
   }
   metadata?.request(body.model);
   if(!flash&&!current.apiKey){fail(503,'管理员尚未配置模型凭据',{[AUTH_MARK]:AUTH_MISSING});return;}
   if(!accounts.get(id)||accounts.get(id).disabled){fail(401,'账户不可用',{[AUTH_MARK]:AUTH_SESSION});return;}
   for(const key of ['max_tokens','max_completion_tokens'])if(body[key]!==undefined&&(!Number.isSafeInteger(body[key])||body[key]<1)){fail(400,'输出上限无效');return;}
   try{resolveModelReasoning(current,{...body});}catch(error){fail(400,error.message);return;}
   if(route==='zhipu-official'&&poolKeys().length){
    const queuedAt=performance.now();lease=await pool.acquire(controller.signal);queueMs=performance.now()-queuedAt;controller.signal.throwIfAborted();
    const latest=globalModels.resolve(route,body.model);
    if(!latest?.apiKey||!poolKeys().includes(lease.key)){fail(503,'模型配置已变化，请刷新模型列表');return;}
    current={...latest,apiKey:lease.key};
   }
   controller.signal.throwIfAborted();
   const requested=body.model,plan=route&&!flash?fallback?.plan(route,requested,body,{metadata:globalModels?.metadata()}):undefined;
   const original=plan?requestSnapshot(body):undefined;
   if(!plan?.retired){
    body.model=current.model;
    try{resolveModelReasoning(current,body);}catch(error){fail(400,error.message);return;}
    applyModelLimits(current,body);
   }
   // The money ledger holds this request's upper cost before any model sees it; a refusal is final (no model of the chain is tried).
   const refused=metadata&&credit?.chatBegin({account:id,requestId:metadata.serverRequestId,model:requested,bytes:size,maxTokens:body.max_tokens??body.max_completion_tokens,labels:creditLabels(req.headers)});
   if(refused){fail(402,refused.reason,{},quotaErrorBody(refused));return;}
   charged=!!(metadata&&credit);
   const send=(settings,provider,target,moveOn)=>forwardMeteredModel({ledger:modelUsage,accountId:id,provider,model:settings.model,entry:'legacy',
    forward:flash?request=>flash.forward({req,accountId:id,body:request.body,res,signal:request.signal,metadata,forward:options=>forward({...options,usage:request.usage})}):options=>forward({...options,...moveOn?{moveOn}:{}}),
    request:{config:settings,body:target,res,signal:controller.signal,queueMs,metadata}});
   if(!plan)await send(current,route??'muse-shared',body);
   else await forwardAlongChain({candidates:plan.candidates,res,signal:controller.signal,
    onMove:(candidate,outcome)=>metadata?.modelFallback({model:candidate.id,upstreamStatus:outcome.status,code:outcome.code}),
    attempt:async(candidate,{index,last})=>{
     // A check that ends the request here (such as the gateway's own quota refusal) writes its answer and returns without `movedOn`;
     // only a supplier's refusal from forwardModel moves on to the next model.
     if(index===0&&!plan.retired)return send(current,candidate.route,body,last?undefined:movesOn);
     const settings=candidate.route==='zhipu-official'&&poolKeys().length?undefined:globalModels?.resolve(candidate.route,candidate.id);
     const target=original();target.model=settings?.model;
     let usable=!!settings?.apiKey;
     if(usable)try{resolveModelReasoning(settings,target);}catch{delete target.reasoning_effort;delete target.thinking;try{resolveModelReasoning(settings,target);}catch{usable=false;}}
     if(!usable){if(last){fail(503,'模型暂时都不可用，请稍后重试');return;}return {movedOn:true,code:'not_configured',status:null};}
     applyModelLimits(settings,target);metadata?.answeredBy(candidate.id);res.setHeader('x-muse-model-answered',candidate.id);
     if(charged)credit.chatAttempt({requestId:metadata.serverRequestId,model:candidate.id,bytes:size,maxTokens:target.max_tokens??target.max_completion_tokens});
     return send(settings,candidate.route,target,last?undefined:movesOn);
    }});
  }catch(error){metadata?.failed(controller?.signal.aborted&&!res.writableFinished?'cancelled':'transport',error);if(controller?.signal.aborted)fail(401,'账户失效或请求已取消');
   else if(error instanceof ModelKeyPoolError)fail(503,'模型请求正在排队，请稍后重试',{'retry-after':'1'});
   else{console.error('[muse-model-relay] 连接失败');fail(502,'模型服务连接失败，请联系管理员检查配置。');}}
  finally{
   const record=metadata?.finish(res.statusCode);lease?.release();if(abort){req.off('aborted',abort);res.off('close',abort);}if(controller)controllers?.delete(controller);if(controllers?.size===0)active.delete(id);
   if(charged)try{credit.chatFinish({requestId:metadata.serverRequestId,bytes:bodyBytes,record});}catch(error){console.error('[muse-credit] Cloud charge was not settled: '+String(error?.code??error?.message??'error').slice(0,80));}
   if(usageTicket)try{await usageLedger.finish(usageTicket,record);}catch(error){console.error('[muse-usage] Cloud result remains unconfirmed; inspect the usage ledger.');}
  }
 });server.on('close',()=>{accounts.off('change',changed);for(const controllers of active.values())for(const controller of controllers)controller.abort();if(!keyPool)pool.close();});return server;
}
