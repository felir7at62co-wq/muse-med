/** Generation relay (`/api/muse/gen/*`): images through 剧变 on a named model or the table's default (`muse-image`), Seedance videos and MediaKit upscale/erase on a named model, background jobs with bounded queues and polling, outputs copied into our TOS bucket, signed links and uploads, and the per-person quota stop. Media bytes pass through the gateway for 剧变 b64 images, image references and MediaKit video verification. */
import {createHoldCheck} from './gen-hold-check.mjs';
import {generationObservation,providerObservationPatch} from './generation-observation.mjs';
import {randomBytes,createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {dirname,isAbsolute,join} from 'node:path';
import {readFile} from 'node:fs/promises';
import {openGenStore,codePointPrefix,GEN_STATES,GEN_KINDS} from './gen-store.mjs';
import {createGenPricing,MEDIAKIT_PRICES,mediakitResolutionOf,mediakitUpscaleCoefficient} from './gen-pricing.mjs';
import {modelStats,noStats,STATS_DAYS} from './gen-stats.mjs';
import {creditLabels} from './credit-labels.mjs';
import {MICROS_PER_YUAN} from './credit-store.mjs';
import {createJubianGen,JubianGenError,outcomeUnknown,providerDetails,PORTRAIT_ID} from './jubian-gen.mjs';
import {VideoProjectError} from './video-projects-store.mjs';
import {generationClipTarget,readableVideoProject} from './video-projects-access.mjs';
import {probeMediaKitVideo, mediaKitVideoMismatch} from './mediakit-video-check.mjs';

/** Logical image model: a request without a model gets the first available model of the table's `image.chain` that supports its ratio,
 * count and references, chosen once at submit. No other model is tried when that one fails (owner 12-07: the agent, not the gateway,
 * decides whether to change image models); the failure lists other models with their price per image. */
export const IMAGE_LOGICAL='muse-image';
const VIDEO_LOGICAL='muse-video';
const RATIOS=['1:1','2:3','3:2','3:4','4:3','9:16','16:9','21:9'];
const VIDEO_RESOLUTIONS=['480p','720p','1080p','2k','4k'];
const UPSCALE_RESOLUTIONS=['240p','360p','480p','540p','720p','1080p','2k','4k','6k','8k'];
/** Supplier failures that mark a model `failing` in the model list until it next succeeds. */
const FAILING_KINDS=['upstream_quota','supplier_refused','rate_limited','server_error','unsent','timeout','network'];
const MEDIAKIT_SOURCE_TTL_SEC=6*3600;
const DEFAULT_MEDIAKIT_CONCURRENCY=20;
const MEDIAKIT_MAX_CONCURRENCY=500;
const MEDIAKIT_RETRY_MS=30_000,MEDIAKIT_RETRY_MAX_MS=600_000,POLL_BACKOFF_MAX_MS=120_000;
const MEDIAKIT_VIDEO_MAX_BYTES=5*1024*1024*1024;
const IMAGE_MAX_BYTES=20*1024*1024,VIDEO_MAX_BYTES=2*1024*1024*1024,GEMINI_REF_BYTES=20*1024*1024;
const MIME_EXT={'image/png':'png','image/jpeg':'jpg','image/webp':'webp','video/mp4':'mp4','video/quicktime':'mov'};
const UPLOAD_MIMES={image:['image/png','image/jpeg','image/webp'],video:['video/mp4','video/quicktime']};
const FORBIDDEN='你没有权限看这条生成记录（只有本人、上级、主人和管理员能看）';
const PORTRAIT_FORBIDDEN='没有这个人像，或者你不能用它（只有上传的人和视频项目成员能用）';
const PORTRAIT_MIMES=['image/png','image/jpeg','image/webp'];
// A video reference to a portrait: `portrait:<char_id>`, sent to 剧变 as `portrait://<char_id>`.
const PORTRAIT_REF=/^portrait:(c_[A-Za-z0-9_-]{1,80})$/;
/** What a client shows before a video uses a portrait whose enrolment failed: 剧变 then sends the original image, which moderation may refuse. */
const fallbackText=row=>`这个人像入库没通过${row.fail_reason?`（原因：${row.fail_reason}）`:''}，会改用原图生成，可能被审核拦下；被拦下不扣钱`;
const fallbackEntry=row=>({char_id:row.char_id,...row.fail_reason?{fail_reason:row.fail_reason}:{},text:fallbackText(row)});
/** Most distinct portraits one batch estimate may name; each stale one costs a read from 剧变. */
const ESTIMATE_PORTRAITS=100;
const TEXT={
 clipNotRecorded:'片子记录没写上，这次没有出片，也没有扣钱',
 assetNotRecorded:'资产版本记录没写上，这次没有出图，也没有扣钱',
 jobNotRecorded:'任务记录没写上，这次没有生成，也没有扣钱',
 notConfigured:'生成服务还没配置好',upstream:'供应商暂时不可用，请稍后再试',
 modelUnavailable:'这个模型现在不能用',
 uncertain:'没有收到供应商的明确回答，结果不确定；不会自动重交，以免重复扣费',interrupted:'网关重启，任务还没发给供应商，请重新提交',
 content:'内容没有通过供应商审核，请修改提示词或参考图',rejected:'供应商不接受这次请求的参数',badResponse:'供应商回了结果，但没有成品',
 textReply:'模型这次回了文字、没出图，可以再试一次；没扣钱',
 taskFailed:'供应商生成失败',storage:'成品没能存进对象存储，请联系管理员',
 storageLost:'成品生成好了，但几次都没能存进对象存储，没有拿到文件；这笔费用已经记下，管理员会按供应商实收核对退款',
 videoStorageLost:'供应商报告任务完成，但成品传输或存储失败；请核对原单及费用。',refMissing:'参考文件读不到（还没上传完成或已删除）',
 mediaQueueExpired:'火山处理队列长时间没有空位，本次尚未提交，可稍后再试',
 mediaUnverified:'无法读取原片或成片的视频流来核对时长和帧数，请联系管理员',
 mediaDuration:'成片的视频流时长与原片不符，请联系管理员核对',
 mediaFrames:'成片的视频帧数与原片不符，请联系管理员核对',
 deadline:'供应商长时间没有结果，结果不确定',lost:'供应商查不到这个任务，结果不确定',restarting:'网关正在重启，请稍后再试',busy:'生成任务太多，请稍后再试',
};
const CLIP_ADMISSION_FAILED=Object.freeze({status:'failed',error_kind:'interrupted',error_text:TEXT.clipNotRecorded,cost_fen:0,cost_state:'exact',cost_basis:'没有出结果，没有扣费'});
const GEN_ADMISSION_FAILED=Object.freeze({...CLIP_ADMISSION_FAILED,error_text:TEXT.jobNotRecorded});
const ASSET_ADMISSION_FAILED=Object.freeze({...CLIP_ADMISSION_FAILED,error_text:TEXT.assetNotRecorded});
/** Optional record label: what an output is for (the console groups project pages by it). */
const PURPOSES=Object.freeze(['asset','shot','poster','other']);
/** What a failed named-image job stored before 12-06; read back as TEXT.modelUnavailable, since those jobs kept no reason. */
const OLD_EXPLICIT_IMAGE=`这个模型的供应商暂时不可用；用 ${IMAGE_LOGICAL} 会自动换其他渠道`;
const WHY={upstream_quota:'余额或额度不足',supplier_refused:'供应商拒绝了这个模型',rate_limited:'请求太多',server_error:'供应商出错',unsent:'连不上供应商',not_configured:'没有配置钥匙'};

/** Image resolutions a request may name; one that names none gets 1K. */
const IMAGE_RESOLUTIONS=['1K','2K','4K'];
/** GPT image sizes beyond the built-in 1K 1:1 and 2:3, as 剧变's image catalogue listed them for its gpt-image rows (12-05). Each one is
 * offered only while 剧变's catalogue (gen-image-catalog.mjs) lists that ratio and resolution for a model whose id starts with
 * `catalogPrefix`, at the width and height it lists; the sizes here are what `/models` shows while it does not. */
const GPT_SPECS=Object.freeze([{ratio:'3:2',resolution:'1K',size:'1536x1024'},{ratio:'9:16',resolution:'1K',size:'1152x2048'},{ratio:'16:9',resolution:'1K',size:'2048x1152'},
 {ratio:'1:1',resolution:'2K',size:'2048x2048'},{ratio:'9:16',resolution:'2K',size:'1440x2560'},{ratio:'16:9',resolution:'2K',size:'2560x1440'},
 {ratio:'9:16',resolution:'4K',size:'2160x3840'},{ratio:'16:9',resolution:'4K',size:'3840x2160'}]);
const GPT=Object.freeze({protocol:'openai',ratios:['1:1','2:3'],counts:[1,2,3,4],sizes:{'1:1':'1024x1024','2:3':'1024x1536'},maxRefs:8,catalogPrefix:'gpt-image',specs:GPT_SPECS});
/** Per-image usage a GPT image quote assumes by aspect ratio (settlement uses the usage 剧变 reports), with about 14% above the measured
 * output so a quote stays at or above the charge. gpt-image-2.6-sunburst output 1056 tokens at 1024×1024 and 1584 at 1024×1536 (12-07),
 * OpenAI's medium-quality counts; the sunburst and flare models without a measured charge are quoted with these counts. gpt-image-2-high keeps
 * the high-quality counts (4160 and 6240). */
const GPT_QUOTE=Object.freeze({input:300,output:Object.freeze({'1:1':1200,'2:3':1800}),perRef:1100});
const GPT_HIGH_QUOTE=Object.freeze({input:300,output:Object.freeze({'1:1':4200,'2:3':6300}),perRef:1100});
const GEMINI=Object.freeze({protocol:'gemini',ratios:['1:1','2:3','3:4','9:16','16:9','21:9'],counts:[1],maxRefs:8});
/** Aspect ratio of a video submit or estimate item that names none. */
const VIDEO_DEFAULT_RATIO='9:16';
/** Resolution of a video submit or estimate item that names none (owner 12-07: 480p is cheap and the common choice); `/models` prices videos at it. */
const VIDEO_DEFAULT_RESOLUTION='480p';
const VIDEO_DEFAULT_DURATION=5,VIDEO_PROMPT_MAX=8000,VIDEO_FIRST_FRAME_EXCLUDES_REFS=true;
const SEEDANCE=Object.freeze({ratios:['9:16','16:9','4:3','3:4','1:1','21:9'],durations:[4,5,6,7,8,9,10,11,12,13,14,15],audio:true,maxImages:9});
/** Request capabilities of this gateway's Seedance adapter, alongside its per-model limits.
 * @param {{maxImages:number,audio:boolean}} entry Validated model entry.
 * @returns {object} Request limits, adapter modes and fallback values; choices still require the model's table.
 */
export function videoCapabilities(entry){
 return {prompt_max_chars:VIDEO_PROMPT_MAX,reference_images:{max_count:entry.maxImages,upload_mime_types:[...UPLOAD_MIMES.image],upload_max_bytes:IMAGE_MAX_BYTES},
  first_frame:true,first_frame_excludes_refs:VIDEO_FIRST_FRAME_EXCLUDES_REFS,last_frame:false,reference_video:false,reference_audio:false,output_count:1,
  audio:{available:entry.audio,can_disable:true,default:entry.audio},
  defaults:{duration_sec:VIDEO_DEFAULT_DURATION,resolution:VIDEO_DEFAULT_RESOLUTION,ratio:VIDEO_DEFAULT_RATIO}};
}
/** Default model table (owner decisions 11-27): the image default order and optional ids, named video models, MediaKit resolutions. `fenPerImage` is what 剧变
 * charged per image, for models missing from 剧变's price list or charged other than by it: on 12-05 剧变 charged gpt-image-2.5-flare ¥0.20 per
 * image whatever its tokens (four images with 229–515 output tokens), gemini-3.1-flash-lite-image ¥0.3999 (four images) and gemini-3.1-flash-image
 * ¥0.0807–0.0811 (two images); on 12-07 剧变 charged gpt-image-2.6-sunburst ¥0.20 per image too (three images, 1:1, 2:3 and an edit, settled
 * more than an hour after each call). The `quality` sentences are the owner's (12-07); gpt-image's second half says it makes each listed
 * ratio directly (owner 12-07: no cropping). */
const QUALITY=Object.freeze({gptImage:'首选，平时就用它；要哪个比例就直接出那个比例，能出哪些看 specs，不用裁',otherImage:'gpt-image 做不了时再用',
 seedance25:'现在效果最好，不管什么画风基本都用它',seedance20:'老模型，已被 2.5 淘汰；只在用户特别要省预算，或者要 2.0 的画风时用；有观众反映 2.0 的 3D 画风更好',
 fast:'不稳定',resolutions:'480p 便宜，是常用的'});
export const DEFAULT_GEN_MODELS=Object.freeze({
 quotaPerYuan:500000,
 image:{chain:['gpt-image-2.6-sunburst','gpt-image-2.5-sunburst','gpt-image-2.5-flare','gpt-image-2-high','gemini-3.1-flash-image'],
  models:[{id:'gpt-image-2.6-sunburst',...GPT,fenPerImage:20,quality:QUALITY.gptImage},{id:'gpt-image-2.5-sunburst',...GPT,quoteTokens:GPT_QUOTE,quality:QUALITY.gptImage},
   {id:'gpt-image-2.5-flare',...GPT,fenPerImage:20,quality:QUALITY.gptImage},{id:'gpt-image-2-high',...GPT,priceAs:'gpt-image-2',quoteTokens:GPT_HIGH_QUOTE,quality:QUALITY.gptImage},
   {id:'gpt-image-2.6-flare',...GPT,quoteTokens:GPT_QUOTE,quality:QUALITY.gptImage},
   {id:'gemini-3.1-flash-image',...GEMINI,imageSize:'1K',fenPerImage:9,quality:QUALITY.otherImage},{id:'gemini-3-pro-image',...GEMINI,imageSize:'1K',fenPerImage:18,quality:QUALITY.otherImage},
   {id:'gemini-2.5-flash-image',...GEMINI,fenPerImage:12,quality:QUALITY.otherImage},{id:'gemini-3.1-flash-lite-image',...GEMINI,imageSize:'1K',fenPerImage:40,quality:QUALITY.otherImage}]},
 video:{resolutionNote:QUALITY.resolutions,
  models:[{id:'doubao-seedance-2-0-260128',...SEEDANCE,resolutions:['480p','720p','1080p'],quality:QUALITY.seedance20},{id:'doubao-seedance-2-5-260628',...SEEDANCE,resolutions:['480p','720p','1080p'],quality:QUALITY.seedance25},
  {id:'doubao-seedance-2-0-fast-260128',...SEEDANCE,resolutions:['480p','720p'],quality:QUALITY.fast},{id:'doubao-seedance-2-5-flash-261115',...SEEDANCE,resolutions:['480p','720p'],quality:QUALITY.fast}]},
 upscale:{resolutions:['720p','1080p','2k','4k']},
});

/** Log suffix for a supplier failure: HTTP status and the provider's short error code, never message text. */
const failureDetail=error=>{const status=Number.isSafeInteger(error?.status)?' HTTP '+error.status:'',code=typeof error?.code==='string'?error.code.replace(/[^A-Za-z0-9_.-]/g,'').slice(0,60):'';return status+(code?' '+code:'');};
const VIDEO_DIAG=Object.freeze({content_rejected:'VIDEO_CONTENT_REJECTED',rejected:'VIDEO_PROVIDER_REJECTED',upstream_quota:'VIDEO_BALANCE_OR_QUOTA',
 supplier_refused:'VIDEO_ACCESS_OR_CHANNEL',rate_limited:'VIDEO_RATE_LIMIT',unsent:'VIDEO_NOT_SENT',timeout:'VIDEO_TIMEOUT',network:'VIDEO_NETWORK',aborted:'VIDEO_INTERRUPTED',
 bad_response:'VIDEO_BAD_RESPONSE',server_error:'VIDEO_PROVIDER_ERROR',source_failed:'VIDEO_INPUT_UNAVAILABLE',not_configured:'VIDEO_NOT_CONFIGURED',
 task_failed:'VIDEO_PROVIDER_FAILED',output_unavailable:'VIDEO_OUTPUT_MISSING',storage_failed:'VIDEO_OUTPUT_STORAGE',deadline:'VIDEO_STATUS_TIMEOUT',lost:'VIDEO_TASK_NOT_FOUND'});
const DIAG_STAGES=new Set(['supplier_submit','supplier_status','output_storage','unknown']);
const DIAG_ADMISSIONS=new Set(['not_sent','refused','accepted','unknown']);
const DIAG_EVIDENCE=new Set(['transport','supplier_http','supplier_status','gateway_storage','stored_job']);
/** A bounded diagnostic, never the provider's message or body. */
function videoDiagnostic(kind,{stage='unknown',admission='unknown',evidence='stored_job',status,details={}}={}){
 const safe=providerDetails({error:{code:details.code,param:details.parameter,retryable:details.retryable,retry_after_seconds:details.retryAfter}});
 const code=kind==='rejected'&&['InvalidParameter','InvalidParameterValue'].includes(safe.code)?'VIDEO_INVALID_PARAMETER':VIDEO_DIAG[kind]??'VIDEO_UNKNOWN';
 return {code,stage:DIAG_STAGES.has(stage)?stage:'unknown',admission:DIAG_ADMISSIONS.has(admission)?admission:'unknown',
  evidence:DIAG_EVIDENCE.has(evidence)?evidence:'stored_job',http_status:Number.isSafeInteger(status)&&status>=100&&status<=599?status:null,
  provider_code:safe.code??null,parameter:safe.parameter??null,retryable:safe.retryable??null,retry_after_seconds:safe.retryAfter??null,
  supplier_usage_tokens:Number.isSafeInteger(details.usageTokens)&&details.usageTokens>=0?details.usageTokens:null};
}
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const MODEL_ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const ints=(list,min,max)=>Array.isArray(list)&&list.length>0&&list.length<=64&&list.every(n=>Number.isSafeInteger(n)&&n>=min&&n<=max)&&new Set(list).size===list.length;
const subset=(list,allowed)=>Array.isArray(list)&&list.length>0&&list.every(item=>allowed.includes(item))&&new Set(list).size===list.length;

const UNAVAILABLE_REASON=/^[^,=\x00-\x1f\x7f]+$/u;
const validText=text=>typeof text==='string'&&text.trim()===text&&UNAVAILABLE_REASON.test(text)&&[...text].length<=100;
const validUnavailable=value=>plain(value)&&Object.keys(value).every(key=>key==='reason')&&validText(value.reason);
/** A model's `quality`: one sentence on how its output compares with the other models (owner 12-07: the agent chooses with it), 1–200
 * characters without control characters or surrounding spaces. */
const validQuality=text=>typeof text==='string'&&text.trim()===text&&text.length>0&&!/[\x00-\x1f\x7f]/.test(text)&&[...text].length<=200;

/** Parse `MUSE_GEN_UNAVAILABLE`: comma-separated `<model id>=<reason>` entries that mark table models unavailable.
 * @param {string|undefined} value Environment value; absent or empty marks nothing.
 * @returns {Map<string,string>} Model id to reason (1–100 characters without `,`, `=` or control characters).
 * @throws {Error} A malformed entry or a repeated id.
 */
export function parseGenUnavailable(value){return parseModelTexts(value,'MUSE_GEN_UNAVAILABLE','reason');}

/** Parse `MUSE_GEN_NOTES`: comma-separated `<model id>=<note>` entries that give table models a note for model pickers.
 * @param {string|undefined} value Environment value; absent or empty gives no notes.
 * @returns {Map<string,string>} Model id to note (1–100 characters without `,`, `=` or control characters).
 * @throws {Error} A malformed entry or a repeated id.
 */
export function parseGenNotes(value){return parseModelTexts(value,'MUSE_GEN_NOTES','note');}

function parseModelTexts(value,name,what){
 const map=new Map();if(value===undefined||value==='')return map;
 for(const entry of value.split(',')){
  const at=entry.indexOf('='),id=entry.slice(0,at),text=entry.slice(at+1);
  if(at<1||!MODEL_ID.test(id)||map.has(id)||!validText(text))throw Error(`Invalid ${name}; use <model id>=<${what}>[,<model id>=<${what}>]`);
  map.set(id,text);
 }
 return map;
}

/** Mark models of a table unavailable, so they are listed with their reason but never run or offered.
 * @param {object} table Model table (not yet validated).
 * @param {Map<string,string>} marks Model id to reason, from `parseGenUnavailable`.
 * @returns {object} Copy of the table with `unavailable: {reason}` on the named image and video models.
 * @throws {Error} A named id that is not in the table.
 */
export function applyGenUnavailable(table,marks){return applyByModel(table,marks,'MUSE_GEN_UNAVAILABLE',(m,reason)=>({...m,unavailable:{reason}}));}

/** Give models of a table a note, listed by `/models` as `note`.
 * @param {object} table Model table (not yet validated).
 * @param {Map<string,string>} notes Model id to note, from `parseGenNotes`.
 * @returns {object} Copy of the table with `note` on the named image and video models.
 * @throws {Error} A named id that is not in the table.
 */
export function applyGenNotes(table,notes){return applyByModel(table,notes,'MUSE_GEN_NOTES',(m,note)=>({...m,note}));}

function applyByModel(table,values,name,apply){
 if(!values.size)return table;
 const ids=new Set([...(table?.image?.models??[]),...(table?.video?.models??[])].map(m=>m?.id));
 for(const id of values.keys())if(!ids.has(id))throw Error(`${name} names ${id}, which is not in the generation model table`);
 const each=list=>list.map(m=>values.has(m.id)?apply(m,values.get(m.id)):m);
 return {...table,image:{...table.image,models:each(table.image.models)},video:{...table.video,models:each(table.video.models)}};
}

/** Validate a model table (the default or `MUSE_GEN_MODELS_FILE`).
 * @param {object} value Table with `image {chain, models}` (`chain`: the order `muse-image` picks its one model from), `video {models}`,
 *   `upscale {resolutions}` and optional `quotaPerYuan`. A table written for the former channel chain may still carry `cooldownMinutes` and
 *   `moveOn`; they are ignored. An image or video model may carry `quality`, a sentence on how its output compares with the others, and
 *   `video` may carry `resolutionNote`, a sentence on choosing a video resolution. An `openai` image model may carry `catalogPrefix` and
 *   `specs` (up to 32 `{ratio, resolution: 1K|2K|4K, size}`, none repeating a 1K ratio of its own `ratios`): sizes it offers only while
 *   剧变's image catalogue lists them for a model whose id starts with `catalogPrefix`.
 * @returns {object} Frozen copy with id maps.
 * @throws {Error} Any malformed or inconsistent entry.
 */
export function validateGenModels(value){
 const bad=what=>{throw Error('Invalid generation model table: '+what);};
 if(!plain(value)||!plain(value.image)||!plain(value.video)||!plain(value.upscale))bad('sections');
 const quotaPerYuan=value.quotaPerYuan??500000;if(!Number.isFinite(quotaPerYuan)||quotaPerYuan<=0)bad('quotaPerYuan');
 const image=new Map(),video=new Map();
 for(const m of Array.isArray(value.image.models)?value.image.models:bad('image models')){
  if(!plain(m)||!MODEL_ID.test(m.id)||m.id===IMAGE_LOGICAL||image.has(m.id)||!['openai','gemini'].includes(m.protocol)||!subset(m.ratios,RATIOS)||!ints(m.counts,1,4)||!Number.isSafeInteger(m.maxRefs)||m.maxRefs<0||m.maxRefs>8)bad('image model');
  if(m.protocol==='openai'&&(!plain(m.sizes)||m.ratios.some(r=>typeof m.sizes[r]!=='string'||!/^\d{2,5}x\d{2,5}$/.test(m.sizes[r]))))bad('image sizes');
  if(m.specs!==undefined||m.catalogPrefix!==undefined){
   const seen=new Set(m.ratios.map(r=>r+'@1K'));
   if(m.protocol!=='openai'||typeof m.catalogPrefix!=='string'||!/^[A-Za-z0-9._-]{1,64}$/.test(m.catalogPrefix)||!Array.isArray(m.specs)||m.specs.length>32)bad('image specs');
   for(const spec of m.specs){
    if(!plain(spec)||Object.keys(spec).some(key=>!['ratio','resolution','size'].includes(key))||!RATIOS.includes(spec.ratio)||!IMAGE_RESOLUTIONS.includes(spec.resolution)
     ||typeof spec.size!=='string'||!/^\d{2,5}x\d{2,5}$/.test(spec.size)||seen.has(spec.ratio+'@'+spec.resolution))bad('image specs');
    seen.add(spec.ratio+'@'+spec.resolution);
   }
  }
  if(m.protocol==='gemini'&&m.counts.some(n=>n!==1))bad('gemini counts');
  if(m.imageSize!==undefined&&!['1K','2K','4K'].includes(m.imageSize))bad('imageSize');
  if(m.fenPerImage!==undefined&&(!Number.isSafeInteger(m.fenPerImage)||m.fenPerImage<0))bad('fenPerImage');
  if(m.priceAs!==undefined&&!MODEL_ID.test(m.priceAs))bad('priceAs');
  const count=n=>Number.isSafeInteger(n)&&n>=0,outputs=m.quoteTokens?.output;
  if(m.quoteTokens!==undefined&&(!plain(m.quoteTokens)||!['input','perRef'].every(k=>m.quoteTokens[k]===undefined||count(m.quoteTokens[k]))
   ||!(outputs===undefined||count(outputs)||plain(outputs)&&Object.keys(outputs).length>0&&Object.entries(outputs).every(([r,n])=>m.ratios.includes(r)&&count(n)))))bad('quoteTokens');
  if(m.unavailable!==undefined&&!validUnavailable(m.unavailable))bad('unavailable');
  if(m.note!==undefined&&!validText(m.note))bad('note');
  if(m.quality!==undefined&&!validQuality(m.quality))bad('quality');
  image.set(m.id,Object.freeze(structuredClone(m)));
 }
 const chain=value.image.chain;
 if(!Array.isArray(chain)||!chain.length||new Set(chain).size!==chain.length||chain.some(id=>!image.has(id)))bad('image chain');
 if(chain.every(id=>image.get(id).unavailable))bad('image chain has no available model');
 for(const m of Array.isArray(value.video.models)?value.video.models:bad('video models')){
  if(!plain(m)||!MODEL_ID.test(m.id)||m.id===VIDEO_LOGICAL||video.has(m.id)||!subset(m.ratios,RATIOS)||!ints(m.durations,1,60)||!subset(m.resolutions,VIDEO_RESOLUTIONS)||typeof m.audio!=='boolean'||!Number.isSafeInteger(m.maxImages)||m.maxImages<0||m.maxImages>9)bad('video model');
  if(m.unavailable!==undefined&&!validUnavailable(m.unavailable))bad('unavailable');
  if(m.note!==undefined&&!validText(m.note))bad('note');
  if(m.quality!==undefined&&!validQuality(m.quality))bad('quality');
  video.set(m.id,Object.freeze(structuredClone(m)));
 }
 const resolutionNote=value.video.resolutionNote;if(resolutionNote!==undefined&&!validQuality(resolutionNote))bad('video resolutionNote');
 if(!subset(value.upscale.resolutions,UPSCALE_RESOLUTIONS))bad('upscale resolutions');
 return Object.freeze({quotaPerYuan,image:Object.freeze({chain:Object.freeze([...chain]),models:image}),video:Object.freeze({models:video,...resolutionNote===undefined?{}:{resolutionNote}}),upscale:Object.freeze({resolutions:Object.freeze([...value.upscale.resolutions])})});
}

/** Length, frame rate and frame size from ffprobe's JSON (`format.duration`, the first video stream's `avg_frame_rate` or `r_frame_rate`,
 * `width` and `height`).
 * @param {object} result Parsed ffprobe output.
 * @returns {{seconds:number, fps:number|null, width?:number, height?:number}|null} The values, or null without a positive duration; a frame
 *  rate outside 1–240 counts as unknown, and the size is present only when both sides are whole numbers from 1 to 20000.
 */
export function parseVideoProbe(result){
 const seconds=Number(result?.format?.duration);
 if(!Number.isFinite(seconds)||seconds<=0)return null;
 const stream=result?.streams?.[0];
 const fps=[stream?.avg_frame_rate,stream?.r_frame_rate].map(rate=>{const [n,d]=String(rate??'').split('/').map(Number);return n/d;}).find(rate=>Number.isFinite(rate)&&rate>=1&&rate<=240);
 const size=[stream?.width,stream?.height].every(side=>Number.isSafeInteger(side)&&side>=1&&side<=20000)?{width:stream.width,height:stream.height}:{};
 return {seconds,fps:fps??null,...size};
}

/** Read a video's length, frame rate and frame size with ffprobe over a signed HTTPS link (uploads go straight to storage, so the gateway never holds
 * their bytes). Only HTTPS and the MOV/MP4 demuxer are allowed, so a source cannot make ffprobe open local files or follow playlists.
 * @param {string} url Signed HTTPS link to the source; it is never returned or logged.
 * @param {string} ffprobe ffprobe executable.
 * @param {{timeoutMs?:number}} [options] Kill ffprobe after this long (default 20 s).
 * @returns {Promise<{seconds:number, fps:number|null, width?:number, height?:number}|{failed:string}>} The values (see parseVideoProbe), or why they could not be read.
 */
export function probeVideo(url,ffprobe,{timeoutMs=20000}={}){
 return new Promise(resolve=>{
  let done=false,text='';
  const finish=value=>{if(!done){done=true;clearTimeout(timer);resolve(value);}};
  const child=spawn(ffprobe,['-v','error','-protocol_whitelist','https,tls,tcp','-f','mov','-select_streams','v:0',
   '-show_entries','format=duration:stream=avg_frame_rate,r_frame_rate,width,height','-of','json',url],{windowsHide:true,stdio:['ignore','pipe','ignore']});
  const timer=setTimeout(()=>{child.kill('SIGKILL');finish({failed:'timed out'});},timeoutMs);
  child.stdout.on('data',chunk=>{text+=chunk;if(text.length>8192){child.kill('SIGKILL');finish({failed:'too much output'});}});
  child.on('error',()=>finish({failed:'ffprobe unavailable'}));
  child.on('close',code=>{
   if(code!==0){finish({failed:`exit ${code}`});return;}
   let result;
   try{result=JSON.parse(text);}catch(error){void error;finish({failed:'unreadable output'});return;}
   finish(parseVideoProbe(result)??{failed:'no duration'});
  });
 });
}

/** Resolve generation settings from the environment.
 * @param {object} env Deployment environment.
 * @param {object} context `{accountFile}` absolute path of the account file; the database defaults beside `model-usage/`.
 * @returns {{mediaKit:object, dbFile:string, jubianBaseUrl:string, modelsFile?:string, thumbs:boolean, holdCheckAuto:boolean, refusedHoldMs:number, videoCapMarginPercent:number, refetchTries:number, refetchMs:number, ffprobe:string, mediakitMaxSeconds:number, unavailable?:Map<string,string>, notes?:Map<string,string>}} Settings;
 *  `holdCheckAuto` (`MUSE_GEN_HOLD_CHECK`, on|off, default on) lets the hold check ask 剧变 about jobs whose outcome is unknown on its own; off leaves only the administrators' buttons;
 *  `ffprobe` (`MUSE_GEN_FFPROBE`, an absolute path, default `ffprobe` on PATH) reads an upscale or erase source's length and frame rate before the quote
 *  and a finished upscale's frame rate and size before it is charged, and
 *  `mediakitMaxSeconds` (`MUSE_GEN_MEDIAKIT_MAX_SECONDS`, whole seconds 10–7200, default 600) is the longest source either accepts;
 *  `imageTotal` (`MUSE_GEN_IMAGE_TOTAL`, 1–500, default 60) and `imagePerAccount` (`MUSE_GEN_IMAGE_PER_ACCOUNT`, 1–500, default 20) are how many images are being made at once, in all and for one person; the rest wait their turn;
 *  `refusedHoldMs` (`MUSE_GEN_REFUSED_HOLD_MINUTES`, whole minutes 1–10080, default 360) is how long a video model 剧变 refused stays unavailable;
 *  `videoCapMarginPercent` (`MUSE_GEN_VIDEO_CAP_MARGIN_PERCENT`, 0–100, default 10) is added to a video quote unless that model's output at that resolution was measured;
 *  `refetchTries` (`MUSE_GEN_OUTPUT_REFETCH_TRIES`, 0–48, default 6) and `refetchMs` (`MUSE_GEN_OUTPUT_REFETCH_MINUTES`, whole minutes 1–240, default 10) are how often and how far apart
 *  a finished task whose output could not be stored is read again for a fresh address and stored again;
 *  `portraitMaxBytes` (`MUSE_GEN_PORTRAIT_MAX_MB`, whole MB 1–30, default 10) caps a portrait upload, `portraitCheckMs` (`MUSE_GEN_PORTRAIT_CHECK_SECONDS`, 5–3600, default 30) is how old
 *  a stored enrolment state may be before it is read from 剧变 again and how far apart the reads after a video submit are, `portraitCheckTries` (`MUSE_GEN_PORTRAIT_CHECK_TRIES`, 0–120,
 *  default 20) how many such reads run while the portrait stays pending, and `portraitSubmitMs` (`MUSE_GEN_PORTRAIT_SUBMIT_SECONDS`, 60–600, default 180) the submit deadline of a video
 *  that uses a portrait, because 剧变 enrols it during that submit.
 * @throws {Error} Invalid values.
 */
export function resolveGenConfig(env,{accountFile}){
 const dbFile=env.MUSE_GEN_DB||join(dirname(accountFile),'generations','generations.sqlite');
 const thumbs=env.MUSE_GEN_THUMBS??'on';if(!['on','off'].includes(thumbs))throw Error('Invalid MUSE_GEN_THUMBS; use on or off');
 const holdCheck=env.MUSE_GEN_HOLD_CHECK??'on';if(!['on','off'].includes(holdCheck))throw Error('Invalid MUSE_GEN_HOLD_CHECK; use on or off');
 const unavailable=parseGenUnavailable(env.MUSE_GEN_UNAVAILABLE),notes=parseGenNotes(env.MUSE_GEN_NOTES);
 const hold=env.MUSE_GEN_REFUSED_HOLD_MINUTES??'360';
 if(!/^[0-9]{1,5}$/.test(hold)||Number(hold)<1||Number(hold)>10080)throw Error('Invalid MUSE_GEN_REFUSED_HOLD_MINUTES; use whole minutes 1–10080');
 const margin=env.MUSE_GEN_VIDEO_CAP_MARGIN_PERCENT??'10';
 if(!/^[0-9]{1,3}$/.test(margin)||Number(margin)>100)throw Error('Invalid MUSE_GEN_VIDEO_CAP_MARGIN_PERCENT; use a whole percent 0–100');
 const tries=env.MUSE_GEN_OUTPUT_REFETCH_TRIES??'6',gap=env.MUSE_GEN_OUTPUT_REFETCH_MINUTES??'10';
 if(!/^[0-9]{1,2}$/.test(tries)||Number(tries)>48)throw Error('Invalid MUSE_GEN_OUTPUT_REFETCH_TRIES; use a whole number 0–48');
 if(!/^[0-9]{1,3}$/.test(gap)||Number(gap)<1||Number(gap)>240)throw Error('Invalid MUSE_GEN_OUTPUT_REFETCH_MINUTES; use whole minutes 1–240');
 const whole=(name,fallback,min,max)=>{const raw=env[name]??fallback;if(!/^[0-9]{1,4}$/.test(raw)||Number(raw)<min||Number(raw)>max)throw Error(`Invalid ${name}; use a whole number ${min}–${max}`);return Number(raw);};
 const portrait={portraitMaxBytes:whole('MUSE_GEN_PORTRAIT_MAX_MB','10',1,30)*1048576,portraitCheckMs:whole('MUSE_GEN_PORTRAIT_CHECK_SECONDS','30',5,3600)*1000,
  portraitCheckTries:whole('MUSE_GEN_PORTRAIT_CHECK_TRIES','20',0,120),portraitSubmitMs:whole('MUSE_GEN_PORTRAIT_SUBMIT_SECONDS','180',60,600)*1000};
 const ffprobe=env.MUSE_GEN_FFPROBE??'ffprobe';
 if(ffprobe!=='ffprobe'&&!isAbsolute(ffprobe))throw Error('Invalid MUSE_GEN_FFPROBE; use an absolute path');
 const mediakit={ffprobe,mediakitMaxSeconds:whole('MUSE_GEN_MEDIAKIT_MAX_SECONDS','600',10,7200)};
 const images={imageTotal:whole('MUSE_GEN_IMAGE_TOTAL','60',1,500),imagePerAccount:whole('MUSE_GEN_IMAGE_PER_ACCOUNT','20',1,500)};
 const concurrency=(name,fallback)=>{
  const raw=env[name];
  if(raw===undefined)return fallback;
  const value=Number(raw);
  if(!/^[1-9][0-9]*$/.test(raw)||!Number.isSafeInteger(value)||value>MEDIAKIT_MAX_CONCURRENCY)throw Error(`Invalid ${name}; use an integer from 1 to ${MEDIAKIT_MAX_CONCURRENCY}`);
  return value;
 };
 const total=concurrency('MUSE_GEN_MEDIAKIT_TOTAL',DEFAULT_MEDIAKIT_CONCURRENCY);
 const mediaKit={total,erase:concurrency('MUSE_GEN_MEDIAKIT_ERASE',total),upscale:concurrency('MUSE_GEN_MEDIAKIT_UPSCALE',total),perAccount:concurrency('MUSE_GEN_MEDIAKIT_PER_ACCOUNT',3)};
 return {dbFile,mediaKit,...images,holdCheckAuto:holdCheck==='on',jubianBaseUrl:env.MUSE_GEN_JUBIAN_BASE_URL||'https://gw.jubianai.net',...env.MUSE_GEN_MODELS_FILE?{modelsFile:env.MUSE_GEN_MODELS_FILE}:{},thumbs:thumbs==='on',refusedHoldMs:Number(hold)*60000,videoCapMarginPercent:Number(margin),refetchTries:Number(tries),refetchMs:Number(gap)*60000,...portrait,...mediakit,...unavailable.size?{unavailable}:{},...notes.size?{notes}:{}};
}

class HttpError extends Error{constructor(status,code,reason,extra={}){super(code);this.status=status;this.code=code;this.reason=reason;this.extra=extra;}}
const invalid=reason=>new HttpError(400,'invalid_request',reason);
const videoDurationChoices=values=>{
 const durations=[...values].sort((a,b)=>a-b),min=durations[0],max=durations.at(-1);
 return durations.length===max-min+1?`${min}–${max} 秒（整数，含两端）`:`${durations.join('、')} 秒（整数）`;
};
const quotaLabels=stop=>({...stop.kind?{quota_kind:stop.kind}:{},...stop.leadName?{lead_name:stop.leadName}:{}});
const notAvailable=(what,entry)=>new HttpError(400,'model_unavailable',`${what}模型 ${entry.id} 暂不可用：${entry.unavailable.reason}`);
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':plain(value)?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
const sha256=text=>createHash('sha256').update(text).digest('hex');
const yuan=fen=>fen===null||fen===undefined?null:(fen/100).toFixed(2);
const MICROS_PER_FEN=MICROS_PER_YUAN/100;
// A cost basis ends with the exact amount once 剧变's own charge settled the job; a later correction replaces that ending.
const SUPPLIER_BASIS=/(?:^|；)按剧变实际扣费 ¥\d+\.\d{4} 结算$/u;
const supplierBasis=(basis,micros)=>[(basis??'').replace(SUPPLIER_BASIS,''),`按剧变实际扣费 ¥${(micros/MICROS_PER_YUAN).toFixed(4)} 结算`].filter(Boolean).join('；');
const QUOTED_BASIS='剧变一直没回实扣，按出图时的估价结算';
const quotedBasis=basis=>[(basis??'').replace(SUPPLIER_BASIS,'').replace('；'+QUOTED_BASIS,''),QUOTED_BASIS].filter(Boolean).join('；');
const money=fen=>'¥'+(fen/100).toFixed(2);
const month=ms=>{const d=new Date(ms+8*3600000);return String(d.getUTCFullYear())+String(d.getUTCMonth()+1).padStart(2,'0');};
const iso=ms=>Number.isSafeInteger(ms)?new Date(ms).toISOString():null;
const parse=(text,fallback)=>{try{const value=JSON.parse(text);return value??fallback;}catch{return fallback;}};
const delay=(ms,signal)=>new Promise(resolve=>{const timer=setTimeout(resolve,ms);timer.unref?.();signal?.addEventListener('abort',()=>{clearTimeout(timer);resolve();},{once:true});});
const REF=/^(?:gi_[0-9a-f]{24}|go_[0-9a-f]{24}_[0-9]{1,2})$/;
const REQUEST_ID=/^[A-Za-z0-9_-]{1,64}$/,ACCOUNT=/^[A-Za-z0-9_-]{1,64}$/;
// Submit fields that do not change what is generated or charged; they stay out of the duplicate-request hash.
const NON_IDENTITY=new Set(['request_id','carded','project','purpose','episode','clip','asset','expected_quote_fen','confirm_portrait_fallback','receipt_only']);
const generationIdentity=(kind,fields)=>sha256(kind+'\n'+canonical(plain(fields)?Object.fromEntries(Object.entries(fields).filter(([key])=>!NON_IDENTITY.has(key))):fields));

function text(value,{max,required,name}){
 if(value===undefined||value===null||value===''){if(required)throw invalid(`缺少 ${name}`);return undefined;}
 if(typeof value!=='string'||value.includes('\0')||/[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value))throw invalid(`${name} 不对`);
 const trimmed=value.trim();if(required&&!trimmed)throw invalid(`缺少 ${name}`);
 let n=0;for(const char of trimmed){void char;if(++n>max)throw invalid(`${name} 太长（最多 ${max} 字）`);}
 return trimmed||undefined;
}
function only(body,allowed){if(!plain(body))throw invalid('请求体要是 JSON 对象');for(const key of Object.keys(body))if(!allowed.includes(key))throw invalid(`不认识的字段 ${key}`);}
const round3=value=>Math.round(value*1000)/1000;
/** Muse's own ffprobe reading of an upscale or erase source: `source_seconds` (both kinds) and `source_fps` (upscale only), each rounded to three
 * decimals; a field Muse could not read is left out. */
function museReading(body,kind){
 const seconds=body.source_seconds===undefined?undefined:typeof body.source_seconds==='number'?round3(body.source_seconds):NaN;
 if(seconds!==undefined&&!(Number.isFinite(seconds)&&seconds>0))throw invalid('source_seconds 要是大于 0 的秒数');
 if(kind==='erase'&&body.source_fps!==undefined)throw invalid('擦字幕不收 source_fps，只带 source_seconds');
 const fps=body.source_fps===undefined?undefined:typeof body.source_fps==='number'?round3(body.source_fps):NaN;
 if(fps!==undefined&&!(Number.isFinite(fps)&&fps>0&&fps<=1000))throw invalid('source_fps 要是大于 0、不超过 1000 的帧率');
 return {seconds,fps};
}
// Two readings of one length agree within 1 s and 2 % of the longer.
const near=(a,b)=>Math.abs(a-b)<1&&Math.abs(a-b)<0.02*Math.max(a,b);
// MediaKit's upscale frame-rate price columns: ≤30, ≤60 and above 60 fps.
const fpsTier=fps=>fps>60?2:fps>30?1:0;
// An upscale or erase quote is an estimate: Volcengine charges what MediaKit produced, and so does the settlement (owner, 12-07).
const SETTLED_BY_OUTPUT='按实际输出结算';

/** PNG, JPEG or WebP type and pixel size from the first bytes; nothing else is parsed.
 * @param {Buffer} bytes The file.
 * @returns {{mime:string, w?:number, h?:number}|undefined} The type, with the size when its header gives one; undefined for anything else.
 */
export function sniffImage(bytes){
 if(bytes.length>24&&bytes[0]===0x89&&bytes.toString('latin1',1,4)==='PNG')return {mime:'image/png',w:bytes.readUInt32BE(16),h:bytes.readUInt32BE(20)};
 if(bytes.length>4&&bytes[0]===0xff&&bytes[1]===0xd8){
  for(let i=2;i+9<bytes.length&&i<4*1024*1024;){
   if(bytes[i]!==0xff){i++;continue;}const marker=bytes[i+1];
   if(marker>=0xc0&&marker<=0xcf&&![0xc4,0xc8,0xcc].includes(marker))return {mime:'image/jpeg',h:bytes.readUInt16BE(i+5),w:bytes.readUInt16BE(i+7)};
   if(marker===0xd8||marker===0x01||marker>=0xd0&&marker<=0xd7){i+=2;continue;}
   i+=2+bytes.readUInt16BE(i+2);
  }
  return {mime:'image/jpeg'};
 }
 if(bytes.length>30&&bytes.toString('latin1',0,4)==='RIFF'&&bytes.toString('latin1',8,12)==='WEBP'){
  const chunk=bytes.toString('latin1',12,16);
  if(chunk==='VP8X')return {mime:'image/webp',w:1+bytes.readUIntLE(24,3),h:1+bytes.readUIntLE(27,3)};
  if(chunk==='VP8 ')return {mime:'image/webp',w:bytes.readUInt16LE(26)&0x3fff,h:bytes.readUInt16LE(28)&0x3fff};
  if(chunk==='VP8L'&&bytes[20]===0x2f){const bits=bytes.readUInt32LE(21);return {mime:'image/webp',w:1+(bits&0x3fff),h:1+(bits>>>14&0x3fff)};}
  return {mime:'image/webp'};
 }
 return undefined;
}

/** Create the relay over opened parts. Parts that are missing turn their routes into 503 `gen_not_configured`.
 * @param {object} options `{store, jubian?, tos?, mediakit?, pricing, stopList?, credit?, viewers?, videoProjects?, probe?, probeVideo?, models?, thumbs?, now?, random?, limits?}`; `videoProjects`
 *  (video-projects-store.mjs) records the clip of a video job that names one; `credit` (credit.mjs) holds its quote, settles final costs and reconciles held charges on startup;
 *  `probe(url)` reads a video like `probeVideo`: an uploaded upscale or erase source, to check Muse's own reading (without it only Muse's reading
 *  prices an upload, and an upload Muse sends no length for is refused with 422 `source_length_unknown`), and a finished upscale's stored output,
 *  whose frame rate and size set its price row (without it the quote's frame rate and the requested resolution do).
 * @returns {object} `handle(req, res, {path, session, currentSession})`, `start()`, `supplierSettled({key, micros})`, `supplierQuoted({key, micros})`, `setImageCatalog(read)`, `stopAdmission()`, `close()`, `status()`.
 */
export function createGenRelay({store,jubian,tos,mediakit,pricing,stopList,credit,viewers,videoProjects,probe,probeVideo:verifyVideo=probeMediaKitVideo,models=validateGenModels(DEFAULT_GEN_MODELS),thumbs=true,now=Date.now,random=randomBytes,limits:overrides={},taskOfRequest,holdCheckLimits}){
 const limits={imageTotal:60,imagePerAccount:20,submitTotal:8,submitPerAccount:3,pollsInFlight:20,pollMs:10000,pollJitterMs:2000,queueTotal:2000,queuePerAccount:400,pollTracked:5000,
  imageSubmitsPerMinute:600,quotesPerMinute:1200,jobReadsPerMinute:1200,rateRetries:4,rateRetryMs:3000,
  rateEntries:20000,scanLimit:2000,storageAttempts:3,storageRetryMs:2000,tickMs:1000,videoDeadlineMs:3*3600000,mediakitDeadlineMs:8*3600000,closeWaitMs:5000,catalogTtlMs:3600000,refusedHoldMs:6*3600000,refetchTries:6,refetchMs:600000,
  portraitMaxBytes:10*1048576,portraitCheckMs:30000,portraitCheckTries:20,portraitSubmitMs:180000,mediakitMaxSeconds:600,mediakitRetryMs:MEDIAKIT_RETRY_MS,mediakitVerifyTotal:2,mediaKit:{total:DEFAULT_MEDIAKIT_CONCURRENCY,erase:DEFAULT_MEDIAKIT_CONCURRENCY,upscale:DEFAULT_MEDIAKIT_CONCURRENCY,perAccount:3},...overrides};
 const imageQueue=[],submitQueue=[],mediaQueue=[],activeMediaSubmit=new Map(),activeImage=new Map(),activeSubmit=new Map(),pending=new Map(),polls=new Map(),inflight=new Set(),rates=new Map(),health=new Map(),portraitWatches=new Map(),measured=new Map();
 const controller=new AbortController();
 // Holds of jobs whose outcome is unknown, settled from 剧变's answer or by an administrator (gen-hold-check.mjs). Without the ledger there is nothing to
 // settle; without 剧变 only the administrators' buttons remain.
 const holdCheck=credit?.genResolve?createHoldCheck({store,credit,jubian,pricing,taskOfRequest,now,limits:holdCheckLimits,signal:controller.signal,
  onSettled:(jobId,cost)=>clipUpdate(jobId,cost)}):undefined;
 let imageRunning=0,submitRunning=0,pollRunning=0,closed=false,admitting=true,timer,catalog={ids:null,at:-Infinity,task:undefined};
 const mediaActive=new Map(),mediaConfirmed=new Set();
 let mediaPeak=0,mediaFullSince=null,mediaFullCount=0,mediaFullMs=0;
 let mediaVerifyRunning=0,mediaSubmitting=0,mediaSubmitAfter=0;
 const hex=()=>random(12).toString('hex');
 const jitter=()=>Math.floor(Math.random()*limits.pollJitterMs);
 const isMediaKit=row=>row.provider==='mediakit';
 const mediaQueueExpired=(createdAt,time)=>time>=createdAt+limits.mediakitDeadlineMs;
 const track=promise=>{inflight.add(promise);promise.finally(()=>inflight.delete(promise));return promise;};
 // A picture of a completed image job: its account and storage key (the relay's `imageOutput`).
 const imageOutputOf=ref=>{
  if(typeof ref!=='string'||!/^go_[0-9a-f]{24}_[0-9]{1,2}$/.test(ref))return undefined;
  const row=store.get('gj_'+ref.slice(3,27));
  const found=row?.kind==='image'&&row.status==='done'?parse(row.outputs_json,[]).find(item=>item.ref===ref):undefined;
  return found&&!found.gone?{account:row.account_id,key:found.key}:undefined;
 };
 const configured=kind=>kind==='image'||kind==='video'?!!tos&&!!jubian?.configured():!!tos&&!!mediakit;

 // ---- channel state (memory only) ----
 function mark(model,kind,status){
  if(!models.image.models.has(model)&&!models.video.models.has(model))return;
  const previous=health.get(model);
  if(kind===undefined)health.set(model,{status:'available',last_at:now()});
  else if(FAILING_KINDS.includes(kind)||outcomeUnknown(kind))health.set(model,{status:'failing',last_error_kind:kind,last_at:now(),...kind==='supplier_refused'&&status!==401&&models.video.models.has(model)?{held_until:now()+limits.refusedHoldMs}:{}});
  else health.set(model,{status:previous?.status??'available',last_error_kind:kind,last_at:now()});
 }
 // A video model 剧变 refused for access (supplier_refused other than 401: a 403 such as AccessDenied, 404, or no channel) is listed unavailable and refused at submit
 // until `held_until`; a later success clears it. A content refusal and a rejected key (401) hold nothing.
 const heldUntil=id=>{const until=health.get(id)?.held_until;return until!==undefined&&until>now()?until:null;};
 const heldReason=until=>`供应商拒绝了这个模型，${new Date(until+8*3600000).toISOString().slice(5,16).replace('T',' ')} 后再试`;

 // ---- 剧变's image catalogue (gen-image-catalog.mjs; memory only) ----
 // The last catalogue read that succeeded stays in use when a later read fails; before the first one every catalogue size is unavailable.
 let imageCatalog={specs:null,at:null,error:'剧变的生图目录还没读到'};
 /** Each size an image model offers: its built-in 1K ratios, then its `specs`, each available while 剧变's catalogue lists it (at the
  * catalogue's width and height) or unavailable with a reason. */
 function specsOf(entry){
  const own=entry.ratios.map(ratio=>({ratio,resolution:'1K',...entry.sizes?.[ratio]?{size:entry.sizes[ratio]}:{},available:true}));
  const more=(entry.specs??[]).map(spec=>{
   const listed=imageCatalog.specs?.find(item=>item.model.startsWith(entry.catalogPrefix)&&item.ratio===spec.ratio&&item.resolution===spec.resolution);
   return listed?{ratio:spec.ratio,resolution:spec.resolution,size:`${listed.width}x${listed.height}`,available:true,catalogued:true}
    :{ratio:spec.ratio,resolution:spec.resolution,size:spec.size,available:false,reason:imageCatalog.specs?'剧变的生图目录里没有这个规格':imageCatalog.error};
  });
  return [...own,...more];
 }
 const specFor=(entry,ratio,resolution)=>specsOf(entry).find(spec=>spec.ratio===ratio&&spec.resolution===resolution);
 const pixelsOf=size=>{const [w,h]=size.split('x').map(Number);return w*h;};

 // ---- rate limits per account and bucket ----
 function rate(bucket,accountId,limit){
  const key=bucket+':'+accountId,time=now();let entry=rates.get(key);
  if(!entry){
   if(rates.size>=limits.rateEntries)for(const [name,value] of rates)if(time-value.start>=60000)rates.delete(name);
   if(rates.size>=limits.rateEntries)throw new HttpError(429,'rate_limited','请求太多，请稍后再试',{retryAfter:60});
   entry={start:time,count:0};rates.set(key,entry);
  }
  if(time-entry.start>=60000){entry.start=time;entry.count=0;}
  if(++entry.count>limit)throw new HttpError(429,'rate_limited','请求太多，请稍后再试',{retryAfter:Math.max(1,Math.ceil((entry.start+60000-time)/1000))});
 }

 // ---- references ----
 async function resolveRef(ref,session,want){
  if(typeof ref!=='string'||!REF.test(ref))throw invalid('参考文件编号不对');
  if(ref.startsWith('gi_')){
   const row=store.input(ref);if(!row||row.account_id!==session.id)throw invalid('参考文件不存在或还没上传');
   if(want&&row.kind!==want)throw invalid(want==='image'?'这里要一张图片':'这里要一段视频');
   return {ref,key:row.key,kind:row.kind,mime:row.mime,bytes:row.bytes};
  }
  const row=store.get('gj_'+ref.slice(3,27));
  if(!row)throw invalid('参考的生成记录不存在');
  if(row.account_id!==session.id&&!(await viewers?.canSee(session.id,row.account_id)))throw new HttpError(403,'forbidden',FORBIDDEN);
  const output=row.status==='done'?parse(row.outputs_json,[]).find(item=>item.ref===ref):undefined;
  if(!output||output.gone)throw invalid('参考的生成记录还没有成品');
  if(want&&output.kind!==want)throw invalid(want==='image'?'这里要一张图片':'这里要一段视频');
  return {ref,key:output.key,kind:output.kind,mime:output.mime,bytes:output.bytes,...Number.isFinite(output.sec)?{sec:output.sec}:{}};
 }
 // The gateway's reading of an upscale or erase source: a generated clip's stored length, otherwise the probe over a five-minute signed link.
 // A read upload is remembered, since an upload never changes; an unreadable one carries the reason and is read again next time.
 async function measure(source){
  if(Number.isFinite(source.sec))return {seconds:source.sec,fps:null,generated:true};
  const known=measured.get(source.ref);if(known)return known;
  const result=probe?await probe(tos.presignGet(source.key,{expiresSec:300})):{failed:'no probe configured'};
  if(result.failed!==undefined)return {seconds:null,fps:null,failed:result.failed};
  if(measured.size>=1000)measured.delete(measured.keys().next().value);
  measured.set(source.ref,result);return result;
 }
 // The length and frame rate a quote and its settlement use. Muse's own reading (`source_seconds`, `source_fps`) is used while it is within 1 s
 // and 2 % of the gateway's; past that the longer length is charged, and a frame rate in a different price tier is charged at the dearer tier,
 // because Muse's reading cannot be verified and MediaKit charges the real length. A generated clip's stored length always stands. Without either
 // length the request is refused with 422 `source_length_unknown`, so nothing is held and no job is made.
 async function sourceLength(source,muse){
  const gateway=await measure(source),log=what=>console.error(`[muse-gen] source ${source.ref} ${what}`);
  if(gateway.failed!==undefined)log(`length unreadable (${gateway.failed}); ${muse.seconds===undefined?'refused':'using the length Muse read'}`);
  let seconds=gateway.seconds??muse.seconds??null;
  if(gateway.seconds!==null&&muse.seconds!==undefined&&!near(muse.seconds,gateway.seconds)){
   log(`length differs: Muse read ${muse.seconds} s, gateway read ${gateway.seconds} s`);
   if(!gateway.generated)seconds=Math.max(muse.seconds,gateway.seconds);
  }else if(muse.seconds!==undefined&&!gateway.generated)seconds=muse.seconds;
  if(seconds===null)throw new HttpError(422,'source_length_unknown','量不出这段视频的时长，换个文件试试');
  let fps=muse.fps??gateway.fps??null;
  if(muse.fps!==undefined&&gateway.fps!==null&&fpsTier(muse.fps)!==fpsTier(gateway.fps)){
   log(`frame rate differs: Muse read ${muse.fps} fps, gateway read ${gateway.fps} fps`);
   fps=Math.max(muse.fps,gateway.fps);
  }
  return {seconds,fps,units:{...muse.seconds!==undefined?{muse_seconds:muse.seconds}:{},...gateway.seconds!==null?{gateway_seconds:gateway.seconds}:{},
   ...muse.fps!==undefined?{muse_fps:muse.fps}:{},...gateway.fps!==null?{gateway_fps:gateway.fps}:{}}};
 }
 // The refusal names the configured limit (MUSE_GEN_MEDIAKIT_MAX_SECONDS) in minutes when it is whole minutes.
 const maxLength=()=>limits.mediakitMaxSeconds%60===0?`${limits.mediakitMaxSeconds/60} 分钟`:`${limits.mediakitMaxSeconds} 秒`;
 const tooLong=seconds=>seconds>limits.mediakitMaxSeconds?invalid(`源视频超过 ${maxLength()}，请先剪短或分段再转`):null;
 const upscaleDefault=()=>models.upscale.resolutions.includes('1080p')?'1080p':models.upscale.resolutions[0];
 async function resolveRefs(list,session,want,max,resolve=ref=>resolveRef(ref,session,want)){
  if(list===undefined)return [];
  if(!Array.isArray(list)||list.length>max)throw invalid(`参考文件最多 ${max} 个`);
  if(new Set(list).size!==list.length)throw invalid('参考文件重复了');
  const out=[];for(const ref of list)out.push(await resolve(ref));return out;
 }
 // A video reference image or first frame: an upload, an output, or a portrait the caller may use.
 async function resolveVideoRef(ref,session){
  const match=typeof ref==='string'?PORTRAIT_REF.exec(ref):null;
  if(!match)return resolveRef(ref,session,'image');
  if(!store.portrait(match[1])||!mayUsePortrait(match[1],session.id))throw new HttpError(403,'forbidden',PORTRAIT_FORBIDDEN);
  return {ref,portrait:match[1]};
 }

 // ---- portraits ----
 // Only the uploader and members of a project the portrait was added to may use or read it; every portrait belongs to the gateway's one 剧变 account.
 const isMember=(projectId,accountId)=>!!videoProjects?.isMember(projectId,accountId);
 const mayUsePortrait=(charId,accountId)=>store.portraitGrants(charId).some(grant=>grant.account_id===accountId||grant.project_id!==''&&isMember(grant.project_id,accountId));
 const portraitView=row=>({char_id:row.char_id,status:row.status,...row.fail_reason?{fail_reason:row.fail_reason}:{},...row.status==='failed'?{fallback_text:fallbackText(row)}:{},
  checked_at:iso(row.checked_at),created_at:iso(row.created_at)});
 /** The portrait's enrolment, read from 剧变 again when the stored state is older than `portraitCheckMs` (or always with `force`); an unreadable answer keeps the stored state. */
 async function portraitState(charId,{force=false}={}){
  const row=store.portrait(charId);
  if(!row||!jubian?.configured()||!force&&row.checked_at!==null&&now()-row.checked_at<limits.portraitCheckMs)return row;
  try{
   const state=await jubian.portraitStatus(charId,{signal:controller.signal});
   store.setPortraitState(charId,{status:state.status,fail_reason:state.failReason??null});
   if(state.status!==row.status)console.log(`[muse-gen] portrait ${charId} ${row.status} -> ${state.status}`);
   return store.portrait(charId);
  }catch(error){
   console.error(`[muse-gen] portrait ${charId} state unreadable (${error?.kind??'error'}${failureDetail(error)}); the stored state ${row.status} stays`);
   return row;
  }
 }
 // After a video submit, read a pending portrait's enrolment every `portraitCheckMs` until it is active or failed, at most `portraitCheckTries` times.
 function watchPortrait(charId,tries=limits.portraitCheckTries){
  if(closed||tries<=0||portraitWatches.has(charId))return;
  const timer=setTimeout(()=>{
   portraitWatches.delete(charId);
   // A read that finishes after close() finds the database closed; that stops the watch without a report.
   void track((async()=>{const row=await portraitState(charId,{force:true});if(row?.status==='pending')watchPortrait(charId,tries-1);})()
    .catch(error=>{if(!closed)console.error(`[muse-gen] portrait ${charId} watch stopped (${String(error?.message??'error').slice(0,80)})`);}));
  },limits.portraitCheckMs);
  timer.unref?.();portraitWatches.set(charId,timer);
 }
 async function addPortrait(req,session,answer){
  rate('portraits',session.id,20);
  if(!admitting)throw new HttpError(503,'restarting',TEXT.restarting);
  if(!configured('video'))throw new HttpError(503,'gen_not_configured',TEXT.notConfigured);
  const body=await readJson(req);only(body,['ref','project_id']);
  const source=await resolveRef(body.ref,session,'image');
  if(!PORTRAIT_MIMES.includes(source.mime))throw invalid('人像要是 png、jpeg 或 webp 图片');
  if(source.bytes>limits.portraitMaxBytes)throw invalid(`人像图片最大 ${limits.portraitMaxBytes/1048576} MB`);
  const projectId=body.project_id??undefined;
  if(projectId!==undefined&&(typeof projectId!=='string'||!isMember(projectId,session.id)))throw new HttpError(403,'forbidden','没有这个视频项目，或者你不是它的成员');
  let bytes;
  try{
   const object=await tos.getObjectStream(source.key,{maxBytes:limits.portraitMaxBytes}),chunks=[];
   for await(const chunk of object.stream)chunks.push(Buffer.from(chunk));
   bytes=Buffer.concat(chunks);
  }catch(error){void error;throw invalid(TEXT.refMissing);}
  const mime=sniffImage(bytes)?.mime;
  if(!PORTRAIT_MIMES.includes(mime))throw invalid('人像图片读出来不是 png、jpeg 或 webp');
  let result;
  try{result=await jubian.uploadPortrait({bytes,mime,signal:controller.signal});}
  catch(error){
   console.error(`[muse-gen] portrait upload failed (${error?.kind??'error'}${failureDetail(error)})`);
   if(error?.status===413)throw invalid('人像图片太大，剧变不收');
   if(['rejected','content_rejected'].includes(error?.kind))throw invalid('剧变不收这张人像图片（格式不支持，或者没通过审核）');
   throw new HttpError(502,'upstream_unavailable',TEXT.upstream);
  }
  store.addPortrait({char_id:result.charId,sha256:createHash('sha256').update(bytes).digest('hex'),key:source.key,mime,bytes:bytes.length,status:'pending',account_id:session.id,project_id:projectId});
  console.log(`[muse-gen] portrait ${result.charId} ${result.reused?'uploaded again':'uploaded'}`);
  answer(200,{...portraitView(store.portrait(result.charId)),reused:result.reused,...projectId?{project_id:projectId}:{}});
 }
 async function getPortrait(charId,session,answer){
  rate('portraits_read',session.id,120);
  if(!PORTRAIT_ID.test(charId)||!store.portrait(charId)||!mayUsePortrait(charId,session.id))throw new HttpError(404,'not_found',PORTRAIT_FORBIDDEN);
  answer(200,portraitView(await portraitState(charId)));
 }
 async function listPortraits(params,session,answer){
  rate('portraits_read',session.id,120);
  const projectId=params.get('project_id')??undefined;
  if(projectId!==undefined&&!isMember(projectId,session.id))throw new HttpError(403,'forbidden','没有这个视频项目，或者你不是它的成员');
  answer(200,{portraits:store.listPortraits(projectId===undefined?{account_id:session.id,limit:200}:{project_id:projectId,limit:200}).map(portraitView)});
 }

 // ---- request bodies ----
 async function readJson(req,limit=65536){
  const type=String(req.headers['content-type']??'').split(';')[0].trim().toLowerCase();
  if(type!=='application/json')throw invalid('请求要用 JSON');
  const chunks=[];let size=0;
  for await(const chunk of req){size+=chunk.length;if(size>limit)throw new HttpError(413,'invalid_request','请求太大');chunks.push(chunk);}
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw invalid('请求不是有效的 JSON');}
 }
 function common(body,{quote}){
  const requestId=quote?undefined:body.request_id;
  if(!quote&&(typeof requestId!=='string'||!REQUEST_ID.test(requestId)))throw invalid('request_id 要是 1–64 个字母、数字、- 或 _');
  if(quote&&body.request_id!==undefined&&(typeof body.request_id!=='string'||!REQUEST_ID.test(body.request_id)))throw invalid('request_id 不对');
  if(body.carded!==undefined&&typeof body.carded!=='boolean'||!quote&&body.carded===undefined)throw invalid('carded 要是 true 或 false');
  if(body.purpose!==undefined&&body.purpose!==null&&!PURPOSES.includes(body.purpose))throw invalid('purpose 要是 asset、shot、poster 或 other');
  if(body.episode!==undefined&&body.episode!==null&&(!Number.isSafeInteger(body.episode)||body.episode<1||body.episode>10000))throw invalid('episode 要是 1–10000 的整数');
  return {requestId,project:text(body.project,{max:100,name:'project'}),purpose:body.purpose??null,episode:body.episode??null,carded:body.carded===true};
 }
 /**
  * Check the video project place a video job names, before anything is charged.
  * @param {unknown} value `{project_id, episode_id, shot_ids, replaces?, ask?, assets?}` from the request.
  * @param {{id:string}} session Caller.
  * @param {object[]} refs Image references already authorized for this request. Saved pictures must be among them; snapshot identities grant no access.
  * @returns {object} The checked place, with shot ids in episode order.
  */
 function clipTarget(value,session,refs){
  if(!videoProjects)throw invalid('视频项目还没开，不能把片子记到镜头上');
  if(!plain(value))throw invalid('clip 要是对象');
  for(const key of Object.keys(value))if(!['project_id','episode_id','shot_ids','replaces','ask','assets','via'].includes(key))throw invalid(`clip 里没有 ${key}`);
  if(value.via!==undefined&&!['muse','console'].includes(value.via))throw invalid('clip.via 要是 muse 或 console');
  for(const item of Array.isArray(value.assets)?value.assets:[])
   if(item?.snapshot?.ref!=null&&!refs.some(ref=>ref.ref===item.snapshot.ref))throw invalid('资产图片快照要和本次参考图一致');
  try{
   const {shots}=videoProjects.checkTarget({account:session.id,project_id:value.project_id,episode_id:value.episode_id,shot_ids:value.shot_ids,replaces:value.replaces});
   return {project_id:value.project_id,episode_id:value.episode_id,shot_ids:shots,via:value.via??'muse',...value.replaces?{replaces:value.replaces}:{},
    ...typeof value.ask==='string'?{ask:value.ask}:{},...Array.isArray(value.assets)?{assets:value.assets}:{}};
  }catch(error){if(error instanceof VideoProjectError)throw new HttpError(error.status,error.code,error.reason);throw error;}
 }
 /** Where an image job's picture goes: a version of an asset the caller may change. */
 function assetTarget(value,session){
  if(!videoProjects)throw invalid('视频项目还没开，不能把图记到资产上');
  if(!plain(value))throw invalid('asset 要是对象');
  for(const key of Object.keys(value))if(!['asset_id','via'].includes(key))throw invalid(`asset 里没有 ${key}`);
  if(value.via!==undefined&&!['muse','console'].includes(value.via))throw invalid('asset.via 要是 muse 或 console');
  try{videoProjects.checkAssetTarget({account:session.id,asset_id:value.asset_id});return {asset_id:value.asset_id,via:value.via??'muse'};}
  catch(error){if(error instanceof VideoProjectError)throw new HttpError(error.status,error.code,error.reason);throw error;}
 }
 /** Move the asset version of a finished image job to the job's outcome; a failure here never fails the job. */
 function syncFinishedVersion(jobId,fields){
  if(!videoProjects)return;
  try{
   if(!videoProjects.assetVersionByJob(jobId))return;
   const outputs=parse(fields.outputs_json??'[]',[]),output=Array.isArray(outputs)?outputs.find(item=>item?.kind==='image'&&!item.gone):undefined;
   if(fields.status==='done'&&!output?.ref){console.error('[muse-video-projects] completed job '+jobId+' has no recorded image output');return;}
   const state=fields.status==='done'?'done':fields.status==='uncertain'?'uncertain':'failed';
   videoProjects.updateAssetVersion(jobId,{state,reason:state==='done'?null:fields.error_text??'没有出结果',...state==='done'?{ref:output.ref}:{},
    ...fields.cost_fen===null||Number.isSafeInteger(fields.cost_fen)?{cost_fen:fields.cost_fen}:{},
    ...['estimated','exact','unpriced','refunded'].includes(fields.cost_state)?{cost_state:fields.cost_state}:{}});
  }catch(error){console.error(`[muse-video-projects] asset version of job ${jobId} was not updated: ${String(error?.code??error?.message??'error').slice(0,80)}`);}
 }
 /** Move the clip of a video job forward; a failure here never fails the job. */
 function clipUpdate(jobId,fields){
  if(!videoProjects)return;
  try{const clip=videoProjects.clipByJob(jobId);if(clip)videoProjects.updateClip(clip.id,fields);}
  catch(error){console.error(`[muse-video-projects] clip of job ${jobId} was not updated: ${String(error?.code??error?.message??'error').slice(0,80)}`);}
 }
 async function prepare(kind,body,session,{quote}){
  if(!plain(body))throw invalid('请求体要是 JSON 对象');
  const base=common(body,{quote});
  if(kind==='image'){
   only(body,['request_id','project','purpose','episode','model','prompt','refs','ratio','resolution','count','based_on','carded','asset']);
   const prompt=text(body.prompt,{max:8000,required:true,name:'prompt'});
   const requested=body.model===undefined?IMAGE_LOGICAL:body.model;
   if(typeof requested!=='string'||requested!==IMAGE_LOGICAL&&!models.image.models.has(requested))throw invalid('没有这个出图模型');
   const ratio=body.ratio??'1:1',resolution=body.resolution??'1K',count=body.count??1;
   if(!RATIOS.includes(ratio))throw invalid('比例不对');if(!IMAGE_RESOLUTIONS.includes(resolution))throw invalid('resolution 要是 1K、2K 或 4K');
   if(!Number.isSafeInteger(count)||count<1||count>4)throw invalid('count 要是 1–4');
   if(body.asset!==undefined&&count!==1)throw invalid('记到资产上的出图一次只出 1 张');
   const asset=body.asset===undefined?undefined:assetTarget(body.asset,session);
   const refs=await resolveRefs(body.refs,session,'image',8);
   if(body.based_on!==undefined){if(refs.some(ref=>ref.ref===body.based_on))throw invalid('based_on 和参考图重复了');refs.unshift(await resolveRef(body.based_on,session,'image'));}
   const refBytes=refs.reduce((sum,ref)=>sum+ref.bytes,0);
   const fits=m=>specFor(m,ratio,resolution)?.available===true&&m.counts.includes(count)&&refs.length<=m.maxRefs&&(m.protocol!=='gemini'||refBytes<=GEMINI_REF_BYTES);
   let first;
   if(requested===IMAGE_LOGICAL){first=models.image.chain.find(id=>!models.image.models.get(id).unavailable&&fits(models.image.models.get(id)));if(first===undefined)throw invalid('没有出图模型支持这组比例、清晰度、张数和参考图');}
   else{
    const named=models.image.models.get(requested),spec=specFor(named,ratio,resolution);
    if(named.unavailable)throw notAvailable('出图',named);
    if(spec&&!spec.available)throw invalid(`这个模型的 ${ratio} ${resolution} 现在出不了：${spec.reason}`);
    if(!fits(named))throw invalid('这个模型不支持这组比例、清晰度、张数或参考图');first=requested;
   }
   // A catalogue size is fixed at submit (the catalogue may change before the job runs) and quoted by its pixel count.
   const entry=models.image.models.get(first),spec=specFor(entry,ratio,resolution),pixels=spec.catalogued?pixelsOf(spec.size):undefined;
   const price=pricing.image({model:first,priceAs:entry.priceAs,fenPerImage:entry.fenPerImage,quoteTokens:entry.quoteTokens,count,refs:refs.length,ratio,pixels});
   return {...base,kind,provider:'jubian',model:first,requested,prompt,quote:price,basis:`剧变 ${first}，${price.basis}`,...asset?{asset}:{},
    units:{images:count,requested_model:requested,...resolution==='1K'?{}:{resolution}},
    params:{prompt,ratio,resolution,...spec.size?{size:spec.size}:{},...pixels===undefined?{}:{pixels},count,refs:refs.map(({ref,key,mime,bytes})=>({ref,key,mime,bytes})),explicit:requested!==IMAGE_LOGICAL,...body.based_on?{based_on:body.based_on}:{}}};
  }
  if(kind==='video'){
   only(body,['request_id','project','purpose','episode','model','prompt','refs','first_frame','ratio','duration_sec','resolution','audio','based_on','carded','clip',...quote?[]:['expected_quote_fen','confirm_portrait_fallback']]);
   const expected=body.expected_quote_fen;
   if(expected!==undefined&&expected!==null&&(!Number.isSafeInteger(expected)||expected<0))throw invalid('expected_quote_fen 要是非负整数或 null');
   if(body.model===undefined||body.model===VIDEO_LOGICAL)throw invalid('出视频要指定一个模型');
   const entry=typeof body.model==='string'?models.video.models.get(body.model):undefined;if(!entry)throw invalid('没有这个出视频模型');
   if(entry.unavailable)throw notAvailable('出视频',entry);
   if(heldUntil(entry.id)!==null)throw new HttpError(400,'model_unavailable',`出视频模型 ${entry.id} 暂不可用：${heldReason(heldUntil(entry.id))}`);
   const prompt=text(body.prompt,{max:VIDEO_PROMPT_MAX,required:true,name:'prompt'});
   const ratio=body.ratio??VIDEO_DEFAULT_RATIO,duration=body.duration_sec??VIDEO_DEFAULT_DURATION,resolution=body.resolution??VIDEO_DEFAULT_RESOLUTION,audio=body.audio??entry.audio;
   if(!entry.ratios.includes(ratio))throw invalid('这个模型不支持这个比例');
   if(!entry.durations.includes(duration))throw invalid(`生成时长可选 ${videoDurationChoices(entry.durations)}`);
   if(!entry.resolutions.includes(resolution))throw invalid('这个模型不支持这个分辨率');
   if(typeof audio!=='boolean'||audio&&!entry.audio)throw invalid('这个模型不支持出声音');
   if(Array.isArray(body.refs)&&body.refs.length>entry.maxImages)throw invalid(`此模型最多参考 ${entry.maxImages} 张图片，这一镜有 ${body.refs.length} 张；请减少参考图后重新报价`);
   const refs=await resolveRefs(body.refs,session,'image',entry.maxImages,ref=>resolveVideoRef(ref,session));
   const first=body.first_frame===undefined?undefined:await resolveVideoRef(body.first_frame,session);
   if(VIDEO_FIRST_FRAME_EXCLUDES_REFS&&first&&refs.length)throw invalid('首帧和参考图不能一起用');
   if(body.based_on!==undefined)await resolveRef(body.based_on,session);
   const price=pricing.video({model:entry.id,seconds:duration,resolution,ratio});
   if(expected!==undefined&&expected!==price.fen)throw new HttpError(409,'quote_changed','价格变了，请看一眼新的报价再确认');
   const portraits=[...refs,...first?[first]:[]].filter(ref=>ref.portrait).map(ref=>ref.portrait),fallback=[];
   for(const charId of portraits){const row=await portraitState(charId);if(row.status==='failed')fallback.push(fallbackEntry(row));}
   if(!quote&&fallback.length&&body.confirm_portrait_fallback!==true)throw new HttpError(409,'portrait_fallback_unconfirmed','有人像入库没通过，会改用原图生成，确认后带上 confirm_portrait_fallback 再提交',{portrait_fallback:fallback});
   const imageParams=ref=>ref.portrait?{ref:ref.ref,portrait:ref.portrait}:{ref:ref.ref,key:ref.key,mime:ref.mime,bytes:ref.bytes};
   const clip=body.clip===undefined?undefined:clipTarget(body.clip,session,[...refs,...first?[first]:[]]);
   return {...base,kind,provider:'jubian',model:entry.id,requested:entry.id,prompt,quote:price,basis:`剧变 ${entry.id}，${price.basis}`,...clip?{clip}:{},...fallback.length?{portraitFallback:fallback}:{},
    units:{seconds:duration,resolution,requested_model:entry.id,...portraits.length?{portraits}:{},
     ...clip?.via==='console'?{workbench_target:sha256(canonical(clip))}:{}},params:{prompt,ratio,duration_sec:duration,resolution,audio,refs:refs.map(imageParams),
     ...first?{first_frame:imageParams(first)}:{},...body.based_on?{based_on:body.based_on}:{}}};
  }
  const muse=museReading(body,kind);
  only(body,['request_id','project','purpose','episode','source','source_seconds',...kind==='upscale'?['resolution','source_fps']:['region'],'carded']);
  const source=await resolveRef(body.source,session,'video');
  if(kind==='upscale'){
   const resolution=body.resolution??upscaleDefault();
   if(!models.upscale.resolutions.includes(resolution))throw invalid('画质提升不支持这个分辨率');
   const {seconds,fps,units:readings}=await sourceLength(source,muse),long=tooLong(seconds);if(long)throw long;
   const price=pricing.upscale(seconds,resolution,{fps});
   return {...base,kind,provider:'mediakit',model:'mediakit-upscale',requested:'mediakit-upscale',quote:price,basis:`MediaKit 画质提升，${price.basis}；${SETTLED_BY_OUTPUT}`,sourceSeconds:seconds,
    units:{resolution,seconds,...fps!==null?{fps}:{},...readings},params:{source:{ref:source.ref,key:source.key},resolution}};
  }
  let region;
  if(body.region!==undefined){
   const r=body.region;
   if(!plain(r)||Object.keys(r).some(key=>!['x','y','w','h'].includes(key))||['x','y','w','h'].some(key=>typeof r[key]!=='number'||!Number.isFinite(r[key])||r[key]<0||r[key]>1)||r.w<=0||r.h<=0||r.x+r.w>1+1e-9||r.y+r.h>1+1e-9)throw invalid('region 要是 0–1 的 {x, y, w, h}，框不能超出画面');
   region={x:r.x,y:r.y,w:r.w,h:r.h};
  }
  const {seconds,units:readings}=await sourceLength(source,muse),long=tooLong(seconds);if(long)throw long;
  const price=pricing.erase(seconds);
  return {...base,kind,provider:'mediakit',model:'mediakit-erase',requested:'mediakit-erase',quote:price,basis:`MediaKit 字幕擦除，${price.basis}；${SETTLED_BY_OUTPUT}`,sourceSeconds:seconds,
   units:{seconds,...readings.muse_seconds===undefined?{}:{muse_seconds:readings.muse_seconds},...readings.gateway_seconds===undefined?{}:{gateway_seconds:readings.gateway_seconds}},
   params:{source:{ref:source.ref,key:source.key},...region?{region}:{}}};
 }

 // ---- views ----
 // A cost 剧变's own charge settled also carries its exact `micros`; `fen` and `yuan` (two decimals, as clients parse it) show the whole-fen ceiling.
 function costView(row){
  const fen=row.cost_state==='unpriced'?null:row.cost_fen,micros=row.cost_state==='exact'&&Number.isSafeInteger(fen)&&Number.isSafeInteger(row.cost_micros)?row.cost_micros:undefined;
  return {fen:fen??null,yuan:yuan(fen),state:row.cost_state,basis:row.cost_basis??'',...micros===undefined?{}:{micros}};
 }
 // A video's price per second at the default resolution, `by_resolution` (yuan per second for each resolution 剧变 prices, owner 12-07:
 // clients read prices from it) and the same figures as a sentence in `basis`, whose wording clients still parse.
 function videoPrice(id){
  const parts=[],byResolution={};let perSecond=null;
  for(const resolution of models.video.models.get(id).resolutions){const q=pricing.video({model:id,seconds:100,resolution,ratio:VIDEO_DEFAULT_RATIO});if(q.fen===null)continue;parts.push(`${resolution} 每秒约 ¥${(q.fen/10000).toFixed(2)}`);byResolution[resolution]=Math.round(q.fen)/10000;if(resolution===VIDEO_DEFAULT_RESOLUTION||perSecond===null)perSecond=q.fen/10000;}
  return parts.length?{unit:'second',yuan_per_unit:Math.round(perSecond*10000)/10000,by_resolution:byResolution,basis:`按剧变价目估算：${parts.join('，')}`}:{unit:'second',yuan_per_unit:null,by_resolution:{},basis:'剧变价目表里没有这个模型的价格'};
 }
 // MediaKit standard upscale per output second at ≤30 fps; 31–60 fps doubles it and higher rates quadruple it.
 const upscalePerSecond=resolution=>Math.round(mediakitUpscaleCoefficient(resolution)*MEDIAKIT_PRICES.upscaleStandardPerMinute/60*1e6)/1e6;
 function upscalePrice(){
  const rates=models.upscale.resolutions.map(resolution=>`${resolution} 每秒 ¥${upscalePerSecond(resolution)}`).join('，');
  return {unit:'second',yuan_per_unit:upscalePerSecond(upscaleDefault()),basis:`标准版每分钟 ¥${MEDIAKIT_PRICES.upscaleStandardPerMinute} × 分辨率系数，30 帧以内：${rates}；31–60 帧 ×2，60 帧以上 ×4；不选分辨率时按 ${upscaleDefault()}；${SETTLED_BY_OUTPUT}`};
 }
 // One image without references at the model's first ratio (1:1 when it has it, as a request without a ratio gets); a quote that
 // differs by ratio names each ratio's price in the basis.
 function imagePrice(entry){
  const quote=ratio=>pricing.image({model:entry.id,priceAs:entry.priceAs,fenPerImage:entry.fenPerImage,quoteTokens:entry.quoteTokens,count:1,refs:0,ratio});
  const ratio=entry.ratios.includes('1:1')?'1:1':entry.ratios[0],q=quote(ratio),byRatio=entry.quoteTokens?.output;
  if(q.fen===null||!plain(byRatio)||Object.keys(byRatio).length<2)return {unit:'image',yuan_per_unit:q.fen===null?null:q.fen/100,basis:q.basis};
  const parts=entry.ratios.map(r=>[r,quote(r).fen]).filter(([,fen])=>fen!==null).map(([r,fen])=>`${r} 每张约 ${money(fen)}`);
  return {unit:'image',yuan_per_unit:q.fen/100,basis:`按剧变价目估算：${parts.join('，')}，出图后按实际用量结算`};
 }
 const statusView=entry=>entry.unavailable?{status:'unavailable',reason:entry.unavailable.reason}:heldUntil(entry.id)!==null?{status:'unavailable',reason:heldReason(heldUntil(entry.id)),until:iso(heldUntil(entry.id))}:healthView(entry.id);
 const healthView=id=>{const h=health.get(id);return h?{status:h.status,...h.last_error_kind?{last_error_kind:h.last_error_kind}:{},last_at:iso(h.last_at)}:{status:'unknown'};};
 // Measured results per model (gen-stats.mjs), read from the job records at most once a minute and listed as `stats` beside `quality`.
 let statsAt=-Infinity,statsByModel=new Map();
 const statsOf=(kind,id)=>{
  const time=now();
  if(time-statsAt>=60000){
   try{statsByModel=modelStats(store.modelOutcomes(time-STATS_DAYS*86400000));}
   catch(error){console.error(`[muse-gen] model stats were not read: ${String(error?.code??error?.message??'error').slice(0,80)}`);statsByModel=new Map();}
   statsAt=time;
  }
  return statsByModel.get(kind+':'+id)??noStats();
 };
 // Other models of the failed job's kind that 剧变 lists and that are neither marked unavailable, held nor failing, with their price
 // (per second for videos, per image for images); nothing is retried on them.
 function alternatives(kind,model){
  const ids=catalog.ids,table=kind==='video'?models.video.models:models.image.models,out=[];
  for(const [id,entry] of table){if(id===model||ids&&!ids.has(id)||entry.unavailable||heldUntil(id)!==null||health.get(id)?.status==='failing')continue;out.push({id,price:kind==='video'?videoPrice(id):imagePrice(entry),status:healthView(id).status,...entry.quality?{quality:entry.quality}:{},stats:statsOf(kind,id)});}
  return out;
 }
 function mediaQueueView(row){
  const earlier=mediaQueue.findIndex(item=>item.id===row.id);
  const providerAccepted=row.upstream_task_id?true:row.status==='running'||row.status==='uncertain'?null:false;
  return {provider_accepted:providerAccepted,...earlier<0?{}:{earlier_waiting:earlier}};
 }
 function mediaCapacityView(accountId){
  const limit=limits.mediaKit.total,available=Math.max(0,limit-mediaActive.size);
  return {limit,occupied:mediaActive.size,confirmed:mediaConfirmed.size,available,waiting:mediaQueue.length,
   own_waiting:mediaQueue.filter(item=>item.account===accountId).length,
   state:mediaConfirmed.size>=limit?'full':available===0?'unconfirmed':'available',sampled_at:iso(now())};
 }
 function receiptView(row,state=row.status){
  return {job_id:row.id,request_id:row.request_id,state,...isMediaKit(row)?{media_capacity:mediaCapacityView(row.account_id),media_queue:mediaQueueView(row)}:{}};
 }
 async function jobView(row,{list,viewer}){
  const original=row.kind==='video'&&row.params_json===undefined?store.get(row.id)??row:row;
  const target=await generationClipTarget(original,{store:videoProjects,viewers,viewer});
  let inputSnapshot;
  if(row.kind==='video'&&!list&&viewer===row.account_id){
   const params=parse(original.params_json,null),validRef=value=>typeof value==='string'&&(REF.test(value)||/^portrait:c_[A-Za-z0-9_-]{1,80}$/.test(value));
   const refs=Array.isArray(params?.refs)&&params.refs.length<=9&&params.refs.every(item=>plain(item)&&validRef(item.ref))?params.refs.map(item=>item.ref):null;
   const first=params?.first_frame,firstKnown=refs!==null&&(first===undefined||plain(first)&&validRef(first.ref));
   const clip=target?videoProjects?.clipByJob(row.id):undefined;
   const versions=clip&&Array.isArray(clip.assets)?clip.assets.map(item=>({version:Number.isSafeInteger(item.version)&&item.version>0?item.version:null,
    ref:validRef(item.snapshot?.ref)?item.snapshot.ref:null})):null;
   inputSnapshot={reference_ids:refs,first_frame_known:firstKnown,first_frame_id:firstKnown&&first?first.ref:null,
    parameters:{duration_sec:Number.isSafeInteger(params?.duration_sec)?params.duration_sec:null,
     resolution:VIDEO_RESOLUTIONS.includes(params?.resolution)?params.resolution:null,ratio:RATIOS.includes(params?.ratio)?params.ratio:null,
     audio:typeof params?.audio==='boolean'?params.audio:null},
    clip_id:clip?.id??null,prompt_sha256:/^[0-9a-f]{64}$/.test(clip?.prompt_sha256??'')?clip.prompt_sha256:null,asset_versions:versions};
  }
  const outputs=parse(row.outputs_json,[]).filter(item=>plain(item)&&!item.gone).map(item=>({ref:item.ref,kind:item.kind,...Number.isFinite(item.w)?{w:item.w}:{},...Number.isFinite(item.h)?{h:item.h}:{},...Number.isFinite(item.sec)?{sec:item.sec}:{}}));
  const attempts=parse(row.attempts_json,[]);
  let error;
  if(row.error_kind){
   error={kind:row.error_kind,text:row.kind==='video'&&row.error_kind==='storage_failed'?TEXT.videoStorageLost:row.kind==='image'&&row.error_text===OLD_EXPLICIT_IMAGE?TEXT.modelUnavailable:row.error_text??''};
   if(row.kind==='video'){
    const entry=[...attempts].reverse().find(item=>plain(item?.diagnostic)),saved=entry?.diagnostic;
    const diagnostic=saved?videoDiagnostic(entry.error_kind,{stage:saved.stage,admission:saved.admission,evidence:saved.evidence,status:saved.http_status,
     details:{code:saved.provider_code,parameter:saved.parameter,retryable:saved.retryable,retryAfter:saved.retry_after_seconds,usageTokens:saved.supplier_usage_tokens}}):videoDiagnostic('unknown');
    error.diagnostic={...diagnostic,supplier_charge:Number.isSafeInteger(original.cost_micros)?'recorded':diagnostic.admission==='not_sent'?'not_applicable':'unknown'};
   }
   if(row.error_kind==='upstream_unavailable'&&(row.kind==='video'||row.kind==='image'))error.alternatives=alternatives(row.kind,row.model);
   // The same request can succeed on another try; the gateway does not resend it itself.
   if(row.error_kind==='upstream_text_reply')error.retryable=true;
  }
  const cost=costView(row);
  if(row.kind==='video'&&error?.diagnostic?.supplier_charge==='unknown')cost.basis=cost.basis.replace('没有出结果，没有扣费','没有出结果，网关记录为零；供应商实扣尚未核实');
  return {job_id:row.id,request_id:row.request_id,kind:row.kind,state:row.status,
   ...generationObservation(row),...error?{error}:{},outputs,
   ...list?{prompt_preview:row.prompt_preview??''}:{prompt:row.prompt_head??''},model:row.model,project:row.project??null,purpose:row.purpose??null,episode:row.episode??null,...target?{clip_target:target}:{},...inputSnapshot?{input_snapshot:inputSnapshot}:{},cost,
   ...attempts.length?{attempts:attempts.map(item=>({model:item.model,error_kind:item.error_kind,...item.possible_double_charge?{possible_double_charge:true}:{}}))}:{},
   ...isMediaKit(row)?{media_queue:mediaQueueView(row)}:{},
   started_at:iso(row.started_at??row.created_at),finished_at:iso(row.finished_at)};
 }

 // ---- 剧变 model list (cached; never more than one fetch at a time) ----
 async function jubianCatalog(){
  if(!jubian?.configured())return null;
  if(now()-catalog.at>=limits.catalogTtlMs&&!catalog.task){
   catalog.task=jubian.listModels().then(ids=>{catalog.ids=ids;catalog.at=now();},()=>{catalog.at=now()-limits.catalogTtlMs+60000;console.error('[muse-gen] 剧变 model list unavailable; listing the configured models');}).finally(()=>{catalog.task=undefined;});
  }
  if(catalog.ids===null&&catalog.task)await catalog.task;
  return catalog.ids;
 }

 // ---- job lifecycle ----
 const scrub=params=>{const {prompt,...rest}=params;void prompt;return JSON.stringify(rest);};
 function syncFinishedClip(jobId,fields){
  const outputs=parse(fields.outputs_json??'[]',[]);
  const output=Array.isArray(outputs)?outputs.find(item=>item?.kind==='video'&&!item.gone):undefined;
  if(fields.status==='done'&&!output?.key){
   console.error('[muse-video-projects] completed job '+jobId+' has no recorded video output');
   return;
  }
  const state=fields.status==='done'?'done':fields.status==='uncertain'?'uncertain':'failed';
  const attempts=parse(fields.attempts_json??'[]',[]),entry=Array.isArray(attempts)?[...attempts].reverse().find(item=>plain(item?.diagnostic)):undefined;
  const saved=entry?.diagnostic,diagnostic=saved?videoDiagnostic(entry.error_kind,{stage:saved.stage,admission:saved.admission,evidence:saved.evidence,status:saved.http_status,
   details:{code:saved.provider_code,parameter:saved.parameter,retryable:saved.retryable,retryAfter:saved.retry_after_seconds,usageTokens:saved.supplier_usage_tokens}}):undefined;
  const suffix=diagnostic?`（诊断 ${diagnostic.code}${diagnostic.provider_code?' · '+diagnostic.provider_code:''}${diagnostic.parameter?' · 参数 '+diagnostic.parameter:''}；供应商扣费请核原单）`:'';
  const reason=fields.error_kind==='storage_failed'?TEXT.videoStorageLost:fields.error_text??'没有出结果';
  clipUpdate(jobId,{state,reason:state==='done'?null:String(reason).slice(0,240)+suffix,
   ...fields.cost_fen===null||Number.isSafeInteger(fields.cost_fen)?{cost_fen:fields.cost_fen}:{},
   ...['estimated','exact','unpriced','refunded'].includes(fields.cost_state)?{cost_state:fields.cost_state}:{},
   ...output?.key?{media:{tos_key:output.key},...Number.isFinite(output.sec)?{seconds:output.sec}:{}}:{}});
 }
 // Authorized reads retry only the existing unfinished clip from its own recorded terminal job.
 function reconcileFinishedClip(row,knownClip){
  if(row.kind!=='video'||!['done','failed','canceled','uncertain'].includes(row.status)||parse(row.params_json,{})?.clip_admission_pending===true)return;
  try{
   const clip=knownClip??videoProjects?.clipByJob(row.id);
   if(!clip||clip.account!==row.account_id||!['queued','running','uncertain'].includes(clip.state)||row.status==='uncertain'&&clip.state==='uncertain')return;
   syncFinishedClip(row.id,row);
  }catch(error){console.error(`[muse-video-projects] clip of job ${row.id} could not be reconciled: ${String(error?.code??error?.name??'error').slice(0,80)}`);}
 }
 // `price_version` in `fields` names the price the cost used; it labels the ledger charge and is not a job column.
 function finish(row,params,fields){
  const final={cost_fen:row.cost_fen,cost_state:row.cost_state,...fields},at=now(),{price_version:priceVersion,...recorded}=final;void priceVersion;
  const ok=store.update(row.id,{...recorded,params_json:scrub(params),finished_at:at},['running','queued']);
  if(ok&&credit)try{credit.genSettle(row,final);}catch(error){console.error(`[muse-credit] job ${row.id} charge was not settled: ${String(error?.code??error?.message??'error').slice(0,80)}`);}
  if(ok&&row.kind==='video')syncFinishedClip(row.id,final);
  if(ok&&row.kind==='image')syncFinishedVersion(row.id,final);
  if(ok){
   // One line per finished job with its time, so slow work can be told apart from a client that reads the result late.
   const took=from=>Number.isSafeInteger(from)?Math.round((at-from)/100)/10:null;
   const line=`[muse-gen] job ${row.id} ${row.kind} ${fields.status}${fields.status!=='done'&&fields.error_kind?' '+fields.error_kind:''} at ${iso(at)}, ${took(row.created_at)} s after it was created, ${took(row.started_at??row.created_at)} s after it started`;
   if(fields.status==='done')console.log(line);else console.error(line);
  }
  return ok;
 }
 function failAdmission(row,{releaseHold=true}={}){
  if(releaseHold)credit?.genSettle(row,GEN_ADMISSION_FAILED);
  const clip=row.kind==='video'?videoProjects?.clipByJob(row.id):undefined;
  if(clip)videoProjects.updateClip(clip.id,{state:'failed',reason:TEXT.clipNotRecorded,cost_fen:0,cost_state:'exact'});
  const version=row.kind==='image'?videoProjects?.assetVersionByJob(row.id):undefined;
  if(version?.state==='making')videoProjects.updateAssetVersion(row.id,{state:'failed',reason:TEXT.assetNotRecorded,cost_fen:0,cost_state:'exact'});
  const target=parse(row.params_json,{})?.clip_target;
  if(!store.update(row.id,{params_json:JSON.stringify(target?{clip_target:target}:{})},['failed']))throw Error('Generation admission failure could not be recorded');
 }
 function failure(row,params,kind,{attempts=[],model=row.model}={}){
  const charged=attempts.filter(item=>item.possible_double_charge).length;
  const refund=charged?{cost_fen:row.quote_fen,cost_state:row.quote_fen===null?'unpriced':'estimated',cost_basis:`没有出结果；有 ${charged} 次超时的尝试可能已扣费，按报价估算`}:{cost_fen:0,cost_state:'exact',cost_basis:'没有出结果，没有扣费'};
  const keep={cost_basis:`${row.cost_basis??''}；结果不确定，可能已扣费`};
  if(outcomeUnknown(kind)||kind==='uncertain')return {status:'uncertain',error_kind:'uncertain',error_text:TEXT.uncertain,...keep};
  switch(kind){
   case 'deadline':return {status:'uncertain',error_kind:'uncertain',error_text:TEXT.deadline,...keep};
   case 'lost':return {status:'uncertain',error_kind:'uncertain',error_text:TEXT.lost,...keep};
   case 'bad_response':return {status:'failed',error_kind:'upstream_failed',error_text:TEXT.badResponse,cost_fen:null,cost_state:'unpriced',cost_basis:`${row.cost_basis??''}；供应商可能已扣费`};
   case 'content_rejected':return {status:'failed',error_kind:'content_rejected',error_text:TEXT.content,...refund};
   case 'rejected':return {status:'failed',error_kind:'rejected',error_text:TEXT.rejected,...refund};
   case 'upstream_text_reply':return {status:'failed',error_kind:'upstream_text_reply',error_text:TEXT.textReply,...refund};
   case 'source_failed':case 'ref_missing':return {status:'failed',error_kind:'rejected',error_text:TEXT.refMissing,...refund};
   case 'task_failed':return {status:'failed',error_kind:'upstream_failed',error_text:TEXT.taskFailed,...refund};
  }
  const why=WHY[kind]??'供应商出错';
  const message=row.kind==='image'?`出图模型 ${model} 现在不能用（${why}），没有自动换别的模型；要换就点名一个模型再试`:row.kind==='video'?`出视频模型 ${model} 暂时不可用（${why}），可以换一个模型再试`:TEXT.upstream;
  return {status:'failed',error_kind:'upstream_unavailable',error_text:message,...refund};
 }
 // Persist only typed facts from the adapter alongside the existing attempt record.
 function videoAttempt(row,kind,info){
  const current=store.get(row.id)??row,existing=parse(current.attempts_json,[]);
  return {attempts_json:JSON.stringify([...(Array.isArray(existing)?existing:[]),{model:row.model,error_kind:kind,diagnostic:videoDiagnostic(kind,info)}].slice(-16))};
 }
 async function withRetry(operation){
  let last;
  for(let attempt=0;attempt<limits.storageAttempts;attempt++){
   if(attempt)await delay(limits.storageRetryMs*attempt,controller.signal);
   if(closed)break;
   try{return await operation();}catch(error){last=error;}
  }
  throw last??Error('closed');
 }
 async function fetchInto(key,url,contentType){
  return withRetry(async()=>{
   try{await tos.fetchFromUrl(key,url,contentType?{contentType}:{});}
   catch(error){if(error?.code!=='timeout'||!(await tos.headObject(key)))throw error;}
   const head=await tos.headObject(key);if(!head)throw Error('missing after fetch');return head;
  });
 }
 async function storeImage(row,index,item){
  const key=ext=>`muse-gen/out/${month(row.created_at)}/${row.id}/${index}.${ext}`,ref=`go_${row.id.slice(3)}_${index}`;
  if(item.b64){
   const bytes=Buffer.from(item.b64,'base64');if(!bytes.length||bytes.length>50*1024*1024)throw Error('image size');
   const info=sniffImage(bytes)??{mime:MIME_EXT[item.mime]?item.mime:'image/png'},target=key(MIME_EXT[info.mime]);
   await withRetry(()=>tos.putObject(target,bytes,{contentType:info.mime}));
   return {ref,kind:'image',key:target,mime:info.mime,bytes:bytes.length,...info.w&&info.h?{w:info.w,h:info.h}:{}};
  }
  let ext='png';try{const found=/\.(png|jpe?g|webp)$/i.exec(new URL(item.url).pathname)?.[1]?.toLowerCase();if(found)ext=found==='jpeg'?'jpg':found;}catch{/* keep png */}
  const target=key(ext),head=await fetchInto(target,item.url);
  return {ref,kind:'image',key:target,mime:/^image\//.test(head.contentType??'')?head.contentType:Object.keys(MIME_EXT).find(mime=>MIME_EXT[mime]===ext),bytes:head.bytes};
 }
 async function referenceHandles(refs,protocol){
  const handles=[];let total=0;
  for(const ref of refs){
   const head=await tos.headObject(ref.key);if(!head||!head.bytes||head.bytes>IMAGE_MAX_BYTES)throw new JubianGenError('source_failed');
   total+=head.bytes;if(protocol==='gemini'&&total>GEMINI_REF_BYTES)throw new JubianGenError('source_failed');
   handles.push({bytes:head.bytes,mime:/^image\/(png|jpeg|webp)$/.test(head.contentType??'')?head.contentType:ref.mime,open:async()=>(await tos.getObjectStream(ref.key,{maxBytes:IMAGE_MAX_BYTES})).stream});
  }
  return handles;
 }
 /** Wait `ms`; false when the relay closed meanwhile. */
 async function waited(ms){
  try{await delay(ms,undefined,{signal:controller.signal});return true;}
  catch(error){void error;/* Only closing aborts this wait. */return false;}
 }
 async function runImage(id){
  const row=store.get(id);if(!row||row.status!=='queued')return;
  const params=parse(row.params_json,{});
  if(!store.update(id,{status:'running'},['queued']))return;
  // One model per job, the one chosen at submit; a job queued by an earlier gateway with a channel chain also runs only that model.
  const model=row.model,entry=models.image.models.get(model);
  if(!entry)return finish(row,params,failure(row,params,'all_failed'));
  let refs,result;
  try{refs=await referenceHandles(params.refs??[],entry.protocol);}catch(error){void error;return finish(row,params,failure(row,params,'ref_missing'));}
  for(let retry=0;;retry++){
   try{result=await jubian.images({model,protocol:entry.protocol,prompt:params.prompt,n:params.count,size:params.size??entry.sizes?.[params.ratio],aspect:entry.protocol==='gemini'?params.ratio:undefined,imageSize:entry.imageSize,refs,signal:controller.signal});break;}
   catch(error){
    const kind=error instanceof JubianGenError?error.kind:'network';
    // 剧变 answers 429 before it takes the request, so nothing was charged and the same request can be sent again.
    if(kind==='rate_limited'&&retry<limits.rateRetries&&await waited(limits.rateRetryMs*2**retry*(0.5+Math.random())))continue;
    const attempts=[{model,error_kind:kind,at:now(),...outcomeUnknown(kind)?{possible_double_charge:true}:{},...error instanceof JubianGenError&&error.requestId?{upstream_request_id:error.requestId}:{}}];
    mark(model,kind);store.update(id,{attempts_json:JSON.stringify(attempts)},['running']);
    console.error(`[muse-gen] job ${id} attempt ${model} ${kind}${retry?` after ${retry} retries`:''}${failureDetail(error)}`);
    return finish(row,params,failure(row,params,kind==='source_failed'?'ref_missing':kind));
   }
  }
  mark(model);
  return completeImage(row,params,model,entry,result);
 }
 async function completeImage(row,params,model,entry,result){
  const outputs=[],received=result.images.length;
  for(let index=0;index<received;index++){const item=result.images[index];result.images[index]=null;try{outputs.push(await storeImage(row,index,item));}catch(error){void error;console.error(`[muse-gen] job ${row.id} image ${index} not stored`);}}
  const usage=result.usage,fallback=pricing.image({model,priceAs:entry.priceAs,fenPerImage:entry.fenPerImage,quoteTokens:entry.quoteTokens,count:received,refs:params.refs?.length??0,ratio:params.ratio,pixels:params.pixels});
  const cost=pricing.imageCost({model,priceAs:entry.priceAs,fenPerImage:entry.fenPerImage,usage,images:received,quoteFen:fallback.fen});
  const basis=Number.isSafeInteger(entry.fenPerImage)?`剧变 ${model}，按实测每张约 ${money(entry.fenPerImage)} 估算`
   :usage&&cost.fen!==null?`剧变 ${model}，按 token：输入 ${usage.input}、输出 ${usage.output}${cost.state==='estimated'?'（按价目倍率折算）':''}`
   :cost.fen===null?`剧变 ${model}，价目表里没有这个模型的价格`:`剧变 ${model}，供应商没回用量，按报价估算`;
  const units={...parse(row.units_json,{}),images:outputs.length,...usage?{tokens_in:usage.input,tokens_out:usage.output}:{},...typeof result.requestId==='string'?{upstream_request_id:result.requestId}:{}};
  const fields={model,units_json:JSON.stringify(units),cost_fen:cost.fen,cost_state:cost.fen===null?'unpriced':cost.state,cost_basis:basis,outputs_json:JSON.stringify(outputs),
   price_version:cost.fen===null?null:cost.version??fallback.version};
  if(!outputs.length)return finish(row,params,{...fields,status:'failed',error_kind:'storage_failed',error_text:TEXT.storage});
  return finish(row,params,{...fields,status:'done',progress:null});
 }
 function mediaKitKind(error){
  const code=error?.code;
  if(error?.uncertain)return 'timeout';
  return {insufficient_balance:'upstream_quota',auth:'supplier_refused',forbidden:'supplier_refused',throttled:'rate_limited',unavailable:'server_error',bad_request:'rejected',not_found:'not_found',timeout:'unsent',network:'unsent',bad_response:'timeout'}[code]??'unsent';
 }
 async function presignedImages(params){
  const images=[];
  for(const [ref,role] of [...(params.refs??[]).map(ref=>[ref,'reference_image']),...params.first_frame?[[params.first_frame,'first_frame']]:[]]){
   if(ref.portrait){images.push({url:'portrait://'+ref.portrait,role});continue;}
   const head=await tos.headObject(ref.key);if(!head)throw new JubianGenError('source_failed');
   images.push({url:tos.presignGet(ref.key,{expiresSec:3600}),role});
  }
  return images;
 }
 async function runSubmit(id){
  const row=store.get(id);if(!row||row.status!=='queued')return;
  const params=parse(row.params_json,{});
  const mediaKit=isMediaKit(row);
  if(mediaKit&&mediaQueueExpired(row.created_at,now())){
   return finish(row,params,{...failure(row,params,'rate_limited'),error_text:TEXT.mediaQueueExpired});
  }
  if(!store.update(id,{status:'running'},['queued']))return;
  if(mediaKit)mediaActive.set(id,{kind:row.kind,account:row.account_id});
  if(row.kind==='video')clipUpdate(id,{state:'running'});
  let taskId,upstreamRequestId;
  try{
   if(row.kind==='video'){
    const images=await presignedImages(params);
    const portraits=[...params.refs??[],...params.first_frame?[params.first_frame]:[]].filter(ref=>ref.portrait).map(ref=>ref.portrait);
    ({taskId,requestId:upstreamRequestId}=await jubian.submitVideo({model:row.model,prompt:params.prompt,images,ratio:params.ratio,durationSec:params.duration_sec,resolution:params.resolution,audio:params.audio,signal:controller.signal,
     ...portraits.length?{timeoutMs:limits.portraitSubmitMs}:{}}));
    mark(row.model);
    for(const charId of portraits)if(store.portrait(charId)?.status==='pending')watchPortrait(charId);
   }else{
    const head=await tos.headObject(params.source.key);if(!head)throw new JubianGenError('source_failed');
    const videoUrl=tos.presignGet(params.source.key,{expiresSec:MEDIAKIT_SOURCE_TTL_SEC});
    ({taskId}=row.kind==='upscale'?await mediakit.submitUpscale({videoUrl,resolution:params.resolution,clientToken:id,signal:controller.signal}):await mediakit.submitErase({videoUrl,...params.region?{region:params.region}:{},clientToken:id,signal:controller.signal}));
   }
  }catch(error){
   const kind=error instanceof JubianGenError?error.kind:error?.name==='MediaKitError'?mediaKitKind(error):error?.name==='TosError'?'source_failed':'timeout';
   if(mediaKit&&kind==='rate_limited'){
    const retryCount=(params.mediaKitRetryCount??0)+1;
    const backoff=limits.mediakitRetryMs*2**Math.min(retryCount-1,10);
    const wait=Math.min(limits.mediakitDeadlineMs,MEDIAKIT_RETRY_MAX_MS,Math.max(backoff,error.retryAfterMs??0)+jitter());
    const retryAt=now()+wait;
    if(retryCount===1)console.error(`[muse-gen] job ${id} ${row.model} rate limited; queued for retry`);
    params.mediaKitRetryCount=retryCount;
    params.mediaKitRetryAt=retryAt;
    if(store.update(id,{status:'queued',params_json:JSON.stringify(params)},['running']))enqueue(row,params);
    return;
   }
   if(row.kind==='video')mark(row.model,kind,error?.status);
   console.error(`[muse-gen] job ${id} submit ${row.model} ${kind}${failureDetail(error)}`);
   if(row.kind==='video'){
    const status=error instanceof JubianGenError?error.status:undefined;
    const notSent=['unsent','source_failed','not_configured'].includes(kind);
    const refused=[400,401,402,403,404,413,422,429].includes(status);
    const admission=notSent?'not_sent':refused?'refused':'unknown';
    const details=error instanceof JubianGenError?error:{};
    const fields=failure(row,params,admission==='unknown'?'uncertain':kind);
    if(admission==='refused'&&kind==='content_rejected')fields.error_text='供应商未通过这次内容审核。';
    else if(admission==='refused'&&kind==='rejected')fields.error_text='供应商拒绝了这次请求；可核实的原因见诊断信息。';
    else if(admission==='not_sent'&&fields.error_kind==='upstream_unavailable')fields.error_text='请求未发送给供应商；可核实的原因见诊断信息。';
    else if(admission==='refused'&&fields.error_kind==='upstream_unavailable')fields.error_text='供应商未接受这次请求；可核实的原因见诊断信息。';
    return finish(row,params,{...fields,...videoAttempt(row,kind,{stage:'supplier_submit',admission,evidence:status?'supplier_http':'transport',status,details})});
   }
   return finish(row,params,failure(row,params,kind));
  }
  // 剧变's request id for the submit rides in `units` to the ledger charge (`upstream_request_id`), for reconciliation by request id.
  if(store.update(id,{upstream_task_id:taskId,...mediaKit?{started_at:now()}:{},...upstreamRequestId?{units_json:JSON.stringify({...parse(row.units_json,{}),upstream_request_id:upstreamRequestId})}:{}},['running']))watch(row,limits.pollMs+jitter(),{accepted:true});
 }
 function confirmMediaCapacity(id,confirmed){
  if(confirmed)mediaConfirmed.add(id);else if(!mediaConfirmed.delete(id))return;
  if(mediaConfirmed.size>mediaPeak){
   mediaPeak=mediaConfirmed.size;
   console.log(`[muse-gen] MediaKit peak confirmed occupancy: ${mediaPeak}/${limits.mediaKit.total}`);
  }
  if(mediaConfirmed.size>=limits.mediaKit.total){
   if(mediaFullSince===null){
    mediaFullSince=now();mediaFullCount++;
    console.log(`[muse-gen] MediaKit shared capacity full: ${mediaConfirmed.size}/${limits.mediaKit.total}`);
   }
  }else if(mediaFullSince!==null){
   const elapsed=Math.max(0,now()-mediaFullSince);mediaFullMs+=elapsed;mediaFullSince=null;
   console.log(`[muse-gen] MediaKit shared capacity no longer confirmed full after ${elapsed} ms`);
  }
 }
 function watch(row,wait,{accepted=false,refetch=false}={}){
  polls.set(row.id,{due:now()+wait,account:row.account_id,misses:0,notFound:0,busy:false});
  if(isMediaKit(row)&&!refetch){
   mediaActive.set(row.id,{kind:row.kind,account:row.account_id});
   if(accepted)confirmMediaCapacity(row.id,true);
  }
 }
 function stopWatching(id){polls.delete(id);mediaActive.delete(id);confirmMediaCapacity(id,false);}
 async function poll(id,entry){
  const row=store.get(id);
  if(!row||row.status!=='running'||!row.upstream_task_id){stopWatching(id);return;}
  const params=parse(row.params_json,{}),deadline=(row.started_at??row.created_at)+(row.kind==='video'?limits.videoDeadlineMs:limits.mediakitDeadlineMs);
  let state;
  try{state=row.provider==='mediakit'?await mediakit.status(row.kind,row.upstream_task_id,{signal:controller.signal}):await jubian.videoStatus(row.upstream_task_id,{signal:controller.signal});}
  catch(error){
   if(closed)return;
   if(isMediaKit(row))confirmMediaCapacity(id,false);
   const missing=error?.kind==='not_found'||error?.code==='not_found';
   if(missing)entry.notFound++;
   entry.misses++;
   if(entry.notFound>=3){stopWatching(id);finish(row,params,{...failure(row,params,'lost'),...row.kind==='video'?videoAttempt(row,'lost',{stage:'supplier_status',admission:'accepted',evidence:'supplier_http',status:404}):{}});return;}
   if(now()>=deadline){stopWatching(id);finish(row,params,{...failure(row,params,'deadline'),...row.kind==='video'?videoAttempt(row,'deadline',{stage:'supplier_status',admission:'accepted',evidence:'transport'}):{}});return;}
   const backoff=Math.min(limits.pollMs*2**Math.min(entry.misses,4),POLL_BACKOFF_MAX_MS);
   entry.due=Math.min(deadline,now()+Math.max(backoff,error?.retryAfterMs??0)+jitter());return;
  }
  if(closed)return;
  entry.misses=0;
  if(state.state==='queued'||state.state==='running'){
   if(isMediaKit(row)){
    if(!state.unconfirmed)mediaActive.set(id,{kind:row.kind,account:row.account_id});
    confirmMediaCapacity(id,!state.unconfirmed);
   }
   if(!state.unconfirmed)entry.notFound=0;
   const observed=providerObservationPatch(row,state,now());
   if(Object.keys(observed).length)store.update(id,observed,['running']);
   if(now()>=deadline){stopWatching(id);finish(row,params,{...failure(row,params,'deadline'),...row.kind==='video'?videoAttempt(row,'deadline',{stage:'supplier_status',admission:'accepted',evidence:'supplier_status'}):{}});return;}
   entry.due=now()+limits.pollMs+jitter();return;
  }
  if(state.state==='succeeded'&&isMediaKit(row)){
   mediaActive.delete(id);
   confirmMediaCapacity(id,false);
   entry.completed={row,params,state};
   return;
  }
  stopWatching(id);
  if(state.state==='succeeded')return completeTask(row,params,state);
  if(row.kind==='video'&&state.state==='output_unavailable')return finish(row,params,{...failure(row,params,'uncertain'),
   error_text:'供应商报告任务完成，但没有可用的视频地址；请核对原单，费用是否已发生未知。',
   ...videoAttempt(row,'output_unavailable',{stage:'supplier_status',admission:'accepted',evidence:'supplier_status',details:{usageTokens:state.tokens}})});
  const content=/sensitive|risk|moderation|policy|审核|违规|敏感/i.test(state.errorCode??'');
  const explicit=state.diagnostic?.code;
  const terminalKind=content?'content_rejected':['InvalidParameter','InvalidParameterValue'].includes(explicit)?'rejected':
   explicit==='insufficient_user_quota'?'upstream_quota':explicit==='RateLimitExceeded'?'rate_limited':'task_failed';
  const outcome=failure(row,params,terminalKind);
  if(row.kind==='video'&&content)outcome.error_text='供应商未通过这次内容审核。';
  else if(row.kind==='video'&&outcome.error_kind==='upstream_unavailable')outcome.error_text='供应商任务失败；可核实的原因见诊断信息。';
  const detail=row.kind==='video'?videoAttempt(row,terminalKind,
   {stage:'supplier_status',admission:'accepted',evidence:'supplier_status',details:{...state.diagnostic,usageTokens:state.tokens}}):{};
  if(Number.isSafeInteger(state.tokens)&&state.tokens>0&&row.kind==='video'){
   const cost=pricing.videoCost({model:row.model,tokens:state.tokens,resolution:params.resolution,quoteFen:row.quote_fen});
   return finish(row,params,{...outcome,...detail,cost_fen:cost.fen,cost_state:cost.fen===null?'unpriced':cost.state,cost_basis:`剧变 ${row.model}，失败但按 token 计费：${state.tokens}`,price_version:cost.version});
  }
  return finish(row,params,{...outcome,...detail});
 }
 // An upscale or erase is charged for what MediaKit produced, as Volcengine charges us (owner, 12-07): the output length MediaKit reports
 // (`mediakit_seconds`) and, for an upscale, the output's frame rate and resolution row by its short edge, read from the stored copy
 // (`output`; the quote's frame rate and the requested resolution when it could not be read). The quote at the source's length is the
 // estimate: without a reported length the job is charged its quote. A reported length 1 s or 2 % away from the quoted one, and an output in
 // another frame-rate or resolution row than the quote's, are logged. A job quoted without a length (before quotes required one) is charged
 // at MediaKit's reported length at the requested resolution, and at its quote when MediaKit reported none.
 function mediakitCost(row,params,units,state,output){
  const quoted=Number.isFinite(units.seconds),reported=Number.isFinite(state.durationSec),log=what=>console.error(`[muse-gen] job ${row.id} ${what}`);
  const recorded={...units,...reported?{mediakit_seconds:state.durationSec}:{},...!quoted&&reported?{seconds:state.durationSec}:{}};
  const name=row.kind==='upscale'?'画质提升':'字幕擦除',length=reported?Math.round(state.durationSec*10)/10:null;
  if(!quoted){
   if(row.kind==='upscale')return {cost:pricing.upscaleCost(state.durationSec,row.quote_fen,params.resolution,state.fps),units:recorded,
    basis:reported?`MediaKit 画质提升标准版，按火山回报 ${length} 秒、${params.resolution}${Number.isFinite(state.fps)?' '+Math.round(state.fps)+'fps':''}`:'MediaKit 画质提升，火山没回时长，按报价估算'};
   return {cost:pricing.eraseCost(state.durationSec,row.quote_fen),units:recorded,basis:reported?`MediaKit 字幕擦除精细化版，按火山回报 ${length} 秒`:'MediaKit 字幕擦除，火山没回时长，按报价估算'};
  }
  if(!reported)return {cost:row.kind==='upscale'?pricing.upscaleCost(undefined,row.quote_fen):pricing.eraseCost(undefined,row.quote_fen),units:recorded,basis:`MediaKit ${name}，火山没回输出时长，按报价扣`};
  if(!near(units.seconds,state.durationSec))log(`output length differs: quoted ${units.seconds} s, MediaKit reported ${state.durationSec} s`);
  if(row.kind==='erase')return {cost:pricing.eraseCost(state.durationSec,row.quote_fen),units:recorded,basis:`MediaKit 字幕擦除精细化版，按火山输出 ${length} 秒`};
  const read=output&&output.failed===undefined?output:null;
  if(!read)log(`output frame rate and size unreadable (${output?.failed??'not stored'}); charged at the quoted frame rate and ${params.resolution}`);
  const outFps=Number.isFinite(read?.fps)?read.fps:null,outRow=read&&Number.isFinite(read.width)?mediakitResolutionOf(read.width,read.height):null;
  if(outFps!==null&&fpsTier(outFps)!==fpsTier(units.fps??0))log(`output frame rate differs: quoted ${units.fps??'unknown'} fps, output ${outFps} fps`);
  if(outRow!==null&&outRow!==params.resolution)log(`output resolution differs: requested ${params.resolution}, output ${read.width}×${read.height} (${outRow})`);
  const fps=outFps??units.fps??null,resolution=outRow??params.resolution;
  return {cost:pricing.upscaleCost(state.durationSec,row.quote_fen,resolution,fps),
   units:{...recorded,...outFps!==null?{output_fps:outFps}:{},...outRow!==null?{output_width:read.width,output_height:read.height}:{}},
   basis:`MediaKit 画质提升标准版，按火山输出 ${length} 秒、${resolution}${Number.isFinite(fps)?' '+Math.round(fps)+'fps':''}`};
 }
 // The stored output's frame rate and size, read through a five-minute signed link; `{failed}` names why it could not be read.
 async function readOutput(key){
  if(!probe)return {failed:'no probe configured'};
  let result;
  // A probe that throws counts as unreadable: the job is still charged, at the quote's frame rate.
  try{result=await probe(tos.presignGet(key,{expiresSec:300}));}catch(error){void error;return {failed:'probe error'};}
  return result&&result.failed===undefined?result:{failed:result?.failed??'no reading'};
 }
 async function completeTask(row,params,state){
  const key=`muse-gen/out/${month(row.created_at)}/${row.id}/0.mp4`;
  const seconds=Number.isFinite(state.durationSec)?state.durationSec:params.duration_sec;
  const units=parse(row.units_json,{});
  // A video is priced from 剧变's reported usage; an upscale or erase from MediaKit's output (mediakitCost), whose frame rate and size are read
  // from the stored copy, so the price is worked out only once the copy is stored or finally lost.
  const priced=output=>{
   if(row.kind!=='video')return mediakitCost(row,params,units,state,output);
   const cost=pricing.videoCost({model:row.model,tokens:state.tokens,resolution:params.resolution,quoteFen:row.quote_fen});
   return {cost,units:{...units,seconds,resolution:params.resolution,...Number.isSafeInteger(state.tokens)?{tokens:state.tokens}:{}},
    basis:Number.isSafeInteger(state.tokens)&&cost.state==='exact'?`剧变 ${row.model}，按 token：${state.tokens}（${params.resolution} ${seconds} 秒）`:`剧变 ${row.model}，供应商没回用量，按报价估算`};
  };
  const fieldsOf=({cost,basis,units:recorded})=>({units_json:JSON.stringify(recorded),cost_fen:cost.fen,cost_state:cost.fen===null?'unpriced':cost.state,cost_basis:basis,price_version:cost.version});
  let head;
  try{head=await fetchInto(key,state.resultUrl,'video/mp4');}
  catch(error){
   void error;if(closed)return;// A restart polls the task again and retries the copy.
   // Read the task again for a fresh address; record a final loss if every copy fails.
   const refetches=Number.isSafeInteger(units.output_refetches)?units.output_refetches:0;
   if(refetches<limits.refetchTries){
    store.update(row.id,{units_json:JSON.stringify({...units,output_refetches:refetches+1})},['running']);
    console.error(`[muse-gen] job ${row.id} output not stored; reading the task again in ${Math.round(limits.refetchMs/1000)} s (${refetches+1} of ${limits.refetchTries})`);
    watch(row,limits.refetchMs,{refetch:true});return;
   }
   const lost=priced(undefined),fields=fieldsOf(lost);
   const costNote=row.kind==='video'?`gateway amount ${fields.cost_fen??'unpriced'} fen (${fields.cost_state}); supplier charge requires reconciliation`:`charged ${fields.cost_fen??'unpriced'} fen, recorded for a refund at the supplier's amount`;
   console.error(`[muse-gen] job ${row.id} output not stored after ${refetches+1} reads of the task; ${costNote}`);
   return finish(row,params,{...fields,units_json:JSON.stringify({...lost.units,output_lost:true}),status:'failed',error_kind:'storage_failed',error_text:row.kind==='video'?TEXT.videoStorageLost:TEXT.storageLost,
    ...row.kind==='video'?videoAttempt(row,'storage_failed',{stage:'output_storage',admission:'accepted',evidence:'gateway_storage',details:{usageTokens:state.tokens}}):{}});
  }
  if(isMediaKit(row)){
   let mismatch;
   try{
    const read=objectKey=>verifyVideo(tos,objectKey,{maxBytes:MEDIAKIT_VIDEO_MAX_BYTES,signal:controller.signal,ffprobe:limits.ffprobe});
    const source=await read(params.source.key);
    const result=await read(key);
    mismatch=mediaKitVideoMismatch(row.kind,source,result);
   }catch(error){
    void error; // Probe failures can include local paths or subprocess diagnostics.
    mismatch='unverified';
   }
   if(closed)return;
   if(mismatch){
    const text={unverified:TEXT.mediaUnverified,duration:TEXT.mediaDuration,frames:TEXT.mediaFrames};
    console.error(`[muse-gen] job ${row.id} ${row.model} MediaKit output rejected (${mismatch})`);
    return finish(row,params,{...fieldsOf(priced(undefined)),status:'failed',error_kind:'media_verification_failed',error_text:text[mismatch],
     cost_fen:0,cost_state:'exact',cost_basis:'成片未通过核对，已退还冻结额度'});
   }
  }
  const settled=priced(row.kind==='upscale'&&Number.isFinite(units.seconds)&&Number.isFinite(state.durationSec)?await readOutput(key):undefined);
  if(closed)return;// A restart polls the task again, copies the output again and reads it again.
  const length=row.kind==='video'?seconds:settled.units.mediakit_seconds??settled.units.seconds;
  const output={ref:`go_${row.id.slice(3)}_0`,kind:'video',key,mime:/^video\//.test(head.contentType??'')?head.contentType:'video/mp4',bytes:head.bytes,...Number.isFinite(length)?{sec:length}:{}};
  return finish(row,params,{...fieldsOf(settled),status:'done',progress:null,outputs_json:JSON.stringify([output])});
 }

 // ---- queues ----
 function release(accountId){const n=(pending.get(accountId)??1)-1;if(n>0)pending.set(accountId,n);else pending.delete(accountId);}
 function enqueue(row,params){
  const item={id:row.id,account:row.account_id};
  if(isMediaKit(row)){
   const retryAt=(params??parse(row.params_json,{})).mediaKitRetryAt??0;
   mediaSubmitAfter=Math.max(mediaSubmitAfter,retryAt);
   item.media={kind:row.kind,createdAt:row.created_at};
  }
  const queue=item.media?mediaQueue:row.kind==='image'?imageQueue:submitQueue;
  queue.push(item);
  pending.set(row.account_id,(pending.get(row.account_id)??0)+1);
 }
 function mediaSubmitReady({media,account},time){
  if(mediaQueueExpired(media.createdAt,time))return true;
  if(time<mediaSubmitAfter||mediaActive.size>=limits.mediaKit.total||polls.size>=limits.pollTracked)return false;
  let sameKind=0,sameAccount=0;
  for(const active of mediaActive.values()){
   if(active.kind===media.kind)sameKind++;
   if(active.account===account)sameAccount++;
  }
  return sameKind<limits.mediaKit[media.kind]&&sameAccount<limits.mediaKit.perAccount;
 }
 function drain(queue,active,room,perAccount,run,count,ready=()=>true){
  for(let i=0;i<queue.length&&room();){
   const item=queue[i];if((active.get(item.account)??0)>=perAccount||!ready(item)){i++;continue;}
   queue.splice(i,1);active.set(item.account,(active.get(item.account)??0)+1);count(1);
   track(run(item.id).catch(error=>{void error;console.error('[muse-gen] job runner failed');}).finally(()=>{
    const n=(active.get(item.account)??1)-1;if(n>0)active.set(item.account,n);else active.delete(item.account);count(-1);if(!polls.has(item.id))mediaActive.delete(item.id);release(item.account);pump();
   }));
  }
 }
 function pump(){
  if(closed)return;
  drain(imageQueue,activeImage,()=>imageRunning<limits.imageTotal,limits.imagePerAccount,runImage,n=>{imageRunning+=n;});
  drain(submitQueue,activeSubmit,()=>submitRunning<limits.submitTotal,limits.submitPerAccount,runSubmit,n=>{submitRunning+=n;});
  drain(mediaQueue,activeMediaSubmit,()=>true,limits.mediaKit.perAccount,runSubmit,n=>{mediaSubmitting+=n;},item=>mediaSubmitReady(item,now()));
 }
 function tick(){
  if(closed)return;
  pump();
  const time=now();
  for(const [id,entry] of polls){
   if(entry.busy||entry.due>time)continue;
   if(entry.completed){
    if(mediaVerifyRunning>=limits.mediakitVerifyTotal)continue;
    const {row,params,state}=entry.completed;
    entry.busy=true;mediaVerifyRunning++;
    track(completeTask(row,params,state).catch(error=>{void error;console.error('[muse-gen] MediaKit completion failed');}).finally(()=>{
     if(polls.get(id)===entry)stopWatching(id);mediaVerifyRunning--;pump();
    }));
    continue;
   }
   if(pollRunning>=limits.pollsInFlight)continue;
   entry.busy=true;pollRunning++;
   // Retain the same due/backoff record while yielding its position to the other accepted tasks.
   polls.delete(id);polls.set(id,entry);
   track(poll(id,entry).catch(error=>{void error;console.error('[muse-gen] poll failed');}).finally(()=>{entry.busy=false;pollRunning--;}));
  }
 }
 function admit(kind,accountId){
  if(!admitting)throw new HttpError(503,'gateway_restarting',TEXT.restarting);
  const queued=kind==='image'?imageQueue.length+imageRunning:submitQueue.length+submitRunning+mediaQueue.length+mediaSubmitting;
  if(queued>=limits.queueTotal||(pending.get(accountId)??0)>=limits.queuePerAccount||kind!=='image'&&polls.size>=limits.pollTracked)throw new HttpError(429,'rate_limited',TEXT.busy,{retryAfter:30});
 }

 function mediaCapacityChoice(kind,accountId,job){
  if(mediaConfirmed.size<limits.mediaKit.total)return;
  let forAccount=0,forKind=0;
  for(const active of mediaActive.values()){
   if(active.account===accountId)forAccount++;
   if(active.kind===kind)forKind++;
  }
  if(forAccount>=limits.mediaKit.perAccount||forKind>=limits.mediaKit[kind]&&limits.mediaKit[kind]<limits.mediaKit.total)return;
  const operation=kind==='erase'?'去字幕':'转高清';
  console.log(`[muse-gen] MediaKit capacity choice offered for ${kind}`);
  throw new HttpError(409,'mediakit_shared_capacity',
   `Muse 的火山去字幕和转高清共享名额已满。这笔尚未提交或冻结额度。你可以继续等 Muse。若这条视频已有你有权限处理的剧变任务，也可以先核对剧变${operation}的报价再选。`,{
    media_capacity:mediaCapacityView(accountId),
    media_options:{
     muse:{fen:job.quote.fen,basis:job.basis,model:job.model},
     jubian:{operation:kind==='erase'?'erase_subtitle':'upscale',requires_source_task:true,quote:null},
    },
   });
 }

 // ---- routes ----
 async function submit(kind,req,res,session,currentSession,answer,offerJubian){
  const body=await readJson(req);
  const receiptOnly=kind==='video'&&body?.receipt_only===true;
  rate(receiptOnly?'jobs':'submit:'+kind,session.id,receiptOnly?limits.jobReadsPerMinute:kind==='image'?limits.imageSubmitsPerMinute:60);
  const requestId=plain(body)?body.request_id:undefined;
  if(body?.receipt_only!==undefined&&(kind!=='video'||body.receipt_only!==true))throw invalid('receipt_only 仅用于核对视频原单');
  // The job's identity is what is generated and charged. Whether a spending card was shown and the labels (project, purpose,
  // episode) may differ on a retry of the same request_id; they never make it a different job.
  const hash=generationIdentity(kind,body);
  // Rows stored before this rule hashed everything except request_id, `carded` included; a retry still matches them with
  // `carded` as sent, flipped or absent.
  const legacy=plain(body)?[body,{...body,carded:true},{...body,carded:false},Object.fromEntries(Object.entries(body).filter(([key])=>key!=='carded'))]
   .map(fields=>sha256(kind+'\n'+canonical(Object.fromEntries(Object.entries(fields).filter(([key])=>key!=='request_id'&&key!=='expected_quote_fen'&&key!=='receipt_only'))))):[];
  const same=row=>row.params_hash===hash||legacy.includes(row.params_hash);
  // A receipt names the asset version an image job makes.
  const versionOf=jobId=>{const found=kind==='image'?videoProjects?.assetVersionByJob(jobId):undefined;return found?{asset:{asset_id:found.asset_id,n:found.n}}:{};};
  // A repeated submit returns the original receipt before any other check, so a client can always recover its job id.
  function existingReceipt(){
   const existing=store.byRequest(session.id,requestId);
   if(!existing)return false;
   if(!same(existing))throw new HttpError(409,'request_conflict','这个 request_id 已经用过，参数不一样');
   if(!receiptOnly)reconcileFinishedClip(existing);
   answer(202,{...receiptView(existing),...versionOf(existing.id)});
   return true;
  }
  if(typeof requestId==='string'&&REQUEST_ID.test(requestId)&&existingReceipt())return;
  if(body?.receipt_only===true)throw new HttpError(404,'receipt_missing','暂未查到已受理原单，请稍后核对；重新生成须重新报价后确认');
  if(!configured(kind))throw new HttpError(503,'gen_not_configured',TEXT.notConfigured);
  const job=await prepare(kind,body,session,{quote:false});
  const stop=await stopList?.check(session.id);if(stop)throw new HttpError(402,'quota_exhausted',stop.reason,{...Number.isSafeInteger(stop.limitFen)?{limit_fen:stop.limitFen,left_fen:Math.max(0,stop.limitFen-stop.usedFen)}:{},...quotaLabels(stop)});
  admit(kind,session.id);
  if(currentSession&&currentSession()?.token!==session.token)throw new HttpError(401,'account_session_expired','登录已失效，请重新登录');
  if(offerJubian&&isMediaKit(job)){
   // Another request with this key may have taken the last slot while its source was being measured.
   if(existingReceipt())return;
   mediaCapacityChoice(kind,session.id,job);
  }
  const id='gj_'+hex(),time=now();
  // The whole clip record is checked before any money is held, so a refused record costs nothing.
  const clip=job.clip?{entrance:'ours',job_id:id,account:session.id,...job.clip,prompt:job.prompt,quote_fen:job.quote.fen,
   model:{model:job.model,resolution:job.params.resolution,ratio:job.params.ratio,seconds:job.params.duration_sec,audio:job.params.audio}}:undefined;
  if(clip)try{videoProjects.checkClip(clip);}catch(error){if(error instanceof VideoProjectError)throw new HttpError(error.status,error.code,error.reason);throw error;}
  // Likewise an asset version: the picture of this job becomes the asset's next version.
  const version=job.asset?{asset_id:job.asset.asset_id,entrance:job.asset.via,job_id:id,account:session.id,prompt:job.prompt,model:job.model,
   files:job.params.refs.map(ref=>ref.ref),quote_fen:job.quote.fen}:undefined;
  if(version)try{videoProjects.checkAssetVersion(version);}catch(error){if(error instanceof VideoProjectError)throw new HttpError(error.status,error.code,error.reason);throw error;}
  const hold=()=>credit?.genHold({account:session.id,requestId:job.requestId,kind,model:job.model,quoteFen:job.quote.fen,
   labels:{...creditLabels(req.headers),...job.project?{project:String(job.project).slice(0,40)}:{},price_version:job.quote.version}});
  const quotaError=refused=>new HttpError(402,'quota_exhausted',refused.reason,{left_fen:refused.left_fen,quota_kind:refused.quota_kind,...refused.need_fen===undefined?{}:{need_fen:refused.need_fen},...refused.lead_name?{lead_name:refused.lead_name}:{}});
  const task={status:'queued',cost_fen:job.quote.fen,cost_state:job.quote.fen===null?'unpriced':'estimated',cost_basis:job.basis,params_json:JSON.stringify(job.params)};
  // A staged job cannot be sent during recovery, including after a rollback to an older gateway.
  const row={id,account_id:session.id,request_id:job.requestId,params_hash:hash,kind,provider:job.provider,model:job.model,project:job.project??null,purpose:job.purpose,episode:job.episode,
   prompt_preview:job.prompt===undefined?null:codePointPrefix(job.prompt,120),prompt_head:job.prompt===undefined?null:codePointPrefix(job.prompt,500),units_json:JSON.stringify(job.units),
   quote_fen:job.quote.fen,carded:job.carded?1:0,outputs_json:'[]',attempts_json:'[]',created_at:time,started_at:time,
   ...clip?CLIP_ADMISSION_FAILED:version?ASSET_ADMISSION_FAILED:GEN_ADMISSION_FAILED,finished_at:time,
   params_json:JSON.stringify(clip?{clip_admission_pending:true,clip_target:{project_id:clip.project_id,episode_id:clip.episode_id,shot_ids:clip.shot_ids}}:version?{asset_admission_pending:true}:{admission_pending:true})};
  if(!store.insert(row)){const existing=store.byRequest(session.id,job.requestId);if(existing&&same(existing)){reconcileFinishedClip(existing);answer(202,{...receiptView(existing),...versionOf(existing.id)});return;}throw new HttpError(409,'request_conflict','这个 request_id 已经用过，参数不一样');}
  if(clip){
   try{videoProjects.insertClip(clip);}catch(error){
    console.error(`[muse-video-projects] clip of job ${id} was not recorded; the job is not sent: ${String(error?.code??error?.name??'error').slice(0,80)}`);
    failAdmission(row,{releaseHold:false});
    throw new HttpError(500,'clip_not_recorded',TEXT.clipNotRecorded);
   }
  }
  if(version){
   try{videoProjects.insertAssetVersion(version);}catch(error){
    console.error(`[muse-video-projects] asset version of job ${id} was not recorded; the job is not sent: ${String(error?.code??error?.name??'error').slice(0,80)}`);
    failAdmission(row,{releaseHold:false});
    throw new HttpError(500,'asset_not_recorded',TEXT.assetNotRecorded);
   }
  }
  let refused;
  try{
   refused=hold();
   if(refused){
    if(clip&&!videoProjects.discardProvisionalOurClip(id)||version&&!videoProjects.discardProvisionalAssetVersion(id)||!store.discardAdmission(id))throw Error('Refused generation admission could not be removed');
   }else if(!store.update(id,{...task,error_kind:null,error_text:null,finished_at:null},['failed'])){
    throw Error('Generation admission could not be completed');
   }
  }catch(error){
   console.error(`[muse-gen] admission of job ${id} failed; the job is not sent: ${String(error?.code??error?.name??'error').slice(0,80)}`);
   failAdmission(row,{releaseHold:!refused});
   throw new HttpError(500,clip?'clip_not_recorded':version?'asset_not_recorded':'job_not_recorded',clip?TEXT.clipNotRecorded:version?TEXT.assetNotRecorded:TEXT.jobNotRecorded);
  }
  if(refused)throw quotaError(refused);
  enqueue({id,kind,provider:job.provider,account_id:session.id,created_at:time},job.params);pump();
  answer(202,{...receiptView(store.get(id),'queued'),...versionOf(id)});
 }
 /** Workbench video quotes include the last same-account/content/target admission, even when its clip was not recorded. Quoting never reserves money. */
 async function quote(kind,req,session,answer){
  rate('quote',session.id,limits.quotesPerMinute);
  if(!configured(kind))throw new HttpError(503,'gen_not_configured',TEXT.notConfigured);
  const body=await readJson(req),job=await prepare(kind,body,session,{quote:true});
  answer(200,{fen:job.quote.fen,yuan:yuan(job.quote.fen),...kind==='video'?{cap_fen:job.quote.capFen??null,cap_yuan:yuan(job.quote.capFen??null)}:{},
   ...job.sourceSeconds===undefined?{}:{source_seconds:job.sourceSeconds},basis:job.basis,model:job.model,
   ...job.portraitFallback?{portrait_fallback:job.portraitFallback}:{},
   ...job.units.workbench_target?{previous_job_id:store.latestWorkbenchJobId(session.id,generationIdentity(kind,body),job.units.workbench_target)}:{}});
 }
 async function estimate(req,session,answer){
  rate('estimate',session.id,60);
  const body=await readJson(req,262144);only(body,['items']);
  if(!Array.isArray(body.items)||!body.items.length||body.items.length>200)throw invalid('items 要有 1–200 项');
  let total=0,capTotal=0,missing;const items=[],named=new Set();
  body.items.forEach((item,index)=>{
   only(item,['model','resolution','ratio','duration_sec','shots','portraits']);
   const entry=typeof item.model==='string'?models.video.models.get(item.model):undefined;if(!entry)throw invalid(`第 ${index+1} 项：没有这个出视频模型`);
   const resolution=item.resolution??VIDEO_DEFAULT_RESOLUTION;if(!entry.resolutions.includes(resolution))throw invalid(`第 ${index+1} 项：这个模型不支持这个分辨率`);
   if(item.ratio!==undefined&&!entry.ratios.includes(item.ratio))throw invalid(`第 ${index+1} 项：这个模型不支持这个比例`);
   if(!entry.durations.includes(item.duration_sec))throw invalid(`第 ${index+1} 项：生成时长可选 ${videoDurationChoices(entry.durations)}`);
   if(!Number.isSafeInteger(item.shots)||item.shots<1||item.shots>10000)throw invalid(`第 ${index+1} 项：shots 要是 1–10000`);
   if(item.portraits!==undefined){
    if(!Array.isArray(item.portraits)||item.portraits.length>entry.maxImages)throw invalid(`第 ${index+1} 项：portraits 最多 ${entry.maxImages} 个`);
    if(new Set(item.portraits).size!==item.portraits.length)throw invalid(`第 ${index+1} 项：人像重复了`);
    for(const charId of item.portraits){
     if(typeof charId!=='string'||!PORTRAIT_ID.test(charId))throw invalid(`第 ${index+1} 项：人像编号不对`);
     if(!store.portrait(charId)||!mayUsePortrait(charId,session.id))throw new HttpError(403,'forbidden',`第 ${index+1} 项：${PORTRAIT_FORBIDDEN}`);
     named.add(charId);
    }
    if(named.size>ESTIMATE_PORTRAITS)throw invalid(`一次估价最多引用 ${ESTIMATE_PORTRAITS} 个不同的人像`);
   }
   const off=entry.unavailable?.reason??(heldUntil(entry.id)!==null?heldReason(heldUntil(entry.id)):null);
   if(off!==null){missing??=`第 ${index+1} 项（${entry.id}）暂不可用：${off}`;items.push({fen:null,yuan:null,basis:`暂不可用：${off}`,unavailable:{reason:off}});return;}
   const q=pricing.video({model:entry.id,seconds:item.duration_sec,resolution,ratio:item.ratio??VIDEO_DEFAULT_RATIO});
   if(q.fen===null){missing??=`第 ${index+1} 项（${entry.id}）算不出价：${q.basis}`;items.push({fen:null,yuan:null,basis:q.basis});return;}
   const fen=q.fen*item.shots,cap=q.capFen*item.shots;total+=fen;capTotal+=cap;
   items.push({fen,yuan:yuan(fen),cap_fen:cap,cap_yuan:yuan(cap),basis:`${entry.id} ${resolution} ${item.duration_sec} 秒 × ${item.shots} 条，每条约 ${money(q.fen)}（按剧变价目估算）`});
  });
  const fallback=[];
  for(const charId of named){const row=await portraitState(charId);if(row.status==='failed')fallback.push(fallbackEntry(row));}
  answer(200,{...missing?{fen:null,yuan:null,cap_fen:null,cap_yuan:null,basis:missing,items}:{fen:total,yuan:yuan(total),cap_fen:capTotal,cap_yuan:yuan(capTotal),basis:`共 ${items.length} 项，按剧变价目估算`,items},
   ...fallback.length?{portrait_fallback:fallback}:{}});
 }
 async function getJob(id,session,answer){
  rate('jobs',session.id,limits.jobReadsPerMinute);
  const row=/^gj_[0-9a-f]{24}$/.test(id)?store.get(id):undefined;
  if(!row)throw new HttpError(404,'not_found','没有这条生成记录');
  if(row.account_id!==session.id&&!(await viewers?.canSee(session.id,row.account_id)))throw new HttpError(403,'forbidden',FORBIDDEN);
  if((row.kind==='video'||row.kind==='image')&&row.error_kind==='upstream_unavailable')await jubianCatalog();
  reconcileFinishedClip(row);
  answer(200,await jobView(row,{list:false,viewer:session.id}));
 }
 async function listJobs(search,session,answer,{ownOnly=false}={}){
  rate('jobs',session.id,limits.jobReadsPerMinute);
  const allowed=['state','kind','from','to','cursor','q','who','project','limit','id','project_id','ids'],params={};
  for(const [key,value] of search){if(!allowed.includes(key)||Object.hasOwn(params,key))throw invalid(`查询参数 ${key} 不对`);params[key]=value;}
  // Registered clips identify these personal originals; labels, list windows and the generic read's reconciliation do not.
  if(params.project_id!==undefined||params.ids!==undefined){
   const ids=params.ids?.split(',')??[];
   if(params.kind!=='video'||!/^pj_[0-9a-f]{16}$/.test(params.project_id??'')||ids.length<1||ids.length>50||
    ids.some(id=>!/^gj_[0-9a-f]{24}$/.test(id))||Object.keys(params).some(key=>!['kind','project_id','ids'].includes(key)))
    throw invalid('本人视频片段查询只收 kind=video、project_id 和 1–50 个逗号分隔的原单号');
   if(!videoProjects)throw new HttpError(503,'unavailable','项目归属暂时读不到');
   try{await readableVideoProject(videoProjects,viewers,params.project_id,session.id);}
   catch(error){if(error instanceof VideoProjectError)throw new HttpError(error.status,error.code,error.reason);throw error;}
   const items=[];
   for(const id of new Set(ids)){
    const row=store.get(id);
    if(!row||row.kind!=='video'||row.account_id!==session.id||!GEN_STATES.includes(row.status))continue;
    const clip=videoProjects.clipByJob(id);
    if(!clip||clip.entrance!=='ours'||clip.account!==session.id||clip.project_id!==params.project_id)continue;
    const target=await generationClipTarget(row,{store:videoProjects,viewers,viewer:session.id});
    if(!target||target.project_id!==params.project_id)continue;
    items.push({job_id:id,kind:'video',state:row.status,...row.status==='running'?generationObservation(row):{},clip_target:target});
   }
   answer(200,{items,next:null,window:null});return;
  }
  // An exact media read has no time window and never reconciles video clips or reads the provider catalogue.
  if(params.id!==undefined){
   if(!/^gj_[0-9a-f]{24}$/.test(params.id)||!['erase','upscale'].includes(params.kind)||Object.keys(params).some(key=>!['id','kind'].includes(key)))throw invalid('按原单号查询只收 id 和去字幕或转高清的 kind');
   const row=store.get(params.id);
   if(!row||row.kind!==params.kind||ownOnly&&row.account_id!==session.id){answer(200,{items:[],next:null,window:null});return;}
   if(row.account_id!==session.id&&!(await viewers?.canSee(session.id,row.account_id)))throw new HttpError(403,'forbidden',FORBIDDEN);
   answer(200,{items:[await jobView(row,{list:true,viewer:session.id})],next:null,window:null});return;
  }
  const who=params.who||session.id;if(!ACCOUNT.test(who))throw invalid('who 不对');
  if(params.state&&!GEN_STATES.includes(params.state))throw invalid('state 不对');
  if(params.kind&&!GEN_KINDS.includes(params.kind))throw invalid('kind 不对');
  const q=params.q?text(params.q,{max:50,name:'q'})?.toLowerCase():undefined,project=params.project?text(params.project,{max:100,name:'project'}):undefined;
  const limit=params.limit===undefined?20:Number(params.limit);if(!Number.isSafeInteger(limit)||limit<1||limit>50||params.limit!==undefined&&!/^\d+$/.test(params.limit))throw invalid('limit 要是 1–50');
  const time=value=>{if(/^\d{1,16}$/.test(value))return Number(value);if(!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value))throw invalid('时间要带时区');const ms=Date.parse(value);if(!Number.isFinite(ms))throw invalid('时间不对');return ms;};
  const filters=sha256(JSON.stringify([who,params.state??'',params.kind??'',project??'',q??'',params.from??'',params.to??''])).slice(0,16);
  let from,to,before;
  if(params.cursor){
   let cursor;try{cursor=JSON.parse(Buffer.from(params.cursor,'base64url').toString('utf8'));}catch{throw invalid('cursor 不对');}
   if(!plain(cursor)||cursor.f!==filters)throw new HttpError(400,'cursor_mismatch','筛选条件变了，请从第一页重新查');
   if(![cursor.c,cursor.from,cursor.to].every(Number.isSafeInteger)||typeof cursor.i!=='string'||cursor.i.length>40)throw invalid('cursor 不对');
   ({from,to}=cursor);before={createdAt:cursor.c,id:cursor.i};
  }else{
   to=params.to===undefined?now():time(params.to);from=params.from===undefined?to-7*86400000:time(params.from);
   if(from>to)throw invalid('from 要早于 to');
   if(to-from>31*86400000)from=to-31*86400000;
  }
  if(who!==session.id&&!(await viewers?.canSee(session.id,who)))throw new HttpError(403,'forbidden',FORBIDDEN);
  const match=row=>(!params.state||row.status===params.state)&&(!params.kind||row.kind===params.kind)&&(!project||row.project===project)&&(!q||String(row.prompt_head??'').toLowerCase().includes(q));
  const page=store.list({accountId:who,from,to,before,match,limit,scanLimit:limits.scanLimit});
  const next=page.next?Buffer.from(JSON.stringify({c:page.next.createdAt,i:page.next.id,f:filters,from,to})).toString('base64url'):null;
  for(const row of page.rows)reconcileFinishedClip(row);
  answer(200,{items:await Promise.all(page.rows.map(row=>jobView(row,{list:true,viewer:session.id}))),next,window:{from:iso(from),to:iso(to)}});
 }
 async function media(req,session,answer,beforeLink){
  rate('media',session.id,120);
  const body=await readJson(req);only(body,['refs','size']);
  if(!Array.isArray(body.refs)||!body.refs.length||body.refs.length>120)throw invalid('refs 要有 1–120 个');
  const size=body.size??'full';if(!['full','thumb'].includes(size))throw invalid('size 要是 full 或 thumb');
  const jobs=store.getMany(body.refs.filter(ref=>typeof ref==='string'&&/^go_[0-9a-f]{24}_[0-9]{1,2}$/.test(ref)).map(ref=>'gj_'+ref.slice(3,27)));
  const seen=new Map(),expires=Math.floor(now()/1000)+3600;
  const allowed=async owner=>{if(owner===session.id)return true;if(!seen.has(owner))seen.set(owner,!!(await viewers?.canSee(session.id,owner)));return seen.get(owner);};
  const items=[];
  for(const ref of body.refs){
   const miss=(code,reason)=>items.push({ref,ok:false,code,reason});
   if(typeof ref!=='string'||!REF.test(ref)){miss('not_found','没有这个文件');continue;}
   let object;
   if(ref.startsWith('gi_')){const row=store.input(ref);if(!row||row.account_id!==session.id){miss('not_found','没有这个文件');continue;}object={key:row.key,kind:row.kind,mime:row.mime,bytes:row.bytes};}
   else{
    const row=jobs.get('gj_'+ref.slice(3,27));
    if(!row){miss('not_found','没有这条生成记录');continue;}
    if(!(await allowed(row.account_id))){miss('forbidden',FORBIDDEN);continue;}
    if(row.status!=='done'){miss('not_ready',row.status==='failed'||row.status==='canceled'||row.status==='uncertain'?'这条生成没有成品':'还在生成，还没有成品');continue;}
    object=parse(row.outputs_json,[]).find(item=>item.ref===ref);
    if(!object){miss('not_found','没有这个文件');continue;}
    if(object.gone){miss('gone','文件已经按保留期删了');continue;}
   }
   if(!tos){miss('unavailable','签名链接暂时出不来，请稍后再试');continue;}
   const process=size==='thumb'&&thumbs?object.kind==='image'?'image/resize,w_480':'video/snapshot,t_1000,f_jpg,w_480':undefined;
   beforeLink?.();
   let url;try{url=tos.presignGet(object.key,{expiresSec:3600,...process?{process}:{}});}catch(error){void error;miss('unavailable','签名链接暂时出不来，请稍后再试');continue;}
   items.push({ref,ok:true,url,expires_at:expires,kind:object.kind,mime:object.mime,bytes:object.bytes,...Number.isFinite(object.w)?{width:object.w}:{},...Number.isFinite(object.h)?{height:object.h}:{},
    ...Number.isFinite(object.sec)?{duration_sec:object.sec}:{},...size==='thumb'?{thumb:!!process}:{}});
  }
  answer(200,{items});
 }
 async function upload(req,session,answer){
  rate('upload',session.id,60);
  if(!tos)throw new HttpError(503,'gen_not_configured',TEXT.notConfigured);
  if(!admitting)throw new HttpError(503,'gateway_restarting',TEXT.restarting);
  const body=await readJson(req);only(body,['kind','mime','bytes','sha256']);
  if(!['image','video'].includes(body.kind))throw invalid('kind 要是 image 或 video');
  if(!UPLOAD_MIMES[body.kind].includes(body.mime))throw invalid(body.kind==='image'?'图片只收 PNG、JPEG、WebP':'视频只收 MP4、MOV');
  const max=body.kind==='image'?IMAGE_MAX_BYTES:VIDEO_MAX_BYTES;
  if(!Number.isSafeInteger(body.bytes)||body.bytes<1||body.bytes>max)throw invalid(body.kind==='image'?'图片要小于 20 MB':'视频要小于 2 GB');
  if(typeof body.sha256!=='string'||!/^[0-9a-f]{64}$/.test(body.sha256))throw invalid('sha256 要是 64 位小写十六进制');
  const ref='gi_'+hex(),key=`muse-gen/in/${month(now())}/${ref}.${MIME_EXT[body.mime]}`;
  const signed=tos.presignPut(key,{expiresSec:900,contentType:body.mime,contentLength:body.bytes});
  store.addInput({ref,account_id:session.id,key,kind:body.kind,mime:body.mime,bytes:body.bytes,sha256:body.sha256});
  answer(200,{ref,put_url:signed.url,headers:signed.headers,expires_at:Math.floor(now()/1000)+900});
 }
 async function quotaView(session,answer){
  rate('quota',session.id,60);
  const q=stopList?await stopList.quota(session.id):{month:null,limitFen:null,usedFen:null,unpriced:null,blocked:false,enforced:false,generatedAt:null,stale:true};
  answer(200,{period:'month',month:q.month,limit_fen:q.limitFen,used_fen:q.usedFen,left_fen:q.limitFen===null?null:Math.max(0,q.limitFen-(q.usedFen??0)),unpriced:q.unpriced??null,enforced:!!q.enforced,
   blocked:q.blocked,...q.blocked?{reason:q.reason,...quotaLabels(q)}:{},as_of:iso(q.generatedAt),stale:q.stale});
 }
 async function modelList(session,answer){
  rate('models',session.id,60);
  const ids=await jubianCatalog(),visible=id=>!!jubian?.configured()&&(!ids||ids.has(id));
  // `chain` is the order `muse-image` picks its one model from by ratio, count and references; `current` is the first of it.
  const chain=models.image.chain.filter(id=>visible(id)&&!models.image.models.get(id).unavailable),current=chain[0]??null;
  const imageModels=[...models.image.models.values()].filter(entry=>visible(entry.id));
  const union=(list,key)=>[...new Set(list.flatMap(entry=>entry[key]))];
  // An image model's `ratios` and `resolutions` are the ones it can make now; `specs` lists every size with `available` or `unavailable` and why.
  const offered=entry=>{
   const specs=specsOf(entry),open=specs.filter(spec=>spec.available);
   return {ratios:RATIOS.filter(r=>open.some(spec=>spec.ratio===r)),resolutions:IMAGE_RESOLUTIONS.filter(r=>open.some(spec=>spec.resolution===r)),
    specs:specs.map(spec=>({ratio:spec.ratio,resolution:spec.resolution,...spec.size?{size:spec.size}:{},status:spec.available?'available':'unavailable',...spec.reason?{reason:spec.reason}:{}}))};
  };
  const inChain=chain.map(id=>({...models.image.models.get(id),...offered(models.image.models.get(id))}));
  answer(200,{
   image:{logical:{id:IMAGE_LOGICAL,default:true,chain,current,switches:false,ratios:RATIOS.filter(r=>union(inChain,'ratios').includes(r)),
     resolutions:IMAGE_RESOLUTIONS.filter(r=>union(inChain,'resolutions').includes(r)),counts:union(inChain,'counts').sort((a,b)=>a-b)},
    catalog:{read_at:imageCatalog.at===null?null:iso(imageCatalog.at),...imageCatalog.error?{reason:imageCatalog.error}:{}},
    models:imageModels.map(entry=>({id:entry.id,price:imagePrice(entry),...statusView(entry),...entry.note?{note:entry.note}:{},...entry.quality?{quality:entry.quality}:{},stats:statsOf('image',entry.id),...offered(entry),counts:entry.counts}))},
   video:{...models.video.resolutionNote?{resolution_note:models.video.resolutionNote}:{},models:[...models.video.models.values()].filter(entry=>visible(entry.id)).map(entry=>({id:entry.id,price:videoPrice(entry.id),...statusView(entry),...entry.note?{note:entry.note}:{},...entry.quality?{quality:entry.quality}:{},stats:statsOf('video',entry.id),ratios:entry.ratios,durations:entry.durations,resolutions:entry.resolutions,audio:entry.audio,capabilities:videoCapabilities(entry)}))},
   upscale:mediakit?{resolutions:models.upscale.resolutions,max_seconds:limits.mediakitMaxSeconds,price:upscalePrice(),
    prices:models.upscale.resolutions.map(resolution=>({resolution,yuan_per_unit:upscalePerSecond(resolution)}))}:null,
   erase:mediakit?{max_seconds:limits.mediakitMaxSeconds,price:{unit:'second',yuan_per_unit:MEDIAKIT_PRICES.erasePerMinute/60,basis:`精细化版每分钟 ¥${MEDIAKIT_PRICES.erasePerMinute}，${SETTLED_BY_OUTPUT}`}}:null,
  });
 }

 return {
  /** Answer one `/api/muse/gen/*` request for an authenticated session.
   * @param {import('node:http').IncomingMessage} req Request.
   * @param {import('node:http').ServerResponse} res Response.
   * @param {object} context `{path, session, currentSession?}`; `currentSession()` returns the live session or null.
   * @returns {Promise<void>} Resolves after the answer is written.
   */
  async handle(req,res,{path,session,currentSession}){
   const answer=(status,value,headers={})=>{if(res.headersSent||res.destroyed)return;res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff',...headers});res.end(JSON.stringify(value));};
   try{
    const sub=path.slice('/api/muse/gen/'.length),method=req.method,url=new URL(req.url,'http://localhost');
    const expect=verb=>{if(method!==verb)throw new HttpError(405,'method_not_allowed','请求方法不对');};
    if(sub==='media-capacity'){expect('GET');if(!configured('erase'))throw new HttpError(503,'gen_not_configured',TEXT.notConfigured);rate('media-capacity',session.id,120);answer(200,mediaCapacityView(session.id));return;}
    if(sub==='models'){expect('GET');await modelList(session,answer);return;}
    if(sub==='quota'){expect('GET');await quotaView(session,answer);return;}
    if(sub==='jobs'){expect('GET');await listJobs(url.searchParams,session,answer);return;}
    if(sub.startsWith('jobs/')){expect('GET');await getJob(sub.slice(5),session,answer);return;}
    if(sub==='media'){expect('POST');await media(req,session,answer);return;}
    if(sub==='upload'){expect('POST');await upload(req,session,answer);return;}
    if(sub==='video/estimate'){expect('POST');await estimate(req,session,answer);return;}
    if(sub==='portraits'){if(method==='POST')await addPortrait(req,session,answer);else{expect('GET');await listPortraits(url.searchParams,session,answer);}return;}
    if(sub.startsWith('portraits/')){expect('GET');await getPortrait(sub.slice(10),session,answer);return;}
    const [kind,action,...rest]=sub.split('/');
    if(GEN_KINDS.includes(kind)&&!rest.length&&(action===undefined||action==='quote')){expect('POST');if(action)await quote(kind,req,session,answer);else await submit(kind,req,res,session,currentSession,answer,url.searchParams.get('capacity')==='offer');return;}
    throw new HttpError(404,'not_found','接口不存在');
   }catch(error){
    if(error instanceof HttpError){answer(error.status,{code:error.code,reason:error.reason,...error.extra.retryAfter?{}:error.extra},error.status===429?{'retry-after':String(error.extra.retryAfter??60)}:error.status===405?{allow:'GET, POST'}:{});return;}
    console.error('[muse-gen] request failed: '+String(error?.code??error?.name??'error').replace(/[^A-Za-z0-9_.-]/g,'').slice(0,40));answer(500,{code:'gen_failed',reason:'生成服务出错了，请稍后再试'});
   }
  },
  /**
   * Answer one read for another door on this gateway (gen-mcp.mjs) through the route's own code, so it has the same views, permissions and per-account limits.
   * `what` is `models`, `quota`, `jobs` (`search` is the route's query, without `who`), `job` (`id`; only the account's own job, anyone else's reads as missing)
   * or `links` (`refs`; signed links as `POST media` answers them).
   * @param {string} what The read.
   * @param {{id?:string, search?:URLSearchParams, refs?:string[]}} input Its input.
   * @param {{id:string}} session The account that reads.
   * @param {{beforeLink?:()=>void}} [options] Called before each output signature; a throw aborts the read.
   * @returns {Promise<{status:number, value:object}>} The route's status and JSON answer; a refusal is `{code, reason}` under its status.
   */
  async read(what,{id,search=new URLSearchParams(),refs}={},session,{beforeLink}={}){
   let outcome;const answer=(status,value)=>{outcome={status,value};};
   try{
    if(what==='models')await modelList(session,answer);
    else if(what==='quota')await quotaView(session,answer);
    else if(what==='jobs'){if(search.has('who'))throw invalid('查询参数 who 不对');await listJobs(search,session,answer,{ownOnly:true});}
    else if(what==='job'){
     const row=/^gj_[0-9a-f]{24}$/.test(id)?store.get(id):undefined;
     if(!row||row.account_id!==session.id)throw new HttpError(404,'not_found','没有这条生成记录');
     await getJob(id,session,answer);
    }
    // `media` reads its JSON from the request, so the refs travel as a request body.
    else if(what==='links')await media({headers:{'content-type':'application/json'},async*[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify({refs}));}},session,answer,beforeLink);
    else throw new HttpError(404,'not_found','接口不存在');
   }catch(error){
    if(!(error instanceof HttpError))throw error;
    return {status:error.status,value:{code:error.code,reason:error.reason}};
   }
   return outcome;
  },
  /**
   * Where a completed job's output is stored, for the knowledge base's copy (kb-assets-http.mjs). No account check: the caller holds the service token.
   * @param {string} ref A `go_` output ref.
   * @returns {{key:string, kind:string}|undefined} The storage key and kind, or undefined when the job is not done, the ref is unknown or the file was removed.
   */
  outputObject(ref){
   const row=store.get('gj_'+ref.slice(3,27));
   const found=row?.status==='done'?parse(row.outputs_json,[]).find(item=>item.ref===ref):undefined;
   return found&&!found.gone?{key:found.key,kind:found.kind}:undefined;
  },
  /**
   * The video models a video submit accepts, with the durations, resolutions and ratios each makes, as the submit checks them.
   * @returns {Array<{id:string, durations:number[], resolutions:string[], ratios:string[]}>} Models in table order.
   */
  videoModels(){return [...models.video.models.values()].map(entry=>({id:entry.id,durations:[...entry.durations],resolutions:[...entry.resolutions],ratios:[...entry.ratios]}));},
  /**
   * A picture made by a completed image job, for an asset version (video-projects-http.mjs): who made it and where it is stored.
   * @param {string} ref A `go_` output ref.
   * @returns {{account:string, key:string}|undefined} The job's account and the storage key, or undefined for another kind, an unfinished
   *   job, an unknown ref or a removed file.
   */
  imageOutput:imageOutputOf,
  /**
   * Sign a picture made by a completed image job for a reader the caller has already let read the asset it belongs to.
   * @param {string} ref A `go_` output ref.
   * @returns {{url:string, expires_at:number}|undefined} An hour's link, or undefined for anything {@link imageOutput} does not find or without storage.
   */
  presignImage(ref){
   const found=tos?imageOutputOf(ref):undefined;
   return found&&{url:tos.presignGet(found.key,{expiresSec:3600}),expires_at:now()+3600000};
  },
  /**
   * Sign a stored output of a completed video job for a reader who has project access.
   * @param {{key:string, jobId:string, account:string}} target The clip's recorded storage key, generation job and account.
   * @returns {{url:string, expires_at:number}|undefined} The link, or undefined for any other key or without storage.
   */
  presignOutput({key,jobId,account}){
   if(!tos||!key.startsWith('muse-gen/out/')||key.split('/')[3]!==jobId)return undefined;
   const row=store.get(jobId);
   if(row?.kind!=='video'||row.status!=='done'||row.account_id!==account||!parse(row.outputs_json??'[]',[]).some(output=>output?.key===key))return undefined;
   return {url:tos.presignGet(key,{expiresSec:3600}),expires_at:now()+3600000};
  },
  /** Recover jobs, settle held final costs and restore our unfinished clips and asset versions before starting generation.
   * Clip write failures remain logged and retry on authorized job/receipt reads or startup, without settling or copying again. A ledger failure prevents dispatch.
   * @returns {{interrupted:number, uncertain:number, queued:number, polling:number}} Recovery counts.
   * @throws {Error} Job or ledger recovery fails.
   */
  start(){
   for(const row of store.pendingAdmissions()){
    try{failAdmission(row);}catch(error){console.error(`[muse-gen] admission of job ${row.id} could not be recovered: ${String(error?.code??error?.name??'error').slice(0,80)}`);}
   }
   const recovered=store.recover({queueTotal:limits.queueTotal,queuePerAccount:limits.queuePerAccount,interrupted:TEXT.interrupted,uncertain:TEXT.uncertain});
   credit?.reconcileGenHolds((account,requestId)=>store.byRequest(account,requestId));
   for(const clip of videoProjects?.pendingOurClips()??[]){
    const row=store.get(clip.job_id);
    if(!row||row.kind!=='video'||row.account_id!==clip.account){
     console.error('[muse-video-projects] clip '+clip.id+' recovery skipped a missing or mismatched job');
     continue;
    }
    reconcileFinishedClip(row,clip);
   }
   for(const version of videoProjects?.pendingAssetVersions()??[]){
    const row=store.get(version.job_id);
    if(!row||row.kind!=='image'||row.account_id!==version.account){
     console.error('[muse-video-projects] asset version of job '+version.job_id+' recovery skipped a missing or mismatched job');
     continue;
    }
    if(parse(row.params_json,{}).asset_admission_pending===true)continue;
    if(row.status==='uncertain'&&version.state==='uncertain')continue;
    if(['done','failed','canceled','uncertain'].includes(row.status))syncFinishedVersion(row.id,row);
   }
   const queued=store.queued(2*limits.queueTotal);for(const row of queued)enqueue(row);
   const running=store.runningWithTask();for(const row of running)watch(row,jitter());
   if(running.length>limits.pollTracked)console.error(`[muse-gen] restored ${running.length} accepted provider tasks above the admission threshold ${limits.pollTracked}; all retained for polling`);
   timer=setInterval(tick,limits.tickMs);timer.unref?.();pump();holdCheck?.start();
   return {...recovered,queued:queued.length,polling:running.length};
  },
  /**
   * Record on a finished job the amount its `gen:<account>:<request_id>` ledger charge now holds from 剧变's own charge: `cost_micros` takes
   * it, `cost_fen` its whole-fen ceiling and `cost_state` `exact`, and the basis ends with the amount in yuan to four decimals. Chat keys, unknown or unfinished jobs and a closed relay change nothing.
   * @param {{key:string,micros:number}} charge Ledger charge key and its amount in micro-yuan, as `onSupplierSettled` (credit.mjs) passes them.
   * @returns {boolean} Whether a job record changed.
   */
  supplierSettled({key,micros}){
   const [kind,accountId,requestId]=key.split(':');
   if(closed||kind!=='gen'||requestId===undefined)return false;
   const row=store.byRequest(accountId,requestId);if(!row)return false;
   return store.update(row.id,{cost_micros:micros,cost_fen:Math.ceil(micros/MICROS_PER_FEN),cost_state:'exact',cost_basis:supplierBasis(row.cost_basis,micros)},['done','failed','canceled']);
  },
  /**
   * Record that an image's charge settled at its quote because 剧变 logged no amount above ¥0 within the image wait (credit.mjs):
   * the job's cost becomes that amount, final, with no 剧变 amount (`cost_micros` stays empty).
   * @param {{key:string,micros:number}} charge Ledger charge key and the quote in micro-yuan, as `onSupplierQuoted` passes them.
   * @returns {boolean} Whether a job record changed.
   */
  supplierQuoted({key,micros}){
   const [kind,accountId,requestId]=key.split(':');
   if(closed||kind!=='gen'||requestId===undefined)return false;
   const row=store.byRequest(accountId,requestId);if(!row)return false;
   return store.update(row.id,{cost_fen:Math.ceil(micros/MICROS_PER_FEN),cost_state:'exact',cost_basis:quotedBasis(row.cost_basis)},['done','failed','canceled']);
  },
  /**
   * Take one read of 剧变's image catalogue (gen-image-catalog.mjs): the sizes it lists open the matching `specs`; a failed read keeps the
   * last good catalogue and records why, which `/models` shows while no read has succeeded.
   * @param {{specs?:{model:string,ratio:string,resolution:string,width:number,height:number}[], at?:number, error?:string}} result A read.
   * @returns {void}
   */
  setImageCatalog({specs,at,error}){imageCatalog=Array.isArray(specs)?{specs,at,error:null}:{...imageCatalog,error:imageCatalog.specs?null:error??'剧变的生图目录这次没读到'};},
  /** Refuse new submits and uploads (shutdown begins). @returns {void} */
  stopAdmission(){admitting=false;},
  /** Stop timers, abort provider calls (unanswered paid calls become `uncertain`), wait briefly for writes, close the database. @returns {Promise<void>} */
  async close(){
   if(closed)return;closed=true;admitting=false;clearInterval(timer);holdCheck?.stop();controller.abort();
   for(const watch of portraitWatches.values())clearTimeout(watch);portraitWatches.clear();
   await Promise.race([Promise.allSettled([...inflight,holdCheck?.idle()]),delay(limits.closeWaitMs)]);
   store.close();
  },
  /** The checker of holds whose outcome is unknown (gen-hold-check.mjs), for the ledger's administrator routes; undefined without the ledger. @returns {object|undefined} The checker. */
  holds(){return closed?undefined:holdCheck;},
  /** Health view without ids, prompts or URLs. @returns {object} Queue sizes and part states. */
  status(){return {images:{queued:imageQueue.length,running:imageRunning},submits:{queued:submitQueue.length+mediaQueue.length,running:submitRunning+mediaSubmitting},polls:{tracked:polls.size,running:pollRunning},
   mediaKit:{confirmed:mediaConfirmed.size,tracked:mediaActive.size,queued:mediaQueue.length,limit:limits.mediaKit.total,peak:mediaPeak,fullCount:mediaFullCount,
    fullMs:mediaFullMs+(mediaFullSince===null?0:Math.max(0,now()-mediaFullSince))},
   configured:{image:configured('image'),video:configured('video'),upscale:configured('upscale'),erase:configured('erase')},pricing:pricing.status?.()};},
 };
}

/** Open the relay from the environment: database, 剧变 client, TOS and MediaKit (each optional), prices; then recover jobs.
 * @param {object} options `{env, accountFile, globalModels, stopList, credit?, viewers, tosModule:{createTosClient, loadTosConfig}, mediaKitModule:{createMediaKit, loadMediaKitConfig}, now?}`.
 * @returns {Promise<object>} Started relay.
 * @throws {Error} Invalid settings, model table or database.
 */
export async function openGenRelay({env=process.env,accountFile,globalModels,stopList,credit,viewers,videoProjects,tosModule,mediaKitModule,taskOfRequest,now=Date.now}){
 const config=resolveGenConfig(env,{accountFile});
 const models=validateGenModels(applyGenNotes(applyGenUnavailable(config.modelsFile?JSON.parse(await readFile(config.modelsFile,'utf8')):DEFAULT_GEN_MODELS,config.unavailable??new Map()),config.notes??new Map()));
 // Storage and MediaKit are optional parts: bad or missing settings turn their routes off instead of stopping the gateway.
 const optional=(name,build)=>{try{return build();}catch(error){void error;console.error(`[muse-gen] ${name} settings are invalid; that part of generation is off`);return undefined;}};
 const tosConfig=optional('Storage',()=>tosModule?.loadTosConfig(env)),mediaKitConfig=optional('MediaKit',()=>mediaKitModule?.loadMediaKitConfig(env));
 const tos=tosConfig&&optional('Storage',()=>tosModule.createTosClient(tosConfig)),mediakit=mediaKitConfig&&optional('MediaKit',()=>mediaKitModule.createMediaKit(mediaKitConfig));
 const jubian=createJubianGen({globalModels,baseUrl:config.jubianBaseUrl});
 const pricing=createGenPricing({now,quotaPerYuan:models.quotaPerYuan,videoCapMarginPercent:config.videoCapMarginPercent});
 const store=await openGenStore(config.dbFile,{now});
 try{
  // The keyless price list is fetched only when 剧变 is configured; startup waits at most 3 s for it.
  if(jubian.configured())await Promise.race([pricing.ready(),delay(3000)]);
  const relay=createGenRelay({store,jubian,tos,mediakit,pricing,stopList,credit,viewers,videoProjects,probe:url=>probeVideo(url,config.ffprobe),models,thumbs:config.thumbs,now,taskOfRequest,holdCheckLimits:{auto:config.holdCheckAuto},limits:{mediaKit:config.mediaKit,ffprobe:config.ffprobe,imageTotal:config.imageTotal,imagePerAccount:config.imagePerAccount,mediakitMaxSeconds:config.mediakitMaxSeconds,refusedHoldMs:config.refusedHoldMs,refetchTries:config.refetchTries,refetchMs:config.refetchMs,portraitMaxBytes:config.portraitMaxBytes,portraitCheckMs:config.portraitCheckMs,
   portraitCheckTries:config.portraitCheckTries,portraitSubmitMs:config.portraitSubmitMs}});
  const recovered=relay.start();
  console.log(`[muse-gen] ready: storage ${tos?'on':'off'}, MediaKit ${mediakit?'on':'off'}, 剧变 ${jubian.configured()?'on':'off'}; recovered ${recovered.queued} queued, ${recovered.polling} polling, ${recovered.uncertain} uncertain`);
  return relay;
 }catch(error){store.close();throw error;}
}
