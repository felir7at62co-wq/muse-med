/** Bounded request correlation and response metadata; request/response contents are never logged. */
import {randomUUID} from 'node:crypto';
import {StringDecoder} from 'node:string_decoder';
import {choiceHasOutput} from './model-sse.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RESPONSE_ID=/^[a-z0-9][a-z0-9._:-]{0,255}$/i;
// A supplier's own request id, as 剧变 (new-api) sends it in `X-Oneapi-Request-Id`.
export const UPSTREAM_REQUEST_ID=/^[A-Za-z0-9_-]{8,80}$/;
const MODEL=/^[a-z0-9][a-z0-9._:/@+-]{0,199}$/i;
const FINISH=/^[a-z][a-z0-9_-]{0,63}$/i;
// Security bounds apply to observation only; oversize payloads still pass through unchanged.
const MAX_EVENT_CHARS=65536,MAX_FINISHES=8;
const NUMBERS=['prompt_tokens','completion_tokens','total_tokens','input_tokens','output_tokens',
 'prompt_cache_hit_tokens','prompt_cache_miss_tokens','reasoning_tokens'];
const DETAILS={prompt_tokens_details:['cached_tokens','audio_tokens'],
 completion_tokens_details:['reasoning_tokens','audio_tokens','accepted_prediction_tokens','rejected_prediction_tokens'],
 input_tokens_details:['cached_tokens','audio_tokens'],output_tokens_details:['reasoning_tokens','audio_tokens']};
const ERROR_CODES=new Set(['ABORT_ERR','ECONNRESET','ECONNREFUSED','ETIMEDOUT','EPIPE','EAI_AGAIN','ENOTFOUND',
 'ERR_STREAM_PREMATURE_CLOSE','ERR_STREAM_DESTROYED','ERR_SOCKET_CLOSED',
 'EAI_FAIL','ERR_MUSE_NO_PUBLIC_IPV4','EHOSTUNREACH','ENETUNREACH','ENETDOWN','EHOSTDOWN','ECONNABORTED','ERR_SOCKET_CONNECTION_TIMEOUT',
 'EPROTO','ERR_SSL_WRONG_VERSION_NUMBER','ERR_TLS_CERT_ALTNAME_INVALID','CERT_HAS_EXPIRED','UNABLE_TO_VERIFY_LEAF_SIGNATURE',
 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY','SELF_SIGNED_CERT_IN_CHAIN','DEPTH_ZERO_SELF_SIGNED_CERT']);
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const count=value=>Number.isSafeInteger(value)&&value>=0;
const nonblank=value=>typeof value==='string'&&/\S/.test(value);
const status=value=>Number.isInteger(value)&&value>=100&&value<=599?value:null;
/** Default metadata sink: one `[muse-model-metadata]` journal line per finished request.
 * @param {object} record Finished metadata row.
 * @returns {void}
 */
export const logModelRequestMetadata=record=>console.info('[muse-model-metadata]',JSON.stringify(record));
const defaultSink=logModelRequestMetadata;

/** Validate a client UUID without retaining an invalid header value.
 * @param {unknown} value One HTTP header value; arrays and combined repeated headers are rejected.
 * @returns {string|null} Canonical UUID, or null.
 */
export function validatedModelClientId(value){return typeof value==='string'&&UUID.test(value)?value.toLowerCase():null;}

function metadataParser({stream,accept,done,truncated}){
 const decoder=new StringDecoder('utf8');
 let line='',lineTooLong=false,eventTooLong=false,eventLength=0,data=[],first=true,skipLF=false,jsonText='',jsonTooLong=false;
 function endLine(){
  if(first){line=line.replace(/^\ufeff/,'');first=false;}
  if(!lineTooLong&&line===''){
   if(!eventTooLong&&data.length){
    const value=data.join('\n');
    if(data.length===1&&value==='[DONE]')done();
    else{try{accept(JSON.parse(value));}catch(error){if(!(error instanceof SyntaxError))throw error;}}
   }
   eventTooLong=false;eventLength=0;data=[];
  }else if(lineTooLong){eventTooLong=true;truncated();}
  else if(line==='data'||line.startsWith('data:')){
   const value=line==='data'?'':line.slice(5).replace(/^ /,'');eventLength+=value.length+1;
   if(eventLength>MAX_EVENT_CHARS){eventTooLong=true;data=[];truncated();}
   else if(!eventTooLong)data.push(value);
  }
  line='';lineTooLong=false;
 }
 function part(text){
  if(!stream){
   if(!jsonTooLong){if(jsonText.length+text.length<=MAX_EVENT_CHARS)jsonText+=text;else{jsonTooLong=true;jsonText='';truncated();}}
   return;
  }
  for(let index=0;index<text.length;index++){
   const character=text[index];
   if(skipLF){skipLF=false;if(character==='\n')continue;}
   if(character==='\r'||character==='\n'){skipLF=character==='\r';endLine();}
   else if(!lineTooLong){if(line.length<MAX_EVENT_CHARS)line+=character;else{line='';lineTooLong=true;truncated();}}
  }
 }
 return {push(chunk){
  const bytes=typeof chunk==='string'?Buffer.from(chunk):chunk;
  for(let offset=0;offset<bytes.length;offset+=4096)part(decoder.write(bytes.subarray(offset,offset+4096)));
 },complete(eof){
  part(decoder.end());
  if(!stream&&eof&&!jsonTooLong){try{accept(JSON.parse(jsonText));}catch(error){if(!(error instanceof SyntaxError))throw error;}}
  line='';data=[];jsonText='';
 }};
}

/** Create one metadata record for an actual incoming model HTTP request.
 * Optional fields appear only when they apply: `model_supplier` and `supplier_attempts` for supplier routing,
 * `connect_retries` and `connect_retry_error_code` after a pre-connection retry, `upstream_request_id` when the supplier of the final attempt names its request
 * (剧变's `X-Oneapi-Request-Id`, the key of its per-call charge log; with supplier routing each attempt in `supplier_attempts` keeps the id its own supplier sent), and `upstream_error` after an upstream refusal:
 * the provider's own `code`, `type` and `message`, with known credentials replaced by `<redacted>` before whitespace normalization and truncation.
 * That field is provider-controlled text for the server log only. An in-band JSON or SSE error sets `upstream_answer_error`.
 * The sink alone receives SSE timing offsets from request observation, not client rendering times.
 * @param {object} options Client header, public route, private sensitive tokens and optional synchronous metadata sink.
 * @param {() => number} [options.now] Monotonic milliseconds for request-local diagnostics.
 * @returns {object} Observation operations; all records are built from a fixed allowlist.
 */
export function createModelRequestMetadata({clientId,route=null,sink=defaultSink,sensitiveTokens=[],now=()=>performance.now()}={}){
 const start=now(),elapsed=()=>Math.round(now()-start);
 let timing,firstDispatch;
 const id=validatedModelClientId(clientId),secrets=new Set(sensitiveTokens.filter(token=>typeof token==='string'&&token.length>0));
 const record={event:'model_request_metadata',version:1,server_request_id:randomUUID(),client_request_id:id,
  client_request_id_state:clientId===undefined?'absent':id===null?'invalid':'valid',route:typeof route==='string'&&/^[a-z][a-z0-9-]{0,63}$/.test(route)?route:null,
  ingress_bytes:0,ingress_complete:false,forward_bytes:null,requested_model:null,forwarded_model:null,
  upstream_status:null,client_status:null,response_bytes:0,response_id:null,response_model:null,
  response_identity_changed:false,raw_finish_reasons:[],usage:null,done:false,eof:false,error_kind:null,error_code:null,
  observation_truncated:false};
 let parser,finished=false,answerOutput=false,finalRecord;
 const containsSecret=value=>typeof value==='string'&&[...secrets].some(secret=>value.includes(secret));
 const safe=(value,pattern)=>typeof value==='string'&&pattern.test(value)&&!containsSecret(value)?value:null;
 function scrub(value){
  if(typeof value==='string')return containsSecret(value)?null:value;
  if(Array.isArray(value))return value.map(scrub);
  if(object(value))return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,scrub(item)]));
  return value;
 }
 function upstreamError(detail){
  if(!object(detail))return;
  const text=(value,limit)=>{
   if(typeof value!=='string'||!value.length)return null;
   let result=value;for(const secret of secrets)result=result.split(secret).join('<redacted>');
   return result.replace(/\s+/g,' ').trim().slice(0,limit)||null;
  };
  record.upstream_error={code:text(detail.code,64),type:text(detail.type,64),message:text(detail.message,120),...detail.oversized===true?{oversized:true}:{}};
 }
 function observeOutput(choice){
  if(!timing||record.observation_truncated)return;
  const part=object(choice.delta)?choice.delta:choice.message;
  if(!object(part))return;
  if(timing.first_text===undefined&&nonblank(part.content))timing.first_text=elapsed();
  if(timing.first_reasoning===undefined&&(nonblank(part.reasoning_content)||nonblank(part.reasoning)
   ||Array.isArray(part.reasoning_details)&&part.reasoning_details.length))timing.first_reasoning=elapsed();
  if(timing.first_tool===undefined&&(object(part.function_call)||Array.isArray(part.tool_calls)&&part.tool_calls.length))timing.first_tool=elapsed();
 }
 function accept(value){
  if(!object(value))return;
  if(value.error!=null)record.upstream_answer_error=true;
  for(const [source,target]of [['id','response_id'],['model','response_model']]){
   const current=safe(value[source],source==='id'?RESPONSE_ID:MODEL);if(current===null)continue;
   if(record[target]!==null&&record[target]!==current)record.response_identity_changed=true;
   record[target]=current;
  }
  if(Array.isArray(value.choices))for(const choice of value.choices){
   if(!object(choice))continue;
   observeOutput(choice);
   if(!answerOutput&&choiceHasOutput(choice))answerOutput=true;
   const reason=safe(choice.finish_reason,FINISH);if(reason===null)continue;
   const index=count(choice.index)&&choice.index<=255?choice.index:null;
   if(record.raw_finish_reasons.some(item=>item.index===index&&item.value===reason))continue;
   if(record.raw_finish_reasons.length<MAX_FINISHES)record.raw_finish_reasons.push({index,value:reason});else record.observation_truncated=true;
  }
  if(object(value.usage)){
   const usage=record.usage??{};
   for(const key of NUMBERS)if(count(value.usage[key]))usage[key]=value.usage[key];
   for(const [key,names]of Object.entries(DETAILS))if(object(value.usage[key])){
    const details=usage[key]??{};for(const name of names)if(count(value.usage[key][name]))details[name]=value.usage[key][name];
    if(Object.keys(details).length)usage[key]=details;
   }
   if(Object.keys(usage).length)record.usage=usage;
  }
 }
 return {serverRequestId:record.server_request_id,
  ingress(bytes,complete=false){if(count(bytes))record.ingress_bytes=bytes;if(complete)record.ingress_complete=true;},
  request(model){record.requested_model=safe(model,MODEL);},
  forwarded({model,bytes,stream,secret,queueMs}){
   if(stream){
    const dispatch=elapsed();
    firstDispatch??=dispatch;
    timing={first_dispatch:firstDispatch,dispatch};
    if(Number.isFinite(queueMs)&&queueMs>=0)timing.queue_wait=Math.round(queueMs);
   }else timing=undefined;
   if(typeof secret==='string'&&secret.length)secrets.add(secret);
   record.requested_model=safe(record.requested_model,MODEL);record.forwarded_model=safe(model,MODEL);
   record.forward_bytes=count(bytes)?bytes:null;
   parser=metadataParser({stream:Boolean(stream),accept,done:()=>{record.done=true;},truncated:()=>{record.observation_truncated=true;}});
  },
  supplier(name){
   if(name!=='jubian'&&name!=='bailian')return;
   record.model_supplier=name;
   record.upstream_status=null;
   delete record.upstream_request_id;
   record.supplier_attempts??=[];
   if(record.supplier_attempts.length<2)record.supplier_attempts.push({supplier:name,upstream_status:null});
  },
  supplierFailover(kind){
   if(kind==='upstream_http'||kind==='connect')record.supplier_attempts.at(-1).failover=kind;
  },
  upstream(code){
   if(timing)timing.upstream_headers=elapsed();
   record.upstream_status=status(code);
   const attempt=record.supplier_attempts?.at(-1);
   if(attempt)attempt.upstream_status=record.upstream_status;
  },
  client(code){
   if(timing&&code===200)timing.accepted??=elapsed();
   record.client_status=status(code);
  },
  /** Record a passed-over model with its forwarded model, request id, scrubbed refusal (`upstream_error`, why the chain moved on)
   * and usage for settlement. The next attempt supplies its own fields. */
  modelFallback({model,upstreamStatus,code}){
   record.model_fallbacks??=[];
   if(record.model_fallbacks.length<16)record.model_fallbacks.push({model:safe(model,MODEL),upstream_status:status(upstreamStatus),code:typeof code==='string'&&/^[a-z_]{1,40}$/.test(code)?code:null,
    ...record.usage&&record.forwarded_model?{forwarded_model:record.forwarded_model}:{},
    ...record.upstream_request_id?{upstream_request_id:record.upstream_request_id}:{},...record.upstream_error?{upstream_error:record.upstream_error}:{},...record.usage?{usage:record.usage}:{}});
   record.upstream_status=null;delete record.upstream_request_id;delete record.upstream_error;delete record.upstream_answer_error;record.error_kind=null;record.error_code=null;record.client_status=null;
   record.forwarded_model=null;record.usage=null;answerOutput=false;
   // A replacement may never dispatch. Keep only the request-wide start.
   if(timing)timing={first_dispatch:firstDispatch};
   // A skipped stream's terminator cannot establish completion of the replacement response.
   record.done=false;record.eof=false;record.response_id=null;record.response_model=null;
   record.response_identity_changed=false;record.raw_finish_reasons=[];record.observation_truncated=false;
  },
  /** The public model that answers instead of the requested one (a later chain model, or the chain's head for a retired model). */
  answeredBy(model){record.answered_model=safe(model,MODEL);},
  upstreamRequestId(value){
   const id=safe(value,UPSTREAM_REQUEST_ID);if(id===null)return;
   record.upstream_request_id=id;
   const attempt=record.supplier_attempts?.at(-1);
   if(attempt)attempt.upstream_request_id=id;
  },
  upstreamError,
  connectRetry(error){
   record.connect_retries=(record.connect_retries??0)+1;
   const code=object(error)?error.code:undefined;record.connect_retry_error_code=ERROR_CODES.has(code)?code:null;
  },
  bytes(chunk){
   record.response_bytes+=typeof chunk==='string'?Buffer.byteLength(chunk):chunk.byteLength;
   if(timing&&chunk.length)timing.first_byte??=elapsed();
   try{parser?.push(chunk);}catch(error){record.observation_truncated=true;parser=undefined;}
  },
  eof(){record.eof=true;},
  completeBytes(){try{parser?.complete(record.eof);}catch(error){record.observation_truncated=true;}parser=undefined;},
  failed(kind,error){
   if(['request_rejected','upstream_http','invalid_content_type','transport','cancelled'].includes(kind)
    &&(record.error_kind===null||kind!=='request_rejected'))record.error_kind=kind;
   const code=object(error)?error.code:undefined;if(ERROR_CODES.has(code))record.error_code=code;
  },
  finish(code){
   if(finished)return structuredClone(finalRecord);finished=true;if(status(code)!==null)record.client_status=code;
   // Diagnostic failures must never change the response, cancellation, lease or retry behavior.
   if(containsSecret(record.client_request_id)){record.client_request_id=null;record.client_request_id_state='redacted';}
   if(record.upstream_answer_error&&answerOutput)record.upstream_answer_output=true;
   finalRecord=scrub(record);
   const diagnostic=structuredClone(finalRecord);
   if(timing)diagnostic.timing_ms={...timing,finished:elapsed()};
   try{sink(diagnostic);}catch(error){/* A failed diagnostic sink has no request authority. */}
   secrets.clear();parser=undefined;
   return structuredClone(finalRecord);
  },
 };
}

/** Observe forwarded chunks without replacing, concatenating or decoding their delivered bytes.
 * @param {AsyncIterable<Buffer>} source Existing forwarding iterator, including its cancellation ownership.
 * @param {object} metadata Bounded observation operations.
 * @returns {AsyncGenerator<Buffer>} Identical chunks under the same downstream backpressure.
 */
export async function* observeModelResponseBytes(source,metadata){
 try{for await(const chunk of source){metadata.bytes(chunk);yield chunk;}}
 finally{metadata.completeBytes();}
}
