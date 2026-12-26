import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {chmod,mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {createAgentAccessStore} from './agent-access.mjs';
import {createGenMcp} from './gen-mcp.mjs';
import {withRegisteredJobs} from './test-fixtures/gen-jobs-mcp.mjs';
import {createCompanyKnowledgeTools,externalKnowledgeDiscovery} from './company-knowledge-tools.mjs';

const skip=process.platform==='win32'?'the private server uses a POSIX Unix socket':false;

async function standIn(t,answer){
 const dir=await mkdtemp(join(tmpdir(),'kt-')),socket=join(dir,'s'),requests=[];
 const server=createServer(async(req,res)=>{const parts=[];for await(const part of req)parts.push(part);
  requests.push({path:req.url,body:JSON.parse(Buffer.concat(parts))});
  const value=await answer(requests.at(-1));
  res.writeHead(value.status??200,{'content-type':'application/json'});res.end(JSON.stringify(value.body));
 });
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true});});
 await new Promise(resolve=>server.listen(socket,resolve));await chmod(socket,0o660);
 return {socket,requests};
}

function door(t,socket){
 const account={id:'member',revision:1,disabled:false,feishuIdentities:[{appId:'fixture',openId:'fixture-member'}]};
 const access=createAgentAccessStore(new DatabaseSync(':memory:'));t.after(()=>access.close());
 const client=access.registerClient({name:'offline',redirectUris:['http://127.0.0.1/callback']});
 const token=access.connect(account,client.id,'knowledge.read').access;
 const knowledge=externalKnowledgeDiscovery(createCompanyKnowledgeTools({socket}));
 const handler=createGenMcp({access,accounts:{get:id=>id===account.id?account:undefined},contributions:[knowledge],publicOrigin:'https://fixture.invalid'});
 const call=async(name,args={})=>{
  const prepared=await handler({method:'POST',headers:{authorization:'Bearer '+token},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
  const result=prepared.beforeReply?.()??prepared;
  return JSON.parse(result.body).result;
 };
 return {handler,token,call,revoke:()=>access.revokeCredential(token)};
}

test('company knowledge works without a generation relay and the wire names only the authenticated account',{skip},async t=>{
 const service=await standIn(t,entry=>({body:{version:1,account:entry.body.account,connection:entry.body.connection,audience:'company',result:{audience:'company',docs:[],docsNext:null,sources:[]}}}));
 const d=door(t,service.socket);
 const found=await d.handler({method:'POST',headers:{authorization:'Bearer '+d.token},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})});
 assert.deepEqual(JSON.parse(found.body).result.tools.map(x=>x.name),['company_knowledge_search','company_knowledge_read']);
 const opened=await d.handler({method:'POST',headers:{authorization:'Bearer '+d.token},body:JSON.stringify({jsonrpc:'2.0',id:2,method:'initialize'})});
 const actual={instructions:JSON.parse(opened.body).result.instructions,tools:JSON.parse(found.body).result.tools};
 assert.deepEqual(actual,JSON.parse(await readFile(new URL('./test/company-knowledge-mcp.expected.json',import.meta.url),'utf8')));
 assert.equal((await d.call('company_knowledge_search',{q:'转写'})).isError,undefined);
 assert.deepEqual(service.requests[0].path,'/v1/search');
 assert.equal(service.requests[0].body.account,'member');assert.match(service.requests[0].body.connection,/^[0-9a-f]{12}$/);
 assert.deepEqual(service.requests[0].body.args,{q:'转写'});
 assert.equal(JSON.stringify(service.requests).includes(d.token),false,'no credential is forwarded');
});

const SHA='a'.repeat(64);
const skillEntry={id:'doc-fixture',title:'离线规则',summary:'在需要本条离线规则时按需阅读',skill:'arbitrary-approved-method',source:'company',path:'approved/rule.md',updated:null,sha256:SHA,readers:'全员可读'};
const envelope=(entry,result)=>({version:1,account:entry.body.account,connection:entry.body.connection,audience:'company',result:{audience:'company',...result}});
const catalog=(docs=[skillEntry],docsNext=null)=>({skillCatalog:true,docs,docsNext,docsSha256:SHA,sources:[]});
const skillPage={...skillEntry,readOnly:true,body:'OFFLINE_SKILL_BODY',more:null};

test('only a matching private console reply confirms membership and no credential enters the request',{skip},async t=>{
 const principal={account:{id:'member',token:'LOCAL_ONLY'},grantId:'123456abcdef'};
 const base={version:1,account:'member',connection:principal.grantId,member:true};
 let answer={body:base};
 const service=await standIn(t,()=>answer),contribution=createCompanyKnowledgeTools({socket:service.socket});
 const check=()=>contribution.verifyMember(principal);
 assert.equal(await check(),true);
 assert.deepEqual(service.requests,[{path:'/v1/member',body:{version:1,account:'member',connection:principal.grantId,args:{}}}]);
 answer={body:{...base,catalogEpoch:SHA}};
 assert.deepEqual(await check(),{catalogEpoch:SHA});
 answer={status:403,body:{code:'identity_unavailable'}};
 assert.equal(await check(),false);
 for(const invalid of [{version:2},{member:1},{member:false},{connection:'123456abcdef0'},{account:'owner'},{extra:'value'},
   {catalogEpoch:SHA,extra:'value'},{catalogEpoch:SHA.toUpperCase()},{catalogEpoch:SHA.slice(1)},{catalogEpoch:null}]){
  answer={body:{...base,...invalid}};
  await assert.rejects(check(),{code:'knowledge_unavailable'});
 }
 for(const status of [403,404,503]){
  answer={status,body:{code:'other'}};
  await assert.rejects(check(),{code:'knowledge_unavailable'});
 }
 await chmod(service.socket,0o666);
 await assert.rejects(check(),{code:'knowledge_unavailable'});
});

test('the desktop catalog accepts optional selection digests without adding them to public searches',{skip},async t=>{
 let catalogEpoch;
 const service=await standIn(t,entry=>({body:envelope(entry,{...catalog(),catalogEpoch})}));
 const [search]=createCompanyKnowledgeTools({socket:service.socket}).tools;
 const principal={account:{id:'member'},grantId:'123456abcdef'};
 const lookup=desktopKnowledge=>search.run({skills:true},{...principal,desktopKnowledge});
 assert.equal(Object.hasOwn(await lookup(true),'catalogEpoch'),false);
 catalogEpoch=SHA;
 assert.equal((await lookup(true)).catalogEpoch,SHA);
 assert.equal(Object.hasOwn(await lookup(false),'catalogEpoch'),false);
 for(catalogEpoch of ['bad',SHA.toUpperCase(),null,0])await assert.rejects(lookup(true),{code:'knowledge_unavailable'});
});

const sha=value=>createHash('sha256').update(value).digest('hex');
function segment(page,body,from,more,linkedDocs){
 const content=body.slice(from,more??body.length);
 const links=linkedDocs.map(x=>[x.target,x.id,x.source,x.path,x.sha256]);
 return {...page,readOnly:true,body:content,more,linkedDocs,bodyChars:body.length,bodySha256:sha(body),
  segmentSha256:sha(JSON.stringify([page.id,page.sha256,page.skillRelease??null,from,more,content,links]))};
}

test('desktop knowledge rejects truncated segments, equal-length replacements, omitted references and old replies',{skip},async t=>{
 const path='approved/reference.md',id='doc-'+Buffer.from('company:'+path).toString('base64url');
 const link={target:'reference.md',id,source:'company',path,sha256:SHA};
 const first='[ref](reference.md)🎬',last='资料结尾',body=first+last;
 const head=segment(skillPage,body,0,first.length,[link]),tail=segment(skillPage,body,first.length,null,[]);
 let current=head;
 const service=await standIn(t,entry=>({body:envelope(entry,current)}));
 const tool=createCompanyKnowledgeTools({socket:service.socket}).tools.find(x=>x.name==='company_knowledge_read');
 const read=from=>tool.run({page:skillPage.id,from,expected_sha256:SHA},{account:{id:'member'},grantId:'123456abcdef',desktopKnowledge:true});
 assert.deepEqual((await read(0)).linkedDocs,[link]);
 current=tail;
 assert.deepEqual((await read(first.length)).linkedDocs,[]);
 for(const changes of [{more:null},{body:first.replace('ref','xyz')},{bodyChars:1},{catalogEpoch:'invalid'},{linkedDocs:[]},{linkedDocs:undefined},
   {linkedDocs:[{...link,sha256:'b'.repeat(64)}]},{bodySha256:undefined},{segmentSha256:undefined}]){
  current={...head,...changes};
  await assert.rejects(read(0),{code:'knowledge_unavailable'});
 }
 for(const changes of [{body:last.slice(0,-1)},{body:'资料开头'},{bodyChars:body.length+1},{more:body.length},{linkedDocs:undefined}]){
  current={...tail,...changes};
  await assert.rejects(read(first.length),{code:'knowledge_unavailable'});
 }
 current={...segment(skillPage,body,0,null,[link]),bodySha256:sha('other')};
 await assert.rejects(read(0),{code:'knowledge_unavailable'});
 current=skillPage;
 await assert.rejects(read(0),{code:'knowledge_unavailable'});
});

test('callers cannot supply a different reader or continue a body without the original version',{skip},async t=>{
 const service=await standIn(t,entry=>({body:envelope(entry,skillPage)})),d=door(t,service.socket);
 for(const extra of [{account:'x'},{connection:'x'},{bot:'x'},{audience:'x'},{from:1},{from:-1},{expected_skill:''},{expected_sha256:'x'}]){
  assert.equal((await d.call('company_knowledge_read',{page:skillPage.id,...extra})).structuredContent.code,'invalid_request');
 }
 for(const extra of [{q:''},{source:'X'},{source:'x/y'},{source:'x',skills:'true'},{skills:true,account:'x'}]){
  assert.equal((await d.call('company_knowledge_search',extra)).structuredContent.code,'invalid_request');
 }
 assert.equal(service.requests.length,0);
});

test('skill discovery returns the provider name, usage summary and version without a body; ordinary mode remains available',{skip},async t=>{
 const service=await standIn(t,entry=>({body:envelope(entry,entry.body.args.skills?catalog():{docs:[],docsNext:null,sources:[]})})),d=door(t,service.socket);
 const listed=await d.call('company_knowledge_search',{skills:true,doc_from:0});
 assert.equal(listed.isError,undefined);assert.equal(listed.structuredContent.skillCatalog,true);
 assert.equal(listed.structuredContent.docs[0].skill,skillEntry.skill);assert.equal(listed.structuredContent.docs[0].summary,skillEntry.summary);
 assert.equal(listed.structuredContent.docs[0].sha256,SHA);assert.equal(Object.hasOwn(listed.structuredContent.docs[0],'body'),false);
 assert.deepEqual(service.requests[0].body.args,{skills:true,doc_from:0});
 await d.call('company_knowledge_search',{skills:false,q:'普通'});
 assert.deepEqual(service.requests[1].body.args,{q:'普通'},'false remains compatible with an old bridge');
});

test('old servers and catalog entries without explicit markers cannot become a skill directory',{skip},async t=>{
 const answers=[{docs:[{...skillEntry,skill:undefined}],docsNext:null},catalog([{...skillEntry,skill:undefined}]),catalog([{...skillEntry,summary:null}]),catalog([{...skillEntry,body:'NOT_A_DIRECTORY'}])];
 for(const value of answers){
  const service=await standIn(t,entry=>({body:envelope(entry,value)})),d=door(t,service.socket);
  const result=await d.call('company_knowledge_search',{skills:true});
  assert.equal(result.isError,true);assert.equal(result.structuredContent.code,'skills_unsupported');assert.doesNotMatch(JSON.stringify(result),/NOT_A_DIRECTORY/);
 }
 const old=await standIn(t,()=>({status:400,body:{code:'invalid_request'}})),d=door(t,old.socket);
 assert.equal((await d.call('company_knowledge_search',{skills:true})).structuredContent.code,'skills_unsupported');
 assert.equal((await d.call('company_knowledge_read',{page:'doc-fixture',expected_skill:skillEntry.skill,expected_sha256:SHA})).structuredContent.code,'skills_unsupported');
});

test('held skill entries expose no name, summary, references or body',{skip},async t=>{
 const service=await standIn(t,entry=>({body:envelope(entry,catalog([{...skillEntry,exam:'考试限制',body:null,references:['PRIVATE_REFERENCE']}]))})),d=door(t,service.socket);
 const result=await d.call('company_knowledge_search',{skills:true});
 assert.equal(result.isError,undefined);assert.deepEqual(result.structuredContent.docs,[{id:'doc-fixture',body:null,exam:'考试限制'}]);
 assert.doesNotMatch(JSON.stringify(result),/PRIVATE_REFERENCE|arbitrary-approved-method|按需阅读/);
});

test('guarded skill reads require the catalog version, current provider marker and a readable company document',{skip},async t=>{
 let current=skillPage;
 const service=await standIn(t,entry=>({body:envelope(entry,current)})),d=door(t,service.socket);
 const args={page:'doc-fixture',expected_skill:skillEntry.skill,expected_sha256:SHA};
 assert.equal((await d.call('company_knowledge_read',args)).structuredContent.body,skillPage.body);
 assert.equal((await d.call('company_knowledge_read',{page:'doc-fixture',expected_skill:skillEntry.skill})).structuredContent.code,'invalid_request');
 assert.equal(service.requests.length,1,'a missing version is rejected before the service');
 for(const change of [{id:'doc-other'},{skill:undefined},{skill:'different-approved-method'},{summary:null},{readOnly:false},{body:null},{exam:'考试限制'},{source:undefined}]){
  current={...skillPage,...change};const result=await d.call('company_knowledge_read',args);
  assert.equal(result.isError,true);assert.equal(result.structuredContent.code,'skill_unavailable');assert.doesNotMatch(JSON.stringify(result),/OFFLINE_SKILL_BODY/);
 }
 current={...skillPage,sha256:'b'.repeat(64)};
 const stale=await d.call('company_knowledge_read',args);assert.equal(stale.structuredContent.code,'knowledge_changed');assert.doesNotMatch(JSON.stringify(stale),/OFFLINE_SKILL_BODY/);
});

test('directory and body pagination keep skill selection and versions, and reject a nonadvancing catalog cursor',{skip},async t=>{
 const service=await standIn(t,entry=>({body:envelope(entry,entry.path==='/v1/search'
  ?{...catalog([{...skillEntry,id:entry.body.args.doc_from?'doc-second':'doc-fixture'}],entry.body.args.doc_from?null:50),docsSha256:SHA}
  :{...skillPage,body:entry.body.args.from?'second':'first',more:entry.body.args.from?null:12000})})),d=door(t,service.socket);
 const first=await d.call('company_knowledge_search',{skills:true});
 assert.deepEqual(first.structuredContent.docs.map(doc=>doc.id),['doc-fixture','doc-second']);
 assert.equal(first.structuredContent.docsNext,null);
 assert.deepEqual(service.requests[1].body.args,{skills:true,doc_from:50,expected_docs_sha256:SHA});
 const args={page:'doc-fixture',expected_skill:skillEntry.skill,expected_sha256:SHA};
 const head=await d.call('company_knowledge_read',args),tail=await d.call('company_knowledge_read',{...args,from:head.structuredContent.more});
 assert.equal(head.structuredContent.body+tail.structuredContent.body,'firstsecond');
 assert.deepEqual(service.requests.at(-1).body.args,{...args,from:12000});
 const bad=await standIn(t,entry=>({body:envelope(entry,catalog([],50))})),other=door(t,bad.socket);
 assert.equal((await other.call('company_knowledge_search',{skills:true,doc_from:50})).structuredContent.code,'skills_unsupported');
});

test('only a verified continuation may return a second page from the private reader',{skip},async t=>{
 const search='company_knowledge_search',args={skills:true,doc_from:50,expected_docs_sha256:SHA};
 let reply={...catalog(),docsSha256:SHA};
 const service=await standIn(t,entry=>reply===null?{status:400,body:{code:'invalid_request'}}:{body:envelope(entry,reply)});
 const d=door(t,service.socket);
 for(const invalid of [{...args,doc_from:0},{expected_docs_sha256:SHA},{...args,expected_docs_sha256:'bad'}]){
  assert.equal((await d.call(search,invalid)).structuredContent.code,'invalid_request');
 }
 assert.equal(service.requests.length,0);
 assert.equal((await d.call(search,args)).structuredContent.docsSha256,SHA);
 assert.deepEqual(service.requests[0].body.args,args);
 const denied=async(query,code)=>{
  const result=await d.call(search,query);
  assert.equal(result.isError,true);assert.equal(result.structuredContent.code,code);
  assert.match(result.structuredContent.reason,/丢弃.*第一页/);
  assert.doesNotMatch(JSON.stringify(result),/离线规则|doc-fixture|docsSha256|summary/);
 };
 reply={...catalog(),docsSha256:'b'.repeat(64)};
 await denied(args,'knowledge_changed');
 reply={...catalog(),docsSha256:undefined};
 await denied({skills:true,doc_from:50},'knowledge_unavailable');
 await denied({doc_from:50},'knowledge_unavailable');
 reply={...catalog(),docsSha256:'untrusted'};
 await denied(args,'knowledge_unavailable');
 reply=null;
 await denied(args,'knowledge_unavailable');
});

test('a wrong account, missing company echo or wrong service version never returns source contents',{skip},async t=>{
 const bad=[{version:1,account:'another',audience:'company',result:{audience:'company',body:'NOT_FOR_CALLER'}},
  {version:1,account:'member',result:{audience:'company',body:'NOT_FOR_CALLER'}},
  {version:1,account:'member',audience:'company',result:{body:'NOT_FOR_CALLER'}},
  {version:2,account:'member',audience:'company',result:{audience:'company',body:'NOT_FOR_CALLER'}}];
 for(const value of bad){
  const service=await standIn(t,()=>({body:value})),d=door(t,service.socket);
  const result=await d.call('company_knowledge_read',{page:'doc-fixture'});
  assert.equal(result.isError,true);assert.equal(result.structuredContent.code,'knowledge_unavailable');
  assert.doesNotMatch(JSON.stringify(result),/NOT_FOR_CALLER/);
 }
});

test('missing service and unknown upstream failures are clear tool failures with no path or upstream text',{skip},async t=>{
 const dir=await mkdtemp(join(tmpdir(),'ku-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const missing=door(t,join(dir,'absent'));
 assert.equal((await missing.call('company_knowledge_search')).structuredContent.code,'knowledge_unavailable');
 const service=await standIn(t,()=>({status:500,body:{code:'sqlite_error',detail:'PRIVATE_FIXTURE_PATH'}})),d=door(t,service.socket);
 const result=await d.call('company_knowledge_search');assert.equal(result.isError,true);
 assert.doesNotMatch(JSON.stringify(result),/PRIVATE_FIXTURE_PATH|sqlite_error/);
});

test('an absolute private socket is required before the tool contribution can be configured',()=>{
 assert.throws(()=>createCompanyKnowledgeTools({socket:'relative/s'}),/MUSE_COMPANY_KNOWLEDGE_SOCKET/);
 assert.throws(()=>createCompanyKnowledgeTools({socket:'/verylong'+'x'.repeat(101)}),/100 bytes/);
});

test('a revoked connection cannot receive a pending reply and a newly public socket is not contacted',{skip},async t=>{
 const started=Promise.withResolvers(),release=Promise.withResolvers();
 const service=await standIn(t,async entry=>{started.resolve();await release.promise;return {body:envelope(entry,skillPage)};});
 const d=door(t,service.socket);
 const pending=d.handler({method:'POST',headers:{authorization:'Bearer '+d.token},
  body:JSON.stringify({jsonrpc:'2.0',id:7,method:'tools/call',params:{name:'company_knowledge_read',arguments:{page:skillPage.id}}})});
 await started.promise;
 try{assert.equal(d.revoke(),true);}finally{release.resolve();}
 const response=await pending;assert.equal(response.status,401);assert.doesNotMatch(response.body,/OFFLINE_SKILL_BODY/);
 await chmod(service.socket,0o666);
 const another=door(t,service.socket);
 assert.equal((await another.call('company_knowledge_search')).structuredContent.code,'knowledge_unavailable');
 assert.equal(service.requests.length,1);
});

test('duplicate tool names and mismatched scopes cannot be registered',()=>{
 const service=createCompanyKnowledgeTools({socket:join(tmpdir(),'unused')});
 const build=contributions=>createGenMcp({access:{},accounts:{},relay:{read(){}},publicOrigin:'https://fixture.invalid',contributions});
 assert.throws(()=>build([service,service]),/Duplicate/);
 assert.throws(()=>build([{...service,scope:'gen.read'}]),/default generation/);
 assert.throws(()=>build([{...service,tools:service.tools.map(tool=>({...tool,scope:'gen.read'}))}]),/mismatched/);
 assert.throws(()=>build([{...service,scope:'other'}]),/Invalid/);
});

test('a private reply must identify this grant and omit unrelated fields before reaching an agent',{skip},async t=>{
 let mismatch=true;
 const service=await standIn(t,entry=>{
  const extra={links:['OUTSIDE_THE_READER'],references:['OUTSIDE_THE_READER'],account:'OUTSIDE_THE_READER'};
  const result=entry.path==='/v1/search'
   ?{...catalog([{...skillEntry,...extra}]),sources:[{id:'company',title:'公开方法',unavailable:false,...extra}]}
   :{...skillPage,...extra};
  const body=envelope(entry,result);
  if(mismatch)delete body.connection;
  return {body};
 });
 const d=door(t,service.socket);
 const read=()=>d.call('company_knowledge_read',{page:skillEntry.id});
 const prior=await read();
 assert.equal(prior.structuredContent.code,'knowledge_unavailable');
 assert.doesNotMatch(JSON.stringify(prior),/OFFLINE_SKILL_BODY|OUTSIDE_THE_READER/);
 mismatch=false;
 for(const ok of [await read(),await d.call('company_knowledge_search',{skills:true}),await d.call('company_knowledge_search')]){
  assert.equal(ok.isError,undefined);
  assert.doesNotMatch(JSON.stringify(ok),/OUTSIDE_THE_READER/);
 }
});

test('combined discovery preserves personal video queries, project revocation and each scope in both protocols',{skip},async t=>{
 const service=await standIn(t,entry=>({body:envelope(entry,catalog())}));
 const contributions=[externalKnowledgeDiscovery(createCompanyKnowledgeTools({socket:service.socket}))];
 const expected=async name=>JSON.parse(await readFile(new URL('./test/'+name+'-mcp.expected.json',import.meta.url),'utf8'));
 const gen=await expected('gen-jobs'),company=await expected('company-knowledge');
 for(const scope of ['gen.read','knowledge.read','gen.read knowledge.read'])await withRegisteredJobs(async f=>{
  const included=[...scope.includes('gen.read')?[gen]:[],...scope.includes('knowledge.read')?[company]:[]];
  const initial=f.snapshot(),reads=service.requests.length;
  for(const modern of [false,true]){
   const found=await f.request(modern?'server/discover':'initialize',modern?{}:{protocolVersion:'2025-06-18'},modern);
   const listed=await f.request('tools/list',{},modern);
   const info=modern?found.body.result._meta['io.modelcontextprotocol/serverInfo']:found.body.result.serverInfo;
   assert.equal(info.name,'muse-gen');
   assert.equal(info.title,scope==='gen.read'?'Muse 生成服务':scope==='knowledge.read'?'Muse 公司知识':'Muse 生成服务与公司知识');
   assert.equal(found.body.result.instructions,included.map(item=>item.instructions).join('\n\n'));
   assert.deepEqual(listed.body.result.tools,included.flatMap(item=>item.tools));
   if(modern)for(const value of [found,listed]){
    assert.equal(value.body.result.cacheScope,'private');assert.equal(value.body.result.ttlMs,0);
   }
   const call=(name,args={})=>f.request('tools/call',{name,arguments:args},modern);
   const search=await call('company_knowledge_search',{skills:true});
   if(scope==='gen.read')assert.equal(search.status,403);
   else assert.equal(search.body.result.structuredContent.docs[0].sha256,SHA);
   const batch=await call('gen_jobs',f.batch);
   if(scope==='knowledge.read'){
    assert.equal(batch.status,403);
    for(const kind of ['account_balance','gen_models','gen_job'])assert.equal((await call(kind)).status,403);
   }else{
    assert.deepEqual(batch.body.result.structuredContent.items.map(row=>row.job_id),[f.job(1),f.job(2)]);
    assert.deepEqual((await call('gen_jobs')).body.result.structuredContent.items.map(row=>row.job_id),[f.job(2)]);
    assert.equal((await call('gen_jobs',{...f.batch,who:'bob'})).body.result.structuredContent.code,'invalid_request');
   }
  }
  assert.equal(service.requests.length-reads,scope==='gen.read'?0:2);
  assert.deepEqual(f.snapshot(),initial);
  f.revokeProject();
  if(scope.includes('gen.read')){
   const denied=await f.request('tools/call',{name:'gen_jobs',arguments:f.batch});
   assert.equal(denied.body.result.structuredContent.code,'not_found');
  }
  f.revokeConnection();
  const attempted=await f.request('tools/call',{name:'company_knowledge_search',arguments:{}});
  assert.equal(attempted.status,401);assert.deepEqual(f.effects,[]);
 },{scope,contributions});
});

test('reference metadata stays optional and never substitutes an unrelated page or extra body',{skip},async t=>{
 const path='approved/reference.md',id='doc-'+Buffer.from('company:'+path).toString('base64url');
 const target={id,path,source:'company',target:'reference.md#example',sha256:SHA};
 let current=skillPage;
 const service=await standIn(t,entry=>({body:envelope(entry,current)})),d=door(t,service.socket);
 const read=()=>d.call('company_knowledge_read',{page:skillPage.id});
 const legacy=await read();
 assert.equal(legacy.structuredContent.body,skillPage.body);
 assert.equal(Object.hasOwn(legacy.structuredContent,'linkedDocs'),false);
 current={...skillPage,linkedDocs:[]};
 assert.deepEqual(await read(),legacy,'empty references preserve both the text and structured MCP result');
 current={...skillPage,linkedDocs:''};
 assert.equal((await read()).structuredContent.code,'knowledge_unavailable');
 current={...skillPage,linkedDocs:[{...target,internal:'UNREGISTERED_VALUE'}]};
 assert.deepEqual((await read()).structuredContent.linkedDocs,[target]);
 for(const bad of [{id:'doc-other'},{source:'hidden'},{target:'external.md'},{target:'https://example.invalid/approved/reference.md'},
    {target:'%E0.md'},{path:'../reference.md'},{sha256:'bad'},{body:'RESTRICTED_BODY'},{exam:'blocked'},{notice:'private'}]){
  current={...skillPage,linkedDocs:[{...target,...bad}]};
  const failure=await read();
  assert.equal(failure.isError,true);
  assert.equal(failure.structuredContent.code,'knowledge_unavailable');
  assert.doesNotMatch(JSON.stringify(failure),/OFFLINE_SKILL_BODY|RESTRICTED_BODY/);
 }
 current={...skillPage,linkedDocs:Array(51).fill(target)};
 assert.equal((await read()).structuredContent.code,'knowledge_unavailable');
 current={...skillPage,body:null,exam:'held',linkedDocs:[target]};
 const held=await read();
 assert.equal(held.structuredContent.body,null);assert.equal(held.structuredContent.linkedDocs,undefined);
});

test('task-scoped reads and searches reject missing, mismatched and unbound versions',{skip},async t=>{
 const entry={...skillPage,source:'company-methods',path:'methods/example-method/SKILL.md'};
 const release='b'.repeat(64),task={task_ref:'example_004',expected_release:release};
 let revision={};
 const service=await standIn(t,request=>({body:envelope(request,{
  ...request.path==='/v1/search'?catalog():entry,...revision,
 })})),d=door(t,service.socket);
 const read=()=>d.call('company_knowledge_read',{...task,page:entry.id,expected_sha256:entry.sha256});
 const search=()=>d.call('company_knowledge_search',{...task,skills:true});
 for(const call of [search,read]){
  for(const bad of [{},{skillRelease:release},{skillRelease:'broken',taskBound:true},{skillRelease:release,taskBound:'true'}]){
   revision=bad;
   const failure=await call();
   assert.equal(failure.structuredContent.code,'skill_release_unavailable');
   assert.doesNotMatch(JSON.stringify(failure),/OFFLINE_SKILL_BODY/);
  }
  revision={skillRelease:SHA,taskBound:true};
  assert.equal((await call()).structuredContent.code,'skill_release_changed');
 }
 revision={skillRelease:release,taskBound:false};
 assert.equal((await search()).structuredContent.taskBound,false);
 assert.equal((await read()).structuredContent.code,'skill_release_unavailable');
 revision={skillRelease:release,taskBound:true};
 const restored=(await read()).structuredContent;
 assert.equal(restored.skillRelease,release);
 assert.equal(restored.taskBound,true);
 assert.equal(restored.body,entry.body);
});

test('external discovery does not change the desktop tools, their inputs or any unrelated contribution',()=>{
 const raw=createCompanyKnowledgeTools({socket:join(tmpdir(),'unused')}),external=externalKnowledgeDiscovery(raw);
 assert.match(external.note,/技能目录/);
 assert.doesNotMatch(raw.note,/技能目录/);
 for(const [index,tool] of external.tools.entries()){
  const original=raw.tools[index];
  assert.notEqual(tool.description,original.description);
  const validation=schema=>JSON.parse(JSON.stringify(schema,(key,value)=>key==='description'?undefined:value));
  assert.deepEqual(validation(tool.inputSchema),validation(original.inputSchema));
  assert.equal(tool.annotations,original.annotations);
  assert.equal(tool.scope,original.scope);
 }
 for(const other of [{...raw,scope:'gen.read'},{...raw,tools:raw.tools.slice(1)},
  {...raw,tools:raw.tools.map(tool=>({...tool,annotations:{readOnlyHint:false}}))}]){
  assert.equal(externalKnowledgeDiscovery(other),other);
 }
});

test('a knowledge-only client resumes only the selected attachment by link index, task, release and page digest',{skip},async t=>{
 const source='company-methods',skillRelease=sha('edition'),task_ref='example_008';
 const doc=target=>{
  const path='methods/example/'+target;
  return {target,source,path,id:'doc-'+Buffer.from(source+':'+path).toString('base64url'),sha256:sha(target)};
 };
 const method={...skillEntry,...doc('SKILL.md')},links=[doc('first.md'),doc('second.md')];
 // The only hint refers to the second link because the first label contains punctuation.
 const body='[FAQ?](first.md)。核对格式参见[示例](second.md)。';
 const attachment='SELECTED_ATTACHMENT',split=8;
 const bound={skillRelease,taskBound:true};
 const child={...links[1],...bound,title:'示例',readers:method.readers};
 let revision={};
 const service=await standIn(t,entry=>{
  const {args}=entry.body;
  if(entry.path==='/v1/search')return {body:envelope(entry,{...catalog([method]),skillRelease,taskBound:false})};
  if(args.page===method.id)return {body:envelope(entry,segment({...method,...bound},body,0,null,links))};
  if(args.page!==child.id)return {status:404,body:{code:'not_found'}};
  return {body:envelope(entry,segment({...child,...revision},attachment,args.from??0,args.from?null:split,[]))};
 });
 const client=door(t,service.socket);
 const directory=(await client.call('company_knowledge_search',{skills:true,task_ref})).structuredContent;
 assert.equal(directory.taskBound,false);
 const task={task_ref,expected_release:directory.skillRelease},docEntry=directory.docs[0];
 const main={...task,page:docEntry.id,expected_sha256:docEntry.sha256,expected_skill:docEntry.skill};
 const page=(await client.call('company_knowledge_read',main)).structuredContent;
 assert.equal(page.taskBound,true);
 assert.deepEqual(page.referenceHints,[{index:1,label:'示例',purpose:'核对格式'}]);
 assert.doesNotMatch(JSON.stringify(page),/SELECTED_ATTACHMENT/);
 assert.deepEqual(service.requests.map(r=>r.path),['/v1/search','/v1/read']);
 const link=page.linkedDocs[page.referenceHints[0].index];
 const selected={...task,page:link.id,expected_sha256:link.sha256};
 const first=(await client.call('company_knowledge_read',selected)).structuredContent;
 assert.equal(first.more,split);
 const resumed=door(t,service.socket),continuation={...selected,from:first.more};
 const last=(await resumed.call('company_knowledge_read',continuation)).structuredContent;
 assert.equal(first.body+last.body,attachment);
 assert.equal(last.more,null);
 assert.equal(last.taskBound,true);
 assert.equal(last.skillRelease,directory.skillRelease);
 assert.deepEqual(service.requests.slice(1).map(r=>r.body.args),[main,selected,continuation]);
 for(const [change,code] of [[{skillRelease:sha('replacement')},'skill_release_changed'],[{sha256:sha('changed')},'knowledge_changed'],[{taskBound:false},'skill_release_unavailable']]){
  revision=change;
  const before=service.requests.length;
  const result=await resumed.call('company_knowledge_read',continuation);
  assert.equal(result.structuredContent.code,code);
  assert.doesNotMatch(JSON.stringify(result),/ATTACHMENT/);
  assert.equal(service.requests.length,before+1);
 }
});

test('an external grant revoked before writing the result withholds instructions, tools and method contents',{skip},async t=>{
 const service=await standIn(t,entry=>({body:envelope(entry,skillPage)}));
 for(const [method,params] of [['initialize',{}],['tools/list',{}],['tools/call',{name:'company_knowledge_read',arguments:{page:skillEntry.id}}]]){
  const d=door(t,service.socket);
  const prepared=await d.handler({method:'POST',headers:{authorization:'Bearer '+d.token},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
  assert.equal(prepared.status,200);
  assert.match(prepared.body,method==='tools/call'?/OFFLINE_SKILL_BODY/:/company_knowledge_search/);
  d.revoke();
  const blocked=prepared.beforeReply();
  assert.equal(blocked.status,401);
  assert.doesNotMatch(blocked.body,/OFFLINE_SKILL_BODY|company_knowledge_search|技能目录/);
 }
 assert.equal(service.requests.length,1);
});

test('the external method directory neither forwards search text nor picks methods',{skip},async t=>{
 const other={...skillEntry,id:'doc-other',skill:'independent-sample',title:'另一项',summary:'用于另一项工作'};
 const service=await standIn(t,entry=>({body:envelope(entry,catalog([other,{...skillEntry,matchKind:'UNTRUSTED'}]))}));
 const d=door(t,service.socket);
 const list=async args=>(await d.call('company_knowledge_search',args)).structuredContent;
 const all=await list({skills:true});
 assert.deepEqual(all.docs.map(({title,summary})=>[title,summary]),[[other.title,other.summary],[skillEntry.title,skillEntry.summary]]);
 assert.deepEqual(await list({skills:true,q:'UNRELATED'}),all);
 assert.doesNotMatch(JSON.stringify(all),/UNTRUSTED|matchKind/);
 await list({q:'普通资料'});
 assert.deepEqual(service.requests.map(r=>r.body.args),[{skills:true},{skills:true},{q:'普通资料'}]);
 assert.ok(service.requests.every(r=>r.path==='/v1/search'));
});

test('a directory keeps the remaining cursor and never returns half of a changed edition',{skip},async t=>{
 let changed=false;
 const service=await standIn(t,entry=>{
  const args=entry.body.args,at=args.doc_from??0;
  const next=at<100?at+50:null;
  return {body:envelope(entry,{...catalog([{...skillEntry,id:'doc-'+at}],next),skillRelease:SHA,
   docsSha256:at&&changed?'b'.repeat(64):SHA})};
 });
 const d=door(t,service.socket);
 const lookup=async args=>(await d.call('company_knowledge_search',{skills:true,...args})).structuredContent;
 const first=await lookup({source:'company'});
 assert.equal(first.docsNext,100);
 assert.deepEqual(service.requests[1].body.args,{source:'company',skills:true,doc_from:50,expected_docs_sha256:SHA,expected_release:SHA});
 const last=await lookup({source:'company',doc_from:first.docsNext,expected_docs_sha256:first.docsSha256,expected_release:SHA});
 assert.equal(last.docsNext,null);
 assert.equal(last.docs[0].id,'doc-100');
 changed=true;
 const refused=await lookup({});
 assert.equal(refused.code,'knowledge_changed');
 assert.equal(Object.hasOwn(refused,'docs'),false);
});
