import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {ACCESS_TTL_MS,createAgentAccessStore} from './agent-access.mjs';
import {createGenMcp,INSTRUCTIONS,MCP_MAX_BODY} from './gen-mcp.mjs';
import {openStore} from './store.mjs';
import {createAccountServer} from './gateway.mjs';

const origin='https://muse.test';
const MODELS={image:{models:[{id:'gpt-image-2.6-sunburst',price:{unit:'image',yuan_per_unit:0.2,basis:'每张 ¥0.20'},status:'ok'}]},video:{models:[{id:'doubao-seedance-2-0-260128',price:{unit:'second',yuan_per_unit:0.46}}]},upscale:null,erase:null};
const JOB={job_id:'gj_'+'a'.repeat(24),kind:'image',state:'done',outputs:[{ref:'go_'+'a'.repeat(24)+'_0',kind:'image',w:1024,h:1024}],cost:{fen:20,yuan:'0.20',state:'exact',basis:''}};
const QUOTA={period:'month',month:'2026-12',limit_fen:50000,used_fen:1234,left_fen:48766,blocked:false};
const MONEY={mode:'enforce',total_fen:100000,used_fen:2500,left_fen:97500,by_kind:[{kind:'gen',calls:3,fen:60}],week_fen:60,days_left:11375};

const challenge='Bearer resource_metadata="https://muse.test/.well-known/oauth-protected-resource/api/muse/mcp", scope="gen.read"';
// The door over a real connection store, with the relay's reads and the money read answered from memory and recorded.
function door({relay:overrides={},credit=true,now}={}){
 const person=id=>({id,revision:1,disabled:false,feishuIdentities:[{appId:'cli_test',openId:'ou_'+id}]});
 const people=new Map([['ann',person('ann')],['bob',person('bob')]]),accounts={get:id=>people.get(id)};
 const access=createAgentAccessStore(new DatabaseSync(':memory:'),now?{now}:{});
 const agent=access.registerClient({name:'test agent',redirectUris:['http://127.0.0.1/callback']});
 // What an agent holds after `who` allowed it: `access` opens the door, `refresh` buys the next pair.
 const connect=(who,scope='gen.read')=>access.connect(people.get(who),agent.id,scope);
 const reads=[],warnings=[];
 const answers={models:()=>({status:200,value:MODELS}),quota:()=>({status:200,value:QUOTA}),jobs:()=>({status:200,value:{items:[JOB],next:null,window:{}}}),job:()=>({status:200,value:JOB}),
  links:({refs})=>({status:200,value:{items:refs.map(ref=>({ref,ok:true,url:'https://bucket.example/'+ref+'?X-Tos-Signature=s',expires_at:1_797_000_003,kind:'image',mime:'image/png',bytes:4321}))}}),...overrides};
 const relay={async read(what,input,session){reads.push({what,input:{...input,...input.search?{search:Object.fromEntries(input.search)}:{}},account:session.id});return answers[what](input,session);}};
 const handle=createGenMcp({access,accounts,relay,credit:credit?{me:id=>({...MONEY,account:id})}:undefined,publicOrigin:origin,now,onWarn:line=>warnings.push(line)});
 const token=connect('ann').access;
 let nextId=0;
 const post=async(message,headers={},bearer=token)=>{
  const prepared=await handle({method:'POST',headers:{...bearer?{authorization:'Bearer '+bearer}:{},'content-type':'application/json',accept:'application/json, text/event-stream',...headers},body:typeof message==='string'?message:JSON.stringify(message)});
  const answer=prepared.beforeReply?.()??prepared;
  return {status:answer.status,headers:answer.headers,body:answer.body===null?null:JSON.parse(answer.body)};
 };
 // One request the way a handshake-era client sends it, and one the way a 2026-07-28 client does.
 const old=(method,params,headers)=>post({jsonrpc:'2.0',id:++nextId,method,...params===undefined?{}:{params}},headers);
 const meta={'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientInfo':{name:'test',version:'1'},'io.modelcontextprotocol/clientCapabilities':{}};
 const modern=(method,params={},headers={})=>post({jsonrpc:'2.0',id:++nextId,method,params:{...params,_meta:meta}},
  {'mcp-protocol-version':'2026-07-28','mcp-method':method,...method==='tools/call'&&typeof params.name==='string'?{'mcp-name':params.name}:{},...headers});
 return {handle,access,agent,connect,people,token,reads,warnings,post,old,modern,meta};
}

test('a handshake-era client initializes, lists the tools and calls them',async()=>{
 const d=door();
 const started=await d.old('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'1'}});
 assert.equal(started.status,200);assert.equal(started.headers['content-type'],'application/json; charset=utf-8');assert.equal(started.headers['mcp-session-id'],undefined,'no session id is issued');
 assert.deepEqual(started.body.result,{protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'muse-gen',title:'Muse 生成服务',version:'1.0.0'},instructions:INSTRUCTIONS});
 assert.equal((await d.old('initialize',{protocolVersion:'2026-07-28'})).body.result.protocolVersion,'2025-11-25','an initialize for a version without a handshake gets the newest that has one');
 assert.equal((await d.old('initialize',{protocolVersion:'1999-01-01'})).body.result.protocolVersion,'2025-11-25');
 assert.deepEqual(await d.post({jsonrpc:'2.0',method:'notifications/initialized'}),{status:202,headers:{'cache-control':'no-store'},body:null});
 assert.deepEqual((await d.old('ping')).body.result,{});
 const listed=await d.old('tools/list',undefined,{'mcp-protocol-version':'2025-06-18'});
 assert.deepEqual(Object.keys(listed.body.result),['tools']);
 assert.deepEqual(listed.body.result.tools.map(tool=>tool.name),['gen_models','gen_jobs','gen_job','account_balance']);
 for(const tool of listed.body.result.tools){
  assert.deepEqual(Object.keys(tool),['name','title','description','inputSchema','annotations']);
  assert.match(tool.name,/^[A-Za-z0-9_.-]{1,128}$/);assert.equal(tool.inputSchema.type,'object');assert.equal(tool.inputSchema.additionalProperties,false);
  assert.deepEqual(tool.annotations,{readOnlyHint:true,openWorldHint:false},'every tool of this step only reads');
 }
 const models=await d.old('tools/call',{name:'gen_models',arguments:{}});
 assert.deepEqual(models.body.result,{content:[{type:'text',text:JSON.stringify(MODELS)}],structuredContent:MODELS});
 assert.deepEqual((await d.old('tools/call',{name:'gen_models',arguments:{kind:'video'}})).body.result.structuredContent,{video:MODELS.video});
 assert.deepEqual((await d.old('tools/call',{name:'gen_models'})).body.result.structuredContent,MODELS,'arguments may be left out');
 assert.deepEqual(d.reads.map(read=>[read.what,read.account]),[['models','ann'],['models','ann'],['models','ann']]);
});

test('the instructions are short enough for clients that cut them and name every tool',()=>{
 assert.ok(INSTRUCTIONS.length<2000);
 for(const name of ['gen_models','gen_jobs','gen_job','account_balance'])assert.ok(INSTRUCTIONS.includes(name));
});

test('registered video batches use the same personal jobs reader without adding a tool or a submit action',async()=>{
 const value={items:[{job_id:JOB.job_id,kind:'video',state:'running',progress:0.45}],next:null,window:null};
 const d=door({relay:{jobs:()=>({status:200,value})}}),args={kind:'video',project_id:'pj_'+'1'.repeat(16),ids:JOB.job_id+','+JOB.job_id};
 const listed=await d.old('tools/list'),tool=listed.body.result.tools.find(item=>item.name==='gen_jobs');
 assert.equal(tool.inputSchema.properties.ids.maxLength,1399);assert.equal(tool.inputSchema.properties.project_id.maxLength,19);
 assert.deepEqual(tool.annotations,{readOnlyHint:true,openWorldHint:false});
 const result=await d.old('tools/call',{name:'gen_jobs',arguments:args});
 assert.deepEqual(result.body.result.structuredContent,value);
 assert.deepEqual(d.reads,[{what:'jobs',input:{search:args},account:'ann'}]);
 const tooLong=await d.old('tools/call',{name:'gen_jobs',arguments:{...args,ids:'x'.repeat(1400)}});
 assert.equal(tooLong.body.result.isError,true);assert.equal(d.reads.length,1);
});

test('each tool reads through the relay for the token\'s own account',async()=>{
 const d=door();
 const jobs=await d.old('tools/call',{name:'gen_jobs',arguments:{state:'done',kind:'image',project:'剧A',q:'橘猫',from:'2026-12-01T00:00:00+08:00',limit:5,cursor:'abc'}});
 assert.deepEqual(jobs.body.result.structuredContent,{items:[JOB],next:null,window:{}});
 assert.deepEqual(d.reads.at(-1),{what:'jobs',input:{search:{state:'done',kind:'image',project:'剧A',q:'橘猫',from:'2026-12-01T00:00:00+08:00',limit:'5',cursor:'abc'}},account:'ann'});
 assert.deepEqual((await d.old('tools/call',{name:'gen_job',arguments:{job_id:JOB.job_id}})).body.result.structuredContent,JOB);
 assert.deepEqual(d.reads.at(-1),{what:'job',input:{id:JOB.job_id},account:'ann'});
 const linked=await d.old('tools/call',{name:'gen_job',arguments:{job_id:JOB.job_id,links:true}});
 assert.deepEqual(linked.body.result.structuredContent.outputs,[{...JOB.outputs[0],link:{url:'https://bucket.example/'+JOB.outputs[0].ref+'?X-Tos-Signature=s',expires_at:1_797_000_003,mime:'image/png',bytes:4321}}]);
 assert.deepEqual(d.reads.slice(-2).map(read=>[read.what,read.input,read.account]),[['job',{id:JOB.job_id},'ann'],['links',{refs:[JOB.outputs[0].ref]},'ann']]);
 const money=await d.old('tools/call',{name:'account_balance',arguments:{}});
 assert.deepEqual(money.body.result.structuredContent,{balance:{...MONEY,account:'ann'},quota:QUOTA});
 const bob=d.connect('bob').access;
 const other=await d.post({jsonrpc:'2.0',id:9,method:'tools/call',params:{name:'account_balance',arguments:{}}},{},bob);
 assert.equal(other.body.result.structuredContent.balance.account,'bob');assert.equal(d.reads.at(-1).account,'bob');
});

test('a job without outputs asks for no links, a link that cannot be signed says so, and no money service reads as null',async()=>{
 const queued={...JOB,state:'running',outputs:[]};
 const d=door({credit:false,relay:{job:()=>({status:200,value:queued})}});
 assert.deepEqual((await d.old('tools/call',{name:'gen_job',arguments:{job_id:JOB.job_id,links:true}})).body.result.structuredContent,queued);
 assert.deepEqual(d.reads.map(read=>read.what),['job']);
 assert.deepEqual((await d.old('tools/call',{name:'account_balance',arguments:{}})).body.result.structuredContent,{balance:null,quota:QUOTA});
 const gone=door({relay:{links:({refs})=>({status:200,value:{items:refs.map(ref=>({ref,ok:false,code:'gone',reason:'文件已经按保留期删了'}))}})}});
 assert.deepEqual((await gone.old('tools/call',{name:'gen_job',arguments:{job_id:JOB.job_id,links:true}})).body.result.structuredContent.outputs[0].link,{unavailable:'文件已经按保留期删了'});
});

test('a call that cannot be answered is a tool error the model can read, never a protocol error',async()=>{
 const d=door({relay:{job:()=>({status:404,value:{code:'not_found',reason:'没有这条生成记录'}}),models:()=>{throw Object.assign(Error('database is locked at /var/lib/secret-path'),{code:'ERR_SQLITE'});}}});
 const failed=(code,reason)=>({content:[{type:'text',text:JSON.stringify({code,reason})}],structuredContent:{code,reason},isError:true});
 const call=async(name,args)=>{const answer=await d.old('tools/call',{name,arguments:args});assert.equal(answer.status,200);return answer.body.result;};
 assert.deepEqual(await call('gen_job',{job_id:'gj_'+'b'.repeat(24)}),failed('not_found','没有这条生成记录'));
 assert.deepEqual(await call('gen_job',{}),failed('invalid_request','缺少参数 job_id'));
 assert.deepEqual(await call('gen_jobs',{who:'bob'}),failed('invalid_request','不认识的参数 who'));
 assert.deepEqual(await call('gen_jobs',{limit:51}),failed('invalid_request','参数 limit 不对：一页几条，1 到 50，默认 20'));
 assert.deepEqual(await call('gen_jobs',{limit:'5'}),failed('invalid_request','参数 limit 不对：一页几条，1 到 50，默认 20'));
 assert.deepEqual(await call('gen_jobs',{state:'lost'}),failed('invalid_request','参数 state 不对：只看一种状态：queued、running、done、failed、canceled、uncertain'));
 assert.deepEqual(await call('gen_job',{job_id:JOB.job_id,links:'yes'}),failed('invalid_request','参数 links 不对：true 时给每个成品一个临时下载链接'));
 assert.deepEqual(await call('gen_models',[]),failed('invalid_request','参数要是一个 JSON 对象'));
 assert.equal(d.reads.filter(read=>read.what!=='job').length,0,'a refused argument reads nothing');
 assert.deepEqual(await call('gen_models',{}),failed('failed','这次没查到，请稍后再试'));
 assert.deepEqual(d.warnings,['tool gen_models failed: ERR_SQLITE'],'the log names the tool and a code, not the message');
 const unknown=await d.old('tools/call',{name:'gen_submit',arguments:{}});
 assert.deepEqual(unknown.body.error,{code:-32602,message:'Unknown tool: gen_submit'});
 assert.deepEqual((await d.old('tools/call',{arguments:{}})).body.error,{code:-32602,message:'Invalid params: params.name is required'});
 assert.deepEqual((await d.old('tools/list',{cursor:'x'})).body.error,{code:-32602,message:'Invalid params: this list has one page and issues no cursor'});
 assert.deepEqual((await d.old('resources/list')).body.error,{code:-32601,message:'Method not found: resources/list'});
});

test('a token is held to 120 tool calls a minute',async()=>{
 const clock={ms:1_797_000_000_000};
 const d=door({now:()=>clock.ms});
 for(let n=0;n<120;n++)assert.equal((await d.old('tools/call',{name:'account_balance',arguments:{}})).body.result.isError,undefined);
 assert.deepEqual((await d.old('tools/call',{name:'account_balance',arguments:{}})).body.result.structuredContent,{code:'rate_limited',reason:'查得太快了，请过一分钟再试'});
 const bob=d.connect('bob').access;
 assert.equal((await d.post({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'account_balance',arguments:{}}},{},bob)).body.result.isError,undefined,'another connection has its own count');
 clock.ms+=60_000;
 assert.equal((await d.old('tools/call',{name:'account_balance',arguments:{}})).body.result.isError,undefined);
});

test('a 2026-07-28 client needs no handshake: discover, list and call carry resultType and the cache hints',async()=>{
 const d=door();
 const found=await d.modern('server/discover');
 assert.equal(found.status,200);
 assert.deepEqual(found.body.result,{resultType:'complete',supportedVersions:['2026-07-28','2025-11-25','2025-06-18','2025-03-26','2024-11-05'],capabilities:{tools:{}},
  _meta:{'io.modelcontextprotocol/serverInfo':{name:'muse-gen',title:'Muse 生成服务',version:'1.0.0'}},instructions:INSTRUCTIONS,ttlMs:300000,cacheScope:'public'});
 const listed=await d.modern('tools/list');
 assert.deepEqual(Object.keys(listed.body.result),['resultType','tools','ttlMs','cacheScope']);
 assert.equal(listed.body.result.resultType,'complete');assert.equal(listed.body.result.cacheScope,'public');assert.equal(listed.body.result.ttlMs,300000);
 assert.deepEqual(listed.body.result.tools,(await d.old('tools/list')).body.result.tools,'both eras list the same tools');
 const called=await d.modern('tools/call',{name:'gen_models',arguments:{kind:'image'}});
 assert.deepEqual(called.body.result,{resultType:'complete',content:[{type:'text',text:JSON.stringify({image:MODELS.image})}],structuredContent:{image:MODELS.image}});
 const refused=await d.modern('tools/call',{name:'gen_job',arguments:{}});
 assert.equal(refused.status,200);assert.equal(refused.body.result.resultType,'complete');assert.equal(refused.body.result.isError,true);
 const encoded=await d.modern('tools/call',{name:'account_balance',arguments:{}},{'mcp-name':'=?base64?'+Buffer.from('account_balance').toString('base64')+'?='});
 assert.equal(encoded.body.result.structuredContent.quota.month,'2026-12');
 assert.equal(found.headers['mcp-session-id'],undefined);
});

test('a 2026-07-28 request is checked against its headers and refused with the specification\'s codes',async()=>{
 const d=door();
 const refusal=async(answer,status,code,message)=>{const got=await answer;assert.equal(got.status,status);assert.equal(got.body.error.code,code);if(message)assert.match(got.body.error.message,message);return got;};
 await refusal(d.modern('tools/list',{},{'mcp-method':'tools/call'}),400,-32020,/Mcp-Method/);
 await refusal(d.modern('tools/list',{},{'mcp-protocol-version':'2025-11-25'}),400,-32020,/MCP-Protocol-Version/);
 await refusal(d.post({jsonrpc:'2.0',id:1,method:'tools/list',params:{_meta:d.meta}},{'mcp-method':'tools/list'}),400,-32020,/MCP-Protocol-Version header is missing/);
 await refusal(d.post({jsonrpc:'2.0',id:1,method:'tools/list',params:{_meta:d.meta}},{'mcp-protocol-version':'2026-07-28'}),400,-32020,/Mcp-Method header is missing/);
 await refusal(d.post({jsonrpc:'2.0',id:1,method:'tools/list'},{'mcp-protocol-version':'2026-07-28','mcp-method':'tools/list'}),400,-32602,/_meta/);
 await refusal(d.post({jsonrpc:'2.0',id:1,method:'tools/list',params:{_meta:{'io.modelcontextprotocol/protocolVersion':'2026-07-28'}}},{'mcp-protocol-version':'2026-07-28','mcp-method':'tools/list'}),400,-32602,/clientCapabilities/);
 await refusal(d.modern('tools/call',{name:'gen_models',arguments:{}},{'mcp-name':'gen_jobs'}),400,-32020,/Mcp-Name/);
 await refusal(d.post({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'gen_models',_meta:d.meta}},{'mcp-protocol-version':'2026-07-28','mcp-method':'tools/call'}),400,-32020,/Mcp-Name header is missing/);
 const future={...d.meta,'io.modelcontextprotocol/protocolVersion':'2027-01-01'};
 const unsupported=await refusal(d.post({jsonrpc:'2.0',id:7,method:'tools/list',params:{_meta:future}},{'mcp-protocol-version':'2027-01-01','mcp-method':'tools/list'}),400,-32022);
 assert.deepEqual(unsupported.body,{jsonrpc:'2.0',id:7,error:{code:-32022,message:'Unsupported protocol version',data:{supported:['2026-07-28','2025-11-25','2025-06-18','2025-03-26','2024-11-05'],requested:'2027-01-01'}}});
 await refusal(d.old('tools/list',undefined,{'mcp-protocol-version':'2027-01-01'}),400,-32022);
 await refusal(d.modern('ping'),404,-32601,/ping/);
 await refusal(d.modern('resources/list'),404,-32601);
 await refusal(d.modern('tools/call',{name:'gen_submit',arguments:{}}),200,-32602,/Unknown tool: gen_submit/);
 await refusal(d.modern('tools/list',{cursor:'x'}),200,-32602);
 assert.equal(d.reads.length,0);
});

test('nothing but a usable access credential in Authorization gets past the door',async()=>{
 const d=door();
 const list={jsonrpc:'2.0',id:1,method:'tools/list'};
 // Without a credential the answer says where to sign in; with one that does not open the door it also says the credential is no good, never why.
 const answer=header=>({status:401,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store','www-authenticate':header},body:{code:'unauthorized',reason:'还没有登录，或者登录已经失效。请在智能体里重新连接 Muse，用飞书登录。'}});
 const closed=answer(challenge),refused=answer(challenge.replace('Bearer ','Bearer error="invalid_token", '));
 assert.deepEqual(await d.post(list,{},null),closed);
 assert.deepEqual(await d.post(list,{},d.token.slice(0,-1)+(d.token.endsWith('A')?'B':'A')),refused);
 assert.deepEqual(await d.post(list,{authorization:'Basic '+Buffer.from('ann:'+d.token).toString('base64')},null),closed,'only Bearer is read');
 assert.deepEqual(await d.post(list,{authorization:d.token},null),closed,'the scheme is required');
 assert.deepEqual(await d.post(list,{authorization:'Bearer '+d.token+' extra'},null),closed,'one credential and nothing after it');
 assert.deepEqual(await d.post(list,{},d.connect('ann').refresh),refused,'a refresh credential does not open the door');
 const get=await d.handle({method:'GET',headers:{},body:''});
 assert.equal(get.status,401,'a GET without a credential learns nothing about the door');
 d.access.revokeCredential(d.token);
 assert.deepEqual(await d.post(list),refused,'a connection the agent signed out of');
 const again=d.connect('ann').access;
 assert.equal((await d.post(list,{},again)).status,200);
 d.people.get('ann').revision++;
 assert.deepEqual(await d.post(list,{},again),refused,'connections end with the account\'s sign-ins');
 const bob=d.connect('bob').access;
 assert.equal((await d.post(list,{},bob)).status,200);
 d.people.get('bob').feishuIdentities=[];
 assert.deepEqual(await d.post(list,{},bob),refused,'an account that may no longer connect agents');
 assert.equal(d.reads.length,0);
});

test('a connection that was not allowed a tool\'s scope is told which scope to ask the person for',async()=>{
 const d=door();
 assert.throws(()=>d.connect('ann','other.scope'),/Invalid agent connection/);
 const narrow=d.connect('ann','knowledge.read').access;
 const call=modern=>({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'gen_models',arguments:{},...modern?{_meta:d.meta}:{}}});
 for(const [message,headers] of [[call(false),{}],[call(true),{'mcp-protocol-version':'2026-07-28','mcp-method':'tools/call','mcp-name':'gen_models'}]]){
  const answer=await d.post(message,headers,narrow);
  assert.equal(answer.status,403);assert.equal(answer.body.code,'insufficient_scope');
  assert.equal(answer.headers['www-authenticate'],challenge.replace('Bearer ','Bearer error="insufficient_scope", '));
 }
 assert.equal((await d.post({jsonrpc:'2.0',id:2,method:'tools/list'},{},narrow)).status,200,'listing the tools needs no scope');
 assert.equal(d.reads.length,0);
});

test('the door answers one JSON-RPC message per POST and nothing else',async()=>{
 const d=door();
 const auth={authorization:'Bearer '+d.token};
 for(const method of ['GET','DELETE','PUT']){
  const answer=await d.handle({method,headers:auth,body:''});
  assert.deepEqual(answer,{status:405,headers:{allow:'POST','cache-control':'no-store'},body:null});
 }
 assert.equal((await d.post({jsonrpc:'2.0',id:1,method:'tools/list'},{origin})).status,200,'this site\'s own origin');
 const foreign=await d.post({jsonrpc:'2.0',id:1,method:'tools/list'},{origin:'https://evil.test'});
 assert.equal(foreign.status,403);assert.equal(foreign.body.error.message,'Origin not allowed');
 assert.deepEqual((await d.post('{not json')).body,{jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}});
 const batch=await d.post([{jsonrpc:'2.0',id:1,method:'tools/list'}]);
 assert.equal(batch.status,400);assert.equal(batch.body.error.code,-32600);
 for(const bad of ['null','"text"',{id:1,method:'tools/list'},{jsonrpc:'2.0',id:1},{jsonrpc:'2.0',id:{},method:'tools/list'},{jsonrpc:'1.0',id:1,method:'tools/list'}]){
  const answer=await d.post(bad);
  assert.equal(answer.status,400);assert.equal(answer.body.error.code,-32600);
 }
 assert.equal((await d.post({jsonrpc:'2.0',id:1,method:'tools/call',params:['gen_models']})).body.error.code,-32602);
 assert.equal((await d.handle({method:'POST',headers:auth,body:null})).status,413);
 assert.equal((await d.handle({method:'POST',headers:auth,body:'x'.repeat(MCP_MAX_BODY+1)})).status,413);
 assert.deepEqual(await d.post({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:1}}),{status:202,headers:{'cache-control':'no-store'},body:null});
 assert.equal((await d.post({jsonrpc:'2.0',id:'text-id',method:'ping'})).body.id,'text-id');
});

test('the gateway serves the door at /api/muse/mcp ahead of the sign-in gate, and no answer or log line carries a credential',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-gen-mcp-'));
 const store=await openStore(join(dir,'accounts.json'));await store.create('editor','pw');
 // Only an account with a verified Feishu identity may connect agents.
 const account=await store.resolveFeishuIdentity({appId:'cli_test',openId:'ou_editor',name:'编辑'},{bindAccountId:store.list()[0].id});
 const reads=[];
 const genRelay={stopAdmission(){},async handle(){throw Error('the HTTP routes are not used here');},
  async read(what,input,session){reads.push([what,session.id]);return what==='models'?{status:200,value:MODELS}:what==='quota'?{status:200,value:QUOTA}:{status:404,value:{code:'not_found',reason:'没有这条生成记录'}};}};
 const logs=[],original={error:console.error,log:console.log};console.error=(...args)=>logs.push(args.join(' '));console.log=(...args)=>logs.push(args.join(' '));
 const server=createAccountServer({store,runtime:{ensure:()=>{throw Error('No workspace backend needed');}},publicOrigin:origin,genRelay,creditHttp:{me:id=>({...MONEY,account:id}),handle:async()=>false}});
 const access=createAgentAccessStore(new DatabaseSync(':memory:'));
 assert.deepEqual(server.openAgentDoor({access}),{door:true});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{console.error=original.error;console.log=original.log;server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true});});
 const url='http://127.0.0.1:'+server.address().port+'/api/muse/mcp';
 const token=access.connect(account,access.registerClient({name:'gateway test',redirectUris:['http://127.0.0.1/callback']}).id,'gen.read').access,seen=[];
 const send=async(message,{bearer=token,method='POST',headers={}}={})=>{
  const response=await fetch(url,{method,headers:{...bearer?{authorization:'Bearer '+bearer}:{},'content-type':'application/json',accept:'application/json, text/event-stream',...headers},body:method==='POST'?JSON.stringify(message):undefined});
  const text=await response.text();seen.push(text,JSON.stringify([...response.headers]));
  return {status:response.status,headers:response.headers,body:text?JSON.parse(text):null};
 };
 const started=await send({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'t',version:'1'}}});
 assert.equal(started.status,200);assert.equal(started.body.result.serverInfo.name,'muse-gen');assert.equal(started.headers.get('cache-control'),'no-store');
 assert.equal((await send({jsonrpc:'2.0',method:'notifications/initialized'})).status,202);
 assert.equal((await send(null,{method:'GET'})).status,405);
 const money=await send({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'account_balance',arguments:{}}});
 assert.deepEqual(money.body.result.structuredContent,{balance:{...MONEY,account:account.id},quota:QUOTA});
 const modern=await send({jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'gen_models',arguments:{},_meta:{'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientCapabilities':{}}}},
  {headers:{'MCP-Protocol-Version':'2026-07-28','Mcp-Method':'tools/call','Mcp-Name':'gen_models'}});
 assert.equal(modern.body.result.resultType,'complete');assert.deepEqual(modern.body.result.structuredContent,MODELS);
 assert.deepEqual(reads,[['quota',account.id],['models',account.id]]);
 const anonymous=await send({jsonrpc:'2.0',id:4,method:'tools/list'},{bearer:null});
 assert.equal(anonymous.status,401);assert.equal(anonymous.headers.get('www-authenticate'),challenge,'the 401 says where an agent signs in');
 assert.equal((await send({jsonrpc:'2.0',id:4,method:'tools/list'},{bearer:token.slice(0,-2)+'zz'})).status,401);
 const big=await send({jsonrpc:'2.0',id:5,method:'tools/call',params:{name:'gen_models',arguments:{pad:'x'.repeat(MCP_MAX_BODY)}}});
 assert.equal(big.status,413);
 // A sign-in is not an agent credential, and an agent credential is not a sign-in anywhere else on the gateway.
 const login=await fetch(url.replace('/api/muse/mcp','/login'),{method:'POST',redirect:'manual',headers:{origin},body:'username=editor&password=pw'});
 const session=login.headers.get('set-cookie').split(';')[0];
 assert.equal((await send({jsonrpc:'2.0',id:6,method:'tools/list'},{bearer:session.slice(session.indexOf('=')+1)})).status,401);
 assert.equal((await send({jsonrpc:'2.0',id:6,method:'tools/list'},{bearer:null,headers:{cookie:session}})).status,401);
 for(const path of ['/api/muse/gen/models','/api/muse/identity','/api/muse/credit/me']){
  const response=await fetch(url.replace('/api/muse/mcp',path),{headers:{authorization:'Bearer '+token}});
  assert.equal(response.status,401,path);await response.text();
 }
 assert.ok(![...seen,...logs].join('\n').includes(token.slice(4)),'the credential appears in no answer and no log line');
});

function heldRead(value){
 let entered,release;
 const started=new Promise(resolve=>{entered=resolve;}),held=new Promise(resolve=>{release=resolve;});
 return {started,release,async read(){entered();await held;return {status:200,value};}};
}

test('gen.read recheck blocks link signing when the connection ends during the job read',async()=>{
 for(const era of ['old','modern'])for(const end of ['disconnect','revision','disabled','identity']){
  const job=heldRead(JOB),d=door({relay:{job:()=>job.read()}});
  const request=d[era]('tools/call',{name:'gen_job',arguments:{job_id:JOB.job_id,links:true}});
  await job.started;
  if(end==='disconnect')d.access.revokeCredential(d.token);
  if(end==='revision')d.people.get('ann').revision++;
  if(end==='disabled')d.people.get('ann').disabled=true;
  if(end==='identity')d.people.get('ann').feishuIdentities=[];
  job.release();const response=await request;
  assert.equal(response.status,401,`${era}, ${end}`);
  assert.equal(response.body.code,'unauthorized');
  assert.deepEqual(d.reads.map(item=>item.what),['job'],'no signed link is requested after the loss');
  assert.ok(!JSON.stringify(response.body).includes(JOB.job_id),'the private job is not returned');
 }
});

test('gen.read recheck discards a link signed while the connection was ending',async()=>{
 for(const era of ['old','modern']){
  const link=heldRead({items:[{ref:JOB.outputs[0].ref,ok:true,url:'https://example.invalid/private-signed',expires_at:1797000003,mime:'image/png',bytes:4321}]});
  const d=door({relay:{links:()=>link.read()}});
  const request=d[era]('tools/call',{name:'gen_job',arguments:{job_id:JOB.job_id,links:true}});
  await link.started;d.access.revokeCredential(d.token);link.release();
  const response=await request;
  assert.equal(response.status,401);assert.equal(response.body.code,'unauthorized');
  assert.deepEqual(d.reads.map(item=>item.what),['job','links']);
  assert.ok(!JSON.stringify(response.body).includes('private-signed'));
 }
});

test('gen.read recheck protects each long generation read before the result leaves the door',async()=>{
 const cases=[['gen_models','models',MODELS,{}],['gen_jobs','jobs',{items:[JOB],next:null,window:{}},{}],
  ['gen_job','job',JOB,{job_id:JOB.job_id}],['account_balance','quota',QUOTA,{}]];
 for(const era of ['old','modern'])for(const [name,read,value,args] of cases){
  const held=heldRead(value),d=door({relay:{[read]:()=>held.read()}});
  const request=d[era]('tools/call',{name,arguments:args});
  await held.started;d.access.revokeCredential(d.token);held.release();
  const response=await request;
  assert.equal(response.status,401,`${era}, ${name}`);assert.equal(response.body.code,'unauthorized');
  assert.ok(!JSON.stringify(response.body).includes(JOB.job_id));
  assert.ok(!JSON.stringify(response.body).includes('left_fen'));
 }
});

test('gen.read recheck preserves an in-flight call when its still-valid credential is refreshed',async()=>{
 const job=heldRead(JOB),d=door({relay:{job:()=>job.read()}}),pair=d.connect('ann');
 const message={jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'gen_job',arguments:{job_id:JOB.job_id,links:true}}};
 const request=d.post(message,{},pair.access);await job.started;
 const accounts={get:id=>d.people.get(id)},next=d.access.renew(pair.refresh,d.agent.id,accounts);
 assert.ok(next);assert.equal(next.grantId,pair.grantId);
 assert.ok(d.access.renew(pair.refresh,d.agent.id,accounts),'the original refresh grace still permits concurrent renewal');
 job.release();const response=await request;
 assert.equal(response.status,200);assert.equal(response.body.result.structuredContent.job_id,JOB.job_id);
 assert.deepEqual(d.reads.map(item=>item.what),['job','links']);
});

test('gen.read recheck refuses an expired original credential after its connection was refreshed',async()=>{
 const clock={ms:1797000000000},job=heldRead(JOB),d=door({now:()=>clock.ms,relay:{job:()=>job.read()}}),pair=d.connect('ann');
 const message={jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'gen_job',arguments:{job_id:JOB.job_id,links:true}}};
 const pending=d.post(message,{},pair.access);await job.started;clock.ms+=ACCESS_TTL_MS-1;
 const next=d.access.renew(pair.refresh,d.agent.id,{get:id=>d.people.get(id)});assert.ok(next);clock.ms+=1;
 job.release();const expired=await pending;assert.equal(expired.status,401);
 assert.deepEqual(d.reads.map(item=>item.what),['job'],'the expired credential does not sign');
 const renewed=await d.post(message,{},next.access);assert.equal(renewed.status,200);
 assert.equal(renewed.body.result.structuredContent.job_id,JOB.job_id);
});

test('gen.read recheck protects the final HTTP write if the connection ends after the handler returns',async t=>{
 const account={id:'synthetic-a',revision:1,disabled:false,feishuIdentities:[{appId:'fixture',openId:'fixture'}]};
 class Accounts extends EventEmitter{get(id){return id===account.id?account:undefined;}list(){return [account];}}
 const store=new Accounts(),access=createAgentAccessStore(new DatabaseSync(':memory:'));t.after(()=>access.close());
 const agent=access.registerClient({name:'synthetic',redirectUris:['http://127.0.0.1/callback']}),grant=access.connect(account,agent.id,'gen.read');
 let checks=0,revoked=false;
 const wrapped={...access,verify(token,accounts){const result=access.verify(token,accounts);
  if(++checks===2)queueMicrotask(()=>{access.disconnect(account,grant.grantId);revoked=true;});return result;}};
 const relay={async read(){return {status:200,value:{...JOB,marker:'synthetic-private-result'}};}};
 const server=createAccountServer({store,genRelay:relay,publicOrigin:'https://fixture.invalid'});
 assert.equal(server.openAgentDoor({access:wrapped}).door,true);
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
 const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/muse/mcp',{method:'POST',
  headers:{authorization:'Bearer '+grant.access,'content-type':'application/json'},
  body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'gen_job',arguments:{job_id:JOB.job_id}}})});
 const body=await response.json();assert.equal(revoked,true);assert.equal(response.status,401);
 assert.equal(body.code,'unauthorized');assert.ok(!JSON.stringify(body).includes('synthetic-private-result'));
});
