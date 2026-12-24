/** Allowlisted model failures keep retry decisions without exposing upstream diagnostics. */
const messages={
 authentication_error:'Upstream authentication failed. 请联系管理员检查模型凭据。',
 insufficient_quota:'Upstream insufficient_quota. 请联系管理员检查模型余额或套餐。',
 rate_limit_exceeded:'Upstream rate limit exceeded. 请求过于频繁，请稍后重试。',
 context_length_exceeded:'Upstream context length exceeded. 请缩短上下文后重试。',
 output_limit_exceeded:'Upstream invalid_request: output token limit exceeded. 请联系管理员检查输出上限。',
 invalid_request_error:'Upstream invalid_request. 请联系管理员检查模型参数。',
 upstream_error:'Upstream server error. 模型服务暂不可用，请稍后重试。',
 model_unavailable:'Upstream model unavailable. 供应商暂时没有这个模型的通道，请换一个模型。',
};
// A provider's content check refusing the input; 剧变's flash channels answer 400 `data_inspection_failed` "Input image [1] data may contain inappropriate content".
const contentRefusal=/content exists risk|\bcontent[\s_-]*(?:risk|filter|policy|moderation)\b|\b(?:sensitive|unsafe|moderation)\b|data_inspection_failed|inappropriate content|内容(?:安全|审核|违规)|敏感/i;
// A provider or its host refusing the request body's size; 剧变's abliterated channel answers 400 "Request Entity Too Large FUNCTION_PAYLOAD_TOO_LARGE".
const sizeRefusal=/\b(?:request entity|payload|request body|body) too large\b|\bfunction_payload_too_large\b|failed to buffer the request body|请求体?(?:过大|太大)/i;
const MIB=1024*1024;

/** Public failure for a content-check refusal: `reason` says whether an image, the text or the input as a whole was refused,
 * and `image_index` is the provider's zero-based count of the refused image when it names one; no provider text is kept.
 * @param {string} detail The provider's code, type and message joined.
 * @returns {object} `{code:'content_filter', reason, image_index?, message}`.
 */
function contentFilter(detail){
 const named=/\bimage\s*\[(\d{1,4})\]/i.exec(detail)?.[1];
 const reason=/\bimages?\b|图片|图像/i.test(detail)?'image':/\binput text\b|\btext data\b|文本|文字/i.test(detail)?'text':'input';
 const index=reason==='image'&&named!==undefined?Number(named):undefined;
 const what=reason==='image'?(index===undefined?'请求里的图片':`请求里的第 ${index+1} 张图片`):reason==='text'?'请求里的文字':'这次请求的内容';
 return {code:'content_filter',reason,...index===undefined?{}:{image_index:index},
  message:`Upstream content filter refused the input. 供应商内容审核拒收了${what}；原样重发不会过：去掉或换掉最近读进来的图片、改写敏感描写，或换一个模型。`};
}

/** Public failure for a request body that is over a size limit.
 * @param {object} size What is known about the size.
 * @param {number} [size.requestBytes] Bytes of the refused request, when known.
 * @param {number} [size.limitBytes] The limit it went over, when known; the gateway's own limit is always known, a provider's is not.
 * @returns {object} `{code:'payload_too_large', request_bytes?, limit_bytes?, message}`.
 */
export function payloadTooLarge({requestBytes,limitBytes}={}){
 const known=value=>Number.isSafeInteger(value)&&value>0;
 const mib=value=>(value%MIB===0?String(value/MIB):(value/MIB).toFixed(1))+' MB';
 const what=known(limitBytes)?(known(requestBytes)?`请求 ${mib(requestBytes)}，超过 ${mib(limitBytes)} 上限`:`请求超过 ${mib(limitBytes)} 上限`)
  :known(requestBytes)?`请求 ${mib(requestBytes)}，超过了供应商的请求大小上限`:'请求超过了供应商的请求大小上限';
 return {code:'payload_too_large',...known(requestBytes)?{request_bytes:requestBytes}:{},...known(limitBytes)?{limit_bytes:limitBytes}:{},
  message:`Payload too large. ${what}；原样重发不会过：去掉或压缩会话里的图片、精简上下文，或重开会话后重试。`};
}

// Fixed `invalid_request_error` categories, checked in this order; each names what the caller can change.
const invalidRequestReasons=[
 ['empty_content',/\bcontent\b.{0,40}\b(?:required|empty|null|missing)\b|\b(?:empty|null|missing)\b.{0,20}\bcontent\b|内容(?:为空|不能为空)/i,
  'Upstream invalid_request: a message has empty content. 有一条消息内容为空，供应商拒收；补上内容或去掉这条消息后重试。'],
 ['tool_sequence',/\btool[\s_-]*calls?\b|\btool_call_id\b|\btool (?:message|result)s?\b|\bfunction[\s_-]*call/i,
  'Upstream invalid_request: tool calls and tool results do not match. 工具调用和工具结果对不上；检查最近的工具调用是否都有对应结果。'],
 ['image',/\bimages?\b|\bimage_url\b|\bvision\b|\bmultimodal\b|图片|图像/i,
  'Upstream invalid_request: an image was refused. 有图片被供应商拒收（格式、尺寸或数量）；去掉或压缩图片后重试。'],
 ['parameter',/\b(?:parameter|param|argument|field)\b|\bunsupported\b|\bnot supported\b|\binvalid[\s_-]*(?:value|parameter)\b|\brange of\b|_(?:below_min|above_max)_value\b/i,
  'Upstream invalid_request: the provider refused a request parameter. 供应商拒收了一个请求参数；请联系管理员检查模型参数。'],
];

/** Classify a bounded provider refusal into a fixed public code and message.
 * A 4xx that would be `invalid_request_error` is `payload_too_large` for a 413 or a size refusal, and `content_filter` for a
 * content-check refusal (see contentFilter); otherwise it also carries `reason` (`empty_content`, `tool_sequence`, `image` or
 * `parameter`) and that reason's fixed message when the provider's code, type, param or message names one, else the generic message.
 * @param {number} status Provider HTTP status.
 * @param {string} body Complete response body, or empty for an oversized or malformed response.
 * @param {object} [request] What the gateway knows about the refused request.
 * @param {number} [request.requestBytes] Bytes forwarded to the provider, reported by `payload_too_large`.
 * @returns {object} OpenAI-compatible error containing no provider-controlled text.
 */
export function modelFailure(status,body,{requestBytes}={}){
 let parsed;try{parsed=JSON.parse(body);}catch{parsed=undefined;}
 const error=parsed?.error??parsed;
 const fields=error&&typeof error==='object'?['code','type','message'].map(key=>typeof error[key]==='string'?error[key]:''):[];
 const detail=fields.join(' '),tags=fields.slice(0,2);
 let code='upstream_error';
 // 剧变 (new-api) answers a model it has no channel for with 503 `model_not_found` "No available channel for model …"; retrying cannot help.
 if(status>=400&&(tags.includes('model_not_found')||/\bno available channel\b/i.test(detail)))code='model_unavailable';
 // 剧变 (new-api) answers an exhausted upstream balance with 403 `insufficient_user_quota`; that is a supplier balance, not a credential failure.
 else if(status===403&&(tags.includes('quota_exceeded')||/^Insufficient user quota,\s*remaining quota:\s*¥-?\d+(?:\.\d+)?(?:\s|$)/i.test(fields[2]??'')))code='insufficient_quota';
 else if((status===401||status===403)&&(tags.some(tag=>['insufficient_quota','insufficient_user_quota','insufficient_balance'].includes(tag))||/余额不足|额度不足/.test(detail)))code='insufficient_quota';
 else if(status===401||status===403)code='authentication_error';
 else if(status>=400&&status<500){
  // Moonshot (Kimi) behind 剧变 answers an empty supplier account with 429 `exceeded_current_quota_error` and "credit balance is running low".
  if(status===402||tags.some(tag=>['insufficient_quota','insufficient_balance','quota_exceeded','exceeded_current_quota_error'].includes(tag))
   ||/\bcredit balance is (?:running low|too low|insufficient|exhausted)\b/i.test(detail))code='insufficient_quota';
  else if(tags.some(tag=>['rate_limit_exceeded','rate_limit_error','too_many_requests'].includes(tag))
   ||/\b(?:rate[\s_-]+limit|(?:tokens?|requests?) per (?:minute|second))\b|请求(?:频率|速率)|并发.*(?:上限|限制)/i.test(detail))code='rate_limit_exceeded';
  else if(/\bcontext[\s_-]+(?:length|window)[\s_-]+(?:exceeded|overflow)\b|\bmaximum context length\b|上下文.*(?:超过|超出|上限)/i.test(detail))code='context_length_exceeded';
  else if(tags.includes('output_limit_exceeded')||/\b(?:max_tokens|max_completion_tokens|max_output_tokens|output[\s_-]+(?:token[\s_-]+)?limit)\b.{0,80}\b(?:exceed\w*|too (?:large|high)|greater than|at most|maximum)\b/i.test(detail))code='output_limit_exceeded';
  else if(/\binsufficient[\s_-]+(?:quota|balance|credits?)\b|\b(?:quota|usage[\s_-]+limit)[\s_-]+(?:exceeded|exhausted|reached)\b|\bexceed(?:ed|s)? (?:your |the )?(?:current )?quota\b|\b(?:balance|credits?)[\s_-]+(?:exhausted|depleted)\b|余额不足|(?:额度|配额).*(?:已用尽|耗尽)/i.test(detail))code='insufficient_quota';
  else code=status===429?'rate_limit_exceeded':'invalid_request_error';
 }
 if(code==='invalid_request_error'){
  if(status===413||sizeRefusal.test(detail))return {error:payloadTooLarge({requestBytes})};
  if(contentRefusal.test(detail))return {error:contentFilter(detail)};
  const param=error&&typeof error==='object'&&typeof error.param==='string'&&error.param.length?'param '+error.param:'';
  const found=invalidRequestReasons.find(([,pattern])=>pattern.test(detail+' '+param));
  if(found)return {error:{code,reason:found[0],message:found[2]}};
 }
 return {error:{code,message:messages[code]}};
}

/** Extract refusal fields for the server-side metadata observer to redact and clip.
 * A body that is not a JSON error supplies the message.
 * @param {string} body Complete response body.
 * @returns {{code:string|null,type:string|null,message:string|null}} Provider-controlled text that must never reach a client.
 */
export function upstreamRefusalDetail(body){
 let parsed;try{parsed=JSON.parse(body);}catch{parsed=undefined;}
 const error=parsed?.error??parsed;
 const text=value=>typeof value==='number'&&Number.isFinite(value)?String(value):typeof value==='string'&&value.trim().length?value:null;
 if(error&&typeof error==='object'&&!Array.isArray(error))return {code:text(error.code),type:text(error.type),message:text(error.message)};
 return {code:null,type:null,message:text(body)};
}

/** Consume at most 64 KiB of an upstream refusal for classification and the server-side detail.
 * @param {import('node:http').IncomingMessage} response Provider response.
 * @param {object} [request] What the gateway knows about the refused request (see modelFailure).
 * @returns {Promise<{failure:object,detail:object}>} Fixed public failure and the provider's own fields; an oversized body is
 * unclassified and its detail is `{code:null,type:null,message:null,oversized:true}`.
 */
export async function readModelRefusal(response,request){
 const chunks=[];let size=0;
 for await(const chunk of response){
  size+=chunk.length;
  if(size>65536)return {failure:modelFailure(response.statusCode,'',request),detail:{code:null,type:null,message:null,oversized:true}};
  chunks.push(chunk);
 }
 const body=Buffer.concat(chunks).toString('utf8');
 return {failure:modelFailure(response.statusCode,body,request),detail:upstreamRefusalDetail(body)};
}

/** Consume at most 64 KiB of an upstream refusal for classification.
 * @param {import('node:http').IncomingMessage} response Provider response.
 * @returns {Promise<object>} Fixed public failure; oversized bodies remain unclassified.
 */
export async function readModelFailure(response){
 return (await readModelRefusal(response)).failure;
}
