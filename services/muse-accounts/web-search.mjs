/**
 * Account-authenticated web search. Sources are tried in `MUSE_WEB_SEARCH_ORDER`, by default DeepSeek's own Search API with the
 * gateway's original official DeepSeek credential, then the Jubian gateway's OpenAI Responses search with the Jubian credential.
 * Jubian's Claude Messages search (`claude`) is left out by default: Jubian serves Claude only to the standard Claude Code
 * client, and the gateway does not pose as one. A source without its credential is skipped. Credentials remain server-owned.
 */
import {randomUUID} from 'node:crypto';
import {scheduleSessionExpiry} from './session-expiry.mjs';

const DEEPSEEK_ENDPOINT='https://api.deepseek.com/v1/tools/search';
/** Model-directory reference of the official DeepSeek key the gateway used before chat moved to Jubian. */
const DEEPSEEK_SEARCH_CREDENTIAL='MUSE_DEEPSEEK_RECOVERY_API_KEY';
const ORIGIN='https://gw.jubianai.net';
const RESPONSES_ENDPOINT=ORIGIN+'/v1/responses',MESSAGES_ENDPOINT=ORIGIN+'/v1/messages';
const modelPattern=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const CLIENT_RESPONSE_BYTES=1048576;
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
class WebSearchError extends Error{constructor(status,code){super(code);this.status=status;this.code=code;}}
const failure=(status,code)=>new WebSearchError(status,code);

/** Resolve bounded per-account admission and transport limits from deployment settings.
 * @param {object} env Deployment environment without any credential lookup.
 * @returns {object} Validated search policy.
 */
export function resolveWebSearchPolicy(env=process.env){
 const number=(name,fallback,min,max)=>{const raw=env[name],value=raw===undefined?fallback:Number(raw);if(!Number.isSafeInteger(value)||value<min||value>max)throw Error('Invalid Muse web search policy: '+name);return value;};
 const model=(name,fallback)=>{const value=env[name]===undefined?fallback:env[name];if(typeof value!=='string'||!modelPattern.test(value))throw Error('Invalid Muse web search policy: '+name);return value;};
 const order=(name,fallback)=>{const raw=env[name]===undefined?fallback:env[name];const list=Array.isArray(raw)?raw:typeof raw==='string'?raw.split(','):[];if(!list.length||list.length>3||new Set(list).size!==list.length||list.some(item=>!['deepseek','gpt','claude'].includes(item)))throw Error('Invalid Muse web search policy: '+name);return list;};
 // The model-directory credential DeepSeek search uses, named by reference only: by default the gateway's original official
 // DeepSeek key, which no chat route uses since chat moved to Jubian.
 const deepseekCredential=()=>{const value=env.MUSE_WEB_SEARCH_DEEPSEEK_CREDENTIAL;if(value===undefined||value==='')return {deepseekCredential:DEEPSEEK_SEARCH_CREDENTIAL};
  if(typeof value!=='string'||!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(value)||['__proto__','prototype','constructor'].includes(value))throw Error('Invalid Muse web search policy: MUSE_WEB_SEARCH_DEEPSEEK_CREDENTIAL');
  return {deepseekCredential:value};};
 const enabled=env.MUSE_WEB_SEARCH_ENABLED;if(enabled!==undefined&&!['true','false'].includes(enabled))throw Error('Invalid Muse web search policy: MUSE_WEB_SEARCH_ENABLED');
 return {enabled:enabled!=='false',timeoutMs:number('MUSE_WEB_SEARCH_TIMEOUT_MS',45000,1,55000),
  requestRatePerMinute:number('MUSE_WEB_SEARCH_REQUESTS_PER_MINUTE',30,1,10000),
  maxConcurrentPerUser:number('MUSE_WEB_SEARCH_MAX_CONCURRENT_PER_USER',4,1,100),
  maxTrackedUsers:number('MUSE_WEB_SEARCH_MAX_TRACKED_USERS',10000,1,100000),
  maxRequestBytes:number('MUSE_WEB_SEARCH_MAX_REQUEST_BYTES',8192,256,65536),
  maxResponseBytes:number('MUSE_WEB_SEARCH_MAX_RESPONSE_BYTES',1048576,256,4194304),
  maxResults:number('MUSE_WEB_SEARCH_MAX_RESULTS',50,1,50),
  attemptTimeoutMs:number('MUSE_WEB_SEARCH_ATTEMPT_TIMEOUT_MS',20000,1,60000),
  gptModel:model('MUSE_WEB_SEARCH_GPT_MODEL','gpt-5.2'),claudeModel:model('MUSE_WEB_SEARCH_CLAUDE_MODEL','claude-haiku-5-5'),
  order:order('MUSE_WEB_SEARCH_ORDER','deepseek,gpt'),...deepseekCredential()};
}

/** Resolve only a configured official DeepSeek credential, never an Ark namesake: the named reference when the directory holds
 * it, otherwise the key of an official DeepSeek route.
 * @param {object} globalModels Existing private model directory service.
 * @param {string} [reference] Credential reference tried before the official route's key.
 * @returns {string|undefined} Server-only credential, or absence of a trusted official credential.
 */
export function resolveOfficialSearchKey(globalModels,reference){
 const config=(reference===undefined?undefined:globalModels?.searchCredential?.(reference))??globalModels?.searchCredential?.();
 if(config?.credentialClass!=='deepseekOfficial')return undefined;
 let url;try{url=new URL(config.baseURL);}catch{return undefined;}
 if(url.protocol!=='https:'||url.hostname!=='api.deepseek.com'||url.port||url.username||url.password||url.search||url.hash||!['/','/v1','/v1/'].includes(url.pathname))return undefined;
 return typeof config.apiKey==='string'&&config.apiKey.length>0&&config.apiKey.length<=4096&&!/[^\x21-\x7e]/.test(config.apiKey)?config.apiKey:undefined;
}

/** Resolve the Jubian credential the model directory holds, only for the verified Jubian origin.
 * @param {object} globalModels Existing private model directory service.
 * @returns {string|undefined} Server-only credential, or absence of a trusted Jubian route.
 */
export function resolveSearchKey(globalModels){
 const config=globalModels?.jubianSearchCredential?.();if(config?.credentialClass!=='jubian')return undefined;
 let url;try{url=new URL(config.baseURL);}catch{return undefined;}
 if(url.protocol!=='https:'||url.hostname!=='gw.jubianai.net'||url.port||url.username||url.password||url.search||url.hash||!['/','/v1','/v1/'].includes(url.pathname))return undefined;
 return typeof config.apiKey==='string'&&config.apiKey.length>0&&config.apiKey.length<=4096&&!/[^\x21-\x7e]/.test(config.apiKey)?config.apiKey:undefined;
}

/**
 * The 剧变 search sources in the policy's order whose model the model directory's `jubian` route does not list. 剧变 answers such a
 * model 503 `model_not_found` on every search, so the gateway warns about each one at start.
 * @param {object} globalModels Model directory with `metadata()`; without a `jubian` route the 剧变 sources have no key and are skipped.
 * @param {object} policy Validated search policy.
 * @returns {string[]} One warning per source, naming its model and the models of that family the route lists.
 */
export function jubianModelWarnings(globalModels,policy){
 const route=globalModels?.metadata?.()?.providers?.jubian;if(!route||!Array.isArray(route.models))return [];
 const listed=route.models.map(entry=>entry?.id).filter(id=>typeof id==='string');
 const out=[];
 for(const [kind,model,family] of [['gpt',policy.gptModel,/^gpt/i],['claude',policy.claudeModel,/^claude/i]]){
  if(!policy.order.includes(kind)||listed.includes(model))continue;
  out.push(`${kind} search model ${model} is not on the jubian route, so 剧变 will answer model_not_found; the route lists ${listed.filter(id=>family.test(id)).join(', ')||'no '+kind+' model'}`);
 }
 return out;
}

function readInput(req,limit,signal){
 return new Promise((resolve,reject)=>{
  const chunks=[];let bytes=0;
  const cleanup=()=>{req.off('data',data);req.off('end',end);req.off('error',error);signal.removeEventListener('abort',abort);};
  const error=()=>{cleanup();reject(failure(400,'web_search_invalid_request'));};
  const abort=()=>{cleanup();req.resume();reject(failure(504,'web_search_timeout'));};
  const data=chunk=>{bytes+=chunk.length;if(bytes>limit){cleanup();req.resume();reject(failure(413,'web_search_request_too_large'));return;}chunks.push(chunk);};
  const end=()=>{cleanup();try{resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));}catch{reject(failure(400,'web_search_invalid_request'));}};
  if(signal.aborted){abort();return;}req.on('data',data);req.once('end',end);req.once('error',error);signal.addEventListener('abort',abort,{once:true});
 });
}

function cancelBody(body,reason){
 try{if(body)void Promise.resolve(body.cancel(reason)).catch(error=>{void error;});}catch(error){void error;}
}

function fetchResponse(task,signal){
 return new Promise((resolve,reject)=>{
  let finished=false;
  const cleanup=()=>signal.removeEventListener('abort',abort);
  const abort=()=>{if(finished)return;finished=true;cleanup();reject(signal.reason??failure(504,'web_search_timeout'));};
  Promise.resolve(task).then(response=>{if(finished){cancelBody(response.body);return;}finished=true;cleanup();resolve(response);},error=>{if(finished)return;finished=true;cleanup();reject(error);});
  if(signal.aborted)abort();else signal.addEventListener('abort',abort,{once:true});
 });
}

async function readResponse(response,limit,signal){
 const length=response.headers.get('content-length');
 if(length!==null&&Number(length)>limit){cancelBody(response.body);throw failure(502,'web_search_invalid_response');}
 if(!response.body)throw failure(502,'web_search_invalid_response');
 const reader=response.body.getReader(),chunks=[];let size=0;
 const abort=()=>cancelBody(reader,signal.reason);
 signal.addEventListener('abort',abort,{once:true});
 try{
  if(signal.aborted)abort();
  while(true){const {done,value}=await reader.read();signal.throwIfAborted();if(done)break;size+=value.byteLength;if(size>limit){cancelBody(reader);throw failure(502,'web_search_invalid_response');}chunks.push(Buffer.from(value));}
 }finally{signal.removeEventListener('abort',abort);reader.releaseLock();}
 try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw failure(502,'web_search_invalid_response');}
}

// A provider error body is read for the log for at most this long, so a stalled body never delays the next source.
const ERROR_BODY_MS=250;
// A provider error body's code, for the server log only; small, and limited to identifier characters so no message text or credential is logged.
async function upstreamCode(response,signal){
 let value;
 try{value=await readResponse(response,4096,AbortSignal.any([signal,AbortSignal.timeout(ERROR_BODY_MS)]));}
 catch(error){void error;/* An unreadable, slow or oversized error body leaves only the HTTP status in the log. */return null;}
 const code=plain(value?.error)?value.error.code||value.error.type:undefined;
 return typeof code==='string'&&/^[A-Za-z0-9_.:-]{1,64}$/.test(code)?code:null;
}
/** Describe one source's failure for the server log: the provider's HTTP status when it answered (402 named 余额不足), otherwise the failure code. */
function failureText(kind,error){
 if(!(error instanceof WebSearchError))return kind+' error';
 if(!Number.isSafeInteger(error.upstreamStatus))return kind+' '+error.code;
 return `${kind} HTTP ${error.upstreamStatus}${error.upstreamStatus===402?' 余额不足':''}${error.upstreamCode?' '+error.upstreamCode:''}`;
}

const clean=(text,max,key)=>typeof text==='string'&&!text.includes(key)&&!text.includes(encodeURIComponent(key))?text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,'').slice(0,max):undefined;
function publicUrl(address,key){
 const text=clean(address,4096,key);let url;
 try{url=new URL(text);}catch{return undefined;}
 return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password?url.href:undefined;
}
// Collect unique sources in order; `answer` rides on the first result so callers still get the synthesised text.
function finish(rows,answer,count,key){
 const results=[],seen=new Set();
 for(const row of rows){
  const url=publicUrl(row.url,key);if(!url||seen.has(url))continue;seen.add(url);
  const result={url};
  for(const [name,max] of [['title',512],['snippet',2048]]){const text=clean(row[name],max,key);if(text)result[name]=text;}
  const date=clean(row.date,80,key);if(date&&Number.isFinite(Date.parse(date)))result.date=date;
  results.push(result);if(results.length===count)break;
 }
 const summary=clean(answer,8192,key);if(summary&&results.length)results[0].summary=summary;
 return {results};
}
// DeepSeek Search API: ranked results, each with its own title, snippet, summary and date.
function deepseekResults(value,count,key){
 if(!plain(value)||!Array.isArray(value.results))throw failure(502,'web_search_invalid_response');
 const results=[],seen=new Set();
 for(const row of value.results){
  if(!plain(row))continue;const url=publicUrl(row.url,key);if(!url||seen.has(url))continue;seen.add(url);
  const result={url};
  for(const [name,max] of [['title',512],['snippet',2048],['summary',8192]]){const text=clean(row[name],max,key);if(text)result[name]=text;}
  const date=clean(row.date,80,key);if(date&&Number.isFinite(Date.parse(date)))result.date=date;
  results.push(result);if(results.length===count)break;
 }
 return {results};
}
const prompt=query=>'Search the web for the query below and answer briefly in the query\'s language, citing your sources.\n\nQuery: '+query;
// OpenAI Responses: url_citation annotations on the output message text.
function gptResults(value,count,key){
 if(!plain(value)||!Array.isArray(value.output))throw failure(502,'web_search_invalid_response');
 const rows=[];let answer='';
 for(const item of value.output){
  if(!plain(item)||item.type!=='message'||!Array.isArray(item.content))continue;
  for(const part of item.content){
   if(!plain(part)||part.type!=='output_text'||typeof part.text!=='string')continue;
   answer+=(answer?'\n':'')+part.text;
   for(const note of Array.isArray(part.annotations)?part.annotations:[]){
    if(!plain(note)||note.type!=='url_citation')continue;
    const span=Number.isSafeInteger(note.start_index)&&Number.isSafeInteger(note.end_index)&&note.end_index>note.start_index?part.text.slice(note.start_index,note.end_index):undefined;
    rows.push({url:note.url,title:note.title,snippet:span});
   }
  }
 }
 return finish(rows,answer,count,key);
}
// Claude Messages: web_search_tool_result blocks list the hits; text-block citations add the cited passages.
function claudeResults(value,count,key){
 if(!plain(value)||!Array.isArray(value.content))throw failure(502,'web_search_invalid_response');
 const rows=[],cited=new Map();let answer='';
 for(const block of value.content){
  if(!plain(block))continue;
  if(block.type==='text'&&typeof block.text==='string'){
   answer+=block.text;
   for(const note of Array.isArray(block.citations)?block.citations:[])if(plain(note)&&typeof note.url==='string'&&typeof note.cited_text==='string'&&!cited.has(note.url))cited.set(note.url,note.cited_text);
  }else if(block.type==='web_search_tool_result'&&Array.isArray(block.content)){
   for(const hit of block.content)if(plain(hit)&&hit.type==='web_search_result')rows.push({url:hit.url,title:hit.title,date:hit.page_age});
  }
 }
 return finish(rows.map(row=>({...row,snippet:cited.get(row.url)})),answer,count,key);
}
const attempts={
 deepseek:{url:DEEPSEEK_ENDPOINT,parse:deepseekResults,credential:(globalModels,policy)=>resolveOfficialSearchKey(globalModels,policy.deepseekCredential),
  headers:key=>({authorization:'Bearer '+key}),
  body:(query,_policy,count)=>({query,count,need_content:false})},
 gpt:{url:RESPONSES_ENDPOINT,parse:gptResults,credential:resolveSearchKey,
  headers:key=>({authorization:'Bearer '+key}),
  body:(query,policy)=>({model:policy.gptModel,input:prompt(query),tools:[{type:'web_search'}],reasoning:{effort:'low'},max_output_tokens:1500})},
 claude:{url:MESSAGES_ENDPOINT,parse:claudeResults,credential:resolveSearchKey,
  headers:key=>({authorization:'Bearer '+key,'x-api-key':key,'anthropic-version':'2023-06-01'}),
  body:(query,policy)=>({model:policy.claudeModel,max_tokens:1500,messages:[{role:'user',content:prompt(query)}],tools:[{type:'web_search_20250305',name:'web_search',max_uses:2}]})},
};

/** Own search admission, cancellation and bounded upstream requests for valid Muse sessions.
 * @param {object} options Private model directory, validated policy, transport and session verifier.
 * @returns {object} Authenticated route handler plus token revocation and awaited shutdown.
 */
export function createWebSearch({globalModels,policy=resolveWebSearchPolicy(),fetcher=fetch,now=Date.now,validSession=()=>true,credit}={}){
 const expected=resolveWebSearchPolicy({
  MUSE_WEB_SEARCH_ENABLED:String(policy.enabled),MUSE_WEB_SEARCH_TIMEOUT_MS:policy.timeoutMs,
  MUSE_WEB_SEARCH_REQUESTS_PER_MINUTE:policy.requestRatePerMinute,MUSE_WEB_SEARCH_MAX_CONCURRENT_PER_USER:policy.maxConcurrentPerUser,
  MUSE_WEB_SEARCH_MAX_TRACKED_USERS:policy.maxTrackedUsers,MUSE_WEB_SEARCH_MAX_REQUEST_BYTES:policy.maxRequestBytes,
  MUSE_WEB_SEARCH_MAX_RESPONSE_BYTES:policy.maxResponseBytes,MUSE_WEB_SEARCH_MAX_RESULTS:policy.maxResults,
  MUSE_WEB_SEARCH_ATTEMPT_TIMEOUT_MS:policy.attemptTimeoutMs,MUSE_WEB_SEARCH_GPT_MODEL:policy.gptModel,
  MUSE_WEB_SEARCH_CLAUDE_MODEL:policy.claudeModel,MUSE_WEB_SEARCH_ORDER:policy.order,
  MUSE_WEB_SEARCH_DEEPSEEK_CREDENTIAL:policy.deepseekCredential,
 });
 if(expected.enabled)for(const warning of jubianModelWarnings(globalModels,expected))console.warn('[muse-web-search] '+warning);
 async function attempt(kind,query,count,key,parent){
  // Each upstream try has its own deadline inside the request deadline; a client abort, revocation or shutdown is never retried.
  const spec=attempts[kind],child=new AbortController();let late=false;
  const forward=()=>child.abort(parent.reason),timer=setTimeout(()=>{late=true;child.abort();},expected.attemptTimeoutMs);timer.unref?.();
  parent.addEventListener('abort',forward,{once:true});
  try{
   const response=await fetchResponse(fetcher(spec.url,{method:'POST',redirect:'error',credentials:'omit',headers:{'content-type':'application/json',...spec.headers(key)},body:JSON.stringify(spec.body(query,expected,count)),signal:child.signal}),child.signal);
   if(response.status!==200){
    const code=await upstreamCode(response,child.signal);
    throw Object.assign(failure(response.status===429?429:502,response.status===429?'web_search_rate_limited':'web_search_upstream_failed'),{upstreamStatus:response.status,upstreamCode:code});
   }
   if(!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')??'')){cancelBody(response.body);throw failure(502,'web_search_invalid_response');}
   return spec.parse(await readResponse(response,expected.maxResponseBytes,child.signal),count,key);
  }catch(error){
   if(parent.aborted)throw error;
   throw error instanceof WebSearchError?error:failure(late?504:502,late?'web_search_timeout':'web_search_upstream_failed');
  }finally{clearTimeout(timer);parent.removeEventListener('abort',forward);}
 }
 const users=new Map(),active=new Map(),pending=new Set();let closed=false;
 function answer(res,status,value){if(res.destroyed||res.writableEnded)return;res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff',...status===429?{'retry-after':'60'}:{}});res.end(JSON.stringify(value));}
 const deny=(res,status,code)=>answer(res,status,{error:'Muse web search request failed',error_code:code});
 function revoke(token){for(const entry of active.get(token)??[]){entry.revoked=true;entry.controller.abort();}}
 async function run(req,res,session){
  if(!session||!validSession(session)||session.expiry<=now()){deny(res,401,'account_session_expired');return;}
  if(req.method!=='POST'){deny(res,405,'web_search_method_not_allowed');return;}
  if(closed||!expected.enabled){deny(res,503,'web_search_unavailable');return;}
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??'')){deny(res,400,'web_search_invalid_request');return;}
  const clock=now();let user=users.get(session.id);
  if(!user){for(const [id,state]of users)if(state.active===0&&clock-state.start>=60000)users.delete(id);if(users.size>=expected.maxTrackedUsers){deny(res,429,'web_search_rate_limited');return;}user={start:clock,count:0,active:0};users.set(session.id,user);}
  if(clock-user.start>=60000){user.start=clock;user.count=0;}
  if(user.count>=expected.requestRatePerMinute||user.active>=expected.maxConcurrentPerUser){deny(res,429,'web_search_rate_limited');return;}
  user.count++;user.active++;
  const controller=new AbortController(),entry={controller,revoked:false};let timedOut=false;
  const onClose=()=>controller.abort(),timeout=setTimeout(()=>{timedOut=true;controller.abort();},expected.timeoutMs);timeout.unref?.();
  const cancelExpiry=scheduleSessionExpiry(session.expiry,()=>revoke(session.token),{now});
  let entries=active.get(session.token);if(!entries){entries=new Set();active.set(session.token,entries);}entries.add(entry);
  req.once('aborted',onClose);res.once('close',onClose);
  try{
   const input=await readInput(req,expected.maxRequestBytes,controller.signal);
   if(!plain(input)||Object.keys(input).some(name=>!['query','maxResults'].includes(name))||typeof input.query!=='string'||!input.query.trim()||Array.from(input.query).length>128)throw failure(400,'web_search_invalid_request');
   const count=input.maxResults===undefined?Math.min(10,expected.maxResults):input.maxResults;
   if(!Number.isSafeInteger(count)||count<1||count>expected.maxResults)throw failure(400,'web_search_invalid_request');
   // Each source uses its own credential; a source without one is skipped, and none at all means search is unavailable.
   const sources=expected.order.map(kind=>({kind,key:attempts[kind].credential(globalModels,expected)})).filter(source=>source.key);
   if(!sources.length)throw failure(503,'web_search_unavailable');
   if(!validSession(session))throw failure(401,'account_session_expired');
   // The money ledger refuses a search when nothing is left, before any source is asked.
   const refused=credit?.check(session.id);
   if(refused){answer(res,402,{error:refused.reason,error_code:'quota_exhausted',quota_kind:refused.quota_kind,left_fen:refused.left_fen,...refused.lead_name?{lead_name:refused.lead_name}:{}});return;}
   let result,source;const failures=[];
   for(const {kind,key} of sources){
    controller.signal.throwIfAborted();
    try{const found=await attempt(kind,input.query,count,key,controller.signal);if(found.results.length){result=found;source=kind;break;}if(!result){result=found;source=kind;}}
    catch(error){if(controller.signal.aborted)throw error;failures.push({kind,error});}
   }
   // A route that answered without citations, even only once, makes the outcome an empty valid result; only all-error attempts fail.
   // Then the first source's failure (DeepSeek's: timed out, busy, failed) is the one reported, not a fallback that has no
   // channel; the server log names every source's HTTP status, or its failure code when the source gave no HTTP answer.
   if(!result&&failures.length){
    console.error('[muse-web-search] every source failed: '+failures.map(({kind,error})=>failureText(kind,error)).join(', '));
    throw failures[0].error;
   }
   result??={results:[]};
   if(Buffer.byteLength(JSON.stringify(result))>CLIENT_RESPONSE_BYTES)throw failure(502,'web_search_invalid_response');
   controller.signal.throwIfAborted();if(!validSession(session))throw failure(401,'account_session_expired');
   answer(res,200,result);
   if(source)try{credit?.searchCharge(session.id,{searchId:randomUUID(),source});}catch(error){console.error('[muse-credit] Search charge was not recorded: '+String(error?.code??error?.message??'error').slice(0,80));}
  }catch(error){
   if(entry.revoked||!validSession(session))deny(res,401,'account_session_expired');
   else if(closed)deny(res,503,'web_search_unavailable');
   else if(timedOut)deny(res,504,'web_search_timeout');
   else deny(res,error instanceof WebSearchError?error.status:502,error instanceof WebSearchError?error.code:'web_search_upstream_failed');
  }finally{
   clearTimeout(timeout);cancelExpiry();req.off('aborted',onClose);res.off('close',onClose);user.active--;entries.delete(entry);if(!entries.size)active.delete(session.token);
  }
 }
 return {handle(req,res,session){const task=run(req,res,session);pending.add(task);void task.then(()=>pending.delete(task),()=>pending.delete(task));return task;},revoke,
  async close(){closed=true;for(const entries of active.values())for(const entry of entries)entry.controller.abort();await Promise.allSettled(pending);users.clear();}};
}
