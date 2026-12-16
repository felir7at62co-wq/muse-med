import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createJubianGen,classifyJubianFailure,httpsTransport,JubianGenError,outcomeUnknown} from './jubian-gen.mjs';

const KEY='sk-test-key';
function recorder(answer){
 const calls=[];
 const transport=async request=>{
  let body=request.body;
  if(body&&typeof body==='object'&&!(body instanceof Uint8Array)){const parts=[];for await(const chunk of body.chunks())parts.push(Buffer.from(chunk));body=Buffer.concat(parts);assert.equal(body.length,request.body.length,'declared length matches the bytes sent');}
  calls.push({...request,body:typeof body==='string'?body:body?Buffer.from(body):undefined});
  const value=typeof answer==='function'?await answer(request,calls.length):answer;
  if(value instanceof Error)throw value;
  return {status:value.status??200,contentType:'application/json',...value.requestId===undefined?{}:{requestId:value.requestId},body:Buffer.from(typeof value.body==='string'?value.body:JSON.stringify(value.body))};
 };
 return {calls,transport};
}
const client=(answer,options={})=>{const r=recorder(answer);return {...r,gen:createJubianGen({key:()=>KEY,transport:r.transport,...options})};};
const stream=bytes=>new Blob([bytes]).stream();

test('refusals are classified from status and body; money problems are supplier problems',()=>{
 const kind=(status,body='')=>classifyJubianFailure(status,typeof body==='string'?body:JSON.stringify(body)).kind;
 assert.equal(kind(402),'upstream_quota');
 assert.equal(kind(403,{error:{code:'insufficient_user_quota',message:'user quota is not enough'}}),'upstream_quota');
 assert.equal(kind(400,{error:{message:'余额不足'}}),'upstream_quota');
 assert.equal(kind(400,{error:{code:'content_policy_violation'}}),'content_rejected');
 assert.equal(kind(500,{error:{message:'sensitive content detected'}}),'content_rejected');
 assert.equal(kind(401,{error:{message:'invalid token'}}),'supplier_refused');
 assert.equal(kind(503,{error:{message:'no available channel'}}),'server_error');
 assert.equal(kind(404,{error:{message:'model_not_found'}}),'supplier_refused');
 assert.equal(kind(429,{error:{message:'slow down'}}),'rate_limited');
 assert.equal(kind(400,{error:{message:'invalid size'}}),'rejected');
 const error=classifyJubianFailure(403,JSON.stringify({error:{code:'insufficient_user_quota',message:'key sk-secret'}}));
 assert.equal(error.code,'insufficient_user_quota');assert.doesNotMatch(error.message,/sk-secret/);
 assert.equal(outcomeUnknown('timeout'),true);assert.equal(outcomeUnknown('unsent'),false);
});

test('text-to-image posts JSON with the server key and returns b64 or URL results with usage',async()=>{
 const {calls,gen}=client({body:{data:[{url:'https://cdn.example/img/1.png'},{b64_json:'aGVsbG8='}],usage:{input_tokens:82,output_tokens:229,input_tokens_details:{text_tokens:82,image_tokens:0}}}});
 const result=await gen.images({model:'gpt-image-2.6-sunburst',protocol:'openai',prompt:'一只猫',n:2,size:'1024x1024'});
 assert.equal(calls[0].url,'https://gw.jubianai.net/v1/images/generations');
 assert.equal(calls[0].headers.authorization,'Bearer '+KEY);
 assert.deepEqual(JSON.parse(calls[0].body),{model:'gpt-image-2.6-sunburst',prompt:'一只猫',n:2,size:'1024x1024'});
 assert.deepEqual(result,{images:[{url:'https://cdn.example/img/1.png'},{b64:'aGVsbG8='}],usage:{input:82,output:229,image:0,cached:0}});
});

test('reference images stream into a multipart edit whose length is declared up front',async()=>{
 const {calls,gen}=client({body:{data:[{b64_json:'aGk='}]}});
 const one=Buffer.from('PNGDATA-1'),two=Buffer.from('JPEGDATA-22');
 await gen.images({model:'gpt-image-2.5-sunburst',protocol:'openai',prompt:'p',n:1,size:'1024x1536',refs:[{bytes:one.length,mime:'image/png',open:async()=>stream(one)},{bytes:two.length,mime:'image/jpeg',open:async()=>stream(two)}]});
 const call=calls[0],text=call.body.toString('latin1');
 assert.equal(call.url,'https://gw.jubianai.net/v1/images/edits');
 const boundary=/boundary=(.+)$/.exec(call.headers['content-type'])[1];
 assert.ok(text.endsWith(`\r\n--${boundary}--\r\n`));
 assert.match(text,/name="image\[\]"; filename="ref_0.png"\r\nContent-Type: image\/png\r\n\r\nPNGDATA-1\r\n--/);
 assert.match(text,/name="image\[\]"; filename="ref_1.jpeg"\r\nContent-Type: image\/jpeg\r\n\r\nJPEGDATA-22\r\n--/);
 assert.match(text,/name="size"\r\n\r\n1024x1536\r\n/);
});

test('Gemini references are base64-encoded while streaming and parsed back from inline data',async()=>{
 const image=Buffer.from(Array.from({length:1000},(_,i)=>i%251));
 const {calls,gen}=client({body:{candidates:[{content:{parts:[{inlineData:{mimeType:'image/png',data:'aW1n'}}]}}],usageMetadata:{promptTokenCount:300,candidatesTokenCount:1290}}});
 const chunked=new ReadableStream({start(controller){controller.enqueue(image.subarray(0,7));controller.enqueue(image.subarray(7,500));controller.enqueue(image.subarray(500));controller.close();}});
 const result=await gen.images({model:'gemini-3.1-flash-image',protocol:'gemini',prompt:'夜景',aspect:'9:16',imageSize:'1K',refs:[{bytes:image.length,mime:'image/png',open:async()=>chunked}]});
 assert.equal(calls[0].url,'https://gw.jubianai.net/v1beta/models/gemini-3.1-flash-image:generateContent');
 const sent=JSON.parse(calls[0].body.toString('utf8'));
 assert.equal(sent.contents[0].parts[0].text,'夜景');
 assert.equal(sent.contents[0].parts[1].inlineData.data,image.toString('base64'));
 assert.deepEqual(sent.generationConfig,{responseModalities:['IMAGE'],imageConfig:{aspectRatio:'9:16',imageSize:'1K'}});
 assert.deepEqual(result,{images:[{b64:'aW1n',mime:'image/png'}],usage:{input:300,output:1290,image:0,cached:0}});
 const blocked=client({body:{candidates:[{finishReason:'IMAGE_SAFETY',content:{parts:[]}}]}});
 await assert.rejects(blocked.gen.images({model:'gemini-3.1-flash-image',protocol:'gemini',prompt:'x'}),error=>error.kind==='content_rejected');
});

test('an answered request without an image is a bad response, a refusal keeps its class',async()=>{
 await assert.rejects(client({body:{data:[]}}).gen.images({model:'m',protocol:'openai',prompt:'p'}),error=>error.kind==='bad_response');
 await assert.rejects(client({status:403,body:{error:{code:'insufficient_user_quota'}}}).gen.images({model:'m',protocol:'openai',prompt:'p'}),error=>error.kind==='upstream_quota'&&error.status===403);
 await assert.rejects(client(new JubianGenError('timeout')).gen.images({model:'m',protocol:'openai',prompt:'p'}),error=>error.kind==='timeout');
 await assert.rejects(createJubianGen({key:()=>undefined,transport:()=>{throw Error('not called');}}).images({model:'m',protocol:'openai',prompt:'p'}),error=>error.kind==='not_configured');
});

test('Seedance submit puts parameters in the prompt tail and sound in the body, strips typed flags and keeps image roles',async()=>{
 const {calls,gen}=client({body:{id:'cgt-2026-abc'}});
 assert.deepEqual(await gen.submitVideo({model:'doubao-seedance-2-0-260128',prompt:'海边奔跑 --duration 99 --ratio 1:1',images:[{url:'https://muse.tos/a.png?sig',role:'reference_image'}],ratio:'9:16',durationSec:5,resolution:'720p',audio:true}),{taskId:'cgt-2026-abc'});
 assert.equal(calls[0].url,'https://gw.jubianai.net/doubao/api/v3/contents/generations/tasks');
 const body=JSON.parse(calls[0].body);
 assert.equal(body.content[0].text,'海边奔跑 --resolution 720p --duration 5 --ratio 9:16');assert.equal(body.generate_audio,true);
 const silent=client({body:{id:'cgt-quiet'}});
 await silent.gen.submitVideo({model:'doubao-seedance-2-0-260128',prompt:'雨夜便利店 --audio true',ratio:'9:16',durationSec:5,resolution:'480p',audio:false});
 const quiet=JSON.parse(silent.calls[0].body);
 assert.equal(quiet.generate_audio,false,'silence is the body field Volcengine reads');assert.equal(quiet.content[0].text,'雨夜便利店 --resolution 480p --duration 5 --ratio 9:16');
 assert.deepEqual(body.content[1],{type:'image_url',image_url:{url:'https://muse.tos/a.png?sig'},role:'reference_image'});
 await assert.rejects(client({body:{}}).gen.submitVideo({model:'m',prompt:'p',ratio:'9:16',durationSec:5,resolution:'720p',audio:false}),error=>error.kind==='bad_response');
 assert.deepEqual(await client({body:{id:'cgt-9'},requestId:'jubianvid0001'}).gen.submitVideo({model:'m',prompt:'p',ratio:'9:16',durationSec:5,resolution:'720p',audio:false}),{taskId:'cgt-9',requestId:'jubianvid0001'},'the submit names 剧变\'s request id');
});

test('Seedance status maps provider states and keeps billing tokens',async()=>{
 const answers=[{body:{status:'running'}},{body:{status:'succeeded',content:{video_url:'https://ark.example/v.mp4'},usage:{completion_tokens:48038,total_tokens:48038}}},{body:{status:'failed',error:{code:'OutputVideoSensitiveContentDetected'}}},{status:404,body:{error:{message:'not found'}}}];
 const {gen}=client((request,n)=>answers[n-1]);
 assert.deepEqual(await gen.videoStatus('cgt-1'),{state:'running'});
 assert.deepEqual(await gen.videoStatus('cgt-1'),{state:'succeeded',resultUrl:'https://ark.example/v.mp4',tokens:48038});
 assert.deepEqual(await gen.videoStatus('cgt-1'),{state:'failed',errorCode:'OutputVideoSensitiveContentDetected',diagnostic:{code:'OutputVideoSensitiveContentDetected'}});
 assert.deepEqual(await client({body:{status:'succeeded',content:{},usage:{completion_tokens:0}}}).gen.videoStatus('cgt-1'),{state:'output_unavailable',tokens:0});
 for(const other of [{id:'cgt-2'},{task_id:'cgt-2'}]){
  await assert.rejects(client({body:{...other,status:'succeeded',content:{video_url:'https://ark.example/v.mp4'}}}).gen.videoStatus('cgt-1'),error=>error.kind==='bad_response','a finished reply naming another task settles nothing');
  await assert.rejects(client({body:{...other,status:'failed'}}).gen.videoStatus('cgt-1'),error=>error.kind==='bad_response');
  assert.deepEqual(await client({body:{...other,status:'running'}}).gen.videoStatus('cgt-1'),{state:'running',unconfirmed:true},'an in-progress reply naming another task stays unconfirmed');
 }
 await assert.rejects(gen.videoStatus('cgt-1'),error=>error.kind==='not_found');
 await assert.rejects(gen.videoStatus('../x'),error=>error.kind==='rejected');
});

test('model list is read with the key and bounded',async()=>{
 const {calls,gen}=client({body:{data:[{id:'gpt-image-2.6-sunburst'},{id:'doubao-seedance-2-0-260128'},{id:7}]}});
 assert.deepEqual([...await gen.listModels()],['gpt-image-2.6-sunburst','doubao-seedance-2-0-260128']);
 assert.equal(calls[0].method,'GET');assert.equal(calls[0].url,'https://gw.jubianai.net/v1/models');
});

test('the HTTPS transport refuses private addresses before sending anything',async()=>{
 await assert.rejects(httpsTransport({url:'https://localhost:9/v1/models',method:'GET',headers:{},timeoutMs:5000,maxBytes:1024}),error=>error.kind==='unsent');
 assert.throws(()=>createJubianGen({key:()=>KEY,baseUrl:'http://gw.jubianai.net'}),/HTTPS/);
});

test('an image result carries 剧变 request id, the key of its per-call charge log, only when it is well formed',async()=>{
 const one={data:[{b64_json:Buffer.from('png').toString('base64')}]};
 const named=client({body:one,requestId:'202611280740359535911728268d9d6gguX8a0C'});
 assert.equal((await named.gen.images({model:'gpt-image-2',prompt:'p'})).requestId,'202611280740359535911728268d9d6gguX8a0C');
 const odd=client({body:one,requestId:'not an id; <script>'});assert.equal((await odd.gen.images({model:'gpt-image-2',prompt:'p'})).requestId,undefined);
 const none=client({body:one});assert.equal('requestId' in await none.gen.images({model:'gpt-image-2',prompt:'p'}),false);
});

test('a refused or unusable image answer keeps 剧变 request id on the thrown error',async()=>{
 const id='202611280740359535911728268d9d6gguX8a0C',input={model:'gpt-image-2',prompt:'p'};
 const failing=answer=>client(answer).gen.images(input);
 await assert.rejects(failing({status:400,body:{error:{code:'content_policy_violation'}},requestId:id}),error=>error.kind==='content_rejected'&&error.requestId===id);
 await assert.rejects(failing({body:'not json',requestId:id}),error=>error.kind==='bad_response'&&error.requestId===id);
 await assert.rejects(failing({body:{data:[]},requestId:id}),error=>error.kind==='bad_response'&&error.requestId===id);
 await assert.rejects(failing({status:400,body:{error:{code:'content_policy_violation'}}}),error=>error.kind==='content_rejected'&&!('requestId' in error));
});

test('portraits upload as one multipart file and read their enrolment',async()=>{
 const up=client({body:{char_id:'c_abc',image_id:12,reused:false}});
 assert.deepEqual(await up.gen.uploadPortrait({bytes:Buffer.from('PNGDATA'),mime:'image/png'}),{charId:'c_abc',reused:false});
 const call=up.calls[0];
 assert.equal(call.url,'https://gw.jubianai.net/portrait/v1/portraits');assert.equal(call.method,'POST');assert.equal(call.headers.authorization,'Bearer '+KEY);
 const boundary=/^multipart\/form-data; boundary=(.+)$/.exec(call.headers['content-type'])[1];
 assert.equal(call.body.toString('latin1'),`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="portrait.png"\r\nContent-Type: image/png\r\n\r\nPNGDATA\r\n--${boundary}--\r\n`);
 assert.equal((await client({body:{char_id:'c_abc',reused:true}}).gen.uploadPortrait({bytes:Buffer.from('x'),mime:'image/webp'})).reused,true);
 await assert.rejects(client({status:413,body:{detail:'too large'}}).gen.uploadPortrait({bytes:Buffer.from('x'),mime:'image/png'}),error=>error.kind==='rejected'&&error.status===413);
 await assert.rejects(client({body:{char_id:'../x'}}).gen.uploadPortrait({bytes:Buffer.from('x'),mime:'image/png'}),error=>error.kind==='bad_response');
 await assert.rejects(client({body:{}}).gen.uploadPortrait({bytes:Buffer.from('x'),mime:'image/gif'}),error=>error.kind==='unsent');
 const read=client({body:{char_id:'c_abc',status:'failed',enrolments:[{account:'volc-main',status:'Failed',fail_reason:' 人脸\n不清晰 '}]}});
 assert.deepEqual(await read.gen.portraitStatus('c_abc'),{status:'failed',failReason:'人脸 不清晰'});
 assert.equal(read.calls[0].url,'https://gw.jubianai.net/portrait/v1/portraits/c_abc');assert.equal(read.calls[0].method,'GET');
 assert.deepEqual(await client({body:{status:'active',enrolments:[{account:'volc-main',status:'Active',fail_reason:null}]}}).gen.portraitStatus('c_abc'),{status:'active'});
 await assert.rejects(client({status:404,body:{detail:'not found'}}).gen.portraitStatus('c_abc'),error=>error.kind==='not_found');
 await assert.rejects(client({body:{status:'weird'}}).gen.portraitStatus('c_abc'),error=>error.kind==='bad_response');
 await assert.rejects(client({body:{}}).gen.portraitStatus('c_/x'),error=>error.kind==='rejected');
 const video=client({body:{id:'cgt-1'}});
 await video.gen.submitVideo({model:'m',prompt:'p',images:[{url:'portrait://c_abc',role:'reference_image'}],ratio:'9:16',durationSec:5,resolution:'480p',audio:false,timeoutMs:120000});
 await video.gen.submitVideo({model:'m',prompt:'p',ratio:'9:16',durationSec:5,resolution:'480p',audio:false});
 assert.deepEqual(video.calls.map(c=>c.timeoutMs),[120000,60000]);
 assert.deepEqual(JSON.parse(video.calls[0].body).content[1],{type:'image_url',image_url:{url:'portrait://c_abc'},role:'reference_image'});
});
