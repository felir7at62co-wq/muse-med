/** Volcengine recording-file v3 adapter. Credentials remain on the gateway. */
import {readFile} from 'node:fs/promises';
const endpoint='https://openspeech.bytedance.com/api/v3/auc/bigmodel';
const resource='volc.bigasr.auc';
const terminalQueryCodes=new Set(['45000006','45000092','55001010','55001011']);
const quotaTypes=new Set(['qps','concurrency','audio_duration','audio_duration_saas','audio_duration_lifetime','text_words_lifetime','tokens_lifetime']);
const failureMessages={
 submit:{response:'ASR submit outcome unknown; retain the task ID and query it'},
 query:{response:'ASR query returned an unknown status; retain this task ID',transport:'ASR query failed; retry this task ID',http:'ASR query failed; retry this task ID',json:'ASR query returned invalid JSON',result:'ASR query failed; retry this task ID'},
 flash:{response:'ASR flash outcome unknown; automatic resubmission is disabled',json:'ASR flash response is invalid; automatic resubmission is disabled',result:'ASR flash response is invalid; automatic resubmission is disabled'},
};

const MESSAGE_CHARS=200,BODY_BYTES=500,REQUEST_ID=/^[A-Za-z0-9-]{8,64}$/;
/**
 * Provider text a receipt or the journal may keep: links become `<url>`, runs of 24 or more key-like characters `<redacted>`,
 * control characters spaces; longer text is cut to `max` characters ending in `…`.
 * @param {unknown} value Provider text, such as the `X-Api-Message` header.
 * @param {number} max Most characters kept.
 * @returns {string|undefined} The redacted text, or undefined when nothing is left.
 */
export function redactProviderText(value,max){
 if(typeof value!=='string')return undefined;
 const text=value.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi,'<url>').replace(/[A-Za-z0-9+/=_-]{24,}/g,'<redacted>').replace(/[\x00-\x1f\x7f]+/g,' ').replace(/\s+/g,' ').trim();
 if(!text)return undefined;
 const chars=Array.from(text);
 return chars.length>max?chars.slice(0,max-1).join('')+'…':text;
}
// The provider's own message (`X-Api-Message`, redacted) and Volcengine's trace id (`X-Tt-Logid`), which a support ticket names.
function providerFields(response){
 const message=redactProviderText(response?.headers.get('X-Api-Message'),MESSAGE_CHARS),requestId=response?.headers.get('X-Tt-Logid');
 return {...message?{providerMessage:message}:{},...typeof requestId==='string'&&REQUEST_ID.test(requestId)?{providerRequestId:requestId}:{}};
}
/** Key of the redacted start (at most 500 bytes) of a rejected response's body on an AsrProviderError. It is not enumerable, so
 * receipts, JSON and inspection never show it; only the gateway journal line of a new failure prints it. */
export const PROVIDER_BODY=Symbol('ASR provider response body');
// The body is read only after a rejection, and at most 500 bytes of it; an unreadable body counts as absent.
async function bodyStart(response){
 const reader=response?.body?.getReader?.();if(!reader)return undefined;
 const chunks=[];let size=0;
 try{while(size<BODY_BYTES){const {done,value}=await reader.read();if(done)break;chunks.push(Buffer.from(value));size+=value.length;}}
 catch(error){void error;/* A body that fails mid-read adds nothing to the diagnosis. */return undefined;}
 finally{reader.cancel().catch(error=>{void error;/* The rest of the body is not needed. */});}
 return redactProviderText(Buffer.concat(chunks).subarray(0,BODY_BYTES).toString('utf8'),BODY_BYTES);
}
async function rejection(operation,reason,response){
 const error=new AsrProviderError(operation,reason,response),body=await bodyStart(response);
 if(body)Object.defineProperty(error,PROVIDER_BODY,{value:body});
 return error;
}

/**
 * Safe provider diagnostics. A rejection records a response, never a known charge outcome.
 * Only fixed messages, validated status fields, the provider's redacted message and trace id, and allowlisted quota diagnostics
 * are retained; the response body never is (see PROVIDER_BODY).
 */
export class AsrProviderError extends Error{
 /**
  * @param {'submit'|'query'|'flash'} operation Provider operation that failed.
  * @param {'timeout'|'transport'|'http'|'response'|'json'|'result'|'audio'} reason Failure category selecting a fixed message.
  * @param {Response} [response] Supplier response supplying only status fields.
  */
 constructor(operation,reason,response){
  super(failureMessages[operation][reason]??failureMessages[operation].response);
  // Stack frames contain gateway paths; durable diagnostics retain only the allowed fields.
  delete this.stack;
  this.operation=operation;this.reason=reason;
  if(Number.isInteger(response?.status)&&response.status>=100&&response.status<=599)this.httpStatus=response.status;
  const providerCode=response?.headers.get('X-Api-Status-Code');
  if(typeof providerCode==='string'&&/^\d{5,10}$/.test(providerCode))this.providerCode=providerCode;
  Object.assign(this,providerFields(response));
  if(operation==='query'||this.httpStatus===429){
   const message=response?.headers.get('X-Api-Message')??'';
   const match=/^quota exceeded for types: ([a-z_]+)$/i.exec(message);
   const quota=match?.[1]?.toLowerCase();
   if(match?.[0]===message&&quotaTypes.has(quota))this.quotaType=quota;
  }
  if(operation==='query'){
   const retry=response?.headers.get('Retry-After');
   if(typeof retry==='string'&&/^\d{1,5}$/.test(retry)&&Number(retry)>0&&Number(retry)<=86400)this.retryAfterSeconds=Number(retry);
  }
  this.code=['response','http'].includes(reason)&&!(this.httpStatus>=500)&&(this.httpStatus>=400||this.providerCode!==undefined)?'provider_rejected':'provider_unavailable';
 }
}

function headers(config,id){return {'content-type':'application/json','X-Api-App-Key':config.appId,'X-Api-Access-Key':config.accessToken,'X-Api-Resource-Id':config.resourceId??resource,'X-Api-Request-Id':id};}

/** Submit one paid request. Every failure retains an unknown charge outcome and must be reconciled by query. */
export async function submitAsr(config,{id,url,language,format='mp3',purpose,durationSeconds},fetcher=fetch){
 const speakers=purpose==='screenplay'&&config.speakerDiarization?{enable_speaker_info:true,ssd_version:config.speakerDiarizationVersion,...config.speakerDiarizationVersion==='200'?{ssd_mode:durationSeconds>=config.speakerLongAudioSeconds?1:0}:{}}:{};
 let response;
 try{response=await fetcher(endpoint+'/submit',{method:'POST',headers:{...headers(config,id),'X-Api-Sequence':'-1'},body:JSON.stringify({user:{uid:'muse-audio-transcribe'},audio:{format,url,rate:16000,channel:1,...language==='zh'?{language:'zh-CN'}:{}},request:{model_name:'bigmodel',enable_itn:true,enable_punc:true,enable_ddc:false,show_utterances:true,...speakers,...language==='auto'?{enable_auto_lang:true}:{}}}),signal:AbortSignal.timeout(config.timeoutMs)});}
 catch(error){throw new AsrProviderError('submit',error?.name==='TimeoutError'?'timeout':'transport');}
 const code=response.headers.get('X-Api-Status-Code');
 if(response.ok&&['20000000','20000001','20000002'].includes(code))return;
 throw await rejection('submit','response',response);
}

/** Classify an explicit terminal status from a standard transcription query. */
export function isTerminalAsrQueryCode(code){return terminalQueryCodes.has(code);}

/** Query an existing task, including after an uncertain submit. An explicit terminal code answers `{status:'failed', providerCode}`
 * with the provider's redacted `providerMessage` and `providerRequestId` when it sent them. */
export async function queryAsr(config,id,fetcher=fetch){
 let response;
 try{response=await fetcher(endpoint+'/query',{method:'POST',headers:headers(config,id),body:'{}',signal:AbortSignal.timeout(config.timeoutMs)});}
 catch(error){throw new AsrProviderError('query',error?.name==='TimeoutError'?'timeout':'transport');}
 const code=response.headers.get('X-Api-Status-Code');
 if(!response.ok)throw await rejection('query','http',response);
 if(['20000001','20000002'].includes(code))return {status:'processing',queued:code==='20000002'};
 if(code==='20000003')return {status:'silent'};
 if(isTerminalAsrQueryCode(code))return {status:'failed',providerCode:code,...providerFields(response)};
 if(code!=='20000000')throw await rejection('query','response',response);
 let body;try{body=await response.json();}catch(error){throw new AsrProviderError('query','json',response);}
 try{return normalizeResult(body);}catch(error){throw new AsrProviderError('query','result',response);}
}

function normalizeResult(body){
 const utterances=body?.result?.utterances;
 if(!Array.isArray(utterances)||!utterances.length)throw Error('ASR result has no timed utterances');
 const segments=[];
 for(const row of utterances){const start=row?.start_time,end=row?.end_time,text=row?.text;
  if(!Number.isFinite(start)||start<0||!Number.isFinite(end)||end<=start||typeof text!=='string'||segments.length&&start<segments.at(-1).start*1000)throw Error('ASR utterance has invalid time or text');
  if(text.trim()){
   const segment={start:start/1000,end:end/1000,text:text.trim()};
   const identities=[row.speaker_id,row.additions?.speaker_id,row.additions?.speaker].filter(value=>value!==undefined);
   const speaker=identities[0];
   if(speaker!==undefined){
    if(identities.some(value=>typeof value!=='string'||!value.trim()||value!==speaker))throw Error('ASR speaker identity is invalid');
    segment.speaker_id=speaker;
   }
   if(row.words!==undefined){
    if(!Array.isArray(row.words))throw Error('ASR words are invalid');
    segment.words=[];
    for(const word of row.words){
     if(typeof word?.text!=='string')throw Error('ASR word has invalid text');
     if(!word.text.trim()||word.start_time===word.end_time&&/^[\p{P}\p{S}\s]+$/u.test(word.text))continue;
     if(!Number.isFinite(word.start_time)||!Number.isFinite(word.end_time)||word.start_time<start||word.end_time>end||word.end_time<=word.start_time||segment.words.length&&word.start_time<segment.words.at(-1).start*1000)throw Error('ASR word has invalid time');
     segment.words.push({start:word.start_time/1000,end:word.end_time/1000,text:word.text.trim()});
    }
   }
   segments.push(segment);
  }
 }
 if(!segments.length)throw Error('ASR result has no spoken utterances');
 return {status:'complete',segments};
}

/** Make one flash request. Every failure retains an unknown charge outcome without a supported query or automatic retry. */
export async function recognizeFlashAsr(config,{id,url,file},fetcher=fetch){
 let audio;
 try{audio=file?{data:(await readFile(file)).toString('base64')}:{url};}
 catch(error){throw new AsrProviderError('flash','audio');}
 let response;
 try{response=await fetcher(endpoint+'/recognize/flash',{method:'POST',headers:{...headers(config,id),'X-Api-Resource-Id':'volc.bigasr.auc_turbo','X-Api-Sequence':'-1'},body:JSON.stringify({user:{uid:'muse-audio-transcribe'},audio,request:{model_name:'bigmodel',enable_itn:true,enable_punc:true,enable_ddc:false,show_utterances:true}}),signal:AbortSignal.timeout(config.timeoutMs)});}
 catch(error){throw new AsrProviderError('flash',error?.name==='TimeoutError'?'timeout':'transport');}
 const code=response.headers.get('X-Api-Status-Code');
 if(!response.ok)throw await rejection('flash','http',response);
 if(code==='20000003')return {status:'silent'};
 if(code!=='20000000')throw await rejection('flash','response',response);
 let body;try{body=await response.json();}catch(error){throw new AsrProviderError('flash','json',response);}
 try{return normalizeResult(body);}catch(error){throw new AsrProviderError('flash','result',response);}
}
