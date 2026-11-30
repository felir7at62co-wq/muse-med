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
// Fixed `invalid_request_error` categories, checked in this order; each names what the caller can change.
const invalidRequestReasons=[
 ['content_risk',/content exists risk|\bcontent[\s_-]*(?:risk|filter|policy|moderation)\b|\b(?:sensitive|unsafe|moderation)\b|data_inspection_failed|内容(?:安全|审核|违规)|敏感/i,
  'Upstream invalid_request: the provider\'s content check refused this request. 内容没通过供应商的内容审核；改写相关内容后重试，或换一个模型。'],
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
 * An `invalid_request_error` also carries `reason` (`content_risk`, `empty_content`, `tool_sequence`, `image` or `parameter`)
 * and that reason's fixed message when the provider's code, type, param or message names one; otherwise the generic message.
 * @param {number} status Provider HTTP status.
 * @param {string} body Complete response body, or empty for an oversized or malformed response.
 * @returns {object} OpenAI-compatible error containing no provider-controlled text.
 */
export function modelFailure(status,body){
 let parsed;try{parsed=JSON.parse(body);}catch{parsed=undefined;}
 const error=parsed?.error??parsed;
 const fields=error&&typeof error==='object'?['code','type','message'].map(key=>typeof error[key]==='string'?error[key]:''):[];
 const detail=fields.join(' '),tags=fields.slice(0,2);
 let code='upstream_error';
 // 剧变 (new-api) answers a model it has no channel for with 503 `model_not_found` "No available channel for model …"; retrying cannot help.
 if(status>=400&&(tags.includes('model_not_found')||/\bno available channel\b/i.test(detail)))code='model_unavailable';
 // 剧变 (new-api) answers an exhausted upstream balance with 403 `insufficient_user_quota`; that is a supplier balance, not a credential failure.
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
  const param=error&&typeof error==='object'&&typeof error.param==='string'&&error.param.length?'param '+error.param:'';
  const found=invalidRequestReasons.find(([,pattern])=>pattern.test(detail+' '+param));
  if(found)return {error:{code,reason:found[0],message:found[2]}};
 }
 return {error:{code,message:messages[code]}};
}

/** The provider's own refusal fields for the server-side metadata row only: `code`, `type` and the first 120 characters of
 * `message`, whitespace collapsed; a body that is not a JSON error contributes its first 120 characters as `message`.
 * @param {string} body Complete response body.
 * @returns {{code:string|null,type:string|null,message:string|null}} Provider-controlled text that must never reach a client.
 */
export function upstreamRefusalDetail(body){
 let parsed;try{parsed=JSON.parse(body);}catch{parsed=undefined;}
 const error=parsed?.error??parsed;
 const text=(value,limit)=>typeof value==='number'&&Number.isFinite(value)?String(value):typeof value==='string'&&value.trim().length?value.replace(/\s+/g,' ').trim().slice(0,limit):null;
 if(error&&typeof error==='object'&&!Array.isArray(error))return {code:text(error.code,64),type:text(error.type,64),message:text(error.message,120)};
 return {code:null,type:null,message:text(body,120)};
}

/** Consume at most 64 KiB of an upstream refusal for classification and the server-side detail.
 * @param {import('node:http').IncomingMessage} response Provider response.
 * @returns {Promise<{failure:object,detail:object}>} Fixed public failure and the provider's own fields; an oversized body is
 * unclassified and its detail is `{code:null,type:null,message:null,oversized:true}`.
 */
export async function readModelRefusal(response){
 const chunks=[];let size=0;
 for await(const chunk of response){
  size+=chunk.length;
  if(size>65536)return {failure:modelFailure(response.statusCode,''),detail:{code:null,type:null,message:null,oversized:true}};
  chunks.push(chunk);
 }
 const body=Buffer.concat(chunks).toString('utf8');
 return {failure:modelFailure(response.statusCode,body),detail:upstreamRefusalDetail(body)};
}

/** Consume at most 64 KiB of an upstream refusal for classification.
 * @param {import('node:http').IncomingMessage} response Provider response.
 * @returns {Promise<object>} Fixed public failure; oversized bodies remain unclassified.
 */
export async function readModelFailure(response){
 return (await readModelRefusal(response)).failure;
}
