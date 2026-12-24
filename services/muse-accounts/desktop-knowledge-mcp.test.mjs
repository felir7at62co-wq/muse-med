/** Offline desktop login to company knowledge. The last case uses the console's actual Unix socket reader. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,mkdir,realpath,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {configureAgentDoor,createAccountServer} from './gateway.mjs';
import {createAgentAccessStore} from './agent-access.mjs';
import {createCompanyKnowledgeTools} from './company-knowledge-tools.mjs';
import {createMemorySessionStore} from './session-store.mjs';
import {MCP_MAX_BODY} from './gen-mcp.mjs';

const path='/api/muse/desktop/knowledge/mcp',marker='x-muse-desktop-knowledge',header='x-muse-account-token';
const READER='0123456789abcdef',OTHER='0123456789abcdee';
const search='company_knowledge_search',read='company_knowledge_read';
const init={jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25'}};
const list={jsonrpc:'2.0',id:2,method:'tools/list'};
const call=(name,args={})=>({jsonrpc:'2.0',id:3,method:'tools/call',params:{name,arguments:args}});
const member=id=>({id,username:id,revision:1,disabled:false,admin:false,feishuIdentities:[{appId:'offline',openId:'user-'+id}]});

async function fixture(t,{socket,devOnlyAdmin=false,open=true,knowledge=true,change,managed=()=>false,verifyMember=async()=>true}={}){
 let time=1_830_000_000_000,generation=0;
 const now=()=>time,people=new Map([READER,OTHER].map(id=>[id,member(id)]));
 const store=Object.assign(new EventEmitter(),{get:id=>people.get(id),list:()=>[...people.values()]});
 const sessions=createMemorySessionStore({now}),access=createAgentAccessStore(new DatabaseSync(':memory:'),{now});
 const issue=id=>sessions.issue({id,revision:people.get(id).revision,expiry:now()+120_000});
 const login=await issue(READER);
 const carrier=createServer();
 await new Promise((resolve,reject)=>carrier.once('error',reject).listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+carrier.address().port;
 const server=createAccountServer({store,now,sessionStore:sessions,httpServer:carrier,environment:'development',
  devOnlyAdmin,publicOrigin:origin,credit:{trialSpend:{managed}},
  genRelay:{stopAdmission(){},read:async()=>{generation++;return {status:200,value:{}};}}});
 t.after(async()=>{
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  await server.closeFeishuLogin();
  access.close();
 });
 const seen=[];
 if(socket)configureAgentDoor({accountServer:server,env:{MUSE_COMPANY_KNOWLEDGE_SOCKET:socket}})(access);
 else if(open){
  const group=createCompanyKnowledgeTools({socket:join(tmpdir(),'fixture.sock')});
  group.verifyMember=verifyMember;
  for(const tool of group.tools)tool.run=async(args,ctx)=>{
   seen.push({id:ctx.account.id,connection:ctx.grantId});
   if(change)await change({id:ctx.account.id,people,sessions,server,login,expire:()=>{time+=120_001;}});
   return {audience:'company',title:'PRIVATE_REPLY_FIXTURE'};
  };
  // A future, unrelated contribution must never appear on the native route.
  group.tools.push({...group.tools[0],name:'company_other',annotations:{readOnlyHint:false}});
  server.openAgentDoor({access,...knowledge?{knowledge:group}:{}});
 }
 async function rpc(message,{route=path,token=login,method='POST',headers={},body}={}){
  const result=await fetch(origin+route,{method,redirect:'manual',
   headers:{'content-type':'application/json',...token?{[header]:token}:{},...headers},
   ...method==='POST'?{body:body??JSON.stringify(message)}:{}});
  const raw=await result.text();
  if(route===path){
   assert.equal(result.headers.get(marker),'1');
   assert.equal(result.headers.get('cache-control'),'no-store');
   assert.equal(result.headers.has('www-authenticate'),false);
  }
  assert.ok(!raw.includes(login),'login must stay at the gateway');
  return {status:result.status,headers:result.headers,raw,value:raw?JSON.parse(raw):null};
 }
 return {rpc,people,access,server,login,sessions,issue,seen,generation:()=>generation};
}

test('desktop probe, discovery, initialization and calls expose the two knowledge reads only',async t=>{
 const f=await fixture(t);
 const probe=await f.rpc(null,{method:'HEAD',token:null});
 assert.equal(probe.status,405);assert.equal(probe.headers.get('allow'),'POST');assert.equal(probe.raw,'');
 const start=await f.rpc(init);
 assert.equal(start.status,200);assert.equal(start.value.result.protocolVersion,'2025-11-25');
 const ready=await f.rpc({jsonrpc:'2.0',method:'notifications/initialized'});
 assert.equal(ready.status,202);assert.equal(ready.raw,'');
 const tools=(await f.rpc(list)).value.result.tools;
 assert.deepEqual(tools.map(tool=>tool.name),[search,read]);
 assert.ok(tools.every(tool=>tool.annotations.readOnlyHint&&!tool.annotations.openWorldHint));
 for(const name of ['gen_models','company_other','knowledge.suggest','data_station_search']){
  const denied=await f.rpc(call(name));
  assert.ok(denied.value.error);assert.equal(denied.value.result,undefined);
 }
 for(const args of [{account:OTHER},{scope:'gen.read'},{bot:'grader'},{audience:'owner'}]){
  assert.equal((await f.rpc(call(search,args))).value.result.isError,true);
 }
 assert.equal(f.generation(),0);assert.equal(f.seen.length,0);
 const result=(await f.rpc(call(search,{skills:true}))).value.result;
 assert.deepEqual(JSON.parse(result.content[0].text),result.structuredContent);
 assert.equal(result.structuredContent.title,'PRIVATE_REPLY_FIXTURE');
 await f.rpc(call(read,{page:'doc-fixture'}));
 await f.rpc(call(search),{token:await f.issue(OTHER)});
 assert.deepEqual(f.seen.map(item=>item.id),[READER,READER,OTHER]);
 assert.match(f.seen[0].connection,/^[0-9a-f]{12}$/);
 assert.equal(f.seen[0].connection,f.seen[1].connection);
 assert.notEqual(f.seen[0].connection,f.seen[2].connection);
 assert.equal(f.access.list(f.people.get(READER)).length,0);
});

test('the desktop and public OAuth transports do not accept each other’s credentials',async t=>{
 const f=await fixture(t);
 const client=f.access.registerClient({name:'offline',redirectUris:['http://127.0.0.1/callback']});
 const external=f.access.connect(f.people.get(READER),client.id,'knowledge.read').access;
 const publicList=token=>f.rpc(list,{route:'/api/muse/mcp',token:null,headers:{authorization:'Bearer '+token}});
 assert.equal((await publicList(external)).status,200);
 assert.equal((await publicList(f.login)).status,401);
 assert.equal((await f.rpc(list,{route:'/api/muse/mcp'})).status,401);
 assert.equal((await f.rpc(list,{token:external})).status,401);
 assert.equal((await f.rpc(list,{token:null})).status,401);
 for(const headers of [{cookie:'fixture=other'},{authorization:'Bearer '+external},{origin:'https://example.invalid'},
   {'sec-fetch-site':'same-origin'},{referer:'https://example.invalid/'},{'proxy-authorization':OTHER}]){
  assert.equal((await f.rpc(call(search),{headers})).status,403);
 }
 assert.equal((await f.rpc(call(search),{route:path+'?account=other'})).status,403);
 assert.equal((await f.rpc(call(search),{headers:{'content-type':'text/plain'}})).status,415);
 assert.equal((await f.rpc(init,{body:'bad'})).status,400);
 assert.equal((await f.rpc(init,{body:'a'.repeat(MCP_MAX_BODY+1)})).status,413);
 assert.equal(f.seen.length,0);
});

test('only the desktop copies of the read tools accept a different prior task id',async t=>{
 const f=await fixture(t);
 const client=f.access.registerClient({name:'offline',redirectUris:['http://127.0.0.1/callback']});
 const grant=f.access.connect(f.people.get(READER),client.id,'knowledge.read').access;
 const external=message=>f.rpc(message,{route:'/api/muse/mcp',token:null,headers:{authorization:'Bearer '+grant}});
 const desktop=(await f.rpc(list)).value.result.tools,shared=(await external(list)).value.result.tools;
 const source='a'.repeat(64),target='b'.repeat(64);
 for(const name of [search,read]){
  const inputs=desktop.find(item=>item.name===name).inputSchema.properties;
  assert.equal(inputs.resume_from_task.pattern,'^[0-9a-f]{64}$');
  assert.equal(shared.find(item=>item.name===name).inputSchema.properties.resume_from_task,undefined);
  const args={...name===read?{page:'doc-example'}:{},resume_from_task:source,task_ref:target};
  assert.equal((await external(call(name,args))).value.result.structuredContent.code,'invalid_request');
  for(const malformed of [{task_ref:undefined},{task_ref:source},{task_ref:'ordinary_task'},{task_ref:target.toUpperCase()},
    {resume_from_task:source.toUpperCase()},{resume_from_task:'a'.repeat(63)}]){
   assert.equal((await f.rpc(call(name,{...args,...malformed}))).value.result.structuredContent.code,'invalid_request');
  }
 }
 assert.equal(f.seen.length,0);
});

test('a missing public door, absent knowledge service or gateway shutdown leaves the native route closed',async t=>{
 for(const options of [{open:false},{knowledge:false},{}]){
  const f=await fixture(t,options);
  if(options.open!==false&&options.knowledge!==false)f.server.stopAdmission();
  assert.equal((await f.rpc(list)).status,503);
  assert.equal(f.seen.length,0);
 }
});

test('the native route observes the administrator-only setting and both kinds of trial login',async t=>{
 const restricted=await fixture(t,{devOnlyAdmin:true});
 assert.equal((await restricted.rpc(list)).status,401);
 restricted.people.get(READER).admin=true;
 assert.equal((await restricted.rpc(list)).status,200);
 const trial=await fixture(t);
 assert.equal(await trial.sessions.restrictTrial(trial.login),true);
 assert.equal((await trial.rpc(list)).status,401);
 const managed=await fixture(t,{managed:()=>true});
 assert.equal((await managed.rpc(list)).status,401);
});

test('an account change, logout, expiry or shutdown while a read is pending withholds the result',async t=>{
 for(const [name,change] of Object.entries({
  signout:({sessions,login})=>sessions.revoke(login),
  disabled:({people,id})=>{people.get(id).disabled=true;},
  revision:({people,id})=>{people.get(id).revision++;},
  removed:({people,id})=>{people.delete(id);},
  trial:({sessions,login})=>sessions.restrictTrial(login),
  expiry:({expire})=>expire(),
  draining:({server})=>server.stopAdmission(),
 })){
  const f=await fixture(t,{change});
  const hidden=await f.rpc(call(search));
  assert.equal(f.seen.length,1,name);
  assert.equal(hidden.status,name==='draining'?503:401,name);
  assert.ok(!hidden.raw.includes('PRIVATE_REPLY_FIXTURE'),name);
  assert.equal((await f.rpc(call(search))).status,hidden.status,name);
  assert.equal(f.seen.length,1,name);
 }
});

test('parallel desktop readers stay bound to their own login and recheck it before sending the response',async t=>{
 let release,entered;
 const hold=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{entered=resolve;});
 const f=await fixture(t,{change:async({id})=>{if(id===READER){entered();await hold;}}});
 const first=f.rpc(call(search));
 try{
  await started;
  const second=await f.rpc(call(search),{token:await f.issue(OTHER)});
  assert.equal(second.status,200);
  await f.sessions.revoke(f.login);
 }finally{release();}
 assert.equal((await first).status,401);
 assert.deepEqual(f.seen.map(row=>row.id),[READER,OTHER]);
});

const socketTest={skip:process.platform==='win32'?'the console uses a POSIX socket':false};
const probe=(f,token=f.login,extra={})=>f.rpc(null,{method:'HEAD',token,headers:{'x-muse-knowledge-revalidate':'1',...extra}});
const epochHeader='x-muse-knowledge-epoch';

test('a catalog marker requires a current membership check and never masks a malformed reply',async t=>{
 let answer=true;
 const f=await fixture(t,{verifyMember:async()=>answer});
 const legacy=await probe(f);
 assert.equal(legacy.status,204);
 assert.equal(legacy.headers.get(epochHeader),null);
 const marker='a'.repeat(64);
 answer={catalogEpoch:marker};
 assert.equal((await probe(f)).headers.get(epochHeader),marker);
 assert.equal((await f.rpc(null,{method:'HEAD',token:null})).headers.get(epochHeader),null);
 const transitioned=await f.rpc(call(search));
 assert.equal(transitioned.value.result.structuredContent.code,'knowledge_changed');
 assert.doesNotMatch(transitioned.raw,/PRIVATE_REPLY_FIXTURE/);
 for(answer of [null,{}, {catalogEpoch:marker.toUpperCase()},{catalogEpoch:marker,other:'unexpected'}]){
  const rejected=await probe(f);
  assert.equal(rejected.status,503);
  assert.equal(rejected.headers.get(epochHeader),null);
  const response=await f.rpc(call(search));
  assert.equal(response.value.result.isError,true);
  assert.doesNotMatch(response.raw,/PRIVATE_REPLY_FIXTURE/);
 }
 answer=false;
 const denied=await probe(f);
 assert.equal(denied.status,403);
 assert.equal(denied.headers.get(epochHeader),null);
});

test('membership probes fail closed during sign-out, missing verification and private service outages',async t=>{
 const missing=await fixture(t,{verifyMember:null});
 assert.equal((await probe(missing)).status,503);
 assert.equal((await missing.rpc(call(search))).status,503);
 const lost=await fixture(t,{verifyMember:async()=>{throw Error('private socket unavailable');}});
 assert.equal((await probe(lost)).status,503);
 const denied=await lost.rpc(call(search));
 assert.equal(denied.value.result.isError,true);
 assert.doesNotMatch(denied.raw,/PRIVATE_REPLY_FIXTURE|private socket/);
 const started=Promise.withResolvers(),resume=Promise.withResolvers();
 const f=await fixture(t,{verifyMember:async()=>{started.resolve();await resume.promise;return true;}});
 const response=probe(f);
 try{await started.promise;await f.sessions.revoke(f.login);}finally{resume.resolve();}
 assert.equal((await response).status,401);
});

async function company(t,{intercept}={}){
 const {openState}=await import('../muse-console/state.mjs');
 const {STATE_SCHEMAS,contextOf}=await import('../muse-console/server.mjs');
 const {createKnowledgePages,parseKnowledgeSources,docId}=await import('../muse-console/knowledge-pages.mjs');
 const {createCompanyKnowledgeHandler,listenCompanyKnowledge}=await import('../muse-console/company-knowledge.mjs');
 const dir=await realpath(await mkdtemp(join(tmpdir(),'dk-'))),socket=join(dir,'s'),root=join(dir,'source');
 const database=()=>openState(join(dir,'state.sqlite'),{schemas:STATE_SCHEMAS});
 let state=database(),service;
 t.after(async()=>{await service?.close();state.close();await rm(dir,{force:true,recursive:true});});
 await mkdir(join(root,'methods'),{recursive:true});
 await writeFile(join(root,'methods/guide.md'),'---\nprivacy: company\nskill: example\ntitle: Fiction\nsummary: Offline example\n---\nTEST_METHOD_BODY');
 await writeFile(join(root,'owner.md'),'---\nprivacy: owner\n---\nOWNER_ONLY');
 await writeFile(join(root,'team.md'),'---\nprivacy: company\ndepartments: [team]\n---\nTEAM_ONLY');
 const people=[{id:READER,name:'Reader',departmentPaths:[]}],org={current:()=>({members:people,organization:{departments:[]}})};
 const sources=parseKnowledgeSources({version:1,sources:[{id:'company',title:'Methods',path:root,default:'company',skillDirectories:['methods']}]});
 const config={basePath:'/console',roles:{owner:'owner',admins:[]},knowledgeReadsDays:180};
 const deps={config,state,records:()=>null,org,knowledgePages:createKnowledgePages({sources}),sources:{},now:Date.now};
 const start=async()=>{
  const handler=createCompanyKnowledgeHandler({context:account=>contextOf({state:'signed-in',account,session:null},deps),members:org.current});
  service=await listenCompanyKnowledge({socket,handler:intercept?((req,res)=>intercept(req,res,handler)):handler});
  return fixture(t,{socket});
 };
 const restart=async()=>{
  await service.close();
  state.close();
  state=database();
  deps.state=state;
  deps.knowledgePages=createKnowledgePages({sources:deps.config.knowledgeSources??sources});
  return start();
 };
 return {f:await start(),dir,people,deps,state,docId,restart};
}

test('a desktop member reads the live console skill through the private socket, with company visibility and audit',socketTest,async t=>{
 const {f,state,docId,people}=await company(t);
 const directory=await f.rpc(call(search,{skills:true}));
 const catalog=directory.value.result.structuredContent;
 assert.equal(catalog.skillCatalog,true);
 assert.equal(catalog.audience,'company');
 assert.deepEqual(catalog.docs.map(item=>item.skill),['example']);
 assert.ok(!directory.raw.includes('TEST_METHOD_BODY'));
 const [doc]=catalog.docs;
 const args={page:doc.id,expected_sha256:doc.sha256,expected_skill:doc.skill};
 const page=(await f.rpc(call(read,args))).value.result.structuredContent;
 assert.equal(page.body,'TEST_METHOD_BODY');assert.equal(page.readOnly,true);
 const audit=state.prepare('SELECT account,bot,version FROM knowledge_reads WHERE page=?').get(doc.id);
 assert.equal(audit.account,READER);assert.match(audit.bot,/^mcp-[0-9a-f]{12}$/);assert.equal(audit.version,doc.sha256);
 for(const page of ['owner.md','team.md']){
  const refused=await f.rpc(call(read,{page:docId('company',page)}));
  assert.equal(refused.value.result.isError,true);
  assert.doesNotMatch(refused.raw,/OWNER_ONLY|TEAM_ONLY/);
 }
 people.length=0;
 const denied=await f.rpc(call(read,args));
 assert.equal(denied.value.result.isError,true);
 assert.ok(!denied.raw.includes('TEST_METHOD_BODY'));
});

test('the marked probe checks only live membership, without reading a catalog or auditing a page',socketTest,async t=>{
 const paths=[];
 const {f,people,state}=await company(t,{intercept:(req,res,next)=>{paths.push(req.url);return next(req,res);}});
 assert.equal((await probe(f,null)).status,401);
 assert.equal((await probe(f,f.login,{origin:'https://example.invalid'})).status,403);
 assert.equal((await probe(f,f.login,{authorization:'Bearer fixture'})).status,403);
 assert.equal((await probe(f,f.login,{cookie:'test=fixture'})).status,403);
 assert.deepEqual(paths,[]);
 const first=await probe(f);
 assert.equal(first.status,204);
 assert.equal(first.raw,'');
 people[0].disabled=true;
 assert.equal((await probe(f)).status,403);
 people[0].disabled=false;
 assert.equal((await probe(f)).status,204);
 assert.deepEqual(paths,['/v1/member','/v1/member','/v1/member']);
 assert.equal(state.prepare('SELECT count(*) n FROM knowledge_reads').get().n,0);
 assert.equal(state.prepare('SELECT count(*) n FROM knowledge_task_releases').get().n,0);
});

// Two fixed editions differ only in an attachment. Checking the main page hash alone cannot detect this switch.
async function edition(root,reference){
 const sha=value=>createHash('sha256').update(value).digest('hex');
 const files=[
  ['SKILL.md','---\nprivacy: company\nskill: demo\ntitle: Example\nsummary: Test fixture\n---\n','[Example](references/example.md)'],
  ['references/example.md','---\nprivacy: company\n---\n',reference],
 ];
 const entries=files.map(([file,header,body])=>({
  name:'demo',file,pageSha256:sha(header+body),bodySha256:sha(body),originalSha256:sha(header+body),
 }));
 const release=sha(JSON.stringify(entries)),store=join(root,release),folder=join(store,'pages','methods','demo');
 await mkdir(join(folder,'references'),{recursive:true});
 for(const [file,header,body] of files)await writeFile(join(folder,file),header+body);
 await writeFile(join(store,'manifest.json'),JSON.stringify({version:1,release,entries}));
 return release;
}

async function editions(t,options){
 const {createKnowledgePages}=await import('../muse-console/knowledge-pages.mjs');
 const {loadSkillReleases}=await import('../muse-console/skill-releases.mjs');
 const {f,dir,deps,people,restart}=await company(t,options);
 people.push({id:OTHER,name:'Other',departmentPaths:[]});
 const root=join(dir,'release-store'),selection=join(dir,'selection.json');
 const prior=await edition(root,'FIRST_REFERENCE'),current=await edition(root,'SECOND_REFERENCE');
 const select=async(active,retained)=>{
  await writeFile(selection,JSON.stringify({version:1,root,current:active,retained}));
  const config=loadSkillReleases(selection,[]);
  Object.assign(deps.config,config);
  deps.knowledgePages=createKnowledgePages({sources:config.knowledgeSources});
 };
 return {f,prior,current,select,restart,deps,people};
}

test('a new login resumes the same member’s pinned reference and another member starts on the current edition',socketTest,async t=>{
 const {f,prior,current,select}=await editions(t);
 const task_ref='synthetic_work_1';
 const lookup=async(token,name,args)=>(await f.rpc(call(name,{task_ref,...args}),{token})).value.result;
 const catalog=async token=>(await lookup(token,search,{skills:true})).structuredContent;
 const page=async(token,doc,release)=>lookup(token,read,{
  page:doc.id,expected_sha256:doc.sha256,expected_release:release,...doc.skill?{expected_skill:doc.skill}:{},
 });
 await select(prior,[]);
 const first=await catalog(f.login);
 assert.match(first.catalogEpoch,/^[a-f0-9]{64}$/);
 assert.equal((await probe(f)).headers.get(epochHeader),first.catalogEpoch);
 assert.equal(first.skillRelease,prior);
 assert.equal(first.taskBound,false);
 const method=(await page(f.login,first.docs[0],prior)).structuredContent;
 assert.equal(Object.hasOwn(method,'catalogEpoch'),false);
 assert.equal(method.taskBound,true);
 const [reference]=method.linkedDocs;
 assert.equal(reference.path,'methods/demo/references/example.md');
 await select(current,[prior]);
 const same=await f.issue(READER),other=await f.issue(OTHER);
 const pinned=await catalog(same);
 assert.equal(pinned.skillRelease,prior);
 assert.notEqual(pinned.catalogEpoch,first.catalogEpoch);
 assert.equal((await probe(f,same)).headers.get(epochHeader),pinned.catalogEpoch);
 assert.equal((await page(same,reference,prior)).structuredContent.body,'FIRST_REFERENCE');
 const latest=await catalog(other);
 assert.equal(latest.catalogEpoch,pinned.catalogEpoch);
 assert.equal(latest.taskBound,false);
 assert.equal(latest.skillRelease,current);
 assert.equal(latest.docs[0].sha256,first.docs[0].sha256);
 assert.equal((await page(other,reference,prior)).isError,true);
 assert.equal((await page(other,reference,current)).isError,true);
 assert.equal((await catalog(other)).taskBound,false);
 const newest=(await page(other,latest.docs[0],current)).structuredContent;
 assert.equal((await page(other,newest.linkedDocs[0],current)).structuredContent.body,'SECOND_REFERENCE');
 await select(current,[]);
 assert.notEqual((await probe(f,same)).headers.get(epochHeader),pinned.catalogEpoch);
 const closed=await page(same,reference,prior);
 assert.equal(closed.isError,true);
 assert.doesNotMatch(JSON.stringify(closed),/FIRST_REFERENCE|SECOND_REFERENCE/);
});

async function delayedEditions(t){
 // Delay only the socket write. The console has completed its checks and prepared a real successful answer.
 let barrier;
 const paths=[];
 const fixture=await editions(t,{intercept:async(req,res,next)=>{
  paths.push(req.url);
  if(!barrier||req.url==='/v1/member')return next(req,res);
  const {entered,resume}=barrier;
  barrier=undefined;
  const end=res.end.bind(res);
  let send;
  res.end=(body,...rest)=>{
   send=()=>end(body,...rest);
   entered.resolve({status:res.statusCode,text:String(body)});
   return res;
  };
  await next(req,res);
  await resume.promise;
  if(!res.destroyed)send();
 }});
 return {...fixture,paths,delay(){
  assert.equal(barrier,undefined);
  barrier={entered:Promise.withResolvers(),resume:Promise.withResolvers()};
  return barrier;
 }};
}

test('the gateway withholds a directory, method and reference authorized just before membership was revoked',socketTest,async t=>{
 const {f,prior,select,people,paths,delay}=await delayedEditions(t);
 await select(prior,[]);
 const other=await f.issue(OTHER);
 const task_ref='synthetic_work_1';
 const catalog=call(search,{skills:true,task_ref});
 const [doc]=(await f.rpc(catalog)).value.result.structuredContent.docs;
 const page=item=>call(read,{page:item.id,expected_sha256:item.sha256,expected_release:prior,task_ref});
 const [link]=(await f.rpc(page(doc))).value.result.structuredContent.linkedDocs;
 for(const [message,match] of [[catalog,/Test fixture/],[page(doc),/references\/example\.md/],[page(link),/FIRST_REFERENCE/]]){
  const {entered,resume}=delay();
  const held=f.rpc(message);
  try{
   const ready=await entered.promise;
   assert.equal(ready.status,200);
   assert.match(ready.text,match);
   people[0].disabled=true;
   const denied=await f.rpc(message);
   assert.equal(denied.value.result.structuredContent.code,'identity_unavailable');
   assert.equal(paths.at(-1),message===catalog?'/v1/search':'/v1/read');
   const permitted=await f.rpc(catalog,{token:other});
   assert.equal(permitted.value.result.structuredContent.docs[0].skill,'demo');
  }finally{resume.resolve();}
  const result=await held;
  assert.equal(paths.at(-1),'/v1/member');
  assert.equal(result.value.result.structuredContent.code,'identity_unavailable');
  assert.doesNotMatch(result.raw,/Test fixture|references\/example\.md|FIRST_REFERENCE/);
  people[0].disabled=false;
  assert.match((await f.rpc(message)).raw,match);
 }
});

test('withdrawing a retained release before handoff withholds its catalog, method and reference',socketTest,async t=>{
 const {f,prior,current,select,delay}=await delayedEditions(t);
 await select(prior,[]);
 const task_ref='synthetic_work_1';
 const catalog=call(search,{skills:true,task_ref});
 const [doc]=(await f.rpc(catalog)).value.result.structuredContent.docs;
 const page=item=>call(read,{page:item.id,expected_sha256:item.sha256,expected_release:prior,task_ref});
 const [link]=(await f.rpc(page(doc))).value.result.structuredContent.linkedDocs;
 for(const [message,match] of [[catalog,/Test fixture/],[page(doc),/references\/example\.md/],[page(link),/FIRST_REFERENCE/]]){
  await select(current,[prior]);
  const {entered,resume}=delay();
  const held=f.rpc(message);
  try{
   const ready=await entered.promise;
   assert.equal(ready.status,200);
   assert.match(ready.text,match);
   await select(current,[]);
  }finally{resume.resolve();}
  const withheld=await held;
  assert.equal(withheld.value.result.structuredContent.code,'knowledge_changed');
  assert.doesNotMatch(withheld.raw,/Test fixture|references\/example\.md|FIRST_REFERENCE/);
 }
 await select(current,[prior]);
 const resumed=(await f.rpc(page(link))).value.result.structuredContent;
 assert.equal(resumed.body,'FIRST_REFERENCE');
 assert.equal(Object.hasOwn(resumed,'catalogEpoch'),false);
});

test('an explicit continuation binds on a method read and keeps the earlier attachment after a restart',socketTest,async t=>{
 const {f,prior,current,select,restart,deps}=await editions(t);
 const source={task_ref:'a'.repeat(64)},target={task_ref:'b'.repeat(64)},fresh={task_ref:'c'.repeat(64)};
 const resume={...target,resume_from_task:source.task_ref};
 const invoke=async(gateway,name,args,token)=>(await gateway.rpc(call(name,args),{token})).value.result.structuredContent;
 const catalog=(gateway,task,token)=>invoke(gateway,search,{...task,skills:true},token);
 const page=(gateway,task,item,version,token)=>invoke(gateway,read,{
  ...task,page:item.id,expected_sha256:item.sha256,expected_release:version,...item.skill?{expected_skill:item.skill}:{},
 },token);
 const bindings=()=>deps.state.prepare('SELECT count(*) n FROM knowledge_task_releases').get().n;
 await select(prior,[]);
 const first=await catalog(f,source),original=await page(f,source,first.docs[0],prior);
 assert.equal(original.taskBound,true);
 assert.equal(bindings(),1);
 await select(current,[prior]);
 const same=await f.issue(READER),other=await f.issue(OTHER);
 const preview=await catalog(f,resume,same);
 assert.equal(preview.taskBound,false);
 assert.equal(preview.skillRelease,prior);
 assert.equal((await catalog(f,target,same)).skillRelease,current);
 assert.equal((await catalog(f,resume,other)).code,'skill_release_unavailable');
 assert.equal((await page(f,resume,preview.docs[0],prior,other)).code,'skill_release_unavailable');
 assert.equal((await page(f,target,preview.docs[0],prior,same)).code,'skill_release_changed');
 assert.equal((await page(f,resume,original.linkedDocs[0],prior,same)).code,'skill_release_unavailable');
 assert.equal((await page(f,resume,preview.docs[0],current,same)).code,'skill_release_changed');
 assert.equal(bindings(),1);
 const inherited=await page(f,resume,preview.docs[0],prior,same);
 assert.equal(inherited.taskBound,true);
 assert.equal(inherited.skillRelease,prior);
 assert.deepEqual(inherited.linkedDocs,original.linkedDocs);
 assert.equal((await page(f,resume,inherited.linkedDocs[0],prior,same)).body,'FIRST_REFERENCE');
 assert.equal(bindings(),2);
 f.server.stopAdmission();
 const next=await restart();
 const restored=await catalog(next,target);
 assert.equal(restored.taskBound,true);
 assert.equal(restored.skillRelease,prior);
 const old=await page(next,target,restored.docs[0],prior);
 assert.equal((await page(next,target,old.linkedDocs[0],prior)).body,'FIRST_REFERENCE');
 const unbound=await catalog(next,fresh);
 assert.equal(unbound.taskBound,false);
 assert.equal(unbound.skillRelease,current);
 const latest=await page(next,fresh,unbound.docs[0],current);
 assert.equal(latest.body,old.body);
 assert.equal(latest.sha256,old.sha256);
 assert.notEqual(latest.linkedDocs[0].sha256,old.linkedDocs[0].sha256);
 assert.equal((await page(next,fresh,latest.linkedDocs[0],current)).body,'SECOND_REFERENCE');
 const conflict={...fresh,resume_from_task:source.task_ref};
 assert.equal((await catalog(next,conflict)).code,'skill_release_changed');
 assert.equal((await page(next,conflict,old,prior)).code,'skill_release_changed');
 assert.equal((await catalog(next,fresh)).skillRelease,current);
 assert.equal((await catalog(next,target)).skillRelease,prior);
 assert.equal(bindings(),3);
 assert.equal(f.generation()+next.generation(),0);
});
