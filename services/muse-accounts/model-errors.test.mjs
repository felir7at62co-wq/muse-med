import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {modelFailure,readModelFailure,readModelRefusal,payloadTooLarge,upstreamRefusalDetail} from './model-errors.mjs';

test('provider refusals preserve distinct recovery codes without echoing private diagnostics',()=>{
 const cases=[
  [429,{code:'insufficient_quota',message:'synthetic-private-key balance exhausted'},'insufficient_quota'],
  [429,{message:'Rate limit exceeded for synthetic-private-key'},'rate_limit_exceeded'],
  [429,{message:'Your credit balance is running low for account org-synthetic-private-key',type:'exceeded_current_quota_error'},'insufficient_quota'],
  [429,{message:'Your credit balance is running low synthetic-private-key'},'insufficient_quota'],
  [429,{message:'Your account synthetic-private-key is not active',type:'exceeded_current_quota_error'},'insufficient_quota'],
  [400,{message:'max_tokens exceeds maximum supported output'},'output_limit_exceeded'],
  [400,{message:'maximum context length exceeded'},'context_length_exceeded'],
  [400,{message:'余额不足 synthetic-private-key'},'insufficient_quota'],
  [400,{message:'检查配置或额度 synthetic-private-key'},'invalid_request_error'],
  [400,{message:'Unsupported thinking type synthetic-private-key'},'invalid_request_error'],
  [403,{code:'insufficient_quota'},'insufficient_quota'],
  [403,{message:'Insufficient user quota, remaining quota: ¥-14.74 (synthetic-private-key)'},'insufficient_quota'],
  [403,{message:'Not allowed to read remaining quota'},'authentication_error'],
  [401,{code:'insufficient_quota'},'insufficient_quota'],
  [403,{code:'quota_exceeded'},'insufficient_quota'],
  [401,{message:'synthetic-private-key'},'authentication_error'],
  [500,{message:'synthetic-private-key insufficient quota'},'upstream_error'],
 ];
 for(const [status,error,code]of cases){const failure=modelFailure(status,JSON.stringify({error}));assert.equal(failure.error.code,code);assert.doesNotMatch(JSON.stringify(failure),/synthetic-private-key/);}
 assert.equal(modelFailure(429,'not JSON').error.code,'rate_limit_exceeded');
});

test('oversized provider diagnostics remain bounded and cannot change classification',async()=>{
 const response=Readable.from([Buffer.alloc(65536,32),Buffer.from('{"error":{"code":"insufficient_quota"}}')]);response.statusCode=400;
 assert.equal((await readModelFailure(response)).error.code,'invalid_request_error');
 const ordinary=Readable.from([Buffer.from('{"error":{"code":"insufficient_quota"}}')]);ordinary.statusCode=429;
 assert.equal((await readModelFailure(ordinary)).error.code,'insufficient_quota');
});

test('a 403 that reports an exhausted upstream balance is a quota failure, not a credential failure',()=>{
 assert.equal(modelFailure(403,'{"error":{"message":"用户额度不足, 剩余额度: ＄-11.896806","type":"new_api_error","code":"insufficient_user_quota"}}').error.code,'insufficient_quota');
 assert.equal(modelFailure(403,'{"error":{"message":"余额不足"}}').error.code,'insufficient_quota');
 assert.equal(modelFailure(403,'{"error":{"code":"invalid_api_key"}}').error.code,'authentication_error');
 assert.equal(modelFailure(401,'').error.code,'authentication_error');
});

test('an invalid request names a fixed reason the caller can act on, never the provider text',()=>{
 const cases=[
  [{message:'The content field is a required field.',type:'invalid_request_error',code:'invalid_parameter_error'},'empty_content'],
  [{message:'An assistant message with tool_calls must be followed by tool messages'},'tool_sequence'],
  [{message:'Image format not supported'},'image'],
  [{message:'Range of n should be [1, 1]',param:'n',code:'integer_below_min_value'},'parameter'],
 ];
 for(const [error,reason]of cases){
  const failure=modelFailure(400,JSON.stringify({error:{...error,message:error.message+' synthetic-private-text'}}));
  assert.equal(failure.error.code,'invalid_request_error');assert.equal(failure.error.reason,reason);
  assert.doesNotMatch(JSON.stringify(failure),/synthetic-private-text|Content Exists|required field/);
 }
 const plain=modelFailure(400,JSON.stringify({error:{message:'检查配置 synthetic-private-text'}}));
 assert.equal(plain.error.reason,undefined);assert.equal(plain.error.message,'Upstream invalid_request. 请联系管理员检查模型参数。');
 assert.equal(modelFailure(429,JSON.stringify({error:{message:'Content Exists Risk'}})).error.reason,undefined);
});

test('the server-side refusal detail keeps fields intact for the redactor',async()=>{
 const message='The content field\n is   required. '+'x'.repeat(200);
 assert.deepEqual(upstreamRefusalDetail(JSON.stringify({error:{code:'invalid_parameter_error',type:'invalid_request_error',message}})),
  {code:'invalid_parameter_error',type:'invalid_request_error',message});
 assert.deepEqual(upstreamRefusalDetail(JSON.stringify({error:{code:503,message:'No available channel'}})),{code:'503',type:null,message:'No available channel'});
 assert.deepEqual(upstreamRefusalDetail('<html> bad gateway </html>'),{code:null,type:null,message:'<html> bad gateway </html>'});
 assert.deepEqual(upstreamRefusalDetail(''),{code:null,type:null,message:null});
 const big=Readable.from([Buffer.alloc(65536,32),Buffer.from('{"error":{"message":"late"}}')]);big.statusCode=400;
 assert.deepEqual((await readModelRefusal(big)).detail,{code:null,type:null,message:null,oversized:true});
 const ordinary=Readable.from([Buffer.from('{"error":{"message":"The content field is a required field."}}')]);ordinary.statusCode=400;
 const read=await readModelRefusal(ordinary);assert.equal(read.failure.error.reason,'empty_content');assert.equal(read.detail.message,'The content field is a required field.');
});

test('a supplier with no channel for the model is model_unavailable, which retrying cannot fix',()=>{
 const body=JSON.stringify({error:{code:'model_not_found',type:'new_api_error',message:'No available channel for model kimi-k3.1-pro under group default (distributor)'}});
 assert.equal(modelFailure(503,body).error.code,'model_unavailable');assert.equal(modelFailure(404,body).error.code,'model_unavailable');
 assert.equal(modelFailure(503,JSON.stringify({error:{message:'no available channel for this model'}})).error.code,'model_unavailable');
 assert.equal(modelFailure(503,JSON.stringify({error:{code:'upstream_error',message:'busy'}})).error.code,'upstream_error');
 assert.ok(!modelFailure(503,body).error.message.includes('kimi'),'the provider text is never echoed');
});

test('a content-check refusal is content_filter naming an image, the text or the input, never the provider text',()=>{
 const suffix='；原样重发不会过：去掉或换掉最近读进来的图片、改写敏感描写，或换一个模型。';
 const cases=[
  [{code:'data_inspection_failed',type:'data_inspection_failed',message:'An error occurred in model serving, error message is: [Input image [1] data may contain inappropriate content.]'},
   {reason:'image',image_index:1,message:'Upstream content filter refused the input. 供应商内容审核拒收了请求里的第 2 张图片'+suffix}],
  [{code:'data_inspection_failed',type:'data_inspection_failed',message:'Input image data may contain inappropriate content.'},
   {reason:'image',message:'Upstream content filter refused the input. 供应商内容审核拒收了请求里的图片'+suffix}],
  [{code:'data_inspection_failed',type:'data_inspection_failed',message:'Input text data may contain inappropriate content.'},
   {reason:'text',message:'Upstream content filter refused the input. 供应商内容审核拒收了请求里的文字'+suffix}],
  [{code:'data_inspection_failed',type:'data_inspection_failed',message:'An error occurred in model serving, error message is: [Input data may contain inappropriate content.]'},
   {reason:'input',message:'Upstream content filter refused the input. 供应商内容审核拒收了这次请求的内容'+suffix}],
  [{message:'Content Exists Risk',type:'invalid_request_error'},{reason:'input',message:'Upstream content filter refused the input. 供应商内容审核拒收了这次请求的内容'+suffix}],
 ];
 for(const [error,expected]of cases){
  const failure=modelFailure(400,JSON.stringify({error:{...error,message:error.message+' synthetic-private-text'}}));
  assert.deepEqual(failure,{error:{code:'content_filter',...expected}});
  assert.doesNotMatch(JSON.stringify(failure),/synthetic-private-text|inappropriate|Content Exists/);
 }
 assert.equal(modelFailure(429,JSON.stringify({error:{message:'Content Exists Risk'}})).error.code,'rate_limit_exceeded','only a refusal that would be invalid_request_error');
});

test('a request over a size limit is payload_too_large, naming the size and the limit the gateway knows',async()=>{
 const advice='；原样重发不会过：去掉或压缩会话里的图片、精简上下文，或重开会话后重试。';
 const vercel=JSON.stringify({error:{code:'upstream_rejected_request',type:'invalid_request_error',message:'Upstream rejected the request: Request Entity Too Large FUNCTION_PAYLOAD_TOO_LARGE fra1::synthetic-private-text'}});
 assert.deepEqual(modelFailure(400,vercel,{requestBytes:8105772}),
  {error:{code:'payload_too_large',request_bytes:8105772,message:'Payload too large. 请求 7.7 MB，超过了供应商的请求大小上限'+advice}});
 assert.deepEqual(modelFailure(413,''),{error:{code:'payload_too_large',message:'Payload too large. 请求超过了供应商的请求大小上限'+advice}});
 assert.equal(modelFailure(400,JSON.stringify({error:{message:'payload too large'}})).error.code,'payload_too_large');
 assert.deepEqual(payloadTooLarge({limitBytes:24*1024*1024}),
  {code:'payload_too_large',limit_bytes:25165824,message:'Payload too large. 请求超过 24 MB 上限'+advice});
 assert.deepEqual(payloadTooLarge({requestBytes:1.5*1024*1024,limitBytes:1024*1024}),
  {code:'payload_too_large',request_bytes:1572864,limit_bytes:1048576,message:'Payload too large. 请求 1.5 MB，超过 1 MB 上限'+advice});
 const read=Readable.from([Buffer.from(vercel)]);read.statusCode=400;
 assert.equal((await readModelRefusal(read,{requestBytes:42})).failure.error.request_bytes,42);
});
