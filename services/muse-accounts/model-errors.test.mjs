import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {modelFailure,readModelFailure,readModelRefusal,upstreamRefusalDetail} from './model-errors.mjs';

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
  [{message:'Content Exists Risk',type:'invalid_request_error'},'content_risk'],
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

test('the server-side refusal detail keeps the provider code, type and at most 120 message characters',async()=>{
 assert.deepEqual(upstreamRefusalDetail(JSON.stringify({error:{code:'invalid_parameter_error',type:'invalid_request_error',message:'The content field\n is   required. '+'x'.repeat(200)}})),
  {code:'invalid_parameter_error',type:'invalid_request_error',message:('The content field is required. '+'x'.repeat(200)).slice(0,120)});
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
