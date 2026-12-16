/** MediaKit client: request bodies Jingliu sent in production, status mapping, and every failure path through a fake fetch. */
import assert from 'node:assert/strict';
import {inspect} from 'node:util';
import test from 'node:test';
import {MediaKitError,createMediaKit,loadMediaKitConfig} from './volc-mediakit.mjs';

const apiKey='AKLT-mediakit-test-key-0001',NOW=1_800_000_000_000,BASE='https://mediakit.cn-beijing.volces.com/api/v1';
const source='https://muse.tos-cn-beijing.volces.com/muse-gen/in/202611/gi_x.mp4?X-Tos-Signature=abcdef0123456789abcdef0123456789abcdef0123456789';
const json=(status,data)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
const hang=(_url,init)=>new Promise((_resolve,reject)=>init.signal.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true}));
function kit(handler,extra={}){
 const calls=[];
 const fetchImpl=async(url,init)=>{calls.push({url,init,body:init.body===undefined?undefined:JSON.parse(init.body)});return handler(url,init,calls.length);};
 return {mk:createMediaKit({apiKey,resolution:'1080p',scene:'aigc',fetchImpl,now:()=>NOW,timeoutMs:50,...extra}),calls};
}
function assertClean(error){
 const text=[error.message,JSON.stringify(error),String(error.stack)].join('\n');
 for(const secret of [apiKey,'X-Tos-Signature','https://'])assert.ok(!text.includes(secret),`error text leaks ${secret}`);
}
async function rejectsWith(promise,code){
 const error=await promise.then(()=>assert.fail('expected a rejection'),error=>error);
 assert.ok(error instanceof MediaKitError,`MediaKitError, got ${error?.name}: ${error?.message}`);
 assert.equal(error.code,code);assertClean(error);return error;
}
const accepted=()=>json(200,{success:true,task_id:'amk-tool-enhance-video-1703200',request_id:'20260415150000F6DE4C24A6A0D94B7FF1'});

test('submitUpscale posts the standard enhance-video body with the Bearer key',async()=>{
 const {mk,calls}=kit(accepted);
 assert.deepEqual(await mk.submitUpscale({videoUrl:source}),{taskId:'amk-tool-enhance-video-1703200'});
 const [{url,init,body}]=calls;
 assert.equal(url,`${BASE}/tools/enhance-video`);assert.equal(init.method,'POST');assert.equal(init.redirect,'manual');
 assert.equal(init.headers.authorization,`Bearer ${apiKey}`);assert.equal(init.headers['content-type'],'application/json');
 assert.ok(init.signal instanceof AbortSignal);
 assert.deepEqual(body,{video_url:source,scene:'aigc',resolution:'1080p'});
 await mk.submitUpscale({videoUrl:source,resolution:'2k',clientToken:'job_01'});
 assert.deepEqual(calls[1].body,{video_url:source,scene:'aigc',resolution:'2k',client_token:'job_01'});
});

test('submitErase sends model v5.6 in Text mode with optional ratio boxes',async()=>{
 const {mk,calls}=kit(()=>json(200,{success:true,task_id:'amk-tool-erase-video-subtitle-pro-1'}));
 assert.deepEqual(await mk.submitErase({videoUrl:source}),{taskId:'amk-tool-erase-video-subtitle-pro-1'});
 assert.equal(calls[0].url,`${BASE}/tools/erase-video-subtitle-pro`);
 assert.deepEqual(calls[0].body,{video_url:source,model_version:'v5.6',mode:'Text'});
 await mk.submitErase({videoUrl:source,region:{x:0.1,y:0.8,w:0.8,h:0.15}});
 assert.deepEqual(calls[1].body.erase_ratio_location,[{top_left_x:0.1,top_left_y:0.8,bottom_right_x:0.9,bottom_right_y:0.95}]);
 await mk.submitErase({videoUrl:source,region:[{x:-0.2,y:0.95,w:2,h:0},{x:0,y:0,w:0.5,h:0.1}],clientToken:'job_02'});
 assert.deepEqual(calls[2].body.erase_ratio_location,[{top_left_x:0,top_left_y:0.95,bottom_right_x:1,bottom_right_y:0.951},{top_left_x:0,top_left_y:0,bottom_right_x:0.5,bottom_right_y:0.1}]);
 assert.equal(calls[2].body.client_token,'job_02');
 assert.equal('time_segment_filter' in calls[2].body,false);
});

test('invalid submit input is refused before any request',async()=>{
 const {mk,calls}=kit(()=>assert.fail('no request expected'));
 await rejectsWith(mk.submitUpscale({videoUrl:'file:///etc/passwd'}),'bad_request');
 await rejectsWith(mk.submitUpscale({videoUrl:'not a url'}),'bad_request');
 await rejectsWith(mk.submitUpscale({videoUrl:source,resolution:'3k'}),'bad_request');
 await rejectsWith(mk.submitUpscale({videoUrl:source,clientToken:'x'.repeat(65)}),'bad_request');
 await rejectsWith(mk.submitErase({videoUrl:source,region:{x:'a',y:0,w:1,h:1}}),'bad_request');
 await rejectsWith(mk.submitErase({videoUrl:source,region:[]}),'bad_request');
 await rejectsWith(mk.submitErase({videoUrl:source,region:Array.from({length:21},()=>({x:0,y:0,w:1,h:1}))}),'bad_request');
 assert.equal(calls.length,0);
});

test('submit failures are classified and flagged uncertain only when a task may exist',async()=>{
 const cases=[
  [()=>json(200,{success:false,task_id:'',error:{code:'InvalidParameter',type:'BadRequest',message:'enhance_style must be balanced or clear'}}),'bad_request',false],
  [()=>json(400,{code:'MissingParameter',message:'video_url is required',request_id:'r1'}),'bad_request',false],
  [()=>json(401,{code:'AuthenticationError',message:'invalid api key'}),'auth',false],
  [()=>json(402,{code:'PaymentRequired'}),'insufficient_balance',false],
  [()=>json(403,{code:'AccessDenied',message:'account in arrears 欠费'}),'insufficient_balance',false],
  [()=>json(403,{code:'AccessDenied',message:'tool disabled'}),'forbidden',false],
  [()=>json(200,{success:false,error:{code:'InsufficientBalance',message:'insufficient balance'}}),'insufficient_balance',false],
  [()=>json(429,{code:'RequestLimitExceeded'}),'throttled',false],
  [()=>json(500,{code:'DownloadFileError',message:`cannot download ${source}`}),'unavailable',false],
  [()=>json(200,{success:false,error:{code:'InternalServiceError',message:'retry later'}}),'unavailable',false],
  [()=>json(504,{code:'InternalServiceTimeout'}),'unavailable',true],
  [()=>json(200,{success:true,task_id:''}),'bad_response',true],
  [()=>new Response('<html>gateway</html>',{status:200}),'bad_response',true],
  [()=>{throw new TypeError('fetch failed');},'network',true],
  [hang,'timeout',true],
 ];
 for(const [handler,code,uncertain] of cases){
  const {mk}=kit(handler);
  const error=await rejectsWith(mk.submitUpscale({videoUrl:source}),code);
  assert.equal(error.uncertain===true,uncertain,`${code} uncertain=${uncertain}`);
 }
 const {mk}=kit(()=>json(400,{code:'InvalidParameter',message:'bad',request_id:'202605151452382EB49B08B360546311E7'}));
 const error=await rejectsWith(mk.submitErase({videoUrl:source}),'bad_request');
 assert.equal(error.status,400);assert.equal(error.upstreamCode,'InvalidParameter');assert.equal(error.requestId,'202605151452382EB49B08B360546311E7');assert.equal(error.op,'submitErase');
});

test('a fallback running state or conflicting error cannot confirm an original task',async()=>{
 const {mk}=kit((_url,_init,n)=>json(200,n===1?{success:true,task_id:'t1',status:'unrecognized'}:{task_id:'t1',status:'pending',error:{code:'busy'}}));
 assert.deepEqual(await mk.status('erase','t1'),{state:'running',unconfirmed:true});
 assert.deepEqual(await mk.status('erase','t1'),{state:'queued',unconfirmed:true});
});

test('only a definite rate-limit response carries a safe retry hint',async()=>{
 const {mk}=kit(()=>new Response(JSON.stringify({error:{code:'RequestLimitExceeded'}}),{status:429,headers:{'retry-after':'21'}}));
 const submit=await rejectsWith(mk.submitUpscale({videoUrl:source}),'throttled');
 assert.equal(submit.retryAfterMs,21_000);
 assert.equal(submit.uncertain,undefined);
 const status=await rejectsWith(mk.status('upscale','t1'),'throttled');
 assert.equal(status.retryAfterMs,21_000);
});

test('status maps running, queued and completed tasks and returns the result link and duration',async()=>{
 const replies=[
  {success:true,task_id:'t1',status:'running',created_at:1700484518},
  {success:true,task_id:'t1',status:'pending'},
  {success:true,task_id:'t1',status:'running',progress:45},
  {success:true,task_id:'t1',task_type:'enhance-video',status:'completed',result:{video_url:'https://example.volcvideo.com/out.mp4?auth_key=1-2-3',duration:12.5,resolution:'1080p'},expires_at:1777464650,finished_at:1777291851},
  {success:true,task_id:'t1',status:'completed',result:{video_url:'https://example.volcvideo.com/out.mp4'}},
  {success:true,task_id:'t1',status:'completed',result:{}},
 ];
 const {mk,calls}=kit((_url,_init,n)=>json(200,replies[n-1]));
 assert.deepEqual(await mk.status('upscale','amk-tool-enhance-video-1703200'),{state:'running',unconfirmed:true});
 assert.equal(calls[0].url,`${BASE}/tasks/amk-tool-enhance-video-1703200`);assert.equal(calls[0].init.method,'GET');
 assert.equal(calls[0].init.body,undefined);assert.equal(calls[0].init.headers['content-type'],undefined);assert.equal(calls[0].init.headers.authorization,`Bearer ${apiKey}`);
 assert.deepEqual(await mk.status('erase','t1'),{state:'queued'});
 assert.deepEqual(await mk.status('erase','t1'),{state:'running',progress:0.45});
 assert.deepEqual(await mk.status('upscale','t1'),{state:'succeeded',resultUrl:'https://example.volcvideo.com/out.mp4?auth_key=1-2-3',durationSec:12.5,resultExpiresAt:1777464650000});
 assert.deepEqual(await mk.status('upscale','t1'),{state:'succeeded',resultUrl:'https://example.volcvideo.com/out.mp4',resultExpiresAt:NOW+24*3600_000});
 assert.deepEqual(await mk.status('upscale','t1'),{state:'failed',error:'completed without a result URL',errorCode:'NoResultUrl'});
});

test('failed tasks carry a short error without URLs; 410 is a cancelled task',async()=>{
 const {mk}=kit(()=>json(200,{success:true,task_id:'t1',status:'failed',error:{code:'DownloadFailed',message:`Failed to download file from the provided URL: ${source}. Please check   it.`,param:'video_url',type:'TaskError'}}));
 const failed=await mk.status('erase','t1');
 assert.equal(failed.state,'failed');assert.equal(failed.errorCode,'DownloadFailed');
 assert.equal(failed.error,'DownloadFailed: Failed to download file from the provided URL: [url] Please check it.');
 const long=kit(()=>json(200,{success:true,status:'failed',error:{code:'AbilityProcessingError',message:'x '.repeat(300)}}));
 assert.ok((await long.mk.status('erase','t1')).error.length<=200);
 const bare=kit(()=>json(200,{success:true,status:'timeout'}));
 assert.deepEqual(await bare.mk.status('erase','t1'),{state:'failed',error:'timeout'});
 const cancelled=kit(()=>json(410,{code:'TaskCanceled',message:'task canceled'}));
 assert.deepEqual(await cancelled.mk.status('upscale','t1'),{state:'failed',error:'TaskCanceled: task canceled',errorCode:'TaskCanceled'});
});

test('a failed poll rejects with its own code and never means a failed task',async()=>{
 for(const [handler,code] of [
  [()=>json(404,{code:'NotFound'}),'not_found'],
  [()=>json(401,{code:'AuthenticationError'}),'auth'],
  [()=>json(429,{code:'RequestLimitExceeded'}),'throttled'],
  [()=>json(503,{code:'ServiceInitializingError'}),'unavailable'],
  [()=>new Response('not json',{status:200}),'bad_response'],
  [()=>json(200,{success:true,task_id:'t1'}),'bad_response'],
  [()=>{throw new TypeError('fetch failed');},'network'],
  [hang,'timeout'],
 ]){
  const {mk}=kit(handler);
  const error=await rejectsWith(mk.status('upscale','t1'),code);
  assert.equal(error.uncertain,undefined);
 }
 const {mk,calls}=kit(()=>assert.fail('no request expected'));
 await rejectsWith(mk.status('upscale','../tools/enhance-video'),'bad_request');
 await rejectsWith(mk.status('video','t1'),'bad_request');
 await rejectsWith(mk.status('upscale',''),'bad_request');
 assert.equal(calls.length,0);
});

test('loadMediaKitConfig reads Jingliu names with defaults and redacts the key',()=>{
 assert.equal(loadMediaKitConfig({}),undefined);
 assert.equal(loadMediaKitConfig({FW_MEDIAKIT_API_KEY:'   '}),undefined);
 const config=loadMediaKitConfig({FW_MEDIAKIT_API_KEY:` ${apiKey} `});
 assert.deepEqual({...config},{apiKey,resolution:'1080p',scene:'aigc'});
 const shown=JSON.stringify(config)+inspect(config);
 assert.ok(!shown.includes(apiKey));
 assert.deepEqual({...loadMediaKitConfig({FW_MEDIAKIT_API_KEY:apiKey,FW_MEDIAKIT_RESOLUTION:'2K',FW_MEDIAKIT_SCENE:'short_series',FW_MEDIAKIT_BASE_URL:'https://mediakit.example.com/api/v1/'})},{apiKey,resolution:'2k',scene:'short_series',baseUrl:'https://mediakit.example.com/api/v1/'});
 assert.equal(typeof createMediaKit(config).status,'function');
});

test('invalid configuration fails at creation without echoing the key',async()=>{
 for(const change of [{apiKey:''},{apiKey:'short'},{resolution:'3k'},{scene:'cinema'},{baseUrl:'http://mediakit.example.com'},{baseUrl:'not a url'},{timeoutMs:0},{fetchImpl:null}]){
  assert.throws(()=>createMediaKit({apiKey,resolution:'1080p',scene:'aigc',...change}),error=>error.message==='Invalid MediaKit configuration');
 }
 const calls=[];
 const mk=createMediaKit({apiKey,resolution:'1080p',scene:'aigc',baseUrl:'https://mediakit.example.com/api/v1/',fetchImpl:async url=>{calls.push(url);return accepted();}});
 await mk.submitUpscale({videoUrl:source});
 assert.equal(calls[0],'https://mediakit.example.com/api/v1/tools/enhance-video');
 const shown=JSON.stringify(mk)+inspect(mk,{depth:5});
 assert.ok(!shown.includes(apiKey));
});
