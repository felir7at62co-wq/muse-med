/** Allowlisted model failures keep retry decisions without exposing upstream diagnostics. */
const messages={
 authentication_error:'Upstream authentication failed. 请联系管理员检查模型凭据。',
 insufficient_quota:'Upstream insufficient_quota. 请联系管理员检查模型余额或套餐。',
 rate_limit_exceeded:'Upstream rate limit exceeded. 请求过于频繁，请稍后重试。',
 context_length_exceeded:'Upstream context length exceeded. 请缩短上下文后重试。',
 output_limit_exceeded:'Upstream invalid_request: output token limit exceeded. 请联系管理员检查输出上限。',
 invalid_request_error:'Upstream invalid_request. 请联系管理员检查模型参数。',
 upstream_error:'Upstream server error. 模型服务暂不可用，请稍后重试。',
};

/** Classify a bounded provider refusal into a fixed public code and message.
 * @param {number} status Provider HTTP status.
 * @param {string} body Complete response body, or empty for an oversized or malformed response.
 * @returns {object} OpenAI-compatible error containing no provider-controlled text.
 */
export function modelFailure(status,body){
 return publicModelFailure(status,parseError(body));
}

function parseError(body){
 let parsed;try{parsed=JSON.parse(body);}catch{parsed=undefined;}
 return parsed?.error??parsed;
}

const quotaCodes=new Set(['insufficient_quota','insufficient_balance','quota_exceeded']);

// Only an explicit supplier refusal can turn HTTP 400 into a model switch.
function explicitQuota(error){
 if(!error||typeof error!=='object'||Array.isArray(error))return false;
 const tags=[error.code,error.type].filter(tag=>tag!=null&&tag!=='');
 if(tags.some(tag=>!quotaCodes.has(tag)&&tag!=='invalid_request_error'))return false;
 return tags.some(tag=>quotaCodes.has(tag))||typeof error.message==='string'
  &&/^(?:(?:当前)?(?:账号|账户|帐户)?(?:已欠费|欠费|余额不足|(?:配额|额度)(?:已用尽|已耗尽))|insufficient[ _-](?:balance|quota|credits?))[。！!.]?$/i.test(error.message.trim());
}

function publicModelFailure(status,error){
 const fields=error&&typeof error==='object'?['code','type','message'].map(key=>typeof error[key]==='string'?error[key]:''):[];
 const detail=fields.join(' '),tags=fields.slice(0,2);
 let code='upstream_error';
 const quotaTag=tags.some(tag=>quotaCodes.has(tag));
 if(status===403&&(quotaTag||/^Insufficient user quota,\s*remaining quota:\s*¥-?\d+(?:\.\d+)?(?:\s|$)/i.test(fields[2]??'')))code='insufficient_quota';
 else if(status===401||status===403)code='authentication_error';
 else if(status>=400&&status<500){
  if(status===402||quotaTag||((status===400||status===429)&&explicitQuota(error)))code='insufficient_quota';
  else if(tags.some(tag=>['rate_limit_exceeded','rate_limit_error','too_many_requests'].includes(tag))
   ||/\b(?:rate[\s_-]+limit|(?:tokens?|requests?) per (?:minute|second))\b|请求(?:频率|速率)|并发.*(?:上限|限制)/i.test(detail))code='rate_limit_exceeded';
  else if(/\bcontext[\s_-]+(?:length|window)[\s_-]+(?:exceeded|overflow)\b|\bmaximum context length\b|上下文.*(?:超过|超出|上限)/i.test(detail))code='context_length_exceeded';
  else if(tags.includes('output_limit_exceeded')||/\b(?:max_tokens|max_completion_tokens|max_output_tokens|output[\s_-]+(?:token[\s_-]+)?limit)\b.{0,80}\b(?:exceed\w*|too (?:large|high)|greater than|at most|maximum)\b/i.test(detail))code='output_limit_exceeded';
  else if(/\binsufficient[\s_-]+(?:quota|balance|credits?)\b|\b(?:quota|usage[\s_-]+limit)[\s_-]+(?:exceeded|exhausted|reached)\b|\bexceed(?:ed|s)? (?:your |the )?(?:current )?quota\b|\b(?:balance|credits?)[\s_-]+(?:exhausted|depleted)\b|余额不足|(?:额度|配额).*(?:已用尽|耗尽)/i.test(detail))code='insufficient_quota';
  else code=status===429?'rate_limit_exceeded':'invalid_request_error';
 }
 return {error:{code,message:messages[code]}};
}

/** Consume at most 64 KiB of an upstream refusal for classification.
 * @param {import('node:http').IncomingMessage} response Provider response.
 * @returns {Promise<object>} Fixed public failure; oversized bodies remain unclassified.
 */
export async function readModelFailure(response){
 return (await readModelFailureDetails(response)).failure;
}

/** Read a bounded refusal and identify explicitly rejected supplier API keys.
 * @param {import('node:http').IncomingMessage} response Provider response.
 * @returns {Promise<{failure: object, credentialsRejected: boolean, paymentRequired: boolean}>} Sanitized failure and confirmed rejection flags.
 */
export async function readModelFailureDetails(response){
 const chunks=[];let size=0;
 for await(const chunk of response){size+=chunk.length;if(size>65536)return {failure:modelFailure(response.statusCode,''),credentialsRejected:false,paymentRequired:false};chunks.push(chunk);}
 const error=parseError(Buffer.concat(chunks).toString('utf8'));
 const credentialsRejected=response.statusCode===401&&error!==null&&typeof error==='object'&&!Array.isArray(error)
  &&['invalid_api_key','invalid_api_key_error'].includes(error.code)
  &&(error.type==null||['authentication_error','invalid_api_key','invalid_api_key_error'].includes(error.type));
 const failure=publicModelFailure(response.statusCode,error);
 const paymentRequired=failure.error.code==='insufficient_quota'
  &&(response.statusCode===403||(response.statusCode===400&&explicitQuota(error)));
 return {failure,credentialsRejected,paymentRequired};
}
