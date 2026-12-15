import {publicModelCatalog,publicModelMetadata,neutralModelNames,PUBLIC_PROVIDER_NAME,PUBLIC_MODEL_IDS} from './public-model-catalog.mjs';
const NO_ROLES=new Map();
import {forwardMeteredModel} from './model-usage.mjs';
import {forwardAlongChain,movesOn,requestSnapshot} from './model-fallback.mjs';
import {createHash} from 'node:crypto';
import {trialError} from './trial-spend.mjs';
/** Account-authenticated Desktop access to the website's current model catalog. */
import {AUTH_MARK,AUTH_MISSING,AUTH_SESSION,REQUEST_LIMIT_BYTES,completionEndpoint,forwardModel,resolveModelReasoning} from './model-relay.mjs';
import {payloadTooLarge} from './model-errors.mjs';
import {creditLabels,quotaErrorBody} from './credit-labels.mjs';
import {createModelKeyPool,ModelKeyPoolError,resolveModelKeyPoolPolicy} from './model-key-pool.mjs';
import {scheduleSessionExpiry} from './session-expiry.mjs';
import {createModelRequestMetadata,logModelRequestMetadata,validatedModelClientId} from './model-request-metadata.mjs';

/** `Retry-After` seconds of that answer. A balance is not topped up within a client's backoff, so the hour exceeds every retry
 * policy's longest wait (Desktop's is 60 s): the policy stops at once and the client moves to another route instead of retrying. */
export const UPSTREAM_UNAVAILABLE_RETRY_AFTER_S=3600;
/** Model the client is told to switch to when a supplier refuses another model for the whole route. */
export const UPSTREAM_UNAVAILABLE_SUGGESTED_MODEL='deepseek-v4.1-flash';
/** Client text for a model its supplier refuses for every account: which model, why, and what to use instead.
 * @param {string} model Public model id the client asked for.
 * @param {'quota'|'no_channel'} reason The company's supplier balance ran out, or the supplier has no channel for the model.
 * @returns {string} A message naming the model and suggesting `UPSTREAM_UNAVAILABLE_SUGGESTED_MODEL` (or another model, for that one).
 */
export function upstreamUnavailableMessage(model,reason){
 const what=reason==='no_channel'?`剧变暂时没有 ${model} 的通道`:`公司在剧变的 ${model} 额度用完了`;
 return what+(model===UPSTREAM_UNAVAILABLE_SUGGESTED_MODEL?'，请稍后再试或换一个模型':`，请换 ${UPSTREAM_UNAVAILABLE_SUGGESTED_MODEL} 再试`);
}
// Hold a 4xx or 502 head until its body is known so a supplier's 402, insufficient-quota or no-channel refusal leaves as 503
// `upstream_unavailable` naming the model and the reason; every other answer passes unchanged.
function holdSupplierRefusals(res,model){
 const writeHead=res.writeHead,write=res.write,end=res.end,own={writeHead:Object.hasOwn(res,'writeHead'),write:Object.hasOwn(res,'write'),end:Object.hasOwn(res,'end')};let held;
 res.writeHead=function(status,...rest){if(!held&&(status>=400&&status<500||status===502)){held={status,rest};return this;}return writeHead.call(this,status,...rest);};
 res.write=function(...args){if(held){const {status,rest}=held;held=undefined;writeHead.call(this,status,...rest);}return write.apply(this,args);};
 res.end=function(chunk,...rest){
  if(held){
   const {status,rest:head}=held;held=undefined;let code;
   try{code=JSON.parse(Buffer.isBuffer(chunk)?chunk.toString('utf8'):String(chunk??'')).error?.code;}catch(error){void error;/* A non-JSON refusal keeps its own status. */}
   const reason=status===402||code==='insufficient_quota'&&status<500?'quota':code==='model_unavailable'?'no_channel':undefined;
   if(reason){
    const headers=Object.fromEntries(Object.entries(head.find(value=>value&&typeof value==='object')??{}).filter(([name])=>name.toLowerCase()!=='retry-after'));
    writeHead.call(this,503,{...headers,'content-type':'application/json','cache-control':'no-store','retry-after':String(UPSTREAM_UNAVAILABLE_RETRY_AFTER_S)});
    return end.call(this,JSON.stringify({error:{code:'upstream_unavailable',reason,model,message:upstreamUnavailableMessage(model,reason)}}),...rest.filter(value=>typeof value==='function'));
   }
   writeHead.call(this,status,...head);
  }
  return end.call(this,chunk,...rest);
 };
 return ()=>{held=undefined;for(const [name,original] of [['writeHead',writeHead],['write',write],['end',end]])if(own[name])res[name]=original;else delete res[name];};
}

/** Project only public model metadata; upstream endpoints and keys stay on the server.
 * @param {object|undefined} globalModels Current private model directory.
 * @param {object|undefined} modelConfig Legacy shared model configuration.
 * @param {object|undefined} flashRouting Optional shared DeepSeek Flash catalog projection.
 * @param {string} [modelCatalog] Public catalog policy: `selected` (default) or `all`.
 * @param {readonly string[]} [publicIds] Ids the `selected` policy publishes, in display order.
 * @param {Map<string,string>} [publicRoles] Role lines published as each model's `description`.
 * @param {object} [availability] `createModelAvailability`; a model it marks carries `unavailable` and a description saying so.
 * @returns {object} Public provider and model capabilities.
 */
export function desktopModelCatalog(globalModels,modelConfig,flashRouting,modelCatalog='selected',publicIds=PUBLIC_MODEL_IDS,publicRoles=NO_ROLES,availability,fallback){
 const directory=globalModels?.metadata(),published=publicModelMetadata(directory,modelCatalog,fallback?fallback.catalogIds(publicIds):publicIds,publicRoles);
 const named=neutralModelNames(flashRouting?flashRouting.catalog(directory,published):published),marked=availability?availability.annotate(named):named,meta=fallback?fallback.annotate(marked):marked;const providers=[];
 for(const [id,provider] of Object.entries(meta?.providers??{})){
  providers.push({id,name:provider.displayName||id,models:provider.models.map(model=>({
   id:model.id,name:model.name||model.id,contextWindow:model.contextWindow,maxTokens:model.maxTokens,
   input:model.input??['text'],reasoningEfforts:model.reasoningEfforts??false,
   ...model.defaultReasoningEffort===undefined?{}:{defaultReasoningEffort:model.defaultReasoningEffort},
   ...typeof model.description==='string'?{description:model.description}:{},
   ...model.unavailable?{unavailable:model.unavailable}:{},
  }))});
 }
 if(meta?.deepseek){const p=meta.deepseek;providers.push({id:'deepseek-official',name:PUBLIC_PROVIDER_NAME,models:p.models.map(m=>({
  id:m.id,name:m.name||m.id,contextWindow:m.contextWindow??p.defaultContextWindow,maxTokens:m.maxTokens??p.maxTokens,
  input:m.inputModalities??['text'],reasoningEfforts:p.thinking==='disabled'?false:{off:null,low:'low',high:'high',max:'max'},
 }))});}
 if(!meta&&modelConfig?.private().apiKey){const p=modelConfig.private();providers.push({id:'muse-shared',name:p.name,models:[{
  id:'muse-shared',name:p.name,contextWindow:p.contextWindow,maxTokens:p.maxTokens,input:['text'],reasoningEfforts:false,
 }]});}
 return {providers};
}

const hash=data=>createHash('sha256').update(data).digest('hex');
const connectionHash=(route,endpoint,config)=>hash(JSON.stringify([route,endpoint,config.model,config.apiKey]));

function directTarget(directory,route,model){
 if(directory?.credentialPool?.(route)?.length)return;
 const settings=directory?.resolve(route,model,{directOnly:true});
 if(!settings?.apiKey)return;
 return {upstreamModel:settings.model,connectionSha256:connectionHash(route,completionEndpoint(settings.baseURL).href,settings),
  maxTokens:settings.maxTokens,catalogRevision:directory.metadata().revision};
}

/** Read the direct, server-side mapping for comparison with the controller's approved configuration.
 * @param {object} directory Existing model directory.
 * @param {string} route Public provider.
 * @param {string} model Public model ID.
 * @returns {object|undefined} Current destination and version, without credentials. This grants no access.
 */
export function trialModelMapping(directory,route,model){
 const target=directTarget(directory,route,model);
 if(!target||!Number.isSafeInteger(target.catalogRevision))return;
 return {upstreamModelId:target.upstreamModel,revision:target.catalogRevision,connectionSha256:target.connectionSha256};
}

/** Own model requests by login session so logout, account revocation and expiry cancel them.
 * @param {object} options Model configuration, optional DeepSeek Flash routing, public catalog policy, forwarding operation, login clock and optional synchronous metadata sink. A trial requires the original transport and a live session check.
 * @returns {object} Dedicated trial readiness, login activity, request handling and stream cancellation operations.
 * @throws {Error} The public catalog policy is invalid.
 */
export function createDesktopModels({globalModels,flashRouting,modelCatalog='selected',publicModelIds=PUBLIC_MODEL_IDS,publicModelRoles=NO_ROLES,modelConfig,forward=forwardModel,now=Date.now,keyPoolPolicy=resolveModelKeyPoolPolicy(),keyPool,metadataSink,usageLedger,modelUsage,availability,fallback,credit,validSession}){
 publicModelCatalog(modelCatalog);
 const active=new Map();
 // Every finished request also feeds the availability marks; the journal line is written as before.
 const sink=availability?record=>{availability.observe(record);(metadataSink??logModelRequestMetadata)(record);}:metadataSink;
 const poolKeys=()=>globalModels?.credentialPool?.('zhipu-official')??[];
 const pool=keyPool??createModelKeyPool({keys:poolKeys,...keyPoolPolicy});
 const pooled=id=>id==='zhipu-official'&&poolKeys().length>0;
 const revoke=token=>{for(const item of active.get(token)??[])item.controller.abort();};
 function currentTarget({route,model}){
  const permitted=forward===forwardModel&&!flashRouting?.matches(route,model)&&!pooled(route)&&
   !fallback?.plan(route,model,{messages:[]},{metadata:globalModels?.metadata(),availability})?.retired;
  if(permitted)return directTarget(globalModels,route,model);
 }
 function prepareTrial(session,scope){
  if(!credit?.trialSpend)return {ready:false,managed:false,reason:'disabled'};
  if(!session?.token||!validSession?.(session))return {ready:false,managed:false,reason:'login'};
  return credit.trialSpend.prepare(session,scope,currentTarget(scope));
 }
 return {revoke,prepareTrial,busy:token=>active.has(token),close(){for(const token of active.keys())revoke(token);if(!keyPool)pool.close();},async handle(req,res,session,path){
  let metadata;
  const fail=(status,message,headers={},code,error)=>{metadata?.client(status);metadata?.failed('request_rejected');if(res.headersSent){res.destroy();return;}res.writeHead(status,{'content-type':'application/json','cache-control':'no-store',...headers});res.end(JSON.stringify({error:error??(code?{code,message}:{message})}));};
  const refuseTrial=reason=>fail(402,'',{},undefined,trialError(reason));
  const clientId=req.headers?.['x-muse-client-request-id'];
  if(session.trialOnly&&path!=='/api/desktop-models/providers'&&!credit?.trialSpend?.managed(session)){
   refuseTrial('source_missing');return;
  }
  if(path==='/api/desktop-models/trial-budget'&&req.method==='GET'){
   const result=credit?.trialSpend?.status(session,clientId,currentTarget);
   if(!result){fail(404,'本次登录没有可查的试写记录');return;}
   res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(result));return;
  }
  if(path==='/api/desktop-models/providers'&&req.method==='GET'){
   const catalog=desktopModelCatalog(globalModels,modelConfig,flashRouting,modelCatalog,publicModelIds,publicModelRoles,availability,fallback);
   res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(catalog));return;
  }
  const directRoute=/^\/api\/desktop-models\/([a-z][a-z0-9-]{0,63})\/direct\/chat\/completions$/.exec(path)?.[1];
  const direct=directRoute!==undefined;
  const route=directRoute??/^\/api\/desktop-models\/([a-z][a-z0-9-]{0,63})\/chat\/completions$/.exec(path)?.[1];
  if(!route||req.method!=='POST'){fail(404,'模型接口不存在');return;}
  metadata=createModelRequestMetadata({clientId:req.headers?.['x-muse-client-request-id'],route,sink,sensitiveTokens:[session.token]});
  res.setHeader('x-muse-server-request-id',metadata.serverRequestId);
  const controller=new AbortController(),item={accountId:session.id,controller};
  const items=active.get(session.token)??new Set();active.set(session.token,items);items.add(item);
  const abort=()=>controller.abort();req.on('aborted',abort);res.on('close',abort);
  const cancelExpiry=scheduleSessionExpiry(session.expiry,abort,{now});
  let lease,queueMs,usageTicket,bodyBytes=0,charged=false;
  try{
   if(usageLedger)try{usageTicket=await usageLedger.begin({accountId:session.id,requestId:metadata.serverRequestId,clientRequestId:validatedModelClientId(req.headers?.['x-muse-client-request-id']),channel:'desktop-relay',route});}
   catch(error){fail(503,'用量记录暂不可用；本次未调用模型，请稍后重试');return;}
   let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;metadata.ingress(size);if(size>REQUEST_LIMIT_BYTES){fail(413,'',{},undefined,payloadTooLarge({limitBytes:REQUEST_LIMIT_BYTES}));return;}chunks.push(chunk);}
   metadata.ingress(size,true);bodyBytes=size;
   let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{fail(400,'请求格式错误');return;}
   if(!body||typeof body.model!=='string'||!Array.isArray(body.messages)){fail(400,'请选择 Muse 模型');return;}
   const managed=credit?.trialSpend?.managed(session);
   if(session.trialOnly&&!managed){refuseTrial('source_missing');return;}
   if(direct&&(session.trialOnly||managed)){refuseTrial('route');return;}
   const isFlash=flashRouting?.matches(route,body.model);
   if(managed&&(isFlash||pooled(route)||!globalModels||forward!==forwardModel)){refuseTrial('route');return;}
   if(direct&&(isFlash||pooled(route)||!globalModels||forward!==forwardModel)){fail(409,'当前模型无法使用固定线路',{},'direct_route_unavailable');return;}
   const flash=isFlash?flashRouting.resolve():undefined;
   if(isFlash&&!flash){fail(503,'该模型线路暂不可用，请联系管理员检查配置');return;}
   let config=flash?.config??globalModels?.resolve(route,body.model,managed||direct?{directOnly:true}:undefined);
   if(managed&&!config){refuseTrial('route');return;}
   if(direct&&(!config||config.model!==body.model)){fail(409,'当前模型无法使用固定线路',{},'direct_route_unavailable');return;}
   if(!globalModels&&route==='muse-shared'&&body.model==='muse-shared')config=modelConfig?.private();
   if(!config){fail(400,'模型已撤回或不属于此供应商，请刷新模型列表');return;}
   metadata.request(body.model);const requested=body.model;
   if(!flash&&!config.apiKey){fail(503,'管理员尚未配置该模型凭据',{[AUTH_MARK]:AUTH_MISSING});return;}
   for(const key of ['max_tokens','max_completion_tokens'])if(body[key]!==undefined&&(!Number.isSafeInteger(body[key])||body[key]<1)){fail(400,'输出上限无效');return;}
   if(controller.signal.aborted){fail(401,'Muse 登录已失效',{[AUTH_MARK]:AUTH_SESSION});return;}
   if(pooled(route)){
    const queuedAt=performance.now();lease=await pool.acquire(controller.signal);queueMs=performance.now()-queuedAt;controller.signal.throwIfAborted();
    const current=globalModels.resolve(route,body.model);
    if(!current?.apiKey||!poolKeys().includes(lease.key)){fail(503,'模型配置已变化，请刷新模型列表');return;}
    config={...current,apiKey:lease.key};
   }
   const candidates=flash?undefined:fallback?.plan(route,requested,body,{metadata:globalModels?.metadata(),availability});
   if(managed&&candidates?.retired){refuseTrial('route');return;}
   if(direct&&fallback?.plan(route,requested,{messages:[]},{metadata:globalModels?.metadata(),availability})?.retired){fail(409,'已下架模型不能使用固定线路',{},'direct_route_unavailable');return;}
   const plan=managed||direct?undefined:candidates;
   const original=plan?requestSnapshot(body):undefined;
   const shape=(settings,target)=>{
    target.model=settings.model;
    for(const key of ['max_tokens','max_completion_tokens'])if(target[key]!==undefined)target[key]=Math.min(target[key],settings.maxTokens);
    if(target.max_tokens===undefined&&target.max_completion_tokens===undefined)target.max_tokens=settings.maxTokens;
   };
   if(!plan?.retired){
    try{resolveModelReasoning(config,body);}catch(error){fail(400,error.message);return;}
    shape(config,body);
   }
   if(now()>=session.expiry){controller.abort();fail(401,'Muse 登录已失效',{[AUTH_MARK]:AUTH_SESSION});return;}
   // The money ledger holds this request's upper cost before any model sees it; a refusal is final (no model of the chain is tried).
   const labels=creditLabels(req.headers);
   if(credit&&!managed){
    const refused=credit.chatBegin({account:session.id,requestId:metadata.serverRequestId,model:requested,bytes:size,maxTokens:body.max_tokens??body.max_completion_tokens,labels});
    if(refused){fail(402,refused.reason,{},undefined,quotaErrorBody(refused));return;}
    charged=true;
   }
   const beforePost=managed?(endpoint,serialized)=>{
    const catalogRevision=globalModels.metadata().revision,connectionSha256=connectionHash(route,endpoint,config);
    const reason=credit.trialSpend.reserve(session,{
     clientId:validatedModelClientId(clientId),serverId:metadata.serverRequestId,route,model:requested,upstreamModel:config.model,
     catalogRevision,connectionSha256,messages:body.messages,labels,
     bodySha256:hash(Buffer.concat(chunks)),wireSha256:hash(serialized),bytes:Buffer.byteLength(serialized),
     maxTokens:Math.max(body.max_tokens??0,body.max_completion_tokens??0),valid:()=>{
      if(controller.signal.aborted||!validSession?.(session)||pooled(route)||flashRouting?.matches(route,requested))return false;
      const current=globalModels.resolve(route,requested,{directOnly:true});
      return current?.apiKey&&current.maxTokens===config.maxTokens&&catalogRevision===globalModels.metadata().revision&&
       connectionHash(route,completionEndpoint(current.baseURL).href,current)===connectionSha256;
     },
    });
    if(reason)refuseTrial(reason);
    else charged=true;
    return !reason;
   }:undefined;
   const release=managed?undefined:holdSupplierRefusals(res,requested);
   const send=(settings,provider,target,moveOn)=>forwardMeteredModel({ledger:modelUsage,accountId:session.id,provider,model:settings.model,entry:'desktop',
    forward:flash?request=>flash.forward({req,accountId:session.id,body:request.body,res,signal:request.signal,metadata,forward:options=>forward({...options,usage:request.usage})}):options=>forward({...options,...moveOn?{moveOn}:{}}),
    request:{config:settings,body:target,res,signal:controller.signal,queueMs,metadata,...direct?{singleAttempt:true}:{},...beforePost?{beforePost}:{}}});
   try{
    if(!plan)await send(config,route,body);
    else await forwardAlongChain({candidates:plan.candidates,res,signal:controller.signal,
     onMove:(candidate,outcome)=>{
      metadata.modelFallback({model:candidate.id,upstreamStatus:outcome.status,code:outcome.code});
      availability?.observe({route:candidate.route,requested_model:candidate.id,client_status:outcome.status,done:false,upstream_status:outcome.status,upstream_error:outcome.detail});
     },
     attempt:async(candidate,{index,last})=>{
      // A check that ends the request here (such as the gateway's own quota refusal) writes its answer and returns without `movedOn`;
      // only a supplier's refusal from forwardModel moves on to the next model.
      if(index===0&&!plan.retired)return send(config,candidate.route,body,last?undefined:movesOn);
      const settings=pooled(candidate.route)?undefined:globalModels?.resolve(candidate.route,candidate.id);
      const target=original();target.model=settings?.model;
      let usable=!!settings?.apiKey;
      if(usable)try{resolveModelReasoning(settings,target);}catch{delete target.reasoning_effort;delete target.thinking;try{resolveModelReasoning(settings,target);}catch{usable=false;}}
      if(!usable){if(last){fail(503,'模型暂时都不可用，请稍后重试');return;}return {movedOn:true,code:'not_configured',status:null};}
      shape(settings,target);metadata.answeredBy(candidate.id);res.setHeader('x-muse-model-answered',candidate.id);
      credit?.chatAttempt({requestId:metadata.serverRequestId,model:candidate.id,bytes:size,maxTokens:target.max_tokens??target.max_completion_tokens});
      return send(settings,candidate.route,target,last?undefined:movesOn);
     }});
   }finally{release?.();}
  }catch(error){metadata.failed(controller.signal.aborted?'cancelled':'transport',error);if(error instanceof ModelKeyPoolError&&!controller.signal.aborted)fail(503,'模型请求正在排队，请稍后重试',{'retry-after':'1'});else fail(controller.signal.aborted?401:502,controller.signal.aborted?'Muse 登录已失效或请求已取消':'模型服务暂不可用，请稍后重试');}
  finally{
   const record=metadata.finish(res.statusCode);lease?.release();cancelExpiry();req.off('aborted',abort);res.off('close',abort);items.delete(item);if(!items.size)active.delete(session.token);
   if(charged)try{credit.chatFinish({requestId:metadata.serverRequestId,bytes:bodyBytes,record});}catch(error){console.error('[muse-credit] Desktop charge was not settled: '+String(error?.code??error?.message??'error').slice(0,80));}
   if(usageTicket)try{await usageLedger.finish(usageTicket,record);}catch(error){console.error('[muse-usage] Desktop result remains unconfirmed; inspect the usage ledger.');}
  }
 }};
}
