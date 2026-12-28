/** The five Hongguo tools on the door: listing by permission, one request per call, refusals, and the service itself. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {DatabaseSync} from 'node:sqlite';
import {createAgentAccessStore} from './agent-access.mjs';
import {createDownloadTools,openDownloadTools,resolveDownloadMcpOptions,DOWNLOAD_NOTE,DOWNLOAD_SCOPE} from './download-tools.mjs';
import {createGenMcp,INSTRUCTIONS} from './gen-mcp.mjs';
import {startTestService} from '../muse-download/testing.mjs';

const origin='https://muse.test';
const NAMES=['dl_start','dl_job','dl_jobs','dl_links','dl_stop'];
const UNAVAILABLE={code:'download_unavailable',reason:'下载服务暂时不可用，请过一会儿再试'};

// A stand-in for the download service on a Unix socket: it records what it was sent and answers what `answer` returns.
async function standIn(t,answer=()=>({status:200,body:{ok:true}})){
 const dir=await mkdtemp(join(tmpdir(),'dl-')),socket=join(dir,'s'),requests=[];
 const server=createServer(async(req,res)=>{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const entry={method:req.method,path:req.url,type:req.headers['content-type'],body:chunks.length?JSON.parse(Buffer.concat(chunks).toString('utf8')):undefined};requests.push(entry);
  const {status=200,body,raw,wait=0}=await answer(entry);
  if(wait)await sleep(wait);
  res.writeHead(status,{'content-type':'application/json; charset=utf-8'});res.end(raw??JSON.stringify(body));
 });
 await new Promise(resolve=>server.listen(socket,resolve));
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true});});
 return {socket,requests,dir};
}

// The door with the download tools on, over a real connection store.
function door(t,{socket,timeoutMs}){
 const people=new Map(['ann','bob'].map(id=>[id,{id,username:id+'-login',revision:1,disabled:false,feishuIdentities:[{appId:'cli_test',openId:'ou_'+id}]}]));
 const access=createAgentAccessStore(new DatabaseSync(':memory:'));
 t.after(()=>access.close());
 const agent=access.registerClient({name:'test agent',redirectUris:['http://127.0.0.1/callback']});
 const connect=(who,scope='gen.read dl.use')=>access.connect(people.get(who),agent.id,scope).access;
 const download=createDownloadTools({socket,...timeoutMs?{timeoutMs}:{}}),reads=[];
 const relay={async read(what){reads.push(what);return {status:200,value:{}};}};
 const handle=createGenMcp({access,accounts:people,relay,publicOrigin:origin,contributions:[download]});
 let nextId=0;
 const post=async(method,params,bearer)=>{
  const prepared=await handle({method:'POST',headers:{...bearer?{authorization:'Bearer '+bearer}:{},'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:++nextId,method,...params===undefined?{}:{params}})});
  const answer=prepared.beforeReply?.()??prepared;
  return {status:answer.status,headers:answer.headers,body:JSON.parse(answer.body)};
 };
 const ann=connect('ann');
 const call=async(name,args,bearer=ann)=>(await post('tools/call',{name,arguments:args},bearer)).body.result;
 return {post,call,connect,ann,reads,download};
}

test('a connection allowed dramas is listed five more tools and their paragraph; one that was not sees neither',async t=>{
 const d=door(t,await standIn(t));
 const started=(await d.post('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'1'}},d.ann)).body.result;
 assert.equal(started.instructions,INSTRUCTIONS+'\n\n'+DOWNLOAD_NOTE);
 assert.ok(started.instructions.length<4096,'Claude Code cuts instructions at 4096 characters');
 for(const name of NAMES)assert.ok(DOWNLOAD_NOTE.includes(name));
 const {tools}=(await d.post('tools/list',undefined,d.ann)).body.result;
 assert.deepEqual(tools.map(tool=>tool.name),['gen_models','gen_jobs','gen_job','account_balance',...NAMES]);
 for(const tool of tools.slice(4)){
  assert.deepEqual(Object.keys(tool),['name','title','description','inputSchema','annotations'],'the scope and the code behind a tool are not listed');
  assert.equal(tool.inputSchema.type,'object');assert.equal(tool.inputSchema.additionalProperties,false);
  assert.ok(tool.description.length<4096,'a description loaded upfront is cut at 4096 characters');
  for(const rule of Object.values(tool.inputSchema.properties))assert.equal(typeof rule.description,'string');
 }
 assert.deepEqual(Object.fromEntries(tools.slice(4).map(tool=>[tool.name,tool.annotations.readOnlyHint])),{dl_start:false,dl_job:true,dl_jobs:true,dl_links:true,dl_stop:false});
 assert.deepEqual(d.download.tools.map(tool=>tool.scope),Array(5).fill(DOWNLOAD_SCOPE));
 const older=d.connect('ann','gen.read');
 assert.equal((await d.post('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'1'}},older)).body.result.instructions,INSTRUCTIONS);
 assert.equal((await d.post('tools/list',undefined,older)).body.result.tools.length,4);
 assert.throws(()=>createDownloadTools({socket:'relative/s'}),/absolute path/);
});

test('each tool is one POST to the service with the arguments as given and the person of the connection',async t=>{
 const service=await standIn(t,entry=>({body:{ok:true,echo:entry.path}})),d=door(t,service);
 const cases=[
  ['dl_start',{title:'爱会有天意',episodes:[1,2,3],quality:'720p',pages:2},'/v1/start'],
  ['dl_start',{series_id:'7500000000000000001'},'/v1/start'],
  ['dl_start',{url:'https://www.hongguoduanju.com/detail?series_id=7500000000000000001'},'/v1/start'],
  ['dl_job',{job_id:'dj_1'},'/v1/job'],
  ['dl_jobs',{},'/v1/jobs'],
  ['dl_jobs',{state:'partial',limit:50,cursor:1797000000000},'/v1/jobs'],
  ['dl_links',{job_id:'dj_1',episodes:[2],ttl_sec:86400},'/v1/links'],
  ['dl_stop',{job_id:'dj_1'},'/v1/stop'],
 ];
 for(const [name,args,path] of cases){
  const result=await d.call(name,args);
  assert.deepEqual(result,{content:[{type:'text',text:JSON.stringify({ok:true,echo:path})}],structuredContent:{ok:true,echo:path}},name+' passes the answer back unchanged');
  assert.deepEqual(service.requests.at(-1),{method:'POST',path,type:'application/json',body:{...args,account:{id:'ann'},client:'mcp'}});
 }
 await d.call('dl_jobs',{},d.connect('bob'));
 assert.deepEqual(service.requests.at(-1).body.account,{id:'bob'});
 assert.deepEqual(d.reads,[],'the generation relay is not asked anything');
});

test('arguments are checked the way the schema states them, and cannot name a person, a client or an agent',async t=>{
 const service=await standIn(t),d=door(t,service);
 const refused=[
  ['dl_start',{title:'爱会有天意',account:{id:'bob'}}],['dl_start',{title:'爱会有天意',client:'cloud'}],['dl_start',{title:'爱会有天意',agent:'someone else'}],
  ['dl_links',{job_id:'dj_1',loopback:true}],
  ['dl_start',{title:'爱'.repeat(101)}],['dl_start',{series_id:'7'.repeat(31)}],['dl_start',{title:'爱会有天意',quality:'4k'}],['dl_start',{title:'爱会有天意',pages:0}],['dl_start',{title:'爱会有天意',pages:4}],
  ['dl_start',{title:'爱会有天意',episodes:'1-3'}],['dl_start',{title:'爱会有天意',episodes:[]}],['dl_start',{title:'爱会有天意',episodes:[0]}],['dl_start',{title:'爱会有天意',episodes:[1.5]}],
  ['dl_start',{title:'爱会有天意',episodes:[2,2]}],['dl_start',{title:'爱会有天意',episodes:Array.from({length:2001},(_,index)=>index+1)}],
  ['dl_job',{}],['dl_job',{job_id:7}],['dl_jobs',{state:'finished'}],['dl_jobs',{limit:51}],['dl_jobs',{cursor:'next'}],
  ['dl_links',{job_id:'dj_1',ttl_sec:59}],['dl_links',{job_id:'dj_1',ttl_sec:86401}],['dl_stop',{}],
 ];
 for(const [name,args] of refused){
  const result=await d.call(name,args);
  assert.equal(result.isError,true,name+' '+JSON.stringify(args).slice(0,60));assert.equal(result.structuredContent.code,'invalid_request');
 }
 assert.deepEqual(service.requests,[],'nothing reached the service');
});

test('a refusal of the service passes with its code, reason, wait and candidates, and nothing else it carried',async t=>{
 const candidates=[{series_id:'7500000000000000001',title:'爱会有天意',episodes:80},{series_id:'7500000000000000002',title:'爱会有天意',episodes:62}];
 const answers={
  '/v1/start':{status:409,body:{ok:false,code:'title_ambiguous',reason:'红果上有 2 部剧都叫这个名字，请挑一部。',
   candidates:[...candidates.map(item=>({...item,cover:'https://example.invalid/cover.jpg'})),{series_id:'not-a-number',title:'不该出现'},{series_id:'7500000000000000003'}]}},
  '/v1/job':{status:404,body:{ok:false,code:'not_found',reason:'没有这条任务。'}},
  '/v1/jobs':{status:429,body:{ok:false,code:'search_pending',reason:'还在搜，过一会儿再要。',retry_after_sec:15}},
  '/v1/links':{status:422,body:{ok:false,code:'some_new_refusal',reason:'以后才有的一种拒绝。',hint:{later:true},retry_after_sec:-1}},
 };
 const d=door(t,await standIn(t,entry=>answers[entry.path]));
 const ambiguous=await d.call('dl_start',{title:'爱会有天意'});
 assert.equal(ambiguous.isError,true);
 assert.deepEqual(ambiguous.structuredContent,{candidates,code:'title_ambiguous',reason:'红果上有 2 部剧都叫这个名字，请挑一部。'});
 assert.deepEqual(JSON.parse(ambiguous.content[0].text),ambiguous.structuredContent,'a client that reads only the text sees the candidates too');
 assert.deepEqual((await d.call('dl_job',{job_id:'dj_9'})).structuredContent,{code:'not_found',reason:'没有这条任务。'});
 assert.deepEqual((await d.call('dl_jobs',{})).structuredContent,{retry_after_sec:15,code:'search_pending',reason:'还在搜，过一会儿再要。'});
 assert.deepEqual((await d.call('dl_links',{job_id:'dj_1'})).structuredContent,{code:'some_new_refusal',reason:'以后才有的一种拒绝。'},'a refusal this door has never heard of passes too');
});

test('a service that is down, late or not making sense: a read says unavailable, a submit or a stop says its result is unknown',async t=>{
 const broken=[{status:500,body:{ok:false,code:'internal_error',reason:'下载服务内部出错。'}},{status:200,raw:'<html>not json</html>'},{status:200,raw:'[1,2,3]'},
  {status:200,body:{ok:true},wait:400},{status:404,body:{message:'a refusal without a code'}},{status:400,body:{code:'Not A Code',reason:'x'}}];
 let now;
 const service=await standIn(t,()=>now),d=door(t,{socket:service.socket,timeoutMs:100});
 for(now of broken){
  for(const [name,args] of [['dl_job',{job_id:'dj_1'}],['dl_jobs',{}],['dl_links',{job_id:'dj_1'}]]){
   const result=await d.call(name,args);
   assert.equal(result.isError,true,name);assert.deepEqual(result.structuredContent,UNAVAILABLE,name);
  }
  // Whether the service took the request is not known, so the agent is told to look before sending it again.
  assert.equal((await d.call('dl_start',{title:'爱会有天意'})).structuredContent.code,'download_outcome_unknown');
  assert.equal((await d.call('dl_stop',{job_id:'dj_1'})).structuredContent.code,'download_stop_unconfirmed');
 }
 const nobody=door(t,{socket:join(service.dir,'nothing-listens-here')});
 assert.deepEqual((await nobody.call('dl_jobs',{})).structuredContent,UNAVAILABLE);
 assert.equal((await nobody.call('dl_start',{title:'爱会有天意'})).structuredContent.code,'download_outcome_unknown');
});

test('a connection without the drama permission is sent to ask the person for it, and the drama permission opens nothing else',async t=>{
 const service=await standIn(t),d=door(t,service);
 const older=d.connect('ann','gen.read');
 const refused=await d.post('tools/call',{name:'dl_jobs',arguments:{}},older);
 assert.equal(refused.status,403);assert.equal(refused.body.code,'insufficient_scope');
 assert.match(refused.headers['www-authenticate'],/error="insufficient_scope"/);assert.match(refused.headers['www-authenticate'],/scope="[^"]*dl\.use[^"]*"/);
 assert.deepEqual(service.requests,[],'the service was not asked');
 assert.equal((await d.post('tools/call',{name:'gen_models',arguments:{}},older)).status,200,'what it was allowed still works');
 const only=d.connect('ann','dl.use');
 assert.equal((await d.post('tools/call',{name:'gen_models',arguments:{}},only)).status,403,'the drama permission does not open the generation tools');
 assert.equal((await d.post('tools/call',{name:'dl_jobs',arguments:{}},only)).status,200);
 assert.deepEqual((await d.post('tools/list',undefined,only)).body.result.tools.map(tool=>tool.name),NAMES);
 assert.equal((await d.post('tools/list',undefined,undefined)).status,401);
});

test('the tools are offered only when a service with a drama engine answers on the socket',async t=>{
 assert.deepEqual(await openDownloadTools(),{status:'disabled'});
 assert.deepEqual(await openDownloadTools({}),{status:'disabled'});
 await assert.rejects(openDownloadTools({socket:'relative/s'}),/absolute path/);
 const answers=[[{status:200,body:{ok:true,engine:'8.5.0'}},'enabled'],[{status:200,body:{ok:true}},'unavailable'],[{status:200,body:{ok:true,engine:''}},'unavailable'],
  [{status:200,body:{ok:false,engine:'8.5.0'}},'unavailable'],[{status:503,body:{ok:true,engine:'8.5.0'}},'unavailable'],[{status:200,raw:'not json'},'unavailable'],
  [{status:200,body:{ok:true,engine:'8.5.0'},wait:400},'unavailable']];
 let now;
 const service=await standIn(t,()=>now);
 for(const [answer,status] of answers){
  now=answer;
  const opened=await openDownloadTools({socket:service.socket,timeoutMs:100});
  assert.equal(opened.status,status,JSON.stringify(answer));
  if(status==='enabled'){assert.equal(opened.scope,DOWNLOAD_SCOPE);assert.deepEqual(opened.tools.map(tool=>tool.name),NAMES);assert.equal(opened.note,DOWNLOAD_NOTE);}
  else assert.deepEqual(Object.keys(opened),['status']);
 }
 assert.deepEqual(service.requests.map(entry=>entry.method+' '+entry.path),Array(answers.length).fill('GET /v1/status'),'discovery submits nothing');
 assert.deepEqual(await openDownloadTools({socket:join(service.dir,'nothing-listens-here')}),{status:'unavailable'});
});

test('the drama socket setting is an absolute path of at most 100 bytes, and a wrong one is named without its value',()=>{
 assert.deepEqual(resolveDownloadMcpOptions({}),{socket:undefined});
 assert.deepEqual(resolveDownloadMcpOptions({MUSE_HONGGUO_DOWNLOAD_SOCKET:''}),{socket:undefined});
 assert.deepEqual(resolveDownloadMcpOptions({MUSE_HONGGUO_DOWNLOAD_SOCKET:'/run/muse-dev-hongguo/download.sock'}),{socket:'/run/muse-dev-hongguo/download.sock'});
 for(const value of ['relative/download.sock','/'+'a'.repeat(100)])
  assert.throws(()=>resolveDownloadMcpOptions({MUSE_HONGGUO_DOWNLOAD_SOCKET:value}),error=>error.message.includes('MUSE_HONGGUO_DOWNLOAD_SOCKET')&&!error.message.includes(value));
});

test('the tools drive the download service itself: start by name, watch, take links, and stay with their owner',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'dl-'));
 const service=await startTestService({socket:join(dir,'s'),dramas:[{seriesId:'7500000000000000001',title:'爱会有天意',episodes:3},
  {seriesId:'7500000000000000002',title:'重名的剧',episodes:2},{seriesId:'7500000000000000003',title:'重名的剧',episodes:5}]});
 t.after(async()=>{await service.close();await rm(dir,{recursive:true,force:true});});
 const d=door(t,{socket:service.socket}),bob=d.connect('bob');
 const value=async(name,args,bearer)=>(await d.call(name,args,bearer)).structuredContent;

 const started=await value('dl_start',{title:'爱会有天意'});
 assert.equal(started.ok,true);assert.match(started.job_id,/\S/);assert.equal(started.series.id,'7500000000000000001');assert.equal(started.series.title,'爱会有天意');
 let job=started;
 for(let tries=0;tries<200&&!['done','partial','failed','refused'].includes(job.state);tries++){await sleep(20);job=await value('dl_job',{job_id:started.job_id});}
 assert.equal(job.state,'done');assert.equal(job.done_episodes,'1–3');
 const links=await value('dl_links',{job_id:started.job_id,episodes:[1,3],ttl_sec:600});
 assert.deepEqual(links.items.map(item=>item.episode),[1,3]);
 for(const item of links.items)assert.match(item.url,/^https:\/\/download\.test\//);
 assert.deepEqual((await value('dl_jobs',{state:'done'})).items.map(item=>item.job_id),[started.job_id]);

 // Another person cannot see, link or stop the job, and learns nothing about whether it exists.
 for(const [name,args] of [['dl_job',{job_id:started.job_id}],['dl_links',{job_id:started.job_id}],['dl_stop',{job_id:started.job_id}]]){
  const answer=await d.call(name,args,bob);
  assert.equal(answer.isError,true,name);assert.equal(answer.structuredContent.code,'not_found',name);
 }
 assert.deepEqual((await value('dl_jobs',{},bob)).items,[]);
 // The same drama for a second person is served from what is stored: nothing more is asked of Hongguo.
 const downloads=service.engine.calls.download.length,again=await value('dl_start',{series_id:'7500000000000000001'},bob);
 assert.equal(again.state,'done');assert.equal(service.engine.calls.download.length,downloads);

 const ambiguous=await d.call('dl_start',{title:'重名的剧'});
 assert.equal(ambiguous.isError,true);assert.equal(ambiguous.structuredContent.code,'title_ambiguous');
 assert.deepEqual(ambiguous.structuredContent.candidates.map(item=>item.series_id).sort(),['7500000000000000002','7500000000000000003']);
 const picked=await value('dl_start',{series_id:ambiguous.structuredContent.candidates[0].series_id,episodes:[1]});
 assert.equal(picked.ok,true);
 assert.equal((await value('dl_stop',{job_id:picked.job_id})).job_id,picked.job_id);
});
