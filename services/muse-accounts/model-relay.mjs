import {publicModelCatalog,publicModelMetadata,neutralModelNames} from './public-model-catalog.mjs';
import {observeModelUsageBytes} from './model-usage-stream.mjs';
import {forwardMeteredModel} from './model-usage.mjs';
// Vendor credentials stay in the gateway's private data directory, never in a tenant mount.
import http from 'node:http';
import https from 'node:https';
import {lookup} from 'node:dns';
import {isIP} from 'node:net';
import {createHmac,timingSafeEqual,randomBytes} from 'node:crypto';
import {readFile,writeFile,rename,mkdir,chmod} from 'node:fs/promises';
import {dirname} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {Readable} from 'node:stream';
import {readModelFailure,modelFailure} from './model-errors.mjs';
import {createModelKeyPool,resolveModelKeyPoolPolicy,ModelKeyPoolError} from './model-key-pool.mjs';
import {closeModelUpstream,modelSseBytes,toolCallFinishBytes} from './model-sse.mjs';
import {createModelRequestMetadata,observeModelResponseBytes,validatedModelClientId} from './model-request-metadata.mjs';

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
export function publicLookup(host,options,callback){
 lookup(host,{family:4,all:true},(error,records)=>{
  if(error||!records?.length||records.some(row=>!publicIPv4(row.address))){callback(Error('模型地址必须解析到公网 IPv4'));return;}
  // Pin the actual socket to the validated answer, including all:true consumers.
  if(options?.all)callback(null,[records[0]]);else callback(null,records[0].address,4);
 });
}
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
const failoverStatus=new Set([402,429,500,502,503,504]);
const failoverConnectError=new Set(['ECONNREFUSED','ECONNRESET','EAI_AGAIN','ENOTFOUND','ETIMEDOUT']);

/** Forward one request without retries, ending SSE on [DONE] rather than transport EOF.
 * @param {object} options Private settings, body, client response, cancellation, optional admission wait, bounded metadata and usage observers, and supplier failover callbacks.
 * @returns {Promise<void|object>} Resolves after forwarding and upstream teardown. When requested, returns a retryable refusal before writing any client response.
 */
export async function forwardModel({config,body,res,signal,queueMs,metadata,usage,allowSupplierFailover=false,onAccepted}){
 const target=completionEndpoint(config.baseURL),serialized=JSON.stringify(body);
 metadata?.forwarded({model:body.model,bytes:Buffer.byteLength(serialized),stream:body.stream,secret:config.apiKey});
 let upstream,response,connected=false;const eof=()=>metadata?.eof();
 try{
  const started=performance.now();
  response=await new Promise((resolve,reject)=>{
   upstream=https.request(target,{method:'POST',lookup:publicLookup,signal,headers:{'content-type':'application/json',authorization:'Bearer '+config.apiKey,accept:body.stream?'text/event-stream':'application/json'}},resolve);
   if(allowSupplierFailover)upstream.once('socket',socket=>{
    // A connection that could already carry a POST must never be replayed after a transport error.
    connected=upstream.reusedSocket||!socket.connecting;
    if(!connected)socket.once('secureConnect',()=>{connected=true;});
   });
   upstream.setTimeout(300000,()=>upstream.destroy(Error('Upstream idle timeout')));
   upstream.on('error',reject);upstream.end(serialized);
  });
  metadata?.upstream(response.statusCode);
  // A refused first supplier attempt is not the request's usage outcome; the next attempt reports its own status.
  if(allowSupplierFailover&&failoverStatus.has(response.statusCode))return {retryable:'upstream_http'};
  usage?.upstream(response.statusCode);response.once('end',eof);
  const timings={'server-timing':[
   ...(queueMs===undefined?[]:['gateway-queue;dur='+queueMs.toFixed(1)]),
   'upstream-headers;dur='+(performance.now()-started).toFixed(1),
  ].join(', ')};
  if(response.statusCode<200||response.statusCode>=300){
   metadata?.failed('upstream_http');metadata?.client(response.statusCode>=400&&response.statusCode<500?response.statusCode:502);
   console.error('[muse-model-relay] upstream status',response.statusCode);
   const failure=await readModelFailure(response);
   const retryAfter=response.headers['retry-after'];
   res.writeHead(response.statusCode>=400&&response.statusCode<500?response.statusCode:502,{'content-type':'application/json','cache-control':'no-store',...timings,
    ...(response.statusCode===429&&typeof retryAfter==='string'&&/^\d{1,5}$/.test(retryAfter)?{'retry-after':retryAfter}:{})});
   res.end(JSON.stringify(failure));return;
  }
  if(body.stream&&!String(response.headers['content-type']||'').toLowerCase().includes('text/event-stream')){
   metadata?.failed('invalid_content_type');metadata?.client(502);
   res.writeHead(502,{'content-type':'application/json','cache-control':'no-store',...timings});res.end(JSON.stringify(modelFailure(502,'')));return;
  }
  onAccepted?.();
  metadata?.client(200);
  res.writeHead(200,{'content-type':body.stream?'text/event-stream; charset=utf-8':'application/json','cache-control':'no-store','x-accel-buffering':'no',...timings});
  const source=body.stream?modelSseBytes(response):response;
  const observed=metadata?observeModelResponseBytes(source,metadata):source;
  const metered=usage?observeModelUsageBytes(observed,usage):observed;
  // Metadata and usage observe upstream bytes; only the client copy is corrected.
  await pipeline(body.stream?toolCallFinishBytes(metered):metered,res);
 }catch(error){
  if(allowSupplierFailover&&!signal?.aborted&&!connected&&!response&&failoverConnectError.has(error?.code))return {retryable:'connect'};
  metadata?.failed(signal?.aborted&&!res.writableFinished?'cancelled':'transport',error);throw error;
 }finally{
  if(response){response.off('end',eof);await closeModelUpstream(response);}
  if(upstream)await closeModelUpstream(upstream);
 }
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
export function createModelRelay({config,globalModels,flashRouting,modelCatalog='selected',secret,accounts,forward=forwardModel,keyPoolPolicy=resolveModelKeyPoolPolicy(),keyPool,metadataSink,usageLedger,modelUsage}){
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
  const fail=(status,message,headers={})=>{metadata?.client(status);metadata?.failed('request_rejected');if(res.headersSent){res.destroy();return;}res.writeHead(status,{'content-type':'application/json','cache-control':'no-store',...headers});res.end(JSON.stringify({error:{message}}));};
  let controllers,controller,abort,id,lease,queueMs,usageTicket;
  try{
   const token=req.headers.authorization?.replace(/^Bearer /,'');id=token?.split('.')[0];
   if(!/^[a-f0-9]{16}\.[a-f0-9]{64}$/.test(token||'')||!timingSafeEqual(Buffer.from(token),Buffer.from(accountToken(secret,id)))||!accounts.get(id)||accounts.get(id).disabled){fail(401,'工作间认证失效');return;}
   let current=config?.private()||{};
   if(req.url==='/v1/muse-config'&&req.method==='GET'){
    const directory=globalModels?.metadata(),published=publicModelMetadata(directory,modelCatalog);
    const catalog=neutralModelNames(flashRouting?flashRouting.catalog(directory,published):published);
    res.setHeader('content-type','application/json');res.setHeader('cache-control','no-store');res.end(JSON.stringify({revision:current.revision,configured:!!current.apiKey,model:'muse-shared',name:current.name,contextWindow:current.contextWindow,maxTokens:current.maxTokens,...catalog}));return;
   }
   const route=req.url.match(/^\/v1\/([a-z][a-z0-9-]{0,63})\/chat\/completions$/)?.[1];
   if((req.url!=='/v1/chat/completions'&&!route)||req.method!=='POST'){fail(404,'接口不存在');return;}
   if(usageLedger)try{usageTicket=await usageLedger.begin({accountId:id,requestId:metadata.serverRequestId,clientRequestId:validatedModelClientId(req.headers['x-muse-client-request-id']),channel:'cloud-relay',route:route??'muse-shared'});}
   catch(error){fail(503,'用量记录暂不可用；本次未调用模型，请稍后重试');return;}
   controllers=active.get(id)||new Set();active.set(id,controllers);
   controller=new AbortController();controllers.add(controller);abort=()=>controller.abort();req.on('aborted',abort);res.on('close',abort);
   let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;metadata?.ingress(size);if(size>24*1024*1024){fail(413,'上下文过大');return;}chunks.push(chunk);}
   metadata?.ingress(size,true);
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
   if(!flash&&!current.apiKey){fail(503,'管理员尚未配置模型凭据');return;}
   if(!accounts.get(id)||accounts.get(id).disabled){fail(401,'账户不可用');return;}
   for(const key of ['max_tokens','max_completion_tokens'])if(body[key]!==undefined&&(!Number.isSafeInteger(body[key])||body[key]<1)){fail(400,'输出上限无效');return;}
   try{resolveModelReasoning(current,{...body});}catch(error){fail(400,error.message);return;}
   if(route==='zhipu-official'&&poolKeys().length){
    const queuedAt=performance.now();lease=await pool.acquire(controller.signal);queueMs=performance.now()-queuedAt;controller.signal.throwIfAborted();
    const latest=globalModels.resolve(route,body.model);
    if(!latest?.apiKey||!poolKeys().includes(lease.key)){fail(503,'模型配置已变化，请刷新模型列表');return;}
    current={...latest,apiKey:lease.key};
   }
   controller.signal.throwIfAborted();
   body.model=current.model;
   try{resolveModelReasoning(current,body);}catch(error){fail(400,error.message);return;}
   for(const key of ['max_tokens','max_completion_tokens'])if(body[key]!==undefined)body[key]=Math.min(body[key],current.maxTokens);
   if(body.max_tokens===undefined&&body.max_completion_tokens===undefined)body.max_tokens=current.maxTokens;
   await forwardMeteredModel({ledger:modelUsage,accountId:id,provider:route??'muse-shared',model:current.model,entry:'legacy',
    forward:flash?request=>flash.forward({req,accountId:id,body:request.body,res,signal:request.signal,metadata,forward:options=>forward({...options,usage:request.usage})}):forward,
    request:{config:current,body,res,signal:controller.signal,queueMs,metadata}});
  }catch(error){metadata?.failed(controller?.signal.aborted&&!res.writableFinished?'cancelled':'transport',error);if(controller?.signal.aborted)fail(401,'账户失效或请求已取消');
   else if(error instanceof ModelKeyPoolError)fail(503,'模型请求正在排队，请稍后重试',{'retry-after':'1'});
   else{console.error('[muse-model-relay] 连接失败');fail(502,'模型服务连接失败，请联系管理员检查配置。');}}
  finally{
   const record=metadata?.finish(res.statusCode);lease?.release();if(abort){req.off('aborted',abort);res.off('close',abort);}if(controller)controllers?.delete(controller);if(controllers?.size===0)active.delete(id);
   if(usageTicket)try{await usageLedger.finish(usageTicket,record);}catch(error){console.error('[muse-usage] Cloud result remains unconfirmed; inspect the usage ledger.');}
  }
 });server.on('close',()=>{accounts.off('change',changed);for(const controllers of active.values())for(const controller of controllers)controller.abort();if(!keyPool)pool.close();});return server;
}
