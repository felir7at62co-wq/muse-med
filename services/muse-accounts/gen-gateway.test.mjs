import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from './store.mjs';
import {createAccountServer} from './gateway.mjs';

const origin='https://muse.test';
const globalModels={metadata:()=>({providers:{studio:{displayName:'工作室',models:[{id:'writer',name:'编剧',contextWindow:128000,maxTokens:8192,input:['text'],reasoningEfforts:false}]}}}),
 resolve:(route,id)=>route==='studio'&&id==='writer'?{model:id,apiKey:'server-only-key',baseURL:'https://provider.example/v1',maxTokens:8192,reasoningEfforts:false}:undefined};

async function start(t,options){
 const dir=await mkdtemp(join(tmpdir(),'muse-gen-gateway-'));
 const store=await openStore(join(dir,'accounts.json'));await store.create('editor','pw');await store.create('blocked','pw');
 const server=createAccountServer({store,runtime:{ensure:()=>{throw Error('No workspace backend needed');}},globalModels,modelCatalog:'all',publicOrigin:origin,...options});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true});});
 const base='http://127.0.0.1:'+server.address().port;
 const login=async username=>{const response=await fetch(base+'/login',{method:'POST',redirect:'manual',headers:{origin},body:`username=${username}&password=pw`});const cookie=response.headers.get('set-cookie').split(';')[0];return cookie.slice(cookie.indexOf('=')+1);};
 return {base,store,login};
}
const chat=(base,token)=>fetch(base+'/api/desktop-models/studio/chat/completions',{method:'POST',headers:{authorization:'Bearer '+token,origin,'content-type':'application/json'},body:JSON.stringify({model:'writer',messages:[{role:'user',content:'hi'}]})});

test('chat is unlimited: an account on the quota stop list still reaches the supplier through the Desktop relay',async t=>{
 let forwarded=0;
 const quotaStop={check:async id=>stopped.has(id)?{reason:'你本月的生成额度 ¥10 已用完（已用 ¥12），生图、生视频先停，聊天照常'}:null},stopped=new Set();
 const {base,store,login}=await start(t,{quotaStop,modelForward:async({res})=>{forwarded++;res.writeHead(200,{'content-type':'application/json'});res.end('{"choices":[]}');}});
 const blocked=await login('blocked'),editor=await login('editor');
 stopped.add(store.list().find(account=>account.username==='blocked').id);
 assert.equal((await chat(base,blocked)).status,200);assert.equal(forwarded,1);
 assert.equal((await chat(base,editor)).status,200);assert.equal(forwarded,2);
 const providers=await fetch(base+'/api/desktop-models/providers',{headers:{authorization:'Bearer '+blocked}});
 assert.equal(providers.status,200,'reading the catalog is not a paid request');
});

test('a supplier that is out of money answers 503 upstream_unavailable, never a personal quota; other refusals pass unchanged',async t=>{
 let answer;
 const {base,login}=await start(t,{modelForward:async({res})=>{const [status,body,headers={}]=answer;res.writeHead(status,{'content-type':'application/json','cache-control':'no-store',...headers});res.end(JSON.stringify(body));}});
 const token=await login('editor');
 answer=[402,{error:{code:'insufficient_quota',message:'Upstream insufficient_quota. 请联系管理员检查模型余额或套餐。'}}];
 let response=await chat(base,token);
 assert.equal(response.status,503);assert.deepEqual(await response.json(),{error:{code:'upstream_unavailable',reason:'quota',model:'writer',message:'公司在剧变的 writer 额度用完了，请换 deepseek-v4.1-flash 再试'}});
 // Longer than any client's retry wait, so a retry policy gives up at once and the client switches route.
 assert.equal(response.headers.get('retry-after'),'3600');
 answer=[400,{error:{code:'insufficient_quota',message:'x'}},{'retry-after':'7'}];
 response=await chat(base,token);
 assert.equal(response.status,503);assert.equal(response.headers.get('retry-after'),'3600','the supplier\'s own wait is replaced');await response.text();
 answer=[429,{error:{code:'rate_limit_exceeded',message:'slow'}},{'retry-after':'7'}];
 response=await chat(base,token);
 assert.equal(response.status,429);assert.equal(response.headers.get('retry-after'),'7');assert.equal((await response.json()).error.code,'rate_limit_exceeded');
 answer=[400,{error:{code:'invalid_request_error',message:'bad'}}];
 assert.equal((await chat(base,token)).status,400);
 // A supplier with no channel for the model (forwardModel's 502 model_unavailable) also stops the client at once.
 answer=[502,{error:{code:'model_unavailable',message:'Upstream model unavailable.'}}];
 response=await chat(base,token);
 assert.equal(response.status,503);assert.equal(response.headers.get('retry-after'),'3600');
 assert.deepEqual(await response.json(),{error:{code:'upstream_unavailable',reason:'no_channel',model:'writer',message:'剧变暂时没有 writer 的通道，请换 deepseek-v4.1-flash 再试'}});
 answer=[502,{error:{code:'upstream_error',message:'Upstream server error.'}}];
 response=await chat(base,token);
 assert.equal(response.status,502);assert.equal((await response.json()).error.code,'upstream_error');
 answer=[200,{choices:[]}];
 assert.equal((await chat(base,token)).status,200);
});

test('/api/muse/gen/* sits behind the session gate and answers in its own error format',async t=>{
 const seen=[];
 const genRelay={handle:async(req,res,{path,session,currentSession})=>{seen.push({path,account:session.id,live:currentSession()?.token===session.token});res.writeHead(200,{'content-type':'application/json'});res.end('{"ok":true}');},stopAdmission(){}};
 const withRelay=await start(t,{genRelay});
 const unauthenticated=await fetch(withRelay.base+'/api/muse/gen/jobs');
 assert.equal(unauthenticated.status,401);assert.deepEqual(await unauthenticated.json(),{code:'account_session_expired',reason:'登录已失效，请重新登录'});
 const token=await withRelay.login('editor');
 const listed=await fetch(withRelay.base+'/api/muse/gen/jobs?limit=5',{headers:{authorization:'Bearer '+token}});
 assert.equal(listed.status,200);assert.deepEqual(seen,[{path:'/api/muse/gen/jobs',account:seen[0].account,live:true}]);
 assert.equal((await fetch(withRelay.base+'/api/muse/gen/image',{method:'POST',headers:{authorization:'Bearer '+token,origin:'https://evil.test','content-type':'application/json'},body:'{}'})).status,403,'cross-origin writes stop at the gateway');
 const without=await start(t,{});
 const other=await without.login('editor');
 const missing=await fetch(without.base+'/api/muse/gen/models',{headers:{authorization:'Bearer '+other}});
 assert.equal(missing.status,503);assert.deepEqual(await missing.json(),{code:'gen_not_configured',reason:'生成服务还没配置好'});
});

test('the model list marks a model its supplier currently refuses for the whole route',async t=>{
 const {createModelAvailability}=await import('./model-availability.mjs');
 const modelAvailability=createModelAvailability();
 const {base,login}=await start(t,{modelAvailability});
 const token=await login('editor');
 const list=async()=>(await (await fetch(base+'/api/desktop-models/providers',{headers:{authorization:'Bearer '+token}})).json()).providers[0].models[0];
 assert.equal((await list()).unavailable,undefined);
 const refusal={route:'studio',requested_model:'writer',client_status:503,done:false,upstream_status:503,upstream_error:{code:'model_not_found',type:'new_api_error',message:'No available channel for model writer under group default'}};
 modelAvailability.observe(refusal);modelAvailability.observe(refusal);
 const marked=await list();
 assert.equal(marked.unavailable.reason,'no_channel');assert.equal(marked.description,'暂不可用：剧变没有该模型通道');
 modelAvailability.observe({route:'studio',requested_model:'writer',client_status:200,done:true});
 assert.equal((await list()).unavailable,undefined);
});

test('a chat request over the relay\'s size limit is refused with payload_too_large naming the limit',async t=>{
 let forwarded=0;
 const {base,login}=await start(t,{modelForward:async({res})=>{forwarded++;res.writeHead(200,{'content-type':'application/json'});res.end('{"choices":[]}');}});
 const token=await login('editor');
 const big=JSON.stringify({model:'writer',messages:[{role:'user',content:'x'.repeat(24*1024*1024)}]});
 const response=await fetch(base+'/api/desktop-models/studio/chat/completions',{method:'POST',headers:{authorization:'Bearer '+token,origin,'content-type':'application/json'},body:big});
 assert.equal(response.status,413);assert.equal(forwarded,0);
 assert.deepEqual(await response.json(),{error:{code:'payload_too_large',limit_bytes:25165824,
  message:'Payload too large. 请求超过 24 MB 上限；原样重发不会过：去掉或压缩会话里的图片、精简上下文，或重开会话后重试。'}});
});

test('/api/muse/video-projects/* sits behind the session gate and answers 503 when the store is off',async t=>{
 const {DatabaseSync}=await import('node:sqlite');
 const {createVideoProjectStore}=await import('./video-projects-store.mjs');
 const {createVideoProjectsHttp}=await import('./video-projects-http.mjs');
 const videoProjectsHttp=createVideoProjectsHttp({store:createVideoProjectStore(new DatabaseSync(':memory:'))});
 const on=await start(t,{videoProjectsHttp});
 const unauthenticated=await fetch(on.base+'/api/muse/video-projects/projects');
 assert.equal(unauthenticated.status,401);assert.deepEqual(await unauthenticated.json(),{code:'account_session_expired',reason:'登录已失效，请重新登录'});
 const token=await on.login('editor');
 const made=await fetch(on.base+'/api/muse/video-projects/projects',{method:'POST',headers:{authorization:'Bearer '+token,origin,'content-type':'application/json'},body:JSON.stringify({name:'新婚夜替嫁'})});
 assert.equal(made.status,201);
 assert.equal((await fetch(on.base+'/api/muse/video-projects/projects',{method:'POST',headers:{authorization:'Bearer '+token,origin:'https://evil.test','content-type':'application/json'},body:'{"name":"x"}'})).status,403,'cross-origin writes stop at the gateway');
 const listed=await (await fetch(on.base+'/api/muse/video-projects/projects',{headers:{authorization:'Bearer '+token}})).json();
 assert.deepEqual(listed.projects.map(project=>project.name),['新婚夜替嫁']);
 const off=await start(t,{});
 const other=await off.login('editor');
 const missing=await fetch(off.base+'/api/muse/video-projects/projects',{headers:{authorization:'Bearer '+other}});
 assert.equal(missing.status,503);assert.equal((await missing.json()).code,'video_projects_not_configured');
});
