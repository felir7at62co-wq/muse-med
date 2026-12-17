/** Durable, account-scoped cloud transcription jobs for the MUSE gateway. */
import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {mkdir,open,readFile,readdir,rename,rm,stat,writeFile} from 'node:fs/promises';
import {isAbsolute,join,resolve} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {Transform} from 'node:stream';
import {setTimeout as delay} from 'node:timers/promises';
import {resolveAsrResources,resourceForJob} from './asr-resources.mjs';
import {AsrProviderError,PROVIDER_BODY,isTerminalAsrQueryCode,redactProviderText} from './asr-provider.mjs';
import {asrMicros} from './credit.mjs';
import {MICROS_PER_YUAN} from './credit-store.mjs';

function fail(status,message,code,retryAfter){return Object.assign(Error(message),{status,...code?{code}:{},...retryAfter?{retryAfter}:{}});}
const validKey=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const digest=value=>createHash('sha256').update(value).digest('hex');
/** Symbol key of the service method that copies its in-memory receipt index; it is absent from JSON and Object.keys(). */
export const asrReceiptIndex=Symbol('MUSE ASR receipt index');

const QUOTA_TYPES=['qps','concurrency','audio_duration','audio_duration_saas','audio_duration_lifetime','text_words_lifetime','tokens_lifetime'];
// Words in the provider's message that name the cause. Code 45000030 came back on every standard query while the Volcengine account
// was in arrears (12-07) and has no official description, so it counts as arrears until Volcengine documents it.
const ARREARS=/欠费|余额不足|arrear|overdue|insufficient[ _-]?(?:balance|funds?)/i,RATE=/rate.?limit|too many requests|限流|频率/i;
const QUOTA=/quota|额度|资源包|resource package/i,AUTH=/auth|token|app.?key|access.?key|unauthori[sz]ed|鉴权|无权/i,ABSENT=/not.?found|not.?exist|expired|不存在|过期/i;
/**
 * The kind of a provider failure, from its HTTP status, provider code, quota type and message; `forbidden_unclassified` is a 403 that
 * matches nothing else, and a failure that fits no kind (a malformed answer, a terminal download failure) has none.
 * @param {object} failure A receipt's `providerFailure`.
 * @returns {'provider_arrears'|'auth_failed'|'quota_exhausted'|'rate_limited'|'task_not_found'|'forbidden_unclassified'|'unavailable'|undefined} The kind.
 */
export function providerFailureCategory(failure){
 const status=failure.httpStatus,code=failure.providerCode,message=failure.providerMessage??'',quota=failure.quotaType;
 if(code==='45000030'||ARREARS.test(message))return 'provider_arrears';
 if(quota==='qps'||quota==='concurrency')return 'rate_limited';
 if(QUOTA_TYPES.includes(quota))return 'quota_exhausted';
 if(status===429||RATE.test(message))return 'rate_limited';
 if(QUOTA.test(message))return 'quota_exhausted';
 if(status===401||AUTH.test(message))return 'auth_failed';
 if(code==='45000092'||ABSENT.test(message))return 'task_not_found';
 if(status===403)return 'forbidden_unclassified';
 if(status>=500||['timeout','transport'].includes(failure.reason))return 'unavailable';
 return undefined;
}
// A receipt's `provider_diagnostic`: the validated fields of its stored provider failure, read back from a durable file.
function providerDiagnostic(failure){
 if(!failure||typeof failure!=='object')return undefined;
 const iso=ms=>Number.isFinite(ms)?new Date(ms).toISOString():undefined,first=iso(failure.firstFailedAtMs),last=iso(failure.lastFailedAtMs);
 const message=redactProviderText(failure.providerMessage,200),category=providerFailureCategory(failure);
 const diagnostic={...['timeout','transport','http','response','json','result','audio'].includes(failure.reason)?{reason:failure.reason}:{},...['submit','query','flash'].includes(failure.operation)?{operation:failure.operation}:{},
  ...Number.isInteger(failure.httpStatus)&&failure.httpStatus>=100&&failure.httpStatus<=599?{http_status:failure.httpStatus}:{},...typeof failure.providerCode==='string'&&/^\d{5,10}$/.test(failure.providerCode)?{provider_code:failure.providerCode}:{},
  ...QUOTA_TYPES.includes(failure.quotaType)?{quota_type:failure.quotaType}:{},...message?{provider_message:message}:{},
  ...typeof failure.providerRequestId==='string'&&/^[A-Za-z0-9-]{8,64}$/.test(failure.providerRequestId)?{provider_request_id:failure.providerRequestId}:{},
  ...Number.isSafeInteger(failure.attempts)&&failure.attempts>0?{attempts:failure.attempts}:{},...first?{first_failed_at:first}:{},...last?{last_failed_at:last}:{},...category?{category}:{}};
 return Object.keys(diagnostic).length?diagnostic:undefined;
}

/** Resolve and validate private gateway configuration before creating workers or storage clients. */
export function resolveAsrConfig(input){
 const config={providerKind:'standard',requestRatePerMinute:60,maxQueuedJobs:20,maxPendingUploadsPerAccount:4,pollIntervalMs:5000,queryBackoffMaxMs:60000,queryBlockedRetryMs:300000,terminalQueryConfirmations:3,maxProcessingSeconds:21600,storageKind:'tos',speakerDiarization:true,speakerDiarizationVersion:'200',speakerLongAudioSeconds:180,...input,...resolveAsrResources(input,true)};
 if(typeof config.speakerDiarization!=='boolean'||!['200','300'].includes(config.speakerDiarizationVersion)||!Number.isSafeInteger(config.speakerLongAudioSeconds)||config.speakerLongAudioSeconds<=0)throw Error('Invalid MUSE ASR speaker configuration');
 const onlyFlash=config.resources.every(row=>row.serviceVersion==='flash');
 const positive=['requestRatePerMinute','timeoutMs','maxAudioBytes','maxDurationSeconds','maxDailySeconds','maxDailyJobs','maxActiveJobs','retentionSeconds','sweepIntervalSeconds','maxConcurrentJobs','maxQueuedJobs','maxPendingUploadsPerAccount','terminalQueryConfirmations','maxProcessingSeconds'];
 if(!['standard','flash'].includes(config.providerKind)||typeof config.ffprobePath!=='string'||!config.ffprobePath.trim()||typeof config.root!=='string'||!isAbsolute(config.root)||!positive.every(key=>Number.isSafeInteger(config[key])&&config[key]>0)||config.timeoutMs<1000||config.maxActiveJobs!==1||config.sweepIntervalSeconds<60||config.sweepIntervalSeconds>config.retentionSeconds||config.retentionSeconds<config.maxDurationSeconds+3600||config.maxDurationSeconds>(onlyFlash?7200:18000)||onlyFlash&&config.maxAudioBytes>100_000_000)throw Error('Invalid MUSE ASR server configuration');
 if(!Number.isSafeInteger(config.pollIntervalMs)||config.pollIntervalMs<1000||config.pollIntervalMs>60000||!['tos','gateway'].includes(config.storageKind))throw Error('Invalid MUSE ASR server configuration');
 if(!Number.isSafeInteger(config.queryBackoffMaxMs)||config.queryBackoffMaxMs<config.pollIntervalMs||config.queryBackoffMaxMs>86400000||!Number.isSafeInteger(config.queryBlockedRetryMs)||config.queryBlockedRetryMs<config.queryBackoffMaxMs||config.queryBlockedRetryMs>86400000)throw Error('Invalid MUSE ASR query retry configuration');
 const usesStorage=config.resources.some(row=>row.serviceVersion!=='flash')||['accessKeyId','secretAccessKey','bucket','region','endpoint','prefix','signedUrlTtlSeconds'].some(key=>config[key]!==undefined);
 if(usesStorage&&config.storageKind==='tos'&&(!['accessKeyId','secretAccessKey','bucket','region','endpoint','prefix'].every(key=>typeof config[key]==='string'&&config[key].trim())||!Number.isSafeInteger(config.signedUrlTtlSeconds)||config.signedUrlTtlSeconds<config.maxDurationSeconds+3600||config.signedUrlTtlSeconds>604800||config.retentionSeconds>config.signedUrlTtlSeconds))throw Error('Invalid MUSE ASR storage configuration');
 if(usesStorage&&config.storageKind==='gateway'){
  const store=config.gatewayStorage;let url;try{url=new URL(store?.baseURL);}catch{throw Error('Invalid MUSE ASR gateway storage configuration');}
  const canonical=value=>process.platform==='win32'?resolve(value).toLowerCase():resolve(value);
  if(typeof store?.root!=='string'||!isAbsolute(store.root)||canonical(store.root)===canonical(config.root)||url.protocol!=='https:'||url.pathname!=='/api/asr/audio/'||url.username||url.password||url.search||url.hash||typeof store.secret!=='string'||Buffer.byteLength(store.secret)<32||!Number.isSafeInteger(config.signedUrlTtlSeconds)||config.signedUrlTtlSeconds<config.maxDurationSeconds+3600||config.signedUrlTtlSeconds>604800||config.retentionSeconds>config.signedUrlTtlSeconds)throw Error('Invalid MUSE ASR gateway storage configuration');
 }
 return config;
}

/** Probe the staged audio on the gateway, so quota cannot rely on a client-supplied duration. */
export async function probeAudio(file,ffprobe='ffprobe'){
 const output=await new Promise((resolve,reject)=>{
  const child=spawn(ffprobe,['-v','error','-select_streams','a:0','-show_entries','format=duration,format_name:stream=codec_name,sample_rate,channels','-of','json',file],{windowsHide:true});let text='';
  const timer=setTimeout(()=>{child.kill();reject(fail(422,'Audio probe timed out'));},30_000);
  child.stdout.on('data',chunk=>{text+=chunk;if(text.length>8192){child.kill();reject(fail(422,'Invalid audio metadata'));}});
  child.on('error',()=>{clearTimeout(timer);reject(fail(503,'Audio probe is unavailable'));});
  child.on('close',code=>{clearTimeout(timer);code===0?resolve(text):reject(fail(422,'Cannot decode audio'));});
 });
 let result;try{result=JSON.parse(output);}catch{throw fail(422,'Invalid audio metadata');}
 return parseAudioMetadata(result);
}

/** Validate ffprobe metadata and return the verified duration and container for provider submission. */
export function parseAudioMetadata(result){
 const duration=Number(result?.format?.duration),stream=result?.streams?.[0],container=result?.format?.format_name;
 const format=container==='mp3'&&stream?.codec_name==='mp3'?'mp3':container==='wav'&&stream?.codec_name==='pcm_s16le'&&Number(stream.sample_rate)===16000&&stream.channels===1?'wav':null;
 if(!format||!Number.isFinite(duration)||duration<=0)throw fail(422,'Expected MP3 or 16 kHz mono PCM16 WAV audio');
 return {duration,format};
}

/**
 * Create one gateway-local job ledger. Run one account gateway process per ledger root.
 * The caller injects private storage and provider operations; no secrets enter receipts. `options.asrRate(serviceVersion)` gives the
 * yuan per audio hour the money ledger charges (null while it charges nothing); with it, job answers carry their cost.
 */
export function createAsrService(options){
 const {root,storage,providerKind='standard',storageKind='tos',maxQueuedJobs=20,maxPendingUploadsPerAccount=4,pollIntervalMs=5000,queryBackoffMaxMs=60000,queryBlockedRetryMs=300000,terminalQueryConfirmations=3,maxProcessingSeconds=21600,autoStart=true,probe=probeAudio,now=Date.now,maxAudioBytes,maxDurationSeconds,maxDailySeconds,maxDailyJobs,maxActiveJobs,retentionSeconds}=options;
 const pool=resolveAsrResources(options),{maxConcurrentJobs}=pool;
 // Called once a job finished with audio the provider processed (complete or silent), after its receipt is durable; the money ledger charges it.
 const onSettled=typeof options.onSettled==='function'?options.onSettled:undefined;
 const asrRate=typeof options.asrRate==='function'?options.asrRate:()=>null;
 const settled=(account,job)=>{if(!onSettled)return;try{onSettled(account,{id:job.id,duration:job.duration,serviceVersion:job.serviceVersion??(job.providerKind==='flash'?'flash':'standard-v1'),status:job.status});}catch(error){void error;console.error('MUSE ASR charge was not recorded');}};
 const resources=new Map(pool.resources.map(row=>[row.poolId,row])),groups=new Map(pool.quotaGroups.map(row=>[row.id,row]));
 if(!root||pool.resources.some(row=>row.serviceVersion!=='flash')&&!storage||![maxAudioBytes,maxDurationSeconds,maxDailySeconds,maxDailyJobs,maxActiveJobs,retentionSeconds,maxConcurrentJobs,maxQueuedJobs,maxPendingUploadsPerAccount,pollIntervalMs,terminalQueryConfirmations,maxProcessingSeconds].every(n=>Number.isSafeInteger(n)&&n>0)||maxActiveJobs!==1||!['tos','gateway'].includes(storageKind))throw Error('Invalid ASR gateway configuration');
 if(!['standard','flash'].includes(providerKind)||pool.resources.some(row=>row.serviceVersion==='flash'?typeof row.provider?.recognize!=='function':typeof row.provider?.submit!=='function'||typeof row.provider?.query!=='function'))throw Error('Invalid ASR resource provider configuration');
 if(!Number.isSafeInteger(queryBackoffMaxMs)||queryBackoffMaxMs<pollIntervalMs||queryBackoffMaxMs>86400000||!Number.isSafeInteger(queryBlockedRetryMs)||queryBlockedRetryMs<queryBackoffMaxMs||queryBlockedRetryMs>86400000)throw Error('Invalid ASR query retry configuration');
 if(pool.resources.every(row=>row.serviceVersion==='flash')&&(maxDurationSeconds>7200||maxAudioBytes>100_000_000))throw Error('Invalid ASR provider configuration');
 const jobs=join(root,'jobs'),audio=join(root,'audio'),active=new Map(),waiting=[],workers=new Map(),sweeps=new Set(),expiring=new Map();
 const accountTails=new Map(),fileTails=new Map(),rateTails=new Map(),nextRequestAt=new Map(),queryGroupCooldownUntil=new Map(),queryAppCooldownUntil=new Map(),shutdown=new AbortController();let reservationTail=Promise.resolve(),lastAccount,started=autoStart;
 const queueFullSinceStart=new Map(['occupied_total','waiting_capacity'].map(category=>[category,{category,count:0,lastSeenAt:null}])),startedAt=now();
 let workerFailure,closing=false;
 // Receipt path -> frozen copy of the fields admission, dispatch, resource checks and expiry read; replaced only after a durable write,
 // and dropped when a read finds the receipt file gone.
 const receiptIndex=new Map(),indexStrings=new Map(),indexFields=['id','account','status','day','duration','purpose','providerKind','serviceVersion','poolId','appId','quotaGroup','resourceId','reservedAtMs','objectStagedAt','submittedAtMs','cleanupPending','retentionExpired'];
 const unsettledStatuses=['queued','preparing','submitting','processing','uncertain'],terminalStatuses=['complete','silent','failed'];
 const longestRollingWindowMs=Math.max(0,...[...groups.values()].map(group=>group.rollingAudioWindowSeconds??0))*1000;
 const jobKey=job=>job.account+'\0'+job.id;
 const busy=key=>workers.has(key)||waiting.some(job=>jobKey(job)===key);
 // Per-account count of receipts that have not settled. Every index write moves it, so a response never counts the ledger.
 const inflightCounts=new Map();
 function countInflight(account,status,delta){if(!unsettledStatuses.includes(status))return;const next=(inflightCounts.get(account)??0)+delta;if(next>0)inflightCounts.set(account,next);else inflightCounts.delete(account);}
 function indexReceipt(target,row){const previous=receiptIndex.get(target);receiptIndex.set(target,row);if(previous?.account===row.account&&previous.status===row.status)return;if(previous)countInflight(previous.account,previous.status,-1);countInflight(row.account,row.status,1);}
 function forgetReceipt(target){const previous=receiptIndex.get(target);if(!previous)return;receiptIndex.delete(target);countInflight(previous.account,previous.status,-1);}
 const inflight=account=>inflightCounts.get(account)??0;

 function queueFull(category){const summary=queueFullSinceStart.get(category);summary.count++;summary.lastSeenAt=now();return fail(429,'Cloud transcription queue is full','queue_full',2);}
 function ageBucket(job,observedAt){
  const since=job.submittedAtMs??job.reservedAtMs??job.objectStagedAt;
  if(!Number.isFinite(since))return 'unknown';
  const seconds=Math.max(0,Math.floor((observedAt-since)/1000));
  if(seconds<300)return 'under_5_minutes';if(seconds<1800)return '5_to_30_minutes';if(seconds<7200)return '30_minutes_to_2_hours';if(seconds<86400)return '2_to_24_hours';return '24_hours_or_more';
 }
 const unresolvedSummary=()=>({count:0,age_buckets:{under_5_minutes:0,'5_to_30_minutes':0,'30_minutes_to_2_hours':0,'2_to_24_hours':0,'24_hours_or_more':0,unknown:0}});

 const audioPath=(account,key)=>join(audio,digest(account+'\0'+key)+'.mp3');
 const path=(account,key)=>join(jobs,digest(account+'\0'+key)+'.json');
 function flashConfirmed(job,rate){
  if(!(rate>0)||!(job.duration>0)||job.serviceVersion!=='flash')return false;
  try{
   const key='asr:'+job.id,row=options.readAsrCharge?.(key);
   return row?.key===key&&row.account===job.account&&row.kind==='asr'&&row.model_requested==='flash'&&
    ['estimated','exact'].includes(row.state)&&row.held===0&&Number.isSafeInteger(row.settledAt)&&
    row.units?.seconds===Math.round(job.duration*10)/10&&Number.isSafeInteger(row.micros)&&row.micros>0&&
    row.micros===asrMicros(job.duration,rate);
  }catch{return false;}
 }
 function publicJob(job){
  const flash=job.providerKind==='flash',unresolved=['submitting','processing','uncertain'].includes(job.status),observedAt=now();
  const recovery={capability:flash&&unresolved?'no_query':!flash&&unresolved?'query_original_task':'none',next_action:['complete','silent'].includes(job.status)?'use_result':['preparing','failed'].includes(job.status)&&job.submittedAtMs===undefined&&!job.providerFailure&&!job.retentionExpired&&!busy(jobKey(job))?'resume_upload':job.status==='failed'||flash&&job.status==='uncertain'&&!workers.has(jobKey(job))?'inspect_receipt':!flash&&unresolved?'poll_original':'wait',automatic_resubmit:false};
  if(!flash&&unresolved&&['audio_duration_lifetime','text_words_lifetime','tokens_lifetime'].includes(job.providerFailure?.quotaType))recovery.next_action='inspect_receipt';
  if(!flash&&job.status==='uncertain'&&job.processingTimedOutAtMs!==undefined&&!busy(jobKey(job)))recovery.next_action='inspect_receipt';
  if(!flash&&unresolved&&job.queryRetry?.nextAttemptAtMs>observedAt)recovery.retry_after=Math.ceil((job.queryRetry.nextAttemptAtMs-observedAt)/1000);
  const diagnostic=providerDiagnostic(job.providerFailure);
  // The verified length and what it costs at the ledger's list price: quoted until the job ends, new flash receipts require a matching ledger entry, nothing when it failed.
  const rate=Number.isFinite(job.duration)?asrRate(job.serviceVersion??(flash?'flash':'standard-v1')):null;
  const fen=rate===null?null:job.status==='failed'?0:Math.ceil(asrMicros(job.duration,rate)/(MICROS_PER_YUAN/100));
  const cost=fen===null?undefined:{yuan_per_hour:rate,fen,yuan:(fen/100).toFixed(2),state:['complete','silent'].includes(job.status)&&
   (!flash||job.flashSettlement!==1||flashConfirmed(job,rate))?'charged':job.status==='failed'?'not_charged':'quoted'};
  // Who sent the job and when it reached the provider and ended, for the receipt the client writes. A time that has not happened is left out.
  const timeline={...Number.isFinite(job.submittedAtMs)?{submitted_at:new Date(job.submittedAtMs).toISOString()}:{},...Number.isFinite(job.finishedAtMs)?{finished_at:new Date(job.finishedAtMs).toISOString()}:{},submitted_by:{account_id:job.account,...job.session?{session:job.session}:{}}};
  return {id:job.id,status:job.status==='queued'?'processing':job.status,...timeline,...Number.isFinite(job.duration)?{duration_sec:job.duration}:{},...cost?{cost}:{},...job.status==='queued'&&waiting.some(entry=>jobKey(entry)===jobKey(job))?{queued:true}:job.status==='processing'&&typeof job.providerQueued==='boolean'?{queued:job.providerQueued}:{},...job.purpose?{purpose:job.purpose}:{},...job.serviceVersion?{service_version:job.serviceVersion}:{},recovery,...diagnostic?{provider_diagnostic:diagnostic}:{},...job.status==='complete'?{segments:job.segments}:{},...job.retentionExpired?{retentionExpired:true}:{},...['provider_rejected','provider_unavailable','storage_unavailable'].includes(job.failureCode)&&['uncertain','failed'].includes(job.status)?{error_code:job.failureCode}:{},account_inflight:inflight(job.account)};
 }
 const resourceOf=job=>resourceForJob(job,resources,pool.defaultPoolId);
 const applicationService=resource=>resource.appId+'\0'+resource.resourceId;
 function rememberQueryCooldown(job){
  if(job.providerFailure?.httpStatus!==429||job.queryRetry===undefined)return;
  const resource=resourceOf(job),shared=['qps','concurrency'].includes(job.providerFailure.quotaType),cooldowns=shared?queryGroupCooldownUntil:queryAppCooldownUntil,key=shared?resource.quotaGroup:applicationService(resource);
  cooldowns.set(key,Math.max(cooldowns.get(key)??0,job.queryRetry.nextAttemptAtMs));
 }
 async function fileOperation(target,operation){
  const prior=fileTails.get(target)??Promise.resolve(),pending=prior.then(operation),tail=pending.then(()=>{},()=>{});fileTails.set(target,tail);
  try{return await pending;}finally{if(fileTails.get(target)===tail)fileTails.delete(target);}
 }
 async function readTarget(target){return await fileOperation(target,async()=>{try{return JSON.parse(await readFile(target,'utf8'));}catch(error){if(error.code==='ENOENT'){forgetReceipt(target);return null;}throw error;}});}
 async function read(account,key){return await readTarget(path(account,key));}
 /** Copy the indexed fields through JSON, so a row equals what rereading the written receipt would return; repeated strings share one copy. */
 function indexRow(job){
  const row={};for(const field of indexFields)if(job[field]!==undefined)row[field]=job[field];
  const copy=JSON.parse(JSON.stringify(row));
  for(const field of indexFields)if(field!=='id'&&typeof copy[field]==='string'){const shared=indexStrings.get(copy[field]);if(shared===undefined)indexStrings.set(copy[field],copy[field]);else copy[field]=shared;}
  return Object.freeze(copy);
 }
 async function save(account,key,job){const target=path(account,key);
  // `finishedAtMs` is set by the write that ends a job and dropped when the job is taken up again; an ended receipt from an earlier gateway gets none.
  if(!terminalStatuses.includes(job.status))delete job.finishedAtMs;else if(receiptIndex.get(target)?.status!==job.status)job.finishedAtMs=now();
  const body=JSON.stringify(job)+'\n',row=indexRow(job);await fileOperation(target,async()=>{const staged=target+'.'+randomUUID()+'.tmp';try{await writeFile(staged,body,{mode:0o600});await rename(staged,target);indexReceipt(target,row);}finally{await rm(staged,{force:true});}});}
 /** Visit receipts in directory order; reads run 64 at a time, so startup never holds every parsed receipt. */
 async function scanReceipts(visit){
  const targets=(await readdir(jobs)).filter(name=>name.endsWith('.json')).map(name=>join(jobs,name));
  for(let offset=0;offset<targets.length;offset+=64){
   const batch=targets.slice(offset,offset+64),results=await Promise.allSettled(batch.map(readTarget));
   for(let item=0;item<batch.length;item++){if(results[item].status==='rejected')throw results[item].reason;if(results[item].value)visit(batch[item],results[item].value);}
  }
 }
 /**
  * Return the index rows that reserve(), eligibleForDispatch() and dispatchReady() can count: rows from `today` or a waiting job's day,
  * unsettled rows, and rows whose submission time is inside the longest rolling window plus one day of clock-step margin.
  * Every other row fails each of their daily, rolling-window and load filters, so leaving it out changes no decision.
  */
 function ledger(today){
  const days=new Set(waiting.map(job=>job.day)),start=now()-longestRollingWindowMs-86400000,result=[];if(today)days.add(today);
  for(const row of receiptIndex.values())if(days.has(row.day)||unsettledStatuses.includes(row.status)||longestRollingWindowMs&&(row.submittedAtMs??row.reservedAtMs??row.objectStagedAt)>start)result.push(row);
  return result;
 }
 async function reserve(job,existing){
  const prior=reservationTail;
  const pending=(async()=>{
   await prior;if(workerFailure||closing)throw fail(503,'ASR job storage is unavailable');
   const today=new Date(now()).toISOString().slice(0,10),all=ledger(today);
   const billed=all.filter(entry=>entry.day===today&&!(entry.id===job.id&&entry.account===job.account)&&(entry.status!=='failed'||entry.submittedAtMs!==undefined));
   const accountJobs=billed.filter(entry=>entry.account===job.account),seconds=entries=>entries.reduce((sum,entry)=>sum+entry.duration,0);
   // The days counted above are UTC days, so the limit opens again at the next UTC midnight.
   const dayFull=(scope,unit,used,limit)=>Object.assign(fail(429,'Daily cloud transcription limit reached','daily_quota',Math.max(1,Math.ceil((Date.parse(today)+86400000-now())/1000))),{quota:{scope,unit,used:Math.ceil(used),limit}});
   if(accountJobs.length>=maxDailyJobs)throw dayFull('account','jobs',accountJobs.length,maxDailyJobs);
   if(seconds(accountJobs)+job.duration>maxDailySeconds)throw dayFull('account','audio_seconds',seconds(accountJobs),maxDailySeconds);
   const candidates=existing?[resourceOf(existing)]:[...resources.values()].filter(row=>row.serviceVersion===job.serviceVersion);
   let eligible=candidates.filter(resource=>{
    const group=groups.get(resource.quotaGroup),groupJobs=billed.filter(entry=>resourceOf(entry).quotaGroup===group.id);
    return (group.maxDailyJobs===undefined||groupJobs.length<group.maxDailyJobs)&&(group.maxDailySeconds===undefined||groupJobs.reduce((sum,entry)=>sum+entry.duration,0)+job.duration<=group.maxDailySeconds);
   });
   if(!eligible.length){
    // Every application that could take the job has used up its group's day; report the first one's.
    const group=groups.get(candidates[0].quotaGroup),groupJobs=billed.filter(entry=>resourceOf(entry).quotaGroup===group.id);
    throw group.maxDailyJobs!==undefined&&groupJobs.length>=group.maxDailyJobs?dayFull('service','jobs',groupJobs.length,group.maxDailyJobs):dayFull('service','audio_seconds',seconds(groupJobs),group.maxDailySeconds);
   }
   const retryAfter=[];
   eligible=eligible.filter(resource=>{
    const group=groups.get(resource.quotaGroup);if(group.rollingAudioWindowSeconds===undefined)return true;
    const start=now()-group.rollingAudioWindowSeconds*1000;
    const recent=all.filter(entry=>(entry.status!=='failed'||entry.submittedAtMs!==undefined)&&!(entry.id===job.id&&entry.account===job.account)&&resourceOf(entry).quotaGroup===group.id&&(entry.status==='queued'||(entry.submittedAtMs??entry.reservedAtMs??entry.objectStagedAt)>start));
    if(recent.reduce((sum,entry)=>sum+entry.duration,0)+job.duration<=group.maxRollingAudioSeconds)return true;
    const oldest=Math.min(...recent.map(entry=>entry.submittedAtMs??entry.reservedAtMs??entry.objectStagedAt).filter(Number.isFinite));
    retryAfter.push(Number.isFinite(oldest)?Math.max(1,Math.ceil((oldest+group.rollingAudioWindowSeconds*1000-now())/1000)):group.rollingAudioWindowSeconds);return false;
   });
   if(!eligible.length)throw fail(429,'Provider audio submission window is full','provider_rate',Math.min(...retryAfter));
   const load=resource=>all.filter(entry=>['queued','preparing','submitting','processing','uncertain'].includes(entry.status)&&resourceOf(entry).appId===resource.appId&&resourceOf(entry).resourceId===resource.resourceId).length/resource.maxConcurrentJobs;
   eligible.sort((a,b)=>Number(available(b))-Number(available(a))||load(a)-load(b));const resource=eligible[0];
   const canRun=available(resource)&&!waiting.some(entry=>entry.account===job.account&&eligibleForDispatch(entry,all).length>0);
   if(!canRun&&waiting.length>=maxQueuedJobs)throw queueFull('waiting_capacity');
   Object.assign(job,{poolId:resource.poolId,appId:resource.appId,quotaGroup:resource.quotaGroup,serviceVersion:resource.serviceVersion,resourceId:resource.resourceId});
   job.day=today;job.reservedAtMs=now();
   job.objectStagedAt=now();job.status='queued';
   await save(job.account,job.id,job);
   // Queue publication shares the quota reservation lock, so competing uploads cannot overfill it.
   waiting.push(job);await dispatchReady(all.filter(entry=>jobKey(entry)!==jobKey(job)).concat(job));
   return resourceOf(job);
  })();
  // A rejected reservation releases the shared billing lock without hiding its caller's error.
  reservationTail=pending.then(()=>{},()=>{});return await pending;
 }
 async function stage(req,file,expectedHash){const hash=createHash('sha256');let size=0;
  const limit=new Transform({transform(chunk,_encoding,callback){size+=chunk.length;if(size>maxAudioBytes){callback(fail(413,'Audio exceeds the gateway limit'));return;}hash.update(chunk);callback(null,chunk);}});
  try{await pipeline(req,limit,createWriteStream(file,{flags:'wx',mode:0o600}));}catch(error){await rm(file,{force:true});throw error;}
  if(size===0||hash.digest('hex')!==expectedHash){await rm(file,{force:true});throw fail(422,'Audio is empty or its digest changed');}
 }
 async function cleanup(job,account,key){try{if(job.providerKind!=='flash')await storage.remove(storage.key(job.taskId,job.audioFormat));await rm(audioPath(account,key),{force:true});job.cleanupPending=false;await save(account,key,job);}catch{job.cleanupPending=true;await save(account,key,job);}}
 /** Report whether expire() owes this receipt a change now; the two conditions in its locked body must stay identical to these. */
 function expiryWanted(current,key){
  const expired=Number.isFinite(current.objectStagedAt)&&now()-current.objectStagedAt>=retentionSeconds*1000;
  if(waiting.some(entry=>jobKey(entry)===key))return expired&&current.status==='queued'&&current.submittedAtMs===undefined;
  return Boolean(current.cleanupPending||expired&&!current.retentionExpired&&!terminalStatuses.includes(current.status));
 }
 async function expire(job){
  const key=jobKey(job);if(expiring.has(key)){await expiring.get(key);return;}if(closing)return;
  const operation=(async()=>{
   let cleanupJob;
   // Only the durable queue transition shares admission's lock; object deletion owns this key alone.
   const pending=reservationTail.then(async()=>{
    if(active.has(key)||workers.has(key))return;
    const current=await read(job.account,job.id);
    // The sweep works from the index, so the receipt file may have been removed since startup; nothing is left to expire.
    if(!current)return;
    const expired=Number.isFinite(current.objectStagedAt)&&now()-current.objectStagedAt>=retentionSeconds*1000;
    const index=waiting.findIndex(entry=>jobKey(entry)===key);
    if(index>=0){
     if(!expired||current.status!=='queued'||current.submittedAtMs!==undefined)return;
     cleanupJob={...current,status:'failed',retentionExpired:true,cleanupPending:true};
     await save(cleanupJob.account,cleanupJob.id,cleanupJob);waiting.splice(index,1);
     await dispatchReady(ledger());return;
    }
    if(current.cleanupPending||expired&&!current.retentionExpired&&!['complete','silent','failed'].includes(current.status)){
     cleanupJob={...current,cleanupPending:true,...expired?{retentionExpired:true}:{}};
     await save(cleanupJob.account,cleanupJob.id,cleanupJob);
    }
   });
   reservationTail=pending.catch(error=>{workerFailure=error;});await pending;
   if(cleanupJob)await cleanup(cleanupJob,cleanupJob.account,cleanupJob.id);
  })();
  expiring.set(key,operation);
  try{await operation;}catch(error){workerFailure=error;throw error;}finally{expiring.delete(key);}
 }
 /** Mark a submitted receipt with no live worker as uncertain once the processing bound passes; its task ID and receipt stay. */
 async function timeOutProcessing(row){
  const key=jobKey(row);if(closing||busy(key))return;
  const operation=(async()=>{
   const pending=reservationTail.then(async()=>{
    if(active.has(key)||busy(key))return;
    const current=await read(row.account,row.id);
    if(current?.status!=='processing'||current.processingTimedOutAtMs!==undefined)return;
    if(!Number.isFinite(current.submittedAtMs)||now()-current.submittedAtMs<maxProcessingSeconds*1000)return;
    await save(current.account,current.id,{...current,status:'uncertain',processingTimedOutAtMs:now()});
   });
   reservationTail=pending.catch(error=>{workerFailure=error;});await pending;
  })();
  try{await operation;}catch(error){workerFailure=error;throw error;}
 }
 async function poll(job,account,key){let result;
  try{result=await resourceOf(job).provider.query(job.taskId);}catch(error){
   job.status='uncertain';delete job.providerQueued;recordProviderFailure(job,error);delete job.terminalQuery;
   const count=Math.min((job.queryRetry?.count??0)+1,32),blocked=error instanceof AsrProviderError&&(error.quotaType?.endsWith('_lifetime')||[401,403].includes(error.httpStatus));
   const wait=Math.max(blocked?queryBlockedRetryMs:Math.min(queryBackoffMaxMs,pollIntervalMs*2**(count-1)),error instanceof AsrProviderError?(error.retryAfterSeconds??0)*1000:0);
   job.queryRetry={count,nextAttemptAtMs:now()+wait};
   rememberQueryCooldown(job);
   await save(account,key,job);return publicJob(job);
  }
  delete job.queryRetry;
  if(result.status==='failed'&&isTerminalAsrQueryCode(result.providerCode)){
   const count=job.terminalQuery?.code===result.providerCode?job.terminalQuery.count+1:1;
   job.terminalQuery={code:result.providerCode,count};job.failureCode='provider_rejected';
   const previous=job.providerFailure;
   job.providerFailure={code:job.failureCode,operation:'query',reason:'response',providerCode:result.providerCode,...streak(previous,now()),
    ...result.providerMessage?{providerMessage:result.providerMessage}:{},...result.providerRequestId?{providerRequestId:result.providerRequestId}:{}};
   logFailure(job,previous);
   job.status=count>=terminalQueryConfirmations?'failed':'uncertain';
   await save(account,key,job);if(job.status==='failed')await cleanup(job,account,key);return publicJob(job);
  }
  delete job.terminalQuery;
  if(result.status==='processing'){if(job.processingTimedOutAtMs===undefined)job.status='processing';job.providerQueued=result.queued===true;delete job.failureCode;delete job.providerFailure;await save(account,key,job);return publicJob(job);}
  if(result.status==='silent'){job.status='silent';delete job.failureCode;delete job.providerFailure;await save(account,key,job);settled(account,job);await cleanup(job,account,key);return publicJob(job);}
  if(result.status!=='complete'||!Array.isArray(result.segments)||!result.segments.length)throw Error('Invalid ASR provider result');
  job.status='complete';job.segments=result.segments;delete job.failureCode;delete job.providerFailure;await save(account,key,job);settled(account,job);await cleanup(job,account,key);return publicJob(job);
 }
 // A failure streak runs from the first failed provider call after a normal answer, which deletes `providerFailure` and so ends it.
 const streak=(previous,at)=>({attempts:Math.min((previous?.attempts??0)+1,Number.MAX_SAFE_INTEGER),firstFailedAtMs:previous?.firstFailedAtMs??at,lastFailedAtMs:at});
 // One journal line when a job's provider failure changes (another reason, status, code or message), so the repeated queries of a stuck task
 // stay quiet. It names the job and its pool, never the account or a link; `body` is the redacted start of the provider's response.
 function logFailure(job,previous,body){
  const failure=job.providerFailure;
  if(previous&&['reason','httpStatus','providerCode','providerMessage'].every(name=>previous[name]===failure[name]))return;
  console.error([`[muse-asr] job ${job.id} pool ${job.poolId??'default'} ${failure.operation??'provider call'} failed (${failure.reason??'unknown'})`,
   ...failure.httpStatus===undefined?[]:[`http ${failure.httpStatus}`],...failure.providerCode===undefined?[]:[`code ${failure.providerCode}`],
   ...failure.providerRequestId===undefined?[]:[`logid ${failure.providerRequestId}`],...failure.providerMessage===undefined?[]:[`message "${failure.providerMessage}"`],
   ...body?[`body "${body}"`]:[]].join(' '));
 }
 function recordProviderFailure(job,error){
  const previous=job.providerFailure;
  job.failureCode=error instanceof AsrProviderError?error.code:'provider_unavailable';
  job.providerFailure={code:job.failureCode,...streak(previous,now())};
  if(error instanceof AsrProviderError){
   job.providerFailure.operation=error.operation;job.providerFailure.reason=error.reason;
   if(error.httpStatus!==undefined)job.providerFailure.httpStatus=error.httpStatus;
   if(error.providerCode!==undefined)job.providerFailure.providerCode=error.providerCode;
   if(error.quotaType!==undefined)job.providerFailure.quotaType=error.quotaType;
   if(error.providerMessage!==undefined)job.providerFailure.providerMessage=error.providerMessage;
   if(error.providerRequestId!==undefined)job.providerFailure.providerRequestId=error.providerRequestId;
  }
  logFailure(job,previous,error instanceof AsrProviderError?error[PROVIDER_BODY]:undefined);
 }
 async function runFlash(job){
  try{
   if(now()-job.objectStagedAt>=retentionSeconds*1000){job.status='failed';job.retentionExpired=true;await save(job.account,job.id,job);await cleanup(job,job.account,job.id);return;}
   const file=audioPath(job.account,job.id);await stat(file);
   job.status='submitting';job.submittedAtMs=now();await save(job.account,job.id,job);
   const result=await resourceOf(job).provider.recognize({id:job.taskId,file,language:job.language});
   if(result.status!=='silent'&&(result.status!=='complete'||!Array.isArray(result.segments)||!result.segments.length))throw Error('Invalid ASR provider result');
   job.status=result.status;if(result.status==='complete')job.segments=result.segments;
   await save(job.account,job.id,job);
  }catch(error){
   // Once submitting is durable, only the original response can resolve a flash charge.
   job.status=job.status==='queued'?'failed':'uncertain';recordProviderFailure(job,error);await save(job.account,job.id,job);return;
  }
  // Settlement and cleanup errors cannot turn a durable success into uncertain.
  if(job.flashSettlement===1&&job.serviceVersion==='flash'){
   try{
    const rate=asrRate('flash');
    if(rate!==null){
     if(!(Number.isFinite(job.duration)&&job.duration>0&&Number.isFinite(rate)&&rate>0))throw Error('Invalid flash price');
     await onSettled?.(job.account,{id:job.id,duration:job.duration,serviceVersion:'flash',status:job.status,flashSettlement:1});
     if(!flashConfirmed(job,rate))throw Error('Missing flash charge');
    }
   }catch{console.error('MUSE ASR settlement unconfirmed',job.id);}
  }
  await cleanup(job,job.account,job.id);
 }
 // Measure the provider cadence after the durable receipt is ready.
 async function rateProvider(resource,operation,prepare){
  const group=groups.get(resource.quotaGroup),key=group.id+'\0'+operation,prior=rateTails.get(key)??Promise.resolve();
  const pending=(async()=>{
   await prior;
   while(!closing){
    if(operation==='query'&&(queryAppCooldownUntil.get(applicationService(resource))??0)>now())return false;
    const wait=Math.max(0,(nextRequestAt.get(key)??0)-performance.now(),operation==='query'?(queryGroupCooldownUntil.get(group.id)??0)-now():0);
    if(!wait)break;
    await delay(wait,undefined,{signal:shutdown.signal});
   }
   if(closing)return false;
   if(prepare)await prepare();
   nextRequestAt.set(key,performance.now()+1000/group[operation==='submit'?'submitQps':'queryQps']);
   return true;
  })();
  const tail=pending.then(()=>{},()=>{});rateTails.set(key,tail);
  try{return await pending;}finally{if(rateTails.get(key)===tail)rateTails.delete(key);}
 }
 async function runStandard(job){
  const resource=resourceOf(job),file=audioPath(job.account,job.id);
  if(job.status==='queued'){
   let step='storage-preflight';
   try{
    if(now()-job.objectStagedAt>=retentionSeconds*1000){job.status='failed';job.retentionExpired=true;await save(job.account,job.id,job);await cleanup(job,job.account,job.id);return;}
    await stat(file);await storage.assertPrivateBeforeUpload();step='upload';
    const object=storage.key(job.taskId,job.audioFormat);await storage.upload(file,object);step='storage-verification';
    const url=await storage.signedReadUrl(object);await storage.assertPrivateAndReadable(object,url);
    const ready=await rateProvider(resource,'submit',async()=>{
     job.status='submitting';job.submittedAtMs=now();await save(job.account,job.id,job);
    });
    if(!ready)return;
    try{await resource.provider.submit({id:job.taskId,url,language:job.language,format:job.audioFormat,purpose:job.purpose,durationSeconds:job.duration});job.status='processing';}
    catch(error){job.status='uncertain';recordProviderFailure(job,error);}
    await save(job.account,job.id,job);await rm(file,{force:true});
   }catch(error){
    if(closing)return;
    if(job.status==='queued'){job.status='failed';job.failureStage=step;job.failureCode='storage_unavailable';await save(job.account,job.id,job);await cleanup(job,job.account,job.id);return;}
    throw error;
   }
  }
  // Both accepted and unknown submissions retain their slot and query their original task.
  while(!closing&&!['complete','silent','failed'].includes(job.status)){
   try{
    while(!closing){const wait=Math.max(job.queryRetry?.nextAttemptAtMs??0,queryAppCooldownUntil.get(applicationService(resource))??0)-now();if(wait<=0)break;await delay(wait,undefined,{signal:shutdown.signal});}
    if(!await rateProvider(resource,'query'))continue;
   }catch(error){if(closing)return;throw error;}
   if(closing)return;
   await poll(job,job.account,job.id);
   if(['complete','silent','failed'].includes(job.status))return;
   // The provider may have accepted and billed a task that never reports progress. The receipt keeps its ID, reports an
   // unknown outcome instead of normal progress, and this worker keeps querying the original task.
   if(job.status==='processing'&&job.processingTimedOutAtMs===undefined&&job.submittedAtMs!==undefined&&now()-job.submittedAtMs>=maxProcessingSeconds*1000){
    job.status='uncertain';job.processingTimedOutAtMs=now();await save(job.account,job.id,job);
   }
   if(!job.retentionExpired&&now()-job.objectStagedAt>=retentionSeconds*1000){job.retentionExpired=true;await cleanup(job,job.account,job.id);}
   try{await delay(pollIntervalMs,undefined,{signal:shutdown.signal});}catch(error){if(closing)return;throw error;}
  }
 }
 function available(resource){
  if(workers.size>=maxConcurrentJobs)return false;
  let count=0,appCount=0,groupCount=0;
  for(const item of workers.values()){
   if(item.resource.poolId===resource.poolId)count++;
   if(item.resource.appId===resource.appId&&item.resource.resourceId===resource.resourceId)appCount++;
   if(item.resource.quotaGroup===resource.quotaGroup)groupCount++;
  }
  return count<resource.maxConcurrentJobs&&appCount<resource.maxConcurrentJobs&&groupCount<groups.get(resource.quotaGroup).maxConcurrentJobs;
 }
 function eligibleForDispatch(job,all){
  if(job.status!=='queued'||job.submittedAtMs!==undefined)return available(resourceOf(job))?[resourceOf(job)]:[];
  const billed=all.filter(entry=>jobKey(entry)!==jobKey(job)&&(entry.status!=='failed'||entry.submittedAtMs!==undefined));
  const eligible=[...resources.values()].filter(resource=>resource.serviceVersion===job.serviceVersion&&available(resource)).filter(resource=>{
   const group=groups.get(resource.quotaGroup),owned=billed.filter(entry=>resourceOf(entry).quotaGroup===group.id),daily=owned.filter(entry=>entry.day===job.day);
   if(group.maxDailyJobs!==undefined&&daily.length>=group.maxDailyJobs||group.maxDailySeconds!==undefined&&daily.reduce((sum,entry)=>sum+entry.duration,0)+job.duration>group.maxDailySeconds)return false;
   if(group.rollingAudioWindowSeconds===undefined)return true;
   const start=now()-group.rollingAudioWindowSeconds*1000,recent=owned.filter(entry=>entry.status==='queued'||(entry.submittedAtMs??entry.reservedAtMs??entry.objectStagedAt)>start);
   return recent.reduce((sum,entry)=>sum+entry.duration,0)+job.duration<=group.maxRollingAudioSeconds;
  });
  const occupied=resource=>[...workers.values()].filter(item=>item.resource.appId===resource.appId&&item.resource.resourceId===resource.resourceId).length/resource.maxConcurrentJobs;
  return eligible.sort((a,b)=>occupied(a)-occupied(b)||Number(b.poolId===job.poolId)-Number(a.poolId===job.poolId));
 }
 async function dispatchReady(all){
  if(workerFailure||closing||!started)return;
  while(waiting.length&&workers.size<maxConcurrentJobs){
   const accounts=[...new Set(waiting.map(job=>job.account))],last=accounts.indexOf(lastAccount);
   if(last>=0)accounts.push(...accounts.splice(0,last+1));
   let index=-1,resource;
   for(const account of accounts){
    for(let candidate=0;candidate<waiting.length;candidate++){
     const job=waiting[candidate];if(job.account!==account)continue;
     const selected=eligibleForDispatch(job,all)[0];if(selected){index=candidate;resource=selected;break;}
    }
    if(index>=0)break;
   }
   if(index<0)return;
   const job=waiting[index],key=jobKey(job);
   if(resource.poolId!==job.poolId){Object.assign(job,{poolId:resource.poolId,appId:resource.appId,quotaGroup:resource.quotaGroup,resourceId:resource.resourceId});await save(job.account,job.id,job);const receipt=all.findIndex(entry=>jobKey(entry)===key);if(receipt>=0)all[receipt]=job;}
   if(closing)return;
   waiting.splice(index,1);lastAccount=job.account;
   const promise=(resource.serviceVersion==='flash'?runFlash(job):runStandard(job)).catch(error=>{workerFailure=error;}).finally(()=>{workers.delete(key);dispatch();});
   workers.set(key,{promise,resource,job});
  }
 }
 function dispatch(){
  const pending=reservationTail.then(async()=>{if(!closing&&waiting.length)await dispatchReady(ledger());});
  reservationTail=pending.catch(error=>{workerFailure=error;});
  return pending;
 }
 const initialized=(async()=>{
  await mkdir(jobs,{recursive:true,mode:0o700});await mkdir(audio,{recursive:true,mode:0o700});
  // One pass builds the index; a full receipt stays in memory only while recovery may queue or rewrite it.
  const recovering=[],migrating=[];let legacyCount=0,invalid;
  await scanReceipts((target,job)=>{
   indexReceipt(target,indexRow(job));
   const legacy=job.poolId===undefined&&job.appId===undefined&&job.quotaGroup===undefined,recover=['queued','submitting','processing','uncertain'].includes(job.status);
   if(legacy)legacyCount++;
   // The legacy-application error outranks the first invalid receipt, so validation failures wait for the whole scan.
   if(!invalid)try{
    resourceOf(job);if(job.providerKind!=='flash'&&(job.storageKind??'tos')!==storageKind)throw Error('ASR receipt storage provider has changed');
    if(job.queryRetry!==undefined){if(!Number.isSafeInteger(job.queryRetry?.count)||job.queryRetry.count<1||job.queryRetry.count>32||!Number.isSafeInteger(job.queryRetry?.nextAttemptAtMs)||job.queryRetry.nextAttemptAtMs<0)throw Error('Invalid ASR query retry receipt');rememberQueryCooldown(job);}
   }catch(error){invalid={error};}
   if(recover)recovering.push(job);
   if(legacy||job.serviceVersion===undefined||job.resourceId===undefined)migrating.push(recover?job:target);
  });
  const legacyResource=resources.get(pool.defaultPoolId);
  if(legacyCount&&(!pool.legacyAppId||pool.legacyAppId!==legacyResource.appId))throw Error('Legacy ASR application must match the retained default resource');
  if(invalid)throw invalid.error;
  for(const item of migrating){
   const job=typeof item==='string'?await readTarget(item):item;if(!job)continue;
   const resource=resourceOf(job);Object.assign(job,{poolId:resource.poolId,appId:resource.appId,quotaGroup:resource.quotaGroup,serviceVersion:resource.serviceVersion,resourceId:resource.resourceId});await save(job.account,job.id,job);
  }
  // Settled receipts match none of these status checks, and resourceOf() already proved that a Flash receipt's resource can recognize.
  for(const job of recovering){
   if(job.status==='queued'&&job.submittedAtMs!==undefined){job.status='uncertain';await save(job.account,job.id,job);}
   if(job.providerKind==='flash'){
    if(typeof resourceOf(job).provider.recognize!=='function')throw Error('Flash receipt recovery requires a flash provider');
    if(job.status==='submitting'||job.status==='processing'){job.status='uncertain';await save(job.account,job.id,job);}
    else if(job.status==='queued')waiting.push(job);
   }else if(['queued','submitting','processing','uncertain'].includes(job.status))waiting.push(job);
  }
  waiting.sort((a,b)=>a.objectStagedAt-b.objectStagedAt);await dispatch();
 })();
 // ready() and requests report initialization errors; suppress an unobserved startup rejection.
 initialized.catch(error=>{void error;});
 return {
  /** Recover unsubmitted work before accepting gateway traffic. */
  async ready(){await initialized;},
  /** Enable dispatch after an external signed-audio endpoint is listening. */
  async start(){await initialized;if(closing)throw fail(503,'ASR job storage is unavailable');started=true;await dispatch();},
  /** Stop admission, settle owned work, and report ledger failures without resubmitting charged tasks. */
  async close(){
   closing=true;shutdown.abort();await initialized;await reservationTail;
   const swept=Promise.allSettled([...sweeps]);
   await Promise.allSettled([...active.values()].map(item=>item.promise).concat([...workers.values()].map(item=>item.promise),[...expiring.values()]));
   const cleanup=await swept;await reservationTail;
   if(workerFailure)throw workerFailure;
   for(const result of cleanup)if(result.status==='rejected')throw result.reason;
  },
  /** Await accepted jobs through completion and report durable-ledger failures. */
  async idle(){await initialized;await reservationTail;while(active.size||workers.size||expiring.size){await Promise.all([...active.values()].map(item=>item.promise).concat([...workers.values()].map(item=>item.promise),[...expiring.values()]));await reservationTail;}if(workerFailure)throw workerFailure;},
  /** Upload verified audio and make at most one billable submit per account/key. `service` picks a configured service version instead of the
   * purpose's route; resending the key with another service is an idempotency conflict. */
  async submit(account,key,expectedHash,language,req,purpose,service,session){
   await initialized;if(workerFailure||closing)throw fail(503,'ASR job storage is unavailable');
   if(!validKey(key)||!(/^[0-9a-f]{64}$/i).test(expectedHash)||!['zh','auto'].includes(language)||purpose!==undefined&&!['subtitles','screenplay'].includes(purpose))throw fail(400,'Invalid ASR request fields','invalid_request');
   if(service!==undefined&&!pool.resources.some(row=>row.serviceVersion===service))throw fail(400,'This transcription service is not enabled on this server','invalid_request');
   const serviceVersion=service??(purpose===undefined?resources.get(pool.defaultPoolId).serviceVersion:pool.routes[purpose]);
   const conflict=job=>job.hash!==expectedHash||job.language!==language||job.purpose!==purpose||service!==undefined&&job.serviceVersion!==undefined&&job.serviceVersion!==service;
   const activeKey=account+'\0'+key;
   if(active.has(activeKey)){
    const running=active.get(activeKey);req.resume();
    if(conflict(running))throw fail(409,'Idempotency key already belongs to different audio or purpose','idempotency_conflict');
    return await running.promise;
   }
   if(expiring.has(activeKey)){req.resume();throw fail(429,'Too many active cloud transcription jobs','upload_busy',2);}
   {
    const existing=await read(account,key);
    if(active.has(activeKey)){
     const running=active.get(activeKey);req.resume();
     if(conflict(running))throw fail(409,'Idempotency key already belongs to different audio or purpose','idempotency_conflict');
     return await running.promise;
    }
    if(expiring.has(activeKey)){req.resume();throw fail(429,'Too many active cloud transcription jobs','upload_busy',2);}
    if(existing&&(!['preparing','failed'].includes(existing.status)||existing.submittedAtMs!==undefined)){
     req.resume();if(conflict(existing))throw fail(409,'Idempotency key already belongs to different audio or purpose','idempotency_conflict');return publicJob(existing);
    }
    if(busy(activeKey)) {req.resume();throw fail(429,'Too many active cloud transcription jobs','upload_busy',2);}
    const occupied=new Set([...active.keys(),...workers.keys(),...waiting.map(jobKey)]).size;
    if(occupied>=maxConcurrentJobs+maxQueuedJobs){req.resume();throw queueFull('occupied_total');}
   }
   const pendingLimit=maxPendingUploadsPerAccount;
   if([...active.values()].filter(item=>item.account===account).length>=pendingLimit){req.resume();throw fail(429,'Too many active cloud transcription jobs','upload_busy',2);}
   const previous=accountTails.get(account)??Promise.resolve();
   const id=key,file=audioPath(account,key);let retainAudio=false,ownsAudio=false;
   const pending=(async()=>{try{
    await previous;
    const existing=await read(account,key);
    if(existing){if(conflict(existing))throw fail(409,'Idempotency key already belongs to different audio or purpose','idempotency_conflict');
     if((!['preparing','failed'].includes(existing.status)||existing.submittedAtMs!==undefined)){req.resume();return publicJob(existing);}}
    const version=existing?resourceOf(existing).serviceVersion:serviceVersion,kind=version==='flash'?'flash':'standard';
    active.get(activeKey).serviceVersion=version;
    await mkdir(jobs,{recursive:true,mode:0o700});await mkdir(audio,{recursive:true,mode:0o700});
    ownsAudio=true;await rm(file,{force:true});
    await stage(req,file,expectedHash);const probed=await probe(file),duration=typeof probed==='number'?probed:probed.duration,audioFormat=typeof probed==='number'?'mp3':probed.format;
    if(duration>maxDurationSeconds||kind==='flash'&&duration>7200)throw fail(413,'Audio exceeds the transcription duration limit');
    if(kind==='flash'&&(await stat(file)).size>100_000_000)throw fail(413,'Audio exceeds the gateway limit');
    const taskHash=digest(account+'\0'+key),taskId=`${taskHash.slice(0,8)}-${taskHash.slice(8,12)}-4${taskHash.slice(13,16)}-8${taskHash.slice(17,20)}-${taskHash.slice(20,32)}`;
    const job={id,taskId,account,hash:expectedHash,language,...purpose?{purpose}:{},duration,audioFormat,day:new Date(now()).toISOString().slice(0,10),providerKind:kind,serviceVersion:version,...kind==='standard'?{storageKind}:{},...typeof session==='string'&&/^[A-Za-z0-9_.:-]{1,64}$/.test(session)?{session}:{},status:'preparing'};
    // Only opt in at first admission. Do not upgrade legacy receipts on resume.
    if(kind==='flash'&&(!existing||existing.flashSettlement===1))job.flashSettlement=1;
    const resource=await reserve(job,existing),activeJob=active.get(activeKey);activeJob.quotaGroup=resource.quotaGroup;
    retainAudio=true;return publicJob({...job,status:workers.has(jobKey(job))?'processing':'queued'});
   }finally{if(ownsAudio&&!retainAudio)await rm(file,{force:true});}
   })();active.set(activeKey,{account,hash:expectedHash,language,purpose,serviceVersion,promise:pending});
   const tail=pending.then(()=>{},()=>{});accountTails.set(account,tail);
   try{return await pending;}finally{active.delete(activeKey);if(accountTails.get(account)===tail)accountTails.delete(account);}
  },
  /** Read an account-owned receipt or active upload; background workers alone query charged tasks. */
  async get(account,key){await initialized;if(!validKey(key))throw fail(400,'Invalid ASR job ID');const job=await read(account,key),owned=account+'\0'+key;
   if(!job){if(active.has(owned))return {id:key,status:'preparing',recovery:{capability:'none',next_action:'wait',automatic_resubmit:false}};throw fail(404,'ASR job not found');}
   if(active.has(owned)||workers.has(owned))return publicJob(job);
   // The receipt just read is the answer unless it owes an expiry change or one is running; only that change queues behind admission.
   if(!expiring.has(owned)&&(closing||!expiryWanted(job,owned)))return publicJob(job);
   await expire(job);
   return publicJob(await read(account,key));
  },
  /** Return an in-memory, task-anonymous operational snapshot without reading or changing receipts. */
  /** The service versions this server can run, with the list price the ledger charges and which purpose each route uses.
   * @returns {{services:{service_version:string, yuan_per_hour:number|null}[], default:string, routes:{subtitles:string, screenplay:string}}} Choices for `submit`'s `service`. */
  services(){
   const versions=[...new Set(pool.resources.map(row=>row.serviceVersion))].sort();
   return {services:versions.map(version=>({service_version:version,yuan_per_hour:asrRate(version)})),default:resources.get(pool.defaultPoolId).serviceVersion,routes:{...pool.routes}};
  },
  diagnostics(){
   const observedAt=now(),occupied=new Set([...active.keys(),...workers.keys(),...waiting.map(jobKey)]);
   const versions=new Map([...new Set([...resources.values()].map(resource=>resource.serviceVersion))].map(serviceVersion=>[serviceVersion,{service_version:serviceVersion,active:0,workers:0,waiting:0,occupied:new Set()}]));
   const quotaGroups=new Map([...groups.values()].map(group=>[group.id,{quota_group:group.id,configured_worker_limit:group.maxConcurrentJobs,active:0,workers:0,waiting:0,occupied:new Set()}]));let unassignedActive=0;
   for(const [key,item]of active){const row=versions.get(item.serviceVersion);row.active++;row.occupied.add(key);if(item.quotaGroup===undefined)unassignedActive++;else{const group=quotaGroups.get(item.quotaGroup);group.active++;group.occupied.add(key);}}
   for(const job of waiting){const key=jobKey(job),resource=resourceOf(job),version=versions.get(resource.serviceVersion),group=quotaGroups.get(resource.quotaGroup);version.waiting++;version.occupied.add(key);group.waiting++;group.occupied.add(key);}
   for(const [key,item]of workers){const version=versions.get(item.resource.serviceVersion),group=quotaGroups.get(item.resource.quotaGroup);version.workers++;version.occupied.add(key);group.workers++;group.occupied.add(key);}
   const unresolved={processing:unresolvedSummary(),uncertain:unresolvedSummary()},standardJobs=new Map();
   for(const job of waiting)if(job.providerKind!=='flash'&&['processing','uncertain'].includes(job.status))standardJobs.set(jobKey(job),job);
   for(const [key,item]of workers)if(item.job.providerKind!=='flash'&&['processing','uncertain'].includes(item.job.status))standardJobs.set(key,item.job);
   for(const job of standardJobs.values()){const summary=unresolved[job.status];summary.count++;summary.age_buckets[ageBucket(job,observedAt)]++;}
   const queueFullCategories=[...queueFullSinceStart.values()].map(row=>({category:row.category,count:row.count,last_seen_seconds_ago:row.lastSeenAt===null?null:Math.max(0,Math.floor((observedAt-row.lastSeenAt)/1000))}));
   return {schema_version:1,occupancy:{active:active.size,workers:workers.size,waiting:waiting.length,occupied_unique:occupied.size,worker_limit:maxConcurrentJobs,waiting_limit:maxQueuedJobs},by_service_version:[...versions.values()].sort((a,b)=>a.service_version.localeCompare(b.service_version)).map(({occupied:keys,...row})=>({...row,occupied_unique:keys.size})),by_quota_group:[...quotaGroups.values()].sort((a,b)=>a.quota_group.localeCompare(b.quota_group)).map(({occupied:keys,...row})=>({...row,occupied_unique:keys.size})),active_unassigned_to_quota_group:unassignedActive,standard_unresolved:unresolved,queue_full_since_start:{observed_window_seconds:Math.max(0,Math.floor((observedAt-startedAt)/1000)),total:queueFullCategories.reduce((sum,row)=>sum+row.count,0),categories:queueFullCategories}};
  },
  /** Copy the in-memory receipt index (receipt path -> frozen indexed fields) for tests and operator checks. */
  [asrReceiptIndex](){return new Map(receiptIndex);},
  /** Remove expired temporary objects while retaining receipts and original task IDs. */
  async sweep(){
   if(closing)return;
   const pending=(async()=>{
    await initialized;
    // Candidates are every row that expiryWanted() could accept whether or not the job is waiting; expire() rereads each receipt first.
    for(const row of [...receiptIndex.values()]){
     const expired=Number.isFinite(row.objectStagedAt)&&now()-row.objectStagedAt>=retentionSeconds*1000;
     // A submitted receipt with no live worker does not report progress again on its own; the processing bound decides its status.
     if(row.status==='processing'&&Number.isFinite(row.submittedAtMs)&&now()-row.submittedAtMs>=maxProcessingSeconds*1000)await timeOutProcessing(row);
     if(row.cleanupPending||expired&&(!row.retentionExpired&&!terminalStatuses.includes(row.status)||row.status==='queued'&&row.submittedAtMs===undefined))await expire(row);
    }
   })();
   sweeps.add(pending);try{await pending;}finally{sweeps.delete(pending);}
  },
 };
}
